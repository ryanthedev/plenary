// @ts-check
import { assertValidUiAst, canonicalJson, createComponentFromNode, detachInstance, getOrderedChildren, instantiateComponent, mergePatchObject } from "../../../packages/core/ui-ast.js";
import { keyBetween } from "../../../packages/core/fractional-index.js";

function target(doc, id, unlock = false) {
  const node = doc.nodes[id];
  if (!Object.hasOwn(doc.nodes, id)) throw new Error("Unknown node " + id);
  for (let n = node; n; n = doc.nodes[n.parentId]) {
    if (n.isDeleted) throw new Error("Deleted node " + n.id);
    if (n.provenance?.lockedByUser && !(unlock && n === node)) throw new Error("Locked node " + n.id);
    if (n.parentId === null) break;
  }
  return node;
}

function leaves(a, b, path, paths) {
  if (a === b) return;
  const record = (v) => v && typeof v === "object" && !Array.isArray(v);
  if (record(a) || record(b)) {
    const keys = new Set([...Object.keys(record(a) ? a : {}), ...Object.keys(record(b) ? b : {})]);
    if (keys.size) {
      for (const key of keys) leaves(a?.[key], b?.[key], path ? path + "." + key : key, paths);
      return;
    }
  }
  if (path) paths.add(path);
}

// Stamp once per changed node, even when a tied run needs several key changes.
function finish(doc, updates, peer) {
  const nodes = { ...doc.nodes };
  for (const next of updates) {
    const old = doc.nodes[next.id],
      prev = old?.provenance;
    const paths = new Set(prev?.humanEditedProps);
    leaves({ ...old, provenance: undefined }, { ...next, provenance: undefined }, "", paths);
    if (prev?.lockedByUser !== next.provenance?.lockedByUser) paths.add("provenance.lockedByUser");
    nodes[next.id] = {
      ...next,
      provenance: {
        ...next.provenance,
        lastEditedBy: "human",
        peer,
        lamport: (prev?.lamport ?? 0) + 1,
        humanEditedProps: [...paths],
      },
    };
  }
  const result = { ...doc, nodes };
  assertValidUiAst(result);
  return result;
}
function change(doc, id, peer, patch, unlock = false) {
  const n = target(doc, id, unlock);
  const next = { ...n, ...patch(n) };
  if (Object.hasOwn(next, "link") && next.link === undefined) delete next.link;
  return finish(doc, [next], peer);
}
export const updateNodeLayout = (d, id, patch, p) =>
  change(d, id, p, (n) => {
    const layout = { ...n.layout, ...patch };
    for (const key of Object.keys(patch)) if (patch[key] === undefined) delete layout[key];
    return { layout };
  });
export const updateNodeStyle = (d, id, patch, p) => change(d, id, p, (n) => ({ style: { ...n.style, ...patch } }));
export function updateNodeProps(d, id, patch, p) {
  const { text, link, label, icon, image, props, ...other } = patch;
  const clearLink = Object.hasOwn(patch, "link") && (link === null || link === "" || link === undefined);
  return change(d, id, p, (n) => {
    const fields = {
      ...other,
      ...props,
      ...(typeof icon === "string" ? { path: icon } : icon),
      ...(typeof image === "string" ? { src: image } : image),
    };
    if (label !== undefined && n.type === "input") fields.label = label;
    const value = text ?? (n.type === "input" ? undefined : label);
    return {
      ...(value !== undefined ? { text: value } : {}),
      ...(clearLink ? { link: undefined } : link !== undefined ? { link } : {}),
      ...(Object.keys(fields).length ? { props: { ...n.props, ...fields } } : {}),
    };
  });
}
export const renameNode = (d, id, name, p) => change(d, id, p, () => ({ name }));
export const toggleNodeVisibility = (d, id, p) => change(d, id, p, (n) => ({ visible: n.visible === false }));
export const toggleNodeLock = (d, id, p) =>
  change(d, id, p, (n) => ({ provenance: { ...n.provenance, lockedByUser: !n.provenance?.lockedByUser } }), true);
