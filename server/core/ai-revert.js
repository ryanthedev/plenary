// @ts-check
import { subjects } from "../ports/bus.js";
import { PROTOCOL_VERSION, OP_TIMEOUT_MS, W } from "../../packages/protocol/envelope.js";
import { jsonCodec } from "../../packages/protocol/codec.js";
import { wins } from "../../packages/core/doc.js";
import { mergeUiAst } from "../../packages/core/ui-ast.js";
import { astKind, checkBlob, BLOB_PENDING_MS } from "../ports/blobs.js";
import { isSha256 } from "./ids.js";

const PLAST1_PREFIX = new Uint8Array([0x50, 0x4c, 0x41, 0x53, 0x54, 0x31, 0x00]); // "PLAST1\0"
const utf8Enc = new TextEncoder();
const utf8Fatal = new TextDecoder("utf-8", { fatal: true });

/** @param {Uint8Array} bytes */
async function sha256Hex(bytes) {
  const buf = await crypto.subtle.digest("SHA-256", /** @type {BufferSource} */ (bytes));
  const out = new Uint8Array(buf);
  let hex = "";
  for (let i = 0; i < out.length; i++) hex += out[i].toString(16).padStart(2, "0");
  return hex;
}

/** @returns {number} */
function randomNonce() {
  return (crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff) || 1;
}

/** @param {any} el @returns {string|null} */
function artboardAstSha(el) {
  const sha = el?.customData?.artboard?.astSha256;
  return typeof sha === "string" && isSha256(sha) ? sha : null;
}

/** @param {any} bytes @param {string} expectedSha */
async function decodeVerifiedAst(bytes, expectedSha) {
  if (!(bytes instanceof Uint8Array) || astKind(bytes) !== "ast") return null;
  if ((await sha256Hex(bytes)) !== expectedSha) return null;
  try {
    return JSON.parse(utf8Fatal.decode(bytes.subarray(PLAST1_PREFIX.length)));
  } catch {
    return null;
  }
}

/** @param {any} doc */
async function encodeAstBlob(doc) {
  const jsonBytes = utf8Enc.encode(JSON.stringify(doc));
  const bytes = new Uint8Array(PLAST1_PREFIX.length + jsonBytes.byteLength);
  bytes.set(PLAST1_PREFIX, 0);
  bytes.set(jsonBytes, PLAST1_PREFIX.length);
  const sha256 = await sha256Hex(bytes);
  checkBlob(sha256, bytes);
  return { sha256, bytes };
}

/**
 * Reconstruct the latest committed element map AND per-version history per stream for a board.
 * @param {Pick<import("../ports/store.js").Store, "getCheckpoint"|"read">} store
 * @param {string} tenant
 * @param {string} board
 * @returns {Promise<{ latest: Map<string, Map<string, any>>, versions: Map<string, Map<string, Map<number, any>>> }>}
 */
async function loadBoardHistory(store, tenant, board) {
  /** @type {Map<string, Map<string, any>>} */
  const latest = new Map();
  /** @type {Map<string, Map<string, Map<number, any>>>} */
  const versions = new Map();
  const applyEl = (stream, el) => {
    if (!el || typeof el.id !== "string") return;
    let map = latest.get(stream);
    if (!map) { map = new Map(); latest.set(stream, map); }
    const cur = map.get(el.id);
    if (wins(el, cur)) map.set(el.id, el);
    if (typeof el.version === "number") {
      let sVer = versions.get(stream);
      if (!sVer) { sVer = new Map(); versions.set(stream, sVer); }
      let eVer = sVer.get(el.id);
      if (!eVer) { eVer = new Map(); sVer.set(el.id, eVer); }
      const existingAtVer = eVer.get(el.version);
      if (wins(el, existingAtVer)) eVer.set(el.version, el);
    }
  };
  let next = 1;
  const cp = await store.getCheckpoint(tenant, board);
  if (cp && typeof cp.seq === "number" && cp.seq >= 0) {
    next = cp.seq + 1;
    const cpStreams = cp.streams ?? {};
    for (const [stream, sc] of Object.entries(cpStreams)) {
      if (Array.isArray(sc?.elements)) {
        for (const el of sc.elements) applyEl(stream, el);
      }
    }
  }
  for (;;) {
    const page = await store.read(tenant, board, next, 500);
    if (!page.length) break;
    for (const entry of page) {
      if (entry.stream !== "records" && Array.isArray(entry.op?.elements)) {
        for (const el of entry.op.elements) applyEl(entry.stream, el);
      }
    }
    next = page[page.length - 1].seq + 1;
  }
  return { latest, versions };
}

