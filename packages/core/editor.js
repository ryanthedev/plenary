// @ts-check
// The editor: tools, selection, gestures, history, layers, commands.
//
// Platform-free. An adapter feeds it pointer/key events in screen pixels
// (logical, zoom-1) and paints editor.displayList(theme). Every change leaves
// as an op through `onOp` (to the file store today; to a server later), and
// remote/agent ops come in through editor.receive(op).

import {
  DEFAULT_STROKE, makeElement, clone, touch, isShape, isLinear, isLabel, layerOf, zOf, defaultLayer, newId, textSize, clampPressure, utf8Bytes, YIELD_NONCE,
} from "./model.js";
import { artboardOf } from "./artboard.js";
import { layoutChanges } from "./auto-layout.js";
import { Doc } from "./doc.js";
import {
  bbox, unionBox, inBox, center, normalize, hits, hitTest, shapeAt, bindTargetAt, bindingAt as resolveBindingAt, resolvedPoints, drawnPoints, curveThrough, settle, fileScene, portAt, mapIntoBox, segmentsIntersect,
  bounds, corners, rotate, rotateAbout, angleOf, centerOf, toLocal, toWorld as elToWorld, normAngle, labelAnchor,
} from "./geometry.js";
import { RegionPick } from "./region.js";
import { paintScene, cardSurfaceAt, topPaintAt, textLinkOf, shapeLinkOf, linkChipAt, paintedHitTest, project, rectCmds, withAlpha, paintSnapIndicator, paintHoverHighlight, outlineBoxCmds } from "./render.js";
import {
  getPreset, getEasing, timelineEnd, stepTimeline, effectiveAnimTime,
  MAX_CUES, MAX_CUE_LABEL, MIN_CLIP_DURATION,
  timelineTracks, reorderTrackOrder, cascadeTracks, alignTracks,
  normalizeCues, cuesOf, nextCueAfter, prevCueBefore,
} from "./anim.js";
import { labelArea, labelHostHeight, labelHostWidth, fitLabelFontSize, nativeTextStyleOf, wrapLines } from "./text.js";
import { fontClass } from "./style.js";
import { isMermaid, mermaidToElements } from "./mermaid.js";
import { itemFromElements } from "./library.js";
import { parseExcalidraw, toExcalidrawClipboard, remapExcalidrawIds } from "./excalidraw.js";
import { parseLinkCardUrl, buildLinkCard, parseLinkCardFromElement, isPointInLinkCardOpenAction, linkAfterTextEdit, safeHttpsUrl } from "./link-card.js";
import { parseEmbedUrl, buildEmbedElement, parseEmbedFromElement } from "./embed.js";
import { alignElements, distributeElements, tidyElements, computeSmartGuides } from "./layout.js";
import { ancestorFrames } from "./frame-tree.js";
import { isContainer, childrenOfContainer, findContainingFrame, expandContainerBounds, buildSwimlane } from "./containers.js";

export const TOOLS = [
  { id: "select", keys: ["v", "1"], icon: "↖", name: "Select" },
  { id: "hand", keys: ["h"], icon: "✋", name: "Hand" },
  { id: "rectangle", keys: ["r", "2"], icon: "▭", name: "Rectangle" },
  { id: "diamond", keys: ["d", "3"], icon: "◇", name: "Diamond" },
  { id: "ellipse", keys: ["o", "4"], icon: "◯", name: "Ellipse" },
  { id: "arrow", keys: ["a", "5"], icon: "→", name: "Arrow" },
  { id: "line", keys: ["l", "6"], icon: "╱", name: "Line" },
  { id: "freedraw", keys: ["p", "7"], icon: "✎", name: "Pen" },
  { id: "text", keys: ["t", "8"], icon: "T", name: "Text" },
  { id: "eraser", keys: ["e", "0"], icon: "⌫", name: "Eraser" },
  { id: "frame", keys: ["f"], icon: "#", name: "Frame" },
  { id: "laser", keys: ["k"], icon: "✦", name: "Laser" },
];

export const STROKES = [DEFAULT_STROKE, "#e03131", "#2f9e44", "#1971c2", "#f08c00", "#9c36b5", "#0c8599"];
export const FILLS = ["transparent", "#ffc9c9", "#b2f2bb", "#a5d8ff", "#ffec99", "#eebefa", "#99e9f2"];
export const WIDTHS = [1, 2, 4];
export const STYLES = ["solid", "dashed", "dotted"];

