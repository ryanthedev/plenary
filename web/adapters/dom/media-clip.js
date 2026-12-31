// @ts-check
import { clippingAncestors } from "../../../packages/core/containers.js";
import { frameClip, project } from "../../../packages/core/render.js";
import { flatten } from "../../../packages/core/vector-path.js";

/** Intersect convex frame outlines in screen space, then undo the media wrapper's rotation. */
export function mediaClip(elements, view, docs = null) {
  // Only visible media should mount, but a hidden frame can still clip it.
  // Resolve parents in the owning stream, even when board and notes share IDs.
  const byId = docs ? null : new Map(elements.map(el => [el.id, el]));
  return (el, rect) => {
    if (!el.frameId) return "";
    const doc = docs ? docs.find(d => d.get(el.id) === el) : byId;
    if (!doc) return "";
    const frames = clippingAncestors(doc, el);
    if (!frames.length) return "";
    let polygon = null;
    for (const f of frames) {
      const [points] = flatten(frameClip(f, project(view)).cmds);
      if (!polygon) { polygon = points; continue; }
      for (let i = 1; i < points.length && polygon.length; i++) {
        const [x, y] = points[i - 1], [X, Y] = points[i];
        const side = p => (X - x) * (p[1] - y) - (Y - y) * (p[0] - x);
        const next = [];
        let a = polygon.at(-1);
        for (const b of polygon) {
          const u = side(a), v = side(b);
          if ((u < 0) !== (v < 0)) next.push(a.map((n, j) => n + (b[j] - n) * u / (u - v)));
          if (v >= 0) next.push(b);
          a = b;
        }
        polygon = next;
      }
    }
    if (!polygon.length) return "inset(100%)";
    const c = Math.cos(rect.angle), s = Math.sin(rect.angle);
    return "polygon(" + polygon.map(([x, y]) => {
      const dx = x - rect.cx, dy = y - rect.cy;
      return (rect.w / 2 + c * dx + s * dy) + "px " + (rect.h / 2 - s * dx + c * dy) + "px";
    }).join(",") + ")";
  };
}
