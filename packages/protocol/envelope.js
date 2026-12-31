// @ts-check
// The rules every message obeys (PROTOCOL.md v1.1): streams, roles, what an op may hold, the limits.
// Pure: imports only pure protocol helpers, so a room, a browser, a phone and a Herdr pane all check the same way.

import { moderationProblem } from "./moderation.js";

export const PROTOCOL_VERSION = 1;
export const RULES_VERSION = 1;

// `board` and `notes` hold elements (one Doc each); `records` holds comment threads and reactions.
export const ELEMENT_STREAMS = ["board", "notes"];
export const STREAMS = [...ELEMENT_STREAMS, "records"];
export const ROLES = ["owner", "editor", "annotator", "commenter", "viewer"];
const WRITERS = {
  board: ["owner", "editor"],
  notes: ["owner", "editor", "annotator"],
  records: ["owner", "editor", "annotator", "commenter"],
};

/** May a person with `role` write to `stream`? */
export const canWrite = (role, stream) => (WRITERS[stream] ?? []).includes(role);
/** Owners and editors change or delete anyone's work, and set a stream's settings. */
export const canModerate = role => canWrite(role, "board");

// One op, as UTF-8 bytes of its JSON; bigger ones are refused ("too-large"). Bytes, not chars: 1M CJK chars
// are 3 MB, which no 2 MB bus message carries (§ Limits). Counted by hand (utf8Bytes): no TextEncoder here.
export const MAX_OP_BYTES = 1_000_000;
// How far one op may raise an element's version past the room's copy (an absent element counts as 0).
// Unbounded, one client could send version 2^53 and no one could ever change that element again.
export const MAX_VERSION_JUMP = 1000;
export const MAX_CLIENT_CHARS = 128;
export const MAX_ID_CHARS = 64;
export const MAX_TIMELINE_CUES = 50;
export const MAX_CUE_LABEL_CHARS = 80;
export const MAX_TOKENS_BYTES = 16_384;
export const MAX_TOKENS_DEPTH = 4;

// Op-id table (§ Op ids), fixed per rules version: a room replays old entries under the rules they were
// accepted with. W = pairs kept per client, H = entries a client may stay silent before it is forgotten,
// `every` = the seq period of an eviction tick.
export const RULES = { 1: { W: 256, H: 100_000, every: 1024 } };
export const W = RULES[1].W, H = RULES[1].H, EVICT_EVERY = RULES[1].every;

// Content caps (§ Limits, § Records). Over one → "limit".
export const CAPS = {
  board: { ids: 100_000, chars: 50_000_000 },
  notes: { ids: 200_000, chars: 50_000_000 },
  records: { chars: 20_000_000, threads: 10_000, comments: 500, emoji: 20, emojiChars: 32, text: 10_000 },
};
// The op rate (§ Limits): a client paces every send to it; over-rate is backpressure, never a refusal.
export const OP_RATE = { perSecond: 20, burst: 100 };
export const OP_TIMEOUT_MS = 10_000;     // rule 2: an op with no answer this long makes the connection suspect
export const CONNECT_TIMEOUT_MS = 10_000; // rule 12: no welcome, or no catch-up progress, for this long
export const BACKOFF = { baseMs: 500, maxMs: 30_000, firstJitterMs: 5_000 };   // rule 12: U(0, 5 s) on first retry after a proven link; else min(max, base × 2^k) × [0.5, 1)
export const APPEND_TIMEOUT_MS = 4000;   // § Recovery: two appends (8 s) fit inside the client's 10 s
export const MAX_WRITER_CONNS = 8;       // § Messages, hello.tab: distinct writer tabs per (user, board) per gateway; a ninth tab gets "limit"
export const MAX_TAB_CONNS = 2;          // § Messages, hello.tab: writer connections per (user, board, tab) per gateway; a third gets "limit"
// § Messages, hello.tab: an optional tab id, client-chosen (the web client mints 16 base-36 characters).
export const TAB_RE = /^[A-Za-z0-9_-]{1,32}$/;
export const isTab = v => typeof v === "string" && TAB_RE.test(v);
export const PING_IDLE_MS = 10_000;      // § Pacing: a gateway pings a connection that sent nothing this long
export const HB_IDLE_MS = 10_000;        // § Pacing: a gateway sends { t: "hb" } to an idle welcomed connection this often
export const IDLE_TIMEOUT_MS = 25_000;   // rule 12: a live caught-up client with no server message this long reconnects
export const CONN_SILENCE_MS = 30_000;   // § Pacing: and closes one it heard nothing from (no frame, no pong) this long
export const GATEWAY_SILENCE_MS = 30_000; // rule 6: a gateway not heard from this long has lost its connections
export const MAX_NAME_CHARS = 200;
/** The op-id table's key: a client id holds no colon, so this can't collide. */
export const keyOf = (user, client) => `${client}:${user}`;
export const CHECKPOINT_EVERY = 1000;    // § Recovery, "When": entries since the last checkpoint
export const CHECKPOINT_BYTES = 64 * 1024; // § Recovery, "When": op bytes since the last checkpoint (the join tail)
export const CHECKPOINT_STATE_RATIO = 4;   // § Recovery, "When": and not before that tail is 1/4 of the state's size (a rewrite costs at most ~4x the log)

