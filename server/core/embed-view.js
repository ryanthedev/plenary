// @ts-check
// What an embed connection is sent (PROTOCOL.md § Embeds): the board's drawing, and nothing that names a person.
// Pure: frames in (the feed's encode-once texts, as every viewer gets them), frames out. The gateway caches the result per
// board, so the work is once per frame however many embedded readers there are.
//
//   snapshot   the `board` stream only: `notes` (the audience's annotations) keeps its scene with no elements, `records` (comment
//              threads, reactions, polls, Q&A) and `noteAuthor` are emptied, `mutedUsers` (user ids) emptied
//   entries    every entry keeps its `seq` (the Replica needs them gapless), `at` and `rv`; `id` (it holds the author's user id)
//              becomes "embed:<seq>", `by` becomes "", `name` goes; a `board` entry keeps its element / settings op (`mutedUsers`
//              emptied); an entry on `notes` or `records` becomes an empty op on `board` (applies nothing)
//   anything else (welcome, error, hb)   passes
// Presence, `here` and emotes are never queued for an embed connection at all (gateway.js), so they are not handled here.

import { Records } from "../../packages/protocol/records.js";
import { ELEMENT_STREAMS } from "../../packages/protocol/envelope.js";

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

/** Note the picture hashes the elements name, so the gateway can tell which blobs belong to this board. */
function noteFiles(elements, files) {
  if (!files || !Array.isArray(elements)) return;
  for (const el of elements) if (isObj(el) && isSha1(el.fileId)) files.add(el.fileId);
}

/**
 * The embed view of one decoded server message. Returns a new object for `snapshot` and `entries`, the message itself otherwise.
 * @param {any} msg
 * @param {Set<string> | null} [files] collects every picture hash (`fileId`) the board's elements name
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
      noteFiles(sc.elements, files);
      streams[s] = { ...sc, ...(sc.appState !== undefined ? { appState: withoutPeople(sc.appState) } : {}) };
    }
    return { t: "snapshot", seq: msg.seq, streams, appSeq: isObj(msg.appSeq) && isObj(msg.appSeq[EMBED_STREAM]) ? { [EMBED_STREAM]: msg.appSeq[EMBED_STREAM] } : {}, records: JSON.parse(EMPTY_RECORDS), noteAuthor: [] };
  }
  if (msg.t === "entries") {
    const entries = [];
    for (const e of Array.isArray(msg.entries) ? msg.entries : []) {
      if (!isObj(e)) continue;
      const base = { seq: e.seq, id: `embed:${e.seq}`, by: "", ...(e.at !== undefined ? { at: e.at } : {}), ...(e.rv !== undefined ? { rv: e.rv } : {}) };
      if (e.stream !== EMBED_STREAM || !isObj(e.op)) { entries.push({ ...base, stream: "board", op: { elements: [] } }); continue; }
      noteFiles(e.op.elements, files);
      entries.push({ ...base, stream: e.stream, op: { ...(e.op.elements !== undefined ? { elements: e.op.elements } : {}), ...(e.op.appState !== undefined ? { appState: withoutPeople(e.op.appState) } : {}) } });
    }
    return { t: "entries", entries };
  }
  return msg;
}

/**
 * The embed view of one encoded text frame.
 * @param {string} text
 * @param {{ encode(m: any): string, decode(s: string): any }} codec
 * @param {Set<string> | null} [files]
 * @returns {string}
 */
export function embedText(text, codec, files = null) {
  return codec.encode(embedView(codec.decode(text), files));
}