/**
 * Reconstruct the latest committed element map per stream for a board from the Store.
 * @param {Pick<import("../ports/store.js").Store, "getCheckpoint"|"read">} store
 * @param {string} tenant
 * @param {string} board
 * @returns {Promise<Map<string, Map<string, any>>>}
 */
export async function loadBoardElements(store, tenant, board) {
  return (await loadBoardHistory(store, tenant, board)).latest;
}

/**
 * Identify the committed post-AI AST hash for an inverse artboard element from store history.
 * Prefers the exact `invEl.version - 1` commit so a concurrent human edit racing ahead of
 * `POST /ai-runs` is never misidentified as the AI's own post-edit AST.
 * @param {Map<string, Map<string, any>>} latest
 * @param {Map<string, Map<string, Map<number, any>>>} versions
 * @param {string} stream
 * @param {any} invEl
 * @returns {string|null}
 */
function findCommittedPostAiSha(latest, versions, stream, invEl) {
  const eVer = versions.get(stream)?.get(invEl.id);
  const invVer = typeof invEl.version === "number" && invEl.version > 0 ? invEl.version : null;
  if (invVer !== null) {
    const exact = eVer?.get(invVer - 1);
    const exactSha = artboardAstSha(exact);
    if (exactSha) return exactSha;
    if (eVer) {
      let bestVer = -Infinity;
      let bestSha = null;
      for (const [v, el] of eVer) {
        if (v < invVer && v > bestVer) {
          const sha = artboardAstSha(el);
          if (sha) {
            bestVer = v;
            bestSha = sha;
          }
        }
      }
      if (bestSha) return bestSha;
    }
    return null;
  }
  return artboardAstSha(latest.get(stream)?.get(invEl.id));
}

/**
 * Inspect `inverseOps` at journal creation time and record the committed post-AI
 * `astSha256` for any updated UIArtboard element so 3-way merge revert survives restarts.
 * @param {Pick<import("../ports/store.js").Store, "getCheckpoint"|"read"> | null} store
 * @param {string} tenant
 * @param {string} board
 * @param {import("../ports/registry.js").InverseOp[]} inverseOps
 * @returns {Promise<import("../ports/registry.js").InverseOp[]>}
 */
export async function capturePostAiAst(store, tenant, board, inverseOps) {
  if (!store) return inverseOps;
  const hasArtboard = inverseOps.some(
    (item) => Array.isArray(item.op?.elements) && item.op.elements.some((el) => !el?.isDeleted && artboardAstSha(el) !== null),
  );
  if (!hasArtboard) return inverseOps;
  const { latest, versions } = await loadBoardHistory(store, tenant, board);
  return inverseOps.map((item) => {
    if (!Array.isArray(item.op?.elements)) return item;
    /** @type {Record<string, string>} */
    const postAiAst = {};
    for (const el of item.op.elements) {
      if (el?.isDeleted) continue;
      const preSha = artboardAstSha(el);
      if (!preSha || typeof el?.id !== "string") continue;
      const curSha = findCommittedPostAiSha(latest, versions, item.stream, el);
      if (curSha) postAiAst[el.id] = curSha;
    }
    return Object.keys(postAiAst).length ? { ...item, postAiAst } : item;
  });
}

/**
 * Resolve `inverseOps` for safe revert: uses direct inverse ops for unchanged artboards and
 * non-artboard ops, and runs 3-way `mergeUiAst(postAI, live, preAI)` when a UIArtboard's
 * live AST has advanced past the AI edit. Fails explicitly with code `"merge-unavailable"`
 * if required history or blobs cannot be established safely.
 *
 * @param {{
 *   store: Pick<import("../ports/store.js").Store, "getCheckpoint"|"read"|"blobPend"> | null,
 *   blobs: Pick<import("../ports/blobs.js").Blobs, "get"|"put"> | null,
 *   tenant: string,
 *   board: string,
 *   inverseOps: (import("../ports/registry.js").InverseOp & { postAiAst?: Record<string, string> })[],
 * }} opts
 * @returns {Promise<import("../ports/registry.js").InverseOp[]>}
 */
