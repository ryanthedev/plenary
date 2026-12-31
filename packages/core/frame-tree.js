// @ts-check
import { isLabel } from "./model.js";

/** Parent first. Labels inherit the host's membership even with a stale frameId. */
export function ancestorFrames(doc, el) {
  if (isLabel(el)) el = doc.get(el.containerId) ?? el;
  const seen = new Set([el.id]), parents = [];
  while (el.frameId && !seen.has(el.frameId)) {
    el = doc.get(el.frameId);
    if (!el || el.isDeleted || el.type !== "frame") break;
    seen.add(el.id);
    parents.push(el);
  }
  return parents;
}

/** In painter order, outermost first. */
export function clippingAncestors(doc, el) {
  return ancestorFrames(doc, el).filter(f => f.customData?.frame?.clipsContent === true).reverse();
}
