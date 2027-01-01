import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { generateNKeysBetween } from "../../packages/core/fractional-index.js";
import { buildChildrenMap, detachInstance, getOrderedChildren, MAX_TREE_DEPTH, mergeUiAst, resolveUiAst, validateUiAst } from "../../packages/core/ui-ast.js";
import { emitHtmlCss, emitReactTailwind } from "../../packages/core/ui-ast-emit.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/ui-ast-emit-3f726f3.json", import.meta.url), "utf8"));
const deepFreeze = v => {
  if (v && typeof v === "object") Object.values(Object.freeze(v)).forEach(deepFreeze);
  return v;
};
const byId = (...nodes) => Object.fromEntries(nodes.map(n => [n.id, n]));
const doc = (nodes, components = {}) => ({ schema: "ui-ast-v1", rootId: "root", width: 800, height: 600, components, nodes });
const root = { id: "root", type: "artboard", parentId: null, orderKey: "a0" };
const box = (id, parentId, fields = {}) => ({ id, type: "box", parentId, orderKey: "a0", ...fields });

describe("output is what it was before", () => {
  for (const c of fixture.cases) test(c.name, () => {
    const input = deepFreeze(structuredClone(c.doc));                 // and no input is written to
    const html = emitHtmlCss(input, c.options), react = emitReactTailwind(input, c.options);
    expect(JSON.stringify(html)).toBe(JSON.stringify(c.html));
    expect(JSON.stringify(react)).toBe(JSON.stringify(c.react));
    expect(JSON.stringify(resolveUiAst(input))).toBe(JSON.stringify(c.resolved));
    if (c.detach) expect(JSON.stringify(detachInstance(input, c.detach))).toBe(JSON.stringify(c.detached));
  });

  test("the cases cover ties, deleted nodes, nested instances, variants and overrides", () => {
    const nodes = fixture.cases.flatMap(c => [c.doc, ...Object.values(c.doc.components)].flatMap(d => Object.values(d.nodes)));
    expect(nodes.some(n => n.isDeleted)).toBe(true);
    expect(nodes.some(n => n.variant)).toBe(true);
    expect(nodes.some(n => n.overrides)).toBe(true);
    expect(fixture.cases.some(c => Object.values(c.doc.components).some(d => Object.values(d.nodes).some(n => n.type === "instance")))).toBe(true);
    expect(fixture.cases.some(c => Object.values(c.doc.nodes).some((n, _i, all) => all.some(m => m !== n && m.parentId === n.parentId && m.orderKey === n.orderKey)))).toBe(true);
  });
});

describe("buildChildrenMap", () => {
  test("equals getOrderedChildren for every node: order keys, then ids, and deleted nodes for the caller to skip", () => {
    const keys = generateNKeysBetween(null, null, 5);
    const nodes = deepFreeze(byId(root, box("z", "root", { orderKey: keys[1] }), box("b", "root", { orderKey: keys[1] }), box("a", "root", { orderKey: keys[3] }),
      box("gone", "root", { orderKey: keys[0], isDeleted: true }), box("under-gone", "gone"), box("kid", "b"), box("first", "root", { orderKey: keys[0] })));
    const map = buildChildrenMap(nodes);
    expect(map.get("root").map(n => n.id)).toEqual(["first", "gone", "b", "z", "a"]);
    for (const id of Object.keys(nodes)) expect(map.get(id) ?? []).toEqual(getOrderedChildren(nodes, id));
  });

  test("no nodes, no buckets", () => expect(buildChildrenMap({}).size).toBe(0));
});

