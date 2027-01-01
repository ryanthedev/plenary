// @ts-check
// Shared Plenary HTTP Admin API + Protocol v1.1 WebSocket client for AI agents (CLI & MCP).
// Zero extra dependencies: only Bun/Node built-ins and workspace packages.
// The public face of the modules in scripts/lib; the board, comment and admin methods live here.

import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { jsonCodec } from "../packages/protocol/codec.js";
import {
  appStateProblem,
  ELEMENT_STREAMS,
  isSha1,
  MAX_ID_CHARS,
  MAX_OP_BYTES,
  PROTOCOL_VERSION,
  tokensProblem,
  utf8Bytes,
} from "../packages/protocol/envelope.js";
import { moderationOf, moderationProblem } from "../packages/protocol/moderation.js";
import {
  BASE_LAYER,
  clone,
  isLabel,
  isShape,
  layerOf,
  layersOf,
  makeElement,
  newId,
  touch,
  YIELD_NONCE,
} from "../packages/core/model.js";
import { artboardOf } from "../packages/core/artboard.js";
import { mermaidToElements } from "../packages/core/mermaid.js";
import { buildLinkCard, parseLinkCardUrl, safeHttpsUrl } from "../packages/core/link-card.js";
import { checkBoardLayout, findClearRect } from "../packages/core/layout-check.js";
import { labelHostHeight } from "../packages/core/text.js";
import { bounds, inBox, spotAt } from "../packages/core/geometry.js";
import { BLOB_MIME, blobKind, MAX_BLOB_BYTES, MAX_VIDEO_BLOB_BYTES } from "../server/ports/blobs.js";
import { PlenaryError } from "./lib/errors.js";
import { normalizeBaseUrl, redactUrl, toWsUrl } from "./lib/urls.js";
import {
  assertBoardId,
  assertBoolean,
  assertEmail,
  assertFiniteNum,
  assertId,
  assertNonNegInt,
  assertPathId,
  assertString,
  isPlainObject,
} from "./lib/validate.js";
import {
  applyElementPatch,
  assertSpot,
  buildInverseElement,
  chunkElementsForOps,
  MAX_ANIM_MS,
  normalizeElement,
  reconcileAddedContainers,
  validateAnim,
} from "./lib/elements.js";
import { BoardSessionPool, DEFAULT_PRESENCE_REPEAT_MS, DEFAULT_TIMEOUT_MS } from "./lib/session-pool.js";
import { createRequestJson } from "./lib/http.js";
import { createPutBlob, IMAGE_KINDS } from "./lib/blob-http.js";
import { assertReplyText, createPublicApiClient } from "./lib/public-api-client.js";
import { assertReplyThread, changelogReply, createFinishWrite } from "./lib/write-changelog.js";
import { createArtboardClient } from "./lib/artboard-client.js";

export { BoardSessionPool, DEFAULT_IDLE_MS, DEFAULT_PRESENCE_REPEAT_MS, DEFAULT_TIMEOUT_MS } from "./lib/session-pool.js";
export { DEFAULT_PLENARY_URL, normalizeBaseUrl, redactUrl, toWsUrl } from "./lib/urls.js";
export {
  chunkElementsForOps,
  MAX_CHUNK_BYTES,
  normalizeElement,
  reconcileAddedContainers,
  validateAnim,
  validateBinding,
  validateCrop,
} from "./lib/elements.js";
export { PlenaryError } from "./lib/errors.js";
export {
  decodeAstBlob,
  deepMergePatchObject,
  encodeAstBlob,
  UI_AST_LAYOUT_KEYS,
  UI_AST_STYLE_KEYS,
} from "./lib/artboard-client.js";
export { assertBoardId } from "./lib/validate.js";
export {
  getCredentialsPath,
  readCredentials,
  removeServerCredentials,
  resolveCredentials,
  saveServerCredentials,
  writeCredentials,
} from "./lib/credentials.js";

const MAX_LAYER_NAME_CHARS = 200;
const MAX_LAYERS = 100;
const MAX_VIEWS = 100;
const PASSCODE_MIN_LEN = 4;
const PASSCODE_MAX_LEN = 128;
const MAX_VERSION_LABEL_CHARS = 120;
const NOTE_DEFAULTS = { width: 200, height: 140, backgroundColor: "#fef08a", strokeColor: "#1e1e1e" };
const VIDEO_KINDS = new Set(["mp4", "webm", "mov"]);
const LAYER_ACTIONS = new Set(["list", "create", "rename", "toggle_visible", "toggle_locked", "reorder"]);
const VIEW_ACTIONS = new Set(["list", "create", "delete"]);
const VERSION_ACTIONS = new Set(["list", "create", "get", "delete", "restore"]);
const COMMENT_STATUSES = new Set(["open", "resolved", "all"]);
const TOKEN_ACTIONS = new Set(["get", "set"]);
const LINT_MODES = new Set(["ui-mock", "diagram", "auto"]);
const WATCH_FILTERS = new Set(["comments", "elements", "settings"]);
const TX_ALLOWED_KEYS = new Set(["board", "stream", "add", "update", "delete", "commentReply", "recordAiRun", "triggerThreadId", "summary", "replyToThreadId", "signal"]);
const SPACE_ACTIONS = new Set(["list_home", "create_area", "create_space", "trash_board", "restore_board"]);
const ORG_ACTIONS = new Set(["list_members", "add_member", "remove_member", "list_roles"]);
const GENERAL_ROLES = new Set(["editor", "annotator", "commenter", "viewer"]);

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
 * @param {import("../packages/protocol/replica.js").Replica} replica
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
  const requestJson = createRequestJson({ baseUrl, authToken, timeoutMs });
  const putBlob = createPutBlob({ timeoutMs });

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

  const publicApi = createPublicApiClient({ requestJson, publicApiToken });
  const finishWrite = createFinishWrite({ withBoardSession, recordAiRunEntry: publicApi.recordAiRunEntry });
  const artboards = createArtboardClient({
    baseUrl,
    timeoutMs,
    sessionPool,
    withBoardSession,
    putBlob,
    finishWrite,
    blobs: {
      uploadBlob: opts => client.uploadBlob(opts),
      downloadBlob: opts => client.downloadBlob(opts),
      uploadAstBlob: opts => client.uploadAstBlob(opts),
      downloadAstBlob: opts => client.downloadAstBlob(opts),
    },
  });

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

    uploadAstBlob: artboards.uploadAstBlob,
    downloadAstBlob: artboards.downloadAstBlob,
    upsertArtboard: artboards.upsertArtboard,
    patchArtboardNodes: artboards.patchArtboardNodes,
    renderFramePreview: artboards.renderFramePreview,
    compareArtboardToReference: artboards.compareArtboardToReference,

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

    rollbackAiRun: publicApi.methods.rollbackAiRun,
    exportArtboardCode: artboards.exportArtboardCode,
    readArtboard: artboards.readArtboard,
    getDesignContext: artboards.getDesignContext,
    manageComponents: artboards.manageComponents,
    duplicateArtboard: artboards.duplicateArtboard,
    listAiRuns: publicApi.methods.listAiRuns,
    manageApiTokens: publicApi.methods.manageApiTokens,
    manageWebhooks: publicApi.methods.manageWebhooks,
  };

  return client;
}
