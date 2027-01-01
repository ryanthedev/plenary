// @ts-check
import { artboardOf } from "../../../packages/core/artboard.js";
import { bounds } from "../../../packages/core/geometry.js";
import { emitHtmlCss, validateToken } from "../../../packages/core/ui-ast-emit.js";
import { isValidTokenName } from "../../../packages/core/ui-ast.js";
import { createAstStore } from "./artboard-store.js";
import { cappedDpr, MAX_CANVAS_PIXELS } from "./paint.js";

/** @typedef {{x:number,y:number}} Point */
/** @typedef {Point & {scale:number}} Camera */
/** @typedef {Point & {width:number,height:number,angle?:number}} Placement */
/** @typedef {{nodeId:string,parentId:string|null,type:string,rect:Placement,isText:boolean,link?:string}} LayoutRow */

/** @param {Placement} el @param {Camera} view */
export function projection(el, view) {
  const angle = el.angle || 0, s = view.scale;
  const c = Math.cos(angle), d = Math.sin(angle);
  const w = Math.abs(el.width), h = Math.abs(el.height);
  const x = (view.x + el.x + el.width / 2 - c * w / 2 + d * h / 2) * s;
  const y = (view.y + el.y + el.height / 2 - d * w / 2 - c * h / 2) * s;
  return {
    transform: `translate3d(${x}px,${y}px,0) rotate(${angle}rad) scale(${s})`,
    /** @param {Point} p */
    screen: p => ({ x: x + s * (c * p.x - d * p.y), y: y + s * (d * p.x + c * p.y) }),
    /** @param {Point} p */
    design: p => ({ x: (c * (p.x-x) + d * (p.y-y)) / s, y: (c * (p.y-y) - d * (p.x-x)) / s }),
  };
}

export function foregroundDpr(w, h, dpr, coarse) {
  const limited = coarse || w * h * dpr * dpr > MAX_CANVAS_PIXELS;
  return cappedDpr(w, h, dpr, limited ? MAX_CANVAS_PIXELS / 2 : MAX_CANVAS_PIXELS);
}

/** @returns {data is LayoutRow[]} */
export function validLayout(data) {
  const ids = new Set();
  return Array.isArray(data) && data.length > 0 && data.every(row => {
    const r = row?.rect;
    if (!r || ![r.x,r.y,r.width,r.height].every(Number.isFinite) || r.width < 0 || r.height < 0
        || typeof row.nodeId !== "string" || !row.nodeId || ids.has(row.nodeId)
        || !(row.parentId === null || ids.has(row.parentId))
        || typeof row.type !== "string" || row.isText !== (row.type === "text")
        || (row.link !== undefined && typeof row.link !== "string")) return false;
    ids.add(row.nodeId);
    return true;
  });
}

/** The topmost row at a point of the design, in the artboard's own pixels. @param {readonly LayoutRow[]} rows @param {Point} p @returns {LayoutRow | null} */
export function rowAt(rows, p) {
  for (let i = rows.length-1; i >= 0; i--) {
    const r = rows[i].rect;
    if (p.x >= r.x && p.y >= r.y && p.x < r.x+r.width && p.y < r.y+r.height) return rows[i];
  }
  return null;
}
/**
 * The layer of the design a row belongs to. Component internals only exist in the resolved DOM. Walk actual layout
 * parents rather than parsing generated ids (which may contain separators).
 * @param {{ nodes: object }} ast @param {ReadonlyMap<string, LayoutRow>} rowById @param {string} nodeId @returns {LayoutRow | null}
 */
export function authoredRow(ast, rowById, nodeId) {
  let row = rowById.get(nodeId);
  while (row && !Object.hasOwn(ast.nodes, row.nodeId)) row = row.parentId === null ? undefined : rowById.get(row.parentId);
  return row ?? null;
}

