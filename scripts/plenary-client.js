// @ts-check
// Shared Plenary HTTP Admin API + Protocol v1.1 WebSocket client for AI agents (CLI & MCP).
// Zero extra dependencies: only Bun/Node built-ins and workspace packages.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Replica } from "../packages/protocol/replica.js";
import { jsonCodec } from "../packages/protocol/codec.js";
import {
  appStateProblem,
  CAPS,
  ELEMENT_STREAMS,
  isSha1,
  isSha256,
  MAX_ID_CHARS,
  MAX_OP_BYTES,
  PROTOCOL_VERSION,
  tokensProblem,
  utf8Bytes,
} from "../packages/protocol/envelope.js";
import {
  MAX_PREVIEW_CHARS,
  MAX_PREVIEW_ELEMENTS,
  MAX_SELECT_IDS,
  presenceLimiter,
  presenceProblem,
} from "../packages/protocol/presence.js";
import { moderationOf, moderationProblem } from "../packages/protocol/moderation.js";
import { BASE_LAYER, clone, isLabel, isShape, layerOf, layersOf, makeElement, newId, touch, YIELD_NONCE } from "../packages/core/model.js";
import { wins } from "../packages/core/doc.js";
import { artboardOf } from "../packages/core/artboard.js";
import { TEXT_CONTAINERS } from "../packages/core/excalidraw.js";
import { mermaidToElements } from "../packages/core/mermaid.js";
import { getEasing, getPreset } from "../packages/core/anim.js";
import { buildLinkCard, parseLinkCardUrl, safeHttpsUrl, safeHttpUrl, prototypeLink } from "../packages/core/link-card.js";
import { checkBoardLayout, findClearRect } from "../packages/core/layout-check.js";
import { labelHostHeight } from "../packages/core/text.js";
import { normalizeEffects } from "../packages/core/effects.js";
import { normalizeShapeMeta } from "../packages/core/metadata.js";
import { bounds, center, inBox, spotAt, unionBox } from "../packages/core/geometry.js";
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
} from "../packages/core/ui-ast.js";
import { emitHtmlCss, emitReactTailwind } from "../packages/core/ui-ast-emit.js";
import { astKind, BLOB_MIME, blobKind, checkBlob, MAX_AST_BLOB_BYTES, MAX_BLOB_BYTES, MAX_VIDEO_BLOB_BYTES } from "../server/ports/blobs.js";
import { extractCssTokens, posterScaleFor, rasterizeArtboard, rasterizeFrame } from "./artboard-rasterizer.js";

export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_PLENARY_URL = "https://p5y.omni.ooo";
/** Maximum UTF-8 JSON byte size of a single outgoing element op (half of MAX_OP_BYTES = 1 MB). */
export const MAX_CHUNK_BYTES = 512 * 1024;
const OP_WRAPPER_BYTES = utf8Bytes('{"elements":[]}');
const MAX_LAYER_NAME_CHARS = 200;
const MAX_LAYERS = 100;
const MAX_VIEWS = 100;
const MAX_ANIM_MS = 3_600_000;
const PASSCODE_MIN_LEN = 4;
const PASSCODE_MAX_LEN = 128;
const MAX_VERSION_LABEL_CHARS = 120;

const NOTE_DEFAULTS = { width: 200, height: 140, backgroundColor: "#fef08a", strokeColor: "#1e1e1e" };
const BOARD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ALLOWED_ELEMENT_TYPES = new Set([
  "rectangle", "ellipse", "diamond", "frame", "arrow", "line", "freedraw", "text", "image", "video",
]);
const BOXY_TYPES = new Set(["rectangle", "ellipse", "diamond", "frame"]);
const MEDIA_TYPES = new Set(["image", "video"]);
const LINEAR_TYPES = new Set(["arrow", "line", "freedraw"]);
const ALLOWED_CUSTOM_DATA_KEYS = new Set([
  "style", "frame", "autoLayout", "layoutChild", "vectorPath", "artboard", "effects", "provenance", "meta",
]);
const VIDEO_MIMES = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const POSTER_DATA_URL_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_POSTER_DATA_URL_CHARS = 65536;
const IMAGE_KINDS = new Set(["png", "jpeg", "gif", "webp"]);
const VIDEO_KINDS = new Set(["mp4", "webm", "mov"]);
const BINDING_SIDES = new Set(["top", "right", "bottom", "left"]);
const LAYER_ACTIONS = new Set(["list", "create", "rename", "toggle_visible", "toggle_locked", "reorder"]);
const VIEW_ACTIONS = new Set(["list", "create", "delete"]);
const VERSION_ACTIONS = new Set(["list", "create", "get", "delete", "restore"]);
const COMMENT_STATUSES = new Set(["open", "resolved", "all"]);
const PLAST1_PREFIX = new Uint8Array([0x50, 0x4c, 0x41, 0x53, 0x54, 0x31, 0x00]); // "PLAST1\0"
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true });
const TOKEN_ACTIONS = new Set(["get", "set"]);
const LINT_MODES = new Set(["ui-mock", "diagram", "auto"]);
const EXPORT_FORMATS = new Set(["react-tailwind", "html-css"]);
const WATCH_FILTERS = new Set(["comments", "elements", "settings"]);
const TX_ALLOWED_KEYS = new Set(["board", "stream", "add", "update", "delete", "commentReply", "recordAiRun", "triggerThreadId", "summary", "replyToThreadId", "signal"]);
const COMPONENT_ACTIONS = new Set(["list", "create_from_node", "instantiate", "upsert_variant", "delete_variant"]);
const API_TOKEN_ACTIONS = new Set(["list", "create", "revoke"]);
const WEBHOOK_ACTIONS = new Set(["list", "create", "update", "delete", "test", "deliveries"]);
const MAX_AI_RUN_PAGE = 1000;
const MAX_DELIVERY_PAGE = 50;
const MAX_TITLE_CHARS = 200;
/** The longest run id web/core/collab/changelog.js reads back from a footer. */
const MAX_RUN_ID_CHARS = 64;
const DUPLICATE_GAP = 32;
/** PROTOCOL.md § Blobs: 10 `blob` requests per second per connection; the window is a little longer, for network jitter. */
const BLOB_REQUESTS_PER_WINDOW = 10;
const BLOB_WINDOW_MS = 1_100;
/** AST blobs fetched at once by `getDesignContext`. */
const AST_READ_CONCURRENCY = 6;
/** Copies of the key lists packages/core/ui-ast.js keeps private; a test fails when they differ. */
export const UI_AST_LAYOUT_KEYS = Object.freeze([
  "display", "direction", "wrap", "gap", "rowGap", "columnGap", "columns", "rows", "padding", "align", "justify",
  "alignSelf", "width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight", "position", "top", "right",
  "bottom", "left", "zIndex", "overflow",
]);
export const UI_AST_STYLE_KEYS = Object.freeze([
  "fill", "background", "color", "border", "radius", "shadows", "opacity", "typography",
]);
const UI_AST_HINT =
  "Every node needs id, type, parentId (null only for the root) and orderKey (siblings sort by it: a fractional index such as \"a0\", \"a1\", or \"a0V\" between them). "
  + "Put sizing and flow in layout (width/height: \"hug\" | \"fill\" | number | CSS length), paint in style, and type-specific fields in props (an icon needs props.name or a path). "
  + "Use only the node types and keys listed here.";
const SPACE_ACTIONS = new Set(["list_home", "create_area", "create_space", "trash_board", "restore_board"]);
const ORG_ACTIONS = new Set(["list_members", "add_member", "remove_member", "list_roles"]);
const GENERAL_ROLES = new Set(["editor", "annotator", "commenter", "viewer"]);
export const DEFAULT_IDLE_MS = 60_000;
export const DEFAULT_PRESENCE_REPEAT_MS = 8_000;
const MAX_ENTRY_LOG = 2_000;

export class PlenaryError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, status?: number, details?: unknown }} [opts]
   */
  constructor(message, { code = "plenary-error", status, details } = {}) {
    super(message);
    this.name = "PlenaryError";
    this.code = code;
    if (status !== undefined) this.status = status;
    if (details !== undefined) this.details = details;
  }
}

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

/**
 * Build an LWW-winning inverse element that reverts `nextEl` back to `prevEl` (or deletes `nextEl` if newly created).
 * @param {any | null} prevEl
 * @param {any} nextEl
 */
function buildInverseElement(prevEl, nextEl) {
  const nextVersion = Math.max(prevEl?.version ?? 0, nextEl?.version ?? 0) + 1;
  if (!prevEl) {
    const del = clone(nextEl);
    del.isDeleted = true;
    del.version = nextVersion;
    del.versionNonce = (Math.random() * 2e9) | 0;
    del.updated = Date.now();
    return del;
  }
  const restored = clone(prevEl);
  restored.version = nextVersion;
  restored.versionNonce = (Math.random() * 2e9) | 0;
  restored.updated = Date.now();
  return restored;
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

/** The footer web/core/collab/changelog.js turns into a Revert button. @param {string} runId */
const aiRunFooter = runId => `\n[ai-run:${runId}]`;

/** Append a run's footer as the very last text, unless it is there already. @param {string} text @param {string | null} runId */
function withAiRunFooter(text, runId) {
  if (!runId || text.endsWith(aiRunFooter(runId)) || text === aiRunFooter(runId).slice(1)) return text;
  return text + aiRunFooter(runId);
}

/**
 * Refuse reply text that could not be posted after the write. When a run will be recorded its id is not known yet,
 * so room is kept for the longest id the footer allows.
 * @param {string} text
 * @param {string} name
 * @param {boolean} footer
 */
function assertReplyText(text, name, footer) {
  if (!text.length) throw new PlenaryError(`${name} must be non-empty`, { code: "bad-request" });
  const max = CAPS.records.text - (footer ? aiRunFooter("x".repeat(MAX_RUN_ID_CHARS)).length : 0);
  if (text.length > max) {
    throw new PlenaryError(
      `${name} is too long: ${text.length} characters, at most ${max}${footer ? " with room for the AI-run footer" : ""}`,
      { code: "too-large", details: { length: text.length, maxLength: max } },
    );
  }
}

/** Refuse a reply to a thread that is not there, before anything is written. @param {any} replica @param {string} thread */
function assertReplyThread(replica, thread) {
  const found = (replica.recordsState().threads ?? []).find(t => t.id === thread);
  if (!found || found.comments?.[0]?.deleted !== undefined) {
    throw new PlenaryError(`comment thread not found: ${thread}`, { code: "not-found", details: { thread } });
  }
}

/** @param {unknown} val @param {string} name */
function assertStringList(val, name) {
  if (!Array.isArray(val) || val.length === 0 || !val.every(v => typeof v === "string")) {
    throw new PlenaryError(`${name} must be a non-empty array of strings`, { code: "bad-request" });
  }
  return val;
}

/** @param {unknown} limit @param {number} max */
function assertPageLimit(limit, max) {
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > max) {
    throw new PlenaryError(`limit must be an integer between 1 and ${max}`, { code: "bad-request" });
  }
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

/** The caller's summary for a run, or null. @param {any} recordAiRun @param {unknown} summary */
function explicitSummary(recordAiRun, summary) {
  const raw = summary ?? (isPlainObject(recordAiRun) ? recordAiRun.summary : undefined);
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

/** Redact credentials, query strings, and fragments from a URL before placing it in an error message. */
export function redactUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl));
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return u.href;
  } catch {
    return String(rawUrl).replace(/\/\/[^/@\s]+@/g, "//<redacted>@");
  }
}

/** Validate a board ID (alphanumeric, `_`, `-`, 1..64 chars; rejects `.` and `..`). */
export function assertBoardId(board) {
  if (typeof board !== "string" || !BOARD_ID_RE.test(board.trim())) {
    throw new PlenaryError("board id must match /^[A-Za-z0-9_-]{1,64}$/", { code: "bad-request" });
  }
  return board.trim();
}

/** Normalize base HTTP(S) URL (strips query, hash, and trailing slashes). */
export function normalizeBaseUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new PlenaryError("PLENARY_URL (or --url) is required", { code: "config-error" });
  }
  let u;
  try { u = new URL(rawUrl.trim()); }
  catch { throw new PlenaryError(`invalid PLENARY_URL: ${redactUrl(rawUrl)}`, { code: "config-error" }); }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new PlenaryError(`PLENARY_URL must use http:// or https:// (got ${u.protocol})`, { code: "config-error" });
  }
  u.search = "";
  u.hash = "";
  return u.href.replace(/\/+$/, "");
}

/** Derive the Protocol v1.1 WebSocket URL (`/ws`) from an HTTP(S) base URL. */
export function toWsUrl(baseUrl) {
  const u = new URL(normalizeBaseUrl(baseUrl));
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.pathname = u.pathname.replace(/\/+$/, "") + "/ws";
  u.search = "";
  u.hash = "";
  return u.href;
}

function assertFiniteNum(val, name) {
  if (typeof val !== "number" || !Number.isFinite(val)) {
    throw new PlenaryError(`${name} must be a finite number`, { code: "bad-request" });
  }
  return val;
}

function assertNonNegInt(val, name) {
  if (typeof val !== "number" || !Number.isSafeInteger(val) || val < 0) {
    throw new PlenaryError(`${name} must be a non-negative integer`, { code: "bad-request" });
  }
  return val;
}

function assertString(val, name, { allowNull = false } = {}) {
  if (allowNull && val === null) return null;
  if (typeof val !== "string") {
    throw new PlenaryError(`${name} must be a string`, { code: "bad-request" });
  }
  return val;
}

/**
 * Validate an element `link`; `null` clears it. On standalone text it must be a strict `http(s)://` URL and is returned
 * normalized. Shapes, frames and standalone text also accept same-board prototype targets.
 * @param {{ type: string, containerId?: string | null }} el
 * @param {unknown} val
 * @param {string} [name]
 * @returns {string | null}
 */
function assertLink(el, val, name = "link") {
  const raw = assertString(val, name, { allowNull: true });
  if (raw === null || prototypeLink({ ...el, link: raw })) return raw;
  // Preserve stored intranet HTTP links on shapes and labels. Openers still require safeHttpUrl.
  if ((el.type !== "text" || el.containerId) && /^https?:\/\/[^\s]+$/i.test(raw)) return raw;
  const url = safeHttpUrl(raw);
  if (!url) {
    throw new PlenaryError(`${name} must be a strict http:// or https:// URL or a supported same-board target (#frame=<id>, #view=<id>, #back)`, { code: "bad-request" });
  }
  return el.type === "text" && !el.containerId ? url : raw;
}

function assertId(val, name = "id") {
  const id = assertString(val, name);
  if (!id.length || id.length > MAX_ID_CHARS) {
    throw new PlenaryError(`${name} must be 1..${MAX_ID_CHARS} characters`, { code: "bad-request" });
  }
  return id;
}

function assertPathId(val, name = "id", maxLen = 128) {
  const raw = assertString(val, name).trim();
  if (!raw.length || raw.length > maxLen || raw === "." || raw === ".." || /[/\\?#\0\r\n]/.test(raw)) {
    throw new PlenaryError(`${name} must be a valid identifier (1..${maxLen} chars, no path separators)`, { code: "bad-request" });
  }
  return raw;
}

function assertEmail(val, name = "email") {
  const raw = assertString(val, name).trim().toLowerCase();
  if (!raw.length || raw.length > 320 || /[\p{Cc}\p{Cf}]/u.test(raw) || !EMAIL_RE.test(raw)) {
    throw new PlenaryError(`${name} must be a valid email address`, { code: "bad-request" });
  }
  return raw;
}

function assertBoolean(val, name) {
  if (typeof val !== "boolean") {
    throw new PlenaryError(`${name} must be a boolean`, { code: "bad-request" });
  }
  return val;
}

function assertPoints(val, name = "points") {
  if (!Array.isArray(val) || val.length === 0) {
    throw new PlenaryError(`${name} must be a non-empty array of [x, y] pairs`, { code: "bad-request" });
  }
  return val.map((pt, idx) => {
    if (!Array.isArray(pt) || pt.length !== 2 || typeof pt[0] !== "number" || typeof pt[1] !== "number"
      || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
      throw new PlenaryError(`${name}[${idx}] must be a [finiteNumber, finiteNumber] pair`, { code: "bad-request" });
    }
    return [pt[0], pt[1]];
  });
}

function assertGroupIds(val, name = "groupIds") {
  if (!Array.isArray(val)) {
    throw new PlenaryError(`${name} must be an array of valid ids`, { code: "bad-request" });
  }
  return val.map((item, idx) => assertId(item, `${name}[${idx}]`));
}

function isPlainObject(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Validate that `val` is a plain JSON object (no non-finite numbers, no functions/symbols,
 * no prototype-pollution keys) and return a clean deep clone.
 */
function assertPlainJsonObject(val, name) {
  if (!isPlainObject(val)) {
    throw new PlenaryError(`${name} must be a plain JSON object`, { code: "bad-request" });
  }
  /** @type {Array<{ node: any, depth: number }>} */
  const stack = [{ node: val, depth: 1 }];
  while (stack.length) {
    const { node, depth } = /** @type {{ node: any, depth: number }} */ (stack.pop());
    if (depth > 48) {
      throw new PlenaryError(`${name} is nested too deeply`, { code: "bad-request" });
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const item = node[i];
        if (item === null || typeof item === "string" || typeof item === "boolean") continue;
        if (typeof item === "number") {
          if (!Number.isFinite(item)) throw new PlenaryError(`${name} contains a non-finite number`, { code: "bad-request" });
          continue;
        }
        if (Array.isArray(item) || isPlainObject(item)) {
          stack.push({ node: item, depth: depth + 1 });
          continue;
        }
        throw new PlenaryError(`${name} must contain only plain JSON values`, { code: "bad-request" });
      }
    } else {
      for (const k of Object.getOwnPropertyNames(node)) {
        if (k === "__proto__" || k === "constructor" || k === "prototype") {
          throw new PlenaryError(`${name} may not contain key ${JSON.stringify(k)}`, { code: "bad-request" });
        }
        const item = node[k];
        if (item === null || typeof item === "string" || typeof item === "boolean") continue;
        if (typeof item === "number") {
          if (!Number.isFinite(item)) throw new PlenaryError(`${name} contains a non-finite number`, { code: "bad-request" });
          continue;
        }
        if (Array.isArray(item) || isPlainObject(item)) {
          stack.push({ node: item, depth: depth + 1 });
          continue;
        }
        throw new PlenaryError(`${name} must contain only plain JSON values`, { code: "bad-request" });
      }
    }
  }
  return clone(val);
}

/**
 * Validate a single allowlisted `customData` key (`style`, `frame`, `autoLayout`, `layoutChild`,
 * `vectorPath`, `artboard`, `effects`, `provenance`, `meta`).
 */
function validateCustomDataKey(key, val) {
  const plain = assertPlainJsonObject(val, `customData.${key}`);
  if (key === "effects") {
    return { ...normalizeEffects(plain) };
  }
  if (key === "meta") {
    const norm = normalizeShapeMeta(plain);
    if (!norm) {
      throw new PlenaryError("customData.meta must contain valid shape metadata", { code: "bad-request" });
    }
    return norm;
  }
  return plain;
}

function assertVideoMimeType(val, name = "mimeType") {
  if (typeof val !== "string" || !VIDEO_MIMES.has(val)) {
    throw new PlenaryError(`${name} must be one of: ${[...VIDEO_MIMES].join(", ")}`, { code: "bad-request" });
  }
  return val;
}

function assertPosterDataUrl(val, name = "posterDataUrl") {
  if (val === null) return null;
  if (typeof val !== "string" || val.length > MAX_POSTER_DATA_URL_CHARS || !POSTER_DATA_URL_RE.test(val)) {
    throw new PlenaryError(`${name} must be null or a base64 PNG, JPEG, or WebP data URL (<= ${MAX_POSTER_DATA_URL_CHARS} chars)`, { code: "bad-request" });
  }
  return val;
}

function assertSpot(val, name = "spot") {
  if (!isPlainObject(val)) {
    throw new PlenaryError(`${name} must be an object { x, y } with values from 0 to 1`, { code: "bad-request" });
  }
  const keys = Object.keys(val);
  if (keys.length !== 2 || !Object.prototype.hasOwnProperty.call(val, "x") || !Object.prototype.hasOwnProperty.call(val, "y")) {
    throw new PlenaryError(`${name} must have exactly keys x and y`, { code: "bad-request" });
  }
  const x = assertFiniteNum(val.x, `${name}.x`);
  const y = assertFiniteNum(val.y, `${name}.y`);
  if (x < 0 || x > 1 || y < 0 || y > 1) {
    throw new PlenaryError(`${name}.x and ${name}.y must be between 0 and 1`, { code: "bad-request" });
  }
  return { x, y };
}

function assertRoundness(val, name = "roundness") {
  if (val === null) return null;
  if (val && typeof val === "object" && !Array.isArray(val)
    && typeof val.type === "number" && Number.isFinite(val.type)) {
    return {
      type: val.type,
      ...(val.value !== undefined ? { value: assertFiniteNum(val.value, `${name}.value`) } : {}),
    };
  }
  throw new PlenaryError(`${name} must be null or { type: number }`, { code: "bad-request" });
}

/**
 * Validate an animation spec `{ preset, start, duration, easing?, loop? }`.
 * When `allowNull` is true, `null` is returned as-is (used to clear an animation).
 */
export function validateAnim(val, { allowNull = false } = {}) {
  if (allowNull && val === null) return null;
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new PlenaryError(
      allowNull ? "anim must be an object { preset, start, duration, easing?, loop? } or null" : "anim must be an object { preset, start, duration, easing?, loop? }",
      { code: "bad-request" },
    );
  }
  if (typeof val.preset !== "string" || !getPreset(val.preset)) {
    throw new PlenaryError(`invalid anim.preset: ${String(val.preset)}`, { code: "bad-request" });
  }
  const presetMeta = getPreset(val.preset);
  const start = val.start !== undefined ? assertFiniteNum(val.start, "anim.start") : 0;
  if (start < 0 || start > MAX_ANIM_MS) {
    throw new PlenaryError(`anim.start must be in [0, ${MAX_ANIM_MS}]`, { code: "bad-request" });
  }
  const duration = val.duration !== undefined ? assertFiniteNum(val.duration, "anim.duration") : (presetMeta?.duration ?? 600);
  if (duration <= 0 || duration > MAX_ANIM_MS) {
    throw new PlenaryError(`anim.duration must be in (0, ${MAX_ANIM_MS}]`, { code: "bad-request" });
  }
  /** @type {{ preset: string, start: number, duration: number, easing?: string, loop?: boolean }} */
  const out = { preset: val.preset, start, duration };
  if (val.easing !== undefined) {
    if (typeof val.easing !== "string" || !getEasing(val.easing)) {
      throw new PlenaryError(`invalid anim.easing: ${String(val.easing)}`, { code: "bad-request" });
    }
    out.easing = val.easing;
  }
  if (val.loop !== undefined) {
    out.loop = assertBoolean(val.loop, "anim.loop");
  }
  return out;
}

/** Validate an arrow/line endpoint binding `{ elementId, focus?, gap?, fixedPoint?: [fx, fy], side? }` or `null`. */
export function validateBinding(val, name = "binding") {
  if (val === null) return null;
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new PlenaryError(`${name} must be null or an object { elementId, focus?, gap?, fixedPoint? }`, { code: "bad-request" });
  }
  const elementId = assertId(val.elementId, `${name}.elementId`);
  const focus = val.focus !== undefined ? assertFiniteNum(val.focus, `${name}.focus`) : 0;
  if (focus < -100 || focus > 100) {
    throw new PlenaryError(`${name}.focus must be in [-100, 100]`, { code: "bad-request" });
  }
  const gap = val.gap !== undefined ? assertFiniteNum(val.gap, `${name}.gap`) : 6;
  if (gap < 0 || gap > 1000) {
    throw new PlenaryError(`${name}.gap must be in [0, 1000]`, { code: "bad-request" });
  }
  /** @type {{ elementId: string, focus: number, gap: number, fixedPoint?: [number, number] | null, side?: string }} */
  const out = { elementId, focus, gap };
  if (val.fixedPoint !== undefined) {
    if (val.fixedPoint === null) {
      out.fixedPoint = null;
    } else if (Array.isArray(val.fixedPoint) && val.fixedPoint.length === 2
      && typeof val.fixedPoint[0] === "number" && Number.isFinite(val.fixedPoint[0])
      && typeof val.fixedPoint[1] === "number" && Number.isFinite(val.fixedPoint[1])) {
      out.fixedPoint = [val.fixedPoint[0], val.fixedPoint[1]];
    } else {
      throw new PlenaryError(`${name}.fixedPoint must be null or [finiteNumber, finiteNumber]`, { code: "bad-request" });
    }
  }
  if (val.side !== undefined) {
    if (typeof val.side !== "string" || !BINDING_SIDES.has(val.side)) {
      throw new PlenaryError(`${name}.side must be one of: top, right, bottom, left`, { code: "bad-request" });
    }
    out.side = val.side;
  }
  return out;
}

/** Validate a crop rectangle `{ x, y, width, height, naturalWidth?, naturalHeight? }` or `null`. */
export function validateCrop(val, name = "crop") {
  if (val === null) return null;
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new PlenaryError(`${name} must be null or an object { x, y, width, height, naturalWidth?, naturalHeight? }`, { code: "bad-request" });
  }
  const x = assertFiniteNum(val.x, `${name}.x`);
  const y = assertFiniteNum(val.y, `${name}.y`);
  const width = assertFiniteNum(val.width, `${name}.width`);
  const height = assertFiniteNum(val.height, `${name}.height`);
  if (x < 0 || y < 0) {
    throw new PlenaryError(`${name}.x and ${name}.y must be non-negative`, { code: "bad-request" });
  }
  if (width <= 0 || height <= 0) {
    throw new PlenaryError(`${name}.width and ${name}.height must be positive`, { code: "bad-request" });
  }
  /** @type {{ x: number, y: number, width: number, height: number, naturalWidth?: number, naturalHeight?: number }} */
  const out = { x, y, width, height };
  if (val.naturalWidth !== undefined) {
    const nw = assertFiniteNum(val.naturalWidth, `${name}.naturalWidth`);
    if (nw <= 0) throw new PlenaryError(`${name}.naturalWidth must be positive`, { code: "bad-request" });
    out.naturalWidth = nw;
  }
  if (val.naturalHeight !== undefined) {
    const nh = assertFiniteNum(val.naturalHeight, `${name}.naturalHeight`);
    if (nh <= 0) throw new PlenaryError(`${name}.naturalHeight must be positive`, { code: "bad-request" });
    out.naturalHeight = nh;
  }
  return out;
}

