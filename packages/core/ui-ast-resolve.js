// @ts-check
import { keyBetween } from "./fractional-index.js";
import {
  UI_AST_SCHEMA,
  MAX_TREE_DEPTH,
  isContainerNodeType,
  FORBIDDEN_KEYS,
  SAFE_ID_RE,
  isPlainObject,
  deepClone,
  scanForbiddenKeys,
  validateProps,
  validateNode,
  assertValidUiAst,
  throwIfInvalid,
  getOrderedChildren,
  buildChildrenMap,
  mergePatchObject,
  mergeNodePatch,
  sortObjectKeys,
} from "./ui-ast-validate.js";

/** @typedef {import("./ui-ast-validate.js").NodeStyle} NodeStyle */
/** @typedef {import("./ui-ast-validate.js").NodeLayout} NodeLayout */
/** @typedef {import("./ui-ast-validate.js").NodeOverride} NodeOverride */
/** @typedef {import("./ui-ast-validate.js").UINode} UINode */
/** @typedef {import("./ui-ast-validate.js").ComponentDef} ComponentDef */
/** @typedef {import("./ui-ast-validate.js").UiAstDocument} UiAstDocument */
/** @typedef {import("./ui-ast-validate.js").ValidationOptions} ValidationOptions */

/**
 * Allocate a deterministic, collision-free node ID for an expanded descendant node.
 * @param {string} baseId
 * @param {Set<string>} usedIds
 * @returns {string}
 */
function allocateNodeId(baseId, usedIds) {
  if (!usedIds.has(baseId)) {
    usedIds.add(baseId);
    return baseId;
  }
  let suffix = 2;
  while (usedIds.has(baseId + "_" + suffix)) suffix++;
  const next = baseId + "_" + suffix;
  usedIds.add(next);
  return next;
}

/**
 * What one call that expands instances works with.
 * @typedef {Object} Expansion
 * @property {Record<string, ComponentDef>} components
 * @property {Record<string, UINode>} outNodes
 * @property {Set<string>} usedIds
 * @property {string[]} expandedIds nodes made from a component: new combinations of values that were only valid apart
 * @property {Map<string, Map<string | null, UINode[]>>} childMaps children per component, for all its instances
 */

/**
 * @param {UiAstDocument} doc
 * @returns {Expansion}
 */
function startExpansion(doc) {
  return { components: doc.components, outNodes: {}, usedIds: new Set(Object.keys(doc.nodes)), expandedIds: [], childMaps: new Map() };
}

/**
 * Throw as `assertValidUiAst` would if an expanded node is invalid (an override may set a prop that its target's type
 * lacks). The rest was copied from a valid document, and expansion itself keeps the tree sound and its depth in bounds.
 * @param {Expansion} ex
 * @param {string} rootId
 * @param {ValidationOptions} options
 */
function assertValidExpansion(ex, rootId, options) {
  /** @type {string[]} */
  const errors = [];
  for (const id of ex.expandedIds.sort()) validateNode(id, ex.outNodes, rootId, "doc.nodes", ex.components, errors, options);
  throwIfInvalid(errors);
}

/**
 * Expand a single `instance` node into concrete primitive nodes inside `ex.outNodes`.
 * @param {UINode} instNode
 * @param {Expansion} ex
 * @param {string[]} activeStack
 * @param {number} baseDepth
 */
