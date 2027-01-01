// The component library: what the board defines, insertion across artboards, and named variants.
import { afterAll, describe, expect, test } from "bun:test";
import { createUiArtboard } from "../../web/adapters/dom/artboard-edit.js";
import { insertComponent, makeComponent } from "../../web/adapters/dom/artboard-author.js";
import { assertValidUiAst, instantiateComponent, upsertComponentVariant } from "../../packages/core/ui-ast.js";
import { attr, dockHarness, find, findAll } from "./dock-harness.js";
import { restoreGlobals } from "./stub-page.js";

afterAll(restoreGlobals);

/** A starter design whose `card` is the component Card, with a `loud` variant. */
async function library(h, title, text) {
  const probe = await createUiArtboard(h.S, { title: `${title} seed` });
  await h.settle();
  let ast = makeComponent(h.getAst(probe.id), "card", "Card", "p");
  const id = Object.keys(ast.components)[0], target = ast.components[id].rootId;
  ast = upsertComponentVariant(ast, id, "loud", { [target]: { style: { fill: text } } });
  h.S.act("board", ed => ed.deleteIds([probe.id]));
  const el = await createUiArtboard(h.S, { title, ast });
  await h.settle();
  return { id: el.id, component: id };
}
const instances = ast => Object.values(ast.nodes).filter(n => n.type === "instance" && !n.isDeleted);

describe("insertComponent", () => {
  async function designs() {
    const h = dockHarness(), a = await library(h, "A", "#ff0000"), b = await library(h, "B", "#00ff00");
    return { a: h.getAst(a.id), b: h.getAst(b.id), id: a.component };
  }

  test("an equal definition is reused, a different one under the same id is renamed", async () => {
    const { a, b, id } = await designs();
    const same = insertComponent(a, structuredClone(a), id, { parent: a.rootId, variant: "loud" }, "p");
    expect(Object.keys(same.components)).toEqual([id]);
    const both = insertComponent(a, b, id, { parent: a.rootId }, "p");
    expect(both.components[id]).toEqual(a.components[id]);
    expect(Object.keys(both.components)).toEqual([id, `${id}-2`]);
    expect(instances(both).at(-1).componentId).toBe(`${id}-2`);
    const again = insertComponent(both, b, id, { parent: a.rootId }, "p");
    expect(Object.keys(again.components)).toEqual([id, `${id}-2`]);
    for (const d of [same, both, again]) assertValidUiAst(d);
  });

  test("the components a component uses come along, their references with them", async () => {
    const { a, b, id } = await designs();
    // In `b`, a second component holds an instance of the first.
    let nested = instantiateComponent(b, id, b.rootId, { nodeId: "inner" });
    nested = makeComponent({ ...nested, nodes: { ...nested.nodes, inner: { ...nested.nodes.inner, parentId: b.rootId } } }, "inner", "Wrapper", "p");
    const outer = Object.keys(nested.components).find(k => k !== id);
    const next = insertComponent(a, nested, outer, { parent: a.rootId }, "p");
    assertValidUiAst(next);
    expect(next.components[id]).toEqual(a.components[id]);
    expect(Object.values(next.components[outer].nodes).filter(n => n.type === "instance").map(n => n.componentId)).toEqual([`${id}-2`]);
    expect(() => insertComponent(a, b, "nope", { parent: a.rootId }, "p")).toThrow("Unknown component");
  });
});

