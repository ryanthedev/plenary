// @ts-check
// The pointers of a mode that only looks and taps (comment mode): one pointer that stays within the drag slop is a tap,
// told on release; past it, it pans; two pinch-zoom and pan together, and nothing that had a second finger is ever a tap.
// It moves the view and nothing else: no Editor sees the press, so nothing can be selected, drawn, undone or opened by
// it. Pure: the page feeds it canvas points, the tests call it headless.

/**
 * @typedef {{ x: number, y: number }} Point
 * @typedef {{ x: number, y: number, scale: number }} View screen = (world + view) × scale
 */

/**
 * @param {{ getView: () => View, setView: (v: View) => void, slop: (pointerType: string) => number,
 *   minScale: number, maxScale: number, onTap: (p: Point, pointerType: string) => void }} o
 */
export function createTapPan({ getView, setView, slop, minScale, maxScale, onTap }) {
  /** @type {Map<number, Point>} */
  const at = new Map();
  /** @type {{ id: number, p: Point, view: View, type: string, tap: boolean, still: boolean, moved: boolean } | null} */
  let press = null;
  /** @type {{ a: number, b: number, far: number, world: Point, scale: number } | null} */
  let pinch = null;

  const far = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  const mid = (p, q) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
  /** Go on with the pointers that are down: none, one that pans, or the first two. */
  function regroup() {
    press = pinch = null;
    const [one, two] = [...at.keys()];
    if (one === undefined) return;
    const p = /** @type {Point} */ (at.get(one)), view = { ...getView() };
    if (two === undefined) { press = { id: one, p, view, type: "touch", tap: false, still: false, moved: true }; return; }
    const q = /** @type {Point} */ (at.get(two)), c = mid(p, q);
    pinch = { a: one, b: two, far: Math.max(1, far(p, q)), world: { x: c.x / view.scale - view.x, y: c.y / view.scale - view.y }, scale: view.scale };
  }

  return {
    /**
     * @param {number} id @param {Point} p
     * @param {{ type?: string, tap?: boolean, primary?: boolean, still?: boolean }} [o] tap: false for a press that only pans (the middle
     *   button, Space held). primary: the browser's isPrimary; a new first pointer means an earlier release was missed.
     *   still: a press on something with a press of its own (a pin): alone it does nothing here, but it is a finger.
     */
    down(id, p, { type = "mouse", tap = true, primary = false, still = false } = {}) {
      if (primary) at.clear();
      at.set(id, p);
      if (at.size > 1) regroup();
      else { pinch = null; press = { id, p, view: { ...getView() }, type, tap: tap && !still, still, moved: false }; }
    },
    move(id, p) {
      if (!at.has(id)) return;
      at.set(id, p);
      if (pinch) {
        const a = /** @type {Point} */ (at.get(pinch.a)), b = /** @type {Point} */ (at.get(pinch.b)), c = mid(a, b);
        const scale = Math.max(minScale, Math.min(maxScale, pinch.scale * far(a, b) / pinch.far));
        setView({ scale, x: c.x / scale - pinch.world.x, y: c.y / scale - pinch.world.y });
      } else if (press?.id === id && !press.still) {
        if (!press.moved && far(p, press.p) < slop(press.type)) return;
        press.moved = true;
        const { view } = press;
        setView({ scale: view.scale, x: view.x + (p.x - press.p.x) / view.scale, y: view.y + (p.y - press.p.y) / view.scale });
      }
    },
    up(id, p) {
      if (!at.delete(id)) return;
      const was = press;
      if (at.size) { regroup(); return; }
      press = pinch = null;
      if (was?.tap && !was.moved && far(p, was.p) < slop(was.type)) onTap(p, was.type);
    },
    /** The browser took the pointer back: no tap. */
    cancel(id) { if (at.delete(id)) regroup(); },
    reset() { at.clear(); press = pinch = null; },
  };
}