/** How long a pending blob reference protects an upload (§ Blobs, "References and purge"): its signed URL lives 5 minutes, and the op that references it follows. A client re-offers a picture it has not put or fetched for this long when it sends an op that places it. */
export const BLOB_PENDING_MS = 10 * 60_000;

/** A blob's key and an image's `fileId`: a SHA-1 as exactly 40 lowercase hex characters (§ Blobs). */
export const isSha1 = v => typeof v === "string" && /^[0-9a-f]{40}$/.test(v);

/** A SHA-256 blob key (used for PLAST1 AST blobs): exactly 64 lowercase hex characters (§ Blobs). */
export const isSha256 = v => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

/** The distinct blob hashes the image/video elements and artboard ASTs of these entries' ops name (§ Blobs, "References and purge"): deleted elements count (an undo brings them back). */
export function blobRefsOf(entries) {
  const out = new Set();
  for (const e of entries) {
    for (const el of e?.op?.elements ?? []) {
      if ((el?.type === "image" || el?.type === "video") && isSha1(el.fileId)) out.add(el.fileId);
      const ast = el?.customData?.artboard?.astSha256;
      if (isSha256(ast)) out.add(ast);
    }
  }
  return [...out];
}

/** `client:counter` → { client, counter }, or null. The counter is a positive safe integer in plain digits. */
export function parseOpId(id) {
  if (typeof id !== "string") return null;
  const at = id.lastIndexOf(":");
  if (at < 1 || id.indexOf(":") !== at) return null;
  const digits = id.slice(at + 1);
  if (!/^[1-9][0-9]{0,15}$/.test(digits)) return null;
  const counter = Number(digits);
  if (!Number.isSafeInteger(counter)) return null;
  return { client: id.slice(0, at), counter };
}

const bad = message => ({ code: "bad-op", message });
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const isId = v => typeof v === "string" && v.length > 0 && v.length <= MAX_ID_CHARS;
const isNum = v => typeof v === "number" && Number.isFinite(v);
const VIDEO_MIMES = ["video/mp4", "video/webm", "video/quicktime"];
const POSTER_DATA_URL_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_POSTER_DATA_URL_CHARS = 65536;

// Objects and arrays inside one op (the op object is level 1); deeper is refused ("bad-op"). A client →
// server frame may be 64 deep (the gateway checks it), so an op fits in its frame (+1) and a bus message (+2).
export const MAX_OP_DEPTH = 62;
export const MAX_FRAME_DEPTH = 64;

/**
 * The UTF-8 length of a string, counted by hand (the pure package can't use TextEncoder). A surrogate pair
 * is one 4-byte character; a lone surrogate counts 3 (what an encoder writes for it, U+FFFD).
 */
export function utf8Bytes(str) {
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      const d = str.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { n += 4; i++; } else n += 3;
    } else n += 3;
  }
  return n;
}

/** Is `value` nested deeper than `max` levels (the value itself is level 1)? A loop, never recursion. */
export function deeperThan(value, max) {
  const values = [value], depths = [1];
  while (values.length) {
    const v = values.pop(), d = depths.pop();
    if (!v || typeof v !== "object") continue;
    if (d > max) return true;
    const next = d + 1;
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const inner = v[i];
        if (inner && typeof inner === "object") { values.push(inner); depths.push(next); }
      }
    } else {
      for (const k in v) {
        const inner = v[k];
        if (inner && typeof inner === "object") { values.push(inner); depths.push(next); }
      }
    }
  }
  return false;
}

