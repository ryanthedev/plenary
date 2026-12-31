// @ts-check
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import {
  BASE62_DIGITS,
  INTEGER_ZERO,
  SMALLEST_INTEGER,
  keyBetween,
  generateNKeysBetween,
  validateOrderKey,
  isValidOrderKey,
  compareOrderKeys,
  compareSiblings,
} from "../../packages/core/fractional-index.js";

describe("Greenspan Base62 fractional indexing", () => {
  test("canonical Greenspan Base62 examples", () => {
    expect(keyBetween(null, null)).toBe("a0");
    expect(keyBetween(null, "a0")).toBe("Zz");
    expect(keyBetween("a0", null)).toBe("a1");
    expect(keyBetween("a0", "a1")).toBe("a0V");
    expect(keyBetween("a0V", "a1")).toBe("a0l");
    expect(keyBetween("Zz", "a0")).toBe("ZzV");
    expect(keyBetween("Zz", "a1")).toBe("a0");
    expect(keyBetween(null, "Y00")).toBe("Xzzz");
    expect(keyBetween("bzz", null)).toBe("c000");
    expect(keyBetween("a0", "a0V")).toBe("a0G");
    expect(keyBetween("a0", "a0G")).toBe("a08");
    expect(keyBetween("a0", "a01")).toBe("a00V");
    expect(keyBetween("a00V", "a01")).toBe("a00l");
    expect(keyBetween("a0", "a00V")).toBe("a00G");
    expect(keyBetween("a0", "a000001")).toBe("a000000V");
    expect(keyBetween(null, "Z0")).toBe("Yzz");
    expect(keyBetween("az", null)).toBe("b00");
    expect(keyBetween("Z0", "a0")).toBe("Z1");
    expect(keyBetween(null, SMALLEST_INTEGER + "1")).toBe(SMALLEST_INTEGER + "0V");
  });

  test("repeated insertion at end, start, and midpoint stays strictly ordered", () => {
    // Append 100 items
    const appended = [keyBetween(null, null)];
    for (let i = 1; i < 100; i++) {
      const next = keyBetween(appended[appended.length - 1], null);
      expect(compareOrderKeys(appended[appended.length - 1], next)).toBe(-1);
      expect(isValidOrderKey(next)).toBe(true);
      appended.push(next);
    }

    // Prepend 100 items
    const prepended = [keyBetween(null, null)];
    for (let i = 1; i < 100; i++) {
      const prev = keyBetween(null, prepended[0]);
      expect(compareOrderKeys(prev, prepended[0])).toBe(-1);
      expect(isValidOrderKey(prev)).toBe(true);
      prepended.unshift(prev);
    }

    // Repeated midpoint insertion between two fixed bounds
    let lo = "a0";
    let hi = "a1";
    for (let i = 0; i < 60; i++) {
      const mid = keyBetween(lo, hi);
      expect(compareOrderKeys(lo, mid)).toBe(-1);
      expect(compareOrderKeys(mid, hi)).toBe(-1);
      expect(isValidOrderKey(mid)).toBe(true);
      if (i % 2 === 0) lo = mid;
      else hi = mid;
    }
  });

  test("batch allocation generateNKeysBetween produces strictly increasing valid keys within bounds", () => {
    expect(generateNKeysBetween(null, null, 0)).toEqual([]);
    expect(generateNKeysBetween("a0", "a1", 0)).toEqual([]);
    expect(generateNKeysBetween(null, null, 1)).toEqual(["a0"]);

    const cases = /** @type {Array<[string | null, string | null, number]>} */ ([
      [null, null, 15],
      [null, "a0", 20],
      ["a0", null, 20],
      ["a0", "a1", 10],
      ["a0", "a1", 50],
      ["Zz", "a0", 25],
      ["a0V", "a0W", 12],
    ]);

    for (const [a, b, n] of cases) {
      const keys = generateNKeysBetween(a, b, n);
      expect(keys.length).toBe(n);
      for (let i = 0; i < keys.length; i++) {
        expect(isValidOrderKey(keys[i])).toBe(true);
        if (a !== null) expect(compareOrderKeys(a, keys[i])).toBe(-1);
        if (b !== null) expect(compareOrderKeys(keys[i], b)).toBe(-1);
        if (i > 0) expect(compareOrderKeys(keys[i - 1], keys[i])).toBe(-1);
      }
    }
  });

  test("bounded key growth under documented stress sequences", () => {
    // 1. 500 sequential appends grow only integer length (2 chars for 62, 3 chars up to 3906)
    let k = INTEGER_ZERO;
    let maxAppendLen = k.length;
    for (let i = 0; i < 500; i++) {
      k = keyBetween(k, null);
      if (k.length > maxAppendLen) maxAppendLen = k.length;
    }
    expect(maxAppendLen).toBeLessThanOrEqual(3);

    // 2. 500 sequential prepends grow only integer length (<= 3 chars)
    k = INTEGER_ZERO;
    let maxPrependLen = k.length;
    for (let i = 0; i < 500; i++) {
      k = keyBetween(null, k);
      if (k.length > maxPrependLen) maxPrependLen = k.length;
    }
    expect(maxPrependLen).toBeLessThanOrEqual(3);

    // 3. Batch allocation of 200 keys between adjacent integers stays very compact (binary subdivision)
    const batch = generateNKeysBetween("a0", "a1", 200);
    const maxBatchLen = Math.max(...batch.map(x => x.length));
    expect(maxBatchLen).toBeLessThanOrEqual(6);

    // 4. 100 alternating left/right bisections inside (a0, a1) grow at most O(N / log2(62)) ~ 17 digits
    let lo = "a0";
    let hi = "a1";
    let maxBisectLen = 0;
    for (let i = 0; i < 100; i++) {
      const m = keyBetween(lo, hi);
      if (m.length > maxBisectLen) maxBisectLen = m.length;
      if (i % 2 === 0) lo = m;
      else hi = m;
    }
    expect(maxBisectLen).toBeLessThanOrEqual(24);
  });

  test("rejects invalid bounds, malformed keys, and invalid counts", () => {
    // Inverted or equal bounds
    expect(() => keyBetween("a1", "a0")).toThrow();
    expect(() => keyBetween("a0", "a0")).toThrow();
    expect(() => generateNKeysBetween("a1", "a0", 0)).toThrow();
    expect(() => generateNKeysBetween("a0", "a0", 3)).toThrow();

    // Invalid key formats
    for (const bad of ["", "0", "a", "a00", "a0V0", "a0!", "a0 ", "10", SMALLEST_INTEGER, "b0", "Z"]) {
      expect(isValidOrderKey(bad)).toBe(false);
      expect(() => validateOrderKey(bad)).toThrow();
      expect(() => keyBetween(bad, null)).toThrow();
      expect(() => keyBetween(null, bad)).toThrow();
    }

    // Non-string bounds
    expect(() => keyBetween(/** @type {any} */ (123), null)).toThrow();
    expect(() => keyBetween(null, /** @type {any} */ ({}))).toThrow();

    // Invalid counts
    expect(() => generateNKeysBetween(null, null, -1)).toThrow();
    expect(() => generateNKeysBetween(null, null, 1.5)).toThrow();
    expect(() => generateNKeysBetween(null, null, Number.NaN)).toThrow();
    expect(() => generateNKeysBetween(null, null, /** @type {any} */ ("5"))).toThrow();
  });

  test("resolves equal sibling keys deterministically by nodeId / id", () => {
    const siblings = [
      { id: "node_c", orderKey: "a0V" },
      { id: "node_a", orderKey: "a0V" },
      { id: "node_b", orderKey: "a0V" },
      { id: "node_z", orderKey: "a0" },
      { id: "node_y", orderKey: "a1" },
    ];
    const sorted = [...siblings].sort(compareSiblings);
    expect(sorted.map(s => s.id)).toEqual(["node_z", "node_a", "node_b", "node_c", "node_y"]);

    // Also supports { nodeId, orderKey } shape
    const byNodeId = [
      { nodeId: "n2", orderKey: "a0" },
      { nodeId: "n1", orderKey: "a0" },
    ].sort(compareSiblings);
    expect(byNodeId.map(s => s.nodeId)).toEqual(["n1", "n2"]);
    expect(BASE62_DIGITS.length).toBe(62);
  });

  test("purity: fractional-index.js has zero imports and no QuickJS-incompatible globals", () => {
    const path = new URL("../../packages/core/fractional-index.js", import.meta.url).pathname;
    const src = readFileSync(path, "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(src).not.toMatch(/(?:import|export)[^"']*from\s*["']/);
    for (const g of ["TextDecoder", "TextEncoder", "Buffer", "process", "require(", "window", "document", "setTimeout", "setInterval", "fetch(", "structuredClone"]) {
      expect(src.includes(g)).toBe(false);
    }
  });
});