export const toggleAbsoluteBreakout = (d, id, p) =>
  change(d, id, p, (n) => ({
    layout: { ...n.layout, position: n.layout?.position === "absolute" ? "relative" : "absolute" },
  }));
export const deleteNode = (d, id, p) => change(d, id, p, () => ({ isDeleted: true }));
function instance(d, id) {
  const n = target(d, id);
  if (n.type !== "instance") throw new Error("Expected component instance " + id);
  return n;
}
export const setInstanceVariant = (d, id, variant, p) => finish(d, [{ ...instance(d, id), variant }], p);
export function setInstanceOverride(d, id, key, value, p) {
  const n = instance(d, id);
  return finish(d, [{ ...n, overrides: { ...n.overrides, [key]: mergePatchObject(n.overrides?.[key], value) } }], p);
}
export function detachNodeInstance(d, id, p) {
  target(d, id);
  const result = detachInstance(d, id);
  return finish(
    d,
    Object.values(result.nodes).filter((n) => n.id === id || !Object.hasOwn(d.nodes, n.id)),
    p,
  );
}

const children = (d, parent) => getOrderedChildren(d.nodes, parent).filter((n) => !n.isDeleted);
// Index in the live destination list after removing the moving node.
function place(d, n, parent, index, p, extra = []) {
  target(d, parent);
  const list = children(d, parent).filter((c) => c.id !== n.id);
  if (!Number.isInteger(index) || index < 0 || index > list.length) throw new Error("Invalid insertion index");
  const left = list[index - 1]?.orderKey ?? null;
  let right = list[index]?.orderKey ?? null;
  if (left !== null && left === right) {
    let end = index;
    while (list[end]?.orderKey === left) end++;
    right = list[end]?.orderKey ?? null;
    while (end > index) {
      const sibling = target(d, list[--end].id);
      right = keyBetween(left, right);
      extra.push({ ...sibling, orderKey: right });
    }
  }
  return finish(d, [{ ...n, parentId: parent, orderKey: keyBetween(left, right) }, ...extra], p);
}
export function reparentNode(d, id, parent, index, p) {
  const n = target(d, id);
  if (id === d.rootId) throw new Error("Cannot move root");
  for (let cur = target(d, parent); cur; cur = cur.parentId === null ? null : d.nodes[cur.parentId])
    if (cur.id === id) throw new Error("Cannot move into own subtree");
  return place(d, n, parent, index, p);
}
export const reorderNode = (d, id, index, p) => reparentNode(d, id, target(d, id).parentId, index, p);
function allocator(d, p) {
  const prefix = "node-" + Array.from(String(p), (c) => c.charCodeAt(0).toString(16)).join("-") + "-";
  let i = 0;
  return () => {
    while (Object.hasOwn(d.nodes, prefix + i)) i++;
    return prefix + i++;
  };
}
export function insertNode(d, parent, node, index, p) {
  return place(d, { ...node, id: allocator(d, p)() }, parent, index, p);
}
export function duplicateNode(d, id, p) {
  const n = target(d, id);
  if (id === d.rootId) throw new Error("Cannot duplicate root");
  const allocate = allocator(d, p),
    copy = { ...n, id: allocate() },
    extra = [];
  function visit(src, dst) {
    for (const child of children(d, src)) {
      const next = { ...child, id: allocate(), parentId: dst };
      extra.push(next);
      visit(child.id, next.id);
    }
  }
  visit(id, copy.id);
  return place(d, copy, n.parentId, children(d, n.parentId).indexOf(n) + 1, p, extra);
}

// ── several nodes at once ──

const containers = new Set(["artboard", "box", "grid", "button", "badge", "table"]);
const absolute = (n) => n.layout?.position === "absolute";
const inFlow = (n) => n.visible !== false && !absolute(n);

