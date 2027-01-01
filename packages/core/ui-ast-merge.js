// @ts-check
import {
  UI_AST_SCHEMA,
  isContainerNodeType,
  MISSING,
  isPlainObject,
  deepClone,
  canonicalJson,
  deepEqual,
  assertValidUiAst,
  isPerSideBorder,
  sortObjectKeys,
} from "./ui-ast-validate.js";

/** @typedef {import("./ui-ast-validate.js").NodeProvenance} NodeProvenance */
/** @typedef {import("./ui-ast-validate.js").NodeOverride} NodeOverride */
/** @typedef {import("./ui-ast-validate.js").UINode} UINode */
/** @typedef {import("./ui-ast-validate.js").ComponentDef} ComponentDef */
/** @typedef {import("./ui-ast-validate.js").UiAstDocument} UiAstDocument */
/** @typedef {import("./ui-ast-validate.js").ValidationOptions} ValidationOptions */

// ---------------------------------------------------------------------------
// Deterministic 3-Way Merge: mergeUiAst(base, local, remote)
// ---------------------------------------------------------------------------

/**
 * @param {string | undefined} actor
 * @returns {boolean}
 */
function isHumanActor(actor) {
  return actor === "human" || actor === "user";
}

/**
 * @param {string | undefined} actor
 * @returns {boolean}
 */
function isAiActor(actor) {
  return actor === "ai" || actor === "agent";
}

/**
 * Compare two `(lamport, peer, tieKey)` tuples. Returns > 0 if A wins, < 0 if B wins, 0 if equal.
 * @param {number} lamportA
 * @param {string} peerA
 * @param {string} tieA
 * @param {number} lamportB
 * @param {string} peerB
 * @param {string} tieB
 * @returns {number}
 */
function compareOrderTuple(lamportA, peerA, tieA, lamportB, peerB, tieB) {
  if (lamportA !== lamportB) return lamportA - lamportB;
  if (peerA !== peerB) return peerA < peerB ? -1 : 1;
  if (tieA !== tieB) return tieA < tieB ? -1 : 1;
  return 0;
}

/**
 * Collect leaf dot-paths that differ between `baseObj` and `sideObj`.
 * @param {unknown} baseObj
 * @param {unknown} sideObj
 * @param {readonly string[]} segments
 * @param {Set<string>} out
 */
function collectChangedPaths(baseObj, sideObj, segments, out) {
  if (deepEqual(baseObj, sideObj)) return;
  if (
    isPlainObject(baseObj) &&
    isPlainObject(sideObj) &&
    !isAtomicObjectPath(segments)
  ) {
    const keys = new Set([...Object.keys(baseObj), ...Object.keys(sideObj)]);
    for (const k of keys) {
      if (segments.length === 0 && (k === "provenance" || k === "commentAnchors" || k === "id")) continue;
      const bVal = Object.prototype.hasOwnProperty.call(baseObj, k) ? baseObj[k] : MISSING;
      const sVal = Object.prototype.hasOwnProperty.call(sideObj, k) ? sideObj[k] : MISSING;
      collectChangedPaths(bVal, sVal, [...segments, k], out);
    }
    return;
  }
  if (segments.length > 0) out.add(segments.join("."));
}

/**
 * Check if `path` is protected by any entry in `humanProps` (exact match or ancestor/descendant prefix).
 * @param {string} path
 * @param {Set<string>} humanProps
 * @returns {boolean}
 */
function isPathProtectedByHuman(path, humanProps) {
  if (humanProps.has(path)) return true;
  for (const hp of humanProps) {
    if (path.startsWith(hp + ".") || hp.startsWith(path + ".")) return true;
  }
  return false;
}

/**
 * Check if a node's content (excluding provenance/commentAnchors) changed relative to `baseNode`.
 * @param {UINode} baseNode
 * @param {UINode} sideNode
 * @returns {boolean}
 */
export function nodeEditedFromBase(baseNode, sideNode) {
  const keys = new Set([...Object.keys(baseNode), ...Object.keys(sideNode)]);
  for (const k of keys) {
    if (k === "provenance") {
      if ((baseNode.provenance?.lockedByUser ?? false) !== (sideNode.provenance?.lockedByUser ?? false)) {
        return true;
      }
      continue;
    }
    if (!deepEqual(/** @type {any} */ (baseNode)[k], /** @type {any} */ (sideNode)[k])) return true;
  }
  return false;
}

