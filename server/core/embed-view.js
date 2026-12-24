// @ts-check
// What an embed connection is sent (PROTOCOL.md § Embeds): the board's drawing, and nothing that names a person.
// Pure: frames in (the feed's encode-once texts, as every viewer gets them), frames out. The gateway caches the result per
// board, so the work is once per frame however many embedded readers there are.
//
//   deleted elements   everywhere: a tombstone (id, type, version, versionNonce, isDeleted), never what the element held
//   snapshot   the `board` stream only: `notes` (the audience's annotations) keeps its scene with no elements, `records` (comment
//              threads, reactions, polls, Q&A) and `noteAuthor` are emptied, `mutedUsers` (user ids) emptied
//   entries    every entry keeps its `seq` (the Replica needs them gapless), `at` and `rv`; `id` (it holds the author's user id)
//              becomes "embed:<seq>", `by` becomes "", `name` goes; a `board` entry keeps its element / settings op (`mutedUsers`
//              emptied); an entry on `notes` or `records` becomes an empty op on `board` (applies nothing)
//   anything else (welcome, error, hb)   passes
// Presence, `here` and emotes are never queued for an embed connection at all (gateway.js), so they are not handled here.

import { Records } from "../../packages/protocol/records.js";
import { ELEMENT_STREAMS } from "../../packages/protocol/envelope.js";
import { wins } from "../../packages/core/doc.js";   // the board's own rule for which version of an element stands

/** The one stream an embed reads. */
export const EMBED_STREAM = "board";
import { isSha1 } from "./ids.js";

const EMPTY_RECORDS = JSON.stringify(new Records(undefined).toJSON());
const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);

/** A copy of an appState value with every `mutedUsers` list emptied (the audience moderation setting holds user ids), to a bounded depth. */
function withoutPeople(v, depth = 0) {
  if (depth > 8 || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(x => withoutPeople(x, depth + 1));
  /** @type {Record<string, any>} */
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = k === "mutedUsers" ? [] : withoutPeople(x, depth + 1);
  return out;
}

/**
 * Which pictures the board shows NOW: a hash counts only while a live (not deleted) element names it. Per element the version
 * that stands on the board decides (`wins`: higher version, then lower versionNonce), so frames may be noted again or out of order (a catch-up read after live frames) without a deleted
 * picture coming back.
 */
export function embedFileIndex() {
  /** @type {Map<string, { version: number, versionNonce: number, file: string | null }>} */ const byEl = new Map();
  /** @type {Map<string, number>} */ const uses = new Map();
  const bump = (f, by) => { const n = (uses.get(f) ?? 0) + by; if (n > 0) uses.set(f, n); else uses.delete(f); };
  return {
    /** @param {any} el */
    note(el) {
      if (!isObj(el) || typeof el.id !== "string") return;
      const prev = byEl.get(el.id);
      if (prev && !wins(el, prev)) return;
      const file = el.isDeleted !== true && isSha1(el.fileId) ? el.fileId : null;
      if (!prev && file === null && el.isDeleted !== true) return;   // a live element with no picture: nothing to remember (a deleted one is remembered, so an older frame read later can't bring its picture back)
      if (prev?.file !== file) { if (prev?.file) bump(prev.file, -1); if (file) bump(file, +1); }
      byEl.set(el.id, { version: el.version ?? 0, versionNonce: el.versionNonce ?? 0, file });
    },
    /** @param {string} sha1 */
    has: sha1 => uses.has(sha1),
  };
}

/** A deleted element as an embed gets it: that it is gone, and none of what it held (its text, its picture, its link). */
const tombstone = el => ({ id: el.id, type: el.type, version: el.version, versionNonce: el.versionNonce, isDeleted: true, ...(el.index !== undefined ? { index: el.index } : {}), ...(el.updated !== undefined ? { updated: el.updated } : {}) });
/** The elements of a frame for an embed: live ones as they are, deleted ones as tombstones; every one noted in `files`. */
function elementsFor(elements, files) {
  if (!Array.isArray(elements)) return elements;
  return elements.map(el => { files?.note(el); return isObj(el) && el.isDeleted === true ? tombstone(el) : el; });
}

/**
 * The embed view of one decoded server message. Returns a new object for `snapshot` and `entries`, the message itself otherwise.
 * @param {any} msg
 * @param {ReturnType<typeof embedFileIndex> | null} [files] told every element, so it knows which pictures the board shows now
 */
export function embedView(msg, files = null) {
  if (!isObj(msg)) return msg;
  if (msg.t === "snapshot") {
    /** @type {Record<string, any>} */
    const streams = {};
    for (const s of ELEMENT_STREAMS) {
      const sc = msg.streams?.[s];
      if (!isObj(sc)) continue;
      if (s !== EMBED_STREAM) { streams[s] = { ...sc, elements: [], ...(sc.appState !== undefined ? { appState: withoutPeople(sc.appState) } : {}) }; continue; }
      streams[s] = { ...sc, elements: elementsFor(sc.elements, files) ?? [], ...(sc.appState !== undefined ? { appState: withoutPeople(sc.appState) } : {}) };
    }
    return { t: "snapshot", seq: msg.seq, streams, appSeq: isObj(msg.appSeq) && isObj(msg.appSeq[EMBED_STREAM]) ? { [EMBED_STREAM]: msg.appSeq[EMBED_STREAM] } : {}, records: JSON.parse(EMPTY_RECORDS), noteAuthor: [] };
  }
  if (msg.t === "entries") {
    const entries = [];
    for (const e of Array.isArray(msg.entries) ? msg.entries : []) {
      if (!isObj(e)) continue;
      const base = { seq: e.seq, id: `embed:${e.seq}`, by: "", ...(e.at !== undefined ? { at: e.at } : {}), ...(e.rv !== undefined ? { rv: e.rv } : {}) };
      if (e.stream !== EMBED_STREAM || !isObj(e.op)) { entries.push({ ...base, stream: "board", op: { elements: [] } }); continue; }
      entries.push({ ...base, stream: e.stream, op: { ...(e.op.elements !== undefined ? { elements: elementsFor(e.op.elements, files) } : {}), ...(e.op.appState !== undefined ? { appState: withoutPeople(e.op.appState) } : {}) } });
    }
    return { t: "entries", entries };
  }
  return msg;
}

/**
 * The embed view of one encoded text frame.
 * @param {string} text
 * @param {{ encode(m: any): string, decode(s: string): any }} codec
 * @param {ReturnType<typeof embedFileIndex> | null} [files]
 * @returns {string}
 */
export function embedText(text, codec, files = null) {
  return codec.encode(embedView(codec.decode(text), files));
}