/** The nodes of `ids` in document order, without the root and without any node that goes along with a selected ancestor. */
function topmost(d, ids, check = (id) => target(d, id)) {
  const picked = new Set(ids), out = [];
  const visit = (parent) => {
    for (const n of children(d, parent)) {
      if (picked.has(n.id)) out.push(check(n.id));
      else visit(n.id);
    }
  };
  for (const id of ids) check(id);
  visit(d.rootId);
  return out;
}
function siblings(d, ids) {
  const list = topmost(d, ids);
  if (!list.length) throw new Error("Select something inside the artboard");
  if (list.some((n) => n.parentId !== list[0].parentId)) throw new Error("Select layers with the same parent");
  return list;
}
/** The live nodes of the subtree under `id`, itself first, parents before children. */
function subtree(d, id) {
  const out = [d.nodes[id]];
  for (const n of out) out.push(...children(d, n.id));
  return out;
}

export function deleteNodes(d, ids, p) {
  const list = topmost(d, ids);
  return list.length ? finish(d, list.map((n) => ({ ...n, isDeleted: true })), p) : d;
}

/** Copies of whole subtrees of `from` as children of `parent`, in order from `index`, every node with a fresh id. */
function graft(d, from, roots, parent, index, p) {
  const seen = new Set();
  let next = d;
  for (const root of roots) {
    const allocate = allocator(next, p), extra = [];
    const fresh = (n, parentId) => {
      const { provenance, commentAnchors, isDeleted, ...rest } = n;
      return { ...rest, id: allocate(), parentId };
    };
    const copy = fresh(from.nodes[root], parent);
    const pending = [[root, copy.id]];
    for (const [source, parentId] of pending) {
      if (seen.has(source)) throw new Error("The copied layers are not a tree");
      seen.add(source);
      for (const child of children(from, source)) {
        const n = fresh(child, parentId);
        extra.push(n);
        pending.push([child.id, n.id]);
      }
    }
    next = place(next, copy, parent, index++, p, extra);
  }
  return next;
}

export function duplicateNodes(d, ids, p) {
  const list = siblings(d, ids), parent = list[0].parentId;
  return graft(d, d, list.map((n) => n.id), parent, children(d, parent).indexOf(list.at(-1)) + 1, p);
}

/** The node absolute children of `id`'s parent are placed from: its nearest positioned ancestor, else the root. */
export function positionedAncestor(d, id) {
  let n = d.nodes[d.nodes[id].parentId];
  while (n.parentId !== null && !n.layout?.position) n = d.nodes[n.parentId];
  return n.id;
}
/**
 * Resizing a node its parent lays out. `size` is the new width and/or height; `hold` says, for each axis that changes,
 * which point of the node must stay: `at`, the fraction `part` along it (0 the near edge, 1 the far one).
 * @typedef {{ size: { width?: number, height?: number }, hold: { x?: { part: number, at: number }, y?: { part: number, at: number } } }} FlowResize
 */
const AXES = /** @type {const} */ ([["x", "width", "left", "right"], ["y", "height", "top", "bottom"]]);
/** The first half of a flow resize: the new size, wherever the parent's layout then puts the node. */
export function sizeInFlow(d, id, { size, hold }, p) {
  /** @type {Record<string, any>} */
  const patch = { ...size };
  for (const [axis, , start, end] of AXES) if (hold[axis]) patch[start] = patch[end] = undefined;
  return updateNodeLayout(d, id, patch, p);
}
/**
 * The whole of it: the new size, and an offset that brings the held point back from where the layout put it. The parent
 * may centre, wrap, grow or shrink, so that place is measured: `rects` are those of `sizeInFlow`'s design.
 * @param {any} d @param {string} id @param {FlowResize} resize @param {Rects} rects @param {string} p
 */