/**
 * Deterministically merge a single scalar or atomic field value.
 * Completely symmetric in (local, remote).
 * @param {unknown} bVal
 * @param {unknown} lVal
 * @param {unknown} rVal
 * @param {string} fieldPath
 * @param {{
 *   isLocked: boolean,
 *   protectedHumanProps: Set<string>,
 *   lHuman: boolean,
 *   rHuman: boolean,
 *   lAi: boolean,
 *   rAi: boolean,
 *   lLamport: number,
 *   rLamport: number,
 *   lPeer: string,
 *   rPeer: string,
 *   acceptedHuman: { value: boolean },
 *   acceptedAi: { value: boolean },
 * }} ctx
 * @returns {unknown}
 */
function mergeAtomicField(bVal, lVal, rVal, fieldPath, ctx) {
  const lChangedRaw = !deepEqual(lVal, bVal);
  const rChangedRaw = !deepEqual(rVal, bVal);

  const protectedField = ctx.isLocked || isPathProtectedByHuman(fieldPath, ctx.protectedHumanProps);
  const lChanged = lChangedRaw && !(ctx.lAi && protectedField);
  const rChanged = rChangedRaw && !(ctx.rAi && protectedField);

  if (!lChanged && !rChanged) return bVal === MISSING ? MISSING : deepClone(bVal);
  if (lChanged && !rChanged) {
    if (ctx.lHuman) ctx.acceptedHuman.value = true;
    else if (ctx.lAi) ctx.acceptedAi.value = true;
    return lVal === MISSING ? MISSING : deepClone(lVal);
  }
  if (!lChanged && rChanged) {
    if (ctx.rHuman) ctx.acceptedHuman.value = true;
    else if (ctx.rAi) ctx.acceptedAi.value = true;
    return rVal === MISSING ? MISSING : deepClone(rVal);
  }
  // Both sides changed
  if (deepEqual(lVal, rVal)) {
    if (ctx.lHuman || ctx.rHuman) ctx.acceptedHuman.value = true;
    else if (ctx.lAi || ctx.rAi) ctx.acceptedAi.value = true;
    return lVal === MISSING ? MISSING : deepClone(lVal);
  }
  // Human always wins over AI on conflict
  if (ctx.lHuman && ctx.rAi) {
    ctx.acceptedHuman.value = true;
    return lVal === MISSING ? MISSING : deepClone(lVal);
  }
  if (ctx.rHuman && ctx.lAi) {
    ctx.acceptedHuman.value = true;
    return rVal === MISSING ? MISSING : deepClone(rVal);
  }
  // Same authority: deterministic symmetric tie-breaker (lamport, peer, canonicalJson(val))
  const cmp = compareOrderTuple(
    ctx.lLamport,
    ctx.lPeer,
    canonicalJson(lVal),
    ctx.rLamport,
    ctx.rPeer,
    canonicalJson(rVal)
  );
  const lWins = cmp >= 0;
  if (lWins) {
    if (ctx.lHuman) ctx.acceptedHuman.value = true;
    else if (ctx.lAi) ctx.acceptedAi.value = true;
    return lVal === MISSING ? MISSING : deepClone(lVal);
  }
  if (ctx.rHuman) ctx.acceptedHuman.value = true;
  else if (ctx.rAi) ctx.acceptedAi.value = true;
  return rVal === MISSING ? MISSING : deepClone(rVal);
}

/**
 * Extract the node/override-relative path segments from a nested merge path.
 * Returns null for user-keyed container levels (`variants.<name>`, `variants.<name>.<target>`,
 * `overrides.<target>`, `tokens.*`) so user-chosen keys like `"link"` are never confused
 * with the hyperlink field.
 * @param {readonly string[]} segments
 * @returns {readonly string[] | null}
 */
function getOverrideRelativePath(segments) {
  if (segments.length === 0) return null;
  const head = segments[0];
  if (head === "tokens") return null;
  if (head === "overrides") {
    return segments.length >= 3 ? segments.slice(2) : null;
  }
  if (head === "variants") {
    return segments.length >= 4 ? segments.slice(3) : null;
  }
  return segments;
}

/**
 * Check whether a nested merge path refers to an atomic object field,
 * including inside instance `overrides.<slot>.*` and component `variants.<name>.<target>.*`.
 * @param {readonly string[]} segments
 * @returns {boolean}
 */
function isAtomicObjectPath(segments) {
  const rel = getOverrideRelativePath(segments);
  if (!rel) return false;
  if (rel.length === 1) return rel[0] === "link";
  if (rel.length === 2) {
    return (
      (rel[0] === "style" && (rel[1] === "fill" || rel[1] === "background")) ||
      (rel[0] === "layout" && (rel[1] === "width" || rel[1] === "height"))
    );
  }
  return false;
}

