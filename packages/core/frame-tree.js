// @ts-check
import { isLabel } from "./model.js";

/** What an element in no frame gets. Shared, so finding that out allocates nothing. @type {readonly any[]} */
const NO_FRAMES = Object.freeze([]);

/** Parent first. Labels inherit the host's membership even with a stale frameId. */
export function ancestorFrames(doc, el) {
  if (isLabel(el)) el = doc.get(el.containerId) ?? el;
  if (!el.frameId) return NO_FRAMES;
  const seen = new Set([el.id]), parents = [];
  while (el.frameId && !seen.has(el.frameId)) {
    el = doc.get(el.frameId);
    if (!el || el.isDeleted || el.type !== "frame") break;
    seen.add(el.id);
    parents.push(el);
  }
  return parents;
}

const clips = f => f.customData?.frame?.clipsContent === true;

/** In painter order, outermost first. */
export function clippingAncestors(doc, el) {
  const parents = ancestorFrames(doc, el);
  return parents.length ? parents.filter(clips).reverse() : parents;
}

/**
 * `clippingAncestors` for many elements of a document that does not change meanwhile: siblings share one walk, and one
 * list. `project` turns each clipping frame into what the caller needs, once per frame.
 * @template T
 * @param {any} doc
 * @param {(frame: any) => T} project
 * @returns {(el: any) => readonly T[]}
 */
export function clipResolver(doc, project) {
  /** @type {Map<string, T>} */
  const projected = new Map();
  /** @type {Map<string, { ids: Set<string>, clips: readonly T[] }>} */
  const byParent = new Map();
  const once = f => {
    let item = projected.get(f.id);
    if (item === undefined) projected.set(f.id, item = project(f));
    return item;
  };
  return el => {
    const host = isLabel(el) ? doc.get(el.containerId) ?? el : el;
    if (!host.frameId) return NO_FRAMES;
    let entry = byParent.get(host.frameId);
    if (!entry) {
      // Walk from a stand-in child, so that the answer suits every child of this frame.
      const parents = ancestorFrames(doc, { frameId: host.frameId });
      byParent.set(host.frameId, entry = { ids: new Set(parents.map(f => f.id)), clips: parents.filter(clips).reverse().map(once) });
    }
    // In a cycle of frames the walk from a member stops at that member, so it can't share its siblings' list.
    return entry.ids.has(host.id) ? clippingAncestors(doc, host).map(once) : entry.clips;
  };
}
