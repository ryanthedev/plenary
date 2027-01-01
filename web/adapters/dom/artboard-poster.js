// @ts-check
// Posters: the PNG of an artboard that the canvas paints wherever no live iframe runs (viewers, zoomed out, dragging).
import { artboardOf } from "../../../packages/core/artboard.js";
import { emitHtmlCss } from "../../../packages/core/ui-ast-emit.js";
import { designTokens, normalizeTokens } from "./artboard-overlay.js";
import { MAX_CANVAS_PIXELS } from "./paint.js";

const MAX_SIDE = 8192;
const XHTML = "http://www.w3.org/1999/xhtml";

/** The scale a poster gets: `scale`, or less where the canvas would be too large. */
export function posterScale(width, height, scale = 2) {
  return Math.min(scale, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));
}

/** A design as one SVG image: its HTML in a foreignObject with its own CSS, asking for nothing outside itself. */
export function posterSvg(ast, tokens, width, height) {
  const { html, css } = emitHtmlCss(ast, { tokens: designTokens(tokens) });
  // Parsed inertly (no script runs, no image loads), then serialized: foreignObject needs well-formed XHTML.
  const doc = new DOMParser().parseFromString("", "text/html");
  const body = doc.createElement("div");
  body.setAttribute("style", `width:${width}px;height:${height}px;overflow:hidden;background:#ffffff;margin:0;line-height:1.4;font-family:-apple-system,BlinkMacSystemFont,Inter,'Segoe UI',Roboto,sans-serif`);
  const template = doc.createElement("template");
  template.innerHTML = html;
  for (const el of template.content.querySelectorAll("script,meta,base,iframe,object,embed,link")) el.remove();
  const style = doc.createElement("style");
  style.textContent = css;
  body.append(style, template.content);
  const xhtml = new XMLSerializer().serializeToString(body);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><foreignObject x="0" y="0" width="${width}" height="${height}">${
    xhtml.includes(XHTML) ? xhtml : xhtml.replace("<div", `<div xmlns="${XHTML}"`)}</foreignObject></svg>`;
}

const tainted = error => error?.name === "SecurityError";

/**
 * Render a design to PNG bytes in this browser. Null when the browser can't: no Canvas2D here, or it won't let pages
 * read back a canvas that drew HTML. Anything else that goes wrong throws.
 * @param {import("../../../packages/core/ui-ast.js").UiAstDocument} ast @param {unknown} tokens  the board's tokens, as stored
 * @param {{ width?: number, height?: number, scale?: number }} [opts]
 * @returns {Promise<Uint8Array | null>}
 */
export async function renderArtboardPoster(ast, tokens, { width = ast.width, height = ast.height, scale = 2 } = {}) {
  if (typeof Image !== "function" || typeof DOMParser !== "function" || typeof XMLSerializer !== "function") return null;
  const by = posterScale(width, height, scale), w = Math.max(1, Math.floor(width * by)), h = Math.max(1, Math.floor(height * by));
  const offscreen = typeof OffscreenCanvas === "function";
  const canvas = offscreen ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = /** @type {CanvasRenderingContext2D | null} */ (canvas.getContext("2d"));
  if (!ctx) return null;
  const image = new Image();
  // The SVG's own size is what it is rasterized at: draw it at the poster's, so 2× is sharp.
  const svg = posterSvg(ast, tokens, width, height).replace(/^<svg ([^>]*?)width="[^"]*" height="[^"]*"/, `<svg $1width="${w}" height="${h}"`);
  await new Promise((resolve, reject) => {
    image.onload = () => resolve(undefined);
    image.onerror = () => reject(new Error("The browser could not draw this design"));
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  });
  await image.decode?.();
  try {
    ctx.drawImage(image, 0, 0, w, h);
    const blob = canvas instanceof HTMLCanvasElement
      ? await new Promise(resolve => canvas.toBlob(resolve, "image/png"))
      : await canvas.convertToBlob({ type: "image/png" });
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  } catch (error) {
    if (tainted(error)) return null;
    throw error;
  }
}

async function sha1(bytes) {
  const digest = await crypto.subtle.digest("SHA-1", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}
function pngDataUrl(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return "data:image/png;base64," + btoa(text);
}

/** @typedef {"updated" | "unchanged" | "stale" | "unavailable"} PosterResult */

/**
 * Keeps posters up to date with the designs this person writes. One render at a time; a burst of edits makes one poster.
 * A poster whose design has moved on by the time it is ready is dropped, and the previous one stays until a good one is in.
 * @param {any} session
 * @param {{ store: import("./artboard-store.js").AstStore, clock: Pick<import("../../ports/clock.js").Clock, "set" | "clear">,
 *   render?: typeof renderArtboardPoster, delay?: number, onError?: (error: Error) => void }} opts
 */
export function createPosterRefresher(session, { store, clock, render = renderArtboardPoster, delay = 1200, onError = () => {} }) {
  const board = session.eds.board;
  /** @type {Map<string, any>} */
  const timers = new Map();
  /** @type {Map<string, number>} */
  const latest = new Map();                                  // id → the newest request; an older one still running is stale
  /** @type {Map<string, { hash: string, fileId: string }>} */
  const placed = new Map();                                  // id → the poster just set, until the room has settled it
  let requests = 0, last = Promise.resolve(), closed = false;
  // A poster goes out as the whole element, so it waits until nothing of ours is on its way: made on top of an edit the
  // room hasn't taken yet, it would outrank what somebody else did at the same time.
  const busy = () => Boolean(session.gesture || session.markup || board.g || board.text || session.pending || session.status !== "live");
  const wait = ms => new Promise(resolve => { clock.set(() => resolve(undefined), ms); });
  const tokensKey = () => normalizeTokens(board.doc.appState?.herdr?.tokens).key;
  const pointerNow = id => {
    const el = board.doc.get(id);
    return !closed && session.canWriteStream("board") && el && board.doc.editable(el) ? artboardOf(el) : null;
  };

  /** @param {string} id @param {number} request @returns {Promise<PosterResult>} */
  async function run(id, request) {
    const pointer = pointerNow(id), key = tokensKey();
    if (!pointer || latest.get(id) !== request) return "stale";
    const hash = pointer.astSha256;
    const stale = () => latest.get(id) !== request || pointerNow(id)?.astSha256 !== hash || tokensKey() !== key;
    const ast = await store.load(hash);
    if (stale()) return "stale";
    const png = await render(ast, board.doc.appState?.herdr?.tokens, { width: ast.width, height: ast.height });
    if (!png) return "unavailable";
    const fileId = await sha1(png);
    if (stale()) return "stale";
    if (board.doc.get(id).fileId === fileId && board.doc.files[fileId]) return "unchanged";
    if (!(await session.uploadBlob(fileId, png, "image/png"))) throw new Error("the picture could not be uploaded");
    while (busy() && !stale()) await wait(250);
    if (stale()) return "stale";
    session.receiveFiles({ [fileId]: { id: fileId, mimeType: "image/png", dataURL: pngDataUrl(png) } });
    let set = false;
    session.act("board", ed => { set = ed.setArtboardPoster(id, hash, fileId); });
    if (set) placed.set(id, { hash, fileId });
    return set ? "updated" : "stale";
  }
  function disarm(id) {
    if (timers.has(id)) clock.clear(timers.get(id));
    timers.delete(id);
  }
  /** Make the poster now. @param {string} id @returns {Promise<PosterResult>} */
  function refresh(id) {
    disarm(id);
    const request = ++requests;
    latest.set(id, request);
    const job = last.then(() => run(id, request)).finally(() => { if (latest.get(id) === request) latest.delete(id); });
    last = job.then(() => {}, () => {});
    return job;
  }
  /** Make it once edits have paused. @param {string} id */
  function schedule(id) {
    if (closed) return;
    disarm(id);
    latest.delete(id);                                       // whatever is rendering now is already old
    timers.set(id, clock.set(() => { refresh(id).catch(onError); }, delay));
  }
  // A poster yields to any edit made at the same time. Where that edit left the design alone (a move, say), make it again.
  const unsubscribe = session.onHeard(() => {
    if (!placed.size) return;
    queueMicrotask(() => {
      if (closed || session.pending || session.status !== "live") return;
      for (const [id, { hash, fileId }] of placed) {
        placed.delete(id);
        if (pointerNow(id)?.astSha256 === hash && board.doc.get(id).fileId !== fileId && !timers.has(id)) schedule(id);
      }
    });
  });
  return {
    refresh, schedule,
    destroy() {
      closed = true;
      unsubscribe();
      placed.clear();
      for (const id of [...timers.keys()]) disarm(id);
      latest.clear();
    },
  };
}
