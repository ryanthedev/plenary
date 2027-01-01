// @ts-check
import { assertValidUiAst, detachInstance, getOrderedChildren } from "../../../packages/core/ui-ast.js";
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
  return finish(d, [{ ...n, overrides: { ...n.overrides, [key]: { ...n.overrides?.[key], ...value } } }], p);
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
