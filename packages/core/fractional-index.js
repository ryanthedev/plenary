// @ts-check
// Pure Base62 Greenspan fractional indexing (zero dependencies, QuickJS-clean).
// Reference algorithm: David Greenspan, "Implementing Fractional Indexing" (Base62).
//
// Keys are compared by standard UTF-16 code unit order (which matches BASE62_DIGITS order:
// '0'-'9' < 'A'-'Z' < 'a'-'z'). Equal sibling keys are broken deterministically by nodeId.

export const BASE62_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export const INTEGER_ZERO = "a0";
export const SMALLEST_INTEGER = "A00000000000000000000000000";

const ZERO_DIGIT = BASE62_DIGITS[0];
const LAST_DIGIT = BASE62_DIGITS[BASE62_DIGITS.length - 1];
const DIGIT_MAP = Object.create(null);
for (let i = 0; i < BASE62_DIGITS.length; i++) {
  DIGIT_MAP[BASE62_DIGITS[i]] = i;
}

/**
 * Return the index of a Base62 digit, or -1 if invalid.
 * @param {string} ch
 * @returns {number}
 */
function digitIndex(ch) {
  const idx = DIGIT_MAP[ch];
  return idx === undefined ? -1 : idx;
}

/**
 * Determine the total length (head + digits) of the integer prefix from its head char.
 * 'a'..'z' => 2..27 (positive), 'Z'..'A' => 2..27 (negative).
 * @param {string} head
 * @returns {number}
 */
export function getIntegerLength(head) {
  if (typeof head !== "string" || head.length !== 1) {
    throw new RangeError("Invalid order key head: expected single character");
  }
  if (head >= "a" && head <= "z") {
    return head.charCodeAt(0) - 97 + 2; // 'a'.charCodeAt(0) === 97
  }
  if (head >= "A" && head <= "Z") {
    return 90 - head.charCodeAt(0) + 2; // 'Z'.charCodeAt(0) === 90
  }
  throw new RangeError("Invalid order key head: " + head);
}

/**
 * Validate an integer prefix string.
 * @param {string} intPart
 * @returns {void}
 */
function validateInteger(intPart) {
  if (intPart.length !== getIntegerLength(intPart[0])) {
    throw new RangeError("Invalid integer part of order key: " + intPart);
  }
  for (let i = 1; i < intPart.length; i++) {
    if (digitIndex(intPart[i]) === -1) {
      throw new RangeError("Invalid Base62 digit in integer part: " + intPart);
    }
  }
}

/**
 * Extract and validate the integer prefix of an order key.
 * @param {string} key
 * @returns {string}
 */
export function getIntegerPart(key) {
  if (typeof key !== "string" || key.length < 2) {
    throw new RangeError("Invalid order key: " + String(key));
  }
  const intLen = getIntegerLength(key[0]);
  if (intLen > key.length) {
    throw new RangeError("Invalid order key (truncated integer part): " + key);
  }
  const intPart = key.slice(0, intLen);
  validateInteger(intPart);
  return intPart;
}

/**
 * Validate a Greenspan Base62 fractional-index order key.
 * Throws RangeError on invalid keys.
 * @param {string} key
 * @returns {void}
 */
export function validateOrderKey(key) {
  if (typeof key !== "string" || key.length < 2) {
    throw new RangeError("Invalid order key: expected non-empty Base62 key string");
  }
  if (key === SMALLEST_INTEGER) {
    throw new RangeError("Invalid order key: cannot equal SMALLEST_INTEGER");
  }
  const intPart = getIntegerPart(key);
  const fracPart = key.slice(intPart.length);
  for (let i = 0; i < fracPart.length; i++) {
    if (digitIndex(fracPart[i]) === -1) {
      throw new RangeError("Invalid Base62 digit in fractional part: " + key);
    }
  }
  if (fracPart.length > 0 && fracPart[fracPart.length - 1] === ZERO_DIGIT) {
    throw new RangeError("Invalid order key (trailing zero in fractional part): " + key);
  }
}