/**
 * What's wrong with an op message, or null. Shape first (`bad-op`, `no-files`, `too-large`), then the id
 * and `sentAt` (§ Limits, order of checks), so a bad id never hides a shape error. Roles are the room's job.
 * @param {Record<string, any>} msg
 * @param {number} [bytes] the op's JSON size in UTF-8 bytes, when the caller already has it (v1.1: bytes, no longer chars)
 * @returns {null | { code: string, message: string }}
 */
export function opProblem(msg, bytes) {
  if (!STREAMS.includes(msg.stream)) return bad(`unknown stream ${JSON.stringify(msg.stream)}`);
  const op = msg.op;
  if (!isObj(op)) return bad("op must be an object");
  // Before anything walks or encodes the op: a very deep one would overflow the stack of whatever does.
  if (deeperThan(op, MAX_OP_DEPTH)) return bad(`an op nests at most ${MAX_OP_DEPTH} levels deep`);
  if (op.files) return { code: "no-files", message: "pictures go through the blob port, not in ops" };
  if (msg.stream === "records") { const why = recordProblem(op); if (why) return why; }
  else {
    if (op.elements !== undefined) {
      if (!Array.isArray(op.elements)) return bad("elements must be an array");
      for (const el of op.elements) {
        if (!el || !isId(el.id)) return bad("every element needs a string id (at most 64 characters)");
        // A tie on version is broken by versionNonce on every copy alike; without one, copies disagree.
        if (!Number.isSafeInteger(el.version) || el.version < 0 || !Number.isSafeInteger(el.versionNonce)) return bad("every element needs integer version and versionNonce");
        if ((el.type === "image" || el.type === "video") && el.fileId != null && !isSha1(el.fileId)) return bad(`a ${el.type}'s fileId is 40 lowercase hex characters`);
        if (el.type === "video") {
          if (el.loop !== undefined && typeof el.loop !== "boolean") return bad("a video's loop must be a boolean");
          if (el.muted !== undefined && typeof el.muted !== "boolean") return bad("a video's muted must be a boolean");
          if (el.autoplay !== undefined && typeof el.autoplay !== "boolean") return bad("a video's autoplay must be a boolean");
          if (el.mimeType !== undefined && (typeof el.mimeType !== "string" || !VIDEO_MIMES.includes(el.mimeType))) return bad("a video's mimeType must be video/mp4, video/webm or video/quicktime");
          if (el.posterDataUrl !== undefined && el.posterDataUrl !== null && (typeof el.posterDataUrl !== "string" || el.posterDataUrl.length > MAX_POSTER_DATA_URL_CHARS || !POSTER_DATA_URL_RE.test(el.posterDataUrl))) return bad("a video's posterDataUrl must be a base64 PNG, JPEG or WebP data URL (at most 65536 chars)");
        }
        if (el.pressures !== undefined && (!Array.isArray(el.pressures) || !el.pressures.every(isNum))) return bad("pressures must be an array of finite numbers");
      }
    }
    if (op.appState !== undefined) { const why = appStateProblem(op.appState); if (why) return bad(why); }
    // § Settings: a settings op stands alone and names the appSeq each key was based on.
    if (op.appState !== undefined && op.elements !== undefined) return bad("a settings op carries no elements: send them as two ops");
    if (op.appState !== undefined || op.appBase !== undefined) { const why = appBaseProblem(op.appState, op.appBase); if (why) return bad(why); }
    if (!op.elements?.length && !op.appState) return bad("empty op");
  }
  if ((bytes ?? utf8Bytes(JSON.stringify(op))) > MAX_OP_BYTES) return { code: "too-large", message: `an op is limited to ${MAX_OP_BYTES} bytes of UTF-8 JSON` };
  if (!parseOpId(msg.id)) return bad("op ids are client:counter, the counter a positive integer");
  if (!Number.isSafeInteger(msg.sentAt) || msg.sentAt < 0) return bad("op needs sentAt (the seq you had applied when you first sent it)");
  return null;
}

const RECORD_ACTIONS = ["thread", "reply", "edit", "delete", "resolve", "reopen", "move", "react"];

const isShare = v => isNum(v) && v >= 0 && v <= 1;
const isSpot = s => isObj(s) && isShare(s.x) && isShare(s.y) && Object.keys(s).length === 2;