/**
 * Chunk an array of elements into op-sized batches whose UTF-8 JSON `{ elements }` payload
 * is strictly `<= maxBytes` (default 512 KB, well under `MAX_OP_BYTES = 1 MB`).
 * Rejects any single element that alone exceeds `maxBytes` with `PlenaryError(..., { code: "too-large" })`.
 * @param {any[]} elements
 * @param {number} [maxBytes]
 * @returns {any[][]}
 */
export function chunkElementsForOps(elements, maxBytes = MAX_CHUNK_BYTES) {
  if (!Array.isArray(elements)) {
    throw new PlenaryError("elements must be an array", { code: "bad-request" });
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < OP_WRAPPER_BYTES + 2 || maxBytes > MAX_OP_BYTES) {
    throw new PlenaryError(`maxBytes must be an integer in [${OP_WRAPPER_BYTES + 2}, ${MAX_OP_BYTES}]`, { code: "bad-request" });
  }
  if (elements.length === 0) return [];

  /** @type {any[][]} */
  const chunks = [];
  /** @type {any[]} */
  let current = [];
  let currentBytes = OP_WRAPPER_BYTES;

  for (const el of elements) {
    const elBytes = utf8Bytes(JSON.stringify(el));
    const singleOpBytes = OP_WRAPPER_BYTES + elBytes;
    if (singleOpBytes > maxBytes) {
      throw new PlenaryError(
        `element ${el?.id ?? "(unnamed)"} exceeds max op size (${singleOpBytes} > ${maxBytes} bytes)`,
        { code: "too-large", details: { id: el?.id ?? null, bytes: singleOpBytes, maxBytes } },
      );
    }
    const extra = (current.length > 0 ? 1 : 0) + elBytes;
    if (current.length > 0 && currentBytes + extra > maxBytes) {
      chunks.push(current);
      current = [el];
      currentBytes = singleOpBytes;
    } else {
      current.push(el);
      currentBytes += extra;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * Validate and normalize a caller-supplied element spec into a complete Plenary element.
 * Copies only allowlisted fields per element type and strips protocol-internal fields
 * (`isDeleted`, `version`, `versionNonce`, `customData`, `boundElements`, etc.).
 */
export function normalizeElement(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new PlenaryError("each element must be an object", { code: "bad-request" });
  }
  let type = "rectangle";
  if (raw.type !== undefined) {
    if (typeof raw.type !== "string" || !ALLOWED_ELEMENT_TYPES.has(raw.type)) {
      throw new PlenaryError(`unsupported element type: ${String(raw.type)}`, { code: "bad-request" });
    }
    type = raw.type;
  }

  /** @type {Record<string, any>} */
  const fields = {};

  // Optional caller-supplied id (validated against MAX_ID_CHARS)
  if (raw.id !== undefined) {
    fields.id = assertId(raw.id, "id");
  }

  // Common numeric fields
  for (const k of ["x", "y", "width", "height", "angle", "strokeWidth", "roughness", "opacity"]) {
    if (raw[k] !== undefined) fields[k] = assertFiniteNum(raw[k], k);
  }
  // Common string fields
  for (const k of ["strokeColor", "backgroundColor", "fillStyle", "strokeStyle"]) {
    if (raw[k] !== undefined) fields[k] = assertString(raw[k], k);
  }
  if (raw.link !== undefined) fields.link = assertLink({ type, containerId: raw.containerId }, raw.link);
  if (raw.locked !== undefined) fields.locked = assertBoolean(raw.locked, "locked");
  if (raw.roundness !== undefined) fields.roundness = assertRoundness(raw.roundness, "roundness");
  if (raw.frameId !== undefined) {
    fields.frameId = raw.frameId === null ? null : assertId(raw.frameId, "frameId");
  }
  if (raw.groupIds !== undefined) {
    fields.groupIds = assertGroupIds(raw.groupIds, "groupIds");
  }
  if (raw.crop !== undefined) fields.crop = validateCrop(raw.crop, "crop");

  // Allowlisted customData keys (unknown keys like evil: true are stripped) + top-level shortcuts
  /** @type {Record<string, any>} */
  const customData = { layer: BASE_LAYER, z: 0 };
  if (raw.customData !== undefined && isPlainObject(raw.customData)) {
    for (const k of ALLOWED_CUSTOM_DATA_KEYS) {
      if (Object.prototype.hasOwnProperty.call(raw.customData, k) && raw.customData[k] !== undefined) {
        customData[k] = validateCustomDataKey(k, raw.customData[k]);
      }
    }
  }
  if (raw.layer !== undefined) customData.layer = assertId(raw.layer, "layer");
  if (raw.z !== undefined) customData.z = assertFiniteNum(raw.z, "z");
  if (raw.anim !== undefined) customData.anim = validateAnim(raw.anim);
  fields.customData = customData;

  // Type-specific allowlisted fields
  if (type === "text") {
    if (raw.text !== undefined) fields.text = assertString(raw.text, "text");
    if (raw.originalText !== undefined) fields.originalText = assertString(raw.originalText, "originalText");
    else if (fields.text !== undefined) fields.originalText = fields.text;
    if (raw.fontSize !== undefined) fields.fontSize = assertFiniteNum(raw.fontSize, "fontSize");
    if (raw.lineHeight !== undefined) fields.lineHeight = assertFiniteNum(raw.lineHeight, "lineHeight");
    if (raw.fontFamily !== undefined) {
      if (typeof raw.fontFamily === "number" && Number.isFinite(raw.fontFamily)) fields.fontFamily = raw.fontFamily;
      else if (typeof raw.fontFamily === "string" && raw.fontFamily.length) fields.fontFamily = raw.fontFamily;
      else throw new PlenaryError("fontFamily must be a finite number or non-empty string", { code: "bad-request" });
    }
    if (raw.textAlign !== undefined) fields.textAlign = assertString(raw.textAlign, "textAlign");
    if (raw.verticalAlign !== undefined) fields.verticalAlign = assertString(raw.verticalAlign, "verticalAlign");
    if (raw.autoResize !== undefined) fields.autoResize = assertBoolean(raw.autoResize, "autoResize");
    if (raw.containerId !== undefined) {
      fields.containerId = raw.containerId === null ? null : assertId(raw.containerId, "containerId");
      if (fields.containerId !== null) {
        if (fields.textAlign === undefined) fields.textAlign = "center";
        if (fields.verticalAlign === undefined) fields.verticalAlign = "middle";
      }
    }
  }

  if (type === "frame" && raw.name !== undefined) {
    fields.name = assertString(raw.name, "name", { allowNull: true });
  }

  if (LINEAR_TYPES.has(type)) {
    if (raw.points !== undefined) fields.points = assertPoints(raw.points, "points");
    if (type === "arrow" || type === "line") {
      if (raw.startArrowhead !== undefined) fields.startArrowhead = assertString(raw.startArrowhead, "startArrowhead", { allowNull: true });
      if (raw.endArrowhead !== undefined) fields.endArrowhead = assertString(raw.endArrowhead, "endArrowhead", { allowNull: true });
      if (raw.elbowed !== undefined) fields.elbowed = assertBoolean(raw.elbowed, "elbowed");
      if (raw.startBinding !== undefined) fields.startBinding = validateBinding(raw.startBinding, "startBinding");
      if (raw.endBinding !== undefined) fields.endBinding = validateBinding(raw.endBinding, "endBinding");
    }
    if (type === "freedraw") {
      if (raw.pressures !== undefined) {
        if (!Array.isArray(raw.pressures) || !raw.pressures.every(p => typeof p === "number" && Number.isFinite(p))) {
          throw new PlenaryError("pressures must be an array of finite numbers", { code: "bad-request" });
        }
        fields.pressures = [...raw.pressures];
      }
      if (raw.simulatePressure !== undefined) fields.simulatePressure = assertBoolean(raw.simulatePressure, "simulatePressure");
    }
  }

  if (MEDIA_TYPES.has(type)) {
    if (!isSha1(raw.fileId)) {
      throw new PlenaryError(`${type} element requires fileId (40 lowercase hex characters)`, { code: "bad-request" });
    }
    fields.fileId = raw.fileId;
    if (type === "video") {
      if (raw.mimeType !== undefined) fields.mimeType = assertVideoMimeType(raw.mimeType, "mimeType");
      if (raw.loop !== undefined) fields.loop = assertBoolean(raw.loop, "loop");
      if (raw.muted !== undefined) fields.muted = assertBoolean(raw.muted, "muted");
      if (raw.autoplay !== undefined) fields.autoplay = assertBoolean(raw.autoplay, "autoplay");
      if (raw.posterDataUrl !== undefined) fields.posterDataUrl = assertPosterDataUrl(raw.posterDataUrl, "posterDataUrl");
    }
    if (fields.width === undefined) fields.width = 320;
    if (fields.height === undefined) fields.height = 240;
  }

  if (BOXY_TYPES.has(type)) {
    if (fields.width === undefined) fields.width = 160;
    if (fields.height === undefined) fields.height = 80;
  }

  return makeElement(type, fields);
}

/**
 * Validate `containerId` on newly added text elements and reconcile `boundElements` on their target containers.
 * Targets may reside either in the same `built` batch or already live on `doc`.
 * Returns the full list of elements to commit (the `built` elements plus any touched existing containers from `doc`).
 * @param {any[]} built
 * @param {{ get: (id: string) => any } | null | undefined} doc
 * @returns {any[]}
 */
export function reconcileAddedContainers(built, doc) {
  /** @type {Map<string, any>} */
  const batchById = new Map(built.map(el => [el.id, el]));

  // Pass 1: validate all text containerId references before mutating any element.
  for (const el of built) {
    if (el.type !== "text" || !el.containerId) continue;
    const containerId = el.containerId;
    const host = batchById.get(containerId) ?? doc?.get(containerId) ?? null;
    if (!host) {
      throw new PlenaryError(
        `containerId "${containerId}" on text element "${el.id}" references a missing or deleted element`,
        { code: "bad-request", details: { id: el.id, containerId } },
      );
    }
    if (host.id === el.id || !TEXT_CONTAINERS.has(host.type)) {
      throw new PlenaryError(
        `containerId "${containerId}" on text element "${el.id}" cannot host bound text (unsupported type: ${host.type})`,
        { code: "bad-request", details: { id: el.id, containerId, containerType: host.type } },
      );
    }
  }

  // Pass 2: reconcile boundElements on both in-batch containers and existing doc containers.
  /** @type {Map<string, any>} */
  const updatedHosts = new Map();
  for (const el of built) {
    if (el.type !== "text" || !el.containerId) continue;
    const containerId = el.containerId;
    const batchHost = batchById.get(containerId);
    let host = batchHost ?? updatedHosts.get(containerId);
    if (!host) {
      host = clone(doc?.get(containerId));
      updatedHosts.set(containerId, host);
    }
    const refs = Array.isArray(host.boundElements) ? host.boundElements : [];
    if (!refs.some(b => b && b.id === el.id && b.type === "text")) {
      host.boundElements = [...refs, { id: el.id, type: "text" }];
    }
  }

  if (updatedHosts.size === 0) return built;
  const touchedHosts = [...updatedHosts.values()].map(h => touch(h));
  return [...built, ...touchedHosts];
}

/**
 * Validate and apply a caller-supplied patch onto a cloned existing element.
 * Strips protocol-internal fields (`isDeleted`, `version`, `versionNonce`, `customData`, `boundElements`, `fileId`, `type`).
 * Throws `bad-request` if any field is invalid, incompatible with the element's type, or if no mutable field is present.
 */
function applyElementPatch(existing, rawPatch) {
  const next = clone(existing);
  let mutated = false;

  // Common numeric fields
  for (const k of ["x", "y", "width", "height", "angle", "strokeWidth", "roughness", "opacity"]) {
    if (rawPatch[k] !== undefined) {
      next[k] = assertFiniteNum(rawPatch[k], k);
      mutated = true;
    }
  }
  // Common string fields
  for (const k of ["strokeColor", "backgroundColor", "fillStyle", "strokeStyle"]) {
    if (rawPatch[k] !== undefined) {
      next[k] = assertString(rawPatch[k], k);
      mutated = true;
    }
  }
  if (rawPatch.link !== undefined) {
    next.link = assertLink(next, rawPatch.link);
    mutated = true;
  }
  if (rawPatch.locked !== undefined) {
    next.locked = assertBoolean(rawPatch.locked, "locked");
    mutated = true;
  }
  if (rawPatch.roundness !== undefined) {
    next.roundness = assertRoundness(rawPatch.roundness, "roundness");
    mutated = true;
  }
  if (rawPatch.frameId !== undefined) {
    next.frameId = rawPatch.frameId === null ? null : assertId(rawPatch.frameId, "frameId");
    mutated = true;
  }
  if (rawPatch.groupIds !== undefined) {
    next.groupIds = assertGroupIds(rawPatch.groupIds, "groupIds");
    mutated = true;
  }
  if (rawPatch.crop !== undefined) {
    next.crop = validateCrop(rawPatch.crop, "crop");
    mutated = true;
  }

  // Allowlisted customData object patch (merges per key; null removes that key; untouched keys survive)
  if (rawPatch.customData !== undefined) {
    if (!isPlainObject(rawPatch.customData)) {
      throw new PlenaryError("customData must be a plain object", { code: "bad-request" });
    }
    next.customData = { layer: BASE_LAYER, z: 0, ...(next.customData ?? {}) };
    for (const k of ALLOWED_CUSTOM_DATA_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(rawPatch.customData, k)) continue;
      const val = rawPatch.customData[k];
      if (val === undefined) continue;
      if (val === null) {
        delete next.customData[k];
      } else {
        next.customData[k] = validateCustomDataKey(k, val);
      }
      mutated = true;
    }
  }

  // Allowlisted customData shortcuts (preserve existing customData keys like linkCard)
  if (rawPatch.layer !== undefined || rawPatch.z !== undefined || rawPatch.anim !== undefined) {
    next.customData = { layer: BASE_LAYER, z: 0, ...(next.customData ?? {}) };
    if (rawPatch.layer !== undefined) {
      next.customData.layer = assertId(rawPatch.layer, "layer");
      mutated = true;
    }
    if (rawPatch.z !== undefined) {
      next.customData.z = assertFiniteNum(rawPatch.z, "z");
      mutated = true;
    }
    if (rawPatch.anim !== undefined) {
      const anim = validateAnim(rawPatch.anim, { allowNull: true });
      if (anim === null) delete next.customData.anim;
      else next.customData.anim = anim;
      mutated = true;
    }
  }

  // Type-specific fields
  const textKeys = ["text", "originalText", "fontSize", "lineHeight", "fontFamily", "textAlign", "verticalAlign", "autoResize"];
  if (textKeys.some(k => rawPatch[k] !== undefined)) {
    if (existing.type !== "text") {
      throw new PlenaryError(`text fields cannot be patched on element ${existing.id} of type ${existing.type}`, { code: "bad-request" });
    }
    if (rawPatch.text !== undefined) {
      next.text = assertString(rawPatch.text, "text");
      if (rawPatch.originalText === undefined) next.originalText = next.text;
      mutated = true;
    }
    if (rawPatch.originalText !== undefined) {
      next.originalText = assertString(rawPatch.originalText, "originalText");
      mutated = true;
    }
    if (rawPatch.fontSize !== undefined) { next.fontSize = assertFiniteNum(rawPatch.fontSize, "fontSize"); mutated = true; }
    if (rawPatch.lineHeight !== undefined) { next.lineHeight = assertFiniteNum(rawPatch.lineHeight, "lineHeight"); mutated = true; }
    if (rawPatch.fontFamily !== undefined) {
      if (typeof rawPatch.fontFamily === "number" && Number.isFinite(rawPatch.fontFamily)) next.fontFamily = rawPatch.fontFamily;
      else if (typeof rawPatch.fontFamily === "string" && rawPatch.fontFamily.length) next.fontFamily = rawPatch.fontFamily;
      else throw new PlenaryError("fontFamily must be a finite number or non-empty string", { code: "bad-request" });
      mutated = true;
    }
    if (rawPatch.textAlign !== undefined) { next.textAlign = assertString(rawPatch.textAlign, "textAlign"); mutated = true; }
    if (rawPatch.verticalAlign !== undefined) { next.verticalAlign = assertString(rawPatch.verticalAlign, "verticalAlign"); mutated = true; }
    if (rawPatch.autoResize !== undefined) { next.autoResize = assertBoolean(rawPatch.autoResize, "autoResize"); mutated = true; }
  }

  if (rawPatch.name !== undefined) {
    if (existing.type !== "frame") {
      throw new PlenaryError(`name can only be patched on frame elements (got ${existing.type})`, { code: "bad-request" });
    }
    next.name = assertString(rawPatch.name, "name", { allowNull: true });
    mutated = true;
  }

  if (rawPatch.points !== undefined) {
    if (!LINEAR_TYPES.has(existing.type)) {
      throw new PlenaryError(`points can only be patched on linear elements (got ${existing.type})`, { code: "bad-request" });
    }
    next.points = assertPoints(rawPatch.points, "points");
    mutated = true;
  }

  const arrowKeys = ["startArrowhead", "endArrowhead", "elbowed", "startBinding", "endBinding"];
  if (arrowKeys.some(k => rawPatch[k] !== undefined)) {
    if (existing.type !== "arrow" && existing.type !== "line") {
      throw new PlenaryError(`arrow/line fields cannot be patched on element ${existing.id} of type ${existing.type}`, { code: "bad-request" });
    }
    if (rawPatch.startArrowhead !== undefined) { next.startArrowhead = assertString(rawPatch.startArrowhead, "startArrowhead", { allowNull: true }); mutated = true; }
    if (rawPatch.endArrowhead !== undefined) { next.endArrowhead = assertString(rawPatch.endArrowhead, "endArrowhead", { allowNull: true }); mutated = true; }
    if (rawPatch.elbowed !== undefined) { next.elbowed = assertBoolean(rawPatch.elbowed, "elbowed"); mutated = true; }
    if (rawPatch.startBinding !== undefined) { next.startBinding = validateBinding(rawPatch.startBinding, "startBinding"); mutated = true; }
    if (rawPatch.endBinding !== undefined) { next.endBinding = validateBinding(rawPatch.endBinding, "endBinding"); mutated = true; }
  }

  if (rawPatch.pressures !== undefined || rawPatch.simulatePressure !== undefined) {
    if (existing.type !== "freedraw") {
      throw new PlenaryError(`freedraw fields cannot be patched on element ${existing.id} of type ${existing.type}`, { code: "bad-request" });
    }
    if (rawPatch.pressures !== undefined) {
      if (!Array.isArray(rawPatch.pressures) || !rawPatch.pressures.every(p => typeof p === "number" && Number.isFinite(p))) {
        throw new PlenaryError("pressures must be an array of finite numbers", { code: "bad-request" });
      }
      next.pressures = [...rawPatch.pressures];
      mutated = true;
    }
    if (rawPatch.simulatePressure !== undefined) {
      next.simulatePressure = assertBoolean(rawPatch.simulatePressure, "simulatePressure");
      mutated = true;
    }
  }

  const videoKeys = ["mimeType", "loop", "muted", "autoplay", "posterDataUrl"];
  if (videoKeys.some(k => rawPatch[k] !== undefined)) {
    if (existing.type !== "video") {
      throw new PlenaryError(`video fields cannot be patched on element ${existing.id} of type ${existing.type}`, { code: "bad-request" });
    }
    if (rawPatch.mimeType !== undefined) { next.mimeType = assertVideoMimeType(rawPatch.mimeType, "mimeType"); mutated = true; }
    if (rawPatch.loop !== undefined) { next.loop = assertBoolean(rawPatch.loop, "loop"); mutated = true; }
    if (rawPatch.muted !== undefined) { next.muted = assertBoolean(rawPatch.muted, "muted"); mutated = true; }
    if (rawPatch.autoplay !== undefined) { next.autoplay = assertBoolean(rawPatch.autoplay, "autoplay"); mutated = true; }
    if (rawPatch.posterDataUrl !== undefined) { next.posterDataUrl = assertPosterDataUrl(rawPatch.posterDataUrl, "posterDataUrl"); mutated = true; }
  }

  if (!mutated) {
    throw new PlenaryError(`update for ${existing.id} must include at least one patchable field`, { code: "bad-request" });
  }

  return touch(next);
}

/**
 * Normalize `baseVersions` optional map `{ [id]: version }`.
 * @param {Record<string, number> | undefined} baseVersions
 * @returns {Map<string, number>}
 */
function parseBaseVersionsMap(baseVersions) {
  /** @type {Map<string, number>} */
  const map = new Map();
  if (baseVersions === undefined) return map;
  if (!baseVersions || typeof baseVersions !== "object" || Array.isArray(baseVersions)) {
    throw new PlenaryError("baseVersions must be an object mapping element id to non-negative integer version", { code: "bad-request" });
  }
  for (const [k, v] of Object.entries(baseVersions)) {
    const id = assertId(k, "baseVersions key");
    map.set(id, assertNonNegInt(v, `baseVersions[${id}]`));
  }
  return map;
}

/**
 * Resolve world `{ x, y, detached }` coordinates for a comment thread against a synced Replica.
 * Pins with a `spot` use `spotAt`; pins without one sit at the top-right of the element bounds;
 * a missing/deleted element returns the stored `x, y` with `detached: true`.
 * @param {any} thread
 * @param {Replica} replica
 * @returns {{ x: number, y: number, detached: boolean }}
 */
export function resolveCommentCoords(thread, replica) {
  const anchor = thread?.anchor;
  if (!anchor || typeof anchor !== "object") return { x: 0, y: 0, detached: true };
  if (anchor.point && typeof anchor.point === "object") {
    return {
      x: Number.isFinite(anchor.point.x) ? anchor.point.x : 0,
      y: Number.isFinite(anchor.point.y) ? anchor.point.y : 0,
      detached: false,
    };
  }
  const doc = ELEMENT_STREAMS.includes(anchor.stream) ? replica.streams[anchor.stream] : null;
  const el = doc && typeof anchor.element === "string" ? doc.get(anchor.element) : null;
  if (!el) {
    return {
      x: Number.isFinite(anchor.x) ? anchor.x : 0,
      y: Number.isFinite(anchor.y) ? anchor.y : 0,
      detached: true,
    };
  }
  if (anchor.spot && typeof anchor.spot === "object"
    && Number.isFinite(anchor.spot.x) && Number.isFinite(anchor.spot.y)) {
    const pt = spotAt(el, anchor.spot, doc);
    return { x: pt.x, y: pt.y, detached: false };
  }
  const b = bounds(el, doc);
  return { x: b.x + b.w, y: b.y, detached: false };
}

/**
 * Check whether any non-deleted comment in `thread` contains a case-insensitive `@<mention>`.
 * @param {any} thread
 * @param {string} mention
 * @returns {boolean}
 */
function threadHasMention(thread, mention) {
  const clean = mention.trim().replace(/^@/, "");
  if (!clean) return false;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|[^A-Za-z0-9_.-])@${escaped}(?=$|[^A-Za-z0-9_.-])`, "i");
  for (const c of thread?.comments ?? []) {
    if (c && c.deleted === undefined && typeof c.text === "string" && re.test(c.text)) {
      return true;
    }
  }
  return false;
}

/**
 * Validate a version snapshot before restoring it onto a board.
 * Accepts both the canonical `snapshot.appState.herdr` shape and the legacy flat `snapshot.appState` shape.
 * Throws `bad-request` on any malformed structure before any write occurs.
 * @param {any} snapshot
 */
export function parseRestoreSnapshot(snapshot) {
  if (!isPlainObject(snapshot) || !Array.isArray(snapshot.elements)) {
    throw new PlenaryError("malformed version snapshot: expected object with elements array", { code: "bad-request" });
  }
  /** @type {Map<string, any>} */
  const elementsById = new Map();
  for (let i = 0; i < snapshot.elements.length; i++) {
    const raw = snapshot.elements[i];
    if (!isPlainObject(raw) || typeof raw.id !== "string" || !raw.id || raw.id.length > MAX_ID_CHARS || typeof raw.type !== "string" || !raw.type) {
      throw new PlenaryError(`malformed version snapshot: invalid element at index ${i}`, { code: "bad-request" });
    }
    if (raw.isDeleted) continue;
    elementsById.set(raw.id, clone(raw));
  }

  const rawApp = snapshot.appState;
  if (rawApp !== undefined && !isPlainObject(rawApp)) {
    throw new PlenaryError("malformed version snapshot: appState must be an object", { code: "bad-request" });
  }
  let herdr = {};
  if (rawApp !== undefined) {
    if (rawApp.herdr !== undefined) {
      if (!isPlainObject(rawApp.herdr)) {
        throw new PlenaryError("malformed version snapshot: appState.herdr must be an object", { code: "bad-request" });
      }
      herdr = rawApp.herdr;
    } else {
      herdr = rawApp;
    }
  }

  /** @type {Record<string, any>} */
  const settings = {
    layers: [{ id: BASE_LAYER, name: "Layer 1", visible: true, locked: false, opacity: 100 }],
    views: [],
    timeline: { duration: 4000 },
    grid: 0,
  };
  if (herdr.layers !== undefined) {
    if (!Array.isArray(herdr.layers) || herdr.layers.length === 0 || herdr.layers.length > MAX_LAYERS) {
      throw new PlenaryError("malformed version snapshot: invalid layers", { code: "bad-request" });
    }
    const seen = new Set();
    const layers = [];
    for (const l of herdr.layers) {
      if (!isPlainObject(l) || typeof l.id !== "string" || !l.id.trim() || l.id.length > MAX_ID_CHARS) {
        throw new PlenaryError("malformed version snapshot: invalid layer entry", { code: "bad-request" });
      }
      if (seen.has(l.id)) continue;
      seen.add(l.id);
      const opacity = typeof l.opacity === "number" && Number.isFinite(l.opacity) && l.opacity >= 0 && l.opacity <= 100
        ? l.opacity
        : 100;
      layers.push({
        id: l.id,
        name: typeof l.name === "string" ? l.name.slice(0, MAX_LAYER_NAME_CHARS) : "",
        visible: l.visible !== false,
        locked: Boolean(l.locked),
        opacity,
      });
    }
    if (!layers.length) {
      throw new PlenaryError("malformed version snapshot: layers cannot be empty", { code: "bad-request" });
    }
    settings.layers = layers;
  }

  if (herdr.views !== undefined) {
    if (!Array.isArray(herdr.views) || herdr.views.length > MAX_VIEWS) {
      throw new PlenaryError("malformed version snapshot: invalid views", { code: "bad-request" });
    }
    for (const v of herdr.views) {
      if (!isPlainObject(v) || typeof v.id !== "string" || !v.id.length || v.id.length > MAX_ID_CHARS
        || typeof v.name !== "string" || v.name.length > MAX_LAYER_NAME_CHARS
        || (v.frameId !== null && v.frameId !== undefined && (typeof v.frameId !== "string" || v.frameId.length > MAX_ID_CHARS))
        || (v.visibleLayers !== null && v.visibleLayers !== undefined && (!Array.isArray(v.visibleLayers) || !v.visibleLayers.every(id => typeof id === "string" && id.length <= MAX_ID_CHARS)))) {
        throw new PlenaryError("malformed version snapshot: invalid view entry", { code: "bad-request" });
      }
    }
    settings.views = clone(herdr.views).map(v => ({
      id: v.id,
      name: v.name,
      frameId: v.frameId ?? null,
      visibleLayers: v.visibleLayers ?? null,
    }));
  }

  if (herdr.timeline !== undefined && herdr.timeline !== null) {
    if (!isPlainObject(herdr.timeline) || typeof herdr.timeline.duration !== "number"
      || !Number.isFinite(herdr.timeline.duration) || herdr.timeline.duration < 0 || herdr.timeline.duration > MAX_ANIM_MS) {
      throw new PlenaryError("malformed version snapshot: invalid timeline", { code: "bad-request" });
    }
    settings.timeline = clone(herdr.timeline);
  }

  if (herdr.grid !== undefined) {
    if (typeof herdr.grid !== "number" || !Number.isFinite(herdr.grid) || herdr.grid < 0 || herdr.grid > 1000) {
      throw new PlenaryError("malformed version snapshot: invalid grid", { code: "bad-request" });
    }
    settings.grid = herdr.grid;
  }

  const settingsErr = appStateProblem(settings);
  if (settingsErr) {
    throw new PlenaryError(`malformed version snapshot: ${settingsErr}`, { code: "bad-request" });
  }

  return { elementsById, settings };
}

function stripElementMeta(el) {
  const copy = clone(el);
  delete copy.version;
  delete copy.versionNonce;
  delete copy.updated;
  return copy;
}

function elementsDiffer(liveEl, snapEl) {
  return JSON.stringify(stripElementMeta(liveEl)) !== JSON.stringify(stripElementMeta(snapEl));
}

function normalizeWatchFilter(filter) {
  if (filter === undefined || filter === null) {
    return new Set(["comments", "elements", "settings"]);
  }
  const list = typeof filter === "string" ? [filter] : Array.isArray(filter) ? filter : null;
  if (!list || list.length === 0) {
    throw new PlenaryError("filter must be a string or non-empty array of: comments, elements, settings", { code: "bad-request" });
  }
  const set = new Set();
  for (const item of list) {
    if (typeof item !== "string" || !WATCH_FILTERS.has(item)) {
      throw new PlenaryError(`invalid watch filter: ${String(item)} (expected comments, elements, or settings)`, { code: "bad-request" });
    }
    set.add(item);
  }
  return set;
}

function classifyEntry(entry) {
  if (entry.stream === "records") return "comments";
  if (entry.op?.appState) return "settings";
  return "elements";
}

function formatWatchEvent(entry) {
  return {
    seq: entry.seq,
    stream: entry.stream,
    kind: classifyEntry(entry),
    by: entry.by ?? null,
    name: entry.name ?? null,
    at: entry.at ?? null,
    op: entry.op,
  };
}

/**
 * An element op whose outcome in the room is followed, element by element.
 * @typedef {{
 *   stream: string,
 *   opId: string,
 *   sent: (id: string) => any,
 *   elements: Map<string, { room: any, roomOpId: string | null, landed: boolean }>,
 * }} TrackedWrite
 */

/**
 * Wait for `promise`, or reject with `cancelled` as soon as `signal` aborts.
 * @template T
 * @param {Promise<T>} promise
 * @param {AbortSignal} [signal]
 * @returns {Promise<T>}
 */
function abortable(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new PlenaryError("request cancelled", { code: "cancelled" }));
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * Persistent per-board WebSocket session pool (Protocol v1.1).
 * Reuses one WebSocket per board across concurrent calls, has no overall session deadline,
 * reconnects after drops, closes idle sessions after `idleMs`, isolates per-sha1 blob errors,
 * and emits live presence (`cursor`, `select`, `preview`) with <=10s keepalive repeats.
 */
export class BoardSessionPool {
  /**
   * @param {{
   *   url: string,
   *   token: string,
   *   timeoutMs?: number,
   *   idleMs?: number,
   *   presenceRepeatMs?: number,
   *   clientName?: string,
   *   tab?: string,
   * }} opts
   */
  constructor({
    url,
    token,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    idleMs = DEFAULT_IDLE_MS,
    presenceRepeatMs = DEFAULT_PRESENCE_REPEAT_MS,
    clientName = "plenary-agent",
    tab = "agent",
  }) {
    this.baseUrl = normalizeBaseUrl(url);
    if (typeof token !== "string" || !token.trim()) {
      throw new PlenaryError("PLENARY_TOKEN (or --token) is required", { code: "config-error" });
    }
    this.authToken = token.trim();
    this.wsUrl = toWsUrl(this.baseUrl);
    this.safeWsUrl = redactUrl(this.wsUrl);
    this.timeoutMs = timeoutMs;
    this.idleMs = idleMs;
    this.presenceRepeatMs = Math.min(presenceRepeatMs, 10_000);
    this.clientName = clientName;
    this.tab = tab;
    this.closed = false;
    /** @type {Map<string, any>} */
    this.sessions = new Map();
    /** @type {Map<string, Promise<void>>} "board\nelement id" → settles when every turn taken so far is over */
    this.turns = new Map();
  }

  /**
   * Run `fn` once every earlier turn on any of these board elements is over, so overlapping artboard mutations on
   * this pool go one at a time. A turn ends when `fn` settles, whether it succeeded or not. Turns on all the ids are
   * taken at once, so two calls can never wait for each other.
   * @template T
   * @param {string} board
   * @param {string[]} ids
   * @param {() => Promise<T>} fn
   * @param {{ signal?: AbortSignal }} [opts]
   * @returns {Promise<T>}
   */
  async withTurn(board, ids, fn, { signal } = {}) {
    const keys = [...new Set(ids)].map(id => `${board}\n${id}`);
    const earlier = Promise.all(keys.map(k => this.turns.get(k)));
    /** @type {() => void} */
    let release = () => {};
    const released = new Promise(resolve => { release = () => resolve(undefined); });
    // A caller that gives up while waiting still holds its place until the earlier turns are over.
    const turn = Promise.all([earlier, released]).then(() => {
      for (const k of keys) if (this.turns.get(k) === turn) this.turns.delete(k);
    });
    for (const k of keys) this.turns.set(k, turn);
    try {
      await abortable(earlier, signal);
      return await fn();
    } finally {
      release();
    }
  }

  /** Number of currently tracked board sessions. */
  get size() {
    return this.sessions.size;
  }

  /** Get an existing session record for a board (or null). */
  getSession(board) {
    return this.sessions.get(assertBoardId(board)) ?? null;
  }

  /**
   * Acquire (or create) the persistent pooled session for `board`, wait until synced,
   * run `fn(session)`, and release (starting the idle timer when no calls or watchers remain).
   * @param {string} board
   * @param {(session: any) => Promise<any>} fn
   * @param {{ signal?: AbortSignal }} [opts]
   */
  async withSession(board, fn, { signal } = {}) {
    if (this.closed) {
      throw new PlenaryError("session pool is closed", { code: "closed" });
    }
    const boardId = assertBoardId(board);
    if (signal?.aborted) {
      throw new PlenaryError("request cancelled", { code: "cancelled" });
    }
    let session = this.sessions.get(boardId);
    if (!session || session.destroyed) {
      session = this._createSession(boardId);
      this.sessions.set(boardId, session);
    }
    session.activeOps++;
    session.clearIdleTimer();
    try {
      await session.ensureReady({ signal });
      return await fn(session);
    } finally {
      session.activeOps = Math.max(0, session.activeOps - 1);
      session.maybeStartIdleTimer();
    }
  }

  /**
   * Close one board session (if `board` given) or all sessions and mark the pool closed.
   * @param {string} [board]
   */
  close(board) {
    if (board !== undefined) {
      const boardId = assertBoardId(board);
      const s = this.sessions.get(boardId);
      if (s) {
        this.sessions.delete(boardId);
        s.destroy("closed");
      }
      return;
    }
    this.closed = true;
    for (const [id, s] of this.sessions) {
      this.sessions.delete(id);
      s.destroy("pool-closed");
    }
  }

  _createSession(boardId) {
    const pool = this;
    const replica = new Replica({ client: pool.clientName, tab: pool.tab });
    const limiter = presenceLimiter(Date.now);

    /** @type {WebSocket | null} */
    let ws = null;
    let pumpTimer = null;
    let idleTimer = null;
    let reconnectTimer = null;
    let presenceTimer = null;
    let connectTimer = null;
    let readyPromise = null;
    let resolveReady = null;
    let rejectReady = null;
    let destroyed = false;
    let connected = false;
    let hasSyncedOnce = false;
    let lastPresence = null;

    /** @type {Map<string, { resolve: Function, reject: Function, ackSeq: number | null, timer: any }>} */
    const opWaiters = new Map();
    /** @type {Map<string, Array<{ resolve: Function, reject: Function, timer: any }>>} */
    const blobWaiters = new Map();
    /** @type {Set<{ onEntries: (entries: any[]) => void, onClose?: (err: Error) => void }>} */
    const watchers = new Set();
    /** @type {any[]} */
    const entryLog = [];
    let entryLogFloor = 0;
    /** @type {Set<() => void>} callers of `whenSettled` waiting for this copy to change */
    const changeWaiters = new Set();
    /** @type {Set<TrackedWrite>} */
    const tracked = new Set();
    /** @type {any} the last snapshot message, whose elements are the room's own copy */
    let lastSnapshot = null;

    const notifyChange = () => {
      for (const wake of [...changeWaiters]) wake();
    };

    /**
     * Follow the room's own copy of every tracked element. The replica can't tell: after a version tie between two
     * YIELD_NONCE writes each replica keeps showing its own, while the room keeps the one it sequenced first.
     * @param {{ entries: any[], snapshot: boolean, reset: boolean }} did
     */
    const followTracked = did => {
      for (const write of tracked) {
        if (did.snapshot && lastSnapshot) {
          for (const el of lastSnapshot.streams?.[write.stream]?.elements ?? []) {
            const t = write.elements.get(el.id);
            if (t) { t.room = el; t.roomOpId = null; }
          }
        }
        for (const entry of did.entries) {
          if (entry.stream !== write.stream || (did.snapshot && lastSnapshot && entry.seq <= lastSnapshot.seq)) continue;
          for (const el of entry.op?.elements ?? []) {
            const t = write.elements.get(el.id);
            if (!t || !wins(el, t.room)) continue;
            // A later version was made on top of this write; the same version replaced it.
            if (t.roomOpId === write.opId && el.version === t.room.version) t.landed = false;
            t.room = el;
            t.roomOpId = entry.id;
            if (entry.id === write.opId) t.landed = true;
          }
        }
        if (replica.pending.has(write.opId)) {
          // The copy is loaded again from the start, so its story is too.
          if (did.reset) for (const t of write.elements.values()) { t.room = null; t.roomOpId = null; t.landed = false; }
          continue;
        }
        tracked.delete(write);
        const doc = replica.streams[write.stream];
        for (const [id, t] of write.elements) {
          // No entry to go by when a snapshot covered the write: then the room's copy must be the element as sent.
          if (!t.landed && t.roomOpId === null && t.room) t.landed = canonicalJson(t.room) === canonicalJson(write.sent(id));
          // Show what the room has, so the next write never builds on an update the room refused.
          if (!did.reset && !t.landed && t.room && !replica.hasPending(write.stream, id)) doc.apply({ elements: [t.room] }, { force: true });
        }
      }
    };

    const clearPumpTimer = () => {
      if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null; }
    };
    const clearConnectTimer = () => {
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
    };
    const clearReconnectTimer = () => {
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    };
    const clearPresenceTimer = () => {
      if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; }
    };
    const clearIdleTimer = () => {
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    };

    const rejectAllBlobs = err => {
      for (const [sha, list] of blobWaiters) {
        blobWaiters.delete(sha);
        for (const w of list) {
          if (w.timer) clearTimeout(w.timer);
          w.reject(err);
        }
      }
    };

    const rejectAllOps = err => {
      for (const [id, w] of opWaiters) {
        opWaiters.delete(id);
        if (w.timer) clearTimeout(w.timer);
        w.reject(err);
      }
    };

    const sendFrame = msg => {
      if (destroyed || !ws || ws.readyState !== WebSocket.OPEN) return false;
      ws.send(/** @type {string | ArrayBufferView<ArrayBuffer>} */ (jsonCodec.encode(msg)));
      return true;
    };

    const sendPresence = msg => {
      if (destroyed || !ws || ws.readyState !== WebSocket.OPEN) return false;
      if (!replica.welcomed || !replica.role || replica.role === "viewer") return false;
      if (presenceProblem(msg, replica.role) !== null) return false;
      if (!limiter.allow(msg.k)) return false;
      return sendFrame({ t: "presence", ...msg });
    };

    const sendCursor = (x, y) => sendPresence({ k: "cursor", x, y });

    const sendSelect = (stream, ids) => {
      const sliced = Array.isArray(ids) ? ids.slice(0, MAX_SELECT_IDS) : [];
      return sendPresence({ k: "select", stream, ids: sliced });
    };

    const sendPreview = (stream, elements) => {
      if (!Array.isArray(elements) || elements.length === 0) return false;
      const sliced = elements.slice(0, MAX_PREVIEW_ELEMENTS);
      if (JSON.stringify(sliced).length > MAX_PREVIEW_CHARS) return false;
      return sendPresence({ k: "preview", stream, elements: sliced });
    };

    const startPresenceRepeat = () => {
      if (presenceTimer || !lastPresence || pool.presenceRepeatMs <= 0) return;
      presenceTimer = setInterval(() => {
        if (destroyed || !ws || ws.readyState !== WebSocket.OPEN || !replica.welcomed || !lastPresence) return;
        sendSelect(lastPresence.stream, lastPresence.ids);
        sendCursor(lastPresence.x, lastPresence.y);
      }, pool.presenceRepeatMs);
      presenceTimer.unref?.();
    };

    const announceWrite = (stream, ids) => {
      if (!replica.welcomed || !replica.role || replica.role === "viewer") return;
      if (!ELEMENT_STREAMS.includes(stream) || !Array.isArray(ids) || ids.length === 0) return;
      const doc = replica.streams[stream];
      const boxes = [];
      for (const id of ids) {
        const el = doc.getAny(id);
        if (el) boxes.push(bounds(el, doc));
      }
      const u = unionBox(boxes);
      const pt = u ? center(u) : { x: 0, y: 0 };
      const cappedIds = ids.slice(0, MAX_SELECT_IDS);
      lastPresence = { stream, ids: cappedIds, x: pt.x, y: pt.y };
      sendSelect(stream, cappedIds);
      sendCursor(pt.x, pt.y);
      startPresenceRepeat();
    };

    const closeSocket = (code = 1000, reason = "done") => {
      clearPumpTimer();
      clearConnectTimer();
      connected = false;
      const old = ws;
      ws = null;
      if (old) {
        old.onopen = null;
        old.onmessage = null;
        old.onerror = null;
        old.onclose = null;
        try {
          if (old.readyState === WebSocket.OPEN || old.readyState === WebSocket.CONNECTING) {
            old.close(code, reason);
          }
        } catch { /* already closed */ }
      }
    };

    const scheduleReconnect = () => {
      if (destroyed || pool.closed || reconnectTimer) return;
      if (session.activeOps === 0 && watchers.size === 0) return;
      const delay = Math.min(Math.max(50, replica.reconnectWait()), 2_000);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!destroyed && !pool.closed && (session.activeOps > 0 || watchers.size > 0)) {
          openSocket();
        }
      }, delay);
      reconnectTimer.unref?.();
    };

    const settleReadyFail = err => {
      clearConnectTimer();
      if (rejectReady) {
        const r = rejectReady;
        resolveReady = null;
        rejectReady = null;
        readyPromise = null;
        r(err);
      }
    };

    const checkReady = () => {
      if (replica.welcomed && !replica.awaitingSnapshot && replica.applied >= replica.target) {
        clearConnectTimer();
        connected = true;
        if (!hasSyncedOnce) {
          hasSyncedOnce = true;
          entryLogFloor = replica.applied;
        }
        if (resolveReady) {
          const r = resolveReady;
          resolveReady = null;
          rejectReady = null;
          r();
        }
        if (lastPresence) {
          sendSelect(lastPresence.stream, lastPresence.ids);
          sendCursor(lastPresence.x, lastPresence.y);
          startPresenceRepeat();
        }
      }
    };

    const pump = () => {
      clearPumpTimer();
      if (destroyed) return;
      if (replica.stopped) {
        const err = new PlenaryError(`protocol stopped: ${replica.stopped}`, { code: replica.stopped });
        settleReadyFail(err);
        rejectAllOps(err);
        rejectAllBlobs(err);
        closeSocket(1000, "stopped");
        return;
      }
      if (replica.needAuth) {
        const err = new PlenaryError("authentication failed", { code: "auth" });
        settleReadyFail(err);
        rejectAllOps(err);
        rejectAllBlobs(err);
        closeSocket(1000, "auth");
        return;
      }
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      for (const m of replica.outgoing()) sendFrame(m);
      if (replica.resync) {
        closeSocket(1000, "resync");
        if (session.activeOps > 0 || watchers.size > 0) {
          scheduleReconnect();
        }
        return;
      }
      const w = replica.wait();
      if (w !== null) {
        pumpTimer = setTimeout(pump, Math.max(1, w));
        pumpTimer.unref?.();
      }
    };

    const openSocket = () => {
      if (destroyed || pool.closed) return;
      clearReconnectTimer();
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

      readyPromise = new Promise((res, rej) => {
        resolveReady = res;
        rejectReady = rej;
      });
      // Prevent unhandled rejection if connection fails while no caller is awaiting readyPromise directly
      readyPromise.catch(() => {});

      const sock = new WebSocket(pool.wsUrl);
      ws = sock;

      clearConnectTimer();
      connectTimer = setTimeout(() => {
        if (ws !== sock) return;
        const err = new PlenaryError(`timed out after ${pool.timeoutMs}ms waiting for board ${boardId}`, { code: "timeout" });
        replica.connectionFailed();
        closeSocket(1000, "connect-timeout");
        settleReadyFail(err);
        rejectAllOps(err);
        rejectAllBlobs(err);
        if (watchers.size > 0 && !replica.stopped && !replica.needAuth) {
          scheduleReconnect();
        }
      }, pool.timeoutMs);
      connectTimer.unref?.();

      sock.onopen = () => {
        if (ws !== sock || destroyed) return;
        for (const m of replica.connectMessages(pool.authToken, boardId)) sendFrame(m);
        pump();
      };

      sock.onerror = () => {
        if (ws !== sock) return;
        // onclose follows; keep error handling unified there unless ready hasn't settled
      };

      sock.onclose = e => {
        if (ws !== sock) return;
        clearPumpTimer();
        clearConnectTimer();
        clearPresenceTimer();
        connected = false;
        ws = null;
        if (destroyed) return;
        replica.connectionFailed();
        const closeErr = new PlenaryError(
          `WebSocket closed (${e.code}${e.reason ? `: ${e.reason}` : ""})`,
          { code: "ws-closed" },
        );
        rejectAllBlobs(closeErr);
        const wasConnecting = Boolean(resolveReady);
        if (wasConnecting) {
          // Failed before welcome/catch-up finished
          settleReadyFail(closeErr);
          rejectAllOps(closeErr);
        } else {
          // Dropped after being connected
          readyPromise = null;
        }
        // Keep reconnecting for active watchers (even if a reconnect attempt fails before welcome)
        // or for in-flight ops after an unexpected drop, unless protocol stopped or auth failed.
        if (!replica.stopped && !replica.needAuth && (watchers.size > 0 || (!wasConnecting && session.activeOps > 0))) {
          scheduleReconnect();
        }
        notifyChange();
      };

      sock.onmessage = e => {
        if (ws !== sock || destroyed) return;
        let msg;
        try { msg = jsonCodec.decode(e.data); }
        catch { return; }

        if (msg.t === "blob" && typeof msg.sha1 === "string") {
          const list = blobWaiters.get(msg.sha1);
          if (list && list.length > 0) {
            const w = list.shift();
            if (list.length === 0) blobWaiters.delete(msg.sha1);
            if (w.timer) clearTimeout(w.timer);
            w.resolve(msg.url);
          }
          return;
        }

        if (msg.t === "error") {
          const err = new PlenaryError(msg.message ?? msg.code ?? "server error", { code: msg.code ?? "server-error" });
          // Blob error reply rejects ONLY the request with that sha1; other pending work continues.
          if (typeof msg.sha1 === "string") {
            const list = blobWaiters.get(msg.sha1);
            if (list && list.length > 0) {
              const w = list.shift();
              if (list.length === 0) blobWaiters.delete(msg.sha1);
              if (w.timer) clearTimeout(w.timer);
              w.reject(err);
            }
            return;
          }
          if (msg.id && opWaiters.has(msg.id)) {
            const w = opWaiters.get(msg.id);
            opWaiters.delete(msg.id);
            if (w.timer) clearTimeout(w.timer);
            followTracked(replica.receive(msg));
            w.reject(err);
            pump();
            notifyChange();
            return;
          }
          followTracked(replica.receive(msg));
          notifyChange();
          settleReadyFail(err);
          if (msg.code === "auth" || msg.code === "version" || msg.code === "forbidden") {
            rejectAllOps(err);
            rejectAllBlobs(err);
            closeSocket(1000, msg.code);
          }
          pump();
          return;
        }

        if (msg.t === "ack" && msg.id && opWaiters.has(msg.id)) {
          opWaiters.get(msg.id).ackSeq = msg.seq;
        }

        if (msg.t === "snapshot") lastSnapshot = msg;
        const did = replica.receive(msg);
        followTracked(did);
        if (did.snapshot) lastSnapshot = null;
        if (did.snapshot) {
          entryLog.length = 0;
          entryLogFloor = replica.applied;
        }
        if (did.entries.length > 0) {
          for (const entry of did.entries) {
            entryLog.push(entry);
            if (entryLog.length > MAX_ENTRY_LOG) {
              const dropped = entryLog.shift();
              if (dropped && dropped.seq > entryLogFloor) entryLogFloor = dropped.seq;
            }
          }
          for (const entry of watchers) {
            try { entry.onEntries(did.entries); } catch { /* isolate watcher error */ }
          }
        }

        checkReady();

        for (const settledId of did.settled) {
          const w = opWaiters.get(settledId);
          if (w) {
            opWaiters.delete(settledId);
            if (w.timer) clearTimeout(w.timer);
            const entrySeq = did.entries.find(entry => entry.id === settledId)?.seq;
            w.resolve({ opId: settledId, seq: entrySeq ?? w.ackSeq ?? replica.applied });
          }
        }
        for (const droppedId of did.dropped) {
          const w = opWaiters.get(droppedId);
          if (w) {
            opWaiters.delete(droppedId);
            if (w.timer) clearTimeout(w.timer);
            w.reject(new PlenaryError(`op ${droppedId} was dropped by server`, { code: "op-dropped" }));
          }
        }
        pump();
        notifyChange();
      };
    };

    /** @param {{ signal?: AbortSignal }} [opts] */
    const ensureReady = async ({ signal } = {}) => {
      if (destroyed) throw new PlenaryError("session is closed", { code: "closed" });
      if (signal?.aborted) throw new PlenaryError("request cancelled", { code: "cancelled" });
      if (connected && ws && ws.readyState === WebSocket.OPEN && replica.welcomed && !replica.awaitingSnapshot && replica.applied >= replica.target) {
        return;
      }
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        openSocket();
      }
      const p = readyPromise;
      if (!p) return;
      if (!signal) return await p;
      return await new Promise((resolve, reject) => {
        const onAbort = () => reject(new PlenaryError("request cancelled", { code: "cancelled" }));
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener("abort", onAbort, { once: true });
        p.then(
          val => { signal.removeEventListener("abort", onAbort); resolve(val); },
          err => { signal.removeEventListener("abort", onAbort); reject(err); },
        );
      });
    };

    /**
     * @param {string} stream
     * @param {any} op
     * @param {{ signal?: AbortSignal, onQueued?: (msg: any) => void }} [opts] `onQueued` gets the op's message before it is sent
     */
    const commitOp = (stream, op, { signal, onQueued } = {}) => new Promise((resolve, reject) => {
      if (destroyed) { reject(new PlenaryError("session is closed", { code: "closed" })); return; }
      if (signal?.aborted) { reject(new PlenaryError("request cancelled", { code: "cancelled" })); return; }
      let msg;
      try { msg = replica.local(stream, op); }
      catch (err) { reject(new PlenaryError(err?.message ?? String(err), { code: "bad-op" })); return; }
      if (!msg?.id) {
        reject(new PlenaryError("op was held instead of queued", { code: "op-held" }));
        return;
      }
      onQueued?.(msg);
      const onAbort = () => {
        const w = opWaiters.get(msg.id);
        if (w) {
          opWaiters.delete(msg.id);
          if (w.timer) clearTimeout(w.timer);
          reject(new PlenaryError("request cancelled", { code: "cancelled" }));
        }
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        if (opWaiters.has(msg.id)) {
          opWaiters.delete(msg.id);
          if (signal) signal.removeEventListener("abort", onAbort);
          reject(new PlenaryError(`op ${msg.id} timed out after ${pool.timeoutMs}ms`, { code: "timeout" }));
        }
      }, pool.timeoutMs);
      timer.unref?.();
      opWaiters.set(msg.id, {
        resolve: res => {
          if (signal) signal.removeEventListener("abort", onAbort);
          if (ELEMENT_STREAMS.includes(stream) && Array.isArray(op?.elements) && op.elements.length) {
            announceWrite(stream, op.elements.map(e => e.id));
          }
          resolve(res);
        },
        reject: err => {
          if (signal) signal.removeEventListener("abort", onAbort);
          reject(err);
        },
        ackSeq: null,
        timer,
      });
      pump();
    });

    /**
     * Run `fn` at a moment when this copy is synced and holds no unanswered write to these elements, so what `fn`
     * reads (and any op it commits before its first `await`) is based on what the room confirmed.
     * @template T
     * @param {string} stream
     * @param {string[]} ids
     * @param {() => T | Promise<T>} fn
     * @param {{ signal?: AbortSignal }} [opts]
     * @returns {Promise<T>}
     */
    const whenSettled = async (stream, ids, fn, { signal } = {}) => {
      const deadline = Date.now() + pool.timeoutMs;
      for (;;) {
        await ensureReady({ signal });
        if (!ids.some(id => replica.hasPending(stream, id))) return await fn();
        const left = deadline - Date.now();
        if (left <= 0) {
          throw new PlenaryError(`timed out after ${pool.timeoutMs}ms waiting for an earlier write to settle`, { code: "timeout", details: { ids } });
        }
        /** @type {() => void} */
        let wake = () => {};
        const changed = new Promise(resolve => { wake = () => resolve(undefined); });
        const timer = setTimeout(wake, left);
        changeWaiters.add(wake);
        try {
          await abortable(changed, signal);
        } finally {
          clearTimeout(timer);
          changeWaiters.delete(wake);
        }
      }
    };

    /**
     * Commit one element op and learn which of `ids` the room kept. Call it inside `whenSettled` for those ids.
     * `sent` are the elements as they went out; `lost` lists the tracked ones another write beat.
     * @param {string} stream
     * @param {any[]} elements
     * @param {string[]} ids
     * @param {{ signal?: AbortSignal }} [opts]
     * @returns {Promise<{ opId: string, seq: number, sent: any[], lost: Array<{ id: string, sent: any, room: any }> }>}
     */
    const commitConfirmed = async (stream, elements, ids, { signal } = {}) => {
      // Read before the op is shown: nothing is pending for these ids, so this is the room's copy.
      const bases = new Map(ids.map(id => [id, replica.streams[stream].getAny(id)]));
      /** @type {TrackedWrite | null} */
      let write = null;
      const res = await commitOp(stream, { elements }, {
        signal,
        onQueued: msg => {
          write = {
            stream,
            opId: msg.id,
            sent: id => msg.op.elements.find(el => el.id === id),
            elements: new Map(ids.map(id => [id, { room: bases.get(id) ?? null, roomOpId: null, landed: false }])),
          };
          tracked.add(write);
        },
      });
      const sent = elements.map(el => write.sent(el.id));
      const lost = [];
      for (const [id, t] of write.elements) if (!t.landed) lost.push({ id, sent: write.sent(id), room: t.room });
      return { opId: res.opId, seq: res.seq, sent, lost };
    };

    /**
     * @param {string} stream
     * @param {any[]} elements
     * @param {{ signal?: AbortSignal }} [opts]
     */
    const commitElements = async (stream, elements, { signal } = {}) => {
      const chunks = chunkElementsForOps(elements);
      /** @type {string[]} */
      const opIds = [];
      /** @type {string[]} */
      const committedIds = [];
      let lastSeq = replica.applied;
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        try {
          const res = await commitOp(stream, { elements: chunk }, { signal });
          opIds.push(res.opId);
          for (const el of chunk) committedIds.push(el.id);
          lastSeq = res.seq;
        } catch (err) {
          if (opIds.length > 0) {
            const prevDetails = err?.details && typeof err.details === "object" ? err.details : {};
            throw new PlenaryError(
              `chunk ${i + 1}/${chunks.length} failed after ${opIds.length} committed op(s): ${err?.message ?? err}`,
              {
                code: err?.code ?? "partial-write",
                status: err?.status,
                details: {
                  ...prevDetails,
                  committedOpIds: opIds,
                  committedIds,
                  failedChunkIndex: i,
                  totalChunks: chunks.length,
                },
              },
            );
          }
          throw err;
        }
      }
      if (committedIds.length > 0) {
        announceWrite(stream, committedIds);
      }
      return {
        opId: opIds[opIds.length - 1],
        opIds,
        seq: lastSeq,
        chunks: chunks.length,
      };
    };

    /** When each recent blob request goes out. @type {number[]} */
    let blobTimes = [];
    /**
     * Wait for a place under the server's limit of blob requests per connection, which refuses any over it.
     * @param {AbortSignal} [signal]
     */
    const blobTurn = async signal => {
      const now = Date.now();
      const at = blobTimes.length < BLOB_REQUESTS_PER_WINDOW ? now : Math.max(now, blobTimes[0] + BLOB_WINDOW_MS);
      blobTimes = [...blobTimes, at].slice(-BLOB_REQUESTS_PER_WINDOW);
      if (at <= now) return;
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer;
      try {
        await abortable(new Promise(resolve => { timer = setTimeout(() => resolve(undefined), at - now); }), signal);
      } finally {
        clearTimeout(timer);
      }
    };

    /**
     * @param {string} sha1
     * @param {{ put?: boolean, signal?: AbortSignal }} [opts]
     */
    const requestBlobUrl = async (sha1, opts = {}) => {
      await blobTurn(opts.signal);
      return sendBlobRequest(sha1, opts);
    };

    /**
     * @param {string} sha1
     * @param {{ put?: boolean, signal?: AbortSignal }} opts
     */
    const sendBlobRequest = (sha1, { put = false, signal } = {}) => new Promise((resolve, reject) => {
      if (destroyed || !ws || ws.readyState !== WebSocket.OPEN) {
        reject(new PlenaryError("session is not connected", { code: "ws-closed" }));
        return;
      }
      if (signal?.aborted) {
        reject(new PlenaryError("request cancelled", { code: "cancelled" }));
        return;
      }
      const entry = {
        resolve: url => {
          if (signal) signal.removeEventListener("abort", onAbort);
          resolve(url);
        },
        reject: err => {
          if (signal) signal.removeEventListener("abort", onAbort);
          reject(err);
        },
        timer: null,
      };
      const removeEntry = () => {
        const list = blobWaiters.get(sha1);
        if (!list) return;
        const idx = list.indexOf(entry);
        if (idx >= 0) list.splice(idx, 1);
        if (list.length === 0) blobWaiters.delete(sha1);
      };
      const onAbort = () => {
        removeEntry();
        if (entry.timer) clearTimeout(entry.timer);
        reject(new PlenaryError("request cancelled", { code: "cancelled" }));
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      entry.timer = setTimeout(() => {
        removeEntry();
        if (signal) signal.removeEventListener("abort", onAbort);
        reject(new PlenaryError(`blob URL request for ${sha1} timed out`, { code: "timeout" }));
      }, pool.timeoutMs);
      entry.timer.unref?.();

      const list = blobWaiters.get(sha1) ?? [];
      list.push(entry);
      blobWaiters.set(sha1, list);
      sendFrame({ t: "blob", sha1, ...(put ? { put: true } : {}) });
    });

    const addWatcher = (onEntries, onClose) => {
      const w = { onEntries, onClose };
      watchers.add(w);
      clearIdleTimer();
      return () => {
        watchers.delete(w);
        session.maybeStartIdleTimer();
      };
    };

    const maybeStartIdleTimer = () => {
      if (destroyed || session.activeOps > 0 || watchers.size > 0) return;
      if (pool.idleMs < 0 || !Number.isFinite(pool.idleMs)) return;
      clearIdleTimer();
      if (pool.idleMs === 0) {
        pool.sessions.delete(boardId);
        destroy("idle");
        return;
      }
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (!destroyed && session.activeOps === 0 && watchers.size === 0) {
          pool.sessions.delete(boardId);
          destroy("idle");
        }
      }, pool.idleMs);
      idleTimer.unref?.();
    };

    const destroy = (reason = "closed") => {
      if (destroyed) return;
      destroyed = true;
      clearIdleTimer();
      clearReconnectTimer();
      clearPresenceTimer();
      const err = new PlenaryError(`board session closed (${reason})`, { code: "ws-closed" });
      settleReadyFail(err);
      rejectAllOps(err);
      rejectAllBlobs(err);
      for (const w of [...watchers]) {
        try { w.onClose?.(err); } catch { /* isolate watcher error */ }
      }
      watchers.clear();
      closeSocket(1000, reason);
      notifyChange();
    };

    const session = {
      board: boardId,
      replica,
      activeOps: 0,
      get destroyed() { return destroyed; },
      get connected() { return connected && ws !== null && ws.readyState === WebSocket.OPEN; },
      get ws() { return ws; },
      get entryLog() { return entryLog; },
      get entryLogFloor() { return entryLogFloor; },
      ensureReady,
      commitOp,
      commitElements,
      commitConfirmed,
      whenSettled,
      requestBlobUrl,
      sendCursor,
      sendSelect,
      sendPreview,
      announceWrite,
      addWatcher,
      clearIdleTimer,
      maybeStartIdleTimer,
      destroy,
    };
    return session;
  }
}

/**
 * Create a Plenary client speaking both the HTTP Admin API and Protocol v1.1 WebSockets.
 * @param {{ url?: string, token?: string, apiToken?: string, timeoutMs?: number, idleMs?: number, presenceRepeatMs?: number, clientName?: string, pool?: BoardSessionPool }} opts
 */
export function createPlenaryClient({
  url,
  token,
  apiToken,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  idleMs = 0,
  presenceRepeatMs = DEFAULT_PRESENCE_REPEAT_MS,
  clientName = "plenary-agent",
  pool,
} = {}) {
  const baseUrl = normalizeBaseUrl(url);
  if (typeof token !== "string" || !token.trim()) {
    throw new PlenaryError("PLENARY_TOKEN (or --token) is required", { code: "config-error" });
  }
  const authToken = token.trim();
  const publicApiToken = typeof apiToken === "string" && apiToken.trim() ? apiToken.trim() : authToken;
  const wsUrl = toWsUrl(baseUrl);
  const safeWsUrl = redactUrl(wsUrl);
  const ownsPool = !pool;
  const sessionPool = pool ?? new BoardSessionPool({
    url: baseUrl,
    token: authToken,
    timeoutMs,
    idleMs,
    presenceRepeatMs,
    clientName,
  });

  /**
   * @param {string} method
   * @param {string} path
   * @param {{ query?: Record<string, any>, body?: any, bearerToken?: string, signal?: AbortSignal }} [opts]
   */
  async function requestJson(method, path, { query, body, bearerToken, signal } = {}) {
    if (signal?.aborted) {
      throw new PlenaryError("request cancelled", { code: "cancelled" });
    }
    const target = new URL(baseUrl + path);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== "") target.searchParams.set(k, String(v));
      }
    }
    const headers = { authorization: `Bearer ${bearerToken ?? authToken}` };
    const timeoutSig = AbortSignal.timeout(timeoutMs);
    const combinedSignal = signal ? AbortSignal.any([timeoutSig, signal]) : timeoutSig;
    const init = { method, headers, signal: combinedSignal };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(target.href, init);
    } catch (err) {
      if (signal?.aborted) {
        throw new PlenaryError("request cancelled", { code: "cancelled" });
      }
      // A runtime may quote a header it refuses, and that one holds the token.
      const why = String(err?.message ?? err).replaceAll(bearerToken ?? authToken, "<redacted>");
      throw new PlenaryError(`HTTP ${method} ${path} failed: ${why}`, { code: "network-error" });
    }
    const text = await res.text();
    let parsed = null;
    if (text) {
      try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
    }
    if (!res.ok) {
      // The Admin API answers { error, message? }; /api/v1 answers { error: { code, message } }.
      const nested = isPlainObject(parsed?.error) ? parsed.error : null;
      const rawCode = nested ? nested.code : parsed?.error;
      const code = typeof rawCode === "string" ? rawCode : `http-${res.status}`;
      const message = nested ? nested.message : parsed?.message;
      const msg = typeof message === "string"
        ? `${code}: ${message}`
        : `HTTP ${res.status} ${method} ${path} (${code})`;
      throw new PlenaryError(msg, { code, status: res.status, details: parsed });
    }
    return parsed;
  }

  /**
   * Run `fn(session)` on the pooled Protocol v1.1 WebSocket session for `board`.
   * @param {string} board
   * @param {(session: any) => Promise<any>} fn
   * @param {{ signal?: AbortSignal }} [opts]
   */
  async function withBoardSession(board, fn, { signal } = {}) {
    return sessionPool.withSession(board, fn, { signal });
  }

  /**
   * Open a one-shot WS connection with `hello.since = sinceSeq` to read raw log entries after `sinceSeq`,
   * or detect history compaction (when the server answers with a snapshot) or `sinceSeq > welcome.seq`.
   * @param {string} boardId
   * @param {number} sinceSeq
   * @param {{ signal?: AbortSignal }} [opts]
   * @returns {Promise<{ seq: number, compacted: boolean, entries: any[] }>}
   */
  async function fetchEntriesSince(boardId, sinceSeq, { signal } = {}) {
    if (signal?.aborted) {
      throw new PlenaryError("request cancelled", { code: "cancelled" });
    }
    const ws = new WebSocket(wsUrl);
    let closed = false;
    let settled = false;
    let deadlineTimer = null;
    let targetSeq = null;
    let highestSeq = sinceSeq;
    /** @type {Map<number, any>} */
    const bySeq = new Map();

    return await new Promise((resolve, reject) => {
      const cleanup = () => {
        if (signal) signal.removeEventListener("abort", onAbort);
        if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
        if (!closed) {
          closed = true;
          try {
            if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
              ws.close(1000, "diff-done");
            }
          } catch { /* already closed */ }
        }
      };
      const done = (err, val) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve(val);
      };
      const onAbort = () => done(new PlenaryError("request cancelled", { code: "cancelled" }));
      if (signal) signal.addEventListener("abort", onAbort, { once: true });

      deadlineTimer = setTimeout(() => {
        done(new PlenaryError(`timed out after ${timeoutMs}ms reading diff for board ${boardId}`, { code: "timeout" }));
      }, timeoutMs);
      deadlineTimer.unref?.();

      const maybeFinish = () => {
        if (targetSeq === null) return;
        if (highestSeq >= targetSeq) {
          const entries = [];
          for (let s = sinceSeq + 1; s <= targetSeq; s++) {
            const e = bySeq.get(s);
            if (e) entries.push(e);
          }
          done(null, { seq: targetSeq, compacted: false, entries });
        }
      };

      ws.onopen = () => {
        if (closed) return;
        const hello = {
          t: "hello",
          v: PROTOCOL_VERSION,
          token: authToken,
          board: boardId,
          since: sinceSeq,
          client: `${clientName}.diff.${randomBytes(4).toString("hex")}`,
        };
        ws.send(/** @type {string | ArrayBufferView<ArrayBuffer>} */ (jsonCodec.encode(hello)));
      };

      ws.onerror = () => {
        done(new PlenaryError(`WebSocket error connecting to ${safeWsUrl}`, { code: "ws-error" }));
      };

      ws.onclose = e => {
        closed = true;
        done(new PlenaryError(`WebSocket closed (${e.code}${e.reason ? `: ${e.reason}` : ""})`, { code: "ws-closed" }));
      };

      ws.onmessage = e => {
        let msg;
        try { msg = jsonCodec.decode(e.data); }
        catch { return; }
        if (msg.t === "error") {
          done(new PlenaryError(msg.message ?? msg.code ?? "server error", { code: msg.code ?? "server-error" }));
          return;
        }
        if (msg.t === "welcome") {
          targetSeq = msg.seq;
          if (sinceSeq > targetSeq) {
            done(new PlenaryError(`sinceSeq (${sinceSeq}) exceeds board seq (${targetSeq})`, { code: "bad-request" }));
            return;
          }
          if (sinceSeq === targetSeq) {
            done(null, { seq: targetSeq, compacted: false, entries: [] });
            return;
          }
          maybeFinish();
          return;
        }
        if (msg.t === "snapshot") {
          done(null, { seq: Math.max(targetSeq ?? 0, msg.seq ?? 0), compacted: true, entries: [] });
          return;
        }
        if (msg.t === "entries") {
          for (const entry of msg.entries ?? []) {
            if (entry && typeof entry.seq === "number" && entry.seq > sinceSeq) {
              bySeq.set(entry.seq, entry);
              if (entry.seq > highestSeq) highestSeq = entry.seq;
            }
          }
          maybeFinish();
        }
      };
    });
  }

  const client = {
    baseUrl,
    wsUrl,
    pool: sessionPool,

    /** Close the client's session pool (if owned by this client) or a single board session. */
    close(board) {
      if (board !== undefined) {
        sessionPool.close(board);
      } else if (ownsPool) {
        sessionPool.close();
      }
    },

    /**
     * GET /boards
     * @param {{ signal?: AbortSignal }} [opts]
     */
    async listBoards(opts = {}) {
      return requestJson("GET", "/boards", { signal: opts.signal });
    },

    /**
     * POST /boards
     * @param {{ title?: string, memberRole?: string | null, space?: string, tenant?: string, signal?: AbortSignal }} [opts]
     */
    async createBoard({ title, memberRole, space, tenant, signal } = {}) {
      /** @type {Record<string, any>} */
      const body = {};
      if (title !== undefined) body.title = title;
      if (memberRole !== undefined) body.memberRole = memberRole;
      if (space !== undefined) body.space = assertPathId(space, "space", 64);
      if (tenant !== undefined) body.tenant = assertPathId(tenant, "tenant");
      return requestJson("POST", "/boards", { body, signal });
    },

    /**
     * POST /boards/:board/links
     * @param {{ board?: string, role?: string, expiresAt?: string | number | null, passcode?: string | null, noDownload?: boolean, signal?: AbortSignal }} [opts]
     */
    async createShareLink({ board, role = "viewer", expiresAt, passcode, noDownload, signal } = {}) {
      const boardId = assertBoardId(board);
      /** @type {Record<string, any>} */
      const body = { role };
      if (expiresAt !== undefined && expiresAt !== null) body.expiresAt = expiresAt;
      if (passcode !== undefined && passcode !== null) {
        if (typeof passcode !== "string" || passcode.length < PASSCODE_MIN_LEN || passcode.length > PASSCODE_MAX_LEN) {
          throw new PlenaryError(`passcode must be a string of ${PASSCODE_MIN_LEN}..${PASSCODE_MAX_LEN} characters`, { code: "bad-request" });
        }
        body.passcode = passcode;
      }
      if (noDownload !== undefined) {
        body.noDownload = assertBoolean(noDownload, "noDownload");
      }
      return requestJson("POST", `/boards/${encodeURIComponent(boardId)}/links`, { body, signal });
    },

    /**
     * GET /boards/:board/audit (board-scoped) or GET /admin/audit (tenant-scoped)
     * @param {{ board?: string, limit?: number, before?: string | number, scope?: "board" | "tenant" | string, signal?: AbortSignal }} [opts]
     */
    async getAudit({ board, limit, before, scope, signal } = {}) {
      if (scope !== undefined && scope !== "board" && scope !== "tenant") {
        throw new PlenaryError("scope must be 'board' or 'tenant'", { code: "bad-request" });
      }
      if (scope === "board" && !board) {
        throw new PlenaryError("board is required when scope is 'board'", { code: "bad-request" });
      }
      const boardId = board ? assertBoardId(board) : undefined;
      const useTenant = scope === "tenant" || !boardId;
      if (useTenant) {
        return requestJson("GET", "/admin/audit", { query: { board: boardId, limit, before }, signal });
      }
      return requestJson("GET", `/boards/${encodeURIComponent(boardId)}/audit`, { query: { limit, before }, signal });
    },

    /**
     * Connect via Protocol v1.1 WS, catch up via Replica, return full board state.
     * @param {{ board?: string, signal?: AbortSignal }} [opts]
     */
    async readBoard({ board, signal } = {}) {
      return withBoardSession(board, async ({ replica, board: boardId }) => {
        const elements = [...replica.streams.board.byId.values()]
          .filter(el => !el.isDeleted)
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        const notes = [...replica.streams.notes.byId.values()]
          .filter(el => !el.isDeleted)
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        const comments = replica.recordsState().threads;
        return {
          board: boardId,
          seq: replica.applied,
          role: replica.role,
          user: replica.user,
          elements,
          notes,
          comments,
          appState: replica.streams.board.appState.herdr,
        };
      }, { signal });
    },

    /**
     * Connect via Protocol v1.1 WS, push element ops (chunked ≤512 KB), wait for ack/commit.
     * @param {{ board?: string, elements?: any[], stream?: string, signal?: AbortSignal }} [opts]
     */
    async addElements({ board, elements, stream = "board", signal } = {}) {
      if (!ELEMENT_STREAMS.includes(stream)) {
        throw new PlenaryError(`stream must be one of: ${ELEMENT_STREAMS.join(", ")}`, { code: "bad-request" });
      }
      if (!Array.isArray(elements) || elements.length === 0) {
        throw new PlenaryError("elements must be a non-empty array", { code: "bad-request" });
      }
      const built = elements.map(normalizeElement);
      const seenIds = new Set();
      for (const el of built) {
        if (seenIds.has(el.id)) {
          throw new PlenaryError(`duplicate element id in batch: ${el.id}`, { code: "conflict" });
        }
        seenIds.add(el.id);
      }
      // Pre-validate op chunking before opening a WS session (fail fast on oversized single element)
      chunkElementsForOps(built);

      return withBoardSession(board, async ({ replica, commitElements, board: boardId }) => {
        const doc = replica.streams[stream];
        for (const el of built) {
          if (doc.getAny(el.id)) {
            throw new PlenaryError(`element id already exists: ${el.id}`, { code: "conflict" });
          }
        }
        const toCommit = reconcileAddedContainers(built, doc);
        chunkElementsForOps(toCommit);
        const { opId, seq, chunks } = await commitElements(stream, toCommit);
        const layout = checkBoardLayout(replica.streams.board, replica.streams.notes);
        return {
          board: boardId,
          stream,
          seq,
          opId,
          ids: built.map(e => e.id),
          count: built.length,
          chunks,
          ...(!layout.ok ? { layout } : {}),
        };
      }, { signal });
    },

    /**
     * Patch existing elements by `id` with optional per-element `baseVersion` optimistic concurrency check (H2).
     * @param {{ board?: string, updates?: any[], stream?: string, signal?: AbortSignal }} [opts]
     */
    async updateElements({ board, updates, stream = "board", signal } = {}) {
      if (!ELEMENT_STREAMS.includes(stream)) {
        throw new PlenaryError(`stream must be one of: ${ELEMENT_STREAMS.join(", ")}`, { code: "bad-request" });
      }
      if (!Array.isArray(updates) || updates.length === 0) {
        throw new PlenaryError("updates must be a non-empty array", { code: "bad-request" });
      }
      const seenIds = new Set();
      const validatedSpecs = updates.map((u, idx) => {
        if (!u || typeof u !== "object" || Array.isArray(u)) {
          throw new PlenaryError(`updates[${idx}] must be an object`, { code: "bad-request" });
        }
        const id = assertId(u.id, `updates[${idx}].id`);
        if (seenIds.has(id)) {
          throw new PlenaryError(`duplicate element id in updates batch: ${id}`, { code: "conflict" });
        }
        seenIds.add(id);
        const baseVersion = u.baseVersion !== undefined ? assertNonNegInt(u.baseVersion, `updates[${idx}].baseVersion`) : undefined;
        return { id, baseVersion, raw: u };
      });

      return withBoardSession(board, async ({ replica, commitElements, board: boardId }) => {
        const doc = replica.streams[stream];
        /** @type {Array<{ id: string, expectedVersion: number, actualVersion: number }>} */
        const conflicts = [];
        /** @type {any[]} */
        const existingList = [];

        for (const spec of validatedSpecs) {
          const existing = doc.get(spec.id);
          if (!existing) {
            throw new PlenaryError(`element not found: ${spec.id}`, { code: "not-found", details: { id: spec.id } });
          }
          if (spec.baseVersion !== undefined && existing.version !== spec.baseVersion) {
            conflicts.push({ id: spec.id, expectedVersion: spec.baseVersion, actualVersion: existing.version });
          }
          existingList.push({ existing, raw: spec.raw });
        }

        if (conflicts.length > 0) {
          const first = conflicts[0];
          throw new PlenaryError(
            `version conflict on ${conflicts.length === 1 ? `element ${first.id}` : `${conflicts.length} elements`} (expected ${first.expectedVersion}, actual ${first.actualVersion})`,
            { code: "version-conflict", details: { conflicts } },
          );
        }

        const patched = existingList.map(({ existing, raw }) => applyElementPatch(existing, raw));
        /** @type {Map<string, any>} */
        const byId = new Map(patched.map(el => [el.id, el]));

        // Keep bound text labels in sync when their host shape moves or changes layer (matching Editor.shift / moveToLayer).
        for (let i = 0; i < existingList.length; i++) {
          const { existing } = existingList[i];
          const next = patched[i];
          if (!isShape(existing)) continue;
          const label = doc.labelOf(existing);
          if (!label || byId.has(label.id)) continue;
          const dx = (next.x ?? 0) - (existing.x ?? 0);
          const dy = (next.y ?? 0) - (existing.y ?? 0);
          const oldLayer = layerOf(existing);
          const newLayer = layerOf(next);
          if (dx === 0 && dy === 0 && oldLayer === newLayer) continue;
          const nextLabel = clone(label);
          if (dx !== 0 || dy !== 0) {
            nextLabel.x = (nextLabel.x ?? 0) + dx;
            nextLabel.y = (nextLabel.y ?? 0) + dy;
          }
          if (oldLayer !== newLayer) {
            nextLabel.customData = { z: 0, ...(nextLabel.customData ?? {}), layer: newLayer };
          }
          byId.set(nextLabel.id, touch(nextLabel));
        }

        const toCommit = [...byId.values()];
        // Validate chunk limits before committing any op
        chunkElementsForOps(toCommit);
        const { opId, seq, chunks } = await commitElements(stream, toCommit);
        /** @type {Record<string, number>} */
        const versions = {};
        for (const el of patched) {
          versions[el.id] = doc.getAny(el.id)?.version ?? el.version;
        }
        const layout = checkBoardLayout(replica.streams.board, replica.streams.notes);
        return {
          board: boardId,
          stream,
          seq,
          opId,
          ids: patched.map(e => e.id),
          versions,
          count: patched.length,
          chunks,
          ...(!layout.ok ? { layout } : {}),
        };
      }, { signal });
    },

    /**
     * Soft-delete (`isDeleted: true`) elements by `id` with optional per-element `baseVersion` check (H2).
     * Accepts `ids` as strings or `{ id, baseVersion? }` objects, plus an optional `baseVersions` map.
     * @param {{ board?: string, ids?: Array<string | { id: string, baseVersion?: number }>, baseVersions?: Record<string, number>, stream?: string, signal?: AbortSignal }} [opts]
     */
    async deleteElements({ board, ids, baseVersions, stream = "board", signal } = {}) {
      if (!ELEMENT_STREAMS.includes(stream)) {
        throw new PlenaryError(`stream must be one of: ${ELEMENT_STREAMS.join(", ")}`, { code: "bad-request" });
      }
      if (!Array.isArray(ids) || ids.length === 0) {
        throw new PlenaryError("ids must be a non-empty array", { code: "bad-request" });
      }
      const bvMap = parseBaseVersionsMap(baseVersions);
      const seenIds = new Set();
      const targets = ids.map((item, idx) => {
        let id;
        let baseVersion;
        if (typeof item === "string") {
          id = assertId(item, `ids[${idx}]`);
        } else if (item && typeof item === "object" && !Array.isArray(item)) {
          id = assertId(item.id, `ids[${idx}].id`);
          if (item.baseVersion !== undefined) {
            baseVersion = assertNonNegInt(item.baseVersion, `ids[${idx}].baseVersion`);
          }
        } else {
          throw new PlenaryError(`ids[${idx}] must be a string or { id, baseVersion? }`, { code: "bad-request" });
        }
        if (seenIds.has(id)) {
          throw new PlenaryError(`duplicate element id in delete batch: ${id}`, { code: "conflict" });
        }
        seenIds.add(id);
        if (bvMap.has(id)) {
          const mapped = bvMap.get(id);
          if (baseVersion !== undefined && baseVersion !== mapped) {
            throw new PlenaryError(`conflicting baseVersion specified for ${id}`, { code: "bad-request" });
          }
          baseVersion = mapped;
        }
        return { id, baseVersion };
      });

      return withBoardSession(board, async ({ replica, commitElements, board: boardId }) => {
        const doc = replica.streams[stream];
        /** @type {Array<{ id: string, expectedVersion: number, actualVersion: number }>} */
        const conflicts = [];
        /** @type {any[]} */
        const existingList = [];

        for (const t of targets) {
          const existing = doc.get(t.id);
          if (!existing) {
            throw new PlenaryError(`element not found: ${t.id}`, { code: "not-found", details: { id: t.id } });
          }
          if (t.baseVersion !== undefined && existing.version !== t.baseVersion) {
            conflicts.push({ id: t.id, expectedVersion: t.baseVersion, actualVersion: existing.version });
          }
          existingList.push(existing);
        }

        if (conflicts.length > 0) {
          const first = conflicts[0];
          throw new PlenaryError(
            `version conflict on ${conflicts.length === 1 ? `element ${first.id}` : `${conflicts.length} elements`} (expected ${first.expectedVersion}, actual ${first.actualVersion})`,
            { code: "version-conflict", details: { conflicts } },
          );
        }

        // Match Editor.deleteIds: soft-delete target elements + their bound labels, and unbind arrows pointing at deleted ids.
        /** @type {Map<string, any>} */
        const mutations = new Map();
        const deletedIds = new Set();
        for (const existing of existingList) {
          const next = clone(existing);
          next.isDeleted = true;
          mutations.set(next.id, touch(next));
          deletedIds.add(next.id);
        }

        /** @type {string[]} */
        const unboundArrowIds = [];
        for (const live of doc.live()) {
          if (deletedIds.has(live.id)) continue;
          if (isLabel(live) && live.containerId && deletedIds.has(live.containerId)) {
            const nextLabel = clone(live);
            nextLabel.isDeleted = true;
            mutations.set(nextLabel.id, touch(nextLabel));
            deletedIds.add(nextLabel.id);
            continue;
          }
          const unbindStart = live.startBinding?.elementId && deletedIds.has(live.startBinding.elementId);
          const unbindEnd = live.endBinding?.elementId && deletedIds.has(live.endBinding.elementId);
          if (unbindStart || unbindEnd) {
            const nextArrow = clone(live);
            if (unbindStart) nextArrow.startBinding = null;
            if (unbindEnd) nextArrow.endBinding = null;
            mutations.set(nextArrow.id, touch(nextArrow));
            unboundArrowIds.push(nextArrow.id);
          }
        }

        const toCommit = [...mutations.values()];
        chunkElementsForOps(toCommit);
        const { opId, seq, chunks } = await commitElements(stream, toCommit);
        return {
          board: boardId,
          stream,
          seq,
          opId,
          ids: targets.map(t => t.id),
          deletedIds: [...deletedIds],
          ...(unboundArrowIds.length ? { unboundArrowIds } : {}),
          count: targets.length,
          chunks,
        };
      }, { signal });
    },

    /**
     * Set or clear `customData.anim` on one or more element IDs.
     * @param {{ board?: string, ids?: string[], id?: string, anim?: any, baseVersions?: Record<string, number>, stream?: string, signal?: AbortSignal }} [opts]
     */
    async setAnimation({ board, ids, id, anim, baseVersions, stream = "board", signal } = {}) {
      if (!ELEMENT_STREAMS.includes(stream)) {
        throw new PlenaryError(`stream must be one of: ${ELEMENT_STREAMS.join(", ")}`, { code: "bad-request" });
      }
      const idList = ids !== undefined ? ids : (id !== undefined ? [id] : null);
      if (!Array.isArray(idList) || idList.length === 0) {
        throw new PlenaryError("ids must be a non-empty array of element ids", { code: "bad-request" });
      }
      const seenIds = new Set();
      const cleanIds = idList.map((rawId, idx) => {
        const clean = assertId(rawId, `ids[${idx}]`);
        if (seenIds.has(clean)) {
          throw new PlenaryError(`duplicate element id in set_animation batch: ${clean}`, { code: "conflict" });
        }
        seenIds.add(clean);
        return clean;
      });
      if (anim === undefined) {
        throw new PlenaryError("anim is required (pass { preset, start?, duration?, easing?, loop? } or null to clear)", { code: "bad-request" });
      }
      const validatedAnim = validateAnim(anim, { allowNull: true });
      const bvMap = parseBaseVersionsMap(baseVersions);

      return withBoardSession(board, async ({ replica, commitElements, board: boardId }) => {
        const doc = replica.streams[stream];
        /** @type {Array<{ id: string, expectedVersion: number, actualVersion: number }>} */
        const conflicts = [];
        /** @type {any[]} */
        const existingList = [];

        for (const elId of cleanIds) {
          const existing = doc.get(elId);
          if (!existing) {
            throw new PlenaryError(`element not found: ${elId}`, { code: "not-found", details: { id: elId } });
          }
          if (bvMap.has(elId) && existing.version !== bvMap.get(elId)) {
            conflicts.push({ id: elId, expectedVersion: bvMap.get(elId), actualVersion: existing.version });
          }
          existingList.push(existing);
        }

        if (conflicts.length > 0) {
          const first = conflicts[0];
          throw new PlenaryError(
            `version conflict on ${conflicts.length === 1 ? `element ${first.id}` : `${conflicts.length} elements`} (expected ${first.expectedVersion}, actual ${first.actualVersion})`,
            { code: "version-conflict", details: { conflicts } },
          );
        }

        const updated = existingList.map(existing => {
          const next = clone(existing);
          next.customData = { layer: BASE_LAYER, z: 0, ...(next.customData ?? {}) };
          if (validatedAnim === null) delete next.customData.anim;
          else next.customData.anim = validatedAnim;
          return touch(next);
        });
        chunkElementsForOps(updated);
        const { opId, seq, chunks } = await commitElements(stream, updated);
        return {
          board: boardId,
          stream,
          seq,
          opId,
          ids: updated.map(e => e.id),
          anim: validatedAnim,
          count: updated.length,
          chunks,
        };
      }, { signal });
    },

    /**
     * Manage layers in `appState.herdr.layers`: list, create, rename, toggle_visible, toggle_locked, reorder.
     * @param {{ board?: string, action?: string, id?: string, name?: string, visible?: boolean, locked?: boolean, opacity?: number, order?: string[], signal?: AbortSignal }} [opts]
     */
    async manageLayers({ board, action, id, name, visible, locked, opacity, order, signal } = {}) {
      if (typeof action !== "string" || !LAYER_ACTIONS.has(action)) {
        throw new PlenaryError(`action must be one of: ${[...LAYER_ACTIONS].join(", ")}`, { code: "bad-request" });
      }
      if (action === "create") {
        const cleanName = assertString(name, "name").trim();
        if (!cleanName.length || cleanName.length > MAX_LAYER_NAME_CHARS) {
          throw new PlenaryError(`name must be 1..${MAX_LAYER_NAME_CHARS} characters`, { code: "bad-request" });
        }
        if (id !== undefined) assertId(id, "id");
        if (visible !== undefined) assertBoolean(visible, "visible");
        if (locked !== undefined) assertBoolean(locked, "locked");
        if (opacity !== undefined) {
          const opVal = assertFiniteNum(opacity, "opacity");
          if (opVal < 0 || opVal > 100) throw new PlenaryError("opacity must be in [0, 100]", { code: "bad-request" });
        }
      } else if (action === "rename") {
        assertId(id, "id");
        const cleanName = assertString(name, "name").trim();
        if (!cleanName.length || cleanName.length > MAX_LAYER_NAME_CHARS) {
          throw new PlenaryError(`name must be 1..${MAX_LAYER_NAME_CHARS} characters`, { code: "bad-request" });
        }
      } else if (action === "toggle_visible") {
        assertId(id, "id");
        if (visible !== undefined) assertBoolean(visible, "visible");
      } else if (action === "toggle_locked") {
        assertId(id, "id");
        if (locked !== undefined) assertBoolean(locked, "locked");
      } else if (action === "reorder") {
        if (!Array.isArray(order) || order.length === 0 || !order.every(x => typeof x === "string" && x.length > 0 && x.length <= MAX_ID_CHARS)) {
          throw new PlenaryError("order must be a non-empty array of layer ids", { code: "bad-request" });
        }
      }

      return withBoardSession(board, async ({ replica, commitOp, board: boardId }) => {
        const current = layersOf(replica.streams.board.appState).map(l => ({ ...l }));

        if (action === "list") {
          return { board: boardId, seq: replica.applied, layers: current, count: current.length };
        }

        let nextLayers = current;
        let targetLayer = null;

        if (action === "create") {
          if (current.length >= MAX_LAYERS) {
            throw new PlenaryError(`cannot create layer: maximum of ${MAX_LAYERS} layers reached`, { code: "limit" });
          }
          const layerId = id ?? newId();
          if (current.some(l => l.id === layerId)) {
            throw new PlenaryError(`layer id already exists: ${layerId}`, { code: "conflict" });
          }
          targetLayer = {
            id: layerId,
            name: name.trim(),
            visible: visible ?? true,
            locked: locked ?? false,
            opacity: opacity ?? 100,
          };
          nextLayers = [...current, targetLayer];
        } else if (action === "rename") {
          const idx = current.findIndex(l => l.id === id);
          if (idx < 0) throw new PlenaryError(`layer not found: ${id}`, { code: "not-found", details: { id } });
          targetLayer = { ...current[idx], name: name.trim() };
          nextLayers = current.map((l, i) => (i === idx ? targetLayer : l));
        } else if (action === "toggle_visible") {
          const idx = current.findIndex(l => l.id === id);
          if (idx < 0) throw new PlenaryError(`layer not found: ${id}`, { code: "not-found", details: { id } });
          targetLayer = { ...current[idx], visible: visible !== undefined ? visible : !current[idx].visible };
          nextLayers = current.map((l, i) => (i === idx ? targetLayer : l));
        } else if (action === "toggle_locked") {
          const idx = current.findIndex(l => l.id === id);
          if (idx < 0) throw new PlenaryError(`layer not found: ${id}`, { code: "not-found", details: { id } });
          targetLayer = { ...current[idx], locked: locked !== undefined ? locked : !current[idx].locked };
          nextLayers = current.map((l, i) => (i === idx ? targetLayer : l));
        } else if (action === "reorder") {
          const byId = new Map(current.map(l => [l.id, l]));
          const seen = new Set();
          const reordered = [];
          for (const lid of order) {
            if (seen.has(lid)) {
              throw new PlenaryError(`duplicate layer id in order: ${lid}`, { code: "bad-request" });
            }
            const found = byId.get(lid);
            if (!found) {
              throw new PlenaryError(`unknown layer id in order: ${lid}`, { code: "bad-request" });
            }
            seen.add(lid);
            reordered.push(found);
          }
          if (reordered.length !== current.length) {
            throw new PlenaryError("order must include every existing layer id exactly once", { code: "bad-request" });
          }
          nextLayers = reordered;
        }

        const { opId, seq } = await commitOp("board", { appState: { layers: nextLayers } });
        return {
          board: boardId,
          action,
          seq,
          opId,
          ...(targetLayer ? { layer: targetLayer } : {}),
          layers: nextLayers,
        };
      }, { signal });
    },

    /**
     * Parse and add a validated rich link card: GitHub issue/PR/discussion/file (`/blob/<ref>/<path>#L21[-L40]`),
     * Linear issue, Jira issue, or Azure DevOps work item/PR/repo/board. Other https URLs belong on a compact `text.link`.
     * @param {{ board?: string, url?: string, x?: number, y?: number, width?: number, height?: number, title?: string, layer?: string, id?: string, signal?: AbortSignal }} [opts]
     */
    async addLinkCard({ board, url, x = 0, y = 0, width, height, title, layer, id, signal } = {}) {
      if (typeof url !== "string" || !url.trim()) {
        throw new PlenaryError("url is required for add_link_card", { code: "bad-request" });
      }
      if (!safeHttpsUrl(url)) {
        throw new PlenaryError("invalid link card URL: must be a strict https:// URL (no credentials, ports, whitespace, quotes, angle brackets, or control characters)", { code: "bad-request" });
      }
      const parsed = parseLinkCardUrl(url);
      if (!parsed) {
        throw new PlenaryError("unsupported link card URL: expected a GitHub issue/PR/discussion or file (/<owner>/<repo>/blob/<ref>/<path>, optional #L21 or #L21-L40 with start <= end), Linear issue, Jira issue, or Azure DevOps work item/PR/repo/board URL; for any other https link use a text element with `link`", { code: "bad-request" });
      }
      const nx = assertFiniteNum(x, "x");
      const ny = assertFiniteNum(y, "y");
      /** @type {Record<string, any>} */
      const opts = { x: nx, y: ny };
      if (width !== undefined) {
        const nw = assertFiniteNum(width, "width");
        if (nw <= 0) throw new PlenaryError("width must be positive", { code: "bad-request" });
        opts.width = nw;
      }
      if (height !== undefined) {
        const nh = assertFiniteNum(height, "height");
        if (nh <= 0) throw new PlenaryError("height must be positive", { code: "bad-request" });
        opts.height = nh;
      }
      if (title !== undefined) opts.title = assertString(title, "title");
      if (layer !== undefined) opts.layer = assertId(layer, "layer");
      if (id !== undefined) opts.id = assertId(id, "id");

      const card = buildLinkCard(parsed, opts);
      if (!card) {
        throw new PlenaryError("failed to build link card element", { code: "bad-request" });
      }

      return withBoardSession(board, async ({ replica, commitOp, board: boardId }) => {
        if (replica.streams.board.getAny(card.id)) {
          throw new PlenaryError(`element id already exists: ${card.id}`, { code: "conflict" });
        }
        const { opId, seq } = await commitOp("board", { elements: [card] });
        return {
          board: boardId,
          seq,
          opId,
          id: card.id,
          provider: parsed.provider,
          kind: parsed.kind,
          key: parsed.key,
          title: card.customData.linkCard.title,
          url: parsed.url,
        };
      }, { signal });
    },

    /**
     * List all live frames on a board with `{ id, name, x, y, width, height, layer }`.
     * @param {{ board?: string, signal?: AbortSignal }} [opts]
     */
    async listFrames({ board, signal } = {}) {
      return withBoardSession(board, async ({ replica, board: boardId }) => {
        const frames = [...replica.streams.board.byId.values()]
          .filter(el => !el.isDeleted && el.type === "frame")
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
          .map(el => ({
            id: el.id,
            name: el.name ?? null,
            x: el.x,
            y: el.y,
            width: el.width,
            height: el.height,
            layer: layerOf(el),
          }));
        return {
          board: boardId,
          seq: replica.applied,
          frames,
          count: frames.length,
        };
      }, { signal });
    },

    /**
     * Manage Named Presentation Views (`{ id, name, frameId, visibleLayers }`) in `appState.herdr.views`.
     * @param {{ board?: string, action?: string, id?: string, name?: string, frameId?: string | null, visibleLayers?: string[], signal?: AbortSignal }} [opts]
     */
    async manageViews({ board, action, id, name, frameId, visibleLayers, signal } = {}) {
      if (typeof action !== "string" || !VIEW_ACTIONS.has(action)) {
        throw new PlenaryError(`action must be one of: ${[...VIEW_ACTIONS].join(", ")}`, { code: "bad-request" });
      }
      if (action === "create") {
        const cleanName = assertString(name, "name").trim();
        if (!cleanName.length || cleanName.length > MAX_LAYER_NAME_CHARS) {
          throw new PlenaryError(`name must be 1..${MAX_LAYER_NAME_CHARS} characters`, { code: "bad-request" });
        }
        if (id !== undefined) assertId(id, "id");
        if (frameId !== undefined && frameId !== null) assertId(frameId, "frameId");
        if (visibleLayers !== undefined) {
          if (!Array.isArray(visibleLayers) || !visibleLayers.every(l => typeof l === "string" && l.length > 0 && l.length <= MAX_ID_CHARS)) {
            throw new PlenaryError("visibleLayers must be an array of layer id strings", { code: "bad-request" });
          }
        }
      } else if (action === "delete") {
        assertId(id, "id");
      }

      return withBoardSession(board, async ({ replica, commitOp, board: boardId }) => {
        const rawViews = replica.streams.board.appState.herdr?.views;
        const current = Array.isArray(rawViews) ? rawViews.map(v => ({ ...v, visibleLayers: Array.isArray(v.visibleLayers) ? [...v.visibleLayers] : [] })) : [];

        if (action === "list") {
          return { board: boardId, seq: replica.applied, views: current, count: current.length };
        }

        if (action === "create") {
          if (current.length >= MAX_VIEWS) {
            throw new PlenaryError(`cannot create view: maximum of ${MAX_VIEWS} views reached`, { code: "limit" });
          }
          const viewId = id ?? newId();
          if (current.some(v => v.id === viewId)) {
            throw new PlenaryError(`view id already exists: ${viewId}`, { code: "conflict" });
          }
          const resolvedVisibleLayers = visibleLayers !== undefined
            ? [...new Set(visibleLayers)]
            : layersOf(replica.streams.board.appState).filter(l => l.visible).map(l => l.id);
          const newView = {
            id: viewId,
            name: name.trim(),
            frameId: frameId ?? null,
            visibleLayers: resolvedVisibleLayers,
          };
          const nextViews = [...current, newView];
          const { opId, seq } = await commitOp("board", { appState: { views: nextViews } });
          return {
            board: boardId,
            action: "create",
            seq,
            opId,
            view: newView,
            views: nextViews,
          };
        }

        // action === "delete"
        const idx = current.findIndex(v => v.id === id);
        if (idx < 0) {
          throw new PlenaryError(`view not found: ${id}`, { code: "not-found", details: { id } });
        }
        const nextViews = current.filter(v => v.id !== id);
        const { opId, seq } = await commitOp("board", { appState: { views: nextViews } });
        return {
          board: boardId,
          action: "delete",
          seq,
          opId,
          id,
          views: nextViews,
        };
      }, { signal });
    },

    /**
     * Parse Mermaid flowchart via packages/core/mermaid.js and push resulting elements over WS (chunked ≤512 KB).
     * @param {{ board?: string, source?: string, origin?: { x?: number, y?: number }, layer?: string, elbow?: boolean, signal?: AbortSignal }} [opts]
     */
    async addMermaid({ board, source, origin, layer, elbow = false, signal } = {}) {
      if (typeof source !== "string" || !source.trim()) {
        throw new PlenaryError("source (Mermaid flowchart text) is required", { code: "bad-request" });
      }
      let normOrigin;
      if (origin !== undefined) {
        if (!origin || typeof origin !== "object" || Array.isArray(origin)) {
          throw new PlenaryError("origin must be an object { x, y }", { code: "bad-request" });
        }
        normOrigin = {
          x: origin.x !== undefined ? assertFiniteNum(origin.x, "origin.x") : 0,
          y: origin.y !== undefined ? assertFiniteNum(origin.y, "origin.y") : 0,
        };
      }
      if (layer !== undefined) assertString(layer, "layer");

      let built;
      try {
        built = mermaidToElements(source, {
          ...(normOrigin ? { origin: normOrigin } : {}),
          ...(layer ? { layer } : {}),
          elbow: Boolean(elbow),
        });
      } catch (err) {
        throw new PlenaryError(`Mermaid parse error: ${err?.message ?? err}`, { code: "bad-mermaid" });
      }
      if (!built.elements.length) {
        throw new PlenaryError("Mermaid diagram produced no elements", { code: "bad-mermaid" });
      }
      chunkElementsForOps(built.elements);
      return withBoardSession(board, async ({ replica, commitElements, board: boardId }) => {
        const { opId, seq, chunks } = await commitElements("board", built.elements);
        const layout = checkBoardLayout(replica.streams.board, replica.streams.notes);
        return {
          board: boardId,
          seq,
          opId,
          ids: built.elements.map(e => e.id),
          count: built.elements.length,
          nodes: built.graph.nodes.size,
          edges: built.graph.edges.length,
          chunks,
          ...(!layout.ok ? { layout } : {}),
        };
      }, { signal });
    },

    /**
     * Deterministically audit a board (and its notes) for overlapping shapes, note occlusions,
     * overlapping frames, text overflow, arrow-through-box crossings, and literal `\n` escapes.
     * @param {{ board?: string, minOverlapPx?: number, maxClashes?: number, signal?: AbortSignal }} [opts]
     */
    async checkLayout({ board, minOverlapPx = 4, maxClashes = 100, signal } = {}) {
      const minPx = assertFiniteNum(minOverlapPx, "minOverlapPx");
      const cap = assertFiniteNum(maxClashes, "maxClashes");
      return withBoardSession(board, async ({ replica, board: boardId }) => {
        const report = checkBoardLayout(replica.streams.board, replica.streams.notes, {
          minOverlapPx: Math.max(0, minPx),
          maxClashes: Math.max(1, Math.min(500, Math.floor(cap))),
        });
        return { board: boardId, ...report };
      }, { signal });
    },

    /**
     * Push a sticky note (rectangle + bound text) on the `notes` stream over WS.
     * @param {{ board?: string, text?: string, x?: number, y?: number, width?: number, height?: number, backgroundColor?: string, strokeColor?: string, signal?: AbortSignal }} [opts]
     */
    async addNote({
      board,
      text,
      x,
      y,
      width = NOTE_DEFAULTS.width,
      height = NOTE_DEFAULTS.height,
      backgroundColor = NOTE_DEFAULTS.backgroundColor,
      strokeColor = NOTE_DEFAULTS.strokeColor,
      signal,
    } = {}) {
      if (typeof text !== "string" || !text.trim()) {
        throw new PlenaryError("text is required for add_note", { code: "bad-request" });
      }
      const autoPlace = x === undefined && y === undefined;
      const nx = x !== undefined ? assertFiniteNum(x, "x") : 0;
      const ny = y !== undefined ? assertFiniteNum(y, "y") : 0;
      const nw = assertFiniteNum(width, "width");
      const nh = assertFiniteNum(height, "height");
      if (nw <= 0 || nh <= 0) {
        throw new PlenaryError("width and height must be positive finite numbers", { code: "bad-request" });
      }
      const bg = assertString(backgroundColor, "backgroundColor");
      const sc = assertString(strokeColor, "strokeColor");

      return withBoardSession(board, async ({ replica, commitOp, board: boardId }) => {
        const draftRect = makeElement("rectangle", {
          x: nx,
          y: ny,
          width: nw,
          height: nh,
          backgroundColor: bg,
          fillStyle: "solid",
          strokeWidth: 1,
          roughness: 0,
          strokeColor: sc,
        });
        const label = makeElement("text", {
          x: draftRect.x,
          y: draftRect.y,
          text,
          originalText: text,
          fontSize: 24,
          fontFamily: 2,
          textAlign: "center",
          verticalAlign: "middle",
          containerId: draftRect.id,
        });
        // Auto-grow note height so text never overflows the bottom edge.
        const needH = Math.ceil(labelHostHeight(label, draftRect));
        if (needH > draftRect.height) draftRect.height = needH;
        // When no coordinates are specified, place the note in clear space outside existing shapes/notes.
        if (autoPlace) {
          const pos = findClearRect(replica.streams.board, replica.streams.notes, { width: draftRect.width, height: draftRect.height });
          draftRect.x = pos.x;
          draftRect.y = pos.y;
          label.x = pos.x;
          label.y = pos.y;
        }
        draftRect.boundElements = [{ id: label.id, type: "text" }];

        const { opId, seq } = await commitOp("notes", { elements: [draftRect, label] });
        const layout = checkBoardLayout(replica.streams.board, replica.streams.notes);
        return {
          board: boardId,
          seq,
          opId,
          id: draftRect.id,
          textId: label.id,
          ids: [draftRect.id, label.id],
          x: draftRect.x,
          y: draftRect.y,
          width: draftRect.width,
          height: draftRect.height,
          ...(!layout.ok ? { layout } : {}),
        };
      }, { signal });
    },

    /**
     * Push a comment thread (or reply to an existing thread) on the `records` stream over WS.
     * Supports optional `spot: { x, y }` (0..1) and optional `nodeId` (board-stream element anchors only).
     * @param {{ board?: string, text?: string, x?: number, y?: number, thread?: string, element?: string, stream?: string, spot?: { x: number, y: number }, nodeId?: string, signal?: AbortSignal }} [opts]
     */
    async addComment({ board, text, x = 0, y = 0, thread, element, stream = "board", spot, nodeId, signal } = {}) {
      if (typeof text !== "string" || !text.length) {
        throw new PlenaryError("text is required for add_comment", { code: "bad-request" });
      }
      const nx = assertFiniteNum(x, "x");
      const ny = assertFiniteNum(y, "y");
      if (!ELEMENT_STREAMS.includes(stream)) {
        throw new PlenaryError(`stream must be one of: ${ELEMENT_STREAMS.join(", ")}`, { code: "bad-request" });
      }
      const id = newId();
      let op;
      if (typeof thread === "string" && thread.trim()) {
        if (spot !== undefined) {
          throw new PlenaryError("spot is only allowed on element-anchored threads, not replies", { code: "bad-request" });
        }
        if (nodeId !== undefined) {
          throw new PlenaryError("nodeId is only allowed on element-anchored threads, not replies", { code: "bad-request" });
        }
        op = { do: "reply", id, thread: thread.trim(), text };
      } else if (typeof element === "string" && element.trim()) {
        let cleanNodeId;
        if (nodeId !== undefined) {
          if (stream !== "board") {
            throw new PlenaryError("nodeId is only allowed on board-stream element anchors", { code: "bad-request" });
          }
          cleanNodeId = assertId(nodeId, "nodeId");
        }
        const anchor = {
          stream,
          element: assertId(element.trim(), "element"),
          x: nx,
          y: ny,
          ...(spot !== undefined ? { spot: assertSpot(spot, "spot") } : {}),
          ...(cleanNodeId !== undefined ? { nodeId: cleanNodeId } : {}),
        };
        op = { do: "thread", id, anchor, text };
      } else {
        if (spot !== undefined) {
          throw new PlenaryError("spot is only allowed on element-anchored threads", { code: "bad-request" });
        }
        if (nodeId !== undefined) {
          throw new PlenaryError("nodeId is only allowed on element-anchored threads", { code: "bad-request" });
        }
        op = { do: "thread", id, anchor: { point: { x: nx, y: ny } }, text };
      }

      return withBoardSession(board, async ({ commitOp, board: boardId }) => {
        const { opId, seq } = await commitOp("records", op, { signal });
        return {
          board: boardId,
          seq,
          opId,
          id,
          thread: op.do === "reply" ? op.thread : id,
          action: op.do,
        };
      }, { signal });
    },

    /**
     * List comment threads with optional filters (`status`, `frameId`, `sinceSeq`, `mention`)
     * and resolved world coordinates (`x`, `y`, `detached`).
     * @param {{ board?: string, status?: "open" | "resolved" | "all", frameId?: string, sinceSeq?: number, mention?: string, signal?: AbortSignal }} [opts]
     */
    async listComments({ board, status = "all", frameId, sinceSeq, mention, signal } = {}) {
      const boardId = assertBoardId(board);
      if (typeof status !== "string" || !COMMENT_STATUSES.has(status)) {
        throw new PlenaryError("status must be one of: open, resolved, all", { code: "bad-request" });
      }
      if (frameId !== undefined) assertId(frameId, "frameId");
      if (sinceSeq !== undefined) assertNonNegInt(sinceSeq, "sinceSeq");
      if (mention !== undefined) {
        const cleanMention = assertString(mention, "mention").trim().replace(/^@/, "");
        if (!cleanMention.length) {
          throw new PlenaryError("mention must be a non-empty name", { code: "bad-request" });
        }
      }

      /** @type {any[] | null} */
      let diffEntries = null;
      if (sinceSeq !== undefined) {
        const diff = await fetchEntriesSince(boardId, sinceSeq, { signal });
        if (diff.compacted) {
          throw new PlenaryError(
            `history compacted since seq ${sinceSeq}; cannot filter comments by sinceSeq`,
            { code: "history-compacted", details: { fromSeq: sinceSeq, seq: diff.seq } },
          );
        }
        diffEntries = diff.entries;
      }

      return withBoardSession(boardId, async ({ replica }) => {
        const rawThreads = replica.recordsState().threads ?? [];
        const commentToThread = new Map();
        for (const t of rawThreads) {
          for (const c of t.comments ?? []) commentToThread.set(c.id, t.id);
        }

        /** @type {Set<string> | null} */
        let touchedThreads = null;
        if (diffEntries !== null) {
          touchedThreads = new Set();
          for (const e of diffEntries) {
            if (e.stream !== "records" || !e.op) continue;
            const op = e.op;
            if (op.do === "thread" || op.do === "resolve" || op.do === "reopen" || op.do === "move") {
              if (typeof op.id === "string") touchedThreads.add(op.id);
            } else if (op.do === "reply") {
              if (typeof op.thread === "string") touchedThreads.add(op.thread);
            } else if (op.do === "edit" || op.do === "delete" || op.do === "react") {
              const tid = commentToThread.get(op.id);
              if (tid) touchedThreads.add(tid);
            }
          }
        }

        const frameEl = frameId ? replica.streams.board.get(frameId) : null;
        const frameBox = frameEl ? bounds(frameEl, replica.streams.board) : null;

        const threads = [];
        for (const t of rawThreads) {
          // Skip hidden (root-deleted) threads
          if (t.comments?.[0]?.deleted !== undefined) continue;
          if (status === "open" && t.resolved) continue;
          if (status === "resolved" && !t.resolved) continue;
          if (touchedThreads !== null && !touchedThreads.has(t.id)) continue;
          if (mention !== undefined && !threadHasMention(t, mention)) continue;

          const coords = resolveCommentCoords(t, replica);

          if (frameId !== undefined) {
            let inFrame = false;
            if (t.anchor?.element && ELEMENT_STREAMS.includes(t.anchor.stream)) {
              const host = replica.streams[t.anchor.stream].get(t.anchor.element);
              if (host && (host.id === frameId || host.frameId === frameId)) {
                inFrame = true;
              }
            }
            if (!inFrame && frameBox && inBox({ x: coords.x, y: coords.y }, frameBox)) {
              inFrame = true;
            }
            if (!inFrame) continue;
          }

          threads.push({
            ...t,
            ...(t.anchor?.nodeId !== undefined ? { nodeId: t.anchor.nodeId } : {}),
            x: coords.x,
            y: coords.y,
            detached: coords.detached,
          });
        }

        return {
          board: boardId,
          seq: replica.applied,
          threads,
          count: threads.length,
        };
      }, { signal });
    },

    /**
     * Resolve an open comment thread (`records` action `resolve`).
     * @param {{ board?: string, thread?: string, id?: string, signal?: AbortSignal }} [opts]
     */
    async resolveComment({ board, thread, id, signal } = {}) {
      const threadId = assertId(thread ?? id, "thread");
      return withBoardSession(board, async ({ commitOp, board: boardId }) => {
        const { opId, seq } = await commitOp("records", { do: "resolve", id: threadId }, { signal });
        return { board: boardId, seq, opId, thread: threadId, action: "resolve" };
      }, { signal });
    },

    /**
     * Reopen a resolved comment thread (`records` action `reopen`).
     * @param {{ board?: string, thread?: string, id?: string, signal?: AbortSignal }} [opts]
     */
    async reopenComment({ board, thread, id, signal } = {}) {
      const threadId = assertId(thread ?? id, "thread");
      return withBoardSession(board, async ({ commitOp, board: boardId }) => {
        const { opId, seq } = await commitOp("records", { do: "reopen", id: threadId }, { signal });
        return { board: boardId, seq, opId, thread: threadId, action: "reopen" };
      }, { signal });
    },

    /**
     * Add or remove an emoji reaction on a comment (`records` action `react`, explicit `on: true|false`).
     * @param {{ board?: string, comment?: string, id?: string, emoji?: string, on?: boolean, signal?: AbortSignal }} [opts]
     */
    async reactComment({ board, comment, id, emoji, on, signal } = {}) {
      const commentId = assertId(comment ?? id, "comment");
      const cleanEmoji = assertString(emoji, "emoji");
      if (!cleanEmoji.length || cleanEmoji.length > 32) {
        throw new PlenaryError("emoji must be 1..32 characters", { code: "bad-request" });
      }
      const wantOn = assertBoolean(on, "on");
      return withBoardSession(board, async ({ commitOp, board: boardId }) => {
        const { opId, seq } = await commitOp("records", { do: "react", id: commentId, emoji: cleanEmoji, on: wantOn }, { signal });
        return { board: boardId, seq, opId, comment: commentId, emoji: cleanEmoji, on: wantOn, action: "react" };
      }, { signal });
    },

    /**
     * Edit an existing comment's text (`records` action `edit`).
     * @param {{ board?: string, comment?: string, id?: string, text?: string, signal?: AbortSignal }} [opts]
     */
    async editComment({ board, comment, id, text, signal } = {}) {
      const commentId = assertId(comment ?? id, "comment");
      const cleanText = assertString(text, "text");
      if (!cleanText.length) {
        throw new PlenaryError("text must be non-empty", { code: "bad-request" });
      }
      return withBoardSession(board, async ({ commitOp, board: boardId }) => {
        const { opId, seq } = await commitOp("records", { do: "edit", id: commentId, text: cleanText }, { signal });
        return { board: boardId, seq, opId, comment: commentId, action: "edit" };
      }, { signal });
    },

    /**
     * Delete an existing comment (`records` action `delete`).
     * @param {{ board?: string, comment?: string, id?: string, signal?: AbortSignal }} [opts]
     */
    async deleteComment({ board, comment, id, signal } = {}) {
      const commentId = assertId(comment ?? id, "comment");
      return withBoardSession(board, async ({ commitOp, board: boardId }) => {
        const { opId, seq } = await commitOp("records", { do: "delete", id: commentId }, { signal });
        return { board: boardId, seq, opId, comment: commentId, action: "delete" };
      }, { signal });
    },

    /**
     * Move a comment thread to a new point or element anchor (`records` action `move`).
     * @param {{ board?: string, thread?: string, id?: string, x?: number, y?: number, element?: string, stream?: string, spot?: { x: number, y: number }, signal?: AbortSignal }} [opts]
     */
    async moveComment({ board, thread, id, x, y, element, stream = "board", spot, signal } = {}) {
      const threadId = assertId(thread ?? id, "thread");
      if (!ELEMENT_STREAMS.includes(stream)) {
        throw new PlenaryError(`stream must be one of: ${ELEMENT_STREAMS.join(", ")}`, { code: "bad-request" });
      }
      let anchor;
      if (typeof element === "string" && element.trim()) {
        const nx = x !== undefined ? assertFiniteNum(x, "x") : 0;
        const ny = y !== undefined ? assertFiniteNum(y, "y") : 0;
        anchor = {
          stream,
          element: assertId(element.trim(), "element"),
          x: nx,
          y: ny,
          ...(spot !== undefined ? { spot: assertSpot(spot, "spot") } : {}),
        };
      } else {
        if (spot !== undefined) {
          throw new PlenaryError("spot is only allowed on element-anchored moves", { code: "bad-request" });
        }
        const nx = assertFiniteNum(x, "x");
        const ny = assertFiniteNum(y, "y");
        anchor = { point: { x: nx, y: ny } };
      }
      return withBoardSession(board, async ({ commitOp, board: boardId }) => {
        const { opId, seq } = await commitOp("records", { do: "move", id: threadId, anchor }, { signal });
        return { board: boardId, seq, opId, thread: threadId, anchor, action: "move" };
      }, { signal });
    },

    /** Unified comment lifecycle dispatcher for MCP/CLI (`list`, `resolve`, `reopen`, `react`, `edit`, `delete`, `move`). */
    async manageComments(opts = {}) {
      const action = opts?.action;
      switch (action) {
        case "list": return client.listComments(opts);
        case "resolve": return client.resolveComment(opts);
        case "reopen": return client.reopenComment(opts);
        case "react": return client.reactComment(opts);
        case "edit": return client.editComment(opts);
        case "delete": return client.deleteComment(opts);
        case "move": return client.moveComment(opts);
        default:
          throw new PlenaryError("action must be one of: list, resolve, reopen, react, edit, delete, move", { code: "bad-request" });
      }
    },

    /**
     * Upload a raster image or video blob via WS signed URL (`{ t: "blob", sha1, put: true }`) + HTTP PUT.
     * Refuses SVG, PLAST1, and unknown types before any network call. Never sends the bearer token on blob HTTP requests.
     * @param {{ board?: string, filePath?: string, data?: string, base64?: string, bytes?: Uint8Array, signal?: AbortSignal }} [opts]
     */
    async uploadBlob({ board, filePath, data, base64, bytes, signal } = {}) {
      const boardId = assertBoardId(board);
      const rawBase64 = data ?? base64;
      const provided = [filePath !== undefined, rawBase64 !== undefined, bytes !== undefined].filter(Boolean).length;
      if (provided !== 1) {
        throw new PlenaryError("upload_blob requires exactly one of filePath or data (base64)", { code: "bad-request" });
      }
      /** @type {Uint8Array} */
      let buf;
      if (bytes !== undefined) {
        if (!(bytes instanceof Uint8Array)) {
          throw new PlenaryError("bytes must be a Uint8Array", { code: "bad-request" });
        }
        buf = bytes;
      } else if (filePath !== undefined) {
        const cleanPath = assertString(filePath, "filePath").trim();
        if (!cleanPath) throw new PlenaryError("filePath must be non-empty", { code: "bad-request" });
        try {
          buf = new Uint8Array(readFileSync(cleanPath));
        } catch (err) {
          throw new PlenaryError(`could not read file: ${err?.message ?? err}`, { code: "bad-request" });
        }
      } else {
        if (typeof rawBase64 !== "string" || !rawBase64.trim()) {
          throw new PlenaryError("data must be a non-empty base64 string", { code: "bad-request" });
        }
        buf = new Uint8Array(Buffer.from(rawBase64.trim(), "base64"));
      }
      if (!buf.byteLength) {
        throw new PlenaryError("blob cannot be empty", { code: "bad-request" });
      }
      const kind = blobKind(buf);
      if (!kind || (!IMAGE_KINDS.has(kind) && !VIDEO_KINDS.has(kind))) {
        throw new PlenaryError("unsupported blob type: only PNG, JPEG, GIF, WebP, MP4, WebM, and QuickTime are allowed", { code: "bad-request" });
      }
      const maxBytes = VIDEO_KINDS.has(kind) ? MAX_VIDEO_BLOB_BYTES : MAX_BLOB_BYTES;
      if (buf.byteLength > maxBytes) {
        throw new PlenaryError(`blob exceeds max size (${buf.byteLength} > ${maxBytes} bytes)`, { code: "too-large" });
      }
      const sha1 = createHash("sha1").update(buf).digest("hex");
      const mimeType = BLOB_MIME[kind];

      const signedUrl = await withBoardSession(boardId, async session => {
        return session.requestBlobUrl(sha1, { put: true, signal });
      }, { signal });

      const resolvedUrl = new URL(signedUrl, `${baseUrl}/`).href;
      const res = await putBlob(resolvedUrl, buf, { mimeType: mimeType, label: "blob", signal });
      return {
        fileId: sha1,
        mimeType,
        bytes: buf.byteLength,
        created: res.status === 201,
      };
    },

    /**
     * Download a media blob by its 40-hex SHA-1 `fileId`, verifying SHA-1 integrity.
     * Never sends the bearer token on blob HTTP requests.
     * @param {{ board?: string, fileId?: string, sha1?: string, signal?: AbortSignal }} [opts]
     * @returns {Promise<Uint8Array>}
     */
    async downloadBlob({ board, fileId, sha1, signal } = {}) {
      const boardId = assertBoardId(board);
      const targetHash = fileId ?? sha1;
      if (!isSha1(targetHash)) {
        throw new PlenaryError("fileId must be 40 lowercase hex characters", { code: "bad-request" });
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
        if (timeoutSig.aborted) throw new PlenaryError(`blob GET timed out after ${timeoutMs}ms`, { code: "timeout" });
        throw new PlenaryError(`blob GET failed: ${err?.message ?? err}`, { code: "network-error" });
      }
      if (!res.ok) {
        let parsed = null;
        try { parsed = await res.json(); } catch { /* ignore */ }
        const code = typeof parsed?.error === "string" ? parsed.error : `http-${res.status}`;
        throw new PlenaryError(`blob GET failed (${res.status} ${code})`, { code, status: res.status, details: parsed });
      }
      const out = new Uint8Array(await res.arrayBuffer());
      const actualSha1 = createHash("sha1").update(out).digest("hex");
      if (actualSha1 !== targetHash) {
        throw new PlenaryError(
          `blob integrity check failed: expected SHA-1 ${targetHash}, got ${actualSha1}`,
          { code: "hash-mismatch", details: { expected: targetHash, actual: actualSha1 } },
        );
      }
      return out;
    },

    /**
     * Read incremental board changes after `sinceSeq`.
     * Returns `{ fromSeq, seq, complete: true, elements, deletedIds, notes, deletedNoteIds, settings, records }`
     * or `{ fromSeq, seq, complete: false, reason: "history-compacted" }` when history was folded.
     * @param {{ board?: string, sinceSeq?: number, signal?: AbortSignal }} [opts]
     */
    async readDiff({ board, sinceSeq, signal } = {}) {
      const boardId = assertBoardId(board);
      const fromSeq = assertNonNegInt(sinceSeq, "sinceSeq");
      const raw = await fetchEntriesSince(boardId, fromSeq, { signal });
      if (raw.compacted) {
        return {
          board: boardId,
          fromSeq,
          seq: raw.seq,
          complete: false,
          reason: "history-compacted",
        };
      }
      /** @type {Map<string, any>} */
      const boardById = new Map();
      /** @type {Map<string, any>} */
      const notesById = new Map();
      /** @type {Record<string, any>} */
      const settings = {};
      /** @type {any[]} */
      const records = [];

      for (const e of raw.entries) {
        if (e.stream === "board") {
          for (const el of e.op?.elements ?? []) boardById.set(el.id, el);
          if (e.op?.appState) Object.assign(settings, e.op.appState);
        } else if (e.stream === "notes") {
          for (const el of e.op?.elements ?? []) notesById.set(el.id, el);
        } else if (e.stream === "records") {
          records.push({
            seq: e.seq,
            by: e.by ?? null,
            name: e.name ?? null,
            at: e.at ?? null,
            op: e.op,
          });
        }
      }

      const elements = [];
      const deletedIds = [];
      for (const el of boardById.values()) {
        if (el.isDeleted) deletedIds.push(el.id);
        else elements.push(el);
      }
      elements.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      deletedIds.sort();

      const notes = [];
      const deletedNoteIds = [];
      for (const el of notesById.values()) {
        if (el.isDeleted) deletedNoteIds.push(el.id);
        else notes.push(el);
      }
      notes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      deletedNoteIds.sort();

      return {
        board: boardId,
        fromSeq,
        seq: raw.seq,
        complete: true,
        elements,
        deletedIds,
        notes,
        deletedNoteIds,
        settings,
        records,
      };
    },

    /**
     * Wait for matching events (`comments`, `elements`, `settings`) after `sinceSeq` on the pooled session.
     * Returns immediately when a matching event already exists or arrives, or returns an empty list at `timeoutMs`.
     * Aborting `signal` ends only this waiting call without closing the shared session.
     * @param {{ board?: string, sinceSeq?: number, timeoutMs?: number, filter?: string | string[], signal?: AbortSignal }} [opts]
     */
    async watchEvents({ board, sinceSeq, timeoutMs: waitMs = DEFAULT_TIMEOUT_MS, filter, signal } = {}) {
      const boardId = assertBoardId(board);
      if (sinceSeq !== undefined) assertNonNegInt(sinceSeq, "sinceSeq");
      const boundedWait = assertFiniteNum(waitMs, "timeoutMs");
      if (boundedWait < 0 || boundedWait > 300_000) {
        throw new PlenaryError("timeoutMs must be in [0, 300000]", { code: "bad-request" });
      }
      const filterSet = normalizeWatchFilter(filter);

      return withBoardSession(boardId, async session => {
        let cursor = sinceSeq ?? session.replica.applied;
        if (cursor > session.replica.applied) {
          throw new PlenaryError(`sinceSeq (${cursor}) exceeds board seq (${session.replica.applied})`, { code: "bad-request" });
        }

        // Check already-received events after cursor
        if (cursor < session.replica.applied) {
          if (cursor < session.entryLogFloor) {
            const raw = await fetchEntriesSince(boardId, cursor, { signal });
            if (raw.compacted) {
              throw new PlenaryError(
                `history compacted since seq ${cursor}; cannot watch from sinceSeq`,
                { code: "history-compacted", details: { fromSeq: cursor, seq: raw.seq } },
              );
            }
            const matched = raw.entries
              .filter(e => filterSet.has(classifyEntry(e)))
              .map(formatWatchEvent);
            if (matched.length > 0) {
              return { board: boardId, seq: raw.seq, events: matched, timedOut: false };
            }
            cursor = raw.seq;
          }
          // Check any entries buffered in session.entryLog after cursor (including ones that arrived during fetchEntriesSince)
          if (cursor < session.replica.applied && cursor >= session.entryLogFloor) {
            const matched = session.entryLog
              .filter(e => e.seq > cursor && filterSet.has(classifyEntry(e)))
              .map(formatWatchEvent);
            if (matched.length > 0) {
              return { board: boardId, seq: session.replica.applied, events: matched, timedOut: false };
            }
            cursor = session.replica.applied;
          }
        }

        if (boundedWait === 0) {
          return { board: boardId, seq: Math.max(cursor, session.replica.applied), events: [], timedOut: true };
        }

        return await new Promise((resolve, reject) => {
          let settled = false;
          let timer = null;
          let unwatch = null;

          const finish = (err, val) => {
            if (settled) return;
            settled = true;
            if (timer) { clearTimeout(timer); timer = null; }
            if (unwatch) { unwatch(); unwatch = null; }
            if (signal) signal.removeEventListener("abort", onAbort);
            if (err) reject(err);
            else resolve(val);
          };

          const onAbort = () => finish(new PlenaryError("request cancelled", { code: "cancelled" }));
          if (signal) {
            if (signal.aborted) { onAbort(); return; }
            signal.addEventListener("abort", onAbort, { once: true });
          }

          unwatch = session.addWatcher(
            entries => {
              const matched = entries
                .filter(e => e.seq > cursor && filterSet.has(classifyEntry(e)))
                .map(formatWatchEvent);
              if (matched.length > 0) {
                const lastSeq = matched[matched.length - 1].seq;
                finish(null, { board: boardId, seq: lastSeq, events: matched, timedOut: false });
              } else if (entries.length > 0) {
                cursor = Math.max(cursor, entries[entries.length - 1].seq);
              }
            },
            err => finish(err),
          );

          timer = setTimeout(() => {
            finish(null, { board: boardId, seq: Math.max(cursor, session.replica.applied), events: [], timedOut: true });
          }, boundedWait);
          timer.unref?.();
        });
      }, { signal });
    },

    /**
     * Atomically validate and apply `add`, `update`, `delete` as a single element op (<= MAX_OP_BYTES),
     * then record it as an AI run (unless `recordAiRun` is false), then post any `commentReply` ops and the
     * `replyToThreadId` changelog, each ending with the run's footer. Rejects unknown keys with `bad-request`.
     * @param {{ board?: string, stream?: string, add?: any[], update?: any[], delete?: any[], commentReply?: any[], recordAiRun?: boolean | { summary?: string, triggerThreadId?: string }, triggerThreadId?: string, summary?: string, replyToThreadId?: string, signal?: AbortSignal }} [opts]
     */
    async applyBoardTransaction(opts = {}) {
      if (!opts || typeof opts !== "object" || Array.isArray(opts)) {
        throw new PlenaryError("transaction arguments must be an object", { code: "bad-request" });
      }
      for (const k of Object.keys(opts)) {
        if (!TX_ALLOWED_KEYS.has(k)) {
          throw new PlenaryError(`unknown transaction key: ${k}`, { code: "bad-request" });
        }
      }
      const { board, stream = "board", add, update, delete: del, commentReply, recordAiRun, triggerThreadId, summary, replyToThreadId, signal } = opts;
      const boardId = assertBoardId(board);
      if (!ELEMENT_STREAMS.includes(stream)) {
        throw new PlenaryError(`stream must be one of: ${ELEMENT_STREAMS.join(", ")}`, { code: "bad-request" });
      }

      const addList = add === undefined ? [] : add;
      const updateList = update === undefined ? [] : update;
      const deleteList = del === undefined ? [] : del;
      const replyList = commentReply === undefined ? [] : commentReply;

      if (!Array.isArray(addList)) throw new PlenaryError("add must be an array", { code: "bad-request" });
      if (!Array.isArray(updateList)) throw new PlenaryError("update must be an array", { code: "bad-request" });
      if (!Array.isArray(deleteList)) throw new PlenaryError("delete must be an array", { code: "bad-request" });
      if (!Array.isArray(replyList)) throw new PlenaryError("commentReply must be an array", { code: "bad-request" });

      if (addList.length === 0 && updateList.length === 0 && deleteList.length === 0 && replyList.length === 0 && replyToThreadId === undefined) {
        throw new PlenaryError("transaction must contain at least one add, update, delete, or commentReply entry (or a replyToThreadId)", { code: "bad-request" });
      }

      // Pre-validate add specs
      const builtAdds = addList.map(normalizeElement);
      const addIds = new Set();
      for (const el of builtAdds) {
        if (addIds.has(el.id)) throw new PlenaryError(`duplicate element id in transaction add: ${el.id}`, { code: "conflict" });
        addIds.add(el.id);
      }

      // Pre-validate update specs
      const updateIds = new Set();
      const updateSpecs = updateList.map((u, idx) => {
        if (!u || typeof u !== "object" || Array.isArray(u)) {
          throw new PlenaryError(`update[${idx}] must be an object`, { code: "bad-request" });
        }
        const id = assertId(u.id, `update[${idx}].id`);
        if (updateIds.has(id)) throw new PlenaryError(`duplicate element id in transaction update: ${id}`, { code: "conflict" });
        if (addIds.has(id)) throw new PlenaryError(`element id ${id} appears in both add and update`, { code: "bad-request" });
        updateIds.add(id);
        const baseVersion = u.baseVersion !== undefined ? assertNonNegInt(u.baseVersion, `update[${idx}].baseVersion`) : undefined;
        return { id, baseVersion, raw: u };
      });

      // Pre-validate delete specs
      const deleteIds = new Set();
      const deleteSpecs = deleteList.map((item, idx) => {
        let id;
        let baseVersion;
        if (typeof item === "string") {
          id = assertId(item, `delete[${idx}]`);
        } else if (item && typeof item === "object" && !Array.isArray(item)) {
          id = assertId(item.id, `delete[${idx}].id`);
          if (item.baseVersion !== undefined) baseVersion = assertNonNegInt(item.baseVersion, `delete[${idx}].baseVersion`);
        } else {
          throw new PlenaryError(`delete[${idx}] must be a string or { id, baseVersion? }`, { code: "bad-request" });
        }
        if (deleteIds.has(id)) throw new PlenaryError(`duplicate element id in transaction delete: ${id}`, { code: "conflict" });
        if (addIds.has(id) || updateIds.has(id)) {
          throw new PlenaryError(`element id ${id} cannot appear in delete alongside add/update`, { code: "bad-request" });
        }
        deleteIds.add(id);
        return { id, baseVersion };
      });

      // A run records how to undo the element changes, so replies alone leave nothing to record.
      const willRecord = recordAiRun !== false && addList.length + updateList.length + deleteList.length > 0;

      // Pre-validate commentReply specs
      const replySpecs = replyList.map((r, idx) => {
        if (!isPlainObject(r)) {
          throw new PlenaryError(`commentReply[${idx}] must be an object { thread, text }`, { code: "bad-request" });
        }
        for (const k of Object.keys(r)) {
          if (k !== "thread" && k !== "text") {
            throw new PlenaryError(`unknown key in commentReply[${idx}]: ${k}`, { code: "bad-request" });
          }
        }
        const thread = assertId(r.thread, `commentReply[${idx}].thread`);
        const text = assertString(r.text, `commentReply[${idx}].text`);
        assertReplyText(text, `commentReply[${idx}].text`, willRecord);
        return { thread, text, label: `commentReply[${idx}]` };
      });
      const changelog = changelogReply({ replyToThreadId, recordAiRun, summary, footer: willRecord });
      const lockIds = stream === "board" ? [...addIds, ...updateIds, ...deleteIds] : [];

      // The turn covers the revision read through the op's settlement; the run and the replies come after it.
      const written = await sessionPool.withTurn(boardId, lockIds, () => withBoardSession(boardId, ({ replica, commitConfirmed, whenSettled }) => whenSettled(stream, lockIds, async () => {
        const doc = replica.streams[stream];
        /** @type {Array<{ id: string, expectedVersion: number, actualVersion: number }>} */
        const conflicts = [];

        // Validate adds against live doc
        for (const el of builtAdds) {
          if (doc.getAny(el.id)) {
            throw new PlenaryError(`element id already exists: ${el.id}`, { code: "conflict", details: { id: el.id } });
          }
        }

        // Validate updates against live doc
        const existingUpdates = [];
        for (const spec of updateSpecs) {
          const existing = doc.get(spec.id);
          if (!existing) {
            throw new PlenaryError(`element not found: ${spec.id}`, { code: "not-found", details: { id: spec.id } });
          }
          if (spec.baseVersion !== undefined && existing.version !== spec.baseVersion) {
            conflicts.push({ id: spec.id, expectedVersion: spec.baseVersion, actualVersion: existing.version });
          }
          existingUpdates.push({ existing, raw: spec.raw });
        }

        // Validate deletes against live doc
        const existingDeletes = [];
        for (const spec of deleteSpecs) {
          const existing = doc.get(spec.id);
          if (!existing) {
            throw new PlenaryError(`element not found: ${spec.id}`, { code: "not-found", details: { id: spec.id } });
          }
          if (spec.baseVersion !== undefined && existing.version !== spec.baseVersion) {
            conflicts.push({ id: spec.id, expectedVersion: spec.baseVersion, actualVersion: existing.version });
          }
          existingDeletes.push(existing);
        }

        if (conflicts.length > 0) {
          const first = conflicts[0];
          throw new PlenaryError(
            `version conflict on ${conflicts.length === 1 ? `element ${first.id}` : `${conflicts.length} elements`} (expected ${first.expectedVersion}, actual ${first.actualVersion})`,
            { code: "version-conflict", details: { conflicts } },
          );
        }

        // Validate reply thread existence before writing anything
        for (const r of replySpecs) assertReplyThread(replica, r.thread);
        if (changelog) assertReplyThread(replica, changelog.thread);

        // Build all element mutations into a single map (single element op)
        /** @type {Map<string, any>} */
        const mutations = new Map();

        // 1. Reconcile added containers
        if (builtAdds.length > 0) {
          const reconciled = reconcileAddedContainers(builtAdds, doc);
          for (const el of reconciled) mutations.set(el.id, el);
        }

        // 2. Apply updates + sync bound labels
        const patchedList = existingUpdates.map(({ existing, raw }) => applyElementPatch(existing, raw));
        for (let i = 0; i < patchedList.length; i++) {
          const { existing } = existingUpdates[i];
          const next = patchedList[i];
          // Preserve any boundElements added to this host during add reconciliation
          const reconciledHost = mutations.get(next.id);
          if (reconciledHost && Array.isArray(reconciledHost.boundElements)) {
            next.boundElements = reconciledHost.boundElements;
          }
          mutations.set(next.id, next);
          if (isShape(existing)) {
            const label = doc.labelOf(existing);
            if (label && !updateIds.has(label.id) && !deleteIds.has(label.id)) {
              const dx = (next.x ?? 0) - (existing.x ?? 0);
              const dy = (next.y ?? 0) - (existing.y ?? 0);
              const oldLayer = layerOf(existing);
              const newLayer = layerOf(next);
              if (dx !== 0 || dy !== 0 || oldLayer !== newLayer) {
                const nextLabel = clone(label);
                if (dx !== 0 || dy !== 0) {
                  nextLabel.x = (nextLabel.x ?? 0) + dx;
                  nextLabel.y = (nextLabel.y ?? 0) + dy;
                }
                if (oldLayer !== newLayer) {
                  nextLabel.customData = { z: 0, ...(nextLabel.customData ?? {}), layer: newLayer };
                }
                mutations.set(nextLabel.id, touch(nextLabel));
              }
            }
          }
        }

        // 3. Apply deletes + cascade bound labels + unbind arrows
        const cascadedDeleted = new Set();
        for (const existing of existingDeletes) {
          const next = clone(existing);
          next.isDeleted = true;
          mutations.set(next.id, touch(next));
          cascadedDeleted.add(next.id);
        }
        if (cascadedDeleted.size > 0) {
          for (const live of doc.live()) {
            if (cascadedDeleted.has(live.id)) continue;
            if (isLabel(live) && live.containerId && cascadedDeleted.has(live.containerId)) {
              const nextLabel = clone(live);
              nextLabel.isDeleted = true;
              mutations.set(nextLabel.id, touch(nextLabel));
              cascadedDeleted.add(nextLabel.id);
              continue;
            }
            const unbindStart = live.startBinding?.elementId && cascadedDeleted.has(live.startBinding.elementId);
            const unbindEnd = live.endBinding?.elementId && cascadedDeleted.has(live.endBinding.elementId);
            if (unbindStart || unbindEnd) {
              const baseArrow = mutations.get(live.id) ?? clone(live);
              if (unbindStart) baseArrow.startBinding = null;
              if (unbindEnd) baseArrow.endBinding = null;
              mutations.set(baseArrow.id, mutations.has(live.id) ? baseArrow : touch(baseArrow));
            }
          }
        }

        const allElements = [...mutations.values()];
        if (allElements.length > 0) {
          const bytes = utf8Bytes(JSON.stringify({ elements: allElements }));
          if (bytes > MAX_OP_BYTES) {
            throw new PlenaryError(
              `transaction element batch exceeds MAX_OP_BYTES (${bytes} > ${MAX_OP_BYTES} bytes)`,
              { code: "too-large", details: { bytes, maxBytes: MAX_OP_BYTES } },
            );
          }
        }

        // Capture pre-mutation snapshots for the AI run rollback journal
        /** @type {Map<string, any>} */
        const preSnapshots = new Map();
        /** @type {string[]} */
        const artboardIds = [];
        for (const el of allElements) {
          const prev = doc.getAny(el.id);
          if (prev) preSnapshots.set(el.id, clone(prev));
          if (stream === "board" && (artboardOf(el) || artboardOf(prev))) {
            el.versionNonce = YIELD_NONCE;
            artboardIds.push(el.id);
          }
        }

        const ids = {
          addedIds: builtAdds.map(e => e.id),
          updatedIds: patchedList.map(e => e.id),
          deletedIds: [...cascadedDeleted],
        };
        if (allElements.length === 0) return { ids, opId: null, seq: replica.applied, inverseElements: [] };

        // Commit element batch as ONE op
        const { opId, seq, sent, lost } = await commitConfirmed(stream, allElements, artboardIds, { signal });
        if (lost.length > 0) {
          const lostIds = new Set(lost.map(l => l.id));
          const landedIds = sent.map(el => el.id).filter(id => !lostIds.has(id));
          throw new PlenaryError(
            `version conflict on artboard ${lost.map(l => l.id).join(", ")}: another write reached the board first`
            + (landedIds.length ? `; the transaction's other element changes were committed (${landedIds.join(", ")})` : ""),
            {
              code: "version-conflict",
              details: {
                conflicts: lost.map(l => ({ id: l.id, expectedVersion: l.sent.version - 1, actualVersion: l.room?.version ?? null })),
                writeCommitted: landedIds.length > 0,
                committedIds: landedIds,
                opId,
              },
            },
          );
        }
        return { ids, opId, seq, inverseElements: sent.map(el => buildInverseElement(preSnapshots.get(el.id) ?? null, el)) };
      }, { signal }), { signal }), { signal });

      const { ids } = written;
      const defaultSummary = `Transaction on ${stream} (+${ids.addedIds.length} ~${ids.updatedIds.length} -${ids.deletedIds.length})`;
      const { run, posted } = await finishWrite({
        boardId,
        recordAiRun,
        summary,
        triggerThreadId: triggerThreadId ?? replyToThreadId,
        defaultSummary,
        inverseOps: written.inverseElements.length ? [{ stream, op: { elements: written.inverseElements } }] : [],
        replies: [...replySpecs, ...(changelog ? [changelog] : [])],
        committed: { elementsOpId: written.opId, ...ids },
        signal,
      });
      const lastReply = posted[posted.length - 1];
      return {
        board: boardId,
        stream,
        seq: lastReply?.seq ?? written.seq,
        opId: written.opId ?? lastReply?.opId ?? null,
        ...ids,
        replies: posted,
        ...run,
      };
    },

    /**
     * All-Hands Moderation (#33): set `{ locked?, mutedUsers? }` in `appState.herdr.moderation` over Protocol v1.1 WS.
     * @param {{ board?: string, locked?: boolean, mutedUsers?: string[], signal?: AbortSignal }} [opts]
     */
    async setModeration({ board, locked, mutedUsers, signal } = {}) {
      if (locked === undefined && mutedUsers === undefined) {
        throw new PlenaryError("at least one of locked or mutedUsers is required", { code: "bad-request" });
      }
      if (locked !== undefined) assertBoolean(locked, "locked");
      if (mutedUsers !== undefined) {
        const why = moderationProblem({ locked: false, mutedUsers });
        if (why) throw new PlenaryError(why, { code: "bad-request" });
      }

      return withBoardSession(board, async ({ replica, commitOp, board: boardId }) => {
        const current = moderationOf(replica.streams.board.appState);
        const next = {
          locked: locked !== undefined ? locked : current.locked,
          mutedUsers: mutedUsers !== undefined ? [...mutedUsers] : [...current.mutedUsers],
        };
        const why = moderationProblem(next);
        if (why) throw new PlenaryError(why, { code: "bad-request" });
        const { opId, seq } = await commitOp("board", { appState: { moderation: next } });
        return {
          board: boardId,
          seq,
          opId,
          moderation: next,
        };
      }, { signal });
    },

    /**
     * Version History (#19): list, create (captures synced board scene + label), get, restore, or delete named snapshots.
     * @param {{ board?: string, action?: string, label?: string, versionId?: string, id?: string, snapshot?: Record<string, any>, signal?: AbortSignal }} [opts]
     */
    async manageVersions({ board, action, label, versionId, id, snapshot, signal } = {}) {
      const boardId = assertBoardId(board);
      if (typeof action !== "string" || !VERSION_ACTIONS.has(action)) {
        throw new PlenaryError(`action must be one of: ${[...VERSION_ACTIONS].join(", ")}`, { code: "bad-request" });
      }
      if (action === "list") {
        return requestJson("GET", `/boards/${encodeURIComponent(boardId)}/versions`, { signal });
      }
      if (action === "create") {
        const cleanLabel = assertString(label, "label").trim();
        if (!cleanLabel.length || cleanLabel.length > MAX_VERSION_LABEL_CHARS) {
          throw new PlenaryError(`label must be 1..${MAX_VERSION_LABEL_CHARS} characters`, { code: "bad-request" });
        }
        let snap = snapshot;
        if (snap === undefined) {
          const state = await client.readBoard({ board: boardId, signal });
          snap = {
            elements: state.elements,
            notes: state.notes,
            appState: { herdr: state.appState },
          };
        } else if (!snap || typeof snap !== "object" || Array.isArray(snap)) {
          throw new PlenaryError("snapshot must be a JSON object", { code: "bad-request" });
        }
        return requestJson("POST", `/boards/${encodeURIComponent(boardId)}/versions`, {
          body: { label: cleanLabel, snapshot: snap },
          signal,
        });
      }
      const vid = assertPathId(versionId ?? id, "versionId");
      if (action === "get") {
        return requestJson("GET", `/boards/${encodeURIComponent(boardId)}/versions/${encodeURIComponent(vid)}`, { signal });
      }
      if (action === "restore") {
        const fetched = await requestJson("GET", `/boards/${encodeURIComponent(boardId)}/versions/${encodeURIComponent(vid)}`, { signal });
        const version = fetched?.version;
        const parsed = parseRestoreSnapshot(version?.snapshot);

        return withBoardSession(boardId, async ({ replica, commitElements, commitOp }) => {
          const doc = replica.streams.board;
          /** @type {any[]} */
          const toWrite = [];
          /** @type {string[]} */
          const restoredIds = [];
          /** @type {string[]} */
          const deletedIds = [];

          // Soft-delete live elements missing from the snapshot
          for (const liveEl of doc.live()) {
            if (!parsed.elementsById.has(liveEl.id)) {
              const delEl = clone(liveEl);
              delEl.isDeleted = true;
              toWrite.push(touch(delEl));
              deletedIds.push(delEl.id);
            }
          }

          // Write only snapshot elements that differ from live board state (or are missing/deleted)
          for (const [elId, rawSnap] of parsed.elementsById) {
            const liveEl = doc.get(elId);
            const anyEl = doc.getAny(elId);
            if (liveEl && !elementsDiffer(liveEl, rawSnap)) continue;
            const nextEl = clone(rawSnap);
            nextEl.isDeleted = false;
            const maxVer = Math.max(anyEl?.version ?? 0, Number.isFinite(rawSnap.version) ? rawSnap.version : 0);
            nextEl.version = maxVer + 1;
            nextEl.updated = Date.now();
            toWrite.push(nextEl);
            restoredIds.push(elId);
          }

          let lastSeq = replica.applied;
          let lastOpId = null;
          let chunks = 0;
          if (toWrite.length > 0) {
            const elRes = await commitElements("board", toWrite, { signal });
            lastSeq = elRes.seq;
            lastOpId = elRes.opId;
            chunks = elRes.chunks;
          }

          // Restore layers, views, timeline, grid (leaving notes, comments, and moderation untouched).
          // Missing keys in the snapshot default to their empty/base values so restoring an older snapshot
          // resets settings added after the snapshot was taken.
          /** @type {Record<string, any>} */
          const settingsDefaults = {
            layers: [{ id: BASE_LAYER, name: "Layer 1", visible: true, locked: false, opacity: 100 }],
            views: [],
            timeline: { duration: 4000 },
            grid: 0,
          };
          /** @type {Record<string, any>} */
          const settingsPatch = {};
          const curHerdr = replica.streams.board.appState.herdr ?? {};
          for (const key of ["layers", "views", "timeline", "grid"]) {
            const curVal = curHerdr[key] !== undefined ? curHerdr[key] : settingsDefaults[key];
            if (JSON.stringify(curVal) !== JSON.stringify(parsed.settings[key])) {
              settingsPatch[key] = parsed.settings[key];
            }
          }
          const restoredSettings = Object.keys(settingsPatch);
          if (restoredSettings.length > 0) {
            const sRes = await commitOp("board", { appState: settingsPatch }, { signal });
            lastSeq = sRes.seq;
            lastOpId = sRes.opId;
          }

          return {
            ok: true,
            board: boardId,
            action: "restore",
            versionId: vid,
            label: version?.label ?? null,
            seq: lastSeq,
            opId: lastOpId,
            restoredIds,
            deletedIds,
            restoredSettings,
            chunks,
          };
        }, { signal });
      }
      // action === "delete"
      await requestJson("DELETE", `/boards/${encodeURIComponent(boardId)}/versions/${encodeURIComponent(vid)}`, { signal });
      return { ok: true, board: boardId, versionId: vid, deleted: true };
    },

    /**
     * Areas, Spaces & Board Lifecycle: list_home, create_area, create_space, trash_board, restore_board.
     * @param {{ action?: string, name?: string, group?: string | null, general?: string | null, board?: string, from?: string, signal?: AbortSignal }} [opts]
     */
    async manageSpaces({ action, name, group, general, board, from, signal } = {}) {
      if (typeof action !== "string" || !SPACE_ACTIONS.has(action)) {
        throw new PlenaryError(`action must be one of: ${[...SPACE_ACTIONS].join(", ")}`, { code: "bad-request" });
      }
      if (action === "list_home") {
        return requestJson("GET", "/home", { signal });
      }
      if (action === "create_area" || action === "create_space") {
        const cleanName = assertString(name, "name").trim();
        if (!cleanName.length || cleanName.length > 200 || cleanName.includes("\0")) {
          throw new PlenaryError("name must be 1..200 characters", { code: "bad-request" });
        }
        if (general !== undefined && general !== null && (typeof general !== "string" || !GENERAL_ROLES.has(general))) {
          throw new PlenaryError("general must be null or one of: editor, annotator, commenter, viewer", { code: "bad-request" });
        }
        /** @type {Record<string, any>} */
        const body = { name: cleanName };
        if (general !== undefined) body.general = general;
        if (action === "create_area") {
          return requestJson("POST", "/groups", { body, signal });
        }
        if (group !== undefined) {
          body.group = group === null ? null : assertPathId(group, "group", 64);
        }
        return requestJson("POST", "/spaces", { body, signal });
      }
      const boardId = assertBoardId(board);
      if (action === "trash_board") {
        let fromSpace = from !== undefined && from !== null ? assertPathId(from, "from", 64) : null;
        if (!fromSpace) {
          const listed = await requestJson("GET", "/boards", { signal });
          const found = Array.isArray(listed?.boards) ? listed.boards.find(b => b?.id === boardId) : null;
          if (typeof found?.space === "string" && found.space) {
            fromSpace = found.space;
          }
        }
        if (!fromSpace) {
          throw new PlenaryError("from (current space id) is required to trash a board", { code: "bad-request" });
        }
        return requestJson("POST", `/boards/${encodeURIComponent(boardId)}/trash`, {
          body: { from: fromSpace },
          signal,
        });
      }
      // action === "restore_board"
      return requestJson("POST", `/boards/${encodeURIComponent(boardId)}/restore`, {
        body: {},
        signal,
      });
    },

    /**
     * Members & Roles: list_members, add_member, remove_member, list_roles.
     * @param {{ action?: string, tenant?: string, email?: string, signal?: AbortSignal }} [opts]
     */
    async manageOrg({ action, tenant, email, signal } = {}) {
      if (typeof action !== "string" || !ORG_ACTIONS.has(action)) {
        throw new PlenaryError(`action must be one of: ${[...ORG_ACTIONS].join(", ")}`, { code: "bad-request" });
      }
      if (action === "list_roles") {
        return requestJson("GET", "/roles", { signal });
      }
      let tenantId = tenant !== undefined && tenant !== null && tenant !== "" ? assertPathId(tenant, "tenant") : null;
      if (!tenantId) {
        const res = await requestJson("GET", "/tenants", { signal });
        const tenants = Array.isArray(res?.tenants) ? res.tenants : [];
        const picked = tenants.find(t => t?.isAdmin) ?? tenants[0];
        if (typeof picked?.id === "string" && picked.id) tenantId = picked.id;
      }
      if (!tenantId) {
        throw new PlenaryError("tenant is required (no accessible tenant found)", { code: "bad-request" });
      }
      if (action === "list_members") {
        return requestJson("GET", `/tenants/${encodeURIComponent(tenantId)}/members`, { signal });
      }
      const cleanEmail = assertEmail(email, "email");
      if (action === "add_member") {
        return requestJson("POST", `/tenants/${encodeURIComponent(tenantId)}/members`, {
          body: { email: cleanEmail },
          signal,
        });
      }
      // action === "remove_member"
      await requestJson("DELETE", `/tenants/${encodeURIComponent(tenantId)}/members/${encodeURIComponent(cleanEmail)}`, { signal });
      return { ok: true, tenant: tenantId, email: cleanEmail, removed: true };
    },

    /**
     * Compliance Data Export (#34): scope "board" (GET /boards/:board/export-data) or "tenant" (GET /admin/export-data).
     * @param {{ scope?: "board" | "tenant" | string, board?: string, tenant?: string, signal?: AbortSignal }} [opts]
     */
    async exportComplianceData({ scope, board, tenant, signal } = {}) {
      if (scope !== undefined && scope !== "board" && scope !== "tenant") {
        throw new PlenaryError("scope must be 'board' or 'tenant'", { code: "bad-request" });
      }
      const resolvedScope = scope ?? (board ? "board" : "tenant");
      const tenantId = tenant !== undefined && tenant !== null && tenant !== "" ? assertPathId(tenant, "tenant") : undefined;
      if (resolvedScope === "board") {
        if (!board) {
          throw new PlenaryError("board is required when scope is 'board'", { code: "bad-request" });
        }
        const boardId = assertBoardId(board);
        return requestJson("GET", `/boards/${encodeURIComponent(boardId)}/export-data`, {
          query: tenantId ? { tenant: tenantId } : undefined,
          signal,
        });
      }
      return requestJson("GET", "/admin/export-data", {
        query: tenantId ? { tenant: tenantId } : undefined,
        signal,
      });
    },

    /**
     * GDPR User Erasure (#34): POST /admin/gdpr/erase. Requires explicit `confirm: true` boolean.
     * @param {{ userId?: string, tenant?: string, confirm?: boolean, signal?: AbortSignal }} [opts]
     */
    async gdprEraseUser({ userId, tenant, confirm, signal } = {}) {
      if (confirm !== true) {
        throw new PlenaryError(
          "gdpr_erase_user requires explicit confirm: true to proceed with irreversible GDPR erasure",
          { code: "confirm-required" },
        );
      }
      const cleanUserId = assertString(userId, "userId").trim();
      if (!cleanUserId.length || cleanUserId.length > 200 || /[\0\n]/.test(cleanUserId) || cleanUserId.startsWith("email:")) {
        throw new PlenaryError("userId must be a valid non-email user identifier (1..200 chars)", { code: "bad-request" });
      }
      const tenantId = tenant !== undefined && tenant !== null && tenant !== "" ? assertPathId(tenant, "tenant") : undefined;
      /** @type {Record<string, any>} */
      const body = { userId: cleanUserId };
      if (tenantId) body.tenant = tenantId;
      return requestJson("POST", "/admin/gdpr/erase", { body, signal });
    },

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
        await client.uploadAstBlob({ board: boardId, bytes: astBytes, signal });
        const { fileId } = await client.uploadBlob({ board: boardId, bytes: poster, signal });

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
        const { ast } = await client.downloadAstBlob({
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
          inlinedFiles[fileId] = await client.downloadBlob({ board: boardId, fileId, signal });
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
     * Get or set `appState.herdr.tokens` (and optional `designMd`).
     * Invalid tokens are rejected via `tokensProblem` before any write.
     * @param {{ board?: string, action?: "get" | "set" | string, tokens?: Record<string, any>, designMd?: string, signal?: AbortSignal }} [opts]
     */
    async manageTokens({ board, action, tokens, designMd, signal } = {}) {
      const boardId = assertBoardId(board);
      if (typeof action !== "string" || !TOKEN_ACTIONS.has(action)) {
        throw new PlenaryError("action must be one of: get, set", { code: "bad-request" });
      }
      if (action === "get") {
        return withBoardSession(boardId, async ({ replica }) => {
          const current = replica.streams.board.appState?.herdr?.tokens ?? null;
          return {
            board: boardId,
            action: "get",
            seq: replica.applied,
            tokens: current,
            designMd: typeof current?.designMd === "string" ? current.designMd : null,
          };
        }, { signal });
      }

      // action === "set"
      if (tokens === undefined && designMd === undefined) {
        throw new PlenaryError("manage_tokens set requires tokens and/or designMd", { code: "bad-request" });
      }
      if (tokens !== undefined && !isPlainObject(tokens)) {
        throw new PlenaryError("tokens must be a plain object", { code: "bad-request" });
      }
      if (designMd !== undefined && typeof designMd !== "string") {
        throw new PlenaryError("designMd must be a string", { code: "bad-request" });
      }
      // Fast-fail on obviously invalid supplied payload before opening a board session
      if (tokens !== undefined) {
        const preliminary = {
          ...structuredClone(tokens),
          ...(designMd !== undefined ? { designMd } : {}),
        };
        const preWhy = tokensProblem(preliminary);
        if (preWhy) {
          throw new PlenaryError(`invalid tokens: ${preWhy}`, { code: "bad-request" });
        }
      }

      return withBoardSession(boardId, async ({ replica, commitOp }) => {
        const current = replica.streams.board.appState?.herdr?.tokens;
        /** @type {Record<string, any>} */
        let nextTokens;
        if (tokens === undefined) {
          // Setting only designMd preserves all existing board tokens.
          nextTokens = {
            ...(isPlainObject(current) ? structuredClone(current) : {}),
            designMd,
          };
        } else {
          nextTokens = structuredClone(tokens);
          if (designMd !== undefined) {
            nextTokens.designMd = designMd;
          } else if (
            !Object.prototype.hasOwnProperty.call(tokens, "designMd") &&
            typeof current?.designMd === "string"
          ) {
            nextTokens.designMd = current.designMd;
          }
        }
        const why = tokensProblem(nextTokens);
        if (why) {
          throw new PlenaryError(`invalid tokens: ${why}`, { code: "bad-request" });
        }
        const { opId, seq } = await commitOp("board", { appState: { tokens: nextTokens } }, { signal });
        return {
          board: boardId,
          action: "set",
          seq,
          opId,
          tokens: nextTokens,
          designMd: typeof nextTokens.designMd === "string" ? nextTokens.designMd : null,
        };
      }, { signal });
    },

    /**
     * Run `layout-check.js` with `mode` (`"ui-mock" | "diagram" | "auto"`), `minOverlapPx`, and `maxClashes`.
     * @param {{ board?: string, mode?: "ui-mock" | "diagram" | "auto" | string, minOverlapPx?: number, maxClashes?: number, signal?: AbortSignal }} [opts]
     */
    async lintDesign({ board, mode = "auto", minOverlapPx = 4, maxClashes = 100, signal } = {}) {
      const boardId = assertBoardId(board);
      if (typeof mode !== "string" || !LINT_MODES.has(mode)) {
        throw new PlenaryError("mode must be one of: ui-mock, diagram, auto", { code: "bad-request" });
      }
      const minPx = assertFiniteNum(minOverlapPx, "minOverlapPx");
      const cap = assertFiniteNum(maxClashes, "maxClashes");
      return withBoardSession(boardId, async ({ replica }) => {
        const report = checkBoardLayout(replica.streams.board, replica.streams.notes, {
          mode: /** @type {"ui-mock" | "diagram" | "auto"} */ (mode),
          minOverlapPx: Math.max(0, minPx),
          maxClashes: Math.max(1, Math.min(500, Math.floor(cap))),
        });
        return { board: boardId, mode, ...report };
      }, { signal });
    },

    /**
     * Revert an AI run journal entry via `POST /api/v1/boards/:id/ai-runs/:runId/revert`.
     * @param {{ board?: string, runId?: string, signal?: AbortSignal }} [opts]
     */
    async rollbackAiRun({ board, runId, signal } = {}) {
      const boardId = assertBoardId(board);
      const cleanRunId = assertPathId(runId, "runId");
      const res = await publicApi(
        "POST",
        `/boards/${encodeURIComponent(boardId)}/ai-runs/${encodeURIComponent(cleanRunId)}/revert`,
        { signal },
      );
      return {
        board: boardId,
        runId: cleanRunId,
        reverted: true,
        revertedAt: res?.revertedAt ?? null,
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

      const { ast } = await client.downloadAstBlob({ board: boardId, astSha256: snap.astSha256, signal });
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
      const { ast } = await client.downloadAstBlob({ board: boardId, astSha256: pointer.astSha256, signal });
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
              const { ast } = await client.downloadAstBlob({ board: boardId, astSha256: pointer.astSha256, signal });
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
        const { ast } = await client.downloadAstBlob({ board: boardId, astSha256: pointer.astSha256, signal });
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
      await client.downloadAstBlob({ board: boardId, astSha256: read.astSha256, signal });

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
     * GET /api/v1/boards/:board/ai-runs: the recorded AI runs, as the server returns them.
     * @param {{ board?: string, limit?: number, offset?: number, signal?: AbortSignal }} [opts]
     */
    async listAiRuns({ board, limit, offset, signal } = {}) {
      const boardId = assertBoardId(board);
      if (limit !== undefined) assertPageLimit(limit, MAX_AI_RUN_PAGE);
      if (offset !== undefined) assertNonNegInt(offset, "offset");
      const res = await publicApi("GET", `/boards/${encodeURIComponent(boardId)}/ai-runs`, { query: { limit, offset }, signal });
      return { runs: res?.runs ?? [] };
    },

    /**
     * Public API tokens (`/api/v1/tokens`): list, create, revoke. The plaintext token is in the `create` result only.
     * @param {{ action?: string, id?: string, name?: string, scopes?: string[], boardScope?: string, botId?: string, signal?: AbortSignal }} [opts]
     */
    async manageApiTokens({ action, id, name, scopes, boardScope, botId, signal } = {}) {
      if (typeof action !== "string" || !API_TOKEN_ACTIONS.has(action)) {
        throw new PlenaryError(`action must be one of: ${[...API_TOKEN_ACTIONS].join(", ")}`, { code: "bad-request" });
      }
      if (action === "list") return publicApi("GET", "/tokens", { signal });
      if (action === "revoke") return publicApi("DELETE", `/tokens/${encodeURIComponent(assertPathId(id, "id"))}`, { signal });
      assertString(name, "name");
      assertStringList(scopes, "scopes");
      return publicApi("POST", "/tokens", {
        body: {
          name,
          scopes,
          ...(boardScope !== undefined ? { boardScope: assertBoardId(boardScope) } : {}),
          ...(botId !== undefined ? { botId: assertString(botId, "botId") } : {}),
        },
        signal,
      });
    },

    /**
     * Webhooks (`/api/v1/webhooks`): list, create, update, delete, test, deliveries.
     * The signing secret is in the `create` result and in an `update` with `rotateSecret: true` only.
     * @param {{ action?: string, id?: string, url?: string, events?: string[], secret?: string, active?: boolean, rotateSecret?: boolean, limit?: number, signal?: AbortSignal }} [opts]
     */
    async manageWebhooks({ action, id, url: targetUrl, events, secret, active, rotateSecret, limit, signal } = {}) {
      if (typeof action !== "string" || !WEBHOOK_ACTIONS.has(action)) {
        throw new PlenaryError(`action must be one of: ${[...WEBHOOK_ACTIONS].join(", ")}`, { code: "bad-request" });
      }
      if (action === "list") return publicApi("GET", "/webhooks", { signal });

      /** @type {Record<string, any>} */
      const body = {};
      if (action === "create" || action === "update") {
        if (targetUrl !== undefined) body.url = assertString(targetUrl, "url");
        if (events !== undefined) body.events = assertStringList(events, "events");
        if (active !== undefined) body.active = assertBoolean(active, "active");
      }
      if (action === "create") {
        for (const key of ["url", "events"]) {
          if (body[key] === undefined) throw new PlenaryError(`create requires ${key}`, { code: "bad-request" });
        }
        if (secret !== undefined) body.secret = assertString(secret, "secret");
        return publicApi("POST", "/webhooks", { body, signal });
      }

      const path = `/webhooks/${encodeURIComponent(assertPathId(id, "id"))}`;
      if (action === "delete") return publicApi("DELETE", path, { signal });
      if (action === "test") return publicApi("POST", `${path}/test`, { signal });
      if (action === "deliveries") {
        if (limit !== undefined) assertPageLimit(limit, MAX_DELIVERY_PAGE);
        return publicApi("GET", `${path}/deliveries`, { query: { limit }, signal });
      }
      // action === "update"
      if (secret !== undefined) {
        throw new PlenaryError("update cannot set a secret; use rotateSecret: true to get a new one", { code: "bad-request" });
      }
      if (rotateSecret !== undefined) body.rotateSecret = assertBoolean(rotateSecret, "rotateSecret");
      if (Object.keys(body).length === 0) {
        throw new PlenaryError("update requires at least one of url, events, active, rotateSecret", { code: "bad-request" });
      }
      return publicApi("PATCH", path, { body, signal });
    },
  };

  /**
   * PUT a blob to its signed URL. When someone else is uploading the same bytes right now the server answers 409
   * `in-flight`: wait for them, then ask again. Blob requests NEVER carry the bearer token.
   * @param {string} signedUrl
   * @param {Uint8Array} bytes
   * @param {{ mimeType: string, label: string, signal?: AbortSignal }} opts
   */
  async function putBlob(signedUrl, bytes, { mimeType, label, signal }) {
    const timeoutSig = AbortSignal.timeout(timeoutMs);
    const combinedSignal = signal ? AbortSignal.any([timeoutSig, signal]) : timeoutSig;
    try {
      for (let wait = 25; ; wait = Math.min(wait * 2, 400)) {
        const res = await fetch(signedUrl, {
          method: "PUT",
          headers: {
            "content-type": mimeType,
            "content-length": String(bytes.byteLength),
          },
          body: /** @type {BodyInit} */ (bytes),
          signal: combinedSignal,
        });
        if (res.ok) return res;
        let parsed = null;
        try { parsed = await res.json(); } catch { /* ignore */ }
        const code = typeof parsed?.error === "string" ? parsed.error : `http-${res.status}`;
        if (res.status !== 409 || code !== "in-flight") {
          throw new PlenaryError(`${label} PUT failed (${res.status} ${code})`, { code, status: res.status, details: parsed });
        }
        await abortable(new Promise(resolve => { setTimeout(() => resolve(undefined), wait); }), combinedSignal);
      }
    } catch (err) {
      if (signal?.aborted) throw new PlenaryError("request cancelled", { code: "cancelled" });
      if (timeoutSig.aborted) throw new PlenaryError(`${label} PUT timed out after ${timeoutMs}ms`, { code: "timeout" });
      if (err instanceof PlenaryError) throw err;
      throw new PlenaryError(`${label} PUT failed: ${err?.message ?? err}`, { code: "network-error" });
    }
  }

  /**
   * A `/api/v1` request, which always carries the API token.
   * @param {string} method
   * @param {string} path
   * @param {{ query?: Record<string, any>, body?: any, signal?: AbortSignal }} [opts]
   */
  function publicApi(method, path, opts = {}) {
    return requestJson(method, `/api/v1${path}`, { ...opts, bearerToken: publicApiToken });
  }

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
      const { ast: currentAst } = await client.downloadAstBlob({ board: boardId, astSha256: read.pointer.astSha256, signal });
      const next = change(currentAst);
      const { sha256: astSha256, bytes: astBytes } = encodeAstBlob(next.ast);
      const width = next.width ?? read.pointer.width;
      const height = next.height ?? read.pointer.height;

      // 3. Rasterize and upload; nothing on the board has changed yet
      const poster = suppliedPoster
        ?? await renderPoster({ ast: next.ast, boardTokens: read.boardTokens, width, height, rasterizerOptions, signal });
      await client.uploadAstBlob({ board: boardId, bytes: astBytes, signal });
      const { fileId } = await client.uploadBlob({ board: boardId, bytes: poster, signal });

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

  /** What `changeArtboard` did, for the caller. @param {string} boardId @param {any} written */
  function changedResult(boardId, { el, seq, opId, previousAstSha256 }) {
    const { rev, astSha256, width, height } = el.customData.artboard;
    return { board: boardId, id: el.id, seq, opId, rev, previousAstSha256, astSha256, fileId: el.fileId, width, height };
  }

  /**
   * The changelog reply a write was asked to post, checked before the write. Its text is the caller's summary, or
   * (when null) the run's default summary.
   * @param {{ replyToThreadId?: string, recordAiRun?: any, summary?: string, footer: boolean }} opts
   * @returns {{ thread: string, text: string | null, label: string } | null}
   */
  function changelogReply({ replyToThreadId, recordAiRun, summary, footer }) {
    if (replyToThreadId === undefined) return null;
    const thread = assertId(replyToThreadId, "replyToThreadId");
    const text = explicitSummary(recordAiRun, summary);
    if (text !== null) assertReplyText(text, "summary", footer);
    return { thread, text, label: "changelog reply" };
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

  /**
   * The steps after a committed write, in order: record the AI run, then post the replies with its footer.
   * A run that can't be recorded is reported in `run` and never stops the replies. The inverse ops leave the replies
   * alone: they don't exist yet, and the server refuses to delete a comment that doesn't exist.
   * @param {{
   *   boardId: string, recordAiRun: any, summary?: string, triggerThreadId?: string, defaultSummary: string,
   *   inverseOps: Array<{ stream: string, op: Record<string, any> }>,
   *   replies: Array<{ thread: string, text: string | null, label: string }>,
   *   committed: Record<string, any>, signal?: AbortSignal,
   * }} opts
   */
  async function finishWrite({ boardId, recordAiRun, summary, triggerThreadId, defaultSummary, inverseOps, replies, committed, signal }) {
    /** @type {Record<string, any>} */
    let run = {};
    if (recordAiRun !== false) {
      run = inverseOps.length > 0
        ? await recordAiRunEntry({ boardId, recordAiRun, summary, triggerThreadId, defaultSummary, inverseOps, signal })
        : unrecordedRun("no AI run was recorded: this transaction changed no elements, so there is nothing to revert", "nothing-to-revert");
    }
    /** @type {Array<{ id: string, thread: string, opId: string, seq: number }>} */
    const posted = [];
    for (const reply of replies) {
      const id = newId();
      const text = withAiRunFooter(reply.text ?? defaultSummary, run.aiRunId ?? null);
      try {
        const res = await withBoardSession(boardId, ({ commitOp }) =>
          commitOp("records", { do: "reply", id, thread: reply.thread, text }, { signal }), { signal });
        posted.push({ id, thread: reply.thread, opId: res.opId, seq: res.seq });
      } catch (err) {
        const wrote = committed.elementsOpId !== null;
        throw new PlenaryError(
          `${reply.label} failed${wrote ? ` after the board write was committed${run.aiRunId ? ` (AI run ${run.aiRunId})` : ""}; do not repeat the write` : ""}: ${err?.message ?? err}`,
          {
            code: err?.code ?? "partial-write",
            status: err?.status,
            details: {
              writeCommitted: wrote,
              thread: reply.thread,
              ...run,
              committed: { ...committed, replies: posted },
            },
          },
        );
      }
    }
    return { run, posted };
  }

  /**
   * Record an AI run journal entry via `POST /api/v1/boards/:id/ai-runs`.
   * Never throws on failure: returns explicit `aiRunRecorded: false` + `aiRunError` so committed board writes are preserved.
   * @param {{
   *   boardId: string,
   *   recordAiRun?: any,
   *   summary?: string,
   *   triggerThreadId?: string,
   *   defaultSummary: string,
   *   inverseOps: Array<{ stream: string, op: Record<string, any> }>,
   *   signal?: AbortSignal,
   * }} opts
   */
  async function recordAiRunEntry({ boardId, recordAiRun, summary, triggerThreadId, defaultSummary, inverseOps, signal }) {
    const resolvedThread = triggerThreadId ?? (isPlainObject(recordAiRun) ? recordAiRun.triggerThreadId : null);
    /** @type {Record<string, any>} */
    const body = {
      summary: explicitSummary(recordAiRun, summary) ?? defaultSummary,
      inverseOps,
      ...(typeof resolvedThread === "string" && resolvedThread.trim() ? { triggerThreadId: resolvedThread.trim() } : {}),
    };
    try {
      const res = await publicApi("POST", `/boards/${encodeURIComponent(boardId)}/ai-runs`, { body, signal });
      const run = res?.run;
      if (typeof run?.id !== "string" || !run.id) {
        throw new PlenaryError("the server answered without a run id", { code: "ai-run-error" });
      }
      return {
        aiRunRecorded: true,
        aiRunId: run.id,
        aiRun: run,
      };
    } catch (err) {
      return unrecordedRun(err?.message ?? String(err), err?.code ?? "ai-run-error", err?.status);
    }
  }

  /** @param {string} message @param {string} code @param {number} [status] */
  function unrecordedRun(message, code, status) {
    return {
      aiRunRecorded: false,
      aiRunId: null,
      aiRunError: { message, code, ...(status !== undefined ? { status } : {}) },
    };
  }

  return client;
}

/**
 * Resolve the path to the Plenary credentials file (`~/.config/plenary/credentials.json` by default,
 * overridable via `credPath` or `env.PLENARY_CREDENTIALS_PATH`).
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [credPath]
 * @returns {string}
 */
export function getCredentialsPath(env = process.env, credPath) {
  if (typeof credPath === "string" && credPath.trim()) return credPath.trim();
  if (typeof env?.PLENARY_CREDENTIALS_PATH === "string" && env.PLENARY_CREDENTIALS_PATH.trim()) {
    return env.PLENARY_CREDENTIALS_PATH.trim();
  }
  return join(homedir(), ".config", "plenary", "credentials.json");
}

/**
 * Read saved Plenary credentials from disk. Returns `{ defaultUrl: null, servers: {} }` if missing or unreadable.
 * @param {{ env?: Record<string, string | undefined>, credPath?: string }} [opts]
 * @returns {{ defaultUrl: string | null, servers: Record<string, { token: string, expiresAt: number | null, user: { id: string, name: string | null, email: string | null } | null }> }}
 */
export function readCredentials({ env = process.env, credPath } = {}) {
  const path = getCredentialsPath(env, credPath);
  if (!existsSync(path)) return { defaultUrl: null, servers: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { defaultUrl: null, servers: {} };
    }
    let defaultUrl = null;
    if (typeof parsed.defaultUrl === "string" && parsed.defaultUrl.trim()) {
      try { defaultUrl = normalizeBaseUrl(parsed.defaultUrl); } catch { defaultUrl = null; }
    }
    const servers = parsed.servers && typeof parsed.servers === "object" && !Array.isArray(parsed.servers)
      ? parsed.servers
      : {};
    return { defaultUrl, servers };
  } catch {
    return { defaultUrl: null, servers: {} };
  }
}

/**
 * Atomically write Plenary credentials to disk with `0700` directory and `0600` file permissions.
 * @param {{ defaultUrl: string | null, servers: Record<string, any> }} creds
 * @param {{ env?: Record<string, string | undefined>, credPath?: string }} [opts]
 * @returns {string} written file path
 */
export function writeCredentials(creds, { env = process.env, credPath } = {}) {
  const path = getCredentialsPath(env, credPath);
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* best-effort on non-POSIX filesystems */ }
  const tmp = `${path}.tmp.${process.pid}.${randomBytes(8).toString("hex")}`;
  const body = JSON.stringify({
    defaultUrl: creds.defaultUrl ?? null,
    servers: creds.servers ?? {},
  }, null, 2) + "\n";
  try {
    writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600, flag: "wx" });
    try { chmodSync(tmp, 0o600); } catch { /* best-effort */ }
    renameSync(tmp, path);
    try { chmodSync(path, 0o600); } catch { /* best-effort */ }
    return path;
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* best-effort cleanup */ }
    throw e;
  }
}