export async function resolveRevertOps({ store, blobs, tenant, board, inverseOps }) {
  const hasArtboard = inverseOps.some(
    (item) => Array.isArray(item.op?.elements) && item.op.elements.some((el) => artboardAstSha(el) !== null),
  );
  if (!hasArtboard) {
    return inverseOps.map(({ stream, op }) => ({ stream, op }));
  }

  const failMerge = (msg) => Object.assign(new Error(msg), { code: "merge-unavailable" });
  if (!store) throw failMerge("board history unavailable for artboard revert");
  const { latest: live, versions } = await loadBoardHistory(store, tenant, board);

  /** @type {import("../ports/registry.js").InverseOp[]} */
  const resolved = [];
  for (const item of inverseOps) {
    const { stream, op, postAiAst } = item;
    if (!Array.isArray(op?.elements)) {
      resolved.push({ stream, op });
      continue;
    }
    const streamMap = live.get(stream);
    const nextElements = [];
    for (const invEl of op.elements) {
      const preAiSha = artboardAstSha(invEl);
      if (!preAiSha || typeof invEl?.id !== "string") {
        nextElements.push(invEl);
        continue;
      }
      const liveEl = streamMap?.get(invEl.id);
      const liveSha = artboardAstSha(liveEl);

      // AI-created artboard (inverse op is a tombstone delete):
      // Allow direct delete only if already deleted/absent or completely untouched since creation.
      // If a human subsequently edited or moved it, fail explicitly instead of silently no-oping
      // or destroying subsequent human edits.
      if (invEl.isDeleted) {
        if (!liveEl || liveEl.isDeleted) {
          nextElements.push(invEl);
          continue;
        }
        if ((liveEl.version ?? 0) < (invEl.version ?? 0) && liveSha === preAiSha) {
          nextElements.push(invEl);
          continue;
        }
        throw failMerge(`AI-created artboard ${invEl.id} was subsequently modified; cannot safely delete`);
      }

      const recordedPostAiSha = postAiAst && typeof postAiAst[invEl.id] === "string" && isSha256(postAiAst[invEl.id])
        ? postAiAst[invEl.id]
        : null;
      const postAiSha = recordedPostAiSha ?? findCommittedPostAiSha(live, versions, stream, invEl);

      // Unchanged artboard target (or deleted/reverted already): direct inverse op.
      if (!liveEl || !liveSha || liveSha === preAiSha) {
        nextElements.push(invEl);
        continue;
      }
      if (postAiSha && liveSha === postAiSha) {
        if ((liveEl.version ?? 0) < (invEl.version ?? 0)) {
          nextElements.push(invEl);
        } else {
          // AST itself did not advance, but element metadata/version bumped (e.g. moved on canvas):
          // revert only the AST pointer while preserving subsequent element metadata.
          const updated = structuredClone(liveEl);
          const nextArtboard = { ...updated.customData?.artboard, astSha256: preAiSha };
          if (typeof nextArtboard.rev === "number") nextArtboard.rev += 1;
          updated.customData = { ...updated.customData, artboard: nextArtboard };
          updated.version = (liveEl.version ?? 0) + 1;
          updated.versionNonce = randomNonce();
          updated.updated = Date.now();
          nextElements.push(updated);
        }
        continue;
      }

      // Live AST has advanced past the AI edit: must perform 3-way merge.
      if (!postAiSha) {
        throw failMerge(`missing post-AI AST hash for artboard ${invEl.id}`);
      }
      if (!blobs) {
        throw failMerge("blob storage unavailable for 3-way artboard merge");
      }
      const [postAiBytes, liveBytes, preAiBytes] = await Promise.all([
        blobs.get(tenant, postAiSha),
        blobs.get(tenant, liveSha),
        blobs.get(tenant, preAiSha),
      ]);
      const [postAiDoc, liveDoc, preAiDoc] = await Promise.all([
        decodeVerifiedAst(postAiBytes, postAiSha),
        decodeVerifiedAst(liveBytes, liveSha),
        decodeVerifiedAst(preAiBytes, preAiSha),
      ]);
      if (!postAiDoc || !liveDoc || !preAiDoc) {
        throw failMerge(`required AST blobs unavailable or corrupt for artboard ${invEl.id}`);
      }
      let mergedDoc;
      try {
        mergedDoc = mergeUiAst(postAiDoc, liveDoc, preAiDoc);
      } catch (err) {
        throw failMerge(`UI-AST 3-way merge failed for artboard ${invEl.id}: ${err?.message ?? "invalid"}`);
      }
      let encoded;
      try {
        encoded = await encodeAstBlob(mergedDoc);
      } catch (err) {
        throw failMerge(`merged AST blob validation failed: ${err?.message ?? "invalid"}`);
      }
      if (typeof store.blobPend === "function") {
        await store.blobPend(tenant, board, encoded.sha256, BLOB_PENDING_MS);
      }
      await blobs.put(tenant, encoded.sha256, encoded.bytes);

      const updated = structuredClone(liveEl);
      const nextArtboard = { ...updated.customData?.artboard, astSha256: encoded.sha256 };
      if (typeof nextArtboard.rev === "number") nextArtboard.rev += 1;
      if (typeof mergedDoc.width === "number" && Number.isFinite(mergedDoc.width) && mergedDoc.width > 0 && mergedDoc.width !== liveDoc.width) {
        nextArtboard.width = mergedDoc.width;
        updated.width = mergedDoc.width;
      }
      if (typeof mergedDoc.height === "number" && Number.isFinite(mergedDoc.height) && mergedDoc.height > 0 && mergedDoc.height !== liveDoc.height) {
        nextArtboard.height = mergedDoc.height;
        updated.height = mergedDoc.height;
      }
      updated.customData = { ...updated.customData, artboard: nextArtboard };
      updated.version = (liveEl.version ?? 0) + 1;
      updated.versionNonce = randomNonce();
      updated.updated = Date.now();
      nextElements.push(updated);
    }
    resolved.push({ stream, op: { ...op, elements: nextElements } });
  }
  return resolved;
}