describe("still refused", () => {
  const chain = depth => byId(root, ...Array.from({ length: depth }, (_, i) => box(`n${i}`, i ? `n${i - 1}` : "root")));

  test("trees deeper than the limit, whatever order the nodes come in", () => {
    for (const order of [ns => ns, ns => ns.reverse()]) {
      const at = n => doc(Object.fromEntries(order(Object.entries(chain(n)))));
      expect(validateUiAst(at(MAX_TREE_DEPTH)).ok).toBe(true);
      const { ok, errors } = validateUiAst(at(MAX_TREE_DEPTH + 2));
      expect(ok).toBe(false);
      expect(errors.filter(e => e.includes("tree depth exceeds")).map(e => e.split(":")[0].split(".").pop()).sort()).toEqual([`n${MAX_TREE_DEPTH}`, `n${MAX_TREE_DEPTH + 1}`]);
    }
  });

  test("cycles, orphans, handler keys at any depth and unsafe CSS", () => {
    for (const nodes of [
      byId(root, box("a", "b"), box("b", "a")), byId(root, box("a", "nobody")), byId(root, box("a", "root", { style: { border: { onClick: "x" } } })),
      byId(root, box("a", "root", { style: { fill: "url(javascript:alert(1))" } })), byId(root, { ...box("a", "root"), ["__proto__x"]: 1 }),
      byId(root, box("a", "root", { layout: JSON.parse('{"__proto__": {"x": 1}}') })),
    ]) {
      const bad = doc(nodes);
      expect(validateUiAst(bad).ok).toBe(false);
      for (const run of [resolveUiAst, emitHtmlCss, emitReactTailwind, d => mergeUiAst(d, d, d), d => mergeUiAst(doc(byId(root)), doc(byId(root)), d)]) expect(() => run(bad)).toThrow();
    }
  });

  test("an instance whose expansion is too deep", () => {
    const card = { id: "card", name: "Card", rootId: "n0", nodes: { ...chain(20), n0: box("n0", null) } };
    delete card.nodes.root;
    const nested = depth => doc({ ...chain(depth), use: { id: "use", type: "instance", parentId: `n${depth - 1}`, orderKey: "a0", componentId: "card" } }, { card });
    expect(Object.keys(resolveUiAst(nested(5)).nodes).length).toBe(1 + 5 + 20);
    expect(validateUiAst(nested(20)).ok).toBe(true);
    expect(() => resolveUiAst(nested(20))).toThrow();
    expect(() => emitHtmlCss(nested(20))).toThrow();
  });
});

describe("mergeUiAst", () => {
  const base = deepFreeze(doc(byId(root, box("plain", "root", { style: { radius: 4, fill: "#ffffff" }, layout: { gap: 4 }, commentAnchors: ["c2", "c1"] }), box("both", "root", { name: "Both" }))));
  const change = (id, patch, provenance) => deepFreeze({ ...base, nodes: { ...base.nodes, [id]: { ...base.nodes[id], ...patch, provenance } } });

  test("keeps untouched nodes, in the merge's own key order, as copies", () => {
    const merged = mergeUiAst(base, change("both", { name: "Mine" }, { lastEditedBy: "human", lamport: 2 }), change("both", { text: "theirs" }, { lastEditedBy: "ai", lamport: 3 }));
    expect(JSON.stringify(merged.nodes.plain)).toBe(JSON.stringify({ id: "plain", layout: { gap: 4 }, orderKey: "a0", parentId: "root", style: { fill: "#ffffff", radius: 4 }, type: "box", commentAnchors: ["c1", "c2"] }));
    expect(merged.nodes.plain.style).not.toBe(base.nodes.plain.style);
    expect(merged.nodes.both).toMatchObject({ name: "Mine", text: "theirs", provenance: { humanEditedProps: ["name"], lamport: 3 } });
  });

  test("is commutative and idempotent", () => {
    const mine = change("both", { name: "Mine" }, { lastEditedBy: "human", lamport: 2, peer: "p" }), theirs = change("plain", { name: "Theirs" }, { lastEditedBy: "ai", lamport: 2, peer: "q" });
    const merged = mergeUiAst(base, mine, theirs);
    expect(mergeUiAst(base, theirs, mine)).toEqual(merged);
    expect(mergeUiAst(base, merged, merged)).toEqual(merged);
  });
});