export function resizeInFlow(d, id, resize, rects, p) {
  const sized = sizeInFlow(d, id, resize, p), got = measured(rects, id), layout = { ...sized.nodes[id].layout };
  const origin = { x: got.x, y: got.y };
  let moved = false;
  for (const [axis, length, start] of AXES) {
    const held = resize.hold[axis];
    if (!held) continue;
    const by = Math.round((held.at - got[axis] - held.part * got[length]) * 100) / 100;
    if (Math.abs(by) < 0.5) continue;
    layout[start] = by;
    origin[axis] += by;
    moved = true;
  }
  if (!moved) return sized;
  const updates = [];
  if (!layout.position) {
    // Offsets it had without a position did nothing. And absolute nodes in it now measure from it: keep their place.
    layout.position = "relative";
    for (const [axis, , start, end] of AXES) if (!resize.hold[axis]) { delete layout[start]; delete layout[end]; }
    const loose = (parent) => {
      for (const n of children(d, parent)) {
        if (!absolute(n)) { if (!n.layout?.position) loose(n.id); continue; }
        const r = measured(rects, target(d, n.id).id), next = { ...n.layout };
        for (const [axis, length, start, end] of AXES) {
          if (next[start] === undefined && next[end] === undefined) continue;
          if (next[start] !== undefined && next[end] !== undefined && next[length] === undefined) next[length] = r[length];
          delete next[end];
          next[start] = r[axis] - origin[axis];
        }
        updates.push({ ...n, layout: next });
      }
    };
    loose(id);
  }
  return finish(d, [{ ...d.nodes[id], layout }, ...updates], p);
}
/** @typedef {{x:number,y:number,width:number,height:number}} Rect */
/** @typedef {{ get(id: string): Rect | null | undefined }} Rects  measured rectangles by node id, artboard pixels */
/** @param {Rects} rects @param {string} id */
function measured(rects, id) {
  const rect = rects.get(id);
  if (!rect) throw new Error("The artboard is still being laid out. Try again.");
  return rect;
}
function without(layout, ...keys) {
  const next = { ...layout };
  for (const key of keys) delete next[key];
  return next;
}

/**
 * Put sibling nodes in a new box at the first one's place. `auto` lays them out (Auto-Layout); otherwise the box only
 * groups them and everything stays where it is. Absolute nodes need their measured `rects`.
 * @param {any} d @param {string[]} ids @param {{ auto: boolean, rects: Rects }} how @param {string} p
 */
export function wrapNodes(d, ids, { auto, rects }, p) {
  const list = siblings(d, ids), parent = d.nodes[list[0].parentId];
  const index = children(d, parent.id).indexOf(list[0]);
  const parentLayout = parent.layout ?? {};
  /** @type {any} */
  let layout = { display: "flex", direction: parentLayout.direction ?? (parent.type === "grid" ? "row" : "column") };
  for (const key of ["gap", "rowGap", "columnGap", "align"]) if (parentLayout[key] !== undefined) layout[key] = parentLayout[key];
  let order = list;
  /** @type {(n: any) => any} */
  let inner = (n) => n.layout;
  if (list.every(absolute)) {
    const at = new Map(list.map((n) => [n.id, measured(rects, n.id)])), all = [...at.values()];
    const origin = measured(rects, positionedAncestor(d, list[0].id));
    const x = Math.min(...all.map((r) => r.x)), y = Math.min(...all.map((r) => r.y));
    const width = Math.max(...all.map((r) => r.x + r.width)) - x, height = Math.max(...all.map((r) => r.y + r.height)) - y;
    const frame = { position: "absolute", left: x - origin.x, top: y - origin.y };
    if (auto) {
      const spread = (pos, size) => Math.max(...all.map((r) => r[pos] + r[size] / 2)) - Math.min(...all.map((r) => r[pos] + r[size] / 2));
      const row = spread("x", "width") > spread("y", "height");
      const [pos, size] = row ? ["x", "width"] : ["y", "height"];
      order = [...list].sort((a, b) => at.get(a.id)[pos] - at.get(b.id)[pos]);
      const gaps = order.slice(1).map((n, i) => at.get(n.id)[pos] - at.get(order[i].id)[pos] - at.get(order[i].id)[size]);
      const gap = gaps.length ? Math.max(0, Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length)) : 0;
      layout = { display: "flex", direction: row ? "row" : "column", gap, ...frame };
      inner = (n) => without(n.layout, "position", "left", "top", "right", "bottom");
    } else {
      layout = { display: "block", ...frame, width, height };
      inner = (n) => ({ ...without(n.layout, "right", "bottom"), left: at.get(n.id).x - x, top: at.get(n.id).y - y });
    }
  }
  const wrapped = insertNode(d, parent.id, { type: "box", name: auto ? "Auto layout" : "Group", layout }, index, p);
  const box = Object.keys(wrapped.nodes).find((id) => !Object.hasOwn(d.nodes, id));
  let key = null;
  return finish(
    wrapped,
    order.map((n) => {
      key = keyBetween(key, null);
      const next = { ...n, parentId: box, orderKey: key }, nextLayout = inner(n);
      return nextLayout ? { ...next, layout: nextLayout } : next;
    }),
    p,
  );
}

