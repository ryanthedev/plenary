// @ts-check
import { artboardOf } from "../../../packages/core/artboard.js";
import { bounds } from "../../../packages/core/geometry.js";
import { emitHtmlCss, validateToken } from "../../../packages/core/ui-ast-emit.js";
import { decodeAst } from "./artboard-blob.js";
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
export function designTokens(source) {
  /** @type {Record<string,string>} */
  const tokens = {};
  for (const [name, value] of Object.entries(source ?? {})) {
    try {
      validateToken(name, value);
      tokens[name] = value;
    } catch {
      if (!warned) console.warn("Ignoring unsupported artboard design tokens");
      warned = true;
    }
  }
  return tokens;
}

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

export function chooseLive(board, items, previous, focused, coarse, failed = new Set(), boardEnd = items.length) {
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
    if (!pointer || failed.has(pointer.astSha256) || (moving && sel.has(el.id)) || (view.scale < 0.35 && !previous.has(el.id))) continue;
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

function mount(doc, layer, session, hash, invalidate, fail) {
  const win = doc.defaultView;
  const frame = doc.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.tabIndex = -1;
  frame.setAttribute("aria-hidden", "true");
  Object.assign(frame.style, { pointerEvents: "none", transformOrigin: "0 0", visibility: "hidden" });
  const nonce = crypto.randomUUID();
  const origin = doc.querySelector('meta[name="plenary-sandbox-origin"]')?.getAttribute("content") ?? "";
  frame.src = origin + "/artboard-sandbox.html#" + nonce;
  /** @type {MessagePort | undefined} */
  let port;
  /** @type {import("../../../packages/core/ui-ast.js").UiAstDocument | undefined} */
  let ast;
  /** @type {LayoutRow[]} */
  let rows = [];
  let render = 0, disposed = false, timer, tokenKey, tokens, lastTransform;
  function send() {
    if (!ast || !port || disposed) return;
    try {
      const { html, css } = emitHtmlCss(ast, { tokens });
      rows = [];
      render++;
      port.postMessage({ html, css });
    } catch (error) { fail(hash, error); }
  }
  const listen = handshake(frame, nonce, channel => {
    win.removeEventListener("message", listen);
    port = channel;
    port.onmessage = ({ data }) => {
      if (!render || data?.render !== render || !validLayout(data.layoutTable)) return;
      rows = data.layoutTable;
      invalidate();
    };
    send();
  });
  win.addEventListener("message", listen);
  layer.appendChild(frame);
  session.fetchAstBytes(hash).then(bytes => decodeAst(hash, bytes)).then(doc => {
    ast = doc;
    send();
  }).catch(error => { if (!disposed) fail(hash, error); });
  return {
    hash, frame, get rows() { return rows; }, get ast() { return ast; },
    update({ el, index }, view, key, nextTokens, opacity) {
      if (key !== tokenKey) { tokenKey = key; tokens = nextTokens; send(); }
      const { transform } = projection(el,view);
      const style = frame.style;
      if (lastTransform !== transform) {
        lastTransform = transform;
        clearTimeout(timer);
        style.willChange = "transform";
        timer = setTimeout(() => { style.willChange = ""; }, 140);
        style.transform = transform;
      }
      Object.assign(style, { width: Math.abs(el.width)+"px", height: Math.abs(el.height)+"px",
        zIndex: String(index), opacity: String(opacity ?? 1) });
    },
    destroy() {
      disposed = true;
      clearTimeout(timer);
      win.removeEventListener("message", listen);
      port?.close();
      frame.remove();
    },
  };
}

export function createArtboardOverlay(root, session, invalidate, doc = document) {
  const layer = doc.createElement("div");
  layer.className = "artboard-overlay-layer";
  layer.style.pointerEvents = "none";
  root.append(layer);
  /** @type {Map<string,ReturnType<typeof mount>>} */
  const entries = new Map();
  const failed = new Set();
  function fail(hash, error) {
    if (!failed.has(hash)) console.error("Cannot display artboard", hash, error);
    failed.add(hash);
    invalidate();
  }
  /** @param {string} stream @param {string} elementId @param {string} nodeId @returns {Placement | null} */
  function nodeRectOf(stream, elementId, nodeId) {
    const entry = stream === "board" ? entries.get(elementId) : undefined;
    return entry?.rows?.find(row => row.nodeId === nodeId)?.rect ?? null;
  }
  function hit(p) {
    if (!entries.size || !session.canWriteStream("board") || (session.paintedEditors().includes(session.eds.notes) && session.eds.notes.paintAt(p))) return null;
    const board = session.eds.board;
    const el = board.paintAt(p)?.el;
    const entry = entries.get(el?.id);
    if (!entry || entry.frame.style.visibility !== "visible" || artboardOf(el)?.astSha256 !== entry.hash) return null;
    const point = projection(el, board.view).design(p);
    for (let i = entry.rows.length-1; i >= 0; i--) {
      const row = entry.rows[i], r = row.rect;
      if (point.x >= r.x && point.y >= r.y && point.x < r.x+r.width && point.y < r.y+r.height)
        return { ...lookup(el.id,row.nodeId), link:row.link };
    }
    return null;
  }

  // Component internals only exist in the resolved DOM. Walk actual layout
  // parents rather than parsing generated ids (which may contain separators).
  function lookup(id,nodeId) {
    const entry=entries.get(id), el=session.eds.board.doc.get(id);
    if (!entry?.ast || !entry.rows.length || entry.hash!==artboardOf(el)?.astSha256) return undefined;
    let row=entry.rows.find(r=>r.nodeId===nodeId);
    while (row && !Object.hasOwn(entry.ast.nodes,row.nodeId))
      row=entry.rows.find(r=>r.nodeId===row.parentId);
    if (!row) return null;
    return {el,row,ast:entry.ast,hash:entry.hash,rows:entry.rows};
  }

  function outline(target, stroke, width, preview=null) {
    if (!target) return null;
    const el = session.eds.board.doc.get(target.el.id);
    const r = preview ?? nodeRectOf("board", target.el.id, target.row.nodeId);
    if (!el || !r || entries.get(el.id).frame.style.visibility !== "visible") return null;
    const { screen } = projection(el, session.eds.board.view);
    const cmds = [[0,0],[1,0],[1,1],[0,1],[0,0]].map(([u,v],i) => {
      const p = screen({ x:r.x+u*r.width, y:r.y+v*r.height });
      return [i ? "L" : "M", p.x, p.y];
    });
    return { t:"path", cmds, stroke, width };
  }
  function sync(items, coarse, focused = null) {
    const board = session.eds.board;
    const eligible = session.canWriteStream("board") && !session.readOnly;
    const chosen = eligible ? chooseLive(board, items, entries, focused, coarse, failed, session.boardPaintCount) : [];
    for (const [id,entry] of entries) {
      if (!chosen.some(c => c.el.id === id && c.pointer.astSha256 === entry.hash)) {
        entry.destroy();
        entries.delete(id);
      }
    }
    const ready = [];
    if (chosen.length) {
      const tokens = designTokens(board.doc.appState?.herdr?.tokens), key = JSON.stringify(tokens);
      for (const c of chosen) {
        const id = c.el.id;
        if (!entries.has(id)) entries.set(id, mount(doc, layer, session, c.pointer.astSha256, invalidate, fail));
        const entry = entries.get(id);
        entry.update(c, board.view, key, tokens, items[c.index].opacity);
        const visible = entry.rows.length && fitsLayers([...ready,c], items, board.doc, board.view.scale);
        entry.frame.style.visibility = visible ? "visible" : "hidden";
        if (visible) ready.push(c);
      }
    }
    return splitPaint(items, new Set(ready.map(c => c.index)));
  }
  function getAst(id) {
    const entry = entries.get(id), el = session.eds.board.doc.get(id);
    if (!entry?.ast || entry.hash !== artboardOf(el)?.astSha256) return null;
    return entry.ast;
  }
  return { sync, nodeRectOf, hit, outline, lookup, getAst };
}