/** One transferable port, scoped to this browsing context and mount. */
export function handshake(frame, nonce, connect) {
  let used = false;
  return event => {
    if (used || !frame.contentWindow || event.source !== frame.contentWindow || event.data?.nonce !== nonce) return;
    used = true;
    const { port1, port2 } = new MessageChannel();
    event.source.postMessage({ nonce }, "*", [port2]);
    connect(port1);
  };
}

let warned = false;
const NO_TOKENS = Object.freeze({ tokens: Object.freeze({}), key: "{}" });
/** @type {WeakMap<object, { tokens: Readonly<Record<string,string>>, key: string }>} */
const normalized = new WeakMap();

/**
 * The board's tokens as flat CSS custom properties, with the JSON that tells two sets apart. A board replaces its
 * tokens object on every change, so the object itself is the memo key and a pan or zoom never walks or serializes it.
 * Nested groups join with "-", as `extractCssTokens` in scripts/artboard-rasterizer.js does for server-side posters.
 * @param {unknown} source
 */
export function normalizeTokens(source) {
  if (!source || typeof source !== "object" || Array.isArray(source)) return NO_TOKENS;
  const known = normalized.get(source);
  if (known) return known;
  /** @type {Record<string,string>} */
  const tokens = {};
  /** @param {object} group @param {string[]} path */
  function walk(group, path) {
    for (const [name, value] of Object.entries(group)) {
      if (name === "__proto__" || name === "constructor" || name === "prototype") continue;
      if (!path.length && name === "designMd") continue;   // the DESIGN.md text lives beside the tokens
      if (value && typeof value === "object" && !Array.isArray(value)) { walk(value, [...path, name]); continue; }
      if (typeof value !== "string") continue;
      const slug = [...path, name].join("-").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
      const key = !path.length && isValidTokenName(name) ? name : "--" + slug;
      const text = value.trim();
      try {
        validateToken(key, text);
        tokens[key] = text;
      } catch {
        if (!warned) console.warn("Ignoring unsupported artboard design tokens");
        warned = true;
      }
    }
  }
  walk(source, []);
  const result = { tokens: Object.freeze(tokens), key: JSON.stringify(tokens) };
  normalized.set(source, result);
  return result;
}
/** @param {unknown} source @returns {Readonly<Record<string,string>>} */
export const designTokens = source => normalizeTokens(source).tokens;

function overlaps(a, b, pad = 0) {
  return a.x < b.x+b.w+pad && b.x < a.x+a.w+pad && a.y < b.y+b.h+pad && b.y < a.y+a.h+pad;
}

// A single transparent foreground cannot put intervening paint underneath a higher iframe.
function fitsLayers(candidates, items, doc, scale) {
  const ordered = [...candidates].sort((a,b) => a.index-b.index);
  for (let n = 1; n < ordered.length; n++) {
    const upper = ordered[n];
    for (let i = ordered[0].index + 1; i < upper.index; i++) {
      if (ordered.some(c => c.index === i)) continue;
      const item = items[i], el = doc.get(item.id);
      if (!el || overlaps(bounds(el, doc), upper.box, (item.width || 1) / scale)) return false;
    }
  }
  return true;
}

/**
 * @param {any} board @param {any[]} items
 * @param {{ has(id: string): boolean, get?(id: string): { ready: boolean } | undefined }} previous  the artboards now live
 * @param {string | null} focused @param {boolean} coarse @param {{ has(hash: string): boolean }} [failed]
 * @param {number} [boardEnd] @param {string | null} [only]  consider this artboard alone (Inspect)
 */