/** Move absolute nodes by (dx, dy). @param {any} d @param {string[]} ids @param {Rects} rects @param {string} p */
export function nudgeNodes(d, ids, dx, dy, rects, p) {
  const updates = topmost(d, ids).filter(absolute).map((n) => {
    const layout = { ...n.layout };
    for (const [by, start, end, axis] of /** @type {const} */ ([[dx, "left", "right", "x"], [dy, "top", "bottom", "y"]])) {
      if (!by) continue;
      const from = typeof layout[start] === "number" ? layout[start] : measured(rects, n.id)[axis] - measured(rects, positionedAncestor(d, n.id))[axis];
      layout[start] = from + by;
      delete layout[end];
    }
    return { ...n, layout };
  });
  return updates.length ? finish(d, updates, p) : d;
}

/**
 * Move nodes one place earlier (`step` -1) or later (1) among their siblings. `flow` counts only siblings laid out in
 * the flow, so the move shows; without it every visible sibling counts (paint order). Nodes at the end stay there.
 */
export function shiftNodes(d, ids, step, p, { flow = false } = {}) {
  const list = siblings(d, ids), parent = list[0].parentId, moving = new Set(list.map((n) => n.id));
  const counts = flow ? inFlow : (n) => n.visible !== false;
  let next = d;
  for (const { id } of step < 0 ? list : [...list].reverse()) {
    const row = children(next, parent);
    let to = row.findIndex((n) => n.id === id) + step;
    while (row[to] && !counts(row[to])) to += step;
    if (row[to] && !moving.has(row[to].id)) next = reorderNode(next, id, to, p);
  }
  return next;
}

/**
 * Replay arrow presses on nodes in the flow, in the order they were made: one that is blocked at an end must not cancel
 * a later one the other way. Presses that leave every sibling where it was return `d` itself, so they make no edit.
 * @param {any} d @param {string[]} ids @param {number[]} steps  -1 or 1 each @param {string} p
 */
export function replayShifts(d, ids, steps, p) {
  if (!ids.length) return d;
  const parent = siblings(d, ids)[0].parentId, order = (doc) => children(doc, parent).map((n) => n.id).join("|");
  const next = steps.reduce((doc, step) => shiftNodes(doc, ids, step, p, { flow: true }), d);
  return order(next) === order(d) ? d : next;
}

/** Turn a node into a component and leave an instance of it in place. */
export function makeComponent(d, id, name, p) {
  for (const n of subtree(d, target(d, id).id)) target(d, n.id);
  const { doc } = createComponentFromNode(d, id, { name });
  return finish({ ...doc, nodes: { ...doc.nodes, [id]: d.nodes[id] } }, [doc.nodes[id]], p);
}

// ── clipboard ──