/**
 * Save a server's CLI session token to `credentials.json` (0600, atomic write).
 * @param {{ url: string, token: string, expiresAt?: number | null, user?: { id: string, name: string | null, email: string | null } | null, setDefault?: boolean }} entry
 * @param {{ env?: Record<string, string | undefined>, credPath?: string }} [opts]
 */
export function saveServerCredentials({ url, token, expiresAt = null, user = null, setDefault = true }, { env = process.env, credPath } = {}) {
  const normalizedUrl = normalizeBaseUrl(url);
  if (typeof token !== "string" || !token.trim()) {
    throw new PlenaryError("token is required", { code: "bad-request" });
  }
  const creds = readCredentials({ env, credPath });
  creds.servers[normalizedUrl] = {
    token: token.trim(),
    expiresAt: typeof expiresAt === "number" && Number.isFinite(expiresAt) ? expiresAt : null,
    user: user && typeof user === "object"
      ? { id: String(user.id ?? ""), name: user.name ?? null, email: user.email ?? null }
      : null,
  };
  if (setDefault || !creds.defaultUrl) {
    creds.defaultUrl = normalizedUrl;
  }
  const path = writeCredentials(creds, { env, credPath });
  return { path, url: normalizedUrl, creds };
}

/**
 * Remove saved credentials for a single server URL (or all servers when `all: true`).
 * @param {{ url?: string | null, all?: boolean }} [target]
 * @param {{ env?: Record<string, string | undefined>, credPath?: string }} [opts]
 */