export function chooseLive(board, items, previous, focused, coarse, failed = new Set(), boardEnd = items.length, only = null) {
  const { view, size, doc, sel, g } = board;
  if (board.play || view.scale < 0.28) return [];
  const viewport = { x: -view.x, y: -view.y, w: size.w/view.scale, h: size.h/view.scale };
  const moving = g?.kind === "resize" || g?.kind === "rotate" || (g?.kind === "move" && g.moved);
  const candidates = [];
  const seen = new Set();
  for (let i = items.length-1; i >= 0; i--) {
    const it = items[i];
    if (it.blendMode && it.blendMode !== "normal") break;
    if (i >= boardEnd || !it.id || seen.has(it.id) || (it.t !== "image" && !it.dash)) continue;
    const el = doc.get(it.id), pointer = artboardOf(el);
    if (!pointer || (only && el.id !== only)) continue;
    // A design that fails to load leaves the last good one showing. Only an artboard with nothing to show gives up its place.
    if (failed.has(pointer.astSha256) && !previous.get?.(el.id)?.ready) continue;
    if ((moving && sel.has(el.id)) || (view.scale < 0.35 && !previous.has(el.id))) continue;
    const box = bounds(el);
    if (!overlaps(box, viewport) || !(box.w > 0 && box.h > 0)) continue;
    seen.add(el.id);
    const distance = Math.hypot(box.x+box.w/2-viewport.x-viewport.w/2, box.y+box.h/2-viewport.y-viewport.h/2);
    const priority = el.id === focused ? 2 : sel.has(el.id) ? 1 : 0;
    candidates.push({ el, pointer, distance, priority, box, index:i });
  }
  candidates.sort((a,b) => b.priority-a.priority || a.distance-b.distance);
  const live = [];
  for (const c of candidates) {
    if (fitsLayers([...live,c], items, doc, view.scale)) live.push(c);
    if (live.length === (coarse ? 2 : 4)) break;
  }
  return live;
}

export function splitPaint(items, indices) {
  if (!indices.size) return { background: items, foreground: null };
  const first = Math.min(...indices);
  return { background: items.slice(0, first), foreground: items.slice(first).filter((_, i) => !indices.has(first+i)) };
}

/** A hidden sandbox iframe, not yet on the page, and the nonce its handshake goes by. @param {Document} doc */
function sandbox(doc) {
  const frame = doc.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.tabIndex = -1;
  frame.setAttribute("aria-hidden", "true");
  Object.assign(frame.style, { pointerEvents: "none", transformOrigin: "0 0", visibility: "hidden" });
  const nonce = crypto.randomUUID();
  const origin = doc.querySelector('meta[name="plenary-sandbox-origin"]')?.getAttribute("content") ?? "";
  frame.src = origin + "/artboard-sandbox.html#" + nonce;
  return { frame, nonce };
}

/**
 * One live iframe. It outlives every change to its artboard: a new design or new tokens go over the same port, and what
 * shows (with its layout) stays until the sandbox answers for the newest of them.
 * @param {Document} doc @param {HTMLElement} layer @param {import("./artboard-store.js").AstStore} store @param {() => void} invalidate
 */