function expandInstanceNode(instNode, ex, activeStack, baseDepth) {
  const { components, outNodes, usedIds } = ex;
  const compId = instNode.componentId;
  if (!compId || !Object.prototype.hasOwnProperty.call(components, compId)) {
    throw new Error("Missing component reference: " + String(compId));
  }
  if (activeStack.includes(compId)) {
    throw new Error("Recursive component reference: " + [...activeStack, compId].join(" -> "));
  }
  const comp = components[compId];
  let childrenOf = ex.childMaps.get(compId);
  if (!childrenOf) ex.childMaps.set(compId, childrenOf = buildChildrenMap(comp.nodes));
  const variantName = instNode.variant ?? comp.defaultVariant;
  const variantOverrides = variantName && comp.variants ? comp.variants[variantName] : undefined;
  const instOverrides = instNode.overrides;

  // Map component-internal node IDs to expanded node IDs
  /** @type {Map<string, string>} */
  const idMap = new Map();
  idMap.set(comp.rootId, instNode.id);

  // Deterministic traversal of component subtree
  /**
   * @param {string} compNodeId
   * @param {string | null} parentExpandedId
   * @param {number} depth
   */
  function visit(compNodeId, parentExpandedId, depth) {
    if (depth > MAX_TREE_DEPTH) {
      throw new Error("Expanded tree depth exceeds maximum of " + MAX_TREE_DEPTH + " at node " + instNode.id);
    }
    const orig = comp.nodes[compNodeId];
    const isCompRoot = compNodeId === comp.rootId;
    const expandedId = isCompRoot
      ? instNode.id
      : allocateNodeId(instNode.id + "__" + compNodeId, usedIds);
    idMap.set(compNodeId, expandedId);

    let resolved = deepClone(orig);
    // 1. Apply variant overrides (slot match first, then node ID match)
    if (variantOverrides) {
      if (resolved.slot && Object.prototype.hasOwnProperty.call(variantOverrides, resolved.slot)) {
        resolved = mergeNodePatch(resolved, variantOverrides[resolved.slot]);
      }
      if (Object.prototype.hasOwnProperty.call(variantOverrides, compNodeId)) {
        resolved = mergeNodePatch(resolved, variantOverrides[compNodeId]);
      }
    }
    // 2. Apply instance overrides (slot match first, then node ID match)
    if (instOverrides) {
      if (resolved.slot && Object.prototype.hasOwnProperty.call(instOverrides, resolved.slot)) {
        resolved = mergeNodePatch(resolved, instOverrides[resolved.slot]);
      }
      if (Object.prototype.hasOwnProperty.call(instOverrides, compNodeId)) {
        resolved = mergeNodePatch(resolved, instOverrides[compNodeId]);
      }
    }

    // 3. Wire identity, placement, and instance-level properties on the component root
    resolved.id = expandedId;
    resolved.parentId = isCompRoot ? instNode.parentId : parentExpandedId;
    if (isCompRoot) {
      resolved.orderKey = instNode.orderKey;
      if (instNode.name !== undefined) resolved.name = instNode.name;
      if (instNode.isDeleted) resolved.isDeleted = true;
      if (instNode.visible !== undefined) resolved.visible = instNode.visible;
      if (instNode.link !== undefined) resolved.link = deepClone(instNode.link);
      if (instNode.layout !== undefined) {
        resolved.layout = /** @type {NodeLayout} */ (mergePatchObject(resolved.layout, instNode.layout));
      }
      if (instNode.style !== undefined) {
        resolved.style = /** @type {NodeStyle} */ (mergePatchObject(resolved.style, instNode.style));
      }
      if (instNode.provenance !== undefined) resolved.provenance = deepClone(instNode.provenance);
      if (instNode.commentAnchors !== undefined) resolved.commentAnchors = deepClone(instNode.commentAnchors);
    }

    if (resolved.type === "instance") {
      expandInstanceNode(resolved, ex, [...activeStack, compId], depth);
    } else {
      outNodes[expandedId] = resolved;
      ex.expandedIds.push(expandedId);
      for (const child of childrenOf.get(compNodeId) ?? []) {
        visit(child.id, expandedId, depth + 1);
      }
    }
  }

  visit(comp.rootId, instNode.parentId, baseDepth);
}

/**
 * Validate a UI-AST document and expand all `instance` nodes into concrete primitives.
 * Validates both the input document and what the expansion made (including depth <= 32).
 * Pure and non-mutating.
 * @param {UiAstDocument} doc
 * @param {ValidationOptions} [options]
 * @returns {UiAstDocument}
 */
export function resolveUiAst(doc, options = {}) {
  assertValidUiAst(doc, options);

  const ex = startExpansion(doc);
  const childrenOf = buildChildrenMap(doc.nodes);

  /**
   * @param {string} nodeId
   * @param {number} depth
   */
  function walk(nodeId, depth) {
    if (depth > MAX_TREE_DEPTH) {
      throw new Error("Expanded tree depth exceeds maximum of " + MAX_TREE_DEPTH);
    }
    const node = doc.nodes[nodeId];
    if (node.type === "instance") {
      expandInstanceNode(node, ex, [], depth);
      return;
    }
    ex.outNodes[nodeId] = deepClone(node);
    for (const child of childrenOf.get(nodeId) ?? []) {
      walk(child.id, depth + 1);
    }
  }

  walk(doc.rootId, 0);
  assertValidExpansion(ex, doc.rootId, options);

  return {
    schema: UI_AST_SCHEMA,
    rootId: doc.rootId,
    width: doc.width,
    height: doc.height,
    ...(doc.tokensRef !== undefined ? { tokensRef: doc.tokensRef } : {}),
    ...(doc.tokens !== undefined ? { tokens: deepClone(doc.tokens) } : {}),
    components: {},
    nodes: sortObjectKeys(ex.outNodes),
  };
}

