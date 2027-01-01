// @ts-check
// Where a layer inside an artboard is on the board, for the pins anchored to it (web/ports/collab.js nodeRectOf). The
// overlay measures layers in its iframe's own pixels; this turns and moves them with the artboard, without the camera.
import { artboardOf } from "../../../../packages/core/artboard.js";
import { authoredRow, projection, rowAt } from "../artboard-overlay.js";

/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */
/** The longest node id an anchor may carry (PROTOCOL.md § Records, nodeId). */
const MAX_NODE_ID = 64;
const AT_ORIGIN = { x: 0, y: 0, scale: 1 };

/**
 * The world box round a rectangle inside `el`: all four of its corners, turned about the element's centre. On a turned
 * element also the rectangle itself (`turned`), since its box no longer says where a point in it is.
 * @param {Rect & { angle?: number }} el @param {Rect} r @returns {import("../../../core/collab/records-model.js").NodeBounds}
 */
export function worldBounds(el, r) {
  const { screen } = projection(el, AT_ORIGIN);
  const corners = [[r.x, r.y], [r.x + r.width, r.y], [r.x + r.width, r.y + r.height], [r.x, r.y + r.height]].map(([x, y]) => screen({ x, y }));
  const xs = corners.map(p => p.x), ys = corners.map(p => p.y), x = Math.min(...xs), y = Math.min(...ys);
  const [origin, right, , left] = corners, edge = to => ({ x: to.x - origin.x, y: to.y - origin.y });
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y, ...(el.angle ? { turned: { origin, across: edge(right), down: edge(left) } } : {}) };
}

/**
 * An anchor's `on`, naming the layer that was hit when it is in the same board element. A layer whose id an anchor
 * can't carry leaves the comment on the artboard.
 * @template {{ stream: string, element: string }} T
 * @param {T | null} on @param {{ el: { id: string }, row: { nodeId: string } } | null} hit  artboards.hit's answer
 * @returns {T | (T & { nodeId: string }) | null}
 */
export function withNode(on, hit) {
  return on?.stream === "board" && hit?.el.id === on.element && hit.row.nodeId.length <= MAX_NODE_ID ? { ...on, nodeId: hit.row.nodeId } : on;
}

/**
 * The port's nodeRectOf over the overlay. An artboard loses its iframe when it is zoomed out or off screen, and its
 * design doesn't change by that: a layer then keeps the place it last had, so its pins stay put, until the design, its
 * size or the board's tokens change. One that never had an iframe here (a commenter's, a viewer's) is asked of `layouts`,
 * and has its place once that answers. Null when the layer is gone from the design, or isn't laid out yet.
 * @param {{ nodeRectOf(stream: string, id: string, nodeId: string): Rect | null, getAst(id: string): object | null }} overlay
 * @param {() => { get(id: string): any, appState?: any }} doc  the board's document
 * @param {Pick<ArtboardLayouts, "rectOf"> | null} [layouts]
 */
export function nodeBoundsOf(overlay, doc, layouts = null) {
  /** @type {Map<string, { version: unknown[], rects: Map<string, Rect> }>} */
  const last = new Map();
  return (stream, id, nodeId) => {
    if (stream !== "board") return null;
    const board = doc(), el = board.get(id), pointer = artboardOf(el);
    if (!pointer || el.isDeleted) { last.delete(id); return null; }
    const version = versionOf(board, el);
    const live = overlay.nodeRectOf(stream, id, nodeId);
    let known = last.get(id);
    if (known && !sameVersion(known.version, version)) { last.delete(id); known = undefined; }
    if (overlay.getAst(id)) {                                  // its current design is showing: this is the answer
      if (!known) last.set(id, known = { version, rects: new Map() });
      if (live) known.rects.set(nodeId, live); else known.rects.delete(nodeId);
    }
    const rect = live ?? known?.rects.get(nodeId) ?? (overlay.getAst(id) ? null : layouts?.rectOf(id, nodeId));
    return rect ? worldBounds(el, rect) : null;
  };
}

/** What a layout depends on: the design, the artboard's size and the board's tokens (replaced whole on every change). @returns {unknown[]} */
const versionOf = (board, el) => [artboardOf(el)?.astSha256, Math.abs(el.width), Math.abs(el.height), board.appState?.herdr?.tokens];
const sameVersion = (a, b) => a.every((v, i) => v === b[i]);

/** @typedef {import("../../../../packages/core/ui-ast.js").UiAstDocument} Ast */
/** @typedef {import("../artboard-overlay.js").LayoutRow} LayoutRow */
/** @typedef {{ rows: LayoutRow[], rects: Map<string, Rect>, nodeOf: (p: { x: number, y: number }) => LayoutRow | null }} Layout */

/** @param {Ast} ast @param {LayoutRow[]} rows @returns {Layout} */
function readLayout(ast, rows) {
  const rowById = new Map(rows.map(row => [row.nodeId, row]));
  return {
    rows, rects: new Map(rows.map(row => [row.nodeId, row.rect])),
    nodeOf: p => { const row = rowAt(rows, p); return row && authoredRow(ast, rowById, row.nodeId); },
  };
}