export const AST_MIME = "application/x-plenary-ui-ast+json";
const MAX_CLIP_BYTES = 2_000_000;

/**
 * The selected subtrees as a clipboard payload, and the text other apps get. Copying a locked node is fine: it only reads.
 * @param {any} d @param {string[]} ids @param {string} [source]  the artboard's element id: node ids mean something only there
 */
export function copyNodes(d, ids, source) {
  const list = topmost(d, ids, (id) => d.nodes[id]), nodes = {}, components = {}, lines = [];
  const need = (id) => {
    if (!id || Object.hasOwn(components, id)) return;
    components[id] = d.components[id];
    for (const n of Object.values(components[id].nodes)) need(n.componentId);
  };
  const speak = (n) => [n.text, n.props?.label, ...Object.values(n.overrides ?? {}).map((o) => o.text)].filter(Boolean);
  for (const { id } of list) {
    const visit = (n) => {
      nodes[n.id] = n;
      need(n.componentId);
      lines.push(...speak(n));
      for (const child of children(d, n.id)) visit(child);
    };
    visit(d.nodes[id]);
  }
  const text = (lines.length ? lines : list.map((n) => n.name || n.type)).join("\n");
  return { roots: list.map((n) => n.id), json: JSON.stringify({ kind: "plenary-ui-ast", version: 1, source, roots: list.map((n) => n.id), nodes, components }), text };
}

/** @param {string} json @returns {{ source?: unknown, roots: string[], nodes: Record<string, any>, components: Record<string, any> }} */
export function parseClip(json) {
  if (json.length > MAX_CLIP_BYTES) throw new Error("The copied layers are too large to paste");
  const clip = JSON.parse(json);
  const record = (v) => v && typeof v === "object" && !Array.isArray(v);
  if (clip?.kind !== "plenary-ui-ast" || clip.version !== 1 || !record(clip.nodes) || !record(clip.components)
    || !Array.isArray(clip.roots) || !clip.roots.length || !clip.roots.every((id) => typeof id === "string" && Object.hasOwn(clip.nodes, id)))
    throw new Error("The clipboard doesn't hold artboard layers");
  return clip;
}

/** Paste a parsed payload into `parent` at `index`. Everything is validated as part of the new document. */
export function pasteNodes(d, clip, parent, index, p) {
  const components = { ...d.components }, renamed = new Map();
  for (const [id, component] of Object.entries(clip.components)) {
    const mine = Object.hasOwn(components, id) ? components[id] : null;
    if (!mine) components[id] = component;
    if (!mine || canonicalJson(mine) === canonicalJson(component)) continue;
    let n = 2;
    while (Object.hasOwn(components, id + "-" + n) || Object.hasOwn(clip.components, id + "-" + n)) n++;
    renamed.set(id, id + "-" + n);
    components[id + "-" + n] = { ...component, id: id + "-" + n };
  }
  const relink = (nodes) => Object.fromEntries(Object.entries(nodes).map(([id, n]) =>
    [id, renamed.has(n?.componentId) ? { ...n, componentId: renamed.get(n.componentId) } : n]));
  if (renamed.size) {
    for (const id of Object.keys(clip.components)) {
      const key = renamed.get(id) ?? id;
      if (components[key] !== d.components[key]) components[key] = { ...components[key], nodes: relink(components[key].nodes) };
    }
  }
  return graft({ ...d, components }, { nodes: relink(clip.nodes) }, clip.roots, parent, index, p);
}

/**
 * Where a paste goes: into the selected container, after a selected leaf or a node that was itself copied, else into the
 * artboard. @param {any} d @param {string | null | undefined} selected
 * @param {string[]} [roots]  the copied nodes, when they were copied from this very artboard: another one may use the same ids
 */