/**
 * Check whether a nested merge path refers to a `style.border` object.
 * @param {readonly string[]} segments
 * @returns {boolean}
 */
function isBorderObjectPath(segments) {
  const rel = getOverrideRelativePath(segments);
  return rel !== null && rel.length === 2 && rel[0] === "style" && rel[1] === "border";
}

/**
 * Recursively merge nested plain objects field-by-field (e.g. layout, style, typography, props, overrides).
 * @param {unknown} bObj
 * @param {unknown} lObj
 * @param {unknown} rObj
 * @param {readonly string[]} segments
 * @param {any} ctx
 * @returns {unknown}
 */
function mergeNestedValue(bObj, lObj, rObj, segments, ctx) {
  const prefix = segments.join(".");
  if (isAtomicObjectPath(segments)) {
    return mergeAtomicField(bObj, lObj, rObj, prefix, ctx);
  }
  const bPlain = isPlainObject(bObj);
  const lPlain = isPlainObject(lObj);
  const rPlain = isPlainObject(rObj);

  // If all present values are plain objects, merge per sub-key
  const presentPlain =
    (bObj === MISSING || bPlain) &&
    (lObj === MISSING || lPlain) &&
    (rObj === MISSING || rPlain) &&
    (bPlain || lPlain || rPlain);

  if (!presentPlain) {
    return mergeAtomicField(bObj, lObj, rObj, prefix, ctx);
  }

  // If merging `style.border` and sides mix uniform vs per-side shapes, merge atomically
  if (isBorderObjectPath(segments)) {
    const present = [bPlain ? bObj : null, lPlain ? lObj : null, rPlain ? rObj : null].filter(Boolean);
    const firstIsPerSide = isPerSideBorder(present[0]);
    if (present.some(p => isPerSideBorder(p) !== firstIsPerSide)) {
      return mergeAtomicField(bObj, lObj, rObj, prefix, ctx);
    }
  }

  const keys = new Set([
    ...(bPlain ? Object.keys(bObj) : []),
    ...(lPlain ? Object.keys(lObj) : []),
    ...(rPlain ? Object.keys(rObj) : []),
  ]);

  // Empty plain objects (e.g. `variants: { default: {} }`) must be preserved/deleted atomically
  if (keys.size === 0) {
    return mergeAtomicField(bObj, lObj, rObj, prefix, ctx);
  }

  /** @type {Record<string, any>} */
  const out = {};
  let hasAny = false;
  for (const k of [...keys].sort()) {
    const bv = bPlain && Object.prototype.hasOwnProperty.call(bObj, k) ? bObj[k] : MISSING;
    const lv = lPlain && Object.prototype.hasOwnProperty.call(lObj, k) ? lObj[k] : MISSING;
    const rv = rPlain && Object.prototype.hasOwnProperty.call(rObj, k) ? rObj[k] : MISSING;
    const merged = mergeNestedValue(bv, lv, rv, [...segments, k], ctx);
    if (merged !== MISSING) {
      out[k] = merged;
      hasAny = true;
    }
  }
  if (hasAny) return out;
  // An empty border object is invalid; removing all border sides removes the border
  if (isBorderObjectPath(segments)) return MISSING;
  if (lObj === MISSING && rObj === MISSING) return MISSING;
  if (lObj === MISSING) {
    return bObj !== MISSING && deepEqual(bObj, rObj)
      ? MISSING
      : mergeAtomicField(bObj, lObj, rObj, prefix, ctx);
  }
  if (rObj === MISSING) {
    return bObj !== MISSING && deepEqual(bObj, lObj)
      ? MISSING
      : mergeAtomicField(bObj, lObj, rObj, prefix, ctx);
  }
  // Neither side deleted the container object itself; all its keys were cleared
  return {};
}

/**
 * What `mergeNestedValue` returns when all three sides equal `v`: a copy, with the keys of every merged object sorted.
 * @param {unknown} v
 * @param {readonly string[]} segments
 * @returns {unknown}
 */
function copyUnchanged(v, segments) {
  if (!isPlainObject(v) || isAtomicObjectPath(segments)) return deepClone(v);
  /** @type {Record<string, any>} */
  const out = {};
  for (const k of Object.keys(v).sort()) out[k] = copyUnchanged(v[k], [...segments, k]);
  return out;
}

/**
 * What `mergeNode` returns for a node without provenance that neither side changed.
 * @param {UINode} node
 * @returns {UINode}
 */