/** How long an artboard must stay as it is before its layout is read for the pins on it: not once per frame of a resize. */
const SETTLE_MS = 150;
/** The longest a comment waits to learn which layer was tapped. */
const TAP_MS = 5000;
/** @typedef {{ nodeId: string, world: { x: number, y: number } }} Found */

/**
 * Layouts of the artboards that carry comments, for people who have no iframe of them: commenters and viewers, and
 * anyone zoomed out. Each design is laid out once, hidden, and only when a pin or a tap asks: one at a time for pins, and
 * at once for a tap. A design that can't be laid out isn't tried again for its pins until it changes; a tap tries again.
 * @param {object} deps
 * @param {{ layout(ast: Ast, size: { width: number, height: number }): Promise<LayoutRow[]>, shownLayout(id: string): { ast: Ast, rows: LayoutRow[] } | null }} deps.overlay
 * @param {(hash: string, o?: { retry?: boolean }) => Promise<Ast>} deps.read
 * @param {() => { get(id: string): any, appState?: any }} deps.doc
 * @param {() => void} deps.changed  a layout came in: pins may move
 * @param {(ms: number) => Promise<void>} [deps.pause]
 */
export function createArtboardLayouts({ overlay, read, doc, changed, pause = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  /** @type {Map<string, { version: unknown[], layout: Layout | null }>} null: it could not be laid out */
  const kept = new Map();
  /** @type {Map<string, { version: unknown[], job: Promise<Layout | null> }>} */
  const running = new Map();
  /** @type {Set<string>} */
  const queue = new Set();
  let pumping = false, destroyed = false;

  /** @param {string} id */
  const live = id => { const el = doc().get(id); return el && !el.isDeleted && artboardOf(el) ? el : null; };
  /** @param {string} id @param {any} el @returns {{ layout: Layout | null } | null} null: not known yet */
  function known(id, el) {
    const entry = kept.get(id);
    if (entry && sameVersion(entry.version, versionOf(doc(), el))) return entry;
    return null;
  }
  /** @param {string} id @param {any} el @param {boolean} retry @returns {Promise<Layout | null>} */
  function measure(id, el, retry) {
    const version = versionOf(doc(), el), before = running.get(id);
    if (before && sameVersion(before.version, version)) return before.job;
    const job = (async () => {
      /** @type {Layout | null} */
      let layout = null;
      try {
        const ast = await read(/** @type {string} */ (version[0]), { retry });
        layout = readLayout(ast, await overlay.layout(ast, { width: Math.abs(el.width), height: Math.abs(el.height) }));
      } catch (error) {
        if (!destroyed) console.warn("Cannot lay out artboard for its comments", id, error);
      }
      if (running.get(id)?.job === job) running.delete(id);
      const now = live(id);
      if (!destroyed && now && sameVersion(version, versionOf(doc(), now))) { kept.set(id, { version, layout }); changed(); }
      return layout;
    })();
    running.set(id, { version, job });
    return job;
  }
  async function pump() {
    if (pumping) return;
    pumping = true;
    while (queue.size && !destroyed) {
      const [id] = queue, el = live(id);
      queue.delete(id);
      if (!el || known(id, el)) continue;
      const version = versionOf(doc(), el);
      await pause(SETTLE_MS);
      const now = live(id);
      if (destroyed || !now) continue;
      if (!sameVersion(version, versionOf(doc(), now))) { queue.add(id); continue; }
      if (!known(id, now)) await measure(id, now, false);
    }
    pumping = false;
  }
  return {
    /** Where a layer is in its artboard, when that is known; else asks for it. @param {string} id @param {string} nodeId @returns {Rect | null} */
    rectOf(id, nodeId) {
      const el = live(id);
      if (!el) { kept.delete(id); return null; }
      const entry = known(id, el);
      if (entry) return entry.layout?.rects.get(nodeId) ?? null;
      queue.add(id);
      void pump();
      return null;
    },
    /**
     * The layer at a world point of an artboard, whatever is drawn over it and however far out the view is. At once when
     * the layout is known, else a promise, which rejects when the design can't be laid out. `world` is where the point
     * of the design is by then: the artboard may have moved. Null for no layer there.
     * @param {string} id @param {{ x: number, y: number }} world
     * @returns {Found | null | Promise<Found | null>}
     */
    nodeAt(id, world) {
      const el = live(id);
      if (!el) return null;
      const p = projection(el, AT_ORIGIN).design(world), shown = overlay.shownLayout(id);
      const layout = shown ? readLayout(shown.ast, shown.rows) : known(id, el)?.layout;
      /** @param {Layout} known @returns {Found | null} */
      const found = known => {
        const now = live(id), nodeId = known.nodeOf(p)?.nodeId;
        return now && nodeId !== undefined ? { nodeId, world: projection(now, AT_ORIGIN).screen(p) } : null;
      };
      if (layout) return found(layout);
      return Promise.race([measure(id, el, true), pause(TAP_MS).then(() => null)]).then(got => {
        if (!got) throw new Error("This artboard's layers could not be read");
        return found(got);
      });
    },
    /** The link is back: what failed may have been the link. */
    retry() { for (const [id, { layout }] of kept) if (!layout) kept.delete(id); },
    destroy() { destroyed = true; queue.clear(); kept.clear(); },
  };
}
/** @typedef {ReturnType<typeof createArtboardLayouts>} ArtboardLayouts */