/**
 * Detach a single `instance` node into an independent concrete subtree inside a new document.
 * Preserves resolved appearance, placement (`parentId`, `orderKey`), `id`, and `commentAnchors`.
 * Subsequent edits to `doc.components` will not affect the detached subtree.
 * Pure and non-mutating.
 * @param {UiAstDocument} doc
 * @param {string} instanceId
 * @param {ValidationOptions} [options]
 * @returns {UiAstDocument}
 */
export function detachInstance(doc, instanceId, options = {}) {
  assertValidUiAst(doc, options);
  if (typeof instanceId !== "string" || !Object.prototype.hasOwnProperty.call(doc.nodes, instanceId)) {
    throw new Error("Cannot detach: node " + JSON.stringify(instanceId) + " does not exist");
  }
  const instNode = doc.nodes[instanceId];
  if (instNode.type !== "instance") {
    throw new Error("Cannot detach: node " + JSON.stringify(instanceId) + " is not an instance (type=" + instNode.type + ")");
  }

  // Compute current depth of instanceId
  let depth = 0;
  let curr = instNode;
  while (curr.parentId !== null) {
    curr = doc.nodes[curr.parentId];
    depth++;
  }

  const ex = startExpansion(doc);
  for (const id of Object.keys(doc.nodes)) {
    if (id !== instanceId) ex.outNodes[id] = deepClone(doc.nodes[id]);
  }
  expandInstanceNode(instNode, ex, [], depth);
  assertValidExpansion(ex, doc.rootId, options);

  return {
    schema: UI_AST_SCHEMA,
    rootId: doc.rootId,
    width: doc.width,
    height: doc.height,
    ...(doc.tokensRef !== undefined ? { tokensRef: doc.tokensRef } : {}),
    ...(doc.tokens !== undefined ? { tokens: deepClone(doc.tokens) } : {}),
    components: deepClone(doc.components),
    nodes: sortObjectKeys(ex.outNodes),
  };
}

// Component authoring

/** @param {UiAstDocument} doc @param {string} id */
function requireComponent(doc, id) {
  if (typeof id !== "string" || !Object.hasOwn(doc.components, id)) throw new Error("Unknown component: " + id);
  return doc.components[id];
}

/** @param {string} key */
function checkComponentKey(key) {
  if (typeof key !== "string" || !SAFE_ID_RE.test(key) || FORBIDDEN_KEYS.has(key) || /^on[a-z]/i.test(key)) {
    throw new Error("Invalid component ID or variant name: " + key);
  }
}

/**
 * @param {UiAstDocument} doc
 * @param {string} nodeId
 * @param {{name: string, componentId?: string, variantName?: string}} options
 */
export function createComponentFromNode(doc, nodeId, { name, componentId, variantName = "default" }) {
  assertValidUiAst(doc);
  if (typeof nodeId !== "string" || nodeId === doc.rootId || !Object.hasOwn(doc.nodes, nodeId) || doc.nodes[nodeId].isDeleted) {
    throw new Error("Expected a live non-root node: " + nodeId);
  }
  if (typeof name !== "string" || !name.trim() || /\p{Cc}/u.test(name)) throw new Error("Invalid component name");
  if (componentId === undefined) {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "component";
    const base = /^on[a-z]/.test(slug) ? "component-" + slug : slug;
    componentId = allocateNodeId(base, new Set([...Object.keys(doc.components), ...FORBIDDEN_KEYS]));
  }
  checkComponentKey(componentId);
  checkComponentKey(variantName);
  if (Object.hasOwn(doc.components, componentId)) throw new Error("Component ID already in use: " + componentId);

  const next = deepClone(doc);
  /** @type {Record<string, UINode>} */
  const nodes = {};
  // Index once so extracting a large subtree does not rescan the document for each child.
  /** @type {Map<string, UINode[]>} */
  const children = new Map();
  for (const node of Object.values(next.nodes)) {
    if (node.parentId === null) continue;
    const siblings = children.get(node.parentId);
    if (siblings) siblings.push(node);
    else children.set(node.parentId, [node]);
  }
  /** @param {string} id @param {boolean} live */
  function move(id, live) {
    const node = next.nodes[id];
    delete next.nodes[id];
    if (live) nodes[id] = node;
    for (const child of children.get(id) ?? []) move(child.id, live && !child.isDeleted);
  }
  move(nodeId, true);
  const root = nodes[nodeId];
  const { parentId, orderKey, layout, provenance, commentAnchors } = root;
  root.parentId = null;
  delete root.isDeleted;
  delete root.provenance;
  delete root.commentAnchors;
  next.components[componentId] = {
    id: componentId, name, rootId: nodeId, nodes, variants: { [variantName]: {} }, defaultVariant: variantName,
  };
  next.nodes[nodeId] = {
    id: nodeId, type: "instance", componentId, parentId, orderKey,
    ...(layout && { layout }), ...(provenance && { provenance }), ...(commentAnchors && { commentAnchors }),
  };
  assertValidUiAst(next);
  return { doc: next, componentId, instanceId: nodeId };
}

