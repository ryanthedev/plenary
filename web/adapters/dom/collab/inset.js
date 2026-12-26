// @ts-check
// How much of the canvas's bottom edge the page's own bars cover (web/adapters/dom/app.js → collab.setBottomInset).

/** @typedef {{ left: number, right: number, top: number, bottom: number }} Edges */

/**
 * The height, from the canvas's bottom, taken by the bars that lie across it. A bar across the bottom spans most of
 * the canvas's width; one down a side (the dock on a phone held sideways) takes none of its height.
 * @param {Edges} canvas
 * @param {Edges[]} bars
 * @param {number} [share] the part of the canvas's width a bar must span to count (the desktop toolbar counts at any width)
 */
export function bottomOverlap(canvas, bars, share = 0.5) {
  const least = (canvas.right - canvas.left) * share;
  return bars.reduce((most, r) => {
    const across = Math.min(r.right, canvas.right) - Math.max(r.left, canvas.left) >= least;
    const over = r.bottom > r.top && r.bottom > canvas.top && r.top < canvas.bottom;
    return across && over ? Math.max(most, canvas.bottom - r.top) : most;
  }, 0);
}
