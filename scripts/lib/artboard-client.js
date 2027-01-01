// @ts-check
// `ui-ast-v1` artboards: the `PLAST1\0` blob codec, UI-AST errors with hints, posters, and every artboard operation.

import { createHash } from "node:crypto";
import { isSha1, isSha256 } from "../../packages/protocol/envelope.js";
import { clone, newId, touch, YIELD_NONCE } from "../../packages/core/model.js";
import { artboardOf } from "../../packages/core/artboard.js";
import { findClearRect } from "../../packages/core/layout-check.js";
import { bounds } from "../../packages/core/geometry.js";
import {
  buildChildrenMap,
  canonicalJson,
  createComponentFromNode,
  deleteComponentVariant,
  instantiateComponent,
  mergeUiAst,
  NODE_TYPES,
  upsertComponentVariant,
  validateUiAst,
} from "../../packages/core/ui-ast.js";
import { emitHtmlCss, emitReactTailwind } from "../../packages/core/ui-ast-emit.js";
import { astKind, BLOB_MIME, blobKind, checkBlob, MAX_AST_BLOB_BYTES } from "../../server/ports/blobs.js";
import { extractCssTokens, posterScaleFor, rasterizeArtboard, rasterizeFrame } from "../artboard-rasterizer.js";
import { compareRasterImages } from "../artboard-diff.js";
import { PlenaryError } from "./errors.js";
import {
  assertBoardId,
  assertFiniteNum,
  assertId,
  assertNonNegInt,
  assertPlainJsonObject,
  assertString,
  isPlainObject,
} from "./validate.js";
import { BINDING_SIDES, buildInverseElement, normalizeElement } from "./elements.js";
import { IMAGE_KINDS } from "./blob-http.js";
import { assertReplyThread, changelogReply } from "./write-changelog.js";

const PLAST1_PREFIX = new Uint8Array([0x50, 0x4c, 0x41, 0x53, 0x54, 0x31, 0x00]); // "PLAST1\0"
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true });
const EXPORT_FORMATS = new Set(["react-tailwind", "html-css"]);
const COMPONENT_ACTIONS = new Set(["list", "create_from_node", "instantiate", "upsert_variant", "delete_variant"]);
const MAX_TITLE_CHARS = 200;
const DUPLICATE_GAP = 32;
/** AST blobs fetched at once by `getDesignContext`. */
const AST_READ_CONCURRENCY = 6;
/** Copies of the key lists packages/core/ui-ast.js keeps private; a test fails when they differ. */
export const UI_AST_LAYOUT_KEYS = Object.freeze([
  "display", "direction", "wrap", "gap", "rowGap", "columnGap", "columns", "rows", "colSpan", "rowSpan", "padding",
  "align", "justify", "alignSelf", "justifySelf", "flexGrow", "flexShrink", "aspectRatio", "width", "height",
  "minWidth", "maxWidth", "minHeight", "maxHeight", "position", "top", "right", "bottom", "left", "zIndex", "overflow",
]);
export const UI_AST_STYLE_KEYS = Object.freeze([
  "fill", "background", "backgroundImage", "backgroundSize", "backgroundPosition", "color", "border", "outline",
  "radius", "shadows", "opacity", "backdropBlur", "backdropSaturate", "filter", "mixBlendMode", "transform", "typography",
]);
const UI_AST_HINT =
  "Every node needs id, type, parentId (null only for the root) and orderKey (siblings sort by it: a fractional index such as \"a0\", \"a1\", or \"a0V\" between them). "
  + "Put sizing and flow in layout (width/height: \"hug\" | \"fill\" | number | CSS length), paint in style, and type-specific fields in props (an icon needs props.name or a path). "
  + "Use only the node types and keys listed here.";

/**
 * The structured error for an invalid UI-AST: every problem, plus what the schema allows.
 * @param {string} prefix
 * @param {string[]} errors
 * @param {string} [code]
 */
function uiAstError(prefix, errors, code = "bad-request") {
  return new PlenaryError(`${prefix}: ${errors.join("; ")}`, {
    code,
    details: {
      errors,
      hint: UI_AST_HINT,
      allowedNodeTypes: [...NODE_TYPES],
      styleKeys: [...UI_AST_STYLE_KEYS],
      layoutKeys: [...UI_AST_LAYOUT_KEYS],
    },
  });
}

/** @param {unknown} ast @param {string} prefix @param {string} [code] */
function assertUiAst(ast, prefix, code) {
  const { ok, errors } = validateUiAst(ast);
  if (!ok) throw uiAstError(prefix, errors, code);
}

/**
 * Run a packages/core/ui-ast.js helper, which reports problems as one thrown message, and turn that into `uiAstError`.
 * @template T
 * @param {string} prefix
 * @param {() => T} fn
 * @returns {T}
 */
function withUiAstErrors(prefix, fn) {
  try {
    return fn();
  } catch (err) {
    const lines = String(err?.message ?? err).replace(/^Invalid UI-AST:\n/, "").split("\n");
    throw uiAstError(prefix, lines.map(l => l.replace(/^- /, "")).filter(Boolean));
  }
}

/**
 * Encode a validated `ui-ast-v1` document into a `PLAST1\0` binary blob and compute its SHA-256 hash.
 * Validates the AST via `validateUiAst` and the blob via `checkBlob`.
 * @param {any} ast
 * @returns {{ sha256: string, bytes: Uint8Array }}
 */
export function encodeAstBlob(ast) {
  assertUiAst(ast, "invalid UI-AST");
  const jsonBytes = new TextEncoder().encode(canonicalJson(ast));
  const bytes = new Uint8Array(PLAST1_PREFIX.length + jsonBytes.byteLength);
  bytes.set(PLAST1_PREFIX, 0);
  bytes.set(jsonBytes, PLAST1_PREFIX.length);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  try {
    checkBlob(sha256, bytes);
  } catch (err) {
    throw new PlenaryError(err?.message ?? String(err), { code: err?.code ?? "bad-ast" });
  }
  return { sha256, bytes };
}

/**
 * Decode and verify a `PLAST1\0` binary blob against its expected 64-hex SHA-256 hash.
 * Rejects missing/invalid `PLAST1\0` prefix, SHA-256 mismatch, invalid UTF-8/JSON, and an invalid UI-AST document.
 * @param {Uint8Array} bytes
 * @param {string} expectedSha256
 * @returns {any}
 */
export function decodeAstBlob(bytes, expectedSha256) {
  if (!(bytes instanceof Uint8Array)) {
    throw new PlenaryError("AST blob bytes must be a Uint8Array", { code: "bad-ast" });
  }
  if (!isSha256(expectedSha256)) {
    throw new PlenaryError("astSha256 must be 64 lowercase hex characters", { code: "bad-request" });
  }
  if (astKind(bytes) !== "ast") {
    throw new PlenaryError("AST blob is missing required PLAST1\\0 prefix", { code: "bad-ast" });
  }
  const actualSha256 = createHash("sha256").update(bytes).digest("hex");
  if (actualSha256 !== expectedSha256) {
    throw new PlenaryError(
      `AST blob integrity check failed: expected SHA-256 ${expectedSha256}, got ${actualSha256}`,
      { code: "hash-mismatch", details: { expected: expectedSha256, actual: actualSha256 } },
    );
  }
  let text;
  try {
    text = UTF8_FATAL.decode(bytes.subarray(PLAST1_PREFIX.length));
  } catch {
    throw new PlenaryError("PLAST1 body must be valid UTF-8", { code: "bad-ast" });
  }
  let ast;
  try {
    ast = JSON.parse(text);
  } catch {
    throw new PlenaryError("PLAST1 body must be valid JSON", { code: "bad-ast" });
  }
  assertUiAst(ast, "stored UI-AST is invalid", "bad-ast");
  return ast;
}

// As in packages/core/ui-ast.js: these values are one unit, so a patch replaces them whole.
const ATOMIC_PATCH_KEYS = new Set(["fill", "background", "width", "height", "link"]);

/** Does a border use per-side keys, rather than one uniform `{ width, style, color }`? @param {Record<string, any>} border */
function isPerSideBorder(border) {
  return Object.keys(border).some(k => BINDING_SIDES.has(k));
}