const HANDLE = 5;          // how close a press must be to a handle, screen px
const MAX_HISTORY = 200;   // undo steps kept
const SNAP = 6;            // object snap distance, screen px
const DRAG_SLOP = 3;       // px before a press becomes a drag
const ROT_GAP = 24;        // the rotate handle sits this far above the selection, screen px
const ROT_SNAP = Math.PI / 12;   // shift snaps rotation to 15°
const LOOP_STEP = 3;       // a lasso keeps a point every this many screen px
const PORT_SNAP = 12;      // how close an arrow end must come to a shape perimeter to snap to it, screen px
const PORT_MAGNET = 7;     // gentle magnetic pull to cardinal ports along the perimeter, screen px
const CORNER_MAGNET = 5;   // gentle magnetic pull to box corners along the perimeter, screen px
const BIND_PAD = 8;        // how far outside a shape an arrow end still binds to it, screen px
const TOUCH_SLOP_MULT = 2.5;   // M5: adaptive touch slop multiplier for coarse pointers
const STRAY_DOT_MS = 80;       // M5: cancel 1-finger stroke if 2nd finger lands within this window
const STRAY_DOT_PX = 8;        // M5: ...and within this travel distance
const MT_TAP_MS = 250;         // M5: max duration for 2-finger Undo / 3-finger Redo tap
const MT_TAP_SLOP = 12;        // M5: max per-finger movement for multi-touch tap
const PALM_GRACE_MS = 300;     // M5: suppress single-finger touch this long after pen up
const STALE_POINTER_MS = 15_000; // M5: prune orphaned pointers from missed pointerup/cancel
const OP_CHUNK_TARGET_BYTES = 512 * 1024;  // target UTF-8 JSON bytes per emitted op (well below 1 MB protocol MAX_OP_BYTES)
const MAX_ELEMENT_OP_BYTES = 950_000;      // single-element wire cap (headroom for wrapper & version fields)
const OP_WRAPPER_BYTES = 16;               // {"elements":[]}
export const HANDLE_GESTURES = new Set(["resize", "rotate", "point"]);   // a press on a selection handle, not on what is under it
const DRAWING_TOOLS = new Set(["rectangle", "diamond", "ellipse", "arrow", "line", "freedraw", "text", "frame"]);
const RESIZE_CURSOR = { n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize" };

export class Editor {
  /**
   * @param {{ scene?: any, onOp?: (op: any) => void, onOpenLink?: ((url: string, el?: any, card?: any) => void) | null, clock?: () => number, readOnly?: boolean }} [opts]
   */
  constructor({ scene, onOp = () => {}, onOpenLink = null, clock = () => Date.now(), readOnly = false } = {}) {
    this.doc = new Doc(scene ?? { elements: [] });
    this.onOp = onOp; this.onOpenLink = onOpenLink; this.clock = clock;
    this.readOnly = !!readOnly;
    this.tool = "select"; this.toolLock = false;
    this.markup = false;
    this.sel = new Set();
    this.view = { x: 40, y: 40, scale: 1 }; this.size = { w: 800, h: 600 };
    this.style = {
      strokeColor: DEFAULT_STROKE, backgroundColor: "transparent", fillStyle: "solid",
      strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100,
      fontSize: 28, fontFamily: 2, lineHeight: 1.25,
      textAlign: null, verticalAlign: null,
      bold: false, italic: false, underline: false, strikethrough: false, textColor: null,
      roundness: null, elbowed: false,
    };
    this.activeLayer = this.doc.layers[this.doc.layers.length - 1].id;
    this.scopeStack = [];
    this.undoStack = []; this.redoStack = [];
    this.historySeq = 0;         // age of the newest undo step; orders a step that comes back after a failed replay
    /** @type {"undo" | "redo" | null} */
    this.replaying = null;       // which way an element step is being replayed, while its op goes out
    this.historyEpoch = 0;       // bumps whenever a new edit invalidates the redo stack
    /** @type {WeakMap<Map<string, any>, number>} */
    this.stepSeq = new WeakMap();
    this.g = null;               // the gesture in progress
    /** @type {{ g: any, pick: RegionPick } | null} */
    this.region = null;          // what the selection gesture in progress picks (see pickIn)
    this.pointers = new Map();   // M5: active pointers: pointerId → { x, y, x0, y0, far, type, pressure, t }; far: how far it got from x0, y0
    this.mt = null;              // M5: multi-touch tap/pinch session state
    this.lastPointerType = "mouse";
    this.lastPenUpAt = -Infinity;
    this.hover = null; this.hoverGrabs = false; this.guides = []; this.laser = []; this.erasing = new Set();
    this.hint = null; this.hintKey = ""; this.snapPreview = null;
    this.text = null;            // { id, value, isNew } while typing
    this.clipboard = null;
    this.peers = new Map();      // presence: id → { name, color, cursor, sel } (networking comes later)
    this.play = null;            // { t0, from } while the timeline plays
    this.scrub = null;           // a paused timeline time, or null for the editing view
    this.playLoop = false;       // repeat timeline playback on end
    this.playSpeed = 1;          // playback speed multiplier (0.5, 1, 1.5, 2)
    this.reducedMotion = false;  // prefers-reduced-motion: settle passive animations to timeline end
    this.userTimeline = false;   // true while user explicitly plays, pauses, or scrubs the timeline
    this.flash = null;
    this.camAnim = null;         // M3: smooth camera animation { from, to, elapsed, duration }
    this.camVel = null;          // M3: pan inertia velocity { vx, vy } in screen px/s
    this.version = 0;            // bumps on any visible change; adapters may diff on it
  }

  // ── ports ──────────────────────────────────────────────────────────────

  load(scene) { this.doc.load(scene); this.clearSnapPreview(); this.pruneSel(); this.fixLayer(); this.changed(); }
  receive(op) { const ch = this.doc.apply(op); if (ch.length) { this.pruneSnapPreview(); this.pruneSel(); this.fixLayer(); this.changed(); } return ch; }
  scene() { return fileScene(this.doc, this.doc.toScene()); }
  changed() { this.version++; }
  setSize(w, h) { this.size = { w, h }; }

  pruneSel() {
    while (this.scopeStack.length && !this.doc.visible().some(el => this.inScope(this.scopePath(el)))) this.scopeStack.pop();
    for (const id of this.sel) if (!this.doc.get(id)) this.sel.delete(id); }
  fixLayer() { if (!this.doc.layers.some(l => l.id === this.activeLayer)) this.activeLayer = this.doc.layers[this.doc.layers.length - 1].id; }

  toWorld(p) { return { x: p.x / this.view.scale - this.view.x, y: p.y / this.view.scale - this.view.y }; }
  toScreen(p) { return { x: (p.x + this.view.x) * this.view.scale, y: (p.y + this.view.y) * this.view.scale }; }

  // ── changing the board ─────────────────────────────────────────────────

  // Run fn(tx) and commit its edits as one undoable step.
  /**
   * @param {(tx: any) => any} fn
   * @param {{ history?: boolean, files?: Record<string, any> }} [opts]
   */
  transact(fn, { history = true, files } = {}) {
    const tx = new Tx(this.doc);
    const result = fn(tx);
    const ok = this.commit(tx.before, tx.dirty, history, files);
    return ok ? result : undefined;
  }

  // `files`: image blobs that ride along in the same op (so no replica sees the element without its file).
  commit(before, dirty, history = true, files, metadataOnly = false) {
    if (!dirty.size) return true;
    const elements = [];
    for (const [, el] of dirty) {
      const next = touch(el);
      if (utf8Bytes(JSON.stringify(next)) + OP_WRAPPER_BYTES > MAX_ELEMENT_OP_BYTES) {
        this.flash = "Element too large to sync (exceeds 1 MB limit)";
        this.changed();
        return false;
      }
      elements.push(next);
    }
    this.doc.apply({ elements }, { force: true });
    if (!metadataOnly) {
      elements.push(...this.settleAutoLayout(new Set(dirty.keys()), before));
      const settled = this.settleArrows(new Set(elements.map(el => el.id)));
      if (settled.length) elements.push(...settled);
    }
    if (files) this.doc.apply({ files });
    this.emitElementsOp(elements, files);
    if (history) {
      this.stepSeq.set(before, ++this.historySeq);
      this.undoStack.push(before);
      this.redoStack = []; this.historyEpoch++;
      if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    }
    this.changed();
    return true;
  }

  // Emit an element batch in UTF-8 byte-budgeted chunks so bulk ops (large imports, pastes, undos)
  // stay comfortably below the protocol's 1 MB MAX_OP_BYTES cap.
  emitElementsOp(elements, files) {
    if (!elements.length) return;
    const deduped = [...new Map(elements.map(el => [el.id, el])).values()];
    const chunks = [];
    let cur = [], curBytes = OP_WRAPPER_BYTES;
    for (const el of deduped) {
      const elBytes = utf8Bytes(JSON.stringify(el));
      if (cur.length && curBytes + 1 + elBytes > OP_CHUNK_TARGET_BYTES) {
        chunks.push(cur);
        cur = [];
        curBytes = OP_WRAPPER_BYTES;
      }
      cur.push(el);
      curBytes += (cur.length > 1 ? 1 : 0) + elBytes;
    }
    if (cur.length) chunks.push(cur);
    for (let i = 0; i < chunks.length; i++) {
      if (i === 0 && files) this.onOp({ elements: chunks[i], files });
      else this.onOp({ elements: chunks[i] });
    }
  }

  // Only local transactions call this. Passive siblings deliberately stay out of history.
  settleAutoLayout(ids, before = null) {
    if (this.markup) return [];
    const elements = layoutChanges(this.doc, ids, before).map(touch);
    if (elements.length) this.doc.apply({ elements }, { force: true });
    return elements;
  }

  // Passively re-settle arrows bound to edited shapes. Never records passively-settled arrows
  // in `before`, so undoing a shape move re-settles against the arrow's current state without
  // clobbering concurrent remote style/color edits on that arrow.
  settleArrows(ids) {
    const out = [];
    if (this.markup) return out; // Review arrows are always free.
    for (const el of this.doc.live()) {
      if (el.type !== "arrow" && el.type !== "line") continue;
      const s = el.startBinding?.elementId, e = el.endBinding?.elementId;
      if (!ids.has(el.id) && !ids.has(s) && !ids.has(e)) continue;
      const c = clone(el);
      if (settle(this.doc, c)) { touch(c); this.doc.apply({ elements: [c] }, { force: true }); out.push(c); }
    }
    return out;
  }

  // Undo applies the saved "before" copies as new versions, so it travels like any edit.
  undo() { return this.swapHistory(this.undoStack, this.redoStack); }
  redo() { return this.swapHistory(this.redoStack, this.undoStack); }
  swapHistory(from, to) {
    if (this.g) this.cancelGesture();
    const before = from.pop(); if (!before) return;
    const step = before.values().next().value;
    if (step?.replayAst) {
      const undoing = from === this.undoStack;
      to.push(before);
      this.changed();
      step.replays ??= { applied: undoing, running: 0, epoch: 0 };
      step.replays.running++;
      step.replays.epoch = this.historyEpoch;
      return step.replayAst(undoing).then(
        () => { step.replays.applied = !undoing; },
        error => { this.flash = error.message; },
      ).then(() => {
        if (--step.replays.running === 0) this.settleReplay(before, step);
        this.changed();
      });
    }
    const back = new Map(), elements = [];
    for (const [id, old] of before) {
      const cur = this.doc.getAny(id);
      if (!old && !cur) continue;
      back.set(id, cur ? clone(cur) : null);
      const next = old ? clone(old) : { ...clone(cur), isDeleted: true };
      // The design and its poster have their own history (or none): a geometry step never rewinds them.
      if (artboardOf(cur) && artboardOf(next)) {
        next.customData.artboard = clone(cur.customData.artboard);
        next.fileId = cur.fileId;
      }
      next.version = Math.max(cur?.version ?? 0, old?.version ?? 0); touch(next);
      elements.push(next);
    }
    if (!elements.length) return;
    this.stepSeq.set(back, this.stepSeq.get(before));
    to.push(back);
    this.doc.apply({ elements }, { force: true });
    elements.push(...this.settleAutoLayout(new Set(before.keys()), back));
    const settled = this.settleArrows(new Set(elements.map(el => el.id)));
    if (settled.length) elements.push(...settled);
    this.replaying = from === this.undoStack ? "undo" : "redo";
    try { this.emitElementsOp(elements); } finally { this.replaying = null; }
    this.pruneSnapPreview(); this.pruneSel(); this.changed();
  }

  /**
   * Take back a size change whose follow-up failed (an artboard's design could not be saved at the new size): the element
   * returns to `was`, and its history is as if the step had been undone, or its undo redone. Nothing happens when the
   * element no longer has the size `made`, or may not be changed.
   * @param {string} id @param {any} was @param {any} made  copies of the element before and after the change
   * @param {boolean} undone  the change was an undo
   * @returns {boolean}
   */
  revertSize(id, was, made, undone) {
    const el = this.doc.get(id);
    if (!el || this.readOnly || this.g || !this.doc.editable(el) || el.width !== made.width || el.height !== made.height) return false;
    const next = { ...clone(el), width: was.width, height: was.height };
    if (el.x === made.x && el.y === made.y) { next.x = was.x; next.y = was.y; }   // else someone has moved it since
    const inverse = new Map([[id, clone(el)]]);
    if (!this.commit(new Map([[id, clone(el)]]), new Map([[id, next]]), false)) return false;
    const [from, to] = undone ? [this.redoStack, this.undoStack] : [this.undoStack, this.redoStack];
    let at = from.length - 1;
    for (; at >= 0; at--) { const old = from[at].get(id); if (old && old.width === was.width && old.height === was.height) break; }
    if (at < 0) return true;
    const step = from[at], latest = at === from.length - 1;
    step.delete(id);
    if (!step.size) from.splice(at, 1);
    this.stepSeq.set(inverse, this.stepSeq.get(step));
    // A newer edit has cleared redo for good; an undo that failed goes back among the steps still to undo.
    if (undone || latest) this.insertStep(to, inverse, undone ? 1 : -1);
    return true;
  }

  // An AST step moves between the stacks as soon as it is asked for, but its replay can fail later, with newer edits,
  // other replays or a resync in between. Once nothing runs for it, put it where its last successful replay left the
  // design: below newer edits if it still applies, back on redo only if no new edit has invalidated redo since.
  settleReplay(entry, step) {
    const { applied, epoch } = step.replays;
    const [home, away] = applied ? [this.undoStack, this.redoStack] : [this.redoStack, this.undoStack];
    const find = stack => stack.findIndex(m => m.values().next().value === step);   // a resync may have copied the Map
    const stray = find(away);
    if (stray >= 0) away.splice(stray, 1);
    if (find(home) >= 0 || (!applied && epoch !== this.historyEpoch)) return;
    this.insertStep(home, entry, applied ? 1 : -1);
  }
  // Put a step where its age belongs: undo keeps the newest on top (`order` 1), redo the oldest (-1).
  insertStep(stack, entry, order) {
    const seq = this.stepSeq.get(entry);
    let at = stack.length;
    while (at > 0 && (seq - (this.stepSeq.get(stack[at - 1]) ?? seq)) * order < 0) at--;
    stack.splice(at, 0, entry);
    if (stack.length > MAX_HISTORY) stack.shift();
  }

  setAppState(patch, history = false) {
    this.doc.apply({ appState: patch });
    this.onOp({ appState: patch });
    this.changed();
  }

  newEl(type, fields) {
    return makeElement(type, { ...fields, customData: { layer: this.activeLayer, z: this.doc.maxZ(this.activeLayer) + 1, ...(fields.customData ?? {}), ...(this.markup ? { markup: true } : {}) } });
  }

  // ── selection ──────────────────────────────────────────────────────────

  selected() { return [...this.sel].map(id => this.doc.get(id)).filter(Boolean); }
  select(ids, add = false) {
    if (!add) this.sel.clear();
    for (const id of ids) if (this.doc.shows(this.doc.get(id))) this.sel.add(id);
    this.changed();
  }
  // Clicking one member of a group picks what shows of the whole (outermost) group.
  withGroup(el) { return this.doc.pickedWith(el); }
  // Of these ids, those that are still there and on a layer that shows: what an earlier selection may bring back.
  stillSeen(ids) { return [...ids].filter(id => { const el = this.doc.get(id); return el && this.doc.shows(el) && this.doc.isLayerVisible(layerOf(el)); }); }
  restoreSel(ids) { this.sel = new Set(this.stillSeen(ids)); this.changed(); }
  selBox() { const els = this.selected().filter(e => !isLabel(e)); return els.length ? unionBox(els.map(e => bounds(e, this.doc))) : null; }

  // One rotated shape is resized and outlined in its own frame; anything else uses the axis-aligned box.
  soloRotated() { const els = this.selected().filter(e => !isLabel(e)); return els.length === 1 && angleOf(els[0]) ? els[0] : null; }

  // The selection frame as 4 screen corners (nw, ne, se, sw), padded.
  selFrame(padPx = 8) {
    const s = this.view.scale, pad = padPx / s, el = this.soloRotated();
    if (el) {
      const b = bbox(el);
      return [[b.x - pad, b.y - pad], [b.x + b.w + pad, b.y - pad], [b.x + b.w + pad, b.y + b.h + pad], [b.x - pad, b.y + b.h + pad]]
        .map(([x, y]) => this.toScreen(elToWorld(el, { x, y })));
    }
    const b = this.selBox(); if (!b) return null;
    return [[b.x - pad, b.y - pad], [b.x + b.w + pad, b.y - pad], [b.x + b.w + pad, b.y + b.h + pad], [b.x - pad, b.y + b.h + pad]].map(([x, y]) => this.toScreen({ x, y }));
  }
  selCenter() { const el = this.soloRotated(); if (el) return centerOf(el); const b = this.selBox(); return b && center(b); }

  // Screen-space handles of the selection: 8 resize handles, or a linear element's points.
  handles() {
    const els = this.selected().filter(e => this.doc.editable(e));
    if (els.length === 1 && isLinear(els[0]) && els[0].type !== "freedraw") {
      const pts = resolvedPoints(this.doc, els[0]);
      // An elbow's bends are routed, not placed: only its two ends have handles.
      if (els[0].elbowed) return [[0, pts[0]], [els[0].points.length - 1, pts[pts.length - 1]]].map(([i, p]) => ({ kind: "point", i, ...this.toScreen({ x: p[0], y: p[1] }) }));
      // Points, then a bend handle in the middle of each stretch (on the curve, for a curve): drag one to bend there.
      const el = els[0], curved = !!el.roundness && pts.length > 2, drawn = curved ? curveThrough(pts) : null;
      const mids = pts.slice(1).map((p, i) => {
        const m = curved ? drawn[i * 12 + 6] : [(pts[i][0] + p[0]) / 2, (pts[i][1] + p[1]) / 2];
        return { kind: "mid", i, ...this.toScreen({ x: m[0], y: m[1] }) };
      }).filter(h => { const a = this.toScreen({ x: pts[h.i][0], y: pts[h.i][1] }); return Math.hypot(h.x - a.x, h.y - a.y) > HANDLE * 3; });   // too short a stretch: no room
      return [...pts.map((p, i) => ({ kind: "point", i, ...this.toScreen({ x: p[0], y: p[1] }) })), ...mids];
    }
    const f = this.selFrame(); if (!f || !els.length) return [];
    const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const [nw, ne, se, sw] = f, n = mid(nw, ne);
    // The rotate handle: out from the top edge's middle, away from the center.
    const c = mid(nw, se), len = Math.hypot(n.x - c.x, n.y - c.y) || 1;
    const rot = { kind: "rotate", x: n.x + (n.x - c.x) / len * ROT_GAP, y: n.y + (n.y - c.y) / len * ROT_GAP };
    if (els.length === 1 && els[0].type === "text") {
      const e = mid(ne, se), w = mid(sw, nw);
      return [{ kind: "resize", dir: "w", x: w.x, y: w.y }, { kind: "resize", dir: "e", x: e.x, y: e.y }, rot];
    }
    /** @type {[string, { x: number, y: number }][]} */
    const corners = [["nw", nw], ["n", n], ["ne", ne], ["e", mid(ne, se)], ["se", se], ["s", mid(se, sw)], ["sw", sw], ["w", mid(sw, nw)]];
    return [...corners.map(([dir, p]) => ({ kind: "resize", dir, x: p.x, y: p.y })), rot];
  }
  slopScale(pointerType = this.lastPointerType) { return pointerType === "touch" ? TOUCH_SLOP_MULT : 1; }
  handleAt(p, pointerType = this.lastPointerType) {
    const r = HANDLE * this.slopScale(pointerType);
    return this.handles().find(h => Math.abs(h.x - p.x) <= r && Math.abs(h.y - p.y) <= r) ?? null;
  }

  // ── pointer input (screen px) ──────────────────────────────────────────

  isPenActive() {
    for (const pt of this.pointers.values()) if (pt.type === "pen") return true;
    return false;
  }
  isPalmWindow(now = this.clock()) { return this.isPenActive() || (now - this.lastPenUpAt < PALM_GRACE_MS); }
  touchPointers() {
    const out = [];
    for (const entry of this.pointers.entries()) if (entry[1].type === "touch") out.push(entry);
    return out;
  }

  beginPinch(pair, now) {
    const [, a] = pair[0], [, b] = pair[1];
    this.g = {
      kind: "pinch",
      prevMid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      prevDist: Math.hypot(b.x - a.x, b.y - a.y),
      prevT: now,
      vx: undefined,
      vy: undefined,
    };
  }

  updatePinch(pair, now) {
    const g = this.g;
    if (!g || g.kind !== "pinch") return;
    const [, a] = pair[0], [, b] = pair[1];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const w = this.toWorld(g.prevMid);
    const nextScale = g.prevDist > 1 && dist > 1
      ? Math.max(0.1, Math.min(8, this.view.scale * (dist / g.prevDist)))
      : this.view.scale;
    this.view = { scale: nextScale, x: mid.x / nextScale - w.x, y: mid.y / nextScale - w.y };
    if (now > g.prevT) {
      const dt = (now - g.prevT) / 1000;
      if (dt > 0 && dt < 0.25) {
        const ivx = (mid.x - g.prevMid.x) / dt, ivy = (mid.y - g.prevMid.y) / dt;
        g.vx = g.vx === undefined ? ivx : g.vx * 0.4 + ivx * 0.6;
        g.vy = g.vy === undefined ? ivy : g.vy * 0.4 + ivy * 0.6;
      }
    }
    g.prevMid = mid;
    g.prevDist = dist;
    g.prevT = now;
    this.changed();
  }

  /** Roll back an in-progress gesture cleanly without committing or polluting undo history. */
  cancelGesture() {
    const g = this.g;
    if (!g) return;
    this.g = null;
    this.guides = [];
    this.clearSnapPreview();
    if (g.before) {
      let mutated = false;
      for (const [id, prev] of g.before) {
        if (prev === null) {
          if (this.doc.byId.delete(id)) mutated = true;
        } else {
          this.doc.byId.set(id, clone(prev));
          mutated = true;
        }
      }
      if (mutated) {
        this.doc.rev++;
        this.doc._sorted = null;
        this.onOp({ elements: [], transient: true });
      }
    }
    if (g.kind === "marquee") { this.restoreSel(g.prior); this.region = null; }
    if (g.kind === "erase") this.erasing.clear();
    if (g.kind === "laser" && g.laserStart != null) this.laser.length = Math.min(this.laser.length, g.laserStart);
    this.pruneSel();
    this.changed();
  }

  pruneStalePointers(now, incomingType, isPrimary) {
    let removed = false;
    for (const [id, pt] of this.pointers) {
      if (now - (pt.lastT ?? pt.t) >= STALE_POINTER_MS) { this.pointers.delete(id); removed = true; }
    }
    // A primary pointer down (or mouse press after a stuck touch) recovers from missed pointerup/cancel,
    // without disturbing an active pen when a palm touch arrives (handled right after time-pruning).
    if (!(incomingType === "touch" && this.isPenActive())) {
      if (isPrimary === true || incomingType === "mouse") {
        for (const [id, pt] of this.pointers) {
          if (isPrimary === true || pt.type !== "mouse") { this.pointers.delete(id); removed = true; }
        }
      }
    }
    if (removed && this.mt && this.pointers.size < 2) {
      this.mt = null;
      if (this.g?.kind === "pinch" || this.g?.kind === "pinch-tail") this.g = null;
    }
  }

  pointerDown(p, m = {}) {
    const now = this.clock();
    const pid = m.pointerId ?? 0;
    const type = m.pointerType ?? "mouse";
    const pressure = typeof m.pressure === "number" && Number.isFinite(m.pressure) ? m.pressure : null;

    this.pruneStalePointers(now, type, m.isPrimary);

    // Palm rejection (strict): while a pen is actively down, ignore ALL touch contacts (even 2+ palm contacts)
    // so they never interrupt, cancel, or zoom an active pen stroke.
    if (type === "touch" && this.isPenActive()) return;

    this.pointers.set(pid, { x: p.x, y: p.y, x0: p.x, y0: p.y, far: 0, type, pressure, t: now, lastT: now });

    // Palm rejection (grace window): for 300 ms after pen up, suppress single-finger touch
    // while still allowing 2-finger touch pan/zoom.
    const touches = this.touchPointers();
    if (type === "touch" && touches.length === 1 && this.isPalmWindow(now)) return;

    const mtPointers = touches.length >= 2 ? touches : (!this.isPenActive() && this.pointers.size >= 2 ? [...this.pointers.entries()] : null);
    if (mtPointers) {
      this.cancelCamera();
      if (this.text) this.commitText();
      // A finger that had already gone past a tap's reach was panning, selecting or drawing: these fingers are no tap.
      let committedPrev = !this.mt && mtPointers.some(([, pt]) => pt.far >= this.dragSlop(pt.type));
      if (this.g && this.g.kind !== "pinch" && this.g.kind !== "pinch-tail") {
        const dt = now - (this.downAt?.t ?? 0);
        const moved = this.g.maxMove ?? Math.hypot((this.g.last?.x ?? p.x) - (this.downAt?.p.x ?? p.x), (this.g.last?.y ?? p.y) - (this.downAt?.p.y ?? p.y));
        if (this.g.kind === "pan") { this.g = null; this.clearSnapPreview(); }
        // Two fingers pan and zoom: a box or loop begun by the first one was not meant.
        else if (this.markup || this.g.kind === "marquee") { this.cancelGesture(); }
        else if (dt < STRAY_DOT_MS && moved < STRAY_DOT_PX) { this.cancelGesture(); }
        else if (this.g.kind !== "poly") { const prev = this.g; this.g = null; this.guides = []; this.clearSnapPreview(); this.finishSingleGesture(prev, prev.last ?? p, {}); committedPrev = true; }
      }
      if (!this.mt) {
        const starts = new Map();
        let t0 = now;
        for (const [id, pt] of mtPointers) { starts.set(id, { x: pt.x, y: pt.y }); if (pt.t < t0) t0 = pt.t; }
        this.mt = { t0, maxFingers: mtPointers.length, moved: committedPrev, starts };
      } else {
        this.mt.maxFingers = Math.max(this.mt.maxFingers, mtPointers.length);
        if (committedPrev) this.mt.moved = true;
        if (!this.mt.starts.has(pid)) this.mt.starts.set(pid, { x: p.x, y: p.y });
      }
      if (mtPointers.length === 2) { this.clearSnapPreview(); this.beginPinch(mtPointers, now); }
      return;
    }

    this.lastPointerType = type;
    this.cancelCamera();
    if (this.text) this.commitText();
    if (this.g?.cancelled) this.cancelGesture();
    // A press that arrives mid-gesture means we missed a release (outside the pane): finish it first.
    if (this.g && this.g.kind !== "poly") { const prev = this.g; this.g = null; this.guides = []; this.clearSnapPreview(); this.finishSingleGesture(prev, prev.last ?? p, {}); }
    const w = this.toWorld(p);
    this.downAt = { p, t: now };

    if (this.g?.kind === "poly") {   // adding points to a click-by-click line
      if (m.clickCount >= 2) return this.finishPoly();
      const el = this.g.el; el.points[el.points.length - 1] = [w.x - el.x, w.y - el.y]; el.points.push([w.x - el.x, w.y - el.y]);
      el.endBinding = null;   // a bend, not an end: the end binds where the line finishes
      return this.livePut(el);
    }
    if (this.readOnly && m.button !== "middle" && !m.space && typeof this.onOpenLink === "function") {
      const linkHit = this.linkCardAt(p, { badgeOnly: !(m.cmd || m.ctrl) });
      if (linkHit) { this.onOpenLink(linkHit.card.url, linkHit.el, linkHit.card); return; }
    }
    // Linked text and linked shapes open on release (pointerUp): a plain click for viewers, Cmd/Ctrl+click for editors (a
    // plain click selects, double-click edits). The press still starts its usual gesture, so a drag pans or moves as ever.
    const pressLink = (m.button ?? "left") === "left" && !m.space && !(m.clickCount >= 2)
      && (this.readOnly || (this.tool === "select" && (m.cmd || m.ctrl))) ? this.elementLinkAt(p) : null;
    if (this.readOnly || m.button === "middle" || this.tool === "hand" || m.space) {
      this.g = { kind: "pan", start: p, view: { ...this.view }, pointerId: pid, pointerType: type, maxMove: 0, link: pressLink };
      return;
    }

    if (m.clickCount >= 2 && this.tool === "select") {   // double-click a bend: straighten it out
      const h = this.handleAt(p, type), el = this.selected()[0];
      if (h?.kind === "point" && el && isLinear(el) && h.i > 0 && h.i < el.points.length - 1) return this.removeBend(el.id, h.i);
    }
    if (!this.markup && m.clickCount >= 2 && (this.tool === "select" || this.tool === "text")) {
      const hit = hitTest(this.doc, w, this.tol(type)) ?? shapeAt(this.doc, w);
      const card = hit ? parseLinkCardFromElement(hit) : null;
      if (card) {
        // Only the card that is seen there: not under a linked shape's chip, nor away from where it is painted now.
        if (typeof this.onOpenLink === "function" && !this.linkChipAt(p) && this.seenAt(p) === hit) this.onOpenLink(card.url, hit, card);
        return;
      }
      if (hit && parseEmbedFromElement(hit)) return;
      if (hit && this.tool === "select" && !this.elementLinkAt(p)) {
        const path = this.scopePath(hit);
        if (!this.inScope(path)) this.scopeStack = [];
        if (path.length > this.scopeStack.length) {
          this.scopeStack.push(path[this.scopeStack.length]);
          return this.pick(hit);
        }
      }
      if (hit && (isShape(hit) || hit.type === "text" || isLinear(hit)) && this.doc.editable(hit)) return this.beginText(hit, w);
      if (!hit) return this.beginText(null, w);
    }

    if (this.tool === "select" && m.button !== "middle" && !m.space) {
      const linkHit = this.linkCardAt(p, { badgeOnly: !(m.cmd || m.ctrl) });
      if (linkHit && typeof this.onOpenLink === "function") {
        this.select(this.withGroup(linkHit.el));
        this.onOpenLink(linkHit.card.url, linkHit.el, linkHit.card);
        return;
      }
    }

    switch (this.tool) {
      case "select":
        this.downSelect(p, w, m);
        // Locked elements start no gesture of their own; a host that opens links itself (the web app) needs to see the press.
        if (!this.g && (m.cmd || m.ctrl)) this.g = { kind: "press" };
        if (pressLink && this.g && !HANDLE_GESTURES.has(this.g.kind)) this.g.link = pressLink;
        break;
      case "text": return this.beginText(null, w);
      case "laser": {
        const laserStart = this.laser.length;
        this.laser.push({ x: w.x, y: w.y, t: now, start: true });
        this.g = { kind: "laser", laserStart, pointerId: pid, pointerType: type, maxMove: 0 };
        return this.changed();
      }
      case "eraser": this.g = { kind: "erase", last: p, pointerId: pid, pointerType: type, maxMove: 0 }; this.eraseAt(w, w); return;
      default: this.downCreate(p, w, m); break;
    }
    if (this.g) { this.g.pointerId = pid; this.g.pointerType = type; this.g.maxMove = 0; }
  }

  // How far a press may travel (screen px) and still be a click or tap.
  dragSlop(pointerType = this.lastPointerType) { return DRAG_SLOP * this.slopScale(pointerType); }

  tol(pointerType = this.lastPointerType) { return (SNAP * this.slopScale(pointerType)) / this.view.scale; }

  downSelect(p, w, m) {
    const h = m.cmd || m.ctrl ? null : this.handleAt(p);
    if (h) {
      const els = [...this.selected()];
      for (const e of this.selected()) { const l = isShape(e) && this.doc.labelOf(e); if (l && !els.includes(l)) els.push(l); }
      const orig = new Map(els.map(e => [e.id, clone(e)])), before = new Map(els.map(e => [e.id, clone(e)]));
      if (h.kind === "rotate") {
        const c = this.selCenter();
        this.g = { kind: "rotate", c, a0: Math.atan2(w.y - c.y, w.x - c.x), solo: this.soloRotated() ?? (els.filter(e => !isLabel(e)).length === 1 ? els[0] : null), orig, before };
        return;
      }
      if (h.kind === "mid") {   // a new bend where the handle was, dragged from there
        const el = els[0], c = clone(el), at = this.toWorld(h);
        c.points.splice(h.i + 1, 0, [at.x - c.x, at.y - c.y]);
        this.livePut(c);
        this.g = { kind: "point", h: { kind: "point", i: h.i + 1 }, start: w, orig: new Map([[c.id, clone(c)]]), before: new Map([[el.id, before.get(el.id)]]) };
        return;
      }
      const nonLabels = els.filter(e => !isLabel(e));
      const soloText = h.kind === "resize" && nonLabels.length === 1 && nonLabels[0].type === "text" && (h.dir === "w" || h.dir === "e") ? nonLabels[0] : null;
      this.g = { kind: h.kind === "point" ? "point" : "resize", h, start: w, box: this.selBox(), solo: this.soloRotated(), soloText, orig, before };
      if (h.kind === "point") {
        const el = els[0];
        if (el && (h.i === 0 || h.i === el.points.length - 1)) {
          const otherId = h.i === 0 ? el.endBinding?.elementId : el.startBinding?.elementId;
          const endIndex = h.i === 0 ? 0 : -1;
          this.setSnapPreview(this.snapAt(w, otherId, m, el.elbowed, { lineId: el.id, endIndex }));
        }
      }
      return;
    }
    // What is under the press, and whether a drag may take it: the empty middle of an unfilled shape is a tap's only.
    const under = hitTest(this.doc, w, this.tol()), solid = this.isSolidAt(under, w);
    if (!under) this.scopeStack = [];
    if (under && (m.ctrl || m.cmd) && !this.elementLinkAt(p) && !parseEmbedFromElement(under)) {
      this.scopeStack = this.scopePath(under);
      this.pick(under,m.shift);
      if (this.doc.editable(under)) this.g = { kind:"move", start:w, p, alt:!!m.alt, moved:false };
      return;
    }
    let hit = solid ? under : null, tap = solid ? null : under;
    // Inside the current selection's box, a press grabs the selection, even in the
    // empty middle of an unfilled shape, unless it lands on some other element.
    if ((!hit || this.sel.has(hit.id)) && !m.shift && this.inSelBox(w)) {
      hit = this.selected().find(e => !isLabel(e) && this.doc.editable(e)) ?? hit;
      if (tap && this.sel.has(tap.id)) tap = null;
    }
    if (hit) {
      if (m.shift || !this.sel.has(hit.id)) this.pick(hit, m.shift);
      if (!this.doc.editable(hit)) return;
      this.g = { kind: "move", start: w, p, alt: !!m.alt, moved: false, tap: tap?.id };
      return;
    }
    // From empty space: a box, or a loop where the adapter asks for one (m.lasso, here or later in the drag).
    const prior = new Set(this.sel);
    if (!m.shift) this.select([]);
    this.g = { kind: "marquee", start: w, end: w, p, prior, base: new Set(this.sel), path: [[w.x, w.y]], lasso: !!m.lasso, dragged: false, tap: tap?.id, shift: !!m.shift };
  }

  // Is scene point w on `el` itself, the hit there, and not merely in the empty middle of an unfilled shape?
  isSolidAt(el, w, pointerType = this.lastPointerType) { return !!el && hits(this.doc, el, w, this.tol(pointerType)); }
  // Would a drag from scene point w take an element that is there?
  grabsAt(w, pointerType = this.lastPointerType) { return this.isSolidAt(hitTest(this.doc, w, this.tol(pointerType)), w, pointerType); }
  // Is scene point w in the box around the selection, from anywhere in which a drag moves it?
  inSelBox(w, pointerType = this.lastPointerType) { const b = this.sel.size ? this.selBox() : null; return !!b && inBox(w, b, this.tol(pointerType)); }

  scopePath(el) {
    const path = [];
    for (const item of [...[...ancestorFrames(this.doc,el)].reverse(),el]) {
      for (const id of [...(item.groupIds ?? [])].reverse())
        if (!path.some(s => s.group && s.id === id)) path.push({group:true,id});
      if (item !== el) path.push({group:false,id:item.id});
    }
    return path;
  }
  inScope(path) {
    return this.scopeStack.every((s,i)=>path[i]?.id===s.id && path[i].group===s.group);
  }
  scopeIds(scope) {
    return scope.group ? this.doc.visible().filter(e=>e.groupIds?.includes(scope.id)).map(e=>e.id) : [scope.id];
  }
  selectParent() {
    const el=this.selected()[0];
    if (!el) return;
    const path=this.scopePath(el);
    if (!this.inScope(path) || !this.scopeStack.length) {
      this.scopeStack=path;
      while (this.scopeStack.at(-1)?.group && this.scopeIds(this.scopeStack.at(-1)).every(id=>this.sel.has(id))) this.scopeStack.pop();
    }
    const parent=this.scopeStack.pop();
    if (parent) this.select(this.scopeIds(parent));
  }

  // Click an element: it and its group become the selection; with shift they join or leave it.
  pick(el, shift = false) {
    const path = this.scopePath(el);
    if (!this.inScope(path)) this.scopeStack = [];
    const scope = path[this.scopeStack.length];
    const ids = scope ? this.scopeIds(scope) : [el.id];
    if (!shift) return this.select(ids);
    const had = ids.every(id=>this.sel.has(id));
    for (const id of ids) if (had) this.sel.delete(id); else this.sel.add(id);
    this.changed();
  }

  // Is a selection box or loop being drawn (or pressed for)?
  selecting() { return this.g?.kind === "marquee"; }
  // Has the press in progress, now at screen point p, stayed a tap on what a drag would not have taken?
  isTap(p) {
    const g = this.g;
    return !!g && (g.kind === "marquee" ? !g.dragged : g.kind === "move" && !g.moved)
      && Math.max(g.maxMove ?? 0, Math.hypot(p.x - g.p.x, p.y - g.p.y)) < this.dragSlop(g.pointerType);
  }

  dragSelect(g, p, w, m) {
    if (!g.dragged && Math.hypot(p.x - g.p.x, p.y - g.p.y) < this.dragSlop(g.pointerType)) return;
    g.dragged = true; g.end = w;
    if (m.lasso) g.lasso = true;   // from here on: letting go of the key first must not undo the loop
    const last = g.path[g.path.length - 1];
    if (Math.hypot(w.x - last[0], w.y - last[1]) * this.view.scale >= LOOP_STEP) g.path.push([w.x, w.y]);
    this.sel = new Set([...this.stillSeen(g.base), ...this.pickIn(g)]);
    this.changed();
  }

  // The ids in this board that selection gesture `g` picks: this Editor's, or that of another one which shares its view.
  pickIn(g) {
    if (this.region?.g !== g) this.region = { g, pick: new RegionPick(this.doc) };
    const { pick } = this.region;
    return g.lasso ? pick.inLoop(g.path, [g.end.x, g.end.y]) : pick.inBox(normBox(g.start, g.end));
  }

  downCreate(p, w, m) {
    const at = this.snapPoint(w);
    const s = this.style;
    const fields = { x: at.x, y: at.y, strokeColor: s.strokeColor, backgroundColor: isShape({ type: this.tool }) ? s.backgroundColor : "transparent", fillStyle: s.fillStyle, strokeWidth: s.strokeWidth, strokeStyle: s.strokeStyle, roughness: s.roughness, opacity: s.opacity, roundness: this.tool === "rectangle" || this.tool === "diamond" || this.tool === "line" || this.tool === "arrow" ? s.roundness : null };
    let startSnap = null;
    if (this.tool === "arrow" || this.tool === "line") {
      fields.points = [[0, 0], [0, 0]];
      if (this.tool === "arrow" && s.elbowed) { fields.elbowed = true; fields.roundness = null; }
      startSnap = this.snapAt(w, null, m, fields.elbowed);
      fields.startBinding = startSnap?.binding ?? null;
    }
    if (this.tool === "freedraw" && typeof m.pressure === "number" && Number.isFinite(m.pressure) && (m.pointerType === "pen" || (m.pressure !== 0.5 && m.pressure !== 0))) {
      fields.pressures = [clampPressure(m.pressure)];
      if (m.pointerType === "pen") fields.simulatePressure = false;
    }
    if (this.tool === "frame") Object.assign(fields, { backgroundColor: "transparent", strokeWidth: 1, name: `Frame ${this.doc.live().filter(e => e.type === "frame").length + 1}`, customData: { z: this.doc.minZ(this.activeLayer) - 1 } });
    const el = this.newEl(this.tool, fields);
    if (this.tool === "arrow" || this.tool === "line") {
      this.setSnapPreview(startSnap ? { ...startSnap, lineId: el.id, endIndex: 0 } : null);
    }
    this.g = { kind: "create", start: at, el, p, before: new Map([[el.id, null]]) };
    this.livePut(el);
  }

  pointerMove(p, m = {}) {
    const now = this.clock();
    const pid = m.pointerId ?? 0;
    const tracked = this.pointers.get(pid);
    const type = m.pointerType ?? tracked?.type ?? this.lastPointerType;
    if (type === "touch" && this.isPenActive()) return;
    const pressure = typeof m.pressure === "number" && Number.isFinite(m.pressure) ? m.pressure : null;
    if (tracked) { tracked.x = p.x; tracked.y = p.y; tracked.far = Math.max(tracked.far, Math.hypot(p.x - tracked.x0, p.y - tracked.y0)); tracked.lastT = now; if (pressure != null) tracked.pressure = pressure; }

    if (this.mt) {
      const st = this.mt.starts.get(pid);
      if (st && Math.hypot(p.x - st.x, p.y - st.y) > MT_TAP_SLOP) this.mt.moved = true;
      if (this.g?.kind === "pinch") {
        const touches = this.touchPointers();
        const mtPointers = touches.length >= 2 ? touches : (!this.isPenActive() && this.pointers.size >= 2 ? [...this.pointers.entries()] : null);
        if (mtPointers && mtPointers.length === 2) this.updatePinch(mtPointers, now);
      }
      return;
    }

    const g = this.g;
    if (!g) {
      if (type === "touch") return;
      this.lastPointerType = type;
      this.updateHover(p, m);
      return;
    }
    if (g.pointerId != null && m.pointerId != null && g.pointerId !== pid) return;
    if (g.cancelled) return;
    g.last = p;
    if (this.downAt) g.maxMove = Math.max(g.maxMove ?? 0, Math.hypot(p.x - this.downAt.p.x, p.y - this.downAt.p.y));
    const w = this.toWorld(p);
    switch (g.kind) {
      case "pan": {
        const t = now;
        if (g.prev && t > g.prev.t) {
          const dt = (t - g.prev.t) / 1000;
          if (dt > 0 && dt < 0.25) {
            const ivx = (p.x - g.prev.x) / dt, ivy = (p.y - g.prev.y) / dt;
            g.vx = g.vx === undefined ? ivx : g.vx * 0.4 + ivx * 0.6;
            g.vy = g.vy === undefined ? ivy : g.vy * 0.4 + ivy * 0.6;
          }
        }
        g.prev = { x: p.x, y: p.y, t };
        this.view = { ...g.view, x: g.view.x + (p.x - g.start.x) / this.view.scale, y: g.view.y + (p.y - g.start.y) / this.view.scale };
        return this.changed();
      }
      case "marquee": return this.dragSelect(g, p, w, m);
      case "move": return this.moveSel(g, p, w, m);
      case "resize": return g.soloText ? this.resizeSoloText(g, w) : g.solo ? this.resizeRotated(g, w, m) : this.resizeSel(g, w, m);
      case "rotate": return this.rotateSel(g, w, m);
      case "point": return this.movePoint(g, w, m);
      case "create": return this.dragCreate(g, w, m);
      case "poly": {
        const el = g.el;
        el.points[el.points.length - 1] = [w.x - el.x, w.y - el.y];
        const snap = this.snapAt(w, el.startBinding?.elementId, m, el.elbowed, { lineId: el.id, endIndex: -1 });
        el.endBinding = snap?.binding ?? null;
        this.setSnapPreview(snap);
        return this.livePut(el);
      }
      case "erase": { const from = this.toWorld(g.lastE ?? p); g.lastE = p; this.eraseAt(from, w); return; }
      case "laser": this.laser.push({ x: w.x, y: w.y, t: now }); return this.changed();
    }
  }

  pointerUp(p, m = {}) {
    const now = this.clock();
    const pid = m.pointerId ?? 0;
    const tracked = this.pointers.get(pid);
    const type = m.pointerType ?? tracked?.type ?? this.lastPointerType;
    if (type === "touch" && this.isPenActive()) { this.pointers.delete(pid); return; }
    if (type === "pen") this.lastPenUpAt = now;
    this.pointers.delete(pid);

    if (this.mt) {
      const st = this.mt.starts.get(pid);
      if (st && Math.hypot(p.x - st.x, p.y - st.y) > MT_TAP_SLOP) this.mt.moved = true;
      const remList = [...this.pointers.entries()];
      if (remList.length === 2) {
        // Re-anchor pinch to the remaining 2 pointers (e.g. after a 3rd finger lifts) so there is no view jump.
        this.beginPinch(remList, now);
      } else if (remList.length === 1 && this.g?.kind === "pinch") {
        this.g.kind = "pinch-tail";
      } else if (remList.length === 0) {
        const mt = this.mt, g = this.g;
        this.mt = null; this.g = null; this.guides = []; this.clearSnapPreview();
        if (!mt.moved && (now - mt.t0) < MT_TAP_MS) {
          if (!this.readOnly && mt.maxFingers === 2) this.undo();
          else if (!this.readOnly && mt.maxFingers === 3) this.redo();
        } else if (g && (g.kind === "pinch" || g.kind === "pinch-tail")) {
          if (g.prevT != null && (now - g.prevT) <= 80 && Math.hypot(g.vx ?? 0, g.vy ?? 0) > 120) this.flingCamera(g.vx, g.vy);
        }
        this.changed();
      }
      return;
    }

    const g = this.g; if (!g || g.kind === "poly") return;   // a click-by-click line keeps going
    if (g.pointerId != null && m.pointerId != null && g.pointerId !== pid) return;
    if (g.cancelled) return this.cancelGesture();
    const tapped = g.tap && this.isTap(p) ? this.doc.get(g.tap) : null;   // the empty middle of a shape: a tap selects it
    if (tapped) this.pick(tapped, g.shift);
    this.g = null; this.guides = []; this.clearSnapPreview();
    this.finishSingleGesture(g, p, m);
    if (g.link && typeof this.onOpenLink === "function" && Math.max(g.maxMove ?? 0, Math.hypot(p.x - this.downAt.p.x, p.y - this.downAt.p.y)) < this.dragSlop(type)) {
      const now = this.elementLinkAt(p);   // the board may have changed under the press: open only what is still there
      if (now && now.el.id === g.link.el.id && now.url === g.link.url) this.onOpenLink(now.url, now.el, null);
    }
  }

  pointerCancel(p, m = {}) {
    const now = this.clock();
    const pid = m.pointerId ?? 0;
    const tracked = this.pointers.get(pid);
    const type = m.pointerType ?? tracked?.type ?? this.lastPointerType;
    if (type === "touch" && this.isPenActive()) { this.pointers.delete(pid); return; }
    if (type === "pen") this.lastPenUpAt = now;
    this.pointers.delete(pid);

    if (this.mt) {
      const remList = [...this.pointers.entries()];
      if (remList.length === 0) { this.mt = null; this.g = null; this.guides = []; this.clearSnapPreview(); this.changed(); }
      else if (remList.length === 2) { this.beginPinch(remList, now); }
      else if (remList.length === 1 && this.g?.kind === "pinch") { this.g.kind = "pinch-tail"; }
      return;
    }
    if (this.g && (this.g.pointerId == null || m.pointerId == null || this.g.pointerId === pid)) this.cancelGesture();
  }

  finishSingleGesture(g, p, m = {}) {
    switch (g.kind) {
      case "move": {
        if (!g.moved || !this.sel.size) return this.changed();
        const dirty = new Map();
        const movedIds = new Set(g.orig?.keys() ?? []);
        for (const id of movedIds) {
          const e = this.doc.get(id);
          if (e) dirty.set(id, clone(e));
        }
        // Auto-parent elements dropped inside or dragged out of a container.
        for (const id of this.sel) {
          const cur = dirty.get(id);
          if (!cur || isLabel(cur)) continue;
          if (cur.frameId && movedIds.has(cur.frameId)) continue;
          const host = findContainingFrame(this.doc, cur);
          const nextFrameId = host ? host.id : null;
          if ((cur.frameId ?? null) !== nextFrameId) {
            cur.frameId = nextFrameId;
            const label = (isShape(cur) || isLinear(cur)) && this.doc.labelOf(cur);
            if (label && this.doc.editable(label)) {
              if (!g.before.has(label.id)) g.before.set(label.id, clone(label));
              const lc = dirty.get(label.id) ?? clone(label);
              lc.frameId = nextFrameId;
              dirty.set(label.id, lc);
            }
          }
        }
        return this.commitGesture(g.before, dirty);
      }
      case "resize": case "point": case "rotate": {
        if (!this.sel.size) return this.changed();
        /** @type {[string, any][]} */
        const entries = [...g.orig.keys()].map(id => /** @type {[string, any]} */ ([id, clone(this.doc.get(id))])).filter(([, e]) => e);
        const dirty = new Map(entries);
        if (g.kind === "point") this.linkBound(dirty.values().next().value, g.before, dirty);
        return this.commitGesture(g.before, dirty);
      }
      case "create": return this.finishCreate(g, p);
      case "erase": return this.finishErase();
      case "laser": return;
      case "marquee": this.region = null; return this.changed();
      case "pan": {
        if (g.prev && this.clock() - g.prev.t <= 80 && Math.hypot(g.vx ?? 0, g.vy ?? 0) > 120) this.flingCamera(g.vx, g.vy);
        return this.changed();
      }
      default: return this.changed();
    }
  }

  /** Cancel any in-flight camera animation or pan inertia. */
  cancelCamera() { this.camAnim = null; this.camVel = null; }

  /** Whether a camera animation or inertia fling is currently active. */
  hasCameraMotion() { return !!(this.camAnim || this.camVel); }

  /** Smoothly animate `this.view` to `target` ({ x, y, scale }) over `durationMs`. Pure & deterministic via `stepCamera(dtMs)`. */
  animateViewTo(target, { durationMs = 220 } = {}) {
    const scale = Math.max(0.1, Math.min(8, Number.isFinite(target?.scale) ? target.scale : this.view.scale));
    const x = Number.isFinite(target?.x) ? target.x : this.view.x;
    const y = Number.isFinite(target?.y) ? target.y : this.view.y;
    this.camVel = null;
    if (!(durationMs > 0)) { this.camAnim = null; this.view = { x, y, scale }; return this.changed(); }
    this.camAnim = { from: { ...this.view }, to: { x, y, scale }, elapsed: 0, duration: durationMs };
    this.changed();
  }

  /** Start pan inertia with screen-space velocity `(vx, vy)` px/s. */
  flingCamera(vx, vy) {
    this.camAnim = null;
    if (!Number.isFinite(vx) || !Number.isFinite(vy) || Math.hypot(vx, vy) < 8) { this.camVel = null; return; }
    this.camVel = { vx, vy };
  }

  /** Advance active camera animation or inertia by `dtMs`. Returns `true` if another frame is needed. */
  stepCamera(dtMs) {
    if (!(dtMs > 0)) return !!(this.camAnim || this.camVel);
    if (this.camAnim) {
      const a = this.camAnim;
      a.elapsed += dtMs;
      const t = Math.min(1, a.elapsed / a.duration);
      if (t >= 1) {
        this.view = { ...a.to };
        this.camAnim = null;
      } else {
        const e = 1 - (1 - t) ** 3;   // cubic ease-out
        const scale = a.from.scale * (a.to.scale / a.from.scale) ** e;
        this.view = {
          x: a.from.x + (a.to.x - a.from.x) * e,
          y: a.from.y + (a.to.y - a.from.y) * e,
          scale,
        };
      }
      this.changed();
      return !!this.camAnim;
    }
    if (this.camVel) {
      const dt = Math.min(dtMs, 100) / 1000;
      const decay = Math.exp(-Math.min(dtMs, 100) / 180);
      this.view = {
        ...this.view,
        x: this.view.x + (this.camVel.vx * dt) / this.view.scale,
        y: this.view.y + (this.camVel.vy * dt) / this.view.scale,
      };
      this.camVel.vx *= decay;
      this.camVel.vy *= decay;
      if (Math.hypot(this.camVel.vx, this.camVel.vy) < 8) this.camVel = null;
      this.changed();
      return !!this.camVel;
    }
    return false;
  }

  wheel(delta, p, m = {}) {
    this.cancelCamera();
    if (m.ctrl || m.cmd) {
      const f = Math.exp(-delta.y * 0.01);
      return this.zoomAt(this.view.scale * f, p);
    }
    this.view = { ...this.view, x: this.view.x - delta.x / this.view.scale, y: this.view.y - delta.y / this.view.scale };
    this.changed();
  }

  zoomAt(next, p = { x: this.size.w / 2, y: this.size.h / 2 }) {
    this.cancelCamera();
    next = Math.max(0.1, Math.min(8, next));
    const w = this.toWorld(p);
    this.view = { scale: next, x: p.x / next - w.x, y: p.y / next - w.y };
    this.changed();
  }

  clearSnapPreview() {
    if (!this.snapPreview && !this.hint && !this.hintKey) return false;
    this.snapPreview = null;
    this.hint = null;
    this.hintKey = "";
    return true;
  }

  pruneSnapPreview() {
    if (this.snapPreview && !this.doc.get(this.snapPreview.targetId)) this.clearSnapPreview();
  }

  setSnapPreview(snap) {
    const atKey = snap?.at ? `${Math.round(snap.at[0] * 4)},${Math.round(snap.at[1] * 4)}` : "";
    const hk = snap ? `${snap.targetId}|${snap.side ?? ""}|${atKey}|${snap.lineId ?? ""}|${snap.endIndex ?? ""}` : "";
    if (hk === (this.hintKey ?? "") && !!snap === !!this.snapPreview) return false;
    this.hintKey = hk;
    this.hint = snap?.binding ?? null;
    this.snapPreview = snap ?? null;
    return true;
  }

  updateHover(p, m = {}) {
    this.pointer = p;
    const w = this.toWorld(p), linking = this.tool === "arrow" || this.tool === "line";
    // With the arrow or line tool: the shape an arrow started here would attach to, and its connection point.
    const snap = linking ? this.snapAt(w, null, m, this.tool === "arrow" && this.style.elbowed) : null;
    if (this.setSnapPreview(snap)) this.changed();
    const hit = this.tool === "select" ? hitTest(this.doc, w, this.tol()) : null;
    const id = hit?.id ?? null;
    this.hoverGrabs = this.isSolidAt(hit, w);
    if (id !== this.hover) { this.hover = id; this.changed(); }
    // The cursor depends on what's under the pointer (handles, elements): the adapter asks cursor() on change.
    const c = this.cursor();
    if (c !== this.lastCursor) { this.lastCursor = c; this.changed(); }
  }

  // Resolve binding + lightweight snap preview at world point `w`: perimeter snap (with cardinal/corner magnet),
  // else the bindable target under it (aimed at the other end), else null. ⌘/Ctrl held: null.
  snapAt(w, except = null, m = {}, elbowed = false, ref = null) {
    if (this.markup || m.cmd || m.ctrl) return null;
    const pointerType = m.pointerType ?? this.g?.pointerType ?? this.lastPointerType;
    const scale = this.slopScale(pointerType);
    const inv = scale / this.view.scale;
    const hit = resolveBindingAt(this.doc, w, {
      tol: PORT_SNAP * inv,
      portTol: PORT_MAGNET * inv,
      cornerTol: CORNER_MAGNET * inv,
      pad: BIND_PAD * inv,
      except,
    });
    if (!hit) return null;
    return {
      targetId: hit.el.id,
      side: hit.side,
      at: hit.at,
      fixedPoint: hit.fixedPoint,
      snapped: hit.snapped,
      binding: hit.binding,
      elbowed: !!elbowed,
      ...(ref ? { lineId: ref.lineId, endIndex: ref.endIndex } : {}),
    };
  }

  // What an arrow end at world point w attaches to: a connection point near it (pinned there),
  // else the shape under it (aimed at the other end), else nothing. ⌘ held: nothing.
  bindingAt(w, except, m = {}, elbowed = false) {
    return this.snapAt(w, except, m, elbowed)?.binding ?? null;
  }

  // The pointer's cursor, by tool and what's under it (adapters map the names to their own):
  // default, crosshair, pointer, move, grab, grabbing, text, ns-resize, ew-resize, nwse-resize, nesw-resize.
  cursor() {
    const g = this.g;
    if (g?.kind === "pan" || g?.kind === "pinch" || g?.kind === "pinch-tail") return "grabbing";
    if (g?.kind === "rotate") return "grabbing";
    if (g?.kind === "move" || g?.kind === "point") return g.kind === "point" ? "pointer" : "move";
    if (g?.kind === "resize") return RESIZE_CURSOR[g.h.dir] ?? "default";
    if (g?.kind === "create" || g?.kind === "poly") return this.snapPreview || this.hint || this.endHint() ? "pointer" : "crosshair";
    if (this.readOnly && this.pointer && this.elementLinkAt(this.pointer)) return "pointer";   // viewers: a linked element opens on click
    if (this.readOnly || this.tool === "hand") return "grab";
    if (this.tool === "text") return "text";
    if (this.tool === "arrow" || this.tool === "line") return this.snapPreview || this.hint ? "pointer" : "crosshair";
    if (this.tool !== "select") return "crosshair";
    const p = this.pointer; if (!p) return "default";
    const h = this.handleAt(p);
    if (h) return h.kind === "rotate" ? "grab" : h.kind === "resize" ? RESIZE_CURSOR[h.dir] : "pointer";
    if (this.linkCardAt(p, { badgeOnly: true })) return "pointer";
    // Over the empty middle of an unfilled shape a drag selects, unless the shape is selected already.
    return this.hover && (this.hoverGrabs || this.sel.has(this.hover)) && this.doc.editable(this.doc.get(this.hover) ?? {}) ? "move" : "default";
  }
  // The binding the arrow being drawn or dragged would end with (shown while dragging).
  endHint() {
    const g = this.g;
    if (g?.kind === "create" && (g.el.type === "arrow" || g.el.type === "line")) return this.doc.get(g.el.id)?.endBinding ?? null;
    if (g?.kind === "poly") return this.doc.get(g.el.id)?.endBinding ?? null;
    if (g?.kind === "point") { const el = this.doc.get(g.orig.keys().next().value); return el && (g.h.i === 0 ? el.startBinding : g.h.i === el.points.length - 1 ? el.endBinding : null); }
    return null;
  }

  // Put a working copy into the board without history (live drag), and tell the store.
  livePut(...els) {
    const out = els.map(e => { const c = clone(e); c.version = (this.doc.getAny(e.id)?.version ?? 0) + 1; return c; });
    this.doc.apply({ elements: out }, { force: true });
    this.onOp({ elements: out, transient: true });
    this.changed();
  }

  commitGesture(before, dirty) {
    for (const [id, el] of dirty) { if (isLinear(el) || isShape(el)) normalize(el); }
    // dirty copies are fresh; bump them past the live versions
    for (const el of dirty.values()) el.version = this.doc.getAny(el.id)?.version ?? el.version;
    this.commit(before, dirty);
  }

  // Expand a set of element ids to include all editable bound labels and (transitively)
  // editable children + bound labels of any editable containers, deduplicated.
  expandMoveIds(seedIds) {
    /** @type {Set<string>} */
    const ids = new Set();
    /** @type {any[]} */
    const queue = [];
    for (const id of seedIds) {
      if (ids.has(id)) continue;
      const el = this.doc.get(id);
      if (!el || !this.doc.editable(el)) continue;
      ids.add(id);
      queue.push(el);
    }
    while (queue.length) {
      const el = queue.shift();
      if (isShape(el) || isLinear(el)) {
        const l = this.doc.labelOf(el);
        if (l && !ids.has(l.id) && this.doc.editable(l)) {
          ids.add(l.id);
        }
      }
      if (isContainer(el)) {
        for (const child of childrenOfContainer(this.doc, el.id)) {
          if (!ids.has(child.id) && this.doc.editable(child)) {
            ids.add(child.id);
            queue.push(child);
          }
        }
      }
    }
    return ids;
  }

  moveSel(g, p, w, m) {
    if (!g.moved && Math.hypot(p.x - g.p.x, p.y - g.p.y) < this.dragSlop(g.pointerType ?? m.pointerType)) return;
    if (!g.moved) {
      g.moved = true;
      // Alt-drag leaves copies behind (the originals move).
      if (g.alt) this.duplicateInPlace();
      const ids = this.expandMoveIds(this.sel);
      g.extra = [...ids].filter(id => !this.sel.has(id));
      /** @type {[string, any][]} */
      const origEntries = [...ids].map(id => /** @type {[string, any]} */ ([id, clone(this.doc.get(id))])).filter(([, e]) => e);
      g.orig = new Map(origEntries);
      g.before = new Map([...g.orig].map(([id, e]) => [id, clone(e)]));
      g.box = unionBox([...g.orig.values()].filter(e => !isLabel(e)).map(e => bounds(e, this.doc)));
    }
    let dx = w.x - g.start.x, dy = w.y - g.start.y;
    if (m.shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    ({ dx, dy } = this.snapMove(g.box, dx, dy, new Set(g.orig.keys())));
    const els = [];
    for (const [, o] of g.orig) { const c = clone(o); c.x = o.x + dx; c.y = o.y + dy; els.push(c); }
    this.livePut(...els);
  }

  resizeSel(g, w, m) {
    const b = g.box, d = g.h.dir;
    let x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h;
    // Move the grabbed edges by how far the pointer moved, not to the pointer.
    const at = this.snapPoint({ x: w.x - g.start.x, y: w.y - g.start.y });
    if (d.includes("w")) x0 += at.x; if (d.includes("e")) x1 += at.x;
    if (d.includes("n")) y0 += at.y; if (d.includes("s")) y1 += at.y;
    if (this.keepAspect(m) && b.w && b.h) {   // keep proportions
      const r = b.w / b.h, nw = x1 - x0, nh = y1 - y0;
      if (d === "e" || d === "w") y1 = y0 + Math.abs(nw) / r;
      if (d === "n" || d === "s") x1 = x0 + Math.abs(nh) * r;
      if (d.length === 2) { if (Math.abs(nw / r) > Math.abs(nh)) { const h = nw / r * Math.sign(nh || 1) * Math.sign(nw || 1); if (d.includes("n")) y0 = y1 - Math.abs(h) * Math.sign(nh || 1); else y1 = y0 + Math.abs(h) * Math.sign(nh || 1); } else { const ww = Math.abs(nh * r) * Math.sign(nw || 1); if (d.includes("w")) x0 = x1 - ww; else x1 = x0 + ww; } }
    }
    const to = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.max(1, Math.abs(x1 - x0)), h: Math.max(1, Math.abs(y1 - y0)) };
    const els = [];
    for (const [, o] of g.orig) {
      const c = clone(o); mapIntoBox(c, o, b, to);
      // A shape never gets shorter than its wrapped label (it grows as it narrows).
      const l = isShape(c) && this.doc.labelOf(c); if (l) this.fitHost(c, l, "left");
      els.push(c);
    }
    this.livePut(...els);
  }

  // Turn the selection about its center; shift snaps the angle to 15°.
  rotateSel(g, w, m) {
    let da = Math.atan2(w.y - g.c.y, w.x - g.c.x) - g.a0;
    if (m.shift) {
      const base = g.solo && !isLinear(g.solo) ? g.solo.angle || 0 : 0;
      da = Math.round((base + da) / ROT_SNAP) * ROT_SNAP - base;
    }
    const els = [];
    for (const [, o] of g.orig) {
      const c = clone(o);
      if (isLabel(o)) { const host = g.orig.get(o.containerId); c.angle = host ? normAngle((host.angle || 0) + da) : o.angle; }
      else rotateAbout(c, o, g.c, da);
      els.push(c);
    }
    this.livePut(...els);
  }

  // Shift keeps proportions; for media (photos, screenshots, videos) it's the other way round, as in Excalidraw.
  keepAspect(m) {
    const els = this.selected().filter(e => !isLabel(e));
    const media = els.length > 0 && els.every(e => e.type === "image" || e.type === "video");
    return !!m.shift !== media;
  }

  // Resize a single standalone text box horizontally (w/e): sets autoResize: false,
  // keeps fontSize, rewraps text, updates height to wrapped lines, and keeps the opposite edge fixed.
  resizeSoloText(g, w) {
    const o = g.soloText, orig = g.orig.get(o.id), b = bbox(orig), a = angleOf(orig), d = g.h.dir;
    const p = toLocal(orig, w), s = toLocal(orig, g.start);
    const dx = p.x - s.x;
    const minW = Math.max(20, orig.fontSize || 16);
    let x0 = b.x, x1 = b.x + b.w;
    if (d === "e") x1 += dx;
    else if (d === "w") x0 += dx;
    const newW = Math.max(minW, x1 - x0);
    const newX0 = d === "w" ? x1 - newW : x0;
    const ts = nativeTextStyleOf(orig);
    const lh = orig.lineHeight ?? 1.25;
    const lines = wrapLines(orig.text, newW, orig.fontSize, orig.fontFamily, ts);
    const newH = Math.max(1, lines.length) * orig.fontSize * lh;
    const c0 = center(b);
    const localCenter = { x: newX0 + newW / 2, y: b.y + newH / 2 };
    const worldCenter = a ? rotate(localCenter, c0, a) : localCenter;
    const el = clone(orig);
    el.autoResize = false;
    el.width = newW;
    el.height = newH;
    el.x = worldCenter.x - newW / 2;
    el.y = worldCenter.y - newH / 2;
    this.livePut(el);
  }

  // Resize one rotated shape in its own frame, keeping the opposite handle fixed on screen.
  resizeRotated(g, w, m) {
    const o = g.solo, orig = g.orig.get(o.id), b = bbox(orig), a = angleOf(orig), d = g.h.dir;
    const p = toLocal(orig, w), s = toLocal(orig, g.start);
    let x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h;
    const dx = p.x - s.x, dy = p.y - s.y;
    if (d.includes("w")) x0 += dx; if (d.includes("e")) x1 += dx;
    if (d.includes("n")) y0 += dy; if (d.includes("s")) y1 += dy;
    if (this.keepAspect(m) && b.w && b.h && d.length === 1) {
      const r = b.w / b.h;
      if (d === "e" || d === "w") y1 = y0 + Math.abs(x1 - x0) / r; else x1 = x0 + Math.abs(y1 - y0) * r;
    }
    if (this.keepAspect(m) && b.w && b.h && d.length === 2) {
      const r = b.w / b.h, nw = Math.abs(x1 - x0), nh = Math.abs(y1 - y0);
      if (nw / r > nh) { const h = nw / r; if (d.includes("n")) y0 = y1 - h; else y1 = y0 + h; } else { const ww = nh * r; if (d.includes("w")) x0 = x1 - ww; else x1 = x0 + ww; }
    }
    const nb = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.max(1, Math.abs(x1 - x0)), h: Math.max(1, Math.abs(y1 - y0)) };
    // Never narrower than the label's longest word: the dragged side stops there.
    const lab = isShape(orig) && this.doc.labelOf(orig), minW = lab?.text ? labelHostWidth(lab, orig.type) : 0;
    if (nb.w < minW) { if (d.includes("w") && x0 <= x1) nb.x = x1 - minW; else if (d.includes("e") && x1 < x0) nb.x = x0 - minW; nb.w = minW; }
    // The new box's center, from the old frame back to the scene.
    const c = rotate({ x: nb.x + nb.w / 2, y: nb.y + nb.h / 2 }, center(b), a);
    const el = clone(orig);
    el.width = nb.w; el.height = nb.h; el.x = c.x - nb.w / 2; el.y = c.y - nb.h / 2;
    const l = isShape(el) && this.doc.labelOf(el);
    if (l) {
      if (!l.customData?.fixedFontSize && l.text) {
        const l2 = clone(l);
        const ts = nativeTextStyleOf(l2);
        const lh = l2.lineHeight ?? 1.25;
        l2.fontSize = fitLabelFontSize(l2.text, el, { fontFamily: l2.fontFamily, lineHeight: lh, min: 16, max: 44, style: ts });
        const sz = textSize(l2.text, l2.fontSize, lh, l2.fontFamily, ts);
        l2.width = sz.w; l2.height = sz.h;
        this.fitHost(el, l2);
        this.livePut(el, l2);
        return;
      }
      this.fitHost(el, l);
    }
    this.livePut(el);
  }

  rotateBy(deg) {
    const els = this.selected().filter(e => !isLabel(e) && this.doc.editable(e)); if (!els.length) return;
    const c = this.selCenter(), da = deg * Math.PI / 180;
    this.transact(tx => {
      for (const e of els) {
        rotateAbout(tx.get(e.id), clone(e), c, da);
        const l = isShape(e) && this.doc.labelOf(e); if (l) tx.get(l.id).angle = tx.get(e.id).angle;
      }
    });
  }
  resetRotation() {
    const els = this.selected().filter(e => !isLinear(e) && angleOf(e)); if (!els.length) return;
    this.transact(tx => { for (const e of els) { tx.get(e.id).angle = 0; const l = isShape(e) && this.doc.labelOf(e); if (l) tx.get(l.id).angle = 0; } });
  }

  // Grow a shape until its label fits: wide enough for its longest word (from its center, or
  // keeping its left edge when keep is "left"), then down for its wrapped lines (as Excalidraw does).
  fitHost(host, label, keep = "center") {
    if (!label?.text) return;
    const minW = labelHostWidth(label, host.type), w = Math.abs(host.width);
    if (w < minW) { const s = Math.sign(host.width) || 1; if (keep === "center") host.x -= s * (minW - w) / 2; host.width = s * minW; }
    const need = labelHostHeight(label, host);
    if (Math.abs(host.height) < need) host.height = need;
  }

  movePoint(g, w, m = {}) {
    const o = g.orig.values().next().value, c = clone(o), at = this.snapPoint(w);
    c.points[g.h.i] = [at.x - o.x, at.y - o.y];
    // An end binds as it moves (to a connection point or a shape), so what you see is what you get on release.
    if (g.h.i === 0) {
      const snap = this.snapAt(w, c.endBinding?.elementId, m, c.elbowed, { lineId: c.id, endIndex: 0 });
      c.startBinding = snap?.binding ?? null;
      this.setSnapPreview(snap);
    } else if (g.h.i === c.points.length - 1) {
      const snap = this.snapAt(w, c.startBinding?.elementId, m, c.elbowed, { lineId: c.id, endIndex: -1 });
      c.endBinding = snap?.binding ?? null;
      this.setSnapPreview(snap);
    } else {
      this.clearSnapPreview();
    }
    this.livePut(c);
  }



  dragCreate(g, w, m) {
    const el = g.el, at = this.snapPoint(w);
    if (isShape(el) || el.type === "frame") {
      el.width = at.x - g.start.x; el.height = at.y - g.start.y;
      if (m.shift) { const s = Math.max(Math.abs(el.width), Math.abs(el.height)); el.width = Math.sign(el.width || 1) * s; el.height = Math.sign(el.height || 1) * s; }
    } else if (el.type === "freedraw") {
      const last = el.points[el.points.length - 1], q = [w.x - el.x, w.y - el.y];
      if (Math.hypot(q[0] - last[0], q[1] - last[1]) * this.view.scale < 1.5) return;
      el.points.push(q);
      const hasPressure = typeof m.pressure === "number" && Number.isFinite(m.pressure);
      const trackPressure = g.pointerType === "pen" || m.pointerType === "pen" || (Array.isArray(el.pressures) && el.pressures.length > 0) || (hasPressure && m.pressure !== 0.5 && m.pressure !== 0);
      if (trackPressure && hasPressure) {
        if (!Array.isArray(el.pressures)) el.pressures = [];
        while (el.pressures.length < el.points.length - 1) el.pressures.push(el.pressures[el.pressures.length - 1] ?? 0.5);
        el.pressures.push(clampPressure(m.pressure));
      } else if (Array.isArray(el.pressures) && el.pressures.length > 0) {
        el.pressures.push(el.pressures[el.pressures.length - 1]);
      }
    } else {
      let q = [at.x - el.x, at.y - el.y];
      if (m.shift) { const a = Math.round(Math.atan2(q[1], q[0]) / (Math.PI / 12)) * (Math.PI / 12), r = Math.hypot(q[0], q[1]); q = [Math.cos(a) * r, Math.sin(a) * r]; }
      el.points[el.points.length - 1] = q;
      // Bind as it's drawn: the end snaps to the shape (or connection point) under it now, not on release.
      const snap = this.snapAt({ x: el.x + q[0], y: el.y + q[1] }, el.startBinding?.elementId, m, el.elbowed, { lineId: el.id, endIndex: -1 });
      el.endBinding = snap?.binding ?? null;
      this.setSnapPreview(snap);
    }
    this.livePut(el);
  }

  finishCreate(g, p) {
    const el = g.el;
    const dragged = Math.hypot(p.x - g.p.x, p.y - g.p.y) >= DRAG_SLOP * this.slopScale(g.pointerType);
    if (isShape(el) || el.type === "frame") {
      if (!dragged || (Math.abs(el.width) < 4 && Math.abs(el.height) < 4)) {   // a click: default size
        const d = el.type === "frame" ? [320, 240] : [140, 80];
        el.width = d[0]; el.height = d[1]; el.x -= d[0] / 2; el.y -= d[1] / 2;
      }
    } else if (el.type === "arrow" || el.type === "line") {
      if (!dragged) {   // a click: keep adding points until double-click / Enter
        this.g = { kind: "poly", el, before: g.before };
        el.points[1] = [0, 0];
        return this.changed();
      }
    } else if (el.type === "freedraw" && el.points.length < 2) {
      el.points.push([0.5, 0.5]);
      if (Array.isArray(el.pressures) && el.pressures.length === 1) el.pressures.push(el.pressures[0]);
    }
    this.endCreate(el, g.before);
  }



  finishPoly() {
    const g = this.g; if (!g || g.kind !== "poly") return;
    this.g = null;
    this.clearSnapPreview();
    const el = g.el;
    // Drop the trailing rubber-band point and any zero-length tail.
    while (el.points.length > 2 && dist(el.points[el.points.length - 1], el.points[el.points.length - 2]) < 4) el.points.pop();
    if (el.points.length < 2 || dist(el.points[0], el.points[el.points.length - 1]) < 4 && el.points.length === 2) {
      const dead = { ...clone(el), isDeleted: true }; this.livePut(dead); return this.changed();
    }
    const end = el.points[el.points.length - 1];   // the double-click's first click made a bend here: bind the end again
    el.endBinding = this.bindingAt({ x: el.x + end[0], y: el.y + end[1] }, el.startBinding?.elementId, {}, el.elbowed);
    this.endCreate(el, g.before);
  }

  // A dragged arrow end changed shapes: the shapes' boundElements follow (Excalidraw keeps both sides).
  linkBound(el, before, dirty) {
    if (!el) return;
    const now = new Set([el.startBinding?.elementId, el.endBinding?.elementId].filter(Boolean));
    for (const s of this.doc.live()) {
      const has = (s.boundElements ?? []).some(x => x.id === el.id && x.type === "arrow");
      if (has === now.has(s.id) || isLinear(s) || isLabel(s)) continue;
      if (!before.has(s.id)) before.set(s.id, clone(s));
      const c = clone(s);
      c.boundElements = has ? c.boundElements.filter(x => x.id !== el.id) : [...(c.boundElements ?? []), { id: el.id, type: "arrow" }];
      dirty.set(s.id, c);
    }
  }

  endCreate(el, before) {
    normalize(el);
    const dirty = new Map([[el.id, clone(el)]]);
    // Bound shapes learn about the arrow (Excalidraw's boundElements).
    for (const b of [el.startBinding, el.endBinding]) {
      const t = b && this.doc.get(b.elementId); if (!t) continue;
      if (!before.has(t.id)) before.set(t.id, clone(t));
      const c = dirty.get(t.id) ?? clone(t);
      c.boundElements = (c.boundElements ?? []).filter(x => x.id !== el.id).concat([{ id: el.id, type: "arrow" }]);
      dirty.set(t.id, c);
    }
    this.commitGesture(before, dirty);
    if (this.markup) return;
    this.select([el.id]);
    if (!this.toolLock && el.type !== "freedraw") this.tool = "select";
  }

  eraseAt(from, to) {
    for (const el of this.doc.visible()) {
      if (this.markup && el.customData?.markup !== true) continue;
      if (this.erasing.has(el.id) || isLabel(el) || !this.doc.editable(el)) continue;
      let hit = hits(this.doc, el, to, this.tol() * 1.5);
      if (!hit && isLinear(el)) { const pts = drawnPoints(this.doc, el); for (let i = 1; i < pts.length && !hit; i++) hit = segmentsIntersect([from.x, from.y], [to.x, to.y], pts[i - 1], pts[i]); }
      if (hit) this.erasing.add(el.id);
    }
    this.changed();
  }

  finishErase() {
    const ids = [...this.erasing]; this.erasing.clear();
    if (ids.length) this.deleteIds(ids);
    this.changed();
  }

  // ── snapping ───────────────────────────────────────────────────────────

  get grid() { return this.doc.appState.herdr.grid ?? 0; }
  get snapOn() { return this.doc.appState.herdr.snap !== false; }

  snapPoint(w) {
    if (!this.grid) return w;
    const g = this.grid; return { x: Math.round(w.x / g) * g, y: Math.round(w.y / g) * g };
  }

  // Snap a moving box to the grid, or to other elements' edges and centers (with smart guides).
  snapMove(box, dx, dy, skip) {
    this.guides = [];
    if (!box) return { dx, dy };
    if (this.grid) { const g = this.grid; return { dx: Math.round((box.x + dx) / g) * g - box.x, dy: Math.round((box.y + dy) / g) * g - box.y }; }
    if (!this.snapOn) return { dx, dy };
    const tol = (SNAP * this.slopScale()) / this.view.scale;
    const movingBox = { x: box.x + dx, y: box.y + dy, w: box.w, h: box.h };
    const staticBoxes = [];
    for (const el of this.doc.visible()) {
      if (skip.has(el.id) || isLabel(el)) continue;
      staticBoxes.push(bounds(el, this.doc));
    }
    const res = computeSmartGuides(movingBox, staticBoxes, tol);
    dx += res.dx;
    dy += res.dy;
    this.guides = res.guides.map(g => (
      g.axis === "x"
        ? { ...g, x: g.at, y0: g.from, y1: g.to }
        : { ...g, y: g.at, x0: g.from, x1: g.to }
    ));
    return { dx, dy };
  }

  // ── text ───────────────────────────────────────────────────────────────

  _nextTextStyle() {
    const ts = {};
    if (this.style.bold) ts.weight = 700;
    if (this.style.italic) ts.italic = true;
    if (this.style.underline) ts.underline = true;
    if (this.style.strikethrough) ts.strikethrough = true;
    if (this.style.textColor) ts.color = this.style.textColor;
    return Object.keys(ts).length ? ts : null;
  }

  beginText(target, w) {
    let el, isNew = false;
    if (target && (isShape(target) || isLinear(target)) && target.type !== "freedraw" && target.type !== "frame") {
      el = this.doc.labelOf(target);
      if (!el) {
        isNew = true;
        const c = center(bbox(target));
        const ts = this._nextTextStyle();
        el = this.newEl("text", {
          x: c.x, y: c.y, containerId: target.id,
          textAlign: this.style.textAlign ?? "center",
          verticalAlign: this.style.verticalAlign ?? "middle",
          strokeColor: target.strokeColor,
          fontSize: this.style.fontSize,
          fontFamily: this.style.fontFamily,
          lineHeight: this.style.lineHeight ?? 1.25,
          ...(ts ? { customData: { textStyle: ts } } : {}),
        });
      }
    } else if (target?.type === "frame") {
      this.text = { id: target.id, value: target.name ?? "", isNew: false, frame: true }; this.select([target.id]); return this.changed();
    } else if (target?.type === "text") el = target;
    else {
      isNew = true;
      const ts = this._nextTextStyle();
      el = this.newEl("text", {
        x: w.x, y: w.y - this.style.fontSize * 0.6,
        textAlign: this.style.textAlign ?? "left",
        verticalAlign: this.style.verticalAlign ?? "top",
        strokeColor: this.style.strokeColor,
        fontSize: this.style.fontSize,
        fontFamily: this.style.fontFamily,
        lineHeight: this.style.lineHeight ?? 1.25,
        opacity: this.style.opacity,
        ...(ts ? { customData: { textStyle: ts } } : {}),
      });
    }
    this.text = { id: el.id, value: el.text ?? "", isNew, draft: isNew ? el : null };
    if (!this.markup && !this.toolLock) this.tool = "select";
    this.changed();
  }

  // Where the adapter should put its text input (screen px).
  textBox() {
    const t = this.text; if (!t) return null;
    const el = t.draft ?? this.doc.get(t.id); if (!el) return null;
    const host = el.containerId ? this.doc.get(el.containerId) : t.frame ? el : null;
    const s = this.view.scale;
    if (t.frame) {
      const b = bbox(el), a = this.toScreen(b);
      return { x: a.x, y: a.y - 26, w: Math.max(160, b.w * s), h: 24, size: 13, align: "left" };
    }
    const ts = nativeTextStyleOf(el);
    const lh = el.lineHeight ?? 1.25;
    const align = el.textAlign === "left" || el.textAlign === "center" || el.textAlign === "right"
      ? el.textAlign
      : (host ? "center" : "left");
    const verticalAlign = el.verticalAlign === "top" || el.verticalAlign === "middle" || el.verticalAlign === "bottom"
      ? el.verticalAlign
      : (host ? "middle" : "top");
    let b;
    if (host && isLinear(host)) {
      const m = labelAnchor(this.doc, host) ?? [center(bbox(host)).x, center(bbox(host)).y];
      const sz = textSize(t.value || "M", el.fontSize, lh, el.fontFamily, ts);
      const lw = Math.max(160 / s, sz.w + 20 / s);
      const lhBox = Math.max(sz.h, el.fontSize * lh);
      b = { x: m[0] - lw / 2, y: m[1] - lhBox / 2, w: lw, h: lhBox };
    } else if (host) {
      b = labelArea(host);
    } else {
      const w0 = el.autoResize === false
        ? el.width
        : Math.max(200, textSize(t.value || "M", el.fontSize, lh, el.fontFamily, ts).w);
      const h0 = el.autoResize === false ? el.height : el.fontSize * lh;
      b = { x: el.x, y: el.y, w: w0, h: h0 };
    }
    const a = this.toScreen(b);
    const wrappedLines = host && isShape(host)
      ? wrapLines(t.value ?? "", Math.max(el.fontSize, b.w), el.fontSize, el.fontFamily, ts)
      : (!host && el.autoResize === false)
        ? wrapLines(t.value ?? "", Math.max(el.fontSize, b.w), el.fontSize, el.fontFamily, ts)
        : String(t.value ?? "").split("\n");
    const lines = Math.max(1, wrappedLines.length);
    const boxW = Math.max(host && isShape(host) ? 40 : 160, b.w * s);
    const boxH = host && isShape(host)
      ? Math.max(36, b.h * s)
      : Math.max(36, lines * el.fontSize * s * lh + 14);
    const textH = lines * el.fontSize * s * lh;
    let y = a.y;
    let h = boxH;
    if (host && isShape(host)) {
      const contentH = Math.min(boxH, Math.max(36, textH + 10));
      if (verticalAlign === "top") {
        y = a.y;
        h = contentH;
      } else if (verticalAlign === "bottom") {
        y = a.y + boxH - contentH;
        h = contentH;
      } else {
        y = a.y + (boxH - contentH) / 2;
        h = contentH;
      }
    } else if (!host && el.autoResize === false && el.height * s > boxH) {
      const fullH = el.height * s;
      if (verticalAlign === "middle") y = a.y + (fullH - boxH) / 2;
      else if (verticalAlign === "bottom") y = a.y + fullH - boxH;
    }
    const rawColor = (ts.color && ts.color !== "transparent")
      ? ts.color
      : (el.strokeColor && el.strokeColor !== "transparent" ? el.strokeColor : null);
    return {
      x: a.x,
      y,
      w: boxW,
      h,
      size: Math.max(12, el.fontSize * s),
      align,
      verticalAlign,
      lines,
      fontFamily: el.fontFamily,
      font: fontClass(el.fontFamily),
      weight: ts.weight ?? 400,
      italic: ts.italic,
      underline: ts.underline,
      strikethrough: ts.strikethrough,
      lineHeight: lh,
      letterSpacing: ts.letterSpacing ? ts.letterSpacing * s : 0,
      color: rawColor,
    };
  }

  setText(v) { if (this.text) { this.text.value = v; this.changed(); } }

  commitText() {
    const t = this.text; if (!t) return;
    this.text = null;
    const value = t.value.replace(/\s+$/, "");
    if (t.frame) { this.transact(tx => { tx.get(t.id).name = value || null; }); return; }
    if (!value) {
      if (!t.isNew) this.deleteIds([t.id]);
      return this.changed();
    }
    this.transact(tx => {
      const el = t.isNew ? tx.add(t.draft) : tx.get(t.id);
      if (!el) return;
      el.link = linkAfterTextEdit(el, value);
      el.text = el.originalText = value;
      const ts = nativeTextStyleOf(el);
      const lh = el.lineHeight ?? 1.25;
      if (el.containerId) {
        const host = tx.get(el.containerId);
        if (host && t.isNew) host.boundElements = (host.boundElements ?? []).concat([{ id: el.id, type: "text" }]);
        if (host && isShape(host)) {
          if (!el.customData?.fixedFontSize) {
            el.fontSize = fitLabelFontSize(value, host, { fontFamily: el.fontFamily, lineHeight: lh, min: 16, max: 44, style: ts });
          }
          const s = textSize(value, el.fontSize, lh, el.fontFamily, ts); el.width = s.w; el.height = s.h;
          this.fitHost(host, el);
        } else {
          const s = textSize(value, el.fontSize, lh, el.fontFamily, ts); el.width = s.w; el.height = s.h;
        }
      } else if (el.autoResize === false) {
        const lines = wrapLines(value, el.width, el.fontSize, el.fontFamily, ts);
        el.height = Math.max(1, lines.length) * el.fontSize * lh;
      } else {
        const s = textSize(value, el.fontSize, lh, el.fontFamily, ts); el.width = s.w; el.height = s.h;
      }
    });
    if (!this.markup) this.select([this.text?.id ?? (this.doc.get(t.id)?.containerId ?? t.id)]);
  }

  cancelText() { this.text = null; this.changed(); }

  // ── commands (keys, toolbars, panels, agents) ──────────────────────────

  /** Is it a UI artboard that is locked, or on a locked layer? No command changes, copies or removes one, however it is reached. */
  lockedArtboard(el) { return artboardOf(el) !== null && !this.doc.editable(el); }
  /** The selection a command may act on. Says so when a locked artboard leaves nothing. */
  commandable() {
    const all = this.selected(), els = all.filter(el => !this.lockedArtboard(el));
    if (all.length && !els.length) { this.flash = "This artboard is locked"; this.changed(); }
    return els;
  }

  deleteIds(ids) {
    this.transact(tx => {
      for (const id of ids) {
        if (this.lockedArtboard(this.doc.get(id))) { this.flash = "This artboard is locked"; continue; }
        const el = tx.get(id); if (!el) continue;
        el.isDeleted = true;
        if (this.markup) continue; // Leave ordinary labels and bindings untouched.
        if (isShape(el)) { const l = this.doc.labelOf(el); if (l) tx.get(l.id).isDeleted = true; }
        for (const a of this.doc.live()) {
          if (a.startBinding?.elementId === id) tx.get(a.id).startBinding = null;
          if (a.endBinding?.elementId === id) tx.get(a.id).endBinding = null;
          if (isLabel(a) && a.containerId === id) tx.get(a.id).isDeleted = true;
        }
      }
    });
    this.pruneSel(); this.changed();
  }

  // Copies of the selection right where they are (alt-drag), selected instead of the originals.
  duplicateInPlace() { const ids = this.cloneSelection(0, 0, false); this.sel = new Set(this.sel); return ids; }

  cloneSelection(dx, dy, selectCopies = true) {
    const els = this.commandable(); if (!els.length) return [];
    const map = new Map(), groupMap = new Map(), out = [];
    const all = this.withLabelsAndChildren(els);
    for (const el of all) map.set(el.id, newId());
    this.transact(tx => {
      for (const el of all) {
        const c = clone(el); c.id = map.get(el.id); c.x += dx; c.y += dy; c.seed = Math.floor(Math.random() * 2 ** 31); c.version = 0;
        c.groupIds = (c.groupIds ?? []).map(g => { if (!groupMap.has(g)) groupMap.set(g, newId()); return groupMap.get(g); });
        if (c.containerId) c.containerId = map.get(c.containerId) ?? null;
        if (c.frameId) c.frameId = map.get(c.frameId) ?? c.frameId;
        c.boundElements = (c.boundElements ?? []).filter(b => map.has(b.id)).map(b => ({ ...b, id: map.get(b.id) }));
        for (const k of ["startBinding", "endBinding"]) if (c[k]) c[k] = map.has(c[k].elementId) ? { ...c[k], elementId: map.get(c[k].elementId) } : null;
        c.customData = { ...c.customData, z: (c.customData?.z ?? 0) + 0.5 };
        tx.add(c); out.push(c.id);
      }
    });
    if (selectCopies) this.select(els.map(e => map.get(e.id)).filter(id => id && !isLabel(this.doc.get(id))));
    return out;
  }

  // Elements plus bound labels and (transitively) live children of any containers among them.
  withLabelsAndChildren(els) {
    /** @type {any[]} */
    const all = [];
    /** @type {Set<string>} */
    const ids = new Set();
    /** @type {any[]} */
    const queue = [];
    for (const el of els) {
      if (!el || ids.has(el.id)) continue;
      ids.add(el.id);
      all.push(el);
      queue.push(el);
    }
    while (queue.length) {
      const el = queue.shift();
      const l = (isShape(el) || isLinear(el)) && this.doc.labelOf(el);
      if (l && !ids.has(l.id)) { ids.add(l.id); all.push(l); }
      if (isContainer(el)) {
        for (const child of childrenOfContainer(this.doc, el.id)) {
          if (!ids.has(child.id)) { ids.add(child.id); all.push(child); queue.push(child); }
        }
      }
    }
    return all;
  }

  // Elements plus the labels of the shapes and arrows among them (a label goes where its host goes).
  withLabels(els) {
    const all = [...els], ids = new Set(els.map(e => e.id));
    for (const el of els) { const l = (isShape(el) || isLinear(el)) && this.doc.labelOf(el); if (l && !ids.has(l.id)) { all.push(l); ids.add(l.id); } }
    return all;
  }

  cut() {
    const text = this.copy();
    if (text) this.deleteIds(this.expandMoveIds(this.sel));
    return text;
  }

  copy() {
    const els = this.selected(); if (!els.length) return null;
    const payload = toExcalidrawClipboard(this.doc, this.withLabelsAndChildren(els), { now: this.clock() });
    this.clipboard = JSON.stringify(payload);
    return this.clipboard;
  }

  // Image/video blobs by file id ({ id, mimeType, dataURL?, url?, created }). Add-only, outside undo:
  // undoing an insert deletes the element and leaves its file, as Excalidraw does.
  addFiles(files) {
    const op = { files };
    if (this.doc.apply(op).length) this.onOp(op);
  }

  // Put an image on the board, centered at `at` (scene coords), scaled down to fit
  // 60% of the view. `file`: { id, mimeType, dataURL, width, height } (natural px).
  // Returns the new element's id.
  addImage(file, at = this.toWorld({ x: this.size.w / 2, y: this.size.h / 2 })) {
    const { id, mimeType, dataURL } = file;
    const natW = Number.isFinite(+file.width) && +file.width > 0 ? +file.width : 0;
    const natH = Number.isFinite(+file.height) && +file.height > 0 ? +file.height : 0;
    const fileEntry = { id, mimeType, dataURL, created: this.clock(), ...(natW > 0 && natH > 0 ? { width: natW, height: natH } : {}) };
    const files = this.doc.files[id] ? undefined : { [id]: fileEntry };
    let w = Math.max(1, natW || 200), h = Math.max(1, natH || 150);
    const k = Math.min(1, (this.size.w * 0.6) / this.view.scale / w, (this.size.h * 0.6) / this.view.scale / h);
    w *= k; h *= k;
    const el = this.newEl("image", { fileId: id, x: at.x - w / 2, y: at.y - h / 2, width: w, height: h, opacity: 100 });
    this.transact(tx => tx.add(el), { files });
    this.select([el.id]);
    return el.id;
  }

  // Geometry previews can outrank a committed element by version. Carry the
  // authoritative pointer into the preview, its next move and its undo/cancel.
  syncGestureArtboard(el) {
    const g = this.g;
    if (!g?.orig?.has(el.id)) return;
    const pointer = artboardOf(el);
    if (!pointer || el.isDeleted) return;
    for (const copy of [g.orig.get(el.id), g.before.get(el.id), this.doc.get(el.id)]) {
      if (!artboardOf(copy)) continue;
      copy.customData.artboard = clone(pointer);
      copy.fileId = el.fileId;
    }
  }

  // A new AST keeps the poster and all geometry. Never bundle unrelated
  // layout or bound-arrow changes into the single pointer update.
  /** @param {string} id @param {import("./artboard.js").Artboard} artboard */
  setArtboardPointer(id, artboard, replayAst = null) {
    const el = this.doc.get(id);
    if (this.readOnly || el?.type !== "image" || !el.customData?.artboard || !this.doc.editable(el)) return false;
    // Publish the committed geometry, never the intermediate drag position.
    const before = this.g?.orig?.has(id) ? this.g.before.get(id) : el;
    const next = clone(before);
    next.customData.artboard = artboard;
    if (!this.commit(new Map([[id, replayAst ? { replayAst } : clone(before)]]), new Map([[id, next]]), replayAst !== false, undefined, true)) return false;
    if (before !== el) {
      this.syncGestureArtboard(next);
      this.livePut({ ...el, customData: next.customData });
    }
    return true;
  }

  /**
   * Show a freshly rendered poster of AST `astSha256`. It is derived data: no history entry, and refused when the design
   * has moved on or a gesture is open. Its nonce loses every version tie, so a concurrent edit of the same element wins.
   * @param {string} id @param {string} astSha256 @param {string} fileId @returns {boolean}
   */
  setArtboardPoster(id, astSha256, fileId) {
    const el = this.doc.get(id);
    if (this.readOnly || this.g || artboardOf(el)?.astSha256 !== astSha256 || !this.doc.editable(el)) return false;
    if (el.fileId === fileId) return true;
    const next = touch({ ...clone(el), fileId });
    next.versionNonce = YIELD_NONCE;
    this.doc.apply({ elements: [next] }, { force: true });
    this.emitElementsOp([next]);
    this.changed();
    return true;
  }

  // Non-destructively set or clear (pass null) the source crop rect on an image element.
  // `crop`: { x, y, width, height, naturalWidth?, naturalHeight? } in source pixels (Excalidraw v2 format).
  setImageCrop(id, crop) {
    if (this.readOnly) return false;
    const el = this.doc.get(id);
    if (!el || el.type !== "image" || !this.doc.editable(el)) return false;
    if (crop == null) {
      this.transact(tx => { tx.get(id).crop = null; });
      return true;
    }
    if (typeof crop !== "object") return false;
    const x = Number(crop.x), y = Number(crop.y), width = Number(crop.width), height = Number(crop.height);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return false;
    if (x < 0 || y < 0 || width <= 0 || height <= 0) return false;
    const file = el.fileId ? this.doc.files?.[el.fileId] : null;
    const rawNatW = Number(crop.naturalWidth);
    const rawNatH = Number(crop.naturalHeight);
    const fileW = Number.isFinite(file?.width) && file.width > 0 ? file.width : 0;
    const fileH = Number.isFinite(file?.height) && file.height > 0 ? file.height : 0;
    const naturalWidth = Number.isFinite(rawNatW) && rawNatW > 0
      ? rawNatW
      : (el.crop?.naturalWidth > 0 ? el.crop.naturalWidth : (fileW || Math.max(x + width, el.width || 1)));
    const naturalHeight = Number.isFinite(rawNatH) && rawNatH > 0
      ? rawNatH
      : (el.crop?.naturalHeight > 0 ? el.crop.naturalHeight : (fileH || Math.max(y + height, el.height || 1)));
    if (x >= naturalWidth || y >= naturalHeight) return false;
    const cw = Math.min(width, naturalWidth - x);
    const ch = Math.min(height, naturalHeight - y);
    if (!(cw > 0 && ch > 0)) return false;
    this.transact(tx => {
      tx.get(id).crop = { x, y, width: cw, height: ch, naturalWidth, naturalHeight };
    });
    return true;
  }

  // Split an image element into `cols × rows` independent movable/animatable image elements
  // sharing the exact same `fileId` blob (zero extra storage/upload), each with its exact sub-crop rect,
  // positioned in a clean grid with `gap` spacing, committed as a single undoable transaction.
  spliceImage(id, { cols = 2, rows = 1, gap = 12 } = {}) {
    if (this.readOnly) return [];
    const el = this.doc.get(id);
    if (!el || el.type !== "image" || !this.doc.editable(el)) return [];
    const c = Math.max(1, Math.min(12, Math.trunc(Number(cols) || 1)));
    const r = Math.max(1, Math.min(12, Math.trunc(Number(rows) || 1)));
    if (c * r < 2) return [];
    const g = Number.isFinite(Number(gap)) ? Math.max(0, Math.min(500, Number(gap))) : 12;

    const w = Math.abs(el.width);
    const h = Math.abs(el.height);
    if (!(w > 0 && h > 0)) return [];

    const file = el.fileId ? this.doc.files?.[el.fileId] : null;
    const fileW = Number.isFinite(file?.width) && file.width > 0 ? file.width : 0;
    const fileH = Number.isFinite(file?.height) && file.height > 0 ? file.height : 0;
    const hasCrop = el.crop && typeof el.crop === "object"
      && Number.isFinite(el.crop.x) && Number.isFinite(el.crop.y)
      && Number.isFinite(el.crop.width) && Number.isFinite(el.crop.height)
      && el.crop.width > 0 && el.crop.height > 0;
    const natW = hasCrop
      ? (Number.isFinite(el.crop.naturalWidth) && el.crop.naturalWidth > 0 ? el.crop.naturalWidth : (fileW || (Math.max(0, el.crop.x) + el.crop.width)))
      : (fileW || w);
    const natH = hasCrop
      ? (Number.isFinite(el.crop.naturalHeight) && el.crop.naturalHeight > 0 ? el.crop.naturalHeight : (fileH || (Math.max(0, el.crop.y) + el.crop.height)))
      : (fileH || h);
    const srcX = hasCrop ? Math.max(0, el.crop.x) : 0;
    const srcY = hasCrop ? Math.max(0, el.crop.y) : 0;
    const srcW = hasCrop ? Math.min(el.crop.width, Math.max(1e-6, natW - srcX)) : natW;
    const srcH = hasCrop ? Math.min(el.crop.height, Math.max(1e-6, natH - srcY)) : natH;

    const tileW = w / c;
    const tileH = h / r;
    const cropTileW = srcW / c;
    const cropTileH = srcH / r;
    const baseX = Math.min(el.x, el.x + el.width);
    const baseY = Math.min(el.y, el.y + el.height);
    const startX = baseX - (g * (c - 1)) / 2;
    const startY = baseY - (g * (r - 1)) / 2;
    const origCenter = { x: baseX + w / 2, y: baseY + h / 2 };
    const angle = angleOf(el);
    const layer = layerOf(el);
    const baseZ = zOf(el);
    const totalTiles = c * r;
    const createdIds = [];

    const ok = this.transact(tx => {
      const orig = tx.get(id);
      if (!orig) return;
      orig.isDeleted = true;
      for (const a of this.doc.live()) {
        if (a.startBinding?.elementId === id) tx.get(a.id).startBinding = null;
        if (a.endBinding?.elementId === id) tx.get(a.id).endBinding = null;
      }
      let idx = 0;
      for (let row = 0; row < r; row++) {
        for (let col = 0; col < c; col++) {
          let tx0 = startX + col * (tileW + g);
          let ty0 = startY + row * (tileH + g);
          if (angle) {
            const rc = rotate({ x: tx0 + tileW / 2, y: ty0 + tileH / 2 }, origCenter, angle);
            tx0 = rc.x - tileW / 2;
            ty0 = rc.y - tileH / 2;
          }
          const tile = makeElement("image", {
            fileId: el.fileId,
            status: el.status ?? "saved",
            scale: Array.isArray(el.scale) && el.scale.length === 2 ? [el.scale[0], el.scale[1]] : [1, 1],
            x: tx0,
            y: ty0,
            width: tileW,
            height: tileH,
            angle,
            opacity: el.opacity ?? 100,
            frameId: el.frameId ?? null,
            crop: {
              x: srcX + col * cropTileW,
              y: srcY + row * cropTileH,
              width: cropTileW,
              height: cropTileH,
              naturalWidth: natW,
              naturalHeight: natH,
            },
            customData: { layer, z: baseZ + ((idx++) / totalTiles) * 0.5 },
          });
          tx.add(tile);
          createdIds.push(tile.id);
        }
      }
      return true;
    });
    if (!ok || !createdIds.length) return [];
    this.select(createdIds);
    this.flash = `Spliced image into ${c}×${r} pieces`;
    return createdIds;
  }

  // Put a video on the board, centered at `at` (scene coords), scaled down to fit
  // 60% of the view. `file`: { id, mimeType, dataURL?, url?, bytes?, posterDataUrl?, width, height, loop?, muted?, autoplay? }.
  // Returns the new element's id.
  addVideo(file, at = this.toWorld({ x: this.size.w / 2, y: this.size.h / 2 })) {
    const { id, mimeType = "video/mp4", dataURL, url, bytes, posterDataUrl = null, loop = false, muted = true, autoplay = false } = file;
    const entry = { id, mimeType, created: this.clock() };
    if (dataURL != null) entry.dataURL = dataURL;
    if (url != null) entry.url = url;
    if (bytes != null) entry.bytes = bytes;
    const files = this.doc.files[id] ? undefined : { [id]: entry };
    let w = Math.max(1, +file.width || 480), h = Math.max(1, +file.height || 270);
    const k = Math.min(1, (this.size.w * 0.6) / this.view.scale / w, (this.size.h * 0.6) / this.view.scale / h);
    w *= k; h *= k;
    const el = this.newEl("video", {
      fileId: id, mimeType, posterDataUrl, loop: !!loop, muted: !!muted, autoplay: !!autoplay,
      x: at.x - w / 2, y: at.y - h / 2, width: w, height: h, opacity: 100,
    });
    this.transact(tx => tx.add(el), { files });
    this.select([el.id]);
    return el.id;
  }

  // A Mermaid flowchart becomes editable shapes, laid out, centered at `at`; returns the new ids.
  importMermaid(src, at = this.toWorld({ x: this.size.w / 2, y: this.size.h / 2 }), { elbow = this.style.elbowed } = {}) {
    const { elements } = mermaidToElements(src, { layer: this.activeLayer, z: this.doc.maxZ(this.activeLayer), elbow });
    const box = unionBox(elements.filter(e => e.type !== "text").map(bbox));
    const dx = at.x - (box.x + box.w / 2), dy = at.y - (box.y + box.h / 2);
    this.transact(tx => { for (const e of elements) { e.x += dx; e.y += dy; tx.add(e); } });
    const ids = elements.filter(e => !isLabel(e)).map(e => e.id);
    this.select(ids);
    // Bring it all into view if it doesn't fit (Excalidraw zooms to imported content too).
    const nb = unionBox(this.selected().map(e => bounds(e, this.doc))), a = this.toScreen(nb), z = this.toScreen({ x: nb.x + nb.w, y: nb.y + nb.h });
    if (a.x < 0 || a.y < 0 || z.x > this.size.w || z.y > this.size.h) this.fit(this.selected());
    return ids;
  }

  // Return `{ el, card }` if screen point `p` hits a rich link card (optionally restricted to its `↗` open badge) that
  // is what a person sees there: not where the ↗ chip of a linked shape is painted over the card (that chip opens).
  linkCardAt(p, { badgeOnly = false, top = null } = {}) {
    if (!p || this.linkChipAt(p)) return null;
    const w = this.toWorld(p);
    const hit = top?.el ?? this.seenAt(p);
    if (!hit) return null;
    const card = parseLinkCardFromElement(hit);
    if (!card) return null;
    if (badgeOnly && !isPointInLinkCardOpenAction(hit, w, Math.max(4, 4 / this.view.scale))) return null;
    const cardKey = cardSurfaceAt(this.doc, hit, p, this.view, this.paintTime(), this.size);
    return cardKey ? { el: hit, card, cardKey } : null;
  }

  // The element whose link a click at screen point `p` is about: the one a person sees there now. The rule of selection
  // (hitTest, with its fallback to the smallest unfilled shape) on what is painted: at the timeline's time while it
  // plays or is paused at a cue, and without the elements that are not painted at all.
  seenAt(p) { return paintedHitTest(this.doc, this.toWorld(p), this.tol(), this.paintTime() ?? undefined); }

  // What paints topmost at screen point `p` of the viewport, `{ el, ink }`, or null: blank parts of a text's box and
  // invisible elements don't paint.
  paintAt(p, radius = 0, linkActions = false) {
    if (!this.inPane(p, radius)) return null;
    return topPaintAt(this.doc, p, this.view, { radius, linkActions, time: this.paintTime() ?? undefined });
  }
  inPane(p, radius = 0) { return p.x >= radius && p.y >= radius && p.x + radius <= this.size.w && p.y + radius <= this.size.h; }

  // `{ el, url, underline }` if `p` is on the painted glyphs of a standalone text element with a strict http(s) `link`, and
  // its underline there is in the viewport with nothing over it. `top` is `paintAt(p)` when the caller has it already.
  textLinkAt(p, top = p ? this.paintAt(p) : null) {
    const link = textLinkOf(top);
    return link && this.paintAt(link.underline, link.radius)?.el === link.el ? link : null;
  }

  // `{ el, url, indicatorKey }` if `p` is on the ↗ chip of a shape, line or picture with a strict http(s) `link` and nothing
  // hides the chip there, or else on such an element where a person sees it (seenAt: an unfilled shape from anywhere
  // inside, and what lies on top and can be hit first). The body does not ask where its chip is, or what is over it.
  shapeLinkAt(p, chip = this.linkChipAt(p)) {
    if (!p || !this.inPane(p)) return null;
    return chip ?? shapeLinkOf(this.doc, this.seenAt(p), p, this.view, this.paintTime() ?? undefined);
  }
  linkChipAt(p) { return p && this.inPane(p) ? linkChipAt(this.doc, p, this.view, this.paintTime() ?? undefined) : null; }

  // The plain link (not a rich card) at `p`: a chip that shows there, else the linked text painted topmost, else the
  // linked shape that a click there selects. `top` is `paintAt(p)` when the caller has it already.
  elementLinkAt(p, top = p ? this.paintAt(p) : null) {
    const chip = this.linkChipAt(p);
    return chip ?? this.textLinkAt(p, top) ?? this.shapeLinkAt(p, chip);
  }

  // Create and select a Jira, Linear, or GitHub rich link card centered at `at`. Returns its id, or null if invalid.
  addLinkCard(parsedOrUrl, at = this.toWorld({ x: this.size.w / 2, y: this.size.h / 2 })) {
    const parsed = typeof parsedOrUrl === "string" ? parseLinkCardUrl(parsedOrUrl) : (parsedOrUrl?.url ? parseLinkCardUrl(parsedOrUrl.url) : null);
    if (!parsed) return null;
    const cardEl = buildLinkCard(parsed, {
      x: 0, y: 0,
      layer: this.activeLayer,
      z: this.doc.maxZ(this.activeLayer) + 1,
    });
    if (!cardEl) return null;
    cardEl.x = at.x - cardEl.width / 2;
    cardEl.y = at.y - cardEl.height / 2;
    this.transact(tx => tx.add(cardEl));
    this.select([cardEl.id]);
    this.flash = `Added ${parsed.providerName} ${parsed.kind} card`;
    return cardEl.id;
  }

  // Create and select a YouTube or direct media URL embed poster card centered at `at`. Returns its id, or null if invalid.
  addEmbed(parsedOrUrl, at = this.toWorld({ x: this.size.w / 2, y: this.size.h / 2 })) {
    const parsed = typeof parsedOrUrl === "string" ? parseEmbedUrl(parsedOrUrl) : (parsedOrUrl?.url ? parseEmbedUrl(parsedOrUrl.url) : null);
    if (!parsed) return null;
    const embedEl = buildEmbedElement(parsed, {
      x: 0, y: 0,
      layer: this.activeLayer,
      z: this.doc.maxZ(this.activeLayer) + 1,
    });
    if (!embedEl) return null;
    embedEl.x = at.x - embedEl.width / 2;
    embedEl.y = at.y - embedEl.height / 2;
    this.transact(tx => tx.add(embedEl));
    this.select([embedEl.id]);
    this.flash = `Added ${parsed.providerName} embed`;
    return embedEl.id;
  }

  paste(text = this.clipboard, at) {
    if (isMermaid(text)) { try { this.importMermaid(text, at); this.flash = "imported Mermaid"; } catch (e) { this.flash = String(e.message ?? e); } return; }
    if (typeof text === "string") {
      const ex = parseExcalidraw(text, { now: this.clock() });
      if (ex.ok) {
        if (ex.elements.length) this.insertElements(ex.elements, ex.files, at, { dropNonSha1: true });
        return;
      }
      const linkCard = parseLinkCardUrl(text);
      if (linkCard) { this.addLinkCard(linkCard, at); return; }
      const embed = parseEmbedUrl(text);
      if (embed) { this.addEmbed(embed, at); return; }
    }
    let data; try { data = JSON.parse(text); } catch { data = null; }
    if (!data?.elements?.length) {
      if (text && typeof text === "string") { const c = at ?? this.toWorld({ x: this.size.w / 2, y: this.size.h / 2 }); this.beginText(null, c); this.text.value = text;
        // A lone strict https:// URL with no rich card provider becomes clickable linked text (`text.link`).
        const url = safeHttpsUrl(text);
        if (url && this.text?.draft) this.text.draft.link = url;
        this.commitText(); }
      return;
    }
    this.insertElements(data.elements, data.files, at, { dropNonSha1: true });
  }

  // Import a parsed or raw Excalidraw v2 scene / clipboard payload into the board, centered at `at`,
  // bringing it into view when `fitIfNeeded` is set. Returns the inserted element ids.
  importExcalidraw(input, at, { fileIdMap = null, fitIfNeeded = true, dropNonSha1 = true } = {}) {
    const parsed = typeof input === "string" || !input?.ok ? parseExcalidraw(input, { now: this.clock() }) : input;
    if (!parsed.ok || !parsed.elements.length) return [];
    const ids = this.insertElements(parsed.elements, parsed.files, at, { fileIdMap, dropNonSha1 });
    if (fitIfNeeded && ids.length) {
      const sel = this.selected();
      const nb = sel.length ? unionBox(sel.map(bounds)) : null;
      if (nb) {
        const a = this.toScreen(nb), z = this.toScreen({ x: nb.x + nb.w, y: nb.y + nb.h });
        if (a.x < 0 || a.y < 0 || z.x > this.size.w || z.y > this.size.h) this.fit(sel);
      }
    }
    return ids;
  }

  // Elements from elsewhere (a clipboard, a library item, an .excalidraw import) as new ones, centered at `at`,
  // as one undo step: fresh ids, groups, frames and bindings that point inside the set (others dropped), layer and z here.
  // Returns the new ids, labels included; selects the new top-level elements.
  insertElements(elements, files, at, { fileIdMap = null, dropNonSha1 = false } = {}) {
    const els = (elements ?? []).filter(e => e && !e.isDeleted); if (!els.length) return [];
    const z = this.doc.maxZ(this.activeLayer);
    const { elements: remapped, files: remappedFiles } = remapExcalidrawIds(els, files ?? {}, {
      fileIdMap, layer: this.activeLayer, zStart: z, dropNonSha1,
    });
    const box = unionBox(remapped.filter(e => !isLabel(e)).map(bbox)) ?? unionBox(remapped.map(bbox));
    const target = at ?? this.toWorld({ x: this.size.w / 2, y: this.size.h / 2 });
    const dx = box ? target.x - (box.x + box.w / 2) : 0;
    const dy = box ? target.y - (box.y + box.h / 2) : 0;
    const out = [];
    const hasFiles = remappedFiles && Object.keys(remappedFiles).length > 0;
    const ok = this.transact(tx => {
      for (const c of remapped) {
        c.x += dx; c.y += dy;
        tx.add(c); out.push(c);
      }
      return true;
    }, hasFiles ? { files: remappedFiles } : undefined);
    if (!ok) return [];
    this.select(out.filter(e => !isLabel(e)).map(e => e.id));
    return out.map(e => e.id);
  }

  // The selection as a library item (labels and picture files included); null if nothing is selected.
  libraryItem(name) {
    const els = this.selected().filter(e => !isLabel(e)); if (!els.length) return null;
    const all = this.withLabels(els);
    // As the file has them (label boxes, elbow fixedPoints), so the item opens right in excalidraw.com too.
    return itemFromElements(fileScene(this.doc, { elements: all }).elements, { name, files: this.doc.files, now: this.clock() });
  }
  insertLibraryItem(item, at) { return this.insertElements(item?.elements, item?.files, at); }

  group() {
    const els = this.commandable(); if (els.length < 2) return;
    const g = newId();
    this.transact(tx => { for (const e of els) tx.get(e.id).groupIds = [...(e.groupIds ?? []), g]; });
  }
  ungroup() {
    this.transact(tx => { for (const e of this.commandable()) if (e.groupIds?.length) tx.get(e.id).groupIds = e.groupIds.slice(0, -1); });
  }

  // Z-order within each element's layer.
  reorder(how) {
    const els = this.commandable(); if (!els.length) return;
    this.transact(tx => {
      for (const e of els) {
        const layer = layerOf(e), peers = this.doc.live().filter(x => layerOf(x) === layer && !isLabel(x));
        const i = peers.findIndex(x => x.id === e.id), z = zOf(e);
        let nz = z;
        if (how === "front") nz = this.doc.maxZ(layer) + 1;
        if (how === "back") nz = this.doc.minZ(layer) - 1;
        if (how === "forward" && i < peers.length - 1) nz = zOf(peers[i + 1]) + 0.5;
        if (how === "backward" && i > 0) nz = zOf(peers[i - 1]) - 0.5;
        tx.get(e.id).customData = { ...e.customData, z: nz };
      }
    });
  }

  layoutCandidates() {
    return this.selected().map(e => (this.doc.editable(e) ? e : { ...e, locked: true }));
  }

  applyLayoutShifts(shifts) {
    if (!shifts.length) return false;
    const explicitIds = new Set(shifts.map(s => s.id));
    /** @type {Set<string>} */
    const shifted = new Set();
    const ok = this.transact(tx => {
      for (const { id, dx, dy } of shifts) {
        if (!dx && !dy) continue;
        const el = this.doc.get(id);
        if (!el || !this.doc.editable(el) || shifted.has(id)) continue;
        const followers = this.expandMoveIds([id]);
        for (const fid of followers) {
          if (fid !== id && explicitIds.has(fid)) continue;
          if (shifted.has(fid)) continue;
          const c = tx.get(fid);
          if (c) { c.x += dx; c.y += dy; shifted.add(fid); }
        }
      }
      return true;
    });
    return !!ok;
  }

  alignSelection(mode) {
    if (this.readOnly) return false;
    const shifts = alignElements(this.layoutCandidates(), mode, { doc: this.doc });
    return this.applyLayoutShifts(shifts);
  }

  distributeSelection(axis) {
    if (this.readOnly) return false;
    const shifts = distributeElements(this.layoutCandidates(), axis, { doc: this.doc });
    return this.applyLayoutShifts(shifts);
  }

  tidySelection(opts = {}) {
    if (this.readOnly) return false;
    const shifts = tidyElements(this.layoutCandidates(), { ...opts, doc: this.doc });
    return this.applyLayoutShifts(shifts);
  }

  align(how) {
    return this.alignSelection(how);
  }

  distribute(axis) {
    return this.distributeSelection(axis);
  }

  shift(tx, e, dx, dy) {
    if (!dx && !dy) return;
    const c = tx.get(e.id); c.x += dx; c.y += dy;
    const l = (isShape(e) || isLinear(e)) && this.doc.labelOf(e);
    if (l && this.doc.editable(l)) { const cl = tx.get(l.id); cl.x += dx; cl.y += dy; }
  }

  nudge(dx, dy) {
    if (!dx && !dy) return;
    const ids = this.expandMoveIds(this.sel);
    if (!ids.size) return;
    this.transact(tx => {
      for (const id of ids) {
        const c = tx.get(id);
        if (c) { c.x += dx; c.y += dy; }
      }
    });
  }

  // Resize a container (`frame`) to neatly wrap its live children with padding (single undoable step).
  fitContainerToChildren(containerId, opts = {}) {
    if (this.readOnly) return false;
    const container = this.doc.get(containerId);
    if (!container || !isContainer(container) || !this.doc.editable(container)) return false;
    const children = childrenOfContainer(this.doc, container.id);
    if (!children.some(c => !isLabel(c))) return false;
    const next = expandContainerBounds(container, children, { ...opts, doc: this.doc });
    if (!next) return false;
    if (
      Math.abs(container.x - next.x) < 1e-6 &&
      Math.abs(container.y - next.y) < 1e-6 &&
      Math.abs(container.width - next.width) < 1e-6 &&
      Math.abs(container.height - next.height) < 1e-6
    ) {
      return false;
    }
    const ok = this.transact(tx => {
      const c = tx.get(container.id);
      if (!c) return false;
      c.x = next.x;
      c.y = next.y;
      c.width = next.width;
      c.height = next.height;
      return true;
    });
    return !!ok;
  }

  // Create and select a horizontal or vertical multi-lane swimlane group of Protocol v1.1-valid frames.
  addSwimlane(opts = {}) {
    if (this.readOnly) return [];
    const layer = typeof opts.layer === "string" && opts.layer ? opts.layer : this.activeLayer;
    const laneCount = Array.isArray(opts.lanes) && opts.lanes.length > 0 ? opts.lanes.length : 3;
    const z = Number.isFinite(opts.z) ? opts.z : this.doc.minZ(layer) - laneCount;
    const frames = buildSwimlane({ ...opts, layer, z });
    if (!frames.length) return [];
    if (opts.x == null && opts.y == null) {
      const box = unionBox(frames.map(bbox));
      if (box) {
        const at = this.toWorld({ x: this.size.w / 2, y: this.size.h / 2 });
        const dx = at.x - (box.x + box.w / 2);
        const dy = at.y - (box.y + box.h / 2);
        for (const f of frames) { f.x += dx; f.y += dy; }
      }
    }
    const ok = this.transact(tx => {
      for (const f of frames) tx.add(f);
      return true;
    });
    if (!ok) return [];
    const ids = frames.map(f => f.id);
    this.select(ids);
    return ids;
  }

  _applyTextStylePatch(t, patch) {
    let needsReflow = false;
    let tsDirty = false;
    const nextTs = { ...(t.customData?.textStyle ?? {}) };
    for (const [k, v] of Object.entries(patch)) {
      if (k === "fontSize") {
        t.fontSize = v;
        t.customData = { ...(t.customData ?? {}), fixedFontSize: true };
        needsReflow = true;
      } else if (k === "fontFamily" || k === "lineHeight") {
        t[k] = v;
        needsReflow = true;
      } else if (k === "textAlign" || k === "verticalAlign") {
        t[k] = v;
      } else if (k === "bold" || k === "fontWeight") {
        const w = k === "bold" ? (v ? 700 : 400) : (v === "bold" ? 700 : v === "normal" ? 400 : v);
        const hasStyleWeight = t.customData?.style?.typography?.weight != null || t.customData?.style?.weight != null;
        if (Number.isFinite(w) && w !== 400) nextTs.weight = Math.max(1, Math.min(1000, w));
        else if (hasStyleWeight) nextTs.weight = 400;
        else delete nextTs.weight;
        tsDirty = true;
        needsReflow = true;
      } else if (k === "italic" || k === "fontStyle") {
        const on = k === "italic" ? !!v : v === "italic";
        const hasStyleItalic = t.customData?.style?.typography?.italic === true || t.customData?.style?.italic === true;
        if (on) nextTs.italic = true;
        else if (hasStyleItalic) nextTs.italic = false;
        else delete nextTs.italic;
        tsDirty = true;
      } else if (k === "underline") {
        if (v) nextTs.underline = true;
        else delete nextTs.underline;
        tsDirty = true;
      } else if (k === "strikethrough") {
        if (v) nextTs.strikethrough = true;
        else delete nextTs.strikethrough;
        tsDirty = true;
      } else if (k === "textColor") {
        if (v && v !== "transparent") nextTs.color = v;
        else delete nextTs.color;
        tsDirty = true;
      }
    }
    if (tsDirty) {
      const cd = { ...(t.customData ?? {}) };
      if (Object.keys(nextTs).length) cd.textStyle = nextTs;
      else delete cd.textStyle;
      t.customData = cd;
    }
    return needsReflow;
  }

  _reflowTextElement(tx, t) {
    const ts = nativeTextStyleOf(t);
    const lh = t.lineHeight ?? 1.25;
    if (t.containerId) {
      const host = tx.get(t.containerId);
      const sz = textSize(t.text, t.fontSize, lh, t.fontFamily, ts);
      t.width = sz.w; t.height = sz.h;
      if (host && isShape(host)) this.fitHost(host, t);
    } else if (t.autoResize === false) {
      const lines = wrapLines(t.text, t.width, t.fontSize, t.fontFamily, ts);
      t.height = Math.max(1, lines.length) * t.fontSize * lh;
    } else {
      const sz = textSize(t.text, t.fontSize, lh, t.fontFamily, ts);
      t.width = sz.w; t.height = sz.h;
    }
  }

  // Style the selection, and remember it for the next element drawn.
  setStyle(patch) {
    const TEXT_ONLY = new Set(["fontSize", "fontFamily", "textAlign", "verticalAlign", "lineHeight", "fontWeight", "bold", "fontStyle", "italic", "underline", "strikethrough", "textColor"]);
    for (const [k, v] of Object.entries(patch)) {
      if (k === "fontWeight") this.style.bold = v === "bold" || (Number.isFinite(v) && v >= 600);
      else if (k === "bold") this.style.bold = !!v;
      else if (k === "fontStyle") this.style.italic = v === "italic";
      else if (k === "italic") this.style.italic = !!v;
      else if (k === "underline") this.style.underline = !!v;
      else if (k === "strikethrough") this.style.strikethrough = !!v;
      else if (k === "textColor") this.style.textColor = v && v !== "transparent" ? v : null;
      else this.style[k] = v;
    }
    const textPatch = {};
    let hasTextKeys = false;
    for (const [k, v] of Object.entries(patch)) {
      if (TEXT_ONLY.has(k)) { textPatch[k] = v; hasTextKeys = true; }
    }
    if (this.text && !this.text.frame && hasTextKeys) {
      if (this.text.draft) {
        this._applyTextStylePatch(this.text.draft, textPatch);
        return this.changed();
      }
      const id = this.text.id;
      this.transact(tx => {
        const c = tx.get(id);
        if (!c) return;
        if (this._applyTextStylePatch(c, textPatch)) this._reflowTextElement(tx, c);
      });
      return;
    }
    const els = this.selected(); if (!els.length) return this.changed();
    this.transact(tx => {
      for (const e of els) {
        const c = tx.get(e.id);
        if (hasTextKeys) {
          if (c.type === "text") {
            if (this._applyTextStylePatch(c, textPatch)) this._reflowTextElement(tx, c);
          } else if (isShape(e) || isLinear(e)) {
            const l = this.doc.labelOf(e);
            if (l) {
              const cl = tx.get(l.id);
              if (this._applyTextStylePatch(cl, textPatch)) this._reflowTextElement(tx, cl);
            }
          }
        }
        for (const [k, v] of Object.entries(patch)) {
          if (TEXT_ONLY.has(k)) continue;
          if ((k === "backgroundColor" || k === "fillStyle") && !isShape(c)) continue;
          if (k === "roundness" && !["rectangle", "diamond", "arrow", "line"].includes(c.type)) continue;
          if (k === "elbowed") {   // arrow type: elbow arrows are routed; turning it off keeps the current bends
            if (c.type !== "arrow") continue;
            if (!v && c.elbowed) {
              const pts = resolvedPoints(this.doc, e); c.x = pts[0][0]; c.y = pts[0][1]; c.points = pts.map(p => [p[0] - c.x, p[1] - c.y]);
              // An elbow's legacy auto-routed fixedPoints (outside [0, 1]) aren't user-chosen; keep explicit port & perimeter pins.
              for (const k2 of ["startBinding", "endBinding"]) {
                const fp = c[k2]?.fixedPoint;
                if (fp && !c[k2]?.side && (fp[0] < 0 || fp[0] > 1 || fp[1] < 0 || fp[1] > 1)) { const { fixedPoint, ...rest } = c[k2]; c[k2] = rest; }
              }
            }
            c.elbowed = v; if (v) c.roundness = null;
            continue;
          }
          if (k === "endArrowhead" || k === "startArrowhead") { if (c.type === "arrow" || c.type === "line") c[k] = v; continue; }
          c[k] = v;
          if (k === "roundness" && v && isLinear(c) && !c.elbowed && c.points.length === 2) bow(c);   // a straight line made a curve: show it
          if (k === "strokeColor") {
            if (c.type === "text" && c.customData?.textStyle?.color) {
              const nextTs = { ...c.customData.textStyle };
              delete nextTs.color;
              const cd = { ...c.customData };
              if (Object.keys(nextTs).length) cd.textStyle = nextTs;
              else delete cd.textStyle;
              c.customData = cd;
            }
            const l = isShape(e) && this.doc.labelOf(e);
            if (l && !nativeTextStyleOf(l).color) tx.get(l.id).strokeColor = v;
          }
        }
      }
    });
  }

  toggleTextFormat(flag) {
    if (this.readOnly) return false;
    let cur = Boolean(this.style[flag]);
    if (this.text && !this.text.frame) {
      const el = this.text.draft ?? this.doc.get(this.text.id);
      if (el) {
        const ts = nativeTextStyleOf(el);
        cur = flag === "bold" ? (ts.weight ?? 400) >= 600 : Boolean(ts[flag]);
      }
    } else {
      const e = this.selected().find(x => !isLabel(x));
      const txt = e?.type === "text" ? e : (e && (isShape(e) || isLinear(e)) ? this.doc.labelOf(e) : null);
      if (txt) {
        const ts = nativeTextStyleOf(txt);
        cur = flag === "bold" ? (ts.weight ?? 400) >= 600 : Boolean(ts[flag]);
      }
    }
    this.setStyle({ [flag]: !cur });
    return true;
  }
  // Bends: one in the middle of each straight selected line, all of them gone, or one gone.
  addBend() {
    const els = this.selected().filter(e => isLinear(e) && e.type !== "freedraw" && !e.elbowed && e.points.length === 2);
    if (!els.length) { this.flash = "select a straight arrow or line to bend (or drag its ○)"; return this.changed(); }
    this.transact(tx => els.forEach(e => bow(tx.get(e.id))));
  }
  straighten() {
    const els = this.selected().filter(e => isLinear(e) && e.type !== "freedraw" && !e.elbowed && e.points.length > 2);
    this.transact(tx => els.forEach(e => { const c = tx.get(e.id); c.points = [c.points[0], c.points[c.points.length - 1]]; normalize(c); }));
  }
  removeBend(id, i) {
    this.transact(tx => { const c = tx.get(id); c.points.splice(i, 1); normalize(c); });
  }

  cycle(key, list) { const cur = this.selected()[0]?.[key] ?? this.style[key]; this.setStyle({ [key]: list[(list.indexOf(cur) + 1) % list.length] }); }

  toggleLock() { const els = this.selected(); if (els.length) { const v = !els.every(e => e.locked); this.transact(tx => els.forEach(e => { tx.get(e.id).locked = v; })); } }

  // ── layers (Photoshop-style: order, visibility, lock, opacity) ─────────

  layerOps(layers) { this.setAppState({ layers }); }
  addLayer(name) {
    const id = newId(), layers = [...this.doc.layers, { ...defaultLayer(this.doc.layers.length + 1, id), name: name ?? `Layer ${this.doc.layers.length + 1}` }];
    this.layerOps(layers); this.activeLayer = id; this.changed(); return id;
  }
  updateLayer(id, patch) { this.layerOps(this.doc.layers.map(l => (l.id === id ? { ...l, ...patch } : l))); if (patch.visible === false || patch.locked) { for (const e of this.selected()) if (layerOf(e) === id) this.sel.delete(e.id); } }
  moveLayer(id, dir) {
    const ls = [...this.doc.layers], i = ls.findIndex(l => l.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= ls.length) return;
    [ls[i], ls[j]] = [ls[j], ls[i]]; this.layerOps(ls);
  }
  deleteLayer(id) {
    if (this.doc.layers.length < 2) return;
    const ls = this.doc.layers.filter(l => l.id !== id), into = ls[Math.max(0, this.doc.layers.findIndex(l => l.id === id) - 1)].id;
    const els = this.doc.live().filter(e => layerOf(e) === id);
    if (els.length) this.transact(tx => els.forEach(e => { tx.get(e.id).customData = { ...e.customData, layer: into }; }));
    this.layerOps(ls); this.fixLayer();
  }
  moveToLayer(id) {
    const els = this.commandable(); if (!els.length) return;
    let z = this.doc.maxZ(id);
    this.transact(tx => { for (const e of els) { tx.get(e.id).customData = { ...e.customData, layer: id, z: ++z }; const l = isShape(e) && this.doc.labelOf(e); if (l) tx.get(l.id).customData = { ...l.customData, layer: id, z }; } });
  }

  // ── animation ──────────────────────────────────────────────────────────

  // Give the selection a preset, staggered in selection order after what's already animated.
  /**
   * @param {string} preset
   * @param {{ duration?: number, stagger?: number, start?: number, easing?: string, loop?: boolean }} [opts]
   */
  animate(preset, { duration, stagger = 150, start, easing, loop } = {}) {
    const els = this.selected(), meta = getPreset(preset); if (!els.length || !meta) return;
    const dur = Math.max(50, Math.round(Number.isFinite(duration) ? duration : (meta.duration ?? 600)));
    let t = start != null && Number.isFinite(start) ? Math.max(0, Math.round(start)) : timelineEnd(this.doc.live().filter(e => !this.sel.has(e.id)));
    this.transact(tx => {
      for (const e of els) {
        const anim = { preset, start: t, duration: dur };
        if (easing && getEasing(easing)) anim.easing = easing;
        if (typeof loop === "boolean") anim.loop = loop;
        tx.get(e.id).customData = { ...e.customData, anim };
        const l = isShape(e) && this.doc.labelOf(e); if (l) tx.get(l.id).customData = { ...l.customData, anim };
        t += stagger;
      }
    });
  }
  updateAnimation(patch = {}) {
    const els = this.selected().filter(e => e.customData?.anim);
    if (!els.length) return;
    this.transact(tx => {
      for (const e of els) {
        const cur = e.customData.anim;
        const next = { ...cur };
        if (patch.preset && getPreset(patch.preset)) next.preset = patch.preset;
        if (patch.easing && getEasing(patch.easing)) next.easing = patch.easing;
        if (patch.start != null && Number.isFinite(+patch.start)) next.start = Math.max(0, Math.round(+patch.start));
        if (patch.duration != null && Number.isFinite(+patch.duration)) next.duration = Math.max(50, Math.round(+patch.duration));
        if (typeof patch.loop === "boolean") next.loop = patch.loop;
        tx.get(e.id).customData = { ...e.customData, anim: next };
        const l = isShape(e) && this.doc.labelOf(e); if (l) tx.get(l.id).customData = { ...l.customData, anim: next };
      }
    });
  }
  clearAnimation() {
    const els = this.selected();
    this.transact(tx => els.forEach(e => {
      const c = tx.get(e.id); const { anim, ...rest } = c.customData ?? {}; c.customData = rest;
      const l = isShape(e) && this.doc.labelOf(e);
      if (l) { const lc = tx.get(l.id); const { anim: _la, ...lrest } = lc.customData ?? {}; lc.customData = lrest; }
    }));
  }
  duration() { return Math.max(timelineEnd(this.doc.live()), 1); }
  /** @param {{ explicit?: boolean }} [opts] */
  playToggle(opts = {}) {
    if (this.play) {
      const wasExplicit = !!this.play.explicit;
      this.scrub = this.time();
      this.play = null;
      this.userTimeline = wasExplicit && this.scrub != null;
    } else {
      const from = this.scrub != null && this.scrub < this.duration() ? this.scrub : 0;
      const explicit = opts.explicit !== false;
      this.play = { t0: this.clock(), from, explicit };
      this.userTimeline = explicit;
    }
    this.changed();
  }
  stopPlay() { this.play = null; this.scrub = null; this.userTimeline = false; this.changed(); }
  /**
   * @param {number} ms
   * @param {{ explicit?: boolean }} [opts]
   */
  seekTo(ms, opts = {}) {
    const cues = cuesOf(this.doc);
    const maxCueAt = cues.length ? cues[cues.length - 1].at : 0;
    const maxT = Math.max(this.duration(), maxCueAt);
    const t = Math.max(0, Math.min(maxT, Number.isFinite(ms) ? ms : 0));
    this.play = null; this.scrub = t;
    if (typeof opts.explicit === "boolean") this.userTimeline = opts.explicit;
    this.changed();
  }
  stepToStart(opts) { this.seekTo(0, opts); }
  stepToEnd(opts) { this.seekTo(this.duration(), opts); }
  /**
   * Start explicit playback from the current playhead, stopping cleanly at the next cue marker
   * (or the end of the timeline if none ahead; if already at/past the end, restarts from 0 to the first cue).
   * @param {{ explicit?: boolean }} [opts]
   */
  playToNextCue(opts = {}) {
    const dur = this.duration();
    const cur = this.play ? (this.time() ?? 0) : (this.scrub ?? 0);
    const from = cur >= dur ? 0 : Math.max(0, cur);
    const next = nextCueAfter(cuesOf(this.doc), from);
    const stopAt = next ? next.at : dur;
    const explicit = opts.explicit !== false;
    this.scrub = from;
    this.play = { t0: this.clock(), from, explicit, stopAt };
    this.userTimeline = explicit;
    this.changed();
  }
  /**
   * Seek to the previous cue marker strictly before the current playhead (or 0 if none).
   * @param {{ explicit?: boolean }} [opts]
   */
  stepToPrevCue(opts = {}) {
    const cur = this.play ? (this.time() ?? 0) : (this.scrub ?? 0);
    const prev = prevCueBefore(cuesOf(this.doc), cur);
    const target = prev ? prev.at : 0;
    this.seekTo(target, { explicit: opts.explicit !== false });
    return target;
  }
  /** @param {Array<{ id: string, at: number, label: string }>} cues */
  _writeTimelineCues(cues) {
    const prev = this.doc.appState?.herdr?.timeline;
    const duration = typeof prev?.duration === "number" && Number.isFinite(prev.duration) && prev.duration >= 0 && prev.duration <= 3_600_000
      ? prev.duration
      : Math.min(3_600_000, Math.max(0, timelineEnd(this.doc.live())));
    const normalized = normalizeCues(cues);
    this.setAppState({ timeline: { duration, cues: normalized } });
    return normalized;
  }
  /** Add a bounded presentation cue marker into `appState.herdr.timeline.cues`. */
  addCueAt(at, label = "") {
    if (this.readOnly) return null;
    const existing = cuesOf(this.doc);
    if (existing.length >= MAX_CUES) return null;
    const safeAt = Math.min(3_600_000, Math.max(0, Number.isFinite(at) ? Math.round(at) : 0));
    const safeLabel = typeof label === "string" ? label.trim().slice(0, MAX_CUE_LABEL) : "";
    const cue = { id: newId(), at: safeAt, label: safeLabel };
    this._writeTimelineCues([...existing, cue]);
    return cue;
  }
  /** Move an existing cue marker to `at` ms. */
  moveCue(id, at) {
    if (this.readOnly || typeof id !== "string") return false;
    const existing = cuesOf(this.doc);
    if (!existing.some(c => c.id === id)) return false;
    const safeAt = Math.min(3_600_000, Math.max(0, Number.isFinite(at) ? Math.round(at) : 0));
    this._writeTimelineCues(existing.map(c => (c.id === id ? { ...c, at: safeAt } : c)));
    return true;
  }
  /** Rename an existing cue marker (trimmed, bounded to `MAX_CUE_LABEL`). */
  renameCue(id, label) {
    if (this.readOnly || typeof id !== "string") return false;
    const existing = cuesOf(this.doc);
    if (!existing.some(c => c.id === id)) return false;
    const safeLabel = typeof label === "string" ? label.trim().slice(0, MAX_CUE_LABEL) : "";
    this._writeTimelineCues(existing.map(c => (c.id === id ? { ...c, label: safeLabel } : c)));
    return true;
  }
  /** Remove an existing cue marker by id. */
  deleteCue(id) {
    if (this.readOnly || typeof id !== "string") return false;
    const existing = cuesOf(this.doc);
    const next = existing.filter(c => c.id !== id);
    if (next.length === existing.length) return false;
    this._writeTimelineCues(next);
    return true;
  }
  /** Write `customData.anim` on an element and its bound label in lockstep within a transaction. */
  _writeElAnim(tx, el, nextAnim) {
    const c = tx.get(el.id);
    if (!c) return;
    c.customData = { ...(c.customData ?? {}), anim: nextAnim };
    const l = (isShape(el) || isLinear(el)) && this.doc.labelOf(el);
    if (l) {
      const lc = tx.get(l.id);
      if (lc) lc.customData = { ...(lc.customData ?? {}), anim: nextAnim };
    }
  }
  /** Shift either preset `start` or keyframe `t` timestamps so the animation starts at `start`. */
  _animWithStart(anim, start, extra = null) {
    const safeStart = Math.min(3_600_000, Math.max(0, Math.round(start)));
    if (Array.isArray(anim.keys) && anim.keys.length) {
      const ts = anim.keys.map(k => k.t).filter(Number.isFinite);
      const minT = ts.length ? Math.min(...ts) : 0;
      const delta = safeStart - minT;
      const keys = anim.keys.map(k => (Number.isFinite(k.t) ? { ...k, t: Math.min(3_600_000, Math.max(0, Math.round(k.t + delta))) } : { ...k }));
      return { ...anim, keys, ...(extra ?? {}) };
    }
    return { ...anim, start: safeStart, ...(extra ?? {}) };
  }
  /** Reorder animated swimlane tracks in one undoable transaction. */
  reorderAnimTracks(fromIdx, toIdx) {
    if (this.readOnly) return false;
    const tracks = timelineTracks(this.doc);
    if (!tracks.length || !Number.isFinite(fromIdx) || fromIdx < 0 || fromIdx >= tracks.length) return false;
    const updates = reorderTrackOrder(tracks, fromIdx, toIdx);
    const ok = this.transact(tx => {
      for (const { id, order } of updates) {
        const el = this.doc.get(id);
        if (!el || !el.customData?.anim || !this.doc.editable(el)) continue;
        this._writeElAnim(tx, el, { ...el.customData.anim, order });
      }
      return true;
    });
    return !!ok;
  }
  /** Cascade animated tracks back-to-back in their current lane order in one undoable transaction. */
  cascadeAnimTracks(opts = {}) {
    if (this.readOnly) return false;
    const allTracks = timelineTracks(this.doc);
    const idSet = Array.isArray(opts.ids) ? new Set(opts.ids) : null;
    const tracks = idSet ? allTracks.filter(t => idSet.has(t.id)) : allTracks;
    if (!tracks.length) return false;
    const updates = cascadeTracks(tracks, opts);
    const ok = this.transact(tx => {
      for (const { id, start, order } of updates) {
        const el = this.doc.get(id);
        if (!el || !el.customData?.anim || !this.doc.editable(el)) continue;
        this._writeElAnim(tx, el, this._animWithStart(el.customData.anim, start, idSet ? null : { order }));
      }
      return true;
    });
    return !!ok;
  }
  /** Align animated tracks (specified `ids` or all tracks when omitted) to `atMs` in one undoable transaction. */
  alignAnimTracks(ids, atMs = 0) {
    if (this.readOnly) return false;
    const allTracks = timelineTracks(this.doc);
    const idSet = ids != null ? new Set(ids) : null;
    const tracks = idSet ? allTracks.filter(t => idSet.has(t.id)) : allTracks;
    if (!tracks.length) return false;
    const updates = alignTracks(tracks, atMs);
    const ok = this.transact(tx => {
      for (const { id, start } of updates) {
        const el = this.doc.get(id);
        if (!el || !el.customData?.anim || !this.doc.editable(el)) continue;
        this._writeElAnim(tx, el, this._animWithStart(el.customData.anim, start));
      }
      return true;
    });
    return !!ok;
  }
  /**
   * Update timing/preset fields on a single animated element (and its bound label) in one undoable transaction.
   * @param {string} id
   * @param {{ start?: number, duration?: number, preset?: string, easing?: string, loop?: boolean, order?: number, cueGroup?: string | null }} [patch]
   */
  setAnimTiming(id, patch = {}) {
    if (this.readOnly || typeof id !== "string") return false;
    const el = this.doc.get(id);
    if (!el || !el.customData?.anim || !this.doc.editable(el)) return false;
    const cur = el.customData.anim;
    let next = { ...cur };
    if (patch.preset !== undefined && getPreset(patch.preset)) next.preset = patch.preset;
    if (patch.easing !== undefined && getEasing(patch.easing)) next.easing = patch.easing;
    if (patch.start != null && Number.isFinite(+patch.start)) {
      next = this._animWithStart(next, +patch.start);
    }
    if (patch.duration != null && Number.isFinite(+patch.duration)) {
      next.duration = Math.min(3_600_000, Math.max(MIN_CLIP_DURATION, Math.round(+patch.duration)));
    }
    if (typeof patch.loop === "boolean") next.loop = patch.loop;
    if (patch.order != null && Number.isFinite(+patch.order)) next.order = Math.max(0, Math.round(+patch.order));
    if (patch.cueGroup !== undefined) {
      if (patch.cueGroup === null || patch.cueGroup === "") delete next.cueGroup;
      else if (typeof patch.cueGroup === "string") next.cueGroup = patch.cueGroup;
    }
    const ok = this.transact(tx => {
      this._writeElAnim(tx, el, next);
      return true;
    });
    return !!ok;
  }
  /** @param {{ explicit?: boolean }} [opts] */
  restartPlay(opts = {}) {
    const explicit = opts.explicit !== false;
    this.scrub = 0;
    this.play = { t0: this.clock(), from: 0, explicit };
    this.userTimeline = explicit;
    this.changed();
  }
  setPlayLoop(on) { this.playLoop = !!on; this.changed(); }
  setReducedMotion(on) { const v = !!on; if (this.reducedMotion !== v) { this.reducedMotion = v; this.changed(); } }
  setPlaySpeed(speed) {
    const s = Number(speed);
    if (!Number.isFinite(s) || s <= 0) return;
    const wasExplicit = this.play?.explicit !== false;
    const prevStopAt = this.play?.stopAt ?? null;
    const t = this.play ? this.time() : null;
    if (this.play && t != null) {
      this.play = { t0: this.clock(), from: t, explicit: wasExplicit, ...(prevStopAt != null ? { stopAt: prevStopAt } : {}) };
    }
    this.playSpeed = s;
    this.changed();
  }
  time() {
    if (this.play) {
      const stopAt = Number.isFinite(this.play.stopAt) ? this.play.stopAt : null;
      const dur = Math.max(this.duration(), stopAt ?? 0);
      const res = stepTimeline({
        from: this.play.from,
        elapsedMs: this.clock() - this.play.t0,
        duration: dur,
        speed: this.playSpeed,
        loop: stopAt != null ? false : this.playLoop,
        stopAt,
      });
      if (res.pausedAtCue) {
        const wasExplicit = !!this.play.explicit;
        this.play = null;
        this.scrub = res.time;
        this.userTimeline = wasExplicit;
        this.changed();
        return this.scrub;
      }
      // Transitioning out of playback bumps version once so adapters repaint the resting canvas even if time() was polled outside tick().
      if (res.ended) { this.play = null; this.scrub = null; this.userTimeline = false; this.changed(); return null; }
      return res.time;
    }
    return this.scrub;
  }

  // Adapters call this on a timer only while it says so (laser fading, playback).
  needsTick() { return !!this.play || this.laser.length > 0; }
  tick() {
    const now = this.clock();
    if (this.laser.length) this.laser = this.laser.filter(p => now - p.t < 900);
    this.changed();
  }

  // ── view ───────────────────────────────────────────────────────────────

  fit(els = this.doc.visible().filter(e => !isLabel(e)), pad = 40, { animate = true } = {}) {
    const target = !els.length
      ? { x: 40, y: 40, scale: 1 }
      : (() => {
        const b = unionBox(els.map(e => bounds(e, this.doc)));
        const scale = Math.max(0.1, Math.min(1, Math.min((this.size.w - pad * 2) / (b.w || 1), (this.size.h - pad * 2) / (b.h || 1))));
        return { scale, x: (this.size.w / scale - b.w) / 2 - b.x, y: (this.size.h / scale - b.h) / 2 - b.y };
      })();
    if (animate) this.animateViewTo(target);
    else { this.cancelCamera(); this.view = target; this.changed(); }
  }

  // ── frames as pages ────────────────────────────────────────────────────

  // The board's frames in reading order: rows top to bottom, left to right within a row.
  frames() {
    return this.doc.visible().filter(e => e.type === "frame")
      .sort((a, b) => (Math.abs(a.y - b.y) < 40 ? a.x - b.x : a.y - b.y));
  }
  // Show one frame filling the view (it becomes the current page).
  goToFrame(id, opts) {
    const fs = this.frames(), i = fs.findIndex(f => f.id === id); if (i < 0) return;
    this.frameAt = id; this.fit([fs[i]], 24, opts);
    this.flash = `${fs[i].name || "Frame"} · ${i + 1} of ${fs.length}`;
  }
  // The next (step 1) or previous (-1) frame after the current one, wrapping around.
  stepFrame(step, opts) {
    const fs = this.frames();
    if (!fs.length) { this.flash = "no frames yet: F draws one, then they're pages"; return this.changed(); }
    const i = fs.findIndex(f => f.id === this.frameAt);
    const next = i < 0 ? (step > 0 ? 0 : fs.length - 1) : (i + step + fs.length) % fs.length;
    this.goToFrame(fs[next].id, opts);
  }

  // ── keys ───────────────────────────────────────────────────────────────

  wrapFrame() {
    const members=this.selected().filter(e=>!isLabel(e));
    if (!members.length || this.readOnly || members.some(e=>!this.doc.editable(e))) return;
    const box=this.selBox();
    const frame=this.newEl("frame",{x:box.x,y:box.y,width:box.w,height:box.h,
      frameId:members.every(e=>e.frameId===members[0].frameId)?members[0].frameId:null});
    this.transact(tx=>{
      tx.add(frame);
      for (const member of members) {
        tx.get(member.id).frameId=frame.id;
        const label=this.doc.labelOf(member);
        if (label) tx.get(label.id).frameId=frame.id;
      }
    });
    this.select([frame.id]);
  }

  toggleFrameLayout() {
    const [frame]=this.selected();
    if (this.readOnly || this.sel.size!==1 || frame?.type!=="frame" || !this.doc.editable(frame)) return;
    this.transact(tx=>{
      const data=tx.get(frame.id).customData ??= {};
      if (data.autoLayout) { delete data.autoLayout; return; }
      const children=childrenOfContainer(this.doc,frame.id).filter(e=>!isLabel(e));
      const span=k=>children.length?Math.max(...children.map(e=>e[k]))-Math.min(...children.map(e=>e[k])):0;
      const row=span("x")>=span("y"), axis=row?"x":"y";
      data.autoLayout={dir:row?"row":"column"};
      children.sort((a,b)=>a[axis]-b[axis]).forEach((el,order)=>{
        const child=tx.get(el.id);
        child.customData={...child.customData,layoutChild:{...child.customData?.layoutChild,order}};
      });
    });
  }

  // `key` as GPUI names it ("a", "backspace", "left", "[", ...); m = { shift, alt, cmd, ctrl }.
  // Returns true when the editor used the key.
  key(key, m = {}) {
    if (this.text) {
      if (key === "escape") { this.commitText(); return true; }
      const k = key.toLowerCase(), mod = m.cmd || m.ctrl;
      if (mod && !m.alt && !this.text.frame) {
        if (!m.shift && k === "b") return this.toggleTextFormat("bold");
        if (!m.shift && k === "i") return this.toggleTextFormat("italic");
        if (!m.shift && k === "u") return this.toggleTextFormat("underline");
        if (m.shift && k === "x") return this.toggleTextFormat("strikethrough");
      }
      return false;   // the adapter's text input owns typing
    }
    const k = key.toLowerCase(), mod = m.cmd || m.ctrl;
    if (mod) {
      if (m.alt && !m.shift && k==="g") { this.wrapFrame(); return true; }
      if (m.alt) return false;
      if (!m.shift && k === "b") return this.toggleTextFormat("bold");
      if (!m.shift && k === "i") return this.toggleTextFormat("italic");
      if (!m.shift && k === "u") return this.toggleTextFormat("underline");
      if (m.shift && k === "x") return this.toggleTextFormat("strikethrough");
      const act = {
        z: () => (m.shift ? this.redo() : this.undo()), y: () => this.redo(),
        a: () => this.select(this.doc.visible().filter(e => !isLabel(e)).map(e => e.id)),
        d: () => this.cloneSelection(20, 20), c: () => this.copy(), x: () => this.cut(),
        v: () => this.paste(), g: () => (m.shift ? this.ungroup() : this.group()),
        "]": () => this.reorder("front"), "[": () => this.reorder("back"),
        "=": () => this.zoomAt(this.view.scale * 1.2), "-": () => this.zoomAt(this.view.scale / 1.2), 0: () => this.zoomAt(1),
        l: () => m.shift && this.toggleLock(), "'": () => this.setAppState({ grid: this.grid ? 0 : 20 }),
      }[k];
      if (!act) return false;
      act(); return true;
    }
    if (!m.alt && m.shift && k==="a") { this.toggleFrameLayout(); return true; }
    if (!m.alt && m.shift && k==="enter") { this.selectParent(); return true; }
    if (m.shift && k === "1") { this.fit(); return true; }
    if (m.shift && k === "2") { this.fit(this.selected()); return true; }
    if (m.alt) {
      const a = { a: () => this.align("left"), d: () => this.align("right"), w: () => this.align("top"), s: () => this.align("bottom"), h: () => this.align("hcenter"), v: () => this.align("vcenter") }[k];
      if (a) { a(); return true; }
    }
    if (k === "<" || (m.shift && k === ",")) { this.rotateBy(-15); return true; }
    if (k === ">" || (m.shift && k === ".")) { this.rotateBy(15); return true; }
    if (m.shift && k === "h") { this.distribute("h"); return true; }
    if (m.shift && k === "v") { this.distribute("v"); return true; }
    const tool = TOOLS.find(t => t.keys.includes(k));
    if (tool && !m.shift) { this.setTool(tool.id); return true; }
    const arrows = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[k];
    if (arrows) { const s = m.shift ? 20 : this.grid || 2; this.nudge(arrows[0] * s, arrows[1] * s); return true; }
    switch (k) {
      case "backspace": case "delete": this.deleteIds([...this.sel]); return true;
      case "escape": if (this.selecting()) this.cancelGesture(); else if (this.g?.kind === "poly") this.finishPoly(); else if (this.g) {
        // Retain pointer ownership until release so replica reconciliation runs
        // after the abandoned preview, even if a peer deleted its subject.
        if (["move","resize","rotate"].includes(this.g.kind)) this.g.cancelled=true;
        else this.cancelGesture();
      } else if (this.scopeStack.length) this.select(this.scopeIds(this.scopeStack.pop())); else { this.select([]); this.setTool("select"); this.stopPlay(); } return true;
      case "enter": {
        if (this.g?.kind === "poly") { this.finishPoly(); return true; }
        const el = this.selected()[0]; if (el) { this.beginText(el, center(bbox(el))); return true; } return false;
      }
      case "q": this.toolLock = !this.toolLock; this.flash = this.toolLock ? "tool locked" : "tool unlocked"; this.changed(); return true;
      case "c": this.cycle("strokeColor", STROKES); return true;
      case "b": this.cycle("backgroundColor", FILLS); return true;
      case "s": this.cycle("strokeStyle", STYLES); return true;
      case "w": this.cycle("strokeWidth", WIDTHS); return true;
      case "g": this.setStyle({ roughness: (this.selected()[0]?.roughness ?? this.style.roughness) ? 0 : 1 }); return true;
      case "]": this.reorder("forward"); return true;
      case "[": this.reorder("backward"); return true;
      case "space": if (!m.shift) return false; this.playToggle(); return true;   // shift-space plays the timeline
      case "pagedown": this.stepFrame(1); return true;   // frames as pages
      case "pageup": this.stepFrame(-1); return true;
      case "=": this.setStyle({ fontSize: Math.min(96, (this.selectedFont() ?? this.style.fontSize) + 4) }); return true;
      case "-": this.setStyle({ fontSize: Math.max(8, (this.selectedFont() ?? this.style.fontSize) - 4) }); return true;
    }
    return false;
  }
  selectedFont() {
    const e = this.selected()[0]; if (!e) return null;
    if (e.type === "text") return e.fontSize;
    const l = (isShape(e) || isLinear(e)) && this.doc.labelOf(e);
    return l?.fontSize ?? null;
  }

  // Picking a drawing tool clears the selection (as in Excalidraw): its handles would cover the
  // connection points an arrow aims at, and style changes then go to the next shape.
  setTool(id) {
    if (this.g?.kind === "poly") this.finishPoly();
    this.tool = id; if (id !== "select") this.hover = null;
    this.clearSnapPreview();
    if (DRAWING_TOOLS.has(id) && this.sel.size) this.select([]);
    this.changed();
  }

  // ── what to paint ──────────────────────────────────────────────────────

  // An element's drawn outline (rotation included), padded, in screen px.
  outlineCmds(el, padPx) {
    return outlineBoxCmds(this.doc, el, this.view, padPx / this.view.scale);
  }

  // The timeline time to paint at, or null for the editing view.
  paintTime() {
    const explicitPlay = !!this.play?.explicit || this.userTimeline;
    return effectiveAnimTime(this.time(), this.duration(), this.reducedMotion, explicitPlay);
  }

  displayList(theme) {
    const time = this.paintTime();
    const items = paintScene(this.doc, this.view, theme, { time: time ?? undefined, clip: this.size ? { w: this.size.w, h: this.size.h } : null, linkChips: true });
    if (this.text) { const hide = this.text.id; for (let i = items.length - 1; i >= 0; i--) if ((items[i].id === hide && items[i].t === "text") || items[i].id === hide + ":link" || items[i].id === hide + ":link-halo") items.splice(i, 1); }
    if (this.erasing.size) for (const it of items) if (this.erasing.has(it.linkChip?.el ?? it.id)) it.opacity = (it.opacity ?? 1) * 0.25;   // a shape's chip fades with it
    if (time != null) return items;   // playback: the board only
    const P = project(this.view), acc = theme.accent;
    if (this.hover && !this.sel.has(this.hover)) {
      const el = this.doc.get(this.hover);
      if (el) paintHoverHighlight(this.doc, el, this.view, theme, items);
    }
    if (this.snapPreview) paintSnapIndicator(this.doc, this.snapPreview, this.view, theme, items);
    const els = this.selected();
    if (els.length) {
      if (els.length > 1) for (const e of els) { if (isLabel(e)) continue; items.push({ t: "path", cmds: this.outlineCmds(e, 3), stroke: withAlpha(acc, 0.5), width: 1, dash: [3, 3] }); }
      const hs = this.handles();
      if (!hs.length || hs[0].kind !== "point") {
        const f = this.selFrame(6);
        if (f) items.push({ t: "path", cmds: [["M", f[0].x, f[0].y], ["L", f[1].x, f[1].y], ["L", f[2].x, f[2].y], ["L", f[3].x, f[3].y], ["L", f[0].x, f[0].y]], stroke: acc, width: 1, dash: els.some(e => e.locked) ? [4, 4] : null });
      }
      for (const h of hs) {
        if (h.kind === "rotate") {   // a small circle
          const r = 5, ring = [];
          for (let i = 0; i <= 16; i++) { const t = i / 16 * Math.PI * 2; ring.push([i ? "L" : "M", h.x + Math.cos(t) * r, h.y + Math.sin(t) * r]); }
          items.push({ t: "path", cmds: ring.slice(0, 16), fill: theme.bg });
          items.push({ t: "path", cmds: ring, stroke: acc, width: 1.5, dash: null });
          continue;
        }
        if (h.kind === "mid") {   // a bend handle: a small ring, quieter than the points
          const ring = []; for (let i = 0; i <= 16; i++) { const t = i / 16 * Math.PI * 2; ring.push([i ? "L" : "M", h.x + Math.cos(t) * 3.5, h.y + Math.sin(t) * 3.5]); }
          items.push({ t: "path", cmds: ring.slice(0, 16), fill: theme.bg });
          items.push({ t: "path", cmds: ring, stroke: withAlpha(acc, 0.7), width: 1.5, dash: null });
          continue;
        }
        const r = h.kind === "point" ? 5 : 4;
        items.push({ t: "path", cmds: rectCmds(h.x - r, h.y - r, r * 2, r * 2).slice(0, 4), fill: theme.bg });
        items.push({ t: "path", cmds: rectCmds(h.x - r, h.y - r, r * 2, r * 2), stroke: acc, width: 1.5, dash: null });
      }
    }
    if (this.g?.kind === "marquee" && this.g.lasso && this.g.dragged) {
      const { path, end } = this.g, line = [...path, [end.x, end.y]].map(([x, y], i) => [i ? "L" : "M", ...P(x, y)]);
      items.push({ t: "path", cmds: line, fill: withAlpha(acc, 0.1) });
      items.push({ t: "path", cmds: line, stroke: acc, width: 1.5, dash: null });
      items.push({ t: "path", cmds: [["M", ...P(end.x, end.y)], ["L", ...P(path[0][0], path[0][1])]], stroke: withAlpha(acc, 0.7), width: 1, dash: [4, 4] });   // how it closes
    } else if (this.g?.kind === "marquee" && this.g.dragged) {
      const a = P(this.g.start.x, this.g.start.y), z = P(this.g.end.x, this.g.end.y), b = normBox({ x: a[0], y: a[1] }, { x: z[0], y: z[1] });
      items.push({ t: "path", cmds: rectCmds(b.x, b.y, b.w, b.h).slice(0, 4), fill: withAlpha(acc, 0.1) });
      items.push({ t: "path", cmds: rectCmds(b.x, b.y, b.w, b.h), stroke: acc, width: 1, dash: null });
    }
    for (const g of this.guides) {
      const cmds = g.x != null ? [["M", ...P(g.x, g.y0)], ["L", ...P(g.x, g.y1)]] : [["M", ...P(g.x0, g.y)], ["L", ...P(g.x1, g.y)]];
      items.push({ t: "path", cmds, stroke: "#e64980", width: 1, dash: null });
    }
    if (this.laser.length > 1) {
      const now = this.clock();
      for (let i = 1; i < this.laser.length; i++) {
        const a = this.laser[i - 1], b = this.laser[i]; if (b.start) continue;
        const age = Math.min(1, (now - b.t) / 900);
        items.push({ t: "path", cmds: [["M", ...P(a.x, a.y)], ["L", ...P(b.x, b.y)]], stroke: withAlpha("#ff3b30", 1 - age), width: 4 * (1 - age) + 1, dash: null });
      }
    }
    for (const [, peer] of this.peers) {
      if (!peer.cursor) continue;
      const [x, y] = P(peer.cursor.x, peer.cursor.y);
      items.push({ t: "path", cmds: [["M", x, y], ["L", x, y + 16], ["L", x + 4.5, y + 12], ["L", x + 11, y + 12]], fill: peer.color ?? acc });
      items.push({ t: "text", x: x + 10, y: y + 14, text: peer.name ?? "?", size: 11, color: peer.color ?? acc, align: "left", lineHeight: 1.2 });
    }
    return items;
  }
}

// Give a straight two-point line a bend in its middle, a fifth of its length to the side:
// with a curve type that's a gentle arc, otherwise a corner.
function bow(c) {
  const [a, b] = [c.points[0], c.points[c.points.length - 1]], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
  if (len < 8) return;
  c.points = [a, [(a[0] + b[0]) / 2 + dy / len * len * 0.2, (a[1] + b[1]) / 2 - dx / len * len * 0.2], b];
  normalize(c);
}

// A transaction: copies of elements to change, and what they were before.
class Tx {
  constructor(doc) { this.doc = doc; this.before = new Map(); this.dirty = new Map(); }
  get(id) {
    if (this.dirty.has(id)) return this.dirty.get(id);
    const el = this.doc.getAny(id); if (!el) return null;
    this.before.set(id, clone(el));
    const c = clone(el); this.dirty.set(id, c); return c;
  }
  add(el) { const c = clone(el); this.before.set(c.id, null); this.dirty.set(c.id, c); return c; }
}

function normBox(a, b) { return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) }; }
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