function copyUnchangedNode(node) {
  /** @type {Record<string, unknown>} */
  const fields = { ...node };
  /** @type {Record<string, any>} */
  const out = { id: node.id };
  for (const k of Object.keys(fields).sort()) {
    if (k === "id" || k === "provenance" || k === "commentAnchors") continue;
    out[k] = copyUnchanged(fields[k], [k]);
  }
  const anchors = mergeStringSet(node.commentAnchors, node.commentAnchors, node.commentAnchors);
  if (anchors !== undefined) out.commentAnchors = anchors;
  return /** @type {UINode} */ (out);
}

/**
 * 3-way set merge for string arrays such as `commentAnchors` (sorted, deduplicated, commutative).
 * @param {string[] | undefined} baseArr
 * @param {string[] | undefined} localArr
 * @param {string[] | undefined} remoteArr
 * @returns {string[] | undefined}
 */
function mergeStringSet(baseArr, localArr, remoteArr) {
  if (baseArr === undefined && localArr === undefined && remoteArr === undefined) return undefined;
  const bSet = new Set(baseArr ?? []);
  const lSet = new Set(localArr ?? []);
  const rSet = new Set(remoteArr ?? []);
  const all = new Set([...bSet, ...lSet, ...rSet]);
  /** @type {string[]} */
  const out = [];
  for (const item of all) {
    const inB = bSet.has(item);
    const inL = lSet.has(item);
    const inR = rSet.has(item);
    if (inB) {
      // Keep unless both removed or one removed while other didn't change?
      // Standard 3-way set merge: remove if removed by either side (if both kept, keep).
      if (inL && inR) out.push(item);
    } else {
      // Added by at least one side
      if (inL || inR) out.push(item);
    }
  }
  out.sort();
  return out.length > 0 ? out : undefined;
}

/**
 * Merge a single node present in both `local` and `remote` (with optional `base`).
 * @param {UINode | null} baseNode
 * @param {UINode} localNode
 * @param {UINode} remoteNode
 * @returns {UINode}
 */