function mount(doc, layer, store, invalidate) {
  const win = doc.defaultView;
  const { frame, nonce } = sandbox(doc);
  /** @typedef {import("../../../packages/core/ui-ast.js").UiAstDocument} Ast */
  /** @typedef {{ hash: string, ast: Ast, rows: LayoutRow[], rowById: Map<string, LayoutRow> }} Shown */
  /** @type {MessagePort | undefined} */
  let port;
  /** @type {Shown | null} */
  let shown = null;
  /** @type {{ hash: string, ast: Ast | null, loading: boolean }} */
  let wanted = { hash: "", ast: null, loading: false };
  /** @type {{ hash: string, ast: Ast } | null} */
  let sent = null;
  /** @type {Shown | null} */
  let late = null;                                             // the answer for a design that a newer one is about to replace
  let render = 0, disposed = false, timer, tokenKey, tokens;
  /** @type {Record<string, string>} */
  const written = {};
  function write(name, value) {
    if (written[name] === value) return;
    written[name] = value;
    frame.style[name] = value;
  }
  function send() {
    if (!wanted.ast || !port || disposed) return;
    try {
      const { html, css } = emitHtmlCss(wanted.ast, { tokens });
      port.postMessage({ html, css });
      render++;
      late = null;
      sent = { hash: wanted.hash, ast: wanted.ast };
    } catch (error) { store.fail(wanted.hash, error); }
  }
  function want(hash) {
    if (wanted.hash === hash && (wanted.ast || wanted.loading || store.failed.has(hash))) return;
    /** @type {typeof wanted} */
    const request = { hash, ast: store.get(hash), loading: false };
    wanted = request;
    if (request.ast) { send(); return; }
    request.loading = true;
    store.load(hash).then(ast => {
      request.loading = false;
      if (disposed || wanted !== request) return;
      request.ast = ast;
      send();
    }, () => {                                                 // the store has reported it
      request.loading = false;
      if (disposed || wanted !== request || !late) return;
      shown = late;                                              // nothing newer is coming after all
      late = null;
      invalidate();
    });
  }
  const listen = handshake(frame, nonce, channel => {
    win.removeEventListener("message", listen);
    port = channel;
    port.onmessage = ({ data }) => {
      // The sandbox numbers its answers as we number our requests: any other number is for content already replaced.
      if (!sent || data?.render !== render || !validLayout(data.layoutTable)) return;
      const rows = /** @type {LayoutRow[]} */ (data.layoutTable);
      const answer = { ...sent, rows, rowById: new Map(rows.map(row => [row.nodeId, row])) };
      if (sent.hash !== wanted.hash && wanted.loading) { late = answer; return; }
      shown = answer;
      invalidate();
    };
    send();
  });
  win.addEventListener("message", listen);
  layer.appendChild(frame);
  return {
    frame,
    get ready() { return shown !== null; },
    get shown() { return shown; },
    update({ el, pointer, index }, view, key, nextTokens, opacity) {
      const recolor = key !== tokenKey;
      tokenKey = key;
      tokens = nextTokens;
      const before = wanted;
      want(pointer.astSha256);
      if (recolor && wanted === before) send();                   // a new design has just gone out with the new tokens
      const { transform } = projection(el,view);
      if (written.transform !== transform) {
        clearTimeout(timer);
        write("willChange", "transform");
        timer = setTimeout(() => write("willChange", ""), 140);
        write("transform", transform);
      }
      write("width", Math.abs(el.width)+"px");
      write("height", Math.abs(el.height)+"px");
      write("zIndex", String(index));
      write("opacity", String(opacity ?? 1));
    },
    get visible() { return written.visibility === "visible"; },
    show(on) { write("visibility", on ? "visible" : "hidden"); },
    destroy() {
      disposed = true;
      clearTimeout(timer);
      win.removeEventListener("message", listen);
      port?.close();
      frame.remove();
    },
  };
}

const MEASURE_TIMEOUT_MS = 3000;
/**
 * Where a design puts its nodes, at a size, without showing it. It is laid out in a hidden sandbox of its own, so what shows
 * is left alone, and the sandbox is gone again once it has answered.
 * @param {Document} doc @param {HTMLElement} layer @param {import("../../../packages/core/ui-ast.js").UiAstDocument} ast
 * @param {Readonly<Record<string,string>>} tokens @param {AbortSignal} signal @param {{ width: number, height: number }} [size]
 * @returns {Promise<LayoutRow[]>}
 */