export function removeServerCredentials({ url = null, all = false } = {}, { env = process.env, credPath } = {}) {
  const creds = readCredentials({ env, credPath });
  if (all) {
    const hadAny = Object.keys(creds.servers).length > 0 || creds.defaultUrl !== null;
    writeCredentials({ defaultUrl: null, servers: {} }, { env, credPath });
    return { removed: hadAny, url: null, all: true };
  }
  const rawUrl = (typeof url === "string" && url.trim())
    ? url.trim()
    : (typeof env?.PLENARY_URL === "string" && env.PLENARY_URL.trim())
      ? env.PLENARY_URL.trim()
      : creds.defaultUrl;
  if (!rawUrl) return { removed: false, url: null, all: false };
  const normalizedUrl = normalizeBaseUrl(rawUrl);
  const existed = Object.prototype.hasOwnProperty.call(creds.servers, normalizedUrl);
  if (existed) delete creds.servers[normalizedUrl];
  if (creds.defaultUrl === normalizedUrl) {
    creds.defaultUrl = Object.keys(creds.servers)[0] ?? null;
  }
  if (existed || existsSync(getCredentialsPath(env, credPath))) {
    writeCredentials(creds, { env, credPath });
  }
  return { removed: existed, url: normalizedUrl, all: false };
}