/**
 * @param {UiAstDocument} doc
 * @param {string} componentId
 * @param {string} parentId
 * @param {{variant?: string, order?: string, layout?: NodeLayout, overrides?: Record<string, NodeOverride>, nodeId?: string}} [options]
 */
export function instantiateComponent(doc, componentId, parentId, { variant, order, layout, overrides, nodeId } = {}) {
  requireComponent(doc, componentId);
  const parent = doc.nodes[parentId];
  if (!Object.hasOwn(doc.nodes, parentId) || parent.isDeleted || !isContainerNodeType(parent.type)) {
    throw new Error("Expected a live container: " + parentId);
  }
  const id = nodeId === undefined ? allocateNodeId(componentId + "-instance", new Set(Object.keys(doc.nodes))) : nodeId;
  if (typeof id !== "string" || !SAFE_ID_RE.test(id)) throw new Error("Invalid node ID");
  if (Object.hasOwn(doc.nodes, id)) throw new Error("Node ID already in use: " + id);
  const orderKey = order === undefined ? keyBetween(getOrderedChildren(doc.nodes, parentId).at(-1)?.orderKey ?? null, null) : order;
  /** @type {UINode} */
  const node = { id, type: "instance", parentId, componentId, orderKey };
  if (variant !== undefined) node.variant = variant;
  if (layout !== undefined) node.layout = layout;
  if (overrides !== undefined) node.overrides = overrides;
  const next = { ...doc, nodes: { ...doc.nodes, [id]: node } };
  assertValidUiAst(next);
  return next;
}

/**
 * @param {UiAstDocument} doc
 * @param {string} componentId
 * @param {string} variantName
 * @param {Record<string, NodeOverride>} patch
 */
export function upsertComponentVariant(doc, componentId, variantName, patch) {
  const comp = requireComponent(doc, componentId);
  checkComponentKey(variantName);
  if (!isPlainObject(patch)) throw new Error("Invalid variant patch");
  const targets = new Set(Object.keys(comp.nodes));
  for (const node of Object.values(comp.nodes)) if (node.slot) targets.add(node.slot);
  const variants = { ...comp.variants };
  const updated = Object.hasOwn(variants, variantName) ? { ...variants[variantName] } : {};
  /** @type {string[]} */
  const errors = [];
  scanForbiddenKeys(patch, "patch", errors);
  if (errors.length) throw new Error(errors.join("\n"));
  for (const [key, override] of Object.entries(patch)) {
    if (!targets.has(key)) throw new Error("Unknown variant target: " + key);
    if (!isPlainObject(override)) throw new Error("Invalid override: " + key);
    updated[key] = mergePatchObject(Object.hasOwn(updated, key) ? updated[key] : {}, override);
  }
  for (const node of Object.values(comp.nodes)) {
    for (const key of [node.id, node.slot]) {
      if (key && Object.hasOwn(patch, key) && updated[key].props !== undefined) {
        validateProps(node.type, updated[key].props, "patch." + key + ".props", errors, {});
      }
    }
  }
  if (errors.length) throw new Error(errors.join("\n"));
  variants[variantName] = updated;
  const next = { ...doc, components: { ...doc.components, [componentId]: { ...comp, variants } } };
  assertValidUiAst(next);
  return next;
}

/** @param {UiAstDocument} doc @param {string} componentId @param {string} variantName */
export function deleteComponentVariant(doc, componentId, variantName) {
  const comp = requireComponent(doc, componentId);
  if (typeof variantName !== "string" || !Object.hasOwn(comp.variants ?? {}, variantName)) throw new Error("Unknown variant: " + variantName);
  if (variantName === comp.defaultVariant) throw new Error("Cannot delete the default variant");
  const next = deepClone(doc);
  delete next.components[componentId].variants[variantName];
  for (const nodes of [next.nodes, ...Object.values(next.components).map(c => c.nodes)]) {
    for (const node of Object.values(nodes)) {
      if (node.type === "instance" && node.componentId === componentId && node.variant === variantName) delete node.variant;
    }
  }
  assertValidUiAst(next);
  return next;
}