function mergeNode(baseNode, localNode, remoteNode) {
  const bProv = baseNode?.provenance;
  const lProv = localNode.provenance;
  const rProv = remoteNode.provenance;

  // Most nodes of a merge were touched by neither side.
  if (baseNode && !bProv && !lProv && !rProv && deepEqual(baseNode, localNode) && deepEqual(baseNode, remoteNode)) {
    return copyUnchangedNode(baseNode);
  }

  const lHuman = isHumanActor(lProv?.lastEditedBy);
  const rHuman = isHumanActor(rProv?.lastEditedBy);
  const lAi = isAiActor(lProv?.lastEditedBy);
  const rAi = isAiActor(rProv?.lastEditedBy);

  const lLamport = lProv?.lamport ?? 0;
  const rLamport = rProv?.lamport ?? 0;
  const bLamport = bProv?.lamport ?? 0;
  const lPeer = lProv?.peer ?? "";
  const rPeer = rProv?.peer ?? "";
  const bPeer = bProv?.peer ?? "";

  // Determine merged `lockedByUser` (AI cannot unlock a locked node)
  const bLocked = bProv?.lockedByUser ?? false;
  const lLocked = lProv?.lockedByUser ?? false;
  const rLocked = rProv?.lockedByUser ?? false;
  const lLockedChanged = lLocked !== bLocked && !(lAi && bLocked && !lLocked);
  const rLockedChanged = rLocked !== bLocked && !(rAi && bLocked && !rLocked);
  let mergedLocked = bLocked;
  if (lLockedChanged && !rLockedChanged) mergedLocked = lLocked;
  else if (!lLockedChanged && rLockedChanged) mergedLocked = rLocked;
  else if (lLockedChanged && rLockedChanged) {
    if (lLocked === rLocked) mergedLocked = lLocked;
    else if (lHuman && rAi) mergedLocked = lLocked;
    else if (rHuman && lAi) mergedLocked = rLocked;
    else {
      const cmp = compareOrderTuple(lLamport, lPeer, String(lLocked), rLamport, rPeer, String(rLocked));
      mergedLocked = cmp >= 0 ? lLocked : rLocked;
    }
  }

  // Collect human-edited properties from base and both sides
  const protectedHumanProps = new Set([
    ...(bProv?.humanEditedProps ?? []),
    ...(lProv?.humanEditedProps ?? []),
    ...(rProv?.humanEditedProps ?? []),
  ]);
  const sidesIdentical = deepEqual(localNode, remoteNode);
  if (lHuman && !(sidesIdentical && lProv?.humanEditedProps !== undefined)) {
    collectChangedPaths(baseNode ?? {}, localNode, [], protectedHumanProps);
  }
  if (rHuman && !(sidesIdentical && rProv?.humanEditedProps !== undefined)) {
    collectChangedPaths(baseNode ?? {}, remoteNode, [], protectedHumanProps);
  }

  const acceptedHuman = { value: false };
  const acceptedAi = { value: false };
  const ctx = {
    isLocked: mergedLocked,
    protectedHumanProps,
    lHuman,
    rHuman,
    lAi,
    rAi,
    lLamport,
    rLamport,
    lPeer,
    rPeer,
    acceptedHuman,
    acceptedAi,
  };

  /** @type {Record<string, any>} */
  const out = { id: localNode.id };
  const allKeys = new Set([
    ...(baseNode ? Object.keys(baseNode) : []),
    ...Object.keys(localNode),
    ...Object.keys(remoteNode),
  ]);

  for (const k of [...allKeys].sort()) {
    if (k === "id" || k === "provenance" || k === "commentAnchors") continue;
    const bv = baseNode && Object.prototype.hasOwnProperty.call(baseNode, k) ? /** @type {any} */ (baseNode)[k] : MISSING;
    const lv = Object.prototype.hasOwnProperty.call(localNode, k) ? /** @type {any} */ (localNode)[k] : MISSING;
    const rv = Object.prototype.hasOwnProperty.call(remoteNode, k) ? /** @type {any} */ (remoteNode)[k] : MISSING;
    const unchanged = bv !== MISSING && deepEqual(bv, lv) && deepEqual(bv, rv);
    const merged = unchanged ? copyUnchanged(bv, [k]) : mergeNestedValue(bv, lv, rv, [k], ctx);
    if (merged !== MISSING) {
      out[k] = merged;
    }
  }

  const mergedAnchors = mergeStringSet(baseNode?.commentAnchors, localNode.commentAnchors, remoteNode.commentAnchors);
  if (mergedAnchors !== undefined) out.commentAnchors = mergedAnchors;

  // Build merged provenance deterministically
  const hasAnyProv = bProv !== undefined || lProv !== undefined || rProv !== undefined || protectedHumanProps.size > 0 || mergedLocked;
  if (hasAnyProv) {
    /** @type {NodeProvenance} */
    const nextProv = {};
    if (acceptedHuman.value) {
      nextProv.lastEditedBy = "human";
    } else if (acceptedAi.value) {
      nextProv.lastEditedBy = "ai";
    } else if (bProv?.lastEditedBy !== undefined) {
      nextProv.lastEditedBy = bProv.lastEditedBy;
    } else {
      // Both inserted without base, pick deterministically
      const cmp = compareOrderTuple(lLamport, lPeer, lProv?.lastEditedBy ?? "", rLamport, rPeer, rProv?.lastEditedBy ?? "");
      const winner = cmp >= 0 ? lProv : rProv;
      if (winner?.lastEditedBy !== undefined) nextProv.lastEditedBy = winner.lastEditedBy;
    }
    if (mergedLocked || bProv?.lockedByUser !== undefined || lProv?.lockedByUser !== undefined || rProv?.lockedByUser !== undefined) {
      nextProv.lockedByUser = mergedLocked;
    }
    if (protectedHumanProps.size > 0) {
      nextProv.humanEditedProps = [...protectedHumanProps].sort();
    }
    const maxLamport = Math.max(bLamport, lLamport, rLamport);
    if (bProv?.lamport !== undefined || lProv?.lamport !== undefined || rProv?.lamport !== undefined) {
      nextProv.lamport = maxLamport;
    }
    // Symmetric peer selection: highest (lamport, peer) among base/local/remote
    const candidates = [
      { l: bLamport, p: bPeer, has: bProv?.peer !== undefined },
      { l: lLamport, p: lPeer, has: lProv?.peer !== undefined },
      { l: rLamport, p: rPeer, has: rProv?.peer !== undefined },
    ].filter(c => c.has);
    if (candidates.length > 0) {
      candidates.sort((a, b) => compareOrderTuple(b.l, b.p, "", a.l, a.p, ""));
      nextProv.peer = candidates[0].p;
    }
    out.provenance = nextProv;
  }

  return /** @type {UINode} */ (out);
}

/**
 * Find the nearest surviving ancestor of `nodeId` in `baseNodes`, falling back to `rootId`.
 * @param {string} nodeId
 * @param {Record<string, UINode>} baseNodes
 * @param {Record<string, UINode>} mergedNodes
 * @param {string} rootId
 * @param {Set<string>} [exclude]
 * @returns {string}
 */