function anchorProblem(a) {
  if (!isObj(a)) return "anchor must be an object";
  if (a.point !== undefined) return isObj(a.point) && isNum(a.point.x) && isNum(a.point.y) && Object.keys(a).length === 1 ? null : "a point anchor is { point: { x, y } }";
  if (!ELEMENT_STREAMS.includes(a.stream) || !isId(a.element) || !isNum(a.x) || !isNum(a.y)) return "an element anchor is { stream, element, x, y }";
  if (a.nodeId !== undefined && (a.stream !== "board" || !isId(a.nodeId))) return "nodeId requires a board element and a valid id";
  if (a.spot !== undefined && !isSpot(a.spot)) return "an anchor's spot is { x, y }, each from 0 to 1";
  return null;
}

/**
 * What's wrong with the shape of one `records` action, or null. Whether its target exists and who may do
 * it depend on the board, so the room checks those (records.js).
 * @returns {null | { code: string, message: string }}
 */
export function recordProblem(op) {
  if (!isObj(op) || !RECORD_ACTIONS.includes(op.do)) return bad(`unknown record action ${JSON.stringify(op?.do)}`);
  if (!isId(op.id)) return bad("a record action needs an id (at most 64 characters)");
  if (op.do === "thread" || op.do === "reply" || op.do === "edit") {
    if (typeof op.text !== "string" || !op.text.length) return bad("a comment needs text");
    if (op.text.length > CAPS.records.text) return { code: "limit", message: `a comment is limited to ${CAPS.records.text} characters` };
  }
  if (op.do === "reply" && !isId(op.thread)) return bad("a reply names its thread");
  if (op.do === "thread" || op.do === "move") { const why = anchorProblem(op.anchor); if (why) return bad(why); }
  if (op.do === "react") {
    if (typeof op.emoji !== "string" || !op.emoji.length || op.emoji.length > CAPS.records.emojiChars) return bad(`an emoji is 1 to ${CAPS.records.emojiChars} characters`);
    if (typeof op.on !== "boolean") return bad("react needs on: true or false");
  }
  return null;
}

function isValidTimeline(v) {
  if (!isObj(v)) return false;
  for (const k of Object.keys(v)) {
    if (k !== "duration" && k !== "cues") return false;
  }
  if (typeof v.duration !== "number" || !Number.isFinite(v.duration) || v.duration < 0 || v.duration > 3_600_000) return false;
  if (v.cues === undefined) return true;
  if (!Array.isArray(v.cues) || v.cues.length > MAX_TIMELINE_CUES) return false;
  const seen = new Set();
  for (const c of v.cues) {
    if (!isObj(c)) return false;
    for (const ck of Object.keys(c)) {
      if (ck !== "id" && ck !== "at" && ck !== "label") return false;
    }
    if (!isId(c.id) || seen.has(c.id)) return false;
    seen.add(c.id);
    if (!isNum(c.at) || c.at < 0 || c.at > 3_600_000) return false;
    if (typeof c.label !== "string" || c.label.length > MAX_CUE_LABEL_CHARS) return false;
  }
  return true;
}