/**
 * Return true if `key` is a valid Greenspan Base62 fractional-index order key.
 * @param {unknown} key
 * @returns {boolean}
 */
export function isValidOrderKey(key) {
  if (typeof key !== "string") return false;
  try {
    validateOrderKey(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * Increment an integer part by 1 in Base62, or return null on overflow.
 * @param {string} x
 * @returns {string | null}
 */
function incrementInteger(x) {
  validateInteger(x);
  const head = x[0];
  const digs = x.slice(1).split("");
  let carry = true;
  for (let i = digs.length - 1; carry && i >= 0; i--) {
    const d = digitIndex(digs[i]) + 1;
    if (d === BASE62_DIGITS.length) {
      digs[i] = ZERO_DIGIT;
    } else {
      digs[i] = BASE62_DIGITS[d];
      carry = false;
    }
  }
  if (carry) {
    if (head === "Z") return INTEGER_ZERO;
    if (head === "z") return null;
    const h = String.fromCharCode(head.charCodeAt(0) + 1);
    if (h > "a") {
      digs.push(ZERO_DIGIT);
    } else {
      digs.pop();
    }
    return h + digs.join("");
  }
  return head + digs.join("");
}

/**
 * Decrement an integer part by 1 in Base62, or return null on underflow.
 * @param {string} x
 * @returns {string | null}
 */
function decrementInteger(x) {
  validateInteger(x);
  const head = x[0];
  const digs = x.slice(1).split("");
  let borrow = true;
  for (let i = digs.length - 1; borrow && i >= 0; i--) {
    const d = digitIndex(digs[i]) - 1;
    if (d === -1) {
      digs[i] = LAST_DIGIT;
    } else {
      digs[i] = BASE62_DIGITS[d];
      borrow = false;
    }
  }
  if (borrow) {
    if (head === "a") return "Z" + LAST_DIGIT;
    if (head === "A") return null;
    const h = String.fromCharCode(head.charCodeAt(0) - 1);
    if (h < "Z") {
      digs.push(LAST_DIGIT);
    } else {
      digs.pop();
    }
    return h + digs.join("");
  }
  return head + digs.join("");
}

/**
 * Compute a fractional midpoint string strictly between `a` and `b` (where `b === null` means 1.0).
 * @param {string} a
 * @param {string | null} b
 * @returns {string}
 */
function midpoint(a, b) {
  if (b !== null && a >= b) {
    throw new RangeError("Invalid fractional bounds: " + a + " >= " + b);
  }
  if (
    (a.length > 0 && a[a.length - 1] === ZERO_DIGIT) ||
    (b !== null && b.length > 0 && b[b.length - 1] === ZERO_DIGIT)
  ) {
    throw new RangeError("Invalid fractional part: trailing zero");
  }
  if (b !== null) {
    let n = 0;
    while ((a[n] || ZERO_DIGIT) === b[n]) {
      n++;
    }
    if (n > 0) {
      return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
    }
  }
  const digitA = a.length > 0 ? digitIndex(a[0]) : 0;
  const digitB = b !== null ? digitIndex(b[0]) : BASE62_DIGITS.length;
  if (digitB - digitA > 1) {
    const midDigit = Math.round(0.5 * (digitA + digitB));
    return BASE62_DIGITS[midDigit];
  }
  if (b !== null && b.length > 1) {
    return b.slice(0, 1);
  }
  return BASE62_DIGITS[digitA] + midpoint(a.slice(1), null);
}

/**
 * Normalize an endpoint bound (`null` or validated order key string).
 * @param {string | null | undefined} bound
 * @param {string} label
 * @returns {string | null}
 */
function normalizeBound(bound, label) {
  if (bound === null || bound === undefined) return null;
  if (typeof bound !== "string") {
    throw new TypeError("Invalid " + label + " bound: expected string or null");
  }
  validateOrderKey(bound);
  return bound;
}

/**
 * Return a Base62 Greenspan fractional key strictly between `a` and `b`.
 * Either or both endpoints may be `null` (unbounded).
 * @param {string | null} [a=null]
 * @param {string | null} [b=null]
 * @returns {string}
 */
export function keyBetween(a = null, b = null) {
  const lower = normalizeBound(a, "lower");
  const upper = normalizeBound(b, "upper");

  if (lower !== null && upper !== null && lower >= upper) {
    throw new RangeError("Invalid bounds: lower key must be strictly less than upper key (" + lower + " >= " + upper + ")");
  }

  if (lower === null) {
    if (upper === null) return INTEGER_ZERO;
    const ib = getIntegerPart(upper);
    const fb = upper.slice(ib.length);
    if (ib === SMALLEST_INTEGER) {
      return ib + midpoint("", fb);
    }
    if (ib < upper) {
      return ib;
    }
    const res = decrementInteger(ib);
    if (res === null) {
      throw new RangeError("Cannot decrement below smallest integer");
    }
    return res;
  }

  if (upper === null) {
    const ia = getIntegerPart(lower);
    const fa = lower.slice(ia.length);
    const inc = incrementInteger(ia);
    return inc === null ? ia + midpoint(fa, null) : inc;
  }

  const ia = getIntegerPart(lower);
  const fa = lower.slice(ia.length);
  const ib = getIntegerPart(upper);
  const fb = upper.slice(ib.length);

  if (ia === ib) {
    return ia + midpoint(fa, fb);
  }
  const inc = incrementInteger(ia);
  if (inc === null) {
    throw new RangeError("Cannot increment past largest integer");
  }
  if (inc < upper) {
    return inc;
  }
  return ia + midpoint(fa, null);
}

/**
 * Generate `n` strictly increasing Base62 Greenspan keys between `a` and `b`.
 * Uses balanced binary subdivision when both endpoints are bounded to keep key lengths short.
 * @param {string | null} a
 * @param {string | null} b
 * @param {number} n
 * @returns {string[]}
 */
export function generateNKeysBetween(a, b, n) {
  const lower = normalizeBound(a, "lower");
  const upper = normalizeBound(b, "upper");

  if (lower !== null && upper !== null && lower >= upper) {
    throw new RangeError("Invalid bounds: lower key must be strictly less than upper key (" + lower + " >= " + upper + ")");
  }
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) {
    throw new RangeError("Invalid count: n must be a non-negative integer");
  }
  if (n === 0) return [];
  if (n === 1) return [keyBetween(lower, upper)];

  if (upper === null) {
    let c = keyBetween(lower, null);
    const result = [c];
    for (let i = 1; i < n; i++) {
      c = keyBetween(c, null);
      result.push(c);
    }
    return result;
  }

  if (lower === null) {
    let c = keyBetween(null, upper);
    const result = [c];
    for (let i = 1; i < n; i++) {
      c = keyBetween(null, c);
      result.push(c);
    }
    result.reverse();
    return result;
  }

  const mid = Math.floor(n / 2);
  const c = keyBetween(lower, upper);
  const left = generateNKeysBetween(lower, c, mid);
  const right = generateNKeysBetween(c, upper, n - mid - 1);
  return [...left, c, ...right];
}

/**
 * Lexicographical code-unit comparison of two order keys.
 * @param {string} a
 * @param {string} b
 * @returns {-1 | 0 | 1}
 */
export function compareOrderKeys(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Deterministically compare two sibling records by `(orderKey, id/nodeId)`.
 * Resolves equal sibling keys by `id` (or `nodeId`) in code-unit order.
 * @param {{ orderKey: string, id?: string, nodeId?: string }} a
 * @param {{ orderKey: string, id?: string, nodeId?: string }} b
 * @returns {-1 | 0 | 1}
 */
export function compareSiblings(a, b) {
  const keyCmp = compareOrderKeys(a.orderKey, b.orderKey);
  if (keyCmp !== 0) return keyCmp;
  const idA = a.id ?? a.nodeId ?? "";
  const idB = b.id ?? b.nodeId ?? "";
  return idA < idB ? -1 : idA > idB ? 1 : 0;
}