function findFallbackParent(nodeId, baseNodes, mergedNodes, rootId, exclude = new Set()) {
  const visited = new Set([nodeId]);
  let curr = baseNodes[nodeId]?.parentId ?? null;
  while (curr !== null && !visited.has(curr)) {
    visited.add(curr);
    if (
      Object.prototype.hasOwnProperty.call(mergedNodes, curr) &&
      !exclude.has(curr) &&
      isContainerNodeType(mergedNodes[curr].type)
    ) {
      return curr;
    }
    curr = baseNodes[curr]?.parentId ?? null;
  }
  return rootId;
}

/**
 * Break any cycles in `mergedNodes` deterministically using `(lamport, peer, nodeId)` ordering.
 * In each cycle, the node with the lowest `(lamport, peer, nodeId)` loses its move and reverts
 * to its nearest valid ancestor in `baseNodes` (falling back to `rootId`).
 * @param {Record<string, UINode>} mergedNodes
 * @param {Record<string, UINode>} baseNodes
 * @param {string} rootId
 */
function repairTreeAndBreakCycles(mergedNodes, baseNodes, rootId) {
  // 1. Ensure root has parentId === null and all other nodes point to an existing container parent
  if (mergedNodes[rootId]) {
    mergedNodes[rootId].parentId = null;
  }
  for (const id of Object.keys(mergedNodes).sort()) {
    if (id === rootId) continue;
    const node = mergedNodes[id];
    if (
      typeof node.parentId !== "string" ||
      !Object.prototype.hasOwnProperty.call(mergedNodes, node.parentId) ||
      !isContainerNodeType(mergedNodes[node.parentId].type)
    ) {
      node.parentId = findFallbackParent(id, baseNodes, mergedNodes, rootId);
    }
  }

  // 2. Iteratively detect and break cycles deterministically
  let guard = Object.keys(mergedNodes).length + 1;
  while (guard-- > 0) {
    /** @type {string[] | null} */
    let foundCycle = null;
    const sortedIds = Object.keys(mergedNodes).sort();

    for (const startId of sortedIds) {
      /** @type {Map<string, number>} */
      const indexMap = new Map();
      /** @type {string[]} */
      const chain = [];
      let curr = startId;
      while (curr !== null && curr !== rootId && Object.prototype.hasOwnProperty.call(mergedNodes, curr)) {
        const seenIdx = indexMap.get(curr);
        if (seenIdx !== undefined) {
          foundCycle = chain.slice(seenIdx);
          break;
        }
        indexMap.set(curr, chain.length);
        chain.push(curr);
        curr = mergedNodes[curr].parentId;
      }
      if (foundCycle) break;
    }

    if (!foundCycle) break;

    // Pick the lowest (lamport, peer, nodeId) node in the cycle to revert its move
    const cycleSet = new Set(foundCycle);
    let loserId = foundCycle[0];
    for (let i = 1; i < foundCycle.length; i++) {
      const candId = foundCycle[i];
      const loser = mergedNodes[loserId];
      const cand = mergedNodes[candId];
      const cmp = compareOrderTuple(
        cand.provenance?.lamport ?? 0,
        cand.provenance?.peer ?? "",
        cand.id,
        loser.provenance?.lamport ?? 0,
        loser.provenance?.peer ?? "",
        loser.id
      );
      if (cmp < 0) loserId = candId;
    }

    mergedNodes[loserId].parentId = findFallbackParent(loserId, baseNodes, mergedNodes, rootId, cycleSet);
  }
}

/**
 * Merge two node maps against a common base node map.
 * @param {Record<string, UINode>} baseNodes
 * @param {Record<string, UINode>} localNodes
 * @param {Record<string, UINode>} remoteNodes
 * @param {string} rootId
 * @returns {Record<string, UINode>}
 */