/**
 * Short-lived writer using the same numbered inbox as a gateway. Split long
 * journals at the room's deduplication window so retries can replay each id.
 * @param {import("../ports/bus.js").Bus} bus
 * @param {(tenant:string,board:string)=>Promise<unknown>} open
 * @param {import("../ports/registry.js").AiRun} run
 * @param {string} user
 * @param {()=>Promise<string>} editorRole
 * @param {AbortSignal} signal
 */
export async function submitInverse(bus, open, run, user, editorRole, signal) {
  const { tenant, board, id, inverseOps } = run;
  await open(tenant, board);
  const inbox = subjects.inbox(tenant, board);
  for (let start = 0; start < inverseOps.length; start += W) {
    const client = `revert-${id}-${start}`;
    const gateway = crypto.randomUUID(),
      conn = crypto.randomUUID();
    let n = 0;
    /** @type {((data:Record<string,unknown>)=>void)|undefined} */
    let receive;
    const unsubscribe = bus.subscribe(subjects.gateway(tenant, board, gateway), (m) => {
      if (m.conn === conn && receive) receive(m.data ? jsonCodec.decode(m.data) : {});
    });
    /** @param {Record<string,unknown>} msg @returns {Promise<number>} */
    async function send(msg) {
      const role = await editorRole();
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(fail, OP_TIMEOUT_MS);
        function clear() {
          clearTimeout(timer);
          signal.removeEventListener("abort", fail);
          receive = undefined;
        }
        function fail() {
          clear();
          reject(Error("room did not acknowledge revert"));
        }
        signal.addEventListener("abort", fail, { once: true });
        receive = (data) => {
          if (data.t === "ack" && data.id !== msg.id) return;
          if (data.t !== (msg.t === "hello" ? "welcome" : "ack") || typeof data.seq !== "number") return fail();
          clear();
          resolve(data.seq);
        };
        bus.publish(inbox, { gateway, conn, client, user, name: user, role, n: ++n, msg }).catch(fail);
      });
    }
    try {
      const sentAt = await send({ t: "hello", v: PROTOCOL_VERSION, board, client });
      for (let i = start; i < Math.min(start + W, inverseOps.length); i++) {
        const { stream, op } = inverseOps[i];
        await send({ t: "op", id: `${client}:${i + 1}`, sentAt, stream, op });
      }
    } finally {
      unsubscribe();
      bus.publish(inbox, { gateway, conn, closed: true, n: ++n }).catch(() => {});
    }
  }
}