/**
 * Deep-merge a plain patch object into `target` in place. Values merge as core `mergePatchObject` merges them;
 * on top of that, null (or undefined) deletes a key.
 * @param {Record<string, any>} target
 * @param {Record<string, any>} patch
 */
export function deepMergePatchObject(target, patch) {
  for (const k of Object.keys(patch)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") {
      throw new PlenaryError(`forbidden key in patch: ${k}`, { code: "bad-request" });
    }
    const val = patch[k];
    if (val === undefined || val === null) {
      delete target[k];
    } else if (
      !ATOMIC_PATCH_KEYS.has(k) && isPlainObject(val) && isPlainObject(target[k])
      && !(k === "border" && isPerSideBorder(target[k]) !== isPerSideBorder(val))
    ) {
      deepMergePatchObject(target[k], val);
    } else {
      target[k] = structuredClone(val);
    }
  }
}

/**
 * Apply a structured artboard patch onto a clone of `baseAst`, stamping `provenance` with `author`,
 * so `mergeUiAst(baseAst, baseAst, candidate)` enforces `humanEditedProps` and `lockedByUser` protection.
 * @param {any} baseAst
 * @param {Record<string, any>} patch
 * @param {string} author
 */
function buildPatchedCandidateAst(baseAst, patch, author) {
  if (!isPlainObject(patch)) {
    throw new PlenaryError("patch must be a plain object", { code: "bad-request" });
  }
  const candidate = structuredClone(baseAst);
  const stamp = (node) => {
    node.provenance = {
      ...(node.provenance ?? {}),
      lastEditedBy: "ai",
      lamport: (node.provenance?.lamport ?? 0) + 1,
      peer: author,
    };
  };

  if (patch.width !== undefined) candidate.width = patch.width;
  if (patch.height !== undefined) candidate.height = patch.height;
  if (patch.tokensRef !== undefined) {
    if (patch.tokensRef === null) delete candidate.tokensRef;
    else candidate.tokensRef = patch.tokensRef;
  }
  if (patch.tokens !== undefined) {
    if (patch.tokens === null) {
      delete candidate.tokens;
    } else if (isPlainObject(patch.tokens)) {
      candidate.tokens = isPlainObject(candidate.tokens) ? candidate.tokens : {};
      deepMergePatchObject(candidate.tokens, patch.tokens);
      if (Object.keys(candidate.tokens).length === 0) delete candidate.tokens;
    } else {
      throw new PlenaryError("patch.tokens must be a plain object or null", { code: "bad-request" });
    }
  }

  if (patch.components !== undefined) {
    if (!isPlainObject(patch.components)) {
      throw new PlenaryError("patch.components must be a plain object", { code: "bad-request" });
    }
    candidate.components = isPlainObject(candidate.components) ? candidate.components : {};
    for (const [cid, spec] of Object.entries(patch.components)) {
      if (cid === "__proto__" || cid === "constructor" || cid === "prototype") {
        throw new PlenaryError(`forbidden component key: ${cid}`, { code: "bad-request" });
      }
      if (spec === null) {
        delete candidate.components[cid];
      } else if (isPlainObject(spec)) {
        if (isPlainObject(candidate.components[cid])) {
          deepMergePatchObject(candidate.components[cid], spec);
        } else {
          candidate.components[cid] = { id: cid, ...structuredClone(spec) };
        }
      } else {
        throw new PlenaryError(`patch.components[${cid}] must be an object or null`, { code: "bad-request" });
      }
    }
  }

  if (patch.variants !== undefined) {
    if (!isPlainObject(patch.variants)) {
      throw new PlenaryError("patch.variants must be a plain object", { code: "bad-request" });
    }
    for (const [cid, varMap] of Object.entries(patch.variants)) {
      const comp = candidate.components?.[cid];
      if (!comp) {
        throw new PlenaryError(`component not found for variant patch: ${cid}`, { code: "not-found" });
      }
      if (!isPlainObject(varMap)) {
        throw new PlenaryError(`patch.variants[${cid}] must be a plain object`, { code: "bad-request" });
      }
      comp.variants = isPlainObject(comp.variants) ? comp.variants : {};
      deepMergePatchObject(comp.variants, varMap);
      if (Object.keys(comp.variants).length === 0) delete comp.variants;
    }
  }

  if (patch.addNodes !== undefined) {
    if (!Array.isArray(patch.addNodes)) {
      throw new PlenaryError("patch.addNodes must be an array", { code: "bad-request" });
    }
    for (const rawNode of patch.addNodes) {
      if (!isPlainObject(rawNode) || typeof rawNode.id !== "string" || !rawNode.id.trim()) {
        throw new PlenaryError("each entry in patch.addNodes must be a node object with an id", { code: "bad-request" });
      }
      const next = structuredClone(rawNode);
      stamp(next);
      candidate.nodes[next.id] = next;
    }
  }

  const removals = [
    ...(Array.isArray(patch.removeNodes) ? patch.removeNodes : []),
    ...(Array.isArray(patch.deleteNodes) ? patch.deleteNodes : []),
  ];
  for (const nid of removals) {
    if (typeof nid !== "string" || !nid.trim()) {
      throw new PlenaryError("node ids in removeNodes/deleteNodes must be non-empty strings", { code: "bad-request" });
    }
    if (nid === candidate.rootId) {
      throw new PlenaryError("cannot delete the artboard root node", { code: "bad-request" });
    }
    delete candidate.nodes[nid];
  }

  if (patch.nodes !== undefined) {
    if (!isPlainObject(patch.nodes)) {
      throw new PlenaryError("patch.nodes must be a plain object", { code: "bad-request" });
    }
    for (const [nid, spec] of Object.entries(patch.nodes)) {
      if (nid === "__proto__" || nid === "constructor" || nid === "prototype") {
        throw new PlenaryError(`forbidden node key: ${nid}`, { code: "bad-request" });
      }
      if (spec === null) {
        if (nid === candidate.rootId) {
          throw new PlenaryError("cannot delete the artboard root node", { code: "bad-request" });
        }
        delete candidate.nodes[nid];
      } else if (isPlainObject(spec)) {
        const existingNode = candidate.nodes[nid];
        if (existingNode) {
          deepMergePatchObject(existingNode, spec);
          stamp(existingNode);
        } else {
          const created = { id: nid, ...structuredClone(spec) };
          stamp(created);
          candidate.nodes[nid] = created;
        }
      } else {
        throw new PlenaryError(`patch.nodes[${nid}] must be an object or null`, { code: "bad-request" });
      }
    }
  }

  assertUiAst(candidate, "patched UI-AST is invalid");
  return candidate;
}

/**
 * The artboard pointer of a live element, or a structured error when there is none or it is malformed.
 * @param {any} doc
 * @param {string} id
 */
function requireArtboard(doc, id) {
  const el = doc.get(id);
  if (!el) throw new PlenaryError(`artboard not found: ${id}`, { code: "not-found", details: { id } });
  const pointer = artboardOf(el);
  if (!pointer) {
    throw new PlenaryError(`element ${id} is not a valid ui-ast-v1 artboard`, { code: "bad-request", details: { id, type: el.type } });
  }
  return { el, pointer };
}

/**
 * Validate an optional caller-supplied poster image.
 * @param {{ posterBytes?: Uint8Array, posterBase64?: string }} opts
 * @returns {Uint8Array | null}
 */
function resolveSuppliedPoster({ posterBytes, posterBase64 }) {
  if (posterBytes === undefined && posterBase64 === undefined) return null;
  if (posterBytes !== undefined && posterBase64 !== undefined) {
    throw new PlenaryError("specify at most one of posterBytes or posterBase64", { code: "bad-request" });
  }
  let bytes = posterBytes;
  if (posterBase64 !== undefined) {
    if (typeof posterBase64 !== "string" || !posterBase64.trim()) {
      throw new PlenaryError("posterBase64 must be a non-empty base64 string", { code: "bad-request" });
    }
    bytes = new Uint8Array(Buffer.from(posterBase64.trim(), "base64"));
  } else if (!(bytes instanceof Uint8Array)) {
    throw new PlenaryError("posterBytes must be a Uint8Array", { code: "bad-request" });
  }
  const kind = blobKind(bytes);
  if (!kind || !IMAGE_KINDS.has(kind)) {
    throw new PlenaryError(`${posterBase64 !== undefined ? "posterBase64 must decode to" : "posterBytes must be"} a valid PNG, JPEG, GIF, or WebP image`, { code: "bad-request" });
  }
  return bytes;
}