function mergeNodeMaps(baseNodes, localNodes, remoteNodes, rootId) {
  const allIds = new Set([
    ...Object.keys(baseNodes),
    ...Object.keys(localNodes),
    ...Object.keys(remoteNodes),
  ]);

  /** @type {Record<string, UINode>} */
  const merged = {};

  for (const id of [...allIds].sort()) {
    const inB = Object.prototype.hasOwnProperty.call(baseNodes, id);
    const inL = Object.prototype.hasOwnProperty.call(localNodes, id);
    const inR = Object.prototype.hasOwnProperty.call(remoteNodes, id);

    if (inB && inL && inR) {
      merged[id] = mergeNode(baseNodes[id], localNodes[id], remoteNodes[id]);
    } else if (!inB && inL && !inR) {
      merged[id] = deepClone(localNodes[id]);
    } else if (!inB && !inL && inR) {
      merged[id] = deepClone(remoteNodes[id]);
    } else if (!inB && inL && inR) {
      merged[id] = mergeNode(null, localNodes[id], remoteNodes[id]);
    } else if (inB && inL && !inR) {
      // Delete-vs-keep/edit conflict: root, locked nodes, or edited nodes survive
      const bNode = baseNodes[id];
      const lNode = localNodes[id];
      if (id === rootId || bNode.provenance?.lockedByUser === true || lNode.provenance?.lockedByUser === true || nodeEditedFromBase(bNode, lNode)) {
        merged[id] = deepClone(lNode);
      }
    } else if (inB && !inL && inR) {
      // Symmetric delete-vs-keep/edit conflict
      const bNode = baseNodes[id];
      const rNode = remoteNodes[id];
      if (id === rootId || bNode.provenance?.lockedByUser === true || rNode.provenance?.lockedByUser === true || nodeEditedFromBase(bNode, rNode)) {
        merged[id] = deepClone(rNode);
      }
    } else if (inB && !inL && !inR) {
      // Both deleted (except rootId which can never be deleted)
      if (id === rootId) {
        merged[id] = deepClone(baseNodes[id]);
      }
    }
  }

  repairTreeAndBreakCycles(merged, baseNodes, rootId);
  return sortObjectKeys(merged);
}

/**
 * Deterministic 3-way merge of two component definitions against a common base.
 * @param {ComponentDef | null} baseComp
 * @param {ComponentDef} localComp
 * @param {ComponentDef} remoteComp
 * @returns {ComponentDef}
 */
function mergeComponent(baseComp, localComp, remoteComp) {
  const rootId = baseComp?.rootId ?? localComp.rootId;
  const nodes = mergeNodeMaps(baseComp?.nodes ?? {}, localComp.nodes, remoteComp.nodes, rootId);
  const ctx = {
    isLocked: false,
    protectedHumanProps: new Set(),
    lHuman: false,
    rHuman: false,
    lAi: false,
    rAi: false,
    lLamport: 0,
    rLamport: 0,
    lPeer: "",
    rPeer: "",
    acceptedHuman: { value: false },
    acceptedAi: { value: false },
  };
  const name = mergeAtomicField(baseComp?.name ?? MISSING, localComp.name ?? MISSING, remoteComp.name ?? MISSING, "name", ctx);
  const defaultVariant = mergeAtomicField(
    baseComp?.defaultVariant ?? MISSING,
    localComp.defaultVariant ?? MISSING,
    remoteComp.defaultVariant ?? MISSING,
    "defaultVariant",
    ctx
  );
  const variants = mergeNestedValue(
    baseComp?.variants ?? MISSING,
    localComp.variants ?? MISSING,
    remoteComp.variants ?? MISSING,
    ["variants"],
    ctx
  );

  /** @type {ComponentDef} */
  const out = {
    id: localComp.id,
    ...(name !== MISSING ? { name: /** @type {string} */ (name) } : {}),
    rootId,
    nodes,
    ...(variants !== MISSING ? { variants: /** @type {Record<string, Record<string, NodeOverride>>} */ (variants) } : {}),
    ...(defaultVariant !== MISSING ? { defaultVariant: /** @type {string} */ (defaultVariant) } : {}),
  };
  return out;
}

/**
 * Deterministically merge `local` and `remote` UI-AST documents against a common `base`.
 * - Pure & non-mutating.
 * - Commutative: `mergeUiAst(base, local, remote)` deeply equals `mergeUiAst(base, remote, local)`.
 * - Idempotent: `mergeUiAst(base, merged, merged)` deeply equals `merged`.
 * - Protects `lockedByUser` nodes and `humanEditedProps` from conflicting AI edits.
 * - Breaks concurrent move cycles deterministically via `(lamport, peer, nodeId)`.
 * - Always validates and returns a valid `UiAstDocument`.
 * @param {UiAstDocument} base
 * @param {UiAstDocument} local
 * @param {UiAstDocument} remote
 * @param {ValidationOptions} [options]
 * @returns {UiAstDocument}
 */