/**
 * Resolve `{ url, token, source, user, expiresAt, expired }` using precedence:
 *   1. Explicit `token` or `env.PLENARY_TOKEN` wins (source: `"env"`).
 *   2. Otherwise reads `credentials.json`: resolves `url` from explicit `url` -> `env.PLENARY_URL` -> `creds.defaultUrl`,
 *      and `token` from `creds.servers[normalizedUrl]` (source: `"credentials"`). If `expiresAt <= now()`, returns
 *      `token: null, expired: true`.
 *   3. Otherwise returns `token: null, source: "none", expired: false`.
 * @param {{ url?: string | null, token?: string | null, env?: Record<string, string | undefined>, credPath?: string, now?: () => number }} [opts]
 * @returns {{ url: string | null, token: string | null, source: "env" | "credentials" | "none", user: { id: string, name: string | null, email: string | null } | null, expiresAt: number | null, expired: boolean }}
 */
export function resolveCredentials({ url = null, token = null, env = process.env, credPath, now = Date.now } = {}) {
  const explicitToken = typeof token === "string" && token.trim() ? token.trim() : null;
  const envToken = typeof env?.PLENARY_TOKEN === "string" && env.PLENARY_TOKEN.trim() ? env.PLENARY_TOKEN.trim() : null;
  const creds = readCredentials({ env, credPath });
  const rawUrl = (typeof url === "string" && url.trim())
    ? url.trim()
    : (typeof env?.PLENARY_URL === "string" && env.PLENARY_URL.trim())
      ? env.PLENARY_URL.trim()
      : creds.defaultUrl;
  const normalizedUrl = rawUrl ? normalizeBaseUrl(rawUrl) : null;
  const saved = normalizedUrl && Object.prototype.hasOwnProperty.call(creds.servers, normalizedUrl)
    ? creds.servers[normalizedUrl]
    : null;

  if (explicitToken || envToken) {
    return {
      url: normalizedUrl,
      token: explicitToken ?? envToken,
      source: "env",
      user: null,
      expiresAt: null,
      expired: false,
    };
  }
  if (saved && typeof saved.token === "string" && saved.token.trim()) {
    const expiresAt = typeof saved.expiresAt === "number" && Number.isFinite(saved.expiresAt) ? saved.expiresAt : null;
    if (expiresAt !== null && expiresAt <= now()) {
      return {
        url: normalizedUrl,
        token: null,
        source: "credentials",
        user: saved.user ?? null,
        expiresAt,
        expired: true,
      };
    }
    return {
      url: normalizedUrl,
      token: saved.token.trim(),
      source: "credentials",
      user: saved.user ?? null,
      expiresAt,
      expired: false,
    };
  }
  return {
    url: normalizedUrl,
    token: null,
    source: "none",
    user: null,
    expiresAt: null,
    expired: false,
  };
}