function measureDesign(doc, layer, ast, tokens, signal, size = ast) {
  return new Promise((resolve, reject) => {
    const win = doc.defaultView, content = emitHtmlCss(ast, { tokens });
    const { frame, nonce } = sandbox(doc);
    frame.setAttribute("data-artboard-measure", "1");
    Object.assign(frame.style, { width: size.width + "px", height: size.height + "px" });
    /** @type {MessagePort | undefined} */
    let port;
    const close = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      win.removeEventListener("message", listen);
      port?.close();
      frame.remove();
    };
    const fail = message => { close(); reject(new Error(message)); };
    const stop = () => fail("The artboard was closed");
    const timer = setTimeout(() => fail("The artboard could not be laid out. Try again."), MEASURE_TIMEOUT_MS);
    const listen = handshake(frame, nonce, channel => {
      port = channel;
      port.onmessage = ({ data }) => {
        if (data?.render !== 1 || !validLayout(data.layoutTable)) return;
        close();
        resolve(data.layoutTable);
      };
      port.postMessage({ html: content.html, css: content.css });
    });
    signal.addEventListener("abort", stop);
    win.addEventListener("message", listen);
    layer.appendChild(frame);
  });
}

/**
 * @param {{ append(...nodes: any[]): void }} root @param {any} session @param {() => void} invalidate @param {Document} [doc]
 * @param {{ store?: import("./artboard-store.js").AstStore }} [opts]  the page's AST store; without one the overlay keeps its own
 */