/**
 * Facts about a UI-AST's components, without their node trees.
 * @param {any} ast
 */
function summarizeComponents(ast) {
  const instances = new Map();
  const scopes = [ast.nodes, ...Object.values(ast.components).map(c => c.nodes)];
  for (const nodes of scopes) {
    for (const node of Object.values(nodes)) {
      if (node.type === "instance" && !node.isDeleted) instances.set(node.componentId, (instances.get(node.componentId) ?? 0) + 1);
    }
  }
  return Object.values(ast.components).map(comp => ({
    id: comp.id,
    name: comp.name ?? comp.id,
    rootId: comp.rootId,
    defaultVariant: comp.defaultVariant ?? null,
    variants: Object.keys(comp.variants ?? {}),
    nodes: Object.values(comp.nodes).filter(n => !n.isDeleted).map(n => ({ id: n.id, type: n.type, ...(n.slot ? { slot: n.slot } : {}) })),
    instanceCount: instances.get(comp.id) ?? 0,
  }));
}

/**
 * Live nodes a person edited or locked, which a patch will not overwrite.
 * @param {any} ast
 */
function humanEditedNodesOf(ast) {
  const out = [];
  for (const node of Object.values(ast.nodes)) {
    const prov = node.provenance;
    if (node.isDeleted || !prov) continue;
    const by = prov.lastEditedBy;
    const human = typeof by === "string" && /^(?:human|user)(?::|$)/.test(by);
    if (!human && prov.lockedByUser !== true && !prov.humanEditedProps?.length) continue;
    out.push({
      id: node.id,
      type: node.type,
      lastEditedBy: by ?? null,
      lockedByUser: prov.lockedByUser === true,
      humanEditedProps: [...(prov.humanEditedProps ?? [])],
    });
  }
  return out;
}

/** The root's direct children, in order, for an overview of an artboard. @param {any} ast */
function summarizeTopLevelNodes(ast) {
  const children = buildChildrenMap(ast.nodes);
  const liveChildren = (/** @type {string} */ id) => (children.get(id) ?? []).filter(n => !n.isDeleted);
  return liveChildren(ast.rootId).map(n => ({
    id: n.id,
    type: n.type,
    ...(n.name ? { name: n.name } : {}),
    ...(n.componentId ? { componentId: n.componentId } : {}),
    ...(typeof n.text === "string" && n.text ? { text: n.text.length > 80 ? `${n.text.slice(0, 79)}…` : n.text } : {}),
    childCount: liveChildren(n.id).length,
  }));
}

/**
 * A clear spot for a copy of `el`: right, below, left or above it, else the nearest edge of the whole board.
 * @param {any} doc
 * @param {any} notes
 * @param {any} el
 * @returns {{ x: number, y: number }}
 */
function placeBeside(doc, notes, el) {
  const box = bounds(el);
  const size = { width: box.w, height: box.h, gap: DUPLICATE_GAP };
  const beside = [
    { x: box.x + box.w + DUPLICATE_GAP, y: box.y },
    { x: box.x, y: box.y + box.h + DUPLICATE_GAP },
    { x: box.x - box.w - DUPLICATE_GAP, y: box.y },
    { x: box.x, y: box.y - box.h - DUPLICATE_GAP },
  ].map(p => ({ x: Math.round(p.x), y: Math.round(p.y) }));
  let spot = null;
  for (const near of beside) {
    const clear = findClearRect(doc, notes, { ...size, near });
    spot ??= clear;
    if (clear.x === near.x && clear.y === near.y) { spot = clear; break; }
  }
  // A turned element's box is bigger than the element: keep its offset inside the box.
  return { x: spot.x + (el.x - box.x), y: spot.y + (el.y - box.y) };
}

/**
 * Render an artboard's poster, at twice its size unless the caller chose a scale or the result would be too big.
 * @param {{ ast: any, boardTokens: any, width: number, height: number, rasterizerOptions?: Record<string, any>, signal?: AbortSignal }} opts
 */
async function renderPoster({ ast, boardTokens, width, height, rasterizerOptions, signal }) {
  const { scale = posterScaleFor(width, height), ...rest } = rasterizerOptions ?? {};
  const rendered = await rasterizeArtboard({ format: "png", scale, signal, ...rest, ast, boardTokens, width, height });
  return rendered.bytes;
}

/**
 * @param {string} id
 * @param {any} expected the element this change was based on (null: none)
 * @param {any} actual the element on the board now (null: none)
 */
function artboardConflict(id, expected, actual) {
  const was = artboardOf(expected), is = artboardOf(actual);
  const at = (el, ab) => (el ? `rev ${ab?.rev ?? "?"} / v${el.version}` : "no artboard");
  return new PlenaryError(
    `version conflict on artboard ${id}: another change reached it first (expected ${at(expected, was)}, actual ${at(actual, is)})`,
    {
      code: "version-conflict",
      details: {
        id,
        expectedVersion: expected?.version ?? null,
        actualVersion: actual?.version ?? null,
        expectedRev: was?.rev ?? null,
        actualRev: is?.rev ?? null,
        expectedAstSha256: was?.astSha256 ?? null,
        actualAstSha256: is?.astSha256 ?? null,
      },
    },
  );
}

/**
 * Publish one artboard element and make sure the room kept it. It goes out with YIELD_NONCE: of two agents' writes
 * at the same version the first one sequenced wins, and a person's edit beats either. Call it inside `whenSettled`.
 * @param {any} session
 * @param {any} nextEl
 * @param {any} prev the live element it replaces (null: none)
 * @param {{ signal?: AbortSignal }} opts
 */
async function publishArtboard(session, nextEl, prev, { signal }) {
  const before = prev ? clone(prev) : null;
  nextEl.versionNonce = YIELD_NONCE;
  const { opId, seq, sent, lost } = await session.commitConfirmed("board", [nextEl], [nextEl.id], { signal });
  if (lost.length > 0) throw artboardConflict(nextEl.id, before, lost[0].room?.isDeleted ? null : lost[0].room);
  return { el: sent[0], prev: before, opId, seq };
}

/** What `changeArtboard` did, for the caller. @param {string} boardId @param {any} written */
function changedResult(boardId, { el, seq, opId, previousAstSha256 }) {
  const { rev, astSha256, width, height } = el.customData.artboard;
  return { board: boardId, id: el.id, seq, opId, rev, previousAstSha256, astSha256, fileId: el.fileId, width, height };
}

/**
 * @param {{
 *   baseUrl: string,
 *   timeoutMs: number,
 *   sessionPool: import("./session-pool.js").BoardSessionPool,
 *   withBoardSession: (board: string, fn: (session: any) => Promise<any>, opts?: { signal?: AbortSignal }) => Promise<any>,
 *   putBlob: ReturnType<typeof import("./blob-http.js").createPutBlob>,
 *   finishWrite: ReturnType<typeof import("./write-changelog.js").createFinishWrite>,
 *   blobs: {
 *     uploadBlob: (opts: { board: string, bytes: Uint8Array, signal?: AbortSignal }) => Promise<{ fileId: string }>,
 *     downloadBlob: (opts: { board: string, fileId: string, signal?: AbortSignal }) => Promise<Uint8Array>,
 *     uploadAstBlob: (opts: { board: string, bytes: Uint8Array, signal?: AbortSignal }) => Promise<any>,
 *     downloadAstBlob: (opts: { board: string, astSha256: string, signal?: AbortSignal }) => Promise<{ ast: any }>,
 *   },
 * }} deps `blobs` are the finished client's own blob methods, so replacing one on the client also changes it here
 */