const isPlainObj = v => {
  if (!isObj(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/**
 * Validate `appState.tokens`: a plain object with JSON-only leaves (string, finite number, boolean, null),
 * at most MAX_TOKENS_DEPTH (4) levels deep (checked before stringifying), at most MAX_TOKENS_BYTES (16,384)
 * UTF-8 bytes of JSON, optional `designMd` string, and no `__proto__`, `constructor` or `prototype` key at any level.
 * @returns {string | null}
 */
export function tokensProblem(v) {
  if (!isPlainObj(v)) return "tokens must be a plain object";
  /** @type {Array<{ node: any, depth: number }>} */
  const stack = [{ node: v, depth: 1 }];
  while (stack.length) {
    const { node, depth } = /** @type {{ node: any, depth: number }} */ (stack.pop());
    if (depth > MAX_TOKENS_DEPTH) return `tokens nests at most ${MAX_TOKENS_DEPTH} levels deep`;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        if (!(i in node)) return "tokens may contain only JSON values";
        const val = node[i];
        if (val === null || typeof val === "string" || typeof val === "boolean" || (typeof val === "number" && Number.isFinite(val))) continue;
        if (Array.isArray(val) || isPlainObj(val)) {
          if (depth + 1 > MAX_TOKENS_DEPTH) return `tokens nests at most ${MAX_TOKENS_DEPTH} levels deep`;
          stack.push({ node: val, depth: depth + 1 });
        } else return "tokens may contain only JSON values";
      }
    } else {
      for (const k of Object.getOwnPropertyNames(node)) {
        if (k === "__proto__" || k === "constructor" || k === "prototype") return `tokens may not contain key ${JSON.stringify(k)}`;
        const val = node[k];
        if (depth === 1 && k === "designMd" && typeof val !== "string") return "tokens.designMd must be a string";
        if (val === null || typeof val === "string" || typeof val === "boolean" || (typeof val === "number" && Number.isFinite(val))) continue;
        if (Array.isArray(val) || isPlainObj(val)) {
          if (depth + 1 > MAX_TOKENS_DEPTH) return `tokens nests at most ${MAX_TOKENS_DEPTH} levels deep`;
          stack.push({ node: val, depth: depth + 1 });
        } else return "tokens may contain only JSON values";
      }
    }
  }
  if (utf8Bytes(JSON.stringify(v)) > MAX_TOKENS_BYTES) return `tokens is limited to ${MAX_TOKENS_BYTES} bytes of UTF-8 JSON`;
  return null;
}

// Board settings a patch may set (appState.herdr), each checked, so a patch can't put junk in front of
// every client. Unknown keys are refused.
const APP_KEYS = {
  layers: v => Array.isArray(v) && v.length >= 1 && v.length <= 100 && v.every(l => isObj(l) && typeof l.id === "string" && l.id.length <= 64 &&
    typeof l.name === "string" && l.name.length <= 200 && typeof l.visible === "boolean" && typeof l.locked === "boolean" &&
    typeof l.opacity === "number" && l.opacity >= 0 && l.opacity <= 100),
  views: v => Array.isArray(v) && v.length <= 100 && v.every(w => isObj(w) &&
    typeof w.id === "string" && w.id.length >= 1 && w.id.length <= 64 &&
    typeof w.name === "string" && w.name.length <= 200 &&
    (w.frameId === null || (typeof w.frameId === "string" && w.frameId.length <= 64)) &&
    (w.visibleLayers === null || (Array.isArray(w.visibleLayers) && w.visibleLayers.length <= 100 && w.visibleLayers.every(id => typeof id === "string" && id.length <= 64)))),
  grid: v => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1000,
  snap: v => typeof v === "boolean",
  timeline: isValidTimeline,
  moderation: v => moderationProblem(v) === null,
  tokens: v => tokensProblem(v) === null,
};
export function appStateProblem(patch) {
  if (!isObj(patch)) return "appState must be an object";
  for (const [k, v] of Object.entries(patch)) {
    // Own keys only: "__proto__" or "constructor" would otherwise find Object.prototype's members.
    if (!Object.prototype.hasOwnProperty.call(APP_KEYS, k)) return `unknown board setting ${JSON.stringify(k)}`;
    if (k === "moderation") {
      const why = moderationProblem(v);
      if (why) return why;
    } else if (k === "tokens") {
      const why = tokensProblem(v);
      if (why) return why;
    } else if (!APP_KEYS[k](v)) return `bad value for ${k}`;
  }
  return null;
}

/**
 * § Settings (compare-and-set): `appBase` has exactly the keys of `appState`, each an integer ≥ 0 (the
 * appSeq that key's value was based on). Missing, extra or non-integer keys, or a base with no settings → a reason.
 */
export function appBaseProblem(appState, appBase) {
  if (appState === undefined) return "appBase goes only with appState";
  if (!isObj(appBase)) return "a settings op names its base: appBase { key: appSeq }";
  const keys = Object.keys(appState), bases = Object.keys(appBase);
  if (bases.length !== keys.length) return "appBase names exactly the keys appState sets";
  for (const k of keys) {
    if (!Object.prototype.hasOwnProperty.call(appBase, k)) return `appBase is missing ${k}`;
    if (!Number.isSafeInteger(appBase[k]) || appBase[k] < 0) return `appBase.${k} must be an integer ≥ 0`;
  }
  return null;
}

/** appState patch keys win by seq: the value from the highest-seq op that set each key. */
export function mergeAppState(state, seqs, patch, seq) {
  for (const [k, v] of Object.entries(patch)) {
    if (!Object.prototype.hasOwnProperty.call(APP_KEYS, k)) continue;   // never a prototype key, whoever sent it
    if (seq > (seqs[k] ?? 0)) { state[k] = v; seqs[k] = seq; }
  }
}