export function mergeUiAst(base, local, remote, options = {}) {
  // A side that did not change is often the base itself: check each document once.
  for (const doc of new Set([base, local, remote])) assertValidUiAst(doc, options);

  const docCtx = {
    isLocked: false,
    protectedHumanProps: new Set(),
    lHuman: false,
    rHuman: false,
    lAi: false,
    rAi: false,
    lLamport: 0,
    rLamport: 0,
    lPeer: "",
    rPeer: "",
    acceptedHuman: { value: false },
    acceptedAi: { value: false },
  };

  const width = /** @type {number} */ (mergeAtomicField(base.width, local.width, remote.width, "width", docCtx));
  const height = /** @type {number} */ (mergeAtomicField(base.height, local.height, remote.height, "height", docCtx));
  const tokensRef = mergeAtomicField(
    base.tokensRef ?? MISSING,
    local.tokensRef ?? MISSING,
    remote.tokensRef ?? MISSING,
    "tokensRef",
    docCtx
  );
  const tokens = mergeNestedValue(
    base.tokens ?? MISSING,
    local.tokens ?? MISSING,
    remote.tokens ?? MISSING,
    ["tokens"],
    docCtx
  );

  // Merge components map
  const compIds = new Set([
    ...Object.keys(base.components),
    ...Object.keys(local.components),
    ...Object.keys(remote.components),
  ]);
  /** @type {Record<string, ComponentDef>} */
  const components = {};
  for (const cid of [...compIds].sort()) {
    const inB = Object.prototype.hasOwnProperty.call(base.components, cid);
    const inL = Object.prototype.hasOwnProperty.call(local.components, cid);
    const inR = Object.prototype.hasOwnProperty.call(remote.components, cid);
    if (inB && inL && inR) {
      components[cid] = mergeComponent(base.components[cid], local.components[cid], remote.components[cid]);
    } else if (!inB && inL && !inR) {
      components[cid] = deepClone(local.components[cid]);
    } else if (!inB && !inL && inR) {
      components[cid] = deepClone(remote.components[cid]);
    } else if (!inB && inL && inR) {
      components[cid] = mergeComponent(null, local.components[cid], remote.components[cid]);
    } else if (inB && inL && !inR) {
      if (!deepEqual(base.components[cid], local.components[cid])) {
        components[cid] = deepClone(local.components[cid]);
      }
    } else if (inB && !inL && inR) {
      if (!deepEqual(base.components[cid], remote.components[cid])) {
        components[cid] = deepClone(remote.components[cid]);
      }
    }
  }

  const nodes = mergeNodeMaps(base.nodes, local.nodes, remote.nodes, base.rootId);

  // Preserve referential integrity: if any surviving instance (in document nodes or
  // in surviving components, transitively) or component `defaultVariant` references
  // a component or variant deleted by the other side, restore it deterministically.
  let restoredAny = true;
  while (restoredAny) {
    restoredAny = false;
    for (const cid of Object.keys(components).sort()) {
      const comp = components[cid];
      if (typeof comp.defaultVariant === "string") {
        if (!comp.variants || !Object.prototype.hasOwnProperty.call(comp.variants, comp.defaultVariant)) {
          const vSrc =
            base.components[cid]?.variants?.[comp.defaultVariant] ??
            local.components[cid]?.variants?.[comp.defaultVariant] ??
            remote.components[cid]?.variants?.[comp.defaultVariant];
          if (vSrc !== undefined) {
            comp.variants = sortObjectKeys({ ...comp.variants, [comp.defaultVariant]: deepClone(vSrc) });
            restoredAny = true;
          }
        }
      }
    }
    /** @type {UINode[]} */
    const allNodes = Object.values(nodes);
    for (const cid of Object.keys(components).sort()) {
      for (const cn of Object.values(components[cid].nodes)) {
        allNodes.push(cn);
      }
    }
    for (const n of allNodes) {
      if (n.type !== "instance" || typeof n.componentId !== "string") continue;
      const cid = n.componentId;
      if (!Object.prototype.hasOwnProperty.call(components, cid)) {
        const src = base.components[cid] ?? local.components[cid] ?? remote.components[cid];
        if (src) {
          components[cid] = deepClone(src);
          restoredAny = true;
        }
      }
      const comp = components[cid];
      if (comp && typeof n.variant === "string") {
        if (!comp.variants || !Object.prototype.hasOwnProperty.call(comp.variants, n.variant)) {
          const vSrc =
            base.components[cid]?.variants?.[n.variant] ??
            local.components[cid]?.variants?.[n.variant] ??
            remote.components[cid]?.variants?.[n.variant];
          if (vSrc !== undefined) {
            comp.variants = sortObjectKeys({ ...comp.variants, [n.variant]: deepClone(vSrc) });
            restoredAny = true;
          }
        }
      }
    }
  }

  /** @type {UiAstDocument} */
  const merged = {
    schema: UI_AST_SCHEMA,
    rootId: base.rootId,
    width,
    height,
    ...(tokensRef !== MISSING ? { tokensRef: /** @type {string} */ (tokensRef) } : {}),
    ...(tokens !== MISSING ? { tokens: /** @type {Record<string, string>} */ (tokens) } : {}),
    components: sortObjectKeys(components),
    nodes,
  };

  assertValidUiAst(merged, options);
  return merged;
}