export function createArtboardOverlay(root, session, invalidate, doc = document, { store: shared } = {}) {
  const layer = doc.createElement("div");
  layer.className = "artboard-overlay-layer";
  layer.style.pointerEvents = "none";
  root.append(layer);
  const store = shared ?? createAstStore(session, {
    onChange: invalidate,
    onError: (hash, error) => console.error("Cannot display artboard", hash, error),
  });
  /** @type {Map<string,ReturnType<typeof mount>>} */
  const entries = new Map();
  const measuring = new AbortController();
  let inspected = null, closed = false;

  const boardTokens = () => normalizeTokens(session.eds.board.doc.appState?.herdr?.tokens).tokens;
  const mayShow = () => (session.canWriteStream("board") && !session.readOnly) || inspected !== null;
  /** @param {string} stream @param {string} elementId @param {string} nodeId @returns {Placement | null} */
  function nodeRectOf(stream, elementId, nodeId) {
    const entry = stream === "board" ? entries.get(elementId) : undefined;
    return entry?.shown?.rowById.get(nodeId)?.rect ?? null;
  }
  function resolve(el, shown, nodeId) {
    const row = authoredRow(shown.ast, shown.rowById, nodeId);
    return row ? { el, row, ast: shown.ast, hash: shown.hash, rows: shown.rows } : null;
  }
  // Answers from what shows. While a newer design is on its way that is the previous one, and its hash says so: the
  // writer rebases an edit made on it.
  function hit(p) {
    if (!entries.size || !mayShow() || (session.paintedEditors().includes(session.eds.notes) && session.eds.notes.paintAt(p))) return null;
    const board = session.eds.board;
    const el = board.paintAt(p)?.el;
    const entry = entries.get(el?.id);
    if (!entry?.shown || !entry.visible || !artboardOf(el)) return null;
    const row = rowAt(entry.shown.rows, projection(el, board.view).design(p));
    const found = row && resolve(el, entry.shown, row.nodeId);
    return found && { ...found, link: row.link };
  }

  /** The node in the artboard's current design: undefined while that isn't what shows yet, null when it has no such node. */
  function lookup(id,nodeId) {
    const shown = entries.get(id)?.shown, el = session.eds.board.doc.get(id);
    if (!shown || shown.hash !== artboardOf(el)?.astSha256) return undefined;
    return resolve(el, shown, nodeId);
  }

  function outline(target, stroke, width, preview=null) {
    if (!target) return null;
    const el = session.eds.board.doc.get(target.el.id);
    const r = preview ?? nodeRectOf("board", target.el.id, target.row.nodeId);
    if (!el || !r || !entries.get(el.id)?.visible) return null;
    const { screen } = projection(el, session.eds.board.view);
    const cmds = [[0,0],[1,0],[1,1],[0,1],[0,0]].map(([u,v],i) => {
      const p = screen({ x:r.x+u*r.width, y:r.y+v*r.height });
      return [i ? "L" : "M", p.x, p.y];
    });
    return { t:"path", cmds, stroke, width };
  }
  function unmount(id) {
    entries.get(id)?.destroy();
    entries.delete(id);
  }
  /** @param {any[]} items @param {boolean} coarse @param {string | null} [focused] @param {string | null} [inspect]  the one artboard a person without write access has asked to inspect */
  function sync(items, coarse, focused = null, inspect = null) {
    const board = session.eds.board;
    const edits = session.canWriteStream("board") && !session.readOnly;
    inspected = edits ? null : inspect;
    const chosen = !closed && (edits || inspected)
      ? chooseLive(board, items, entries, focused ?? inspected, coarse, store.failed, session.boardPaintCount, inspected) : [];
    for (const id of [...entries.keys()]) if (!chosen.some(c => c.el.id === id)) unmount(id);
    if (!chosen.length) return splitPaint(items, new Set());
    const { tokens, key } = normalizeTokens(board.doc.appState?.herdr?.tokens);
    for (const c of chosen) {
      const id = c.el.id;
      let entry = entries.get(id);
      if (!entry) entries.set(id, entry = mount(doc, layer, store, invalidate));
      entry.update(c, board.view, key, tokens, items[c.index].opacity);
    }
    // chooseLive has checked that all of them fit together. Only a poster still standing in for one can come between others.
    let ready = chosen.filter(c => entries.get(c.el.id).ready);
    if (ready.length < chosen.length) {
      const fitting = [];
      for (const c of ready) if (fitsLayers([...fitting,c], items, board.doc, board.view.scale)) fitting.push(c);
      ready = fitting;
    }
    for (const c of chosen) entries.get(c.el.id).show(ready.includes(c));
    return splitPaint(items, new Set(ready.map(c => c.index)));
  }
  /** The artboard's current design, when it is the one showing. */
  function getAst(id) {
    const shown = entries.get(id)?.shown;
    return shown && shown.hash === artboardOf(session.eds.board.doc.get(id))?.astSha256 ? shown.ast : null;
  }
  return {
    sync, nodeRectOf, hit, outline, lookup, getAst,
    /** Every node's rectangle in a design before it is saved. For people who edit: nobody else gets an iframe for it. @param {import("../../../packages/core/ui-ast.js").UiAstDocument} ast */
    measure: async ast => {
      if (closed || !session.canWriteStream("board") || session.readOnly) throw new Error("Board write access required");
      const rows = await measureDesign(doc, layer, ast, boardTokens(), measuring.signal);
      return new Map(rows.map(row => [row.nodeId, row.rect]));
    },
    /**
     * A saved design's layout at the size its artboard has, for the comments on its layers. Anyone who can read the board
     * may ask: it changes nothing and shows nothing. Callers ask for one at a time.
     * @param {import("../../../packages/core/ui-ast.js").UiAstDocument} ast @param {{ width: number, height: number }} size
     */
    layout: async (ast, size) => {
      if (closed) throw new Error("The artboard was closed");
      return measureDesign(doc, layer, ast, boardTokens(), measuring.signal, size);
    },
    /** What the artboard's iframe laid out, while that is its current design. @param {string} id @returns {{ ast: import("../../../packages/core/ui-ast.js").UiAstDocument, rows: LayoutRow[] } | null} */
    shownLayout(id) {
      const shown = entries.get(id)?.shown;
      return shown && shown.hash === artboardOf(session.eds.board.doc.get(id))?.astSha256 ? shown : null;
    },
    /** Is any iframe mounted? Without one no pointer position can change what the overlay draws. */
    hasLive: () => entries.size > 0,
    /** Unmount every iframe and stop: later sync calls leave all painting to the canvas. */
    destroy() {
      closed = true;
      measuring.abort();
      for (const id of [...entries.keys()]) unmount(id);
      if (!shared) store.destroy();
      layer.remove?.();
    },
  };
}