describe("library panel", () => {
  const open = h => { h.dock.setTab("components"); h.render(); };
  const row = (h, l) => attr(h.host, "data-component-row", `${l.id}:${l.component}`);

  test("lists every artboard's components with their variant count, and tells loading from failed", async () => {
    const h = dockHarness(), a = await library(h, "Alpha <b>", "#ff0000"), b = await library(h, "Beta", "#00ff00");
    const waiting = await createUiArtboard(h.S, { title: "Waiting" }), broken = await createUiArtboard(h.S, { title: "Broken" });
    h.states.set(waiting.id, { status: "loading", ast: null, hash: null });
    h.states.set(broken.id, { status: "failed", ast: null, hash: null });
    open(h);
    expect(attr(h.host, "data-component-source", a.id).textContent).toContain("Alpha <b>");
    expect(find(h.host, e => e.tagName === "B")).toBeUndefined();
    for (const l of [a, b]) expect(row(h, l).textContent).toContain("2 variants");
    expect(attr(h.host, "data-component-source", waiting.id).textContent).toContain("Loading");
    expect(attr(h.host, "data-component-source", broken.id).textContent).toContain("could not be loaded");
  });

  test("inserts into the active artboard; the definition comes along; one undo takes it back", async () => {
    const h = dockHarness(), a = await library(h, "A", "#ff0000"), target = await createUiArtboard(h.S, { title: "Target" });
    await h.settle();
    h.S.eds.board.select([]);
    open(h);
    expect(attr(h.host, "data-component-insert").disabled).toBe(true);
    const before = h.getAst(target.id);
    h.select(target.id);
    h.render();
    const pick = attr(h.host, "data-component-variant");
    pick.value = "loud";
    pick.fire("change");
    attr(h.host, "data-component-insert").click();
    await h.settle();
    const after = h.getAst(target.id);
    assertValidUiAst(after);
    expect(h.toasts).toEqual([]);
    expect(instances(after).map(n => [n.componentId, n.variant])).toEqual([[a.component, "loud"]]);
    expect(h.S.connection.element("board", target.id).customData.artboard.astSha256).toBe(h.S.eds.board.doc.get(target.id).customData.artboard.astSha256);
    await h.S.act("board", ed => ed.undo());
    await h.settle();
    expect(instances(h.getAst(target.id))).toEqual([]);
    expect(Object.keys(h.getAst(target.id).nodes).filter(k => !h.getAst(target.id).nodes[k].isDeleted).sort()).toEqual(Object.keys(before.nodes).sort());
  });

  test("a variant is created, edited and deleted; its instances fall back; the default can't be deleted", async () => {
    const h = dockHarness(), a = await library(h, "A", "#ff0000");
    h.select(a.id);
    open(h);
    attr(h.host, "data-component-open").click();
    expect(attr(row(h, a), "data-variant-delete", "default")).toBeUndefined();
    expect(attr(row(h, a), "data-variant-delete", "loud")).toBeDefined();

    attr(h.host, "data-variant-new").click();
    const type = (name, value, key) => { const el = attr(h.host, name, key); el.value = value; el.fire("input"); };
    type("data-variant-name", "quiet");
    type("data-variant-field", "#0000ff", "fill");
    attr(h.host, "data-variant-save").click();
    await h.settle();
    h.render();
    const component = () => h.getAst(a.id).components[a.component];
    expect(component().variants.quiet).toEqual({ [component().rootId]: { style: { fill: "#0000ff" } } });
    expect(attr(h.host, "data-variant-form")).toBeUndefined();

    attr(h.host, "data-variant-edit", "quiet").click();
    expect(attr(h.host, "data-variant-field", "fill").value).toBe("#0000ff");
    const visible = attr(h.host, "data-variant-field", "visible");
    visible.checked = false;
    visible.fire("change");
    attr(h.host, "data-variant-save").click();
    await h.settle();
    h.render();
    expect(component().variants.quiet[component().rootId]).toEqual({ style: { fill: "#0000ff" }, visible: false });

    expect(await h.actions.insert(a.id, a.component, "quiet")).toBe(true);
    await h.settle();
    h.render();
    attr(h.host, "data-variant-delete", "quiet").click();
    await h.settle();
    assertValidUiAst(h.getAst(a.id));
    expect(component().variants.quiet).toBeUndefined();
    expect(instances(h.getAst(a.id)).every(n => n.variant !== "quiet")).toBe(true);
    expect(await h.actions.deleteVariant(a.id, a.component, component().defaultVariant ?? "default")).toBe(false);
    expect(h.toasts.length).toBe(1);
  });

  test("the default variant is protected in the panel and in the write, also one a design names itself", async () => {
    const h = dockHarness(), a = await library(h, "A", "#ff0000");
    h.select(a.id);
    open(h);
    attr(h.host, "data-component-open").click();
    expect(attr(h.host, "data-variant-edit", "default")).toBeUndefined();
    expect(attr(h.host, "data-variant-edit", "loud")).toBeDefined();
    const before = h.S.eds.board.doc.get(a.id).customData.artboard.astSha256, root = h.getAst(a.id).components[a.component].rootId;
    expect(await h.actions.saveVariant(a.id, a.component, "default", { [root]: { style: { fill: "#123456" } } })).toBe(false);
    expect(h.toasts.at(-1)).toContain("protected");
    expect(h.S.eds.board.doc.get(a.id).customData.artboard.astSha256).toBe(before);

    const doc = structuredClone(h.getAst(a.id));
    doc.components[a.component].defaultVariant = "loud";
    const own = await createUiArtboard(h.S, { title: "Own default", ast: doc });
    await h.settle();
    expect(await h.actions.saveVariant(own.id, a.component, "loud", { [root]: { style: { fill: "#123456" } } })).toBe(false);
    expect(await h.actions.deleteVariant(own.id, a.component, "loud")).toBe(false);
  });

  test("a chosen variant that is deleted, here or by somebody else, is never inserted, nor one made later under its name", async () => {
    for (const how of ["panel", "elsewhere"]) {
      const h = dockHarness(), a = await library(h, "A", "#ff0000"), target = await createUiArtboard(h.S, { title: "Target" });
      await h.settle();
      h.select(target.id);
      open(h);
      attr(h.host, "data-component-open").click();
      const pick = attr(h.host, "data-component-variant");
      pick.value = "loud";
      pick.fire("change");
      if (how === "panel") attr(h.host, "data-variant-delete", "loud").click(); else await h.actions.deleteVariant(a.id, a.component, "loud");
      await h.settle();
      h.render();
      // Something that still asks for it is refused; the panel now inserts the default.
      const before = h.S.eds.board.doc.get(target.id).customData.artboard.astSha256;
      expect(await h.actions.insert(a.id, a.component, "loud")).toBe(false);
      expect(h.toasts.at(-1)).toContain('"loud" is gone');
      expect(h.S.eds.board.doc.get(target.id).customData.artboard.astSha256).toBe(before);
      await h.actions.saveVariant(a.id, a.component, "loud", {}, { create: true });
      await h.settle();
      h.render();
      attr(h.host, "data-component-insert").click();
      await h.settle();
      assertValidUiAst(h.getAst(target.id));
      expect(instances(h.getAst(target.id)).map(n => n.variant ?? "default")).toEqual(["default"]);
    }
  });

  test("a board with more designs than the page keeps lists and inserts every component, and drops no design in use", async () => {
    const N = 70, h = dockHarness({ store: {} }), seed = dockHarness(), a = await library(seed, "Seed", "#ff0000");
    const base = seed.getAst(a.id), ids = [];
    for (let i = 0; i < N; i++) {
      const ast = structuredClone(base);
      ast.components[a.component].name = `Card ${i}`;
      ids.push((await createUiArtboard(h.S, { title: `Page ${i}`, ast })).id);
    }
    await h.settle();
    const fetched = [], fetch = h.S.fetchAstBytes, lost = h.S.eds.board.doc.get(ids[N - 1]).customData.artboard.astSha256;
    h.S.fetchAstBytes = async hash => { fetched.push(hash); if (hash === lost) throw new Error("missing blob"); return fetch(hash); };
    open(h);
    expect(h.host.textContent).toContain("Loading this design");
    const source = id => attr(h.host, "data-component-source", id);
    for (let i = 0; i < 20; i++) { await h.settle(); h.render(); }
    expect(ids.filter(id => source(id)?.attrs["data-source-status"] !== "ready")).toEqual([ids[N - 1]]);
    expect(source(ids[N - 1]).textContent).toContain("could not be loaded");
    for (let i = 0; i < N - 1; i++) expect(source(ids[i]).textContent).toContain(`Card ${i}`);
    expect(new Set(fetched).size).toBe(fetched.length);                // each at most once
    expect(h.store.size).toBe(64);
    const unkept = ids.slice(0, N - 1).find(id => !h.store.has(h.S.eds.board.doc.get(id).customData.artboard.astSha256));
    const into = ids.find(id => h.store.has(h.S.eds.board.doc.get(id).customData.artboard.astSha256));
    h.select(into);
    expect(await h.actions.insert(unkept, a.component)).toBe(true);
    await h.settle();
    const sha = h.S.eds.board.doc.get(into).customData.artboard.astSha256, after = await h.store.read(sha);
    assertValidUiAst(after);
    expect(instances(after).length).toBe(instances(base).length + 1);
  });

  test("a name that is taken or not allowed is refused, and the form stays", async () => {
    const h = dockHarness(), a = await library(h, "A", "#ff0000");
    open(h);
    attr(h.host, "data-component-open").click();
    attr(h.host, "data-variant-new").click();
    for (const name of ["loud", "", "two words"]) {
      const el = attr(h.host, "data-variant-name");
      el.value = name;
      el.fire("input");
      attr(h.host, "data-variant-save").click();
      await h.settle();
    }
    expect(h.toasts.length).toBe(3);
    expect(attr(h.host, "data-variant-name").value).toBe("two words");
    expect(Object.keys(h.getAst(a.id).components[a.component].variants)).not.toContain("two words");
  });

  test("Make component follows what the page allows", () => {
    let can = false, made = 0;
    const h = dockHarness({ makeComponent: () => { made++; }, canMakeComponent: () => can });
    open(h);
    expect(attr(h.host, "data-component-make").disabled).toBe(true);
    can = true;
    h.render();
    attr(h.host, "data-component-make").click();
    expect(made).toBe(1);
    expect(findAll(h.host, e => "data-components-empty" in (e.attrs ?? {})).length).toBe(1);
  });
});