export function pasteTarget(d, selected, roots = []) {
  const n = Object.hasOwn(d.nodes, selected ?? "") && !d.nodes[selected].isDeleted ? d.nodes[selected] : d.nodes[d.rootId];
  if (n.id === d.rootId || (containers.has(n.type) && !roots.includes(n.id))) return { parent: n.id, index: children(d, n.id).length };
  return { parent: n.parentId, index: children(d, n.parentId).indexOf(n) + 1 };
}

/**
 * Put an instance of `componentId`, defined in the design `source`, into `parent`. What `d` lacks of the definition and
 * of every component it uses comes along; an id that means something else in `d` gets a new one, so nothing is overwritten.
 * @param {any} d @param {any} source @param {string} componentId
 * @param {{ parent: string, index?: number, variant?: string }} at @param {string} p
 */
export function insertComponent(d, source, componentId, { parent, index, variant }, p) {
  target(d, parent);
  const components = { ...d.components }, ids = new Map();
  /** Dependencies first: equal definitions then have equal references, all the way down. @param {string} id @returns {string} */
  function bring(id) {
    if (ids.has(id)) return ids.get(id);
    if (!Object.hasOwn(source.components, id)) throw new Error("Unknown component: " + id);
    const definition = source.components[id];
    const nodes = Object.fromEntries(Object.entries(definition.nodes).map(([key, n]) =>
      [key, n.type === "instance" ? { ...n, componentId: bring(n.componentId) } : n]));
    for (let n = 1; ; n++) {
      const name = n === 1 ? id : id + "-" + n, wanted = { ...definition, id: name, nodes };
      if (!Object.hasOwn(components, name)) components[name] = wanted;
      else if (canonicalJson(components[name]) !== canonicalJson(wanted)) continue;
      ids.set(id, name);
      return name;
    }
  }
  const local = source === d ? componentId : bring(componentId);
  const nodeId = allocator(d, p)();
  const next = instantiateComponent({ ...d, components }, local, parent, { nodeId, ...(variant !== undefined && { variant }) });
  return place({ ...d, components }, next.nodes[nodeId], parent, index ?? children(d, parent).length, p);
}

/** Props like `updateNodeProps`, but a key set to undefined is removed. @param {any} d @param {string} id @param {Record<string, any>} patch @param {string} p */
export const patchNodeProps = (d, id, patch, p) =>
  change(d, id, p, (n) => {
    const props = { ...n.props, ...patch };
    for (const key of Object.keys(patch)) if (patch[key] === undefined) delete props[key];
    return { props };
  });
/** Remove style keys from a node. @param {any} d @param {string} id @param {string[]} keys @param {string} p */
export const clearNodeStyle = (d, id, keys, p) => change(d, id, p, (n) => ({ style: without(n.style, ...keys) }));
/**
 * Remove parts of what an instance overrides on one node of its component, and whatever that leaves empty.
 * @param {any} d @param {string} id @param {string} key @param {string[][]} paths  e.g. [["style","fill"], ["text"]]
 * @param {string} p
 */
export function clearInstanceOverride(d, id, key, paths, p) {
  const n = instance(d, id);
  if (!n.overrides || !Object.hasOwn(n.overrides, key)) return d;
  /** @param {any} value @param {string[]} path */
  const drop = (value, [head, ...rest]) => {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, head)) return value;
    const inner = rest.length ? drop(value[head], rest) : undefined;
    return inner === undefined || (typeof inner === "object" && !Object.keys(inner).length) ? without(value, head) : { ...value, [head]: inner };
  };
  const left = paths.reduce(drop, n.overrides[key]);
  if (left === n.overrides[key]) return d;
  const overrides = Object.keys(left).length ? { ...n.overrides, [key]: left } : without(n.overrides, key);
  return finish(d, [Object.keys(overrides).length ? { ...n, overrides } : without(n, "overrides")], p);
}
/** Show an instance as `variant`, with nothing overridden. @param {any} d @param {string} id @param {string} variant @param {string} p */
export const resetInstance = (d, id, variant, p) => finish(d, [{ ...without(instance(d, id), "overrides"), variant }], p);