export function createArtboardClient({ baseUrl, timeoutMs, sessionPool, withBoardSession, putBlob, finishWrite, blobs }) {
  /**
   * The confirmed artboard element and its pointer.
   * @param {string} boardId
   * @param {string} id
   * @param {{ signal?: AbortSignal }} [opts]
   */
  function readPointer(boardId, id, { signal } = {}) {
    return withBoardSession(boardId, ({ replica, whenSettled }) => whenSettled("board", [id], () => {
      const { el, pointer } = requireArtboard(replica.streams.board, id);
      return { el: clone(el), pointer: clone(pointer) };
    }, { signal }), { signal });
  }

  /**
   * Read an artboard, change its AST, and publish the AST and a fresh poster in one element op, as one turn.
   * @param {{
   *   boardId: string,
   *   targetId: string,
   *   baseVersion?: number,
   *   baseRev?: number,
   *   suppliedPoster: Uint8Array | null,
   *   rasterizerOptions?: Record<string, any>,
   *   changelog: { thread: string } | null,
   *   change: (ast: any) => { ast: any, width?: number, height?: number },
   *   signal?: AbortSignal,
   * }} opts `change` returns the new AST, and a size when the artboard takes the document's.
   */
  function changeArtboard({ boardId, targetId, baseVersion, baseRev, suppliedPoster, rasterizerOptions, changelog, change, signal }) {
    return sessionPool.withTurn(boardId, [targetId], async () => {
      // 1. Read the current pointer from the live board
      const read = await withBoardSession(boardId, ({ replica, whenSettled }) => whenSettled("board", [targetId], () => {
        const doc = replica.streams.board;
        const { el, pointer } = requireArtboard(doc, targetId);
        if (baseVersion !== undefined && el.version !== baseVersion) {
          throw new PlenaryError(
            `version conflict on artboard ${targetId} (expected version ${baseVersion}, actual ${el.version})`,
            { code: "version-conflict", details: { id: targetId, expectedVersion: baseVersion, actualVersion: el.version } },
          );
        }
        if (baseRev !== undefined && pointer.rev !== baseRev) {
          throw new PlenaryError(
            `version conflict on artboard ${targetId} (expected rev ${baseRev}, actual ${pointer.rev})`,
            { code: "version-conflict", details: { id: targetId, expectedRev: baseRev, actualRev: pointer.rev } },
          );
        }
        if (changelog) assertReplyThread(replica, changelog.thread);
        return { el: clone(el), pointer: clone(pointer), boardTokens: doc.appState?.herdr?.tokens ?? null };
      }, { signal }), { signal });

      // 2. Download the current AST and change it
      const { ast: currentAst } = await blobs.downloadAstBlob({ board: boardId, astSha256: read.pointer.astSha256, signal });
      const next = change(currentAst);
      const { sha256: astSha256, bytes: astBytes } = encodeAstBlob(next.ast);
      const width = next.width ?? read.pointer.width;
      const height = next.height ?? read.pointer.height;

      // 3. Rasterize and upload; nothing on the board has changed yet
      const poster = suppliedPoster
        ?? await renderPoster({ ast: next.ast, boardTokens: read.boardTokens, width, height, rasterizerOptions, signal });
      await blobs.uploadAstBlob({ board: boardId, bytes: astBytes, signal });
      const { fileId } = await blobs.uploadBlob({ board: boardId, bytes: poster, signal });

      // 4. Verify the pointer has not changed since the read and update it in one op
      const written = await withBoardSession(boardId, session => session.whenSettled("board", [targetId], async () => {
        const live = session.replica.streams.board.get(targetId);
        if (!live || live.version !== read.el.version || live.versionNonce !== read.el.versionNonce) {
          throw artboardConflict(targetId, read.el, live);
        }
        const nextEl = clone(live);
        nextEl.fileId = fileId;
        if (next.width !== undefined) nextEl.width = width;
        if (next.height !== undefined) nextEl.height = height;
        nextEl.customData = {
          ...nextEl.customData,
          artboard: { ...read.pointer, astSha256, rev: read.pointer.rev + 1, width, height },
        };
        return publishArtboard(session, touch(nextEl), live, { signal });
      }, { signal }), { signal });
      return { ...written, previousAstSha256: read.pointer.astSha256 };
    }, { signal });
  }

  /**
   * After an artboard write: record the run, post the changelog, and add both to the result.
   * @param {{
   *   boardId: string, written: { el: any, prev: any, opId: string }, result: Record<string, any>, recordAiRun: any,
   *   summary?: string, triggerThreadId?: string, defaultSummary: string,
   *   changelog: { thread: string, text: string | null, label: string } | null, signal?: AbortSignal,
   * }} opts
   */
  async function finishArtboard({ boardId, written, result, recordAiRun, summary, triggerThreadId, defaultSummary, changelog, signal }) {
    const { run, posted } = await finishWrite({
      boardId,
      recordAiRun,
      summary,
      triggerThreadId,
      defaultSummary,
      inverseOps: [{ stream: "board", op: { elements: [buildInverseElement(written.prev, written.el)] } }],
      replies: changelog ? [changelog] : [],
      committed: { elementsOpId: written.opId, artboardId: written.el.id, rev: result.rev, astSha256: result.astSha256 },
      signal,
    });
    return { ...result, ...run, ...(posted.length ? { reply: posted[0] } : {}) };
  }

  return {
    /**
     * Upload a `PLAST1\0` UI-AST blob addressed by its 64-hex SHA-256 hash.
     * Never sends the bearer token on blob HTTP requests.
     * @param {{ board?: string, ast?: any, bytes?: Uint8Array, signal?: AbortSignal }} [opts]
     */
    async uploadAstBlob({ board, ast, bytes, signal } = {}) {
      const boardId = assertBoardId(board);
      if ((ast === undefined) === (bytes === undefined)) {
        throw new PlenaryError("uploadAstBlob requires exactly one of ast or bytes", { code: "bad-request" });
      }
      /** @type {Uint8Array} */
      let buf;
      /** @type {string} */
      let sha256;
      if (ast !== undefined) {
        const encoded = encodeAstBlob(ast);
        buf = encoded.bytes;
        sha256 = encoded.sha256;
      } else {
        if (!(bytes instanceof Uint8Array)) {
          throw new PlenaryError("bytes must be a Uint8Array", { code: "bad-request" });
        }
        buf = bytes;
        sha256 = createHash("sha256").update(buf).digest("hex");
        try {
          checkBlob(sha256, buf);
        } catch (err) {
          throw new PlenaryError(err?.message ?? String(err), { code: err?.code ?? "bad-ast" });
        }
      }
      if (buf.byteLength > MAX_AST_BLOB_BYTES) {
        throw new PlenaryError(`AST blob exceeds max size (${buf.byteLength} > ${MAX_AST_BLOB_BYTES} bytes)`, { code: "too-large" });
      }

      const signedUrl = await withBoardSession(boardId, async session => {
        return session.requestBlobUrl(sha256, { put: true, signal });
      }, { signal });

      const resolvedUrl = new URL(signedUrl, `${baseUrl}/`).href;
      const res = await putBlob(resolvedUrl, buf, { mimeType: BLOB_MIME.ast, label: "AST blob", signal });
      return {
        astSha256: sha256,
        sha256,
        mimeType: BLOB_MIME.ast,
        bytes: buf.byteLength,
        created: res.status === 201,
      };
    },

    /**
     * Download a `PLAST1\0` UI-AST blob by its 64-hex SHA-256 hash, verifying prefix and hash integrity.
     * Never sends the bearer token on blob HTTP requests.
     * @param {{ board?: string, astSha256?: string, sha256?: string, signal?: AbortSignal }} [opts]
     */
    async downloadAstBlob({ board, astSha256, sha256, signal } = {}) {
      const boardId = assertBoardId(board);
      const targetHash = astSha256 ?? sha256;
      if (!isSha256(targetHash)) {
        throw new PlenaryError("astSha256 must be 64 lowercase hex characters", { code: "bad-request" });
      }
      const signedUrl = await withBoardSession(boardId, async session => {
        return session.requestBlobUrl(targetHash, { put: false, signal });
      }, { signal });

      const resolvedUrl = new URL(signedUrl, `${baseUrl}/`).href;
      const timeoutSig = AbortSignal.timeout(timeoutMs);
      const combinedSignal = signal ? AbortSignal.any([timeoutSig, signal]) : timeoutSig;
      let res;
      try {
        // Blob requests NEVER carry the bearer token.
        res = await fetch(resolvedUrl, {
          method: "GET",
          signal: combinedSignal,
        });
      } catch (err) {
        if (signal?.aborted) throw new PlenaryError("request cancelled", { code: "cancelled" });
        if (timeoutSig.aborted) throw new PlenaryError(`AST blob GET timed out after ${timeoutMs}ms`, { code: "timeout" });
        throw new PlenaryError(`AST blob GET failed: ${err?.message ?? err}`, { code: "network-error" });
      }
      if (!res.ok) {
        let parsed = null;
        try { parsed = await res.json(); } catch { /* ignore */ }
        const code = typeof parsed?.error === "string" ? parsed.error : `http-${res.status}`;
        throw new PlenaryError(`AST blob GET failed (${res.status} ${code})`, { code, status: res.status, details: parsed });
      }
      const out = new Uint8Array(await res.arrayBuffer());
      const ast = decodeAstBlob(out, targetHash);
      return { astSha256: targetHash, ast, bytes: out };
    },

    /**
     * Create or update a `ui-ast-v1` artboard pointer element (`type: "image"`) in place.
     * Validates `ast` before any upload or write; an invalid AST or failed render/upload leaves the board unchanged.
     * Fails with `version-conflict` if the artboard changed since it was read, or if another write to it won.
     * @param {{
     *   board?: string,
     *   id?: string,
     *   x?: number,
     *   y?: number,
     *   width?: number,
     *   height?: number,
     *   title?: string,
     *   ast?: any,
     *   posterBytes?: Uint8Array,
     *   posterBase64?: string,
     *   layer?: string,
     *   recordAiRun?: boolean | { summary?: string, triggerThreadId?: string },
     *   triggerThreadId?: string,
     *   summary?: string,
     *   replyToThreadId?: string,
     *   rasterizerOptions?: Record<string, any>,
     *   signal?: AbortSignal,
     * }} [opts]
     */
    async upsertArtboard({
      board,
      id,
      x,
      y,
      width,
      height,
      title,
      ast,
      posterBytes,
      posterBase64,
      layer,
      recordAiRun,
      triggerThreadId,
      summary,
      replyToThreadId,
      rasterizerOptions,
      signal,
    } = {}) {
      const boardId = assertBoardId(board);
      const cleanId = id !== undefined ? assertId(id, "id") : undefined;
      if (title !== undefined && (typeof title !== "string" || title.trim().length === 0 || title.length > 200)) {
        throw new PlenaryError("title must be a non-empty string (max 200 chars)", { code: "bad-request" });
      }
      if (x !== undefined) assertFiniteNum(x, "x");
      if (y !== undefined) assertFiniteNum(y, "y");
      if (width !== undefined) {
        assertFiniteNum(width, "width");
        if (width <= 0) throw new PlenaryError("width must be > 0", { code: "bad-request" });
      }
      if (height !== undefined) {
        assertFiniteNum(height, "height");
        if (height <= 0) throw new PlenaryError("height must be > 0", { code: "bad-request" });
      }

      if (layer !== undefined) assertId(layer, "layer");

      // 1. Validate AST & encode PLAST1\0 blob before any network or rasterizer work
      const { sha256: astSha256, bytes: astBytes } = encodeAstBlob(ast);
      const suppliedPoster = resolveSuppliedPoster({ posterBytes, posterBase64 });
      const changelog = changelogReply({ replyToThreadId, recordAiRun, summary, footer: recordAiRun !== false });
      const targetId = cleanId ?? newId();

      const written = await sessionPool.withTurn(boardId, [targetId], async () => {
        // 2. Inspect live board state for existing element + board tokens
        const { existing, boardTokens } = await withBoardSession(boardId, ({ replica, whenSettled }) => whenSettled("board", [targetId], () => {
          const doc = replica.streams.board;
          const live = doc.get(targetId);
          if (live && live.type !== "image") {
            throw new PlenaryError(`element ${targetId} exists and is not an image/artboard`, { code: "bad-request" });
          }
          if (changelog) assertReplyThread(replica, changelog.thread);
          return { existing: live ? clone(live) : null, boardTokens: doc.appState?.herdr?.tokens ?? null };
        }, { signal }), { signal });

        const elWidth = width ?? existing?.width ?? ast.width;
        const elHeight = height ?? existing?.height ?? ast.height;
        const elTitle = (title !== undefined ? title.trim() : existing?.customData?.artboard?.title) ?? "Artboard";

        // 3. Rasterize poster if not supplied (before any board write)
        const poster = suppliedPoster
          ?? await renderPoster({ ast, boardTokens, width: elWidth, height: elHeight, rasterizerOptions, signal });

        // 4. Upload AST blob and poster blob (before any board write)
        await blobs.uploadAstBlob({ board: boardId, bytes: astBytes, signal });
        const { fileId } = await blobs.uploadBlob({ board: boardId, bytes: poster, signal });

        // 5. Create or patch the single pointer element in one op
        return withBoardSession(boardId, session => session.whenSettled("board", [targetId], async () => {
          const live = session.replica.streams.board.get(targetId);
          // Moving the artboard meanwhile is fine; changing its content or size is not.
          const content = el => canonicalJson(el ? [el.fileId ?? null, el.width, el.height, el.customData?.artboard ?? null] : null);
          if (content(live) !== content(existing)) throw artboardConflict(targetId, existing, live);

          const rev = live ? (artboardOf(live)?.rev ?? 0) + 1 : 1;
          const artboard = { kind: "ui-ast-v1", astSha256, rev, width: elWidth, height: elHeight, title: elTitle };
          let nextEl;
          if (live) {
            nextEl = clone(live);
            nextEl.x = x ?? live.x;
            nextEl.y = y ?? live.y;
            nextEl.width = elWidth;
            nextEl.height = elHeight;
            nextEl.fileId = fileId;
            nextEl.customData = { ...(nextEl.customData ?? {}), ...(layer !== undefined ? { layer } : {}), artboard };
            touch(nextEl);
          } else {
            nextEl = normalizeElement({
              id: targetId,
              type: "image",
              x: x ?? 0,
              y: y ?? 0,
              width: elWidth,
              height: elHeight,
              fileId,
              ...(layer !== undefined ? { layer } : {}),
              customData: { artboard },
            });
          }
          return { ...await publishArtboard(session, nextEl, live, { signal }), created: !live };
        }, { signal }), { signal });
      }, { signal });

      const { artboard } = written.el.customData;
      return finishArtboard({
        boardId,
        written,
        result: {
          board: boardId,
          id: targetId,
          action: written.created ? "created" : "updated",
          seq: written.seq,
          opId: written.opId,
          rev: artboard.rev,
          astSha256,
          fileId: written.el.fileId,
          width: artboard.width,
          height: artboard.height,
          title: artboard.title,
        },
        recordAiRun,
        summary,
        triggerThreadId: triggerThreadId ?? replyToThreadId,
        defaultSummary: `${written.created ? "Create" : "Update"} artboard "${artboard.title}" (rev ${artboard.rev})`,
        changelog,
        signal,
      });
    },

    /**
     * Download the current AST for an artboard, apply targeted node/style/text/layout/component/variant
     * changes through `mergeUiAst` (preserving `humanEditedProps`, `lockedByUser`, and surviving `nodeId`
     * comment anchors), upload the new AST + refreshed poster, and update the pointer in a single op.
     * Fails with `version-conflict` if the pointer changed since it was read, or if another write to it won.
     * @param {{
     *   board?: string,
     *   artboardId?: string,
     *   id?: string,
     *   patch?: Record<string, any>,
     *   author?: string,
     *   baseVersion?: number,
     *   baseRev?: number,
     *   posterBytes?: Uint8Array,
     *   posterBase64?: string,
     *   recordAiRun?: boolean | { summary?: string, triggerThreadId?: string },
     *   triggerThreadId?: string,
     *   summary?: string,
     *   replyToThreadId?: string,
     *   rasterizerOptions?: Record<string, any>,
     *   signal?: AbortSignal,
     * }} [opts]
     */
    async patchArtboardNodes({
      board,
      artboardId,
      id,
      patch,
      author = "ai",
      baseVersion,
      baseRev,
      posterBytes,
      posterBase64,
      recordAiRun,
      triggerThreadId,
      summary,
      replyToThreadId,
      rasterizerOptions,
      signal,
    } = {}) {
      const boardId = assertBoardId(board);
      const targetId = assertId(artboardId ?? id, "artboardId");
      if (!isPlainObject(patch)) {
        throw new PlenaryError("patch must be a plain object", { code: "bad-request" });
      }
      if (typeof author !== "string" || !author.trim()) {
        throw new PlenaryError("author must be a non-empty string", { code: "bad-request" });
      }
      if (baseVersion !== undefined) assertNonNegInt(baseVersion, "baseVersion");
      if (baseRev !== undefined) assertNonNegInt(baseRev, "baseRev");

      const suppliedPoster = resolveSuppliedPoster({ posterBytes, posterBase64 });
      const changelog = changelogReply({ replyToThreadId, recordAiRun, summary, footer: recordAiRun !== false });

      const written = await changeArtboard({
        boardId,
        targetId,
        baseVersion,
        baseRev,
        suppliedPoster,
        rasterizerOptions,
        changelog,
        signal,
        change: currentAst => {
          // mergeUiAst protects humanEditedProps and lockedByUser
          const candidateAst = buildPatchedCandidateAst(currentAst, patch, author.trim());
          const ast = withUiAstErrors("failed to merge UI-AST patch", () => mergeUiAst(currentAst, currentAst, candidateAst));
          return { ast, width: ast.width, height: ast.height };
        },
      });
      return finishArtboard({
        boardId,
        written,
        result: changedResult(boardId, written),
        recordAiRun,
        summary,
        triggerThreadId: triggerThreadId ?? replyToThreadId,
        defaultSummary: `Patch artboard ${targetId} (rev ${written.el.customData.artboard.rev})`,
        changelog,
        signal,
      });
    },

    /**
     * Render a PNG preview of either a native vector frame (or full board) or a `ui-ast-v1` artboard.
     * Inlines board image blobs as `data:` URIs before air-gapped rasterization.
     * @param {{
     *   board?: string,
     *   frameId?: string,
     *   artboardId?: string,
     *   width?: number,
     *   height?: number,
     *   theme?: "light" | "dark",
     *   page?: "board" | "white",
     *   padding?: number,
     *   scale?: number,
     *   rasterizerOptions?: Record<string, any>,
     *   signal?: AbortSignal,
     * }} [opts]
     */
    async renderFramePreview({
      board,
      frameId,
      artboardId,
      width,
      height,
      theme = "light",
      page = "board",
      padding,
      scale = 1,
      rasterizerOptions,
      signal,
    } = {}) {
      const boardId = assertBoardId(board);
      const cleanFrameId = frameId !== undefined ? assertId(frameId, "frameId") : undefined;
      const cleanArtboardId = artboardId !== undefined ? assertId(artboardId, "artboardId") : undefined;
      if (cleanFrameId && cleanArtboardId) {
        throw new PlenaryError("specify at most one of frameId or artboardId", { code: "bad-request" });
      }
      if (theme !== "light" && theme !== "dark") {
        throw new PlenaryError("theme must be 'light' or 'dark'", { code: "bad-request" });
      }
      if (page !== "board" && page !== "white") {
        throw new PlenaryError("page must be 'board' or 'white'", { code: "bad-request" });
      }

      const targetInfo = await withBoardSession(boardId, async ({ replica }) => {
        const doc = replica.streams.board;
        const boardTokens = doc.appState?.herdr?.tokens ?? null;
        if (cleanArtboardId) {
          const { el, pointer } = requireArtboard(doc, cleanArtboardId);
          return { mode: "artboard", el: clone(el), astSha256: pointer.astSha256, boardTokens };
        }
        if (cleanFrameId) {
          const el = doc.get(cleanFrameId);
          if (!el) throw new PlenaryError(`frame not found: ${cleanFrameId}`, { code: "not-found" });
          const pointer = artboardOf(el);
          if (pointer) return { mode: "artboard", el: clone(el), astSha256: pointer.astSha256, boardTokens };
          if (el.type !== "frame") {
            throw new PlenaryError(`element ${cleanFrameId} is not a frame or artboard`, { code: "bad-request" });
          }
        }
        const imageFileIds = new Set();
        for (const el of doc.visible()) {
          if (el.type === "image" && isSha1(el.fileId) && !doc.files?.[el.fileId]) {
            imageFileIds.add(el.fileId);
          }
        }
        return { mode: "frame", doc, imageFileIds: [...imageFileIds], boardTokens };
      }, { signal });

      if (targetInfo.mode === "artboard") {
        const { ast } = await blobs.downloadAstBlob({
          board: boardId,
          astSha256: targetInfo.astSha256,
          signal,
        });
        const ab = targetInfo.el.customData.artboard;
        const rendered = await rasterizeArtboard({
          ast,
          boardTokens: targetInfo.boardTokens,
          width: width ?? ab.width ?? ast.width,
          height: height ?? ab.height ?? ast.height,
          format: "png",
          scale,
          signal,
          ...(rasterizerOptions ?? {}),
        });
        return {
          board: boardId,
          targetType: "artboard",
          artboardId: targetInfo.el.id,
          astSha256: targetInfo.astSha256,
          mimeType: rendered.mimeType,
          width: rendered.width,
          height: rendered.height,
          bytes: rendered.bytes.byteLength,
          data: Buffer.from(rendered.bytes).toString("base64"),
        };
      }

      // Download and inline any board image blobs as data: URIs before rendering
      /** @type {Record<string, Uint8Array>} */
      const inlinedFiles = {};
      for (const fileId of targetInfo.imageFileIds) {
        try {
          inlinedFiles[fileId] = await blobs.downloadBlob({ board: boardId, fileId, signal });
        } catch {
          // Skip missing/unavailable blobs rather than crashing an unrelated frame render
        }
      }

      const rendered = await rasterizeFrame({
        doc: targetInfo.doc,
        frameId: cleanFrameId,
        files: inlinedFiles,
        width,
        height,
        theme,
        page,
        padding,
        format: "png",
        scale,
        signal,
        ...(rasterizerOptions ?? {}),
      });
      return {
        board: boardId,
        targetType: cleanFrameId ? "frame" : "board",
        ...(cleanFrameId ? { frameId: cleanFrameId } : {}),
        mimeType: rendered.mimeType,
        width: rendered.width,
        height: rendered.height,
        bytes: rendered.bytes.byteLength,
        data: Buffer.from(rendered.bytes).toString("base64"),
      };
    },

    /**
     * Export a `ui-ast-v1` artboard to React + Tailwind (`"react-tailwind"`) or HTML + CSS (`"html-css"`).
     * @param {{ board?: string, artboardId?: string, id?: string, format?: "react-tailwind" | "html-css" | string, componentName?: string, title?: string, signal?: AbortSignal }} [opts]
     */
    async exportArtboardCode({ board, artboardId, id, format = "react-tailwind", componentName, title, signal } = {}) {
      const boardId = assertBoardId(board);
      const targetId = assertId(artboardId ?? id, "artboardId");
      if (typeof format !== "string" || !EXPORT_FORMATS.has(format)) {
        throw new PlenaryError("format must be one of: react-tailwind, html-css", { code: "bad-request" });
      }
      const snap = await withBoardSession(boardId, async ({ replica }) => {
        const doc = replica.streams.board;
        return {
          astSha256: requireArtboard(doc, targetId).pointer.astSha256,
          boardTokens: doc.appState?.herdr?.tokens ?? null,
        };
      }, { signal });

      const { ast } = await blobs.downloadAstBlob({ board: boardId, astSha256: snap.astSha256, signal });
      const cssTokens = extractCssTokens(snap.boardTokens);
      if (format === "react-tailwind") {
        let out;
        try {
          out = emitReactTailwind(ast, {
            ...(cssTokens ? { tokens: cssTokens } : {}),
            ...(componentName !== undefined ? { componentName } : {}),
          });
        } catch (err) {
          throw new PlenaryError(err?.message ?? String(err), { code: "bad-request" });
        }
        return {
          board: boardId,
          artboardId: targetId,
          format,
          astSha256: snap.astSha256,
          ...out,
        };
      }
      const out = emitHtmlCss(ast, {
        ...(cssTokens ? { tokens: cssTokens } : {}),
        ...(title !== undefined ? { title } : {}),
      });
      return {
        board: boardId,
        artboardId: targetId,
        format,
        astSha256: snap.astSha256,
        ...out,
      };
    },

    /**
     * Read one artboard: its place on the board, its verified and decoded UI-AST, its components, and which nodes people edited.
     * @param {{ board?: string, artboardId?: string, id?: string, signal?: AbortSignal }} [opts]
     */
    async readArtboard({ board, artboardId, id, signal } = {}) {
      const boardId = assertBoardId(board);
      const targetId = assertId(artboardId ?? id, "artboardId");
      const { el, pointer } = await readPointer(boardId, targetId, { signal });
      const { ast } = await blobs.downloadAstBlob({ board: boardId, astSha256: pointer.astSha256, signal });
      return {
        artboardId: targetId,
        title: pointer.title ?? null,
        bounds: { x: el.x, y: el.y, width: el.width, height: el.height },
        astSha256: pointer.astSha256,
        rev: pointer.rev,
        ast,
        components: summarizeComponents(ast),
        nodeCount: Object.values(ast.nodes).filter(n => !n.isDeleted).length,
        humanEditedNodes: humanEditedNodesOf(ast),
      };
    },

    /**
     * What an agent needs to know before designing on a board: DESIGN.md, tokens, every artboard in outline, and named frames.
     * An artboard that can't be read is listed with its own `error`.
     * @param {{ board?: string, signal?: AbortSignal }} [opts]
     */
    async getDesignContext({ board, signal } = {}) {
      const boardId = assertBoardId(board);
      // One session for the whole read, however many blobs it takes.
      return withBoardSession(boardId, async ({ replica }) => {
        const doc = replica.streams.board;
        const stored = doc.appState?.herdr?.tokens;
        const { designMd = null, ...tokens } = isPlainObject(stored) ? structuredClone(stored) : {};
        const live = doc.live().slice().sort((a, b) => (a.id < b.id ? -1 : 1));
        const frames = live.filter(el => el.type === "frame" && typeof el.name === "string" && el.name.trim())
          .map(el => ({ id: el.id, name: el.name, x: el.x, y: el.y, width: el.width, height: el.height }));
        const targets = live.filter(el => el.type === "image" && el.customData?.artboard !== undefined).map(el => clone(el));

        /** @type {any[]} */
        const artboards = new Array(targets.length);
        let next = 0;
        const readNext = async () => {
          while (next < targets.length) {
            const i = next++;
            const el = targets[i];
            const raw = el.customData.artboard;
            const entry = {
              id: el.id,
              title: typeof raw?.title === "string" ? raw.title : null,
              width: el.width,
              height: el.height,
            };
            try {
              const pointer = artboardOf(el);
              if (!pointer) throw new PlenaryError(`element ${el.id} is not a valid ui-ast-v1 artboard`, { code: "bad-request" });
              const { ast } = await blobs.downloadAstBlob({ board: boardId, astSha256: pointer.astSha256, signal });
              artboards[i] = {
                ...entry,
                components: Object.values(ast.components).map(c => c.name ?? c.id),
                nodes: summarizeTopLevelNodes(ast),
              };
            } catch (err) {
              if (signal?.aborted) throw err;
              artboards[i] = {
                ...entry,
                components: [],
                nodes: [],
                error: { message: err?.message ?? String(err), code: err?.code ?? "read-failed" },
              };
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(AST_READ_CONCURRENCY, targets.length) }, readNext));
        return { designMd, tokens: isPlainObject(stored) ? tokens : null, artboards, frames };
      }, { signal });
    },

    /**
     * List an artboard's components, or change them: `create_from_node`, `instantiate`, `upsert_variant`, `delete_variant`.
     * A change publishes the new AST and its poster in one element op; if anything before that fails, the board is unchanged.
     * @param {{
     *   board?: string,
     *   artboardId?: string,
     *   id?: string,
     *   action?: string,
     *   nodeId?: string,
     *   name?: string,
     *   componentId?: string,
     *   variantName?: string,
     *   parentId?: string,
     *   order?: string,
     *   layout?: Record<string, any>,
     *   overrides?: Record<string, any>,
     *   baseVersion?: number,
     *   baseRev?: number,
     *   posterBytes?: undefined,
     *   posterBase64?: undefined,
     *   recordAiRun?: boolean | { summary?: string, triggerThreadId?: string },
     *   triggerThreadId?: string,
     *   summary?: string,
     *   replyToThreadId?: string,
     *   rasterizerOptions?: Record<string, any>,
     *   signal?: AbortSignal,
     * }} [opts]
     */
    async manageComponents({
      board,
      artboardId,
      id,
      action,
      nodeId,
      name,
      componentId,
      variantName,
      parentId,
      order,
      layout,
      overrides,
      baseVersion,
      baseRev,
      posterBytes,
      posterBase64,
      recordAiRun,
      triggerThreadId,
      summary,
      replyToThreadId,
      rasterizerOptions,
      signal,
    } = {}) {
      const boardId = assertBoardId(board);
      const targetId = assertId(artboardId ?? id, "artboardId");
      if (typeof action !== "string" || !COMPONENT_ACTIONS.has(action)) {
        throw new PlenaryError(`action must be one of: ${[...COMPONENT_ACTIONS].join(", ")}`, { code: "bad-request" });
      }
      // A caller's image could show something other than the changed document, so the poster is always rendered here.
      if (posterBytes !== undefined || posterBase64 !== undefined) {
        throw new PlenaryError("manageComponents always renders the poster from the changed artboard; posterBytes and posterBase64 are not accepted", { code: "bad-request" });
      }
      if (action === "list") {
        const { pointer } = await readPointer(boardId, targetId, { signal });
        const { ast } = await blobs.downloadAstBlob({ board: boardId, astSha256: pointer.astSha256, signal });
        return { board: boardId, artboardId: targetId, action, rev: pointer.rev, components: summarizeComponents(ast) };
      }

      for (const [key, val] of Object.entries({ nodeId, name, componentId, variantName, parentId, order })) {
        if (val !== undefined) assertString(val, key);
      }
      for (const [key, val] of Object.entries({ layout, overrides })) {
        if (val !== undefined) assertPlainJsonObject(val, key);
      }
      const required = {
        create_from_node: { nodeId, name },
        instantiate: { componentId },
        upsert_variant: { componentId, variantName, overrides },
        delete_variant: { componentId, variantName },
      }[action];
      for (const [key, val] of Object.entries(required)) {
        if (val === undefined) throw new PlenaryError(`${action} requires ${key}`, { code: "bad-request" });
      }
      if (baseVersion !== undefined) assertNonNegInt(baseVersion, "baseVersion");
      if (baseRev !== undefined) assertNonNegInt(baseRev, "baseRev");
      const changelog = changelogReply({ replyToThreadId, recordAiRun, summary, footer: recordAiRun !== false });

      /** @type {Record<string, string>} */
      let made = {};
      const written = await changeArtboard({
        boardId,
        targetId,
        baseVersion,
        baseRev,
        suppliedPoster: null,
        rasterizerOptions,
        changelog,
        signal,
        change: ast => withUiAstErrors(`component ${action} failed`, () => {
          if (action === "create_from_node") {
            const out = createComponentFromNode(ast, nodeId, { name, componentId, variantName });
            made = { componentId: out.componentId, instanceId: out.instanceId };
            return { ast: out.doc };
          }
          if (action === "instantiate") {
            const next = instantiateComponent(ast, componentId, parentId ?? ast.rootId, { variant: variantName, order, layout, overrides, nodeId });
            made = { componentId, instanceId: Object.keys(next.nodes).find(nid => !Object.hasOwn(ast.nodes, nid)) };
            return { ast: next };
          }
          made = { componentId, variantName };
          return {
            ast: action === "upsert_variant"
              ? upsertComponentVariant(ast, componentId, variantName, overrides)
              : deleteComponentVariant(ast, componentId, variantName),
          };
        }),
      });
      return finishArtboard({
        boardId,
        written,
        result: { ...changedResult(boardId, written), action, ...made },
        recordAiRun,
        summary,
        triggerThreadId: triggerThreadId ?? replyToThreadId,
        defaultSummary: `Component ${action} on artboard ${targetId}: ${made.componentId}${made.variantName ? ` / ${made.variantName}` : ""} (rev ${written.el.customData.artboard.rev})`,
        changelog,
        signal,
      });
    },

    /**
     * Copy an artboard under a new element id. Both share the same content-addressed AST and poster.
     * Without `x` and `y` the copy goes beside the source, clear of everything else; one alone keeps the source's other coordinate.
     * @param {{ board?: string, artboardId?: string, id?: string, x?: number, y?: number, title?: string, signal?: AbortSignal }} [opts]
     */
    async duplicateArtboard({ board, artboardId, id, x, y, title, signal } = {}) {
      const boardId = assertBoardId(board);
      const sourceId = assertId(artboardId ?? id, "artboardId");
      if (x !== undefined) assertFiniteNum(x, "x");
      if (y !== undefined) assertFiniteNum(y, "y");
      if (title !== undefined && (typeof title !== "string" || !title.trim() || title.length > MAX_TITLE_CHARS)) {
        throw new PlenaryError(`title must be a non-empty string (max ${MAX_TITLE_CHARS} chars)`, { code: "bad-request" });
      }
      const { pointer: read } = await readPointer(boardId, sourceId, { signal });
      // Check the content before copying a reference to it.
      await blobs.downloadAstBlob({ board: boardId, astSha256: read.astSha256, signal });

      return withBoardSession(boardId, ({ replica, commitOp, whenSettled }) => whenSettled("board", [sourceId], async () => {
        const doc = replica.streams.board;
        const { el: source, pointer } = requireArtboard(doc, sourceId);
        if (pointer.astSha256 !== read.astSha256) {
          throw new PlenaryError(`version conflict on artboard ${sourceId}: it changed while it was being copied`, {
            code: "version-conflict",
            details: { id: sourceId, expectedRev: read.rev, actualRev: pointer.rev },
          });
        }
        const at = x === undefined && y === undefined
          ? placeBeside(doc, replica.streams.notes, source)
          : { x: x ?? source.x, y: y ?? source.y };
        const copyTitle = title !== undefined ? title.trim() : `${pointer.title ?? "Artboard"} copy`.slice(0, MAX_TITLE_CHARS);
        const copy = {
          ...clone(source),
          id: newId(),
          ...at,
          frameId: null,
          groupIds: [],
          boundElements: null,
          customData: { ...clone(source.customData), artboard: { ...clone(pointer), rev: 1, title: copyTitle } },
          version: 1,
          updated: Date.now(),
        };
        const { opId, seq } = await commitOp("board", { elements: [copy] }, { signal });
        return {
          board: boardId,
          id: copy.id,
          artboardId: copy.id,
          sourceArtboardId: sourceId,
          seq,
          opId,
          rev: 1,
          title: copyTitle,
          x: copy.x,
          y: copy.y,
          width: copy.width,
          height: copy.height,
          astSha256: pointer.astSha256,
          fileId: copy.fileId,
        };
      }, { signal }), { signal });
    },

    /**
     * Compare a rendered UIArtboard pixel-by-pixel against a reference screenshot (either a pasted image element on the
     * board via `referenceElementId`, or inline `referenceBytes` / `referenceBase64`). Returns perceptual `matchScore`,
     * `mae`, `rmse`, `diffPixelPct`, per-quadrant error hotspots, top color palettes, and a 3-panel diff heatmap PNG.
     * @param {{
     *   board?: string,
     *   artboardId?: string,
     *   referenceElementId?: string,
     *   referenceBase64?: string,
     *   referenceBytes?: Uint8Array,
     *   threshold?: number,
     *   scale?: number,
     *   maxDimension?: number,
     *   signal?: AbortSignal,
     * }} [opts]
     */
    async compareArtboardToReference({
      board,
      artboardId,
      referenceElementId,
      referenceBase64,
      referenceBytes,
      threshold = 18,
      scale = 1,
      maxDimension = 1600,
      signal,
    } = {}) {
      const boardId = assertBoardId(board);
      const cleanArtboardId = assertId(artboardId, "artboardId");
      if (typeof threshold !== "number" || !Number.isFinite(threshold) || threshold < 0 || threshold > 255) {
        throw new PlenaryError("threshold must be a finite number between 0 and 255", { code: "bad-request" });
      }
      const refSources = [referenceElementId !== undefined, referenceBase64 !== undefined, referenceBytes !== undefined].filter(Boolean).length;
      if (refSources !== 1) {
        throw new PlenaryError("provide exactly one of referenceElementId, referenceBase64, or referenceBytes", { code: "bad-request" });
      }

      const targetInfo = await withBoardSession(boardId, async ({ replica }) => {
        const doc = replica.streams.board;
        const boardTokens = doc.appState?.herdr?.tokens ?? null;
        const { el, pointer } = requireArtboard(doc, cleanArtboardId);
        let refFileId = null;
        let refInlineDataUrl = null;
        if (referenceElementId !== undefined) {
          const refId = assertId(referenceElementId, "referenceElementId");
          const refEl = doc.get(refId);
          if (!refEl) throw new PlenaryError(`reference element not found: ${refId}`, { code: "not-found" });
          if (refEl.type !== "image") {
            throw new PlenaryError(`reference element ${refId} must be an image (got ${refEl.type})`, { code: "bad-request" });
          }
          if (isSha1(refEl.fileId)) {
            const inline = doc.files?.[refEl.fileId]?.dataURL;
            if (typeof inline === "string" && inline.startsWith("data:image/")) refInlineDataUrl = inline;
            else refFileId = refEl.fileId;
          } else {
            throw new PlenaryError(`reference image ${refId} has no saved fileId`, { code: "bad-request" });
          }
        }
        return { el: clone(el), pointer: clone(pointer), boardTokens, refFileId, refInlineDataUrl };
      }, { signal });

      const { ast } = await blobs.downloadAstBlob({
        board: boardId,
        astSha256: targetInfo.pointer.astSha256,
        signal,
      });

      /** @type {Uint8Array} */
      let refBytes;
      if (referenceBytes instanceof Uint8Array) {
        refBytes = referenceBytes;
      } else if (typeof referenceBase64 === "string") {
        const cleaned = referenceBase64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "").trim();
        refBytes = new Uint8Array(Buffer.from(cleaned, "base64"));
      } else if (targetInfo.refInlineDataUrl) {
        const cleaned = targetInfo.refInlineDataUrl.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "").trim();
        refBytes = new Uint8Array(Buffer.from(cleaned, "base64"));
      } else {
        refBytes = await blobs.downloadBlob({ board: boardId, fileId: targetInfo.refFileId, signal });
      }

      const ab = targetInfo.el.customData.artboard;
      const rendered = await rasterizeArtboard({
        ast,
        boardTokens: targetInfo.boardTokens,
        width: ab.width ?? ast.width,
        height: ab.height ?? ast.height,
        format: "png",
        scale,
        signal,
      });

      const diff = await compareRasterImages({
        artboardPngBytes: rendered.bytes,
        referenceBytes: refBytes,
        threshold,
        maxDimension,
        signal,
      });

      return {
        board: boardId,
        artboardId: cleanArtboardId,
        referenceElementId: referenceElementId ?? null,
        astSha256: targetInfo.pointer.astSha256,
        matchScore: diff.matchScore,
        mae: diff.mae,
        rmse: diff.rmse,
        diffPixelPct: diff.diffPixelPct,
        threshold: diff.threshold,
        dimensions: diff.dimensions,
        quadrants: diff.quadrants,
        palette: diff.palette,
        mimeType: "image/png",
        width: diff.compositeWidth,
        height: diff.compositeHeight,
        bytes: diff.compositePngBytes.byteLength,
        data: diff.compositePngBase64,
      };
    },
  };
}
