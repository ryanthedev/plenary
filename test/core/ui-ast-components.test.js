import { expect, test } from "bun:test";
import {
  UI_AST_SCHEMA, assertValidUiAst, validateUiAst, resolveUiAst, getOrderedChildren,
  createComponentFromNode, instantiateComponent, upsertComponentVariant, deleteComponentVariant,
} from "../../packages/core/ui-ast.js";
import { emitHtmlCss } from "../../packages/core/ui-ast-emit.js";

function freeze(value) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

function fixture() {
  return freeze({
    schema: UI_AST_SCHEMA, rootId: "root", width: 320, height: 200, components: {},
    nodes: {
      root: { id: "root", type: "artboard", parentId: null, orderKey: "a0" },
      card: { id: "card", type: "box", parentId: "root", orderKey: "a1", layout: { padding: 8 },
        provenance: { lockedByUser: true }, commentAnchors: ["thread"] },
      label: { id: "label", type: "text", slot: "title", text: "First", parentId: "card", orderKey: "a1" },
      glyph: { id: "glyph", type: "icon", props: { name: "user" }, parentId: "card", orderKey: "a2" },
      old: { id: "old", type: "box", isDeleted: true, parentId: "card", orderKey: "a3" },
      dead: { id: "dead", type: "box", isDeleted: true, parentId: "root", orderKey: "a4" },
      group: { id: "group", type: "box", parentId: "root", orderKey: "a2" },
    },
  });
}

test("extract, merge by slot and ID, instantiate, and reset direct and nested instances", () => {
  const source = fixture();
  const result = createComponentFromNode(source, "card", { name: "Profile Card" });
  expect(result.instanceId).toBe("card");
  expect(result.componentId).toBe("profile-card");
  expect(createComponentFromNode(source, "card", { name: "Profile Card" })).toEqual(result);
  const id = result.componentId;
  const doc = freeze(result.doc);
  const comp = doc.components[id];
  expect(comp).toMatchObject({ rootId: "card", defaultVariant: "default", variants: { default: {} } });
  expect(Object.keys(comp.nodes).sort()).toEqual(["card", "glyph", "label"]);
  expect(comp.nodes.card.parentId).toBeNull();
  expect(comp.nodes.card).not.toHaveProperty("provenance");
  expect(comp.nodes.card).not.toHaveProperty("commentAnchors");
  expect(doc.nodes.card).toMatchObject({ type: "instance", parentId: "root", orderKey: "a1",
    layout: { padding: 8 }, provenance: { lockedByUser: true }, commentAnchors: ["thread"] });
  for (const key of ["label", "glyph", "old"]) expect(doc.nodes).not.toHaveProperty(key);
  expect(emitHtmlCss(resolveUiAst(doc)).html.replaceAll("card__", "")).toBe(emitHtmlCss(source).html);
  const first = freeze(upsertComponentVariant(doc, id, "active", {
    card: { style: { fill: "#abc" } }, title: { text: "Active", style: { typography: { weight: 600 } } },
  }));
  expect(resolveUiAst(first).nodes.card__label.text).toBe("First");
  const active = freeze(upsertComponentVariant(first, id, "active", {
    title: { style: { typography: { size: 20 } } }, glyph: { props: { name: "users" } },
  }));
  const added = freeze(instantiateComponent(active, id, "root", { variant: "active" }));
  expect(instantiateComponent(active, id, "root", { variant: "active" })).toEqual(added);
  const copy = getOrderedChildren(added.nodes, "root").at(-1);
  expect(copy.type).toBe("instance");
  const resolved = resolveUiAst(added);
  expect(resolved.nodes[copy.id].style.fill).toBe("#abc");
  expect(resolved.nodes[copy.id + "__label"]).toMatchObject({
    text: "Active", style: { typography: { size: 20, weight: 600 } },
  });
  expect(resolved.nodes[copy.id + "__glyph"].props.name).toBe("users");
  const nested = freeze(instantiateComponent(added, id, "group", {
    nodeId: "nested", order: "a9", variant: "active", layout: { padding: 4 }, overrides: { title: { text: "Nested" } },
  }));
  expect(nested.nodes.nested.orderKey).toBe("a9");
  expect(resolveUiAst(nested).nodes.nested__label.text).toBe("Nested");
  const wrapper = createComponentFromNode(nested, "group", { name: "Profile Card", variantName: "base" });
  expect(wrapper.componentId).not.toBe(id);
  expect(wrapper.doc.components[wrapper.componentId].defaultVariant).toBe("base");
  const reset = deleteComponentVariant(freeze(wrapper.doc), id, "active");
  assertValidUiAst(reset);
  expect(reset.components[id].variants).not.toHaveProperty("active");
  expect(reset.nodes[copy.id]).not.toHaveProperty("variant");
  expect(reset.components[wrapper.componentId].nodes.nested).not.toHaveProperty("variant");
  expect(resolveUiAst(reset).nodes[copy.id + "__label"].text).toBe("First");
  expect(resolveUiAst(reset).nodes.group__nested__glyph.props.name).toBe("user");
});

test("component helpers reject bad references, identifiers, patches and icon overrides", () => {
  const src = fixture();
  for (const key of ["root", "missing", "dead"]) {
    expect(() => createComponentFromNode(src, key, { name: "Card" })).toThrow();
  }
  for (const options of [{ name: " " }, { name: "A", componentId: "bad id" }, { name: "A", variantName: "__proto__" }]) {
    expect(() => createComponentFromNode(src, "card", options)).toThrow();
  }
  const doc = freeze(createComponentFromNode(src, "card", { name: "Card", componentId: "c" }).doc);
  expect(() => createComponentFromNode(doc, "group", { name: "Group", componentId: "c" })).toThrow();
  for (const parent of ["absent", "dead", "card"]) expect(() => instantiateComponent(doc, "c", parent)).toThrow();
  for (const opts of [{ nodeId: "card" }, { variant: "unknown" }, { order: "!" }]) {
    expect(() => instantiateComponent(doc, "c", "root", opts)).toThrow();
  }
  expect(() => instantiateComponent(doc, "unknown", "root")).toThrow();
  expect(() => upsertComponentVariant(doc, "unknown", "new", {})).toThrow();
  expect(() => upsertComponentVariant(doc, "c", "constructor", {})).toThrow();
  expect(() => upsertComponentVariant(doc, "c", "new", { unknown: {} })).toThrow();
  expect(() => upsertComponentVariant(doc, "c", "new", { card: { style: { color: "url(x)" } } })).toThrow();
  expect(() => upsertComponentVariant(doc, "c", "new", { glyph: { props: { size: -1 } } })).toThrow();
  for (const variant of ["default", "missing"]) expect(() => deleteComponentVariant(doc, "c", variant)).toThrow();
  for (const name of ["constructor", "absent", 1, null]) {
    const patch = { glyph: { props: { name } } };
    const invalid = structuredClone(doc);
    invalid.components.c.variants.v = patch;
    expect(validateUiAst(invalid).ok).toBe(false);
    delete invalid.components.c.variants.v;
    invalid.nodes.card.overrides = patch;
    expect(validateUiAst(invalid).ok).toBe(false);
  }
});
