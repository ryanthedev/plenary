// Components in the Design Inspector, its code export, and the read-only panel that shows the same design in Dev Mode.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { createInspectPanel } from "../../web/adapters/dom/artboard-inspect.js";
import { mount } from "./inspector-harness.js";
import { installPage, restoreGlobals } from "./stub-page.js";

let page;
beforeEach(() => { page = installPage(); });
afterAll(restoreGlobals);

test("a fill and a text override are set and cleared", async () => {
  const h = await mount(page), overrides = () => h.node("inst").overrides ?? {};
  h.select("inst");
  await h.set(h.get("data-insp-override-text", "c-label"), "Buy");
  h.get("data-insp-override-fill", "c-root").click();
  const hex = h.get("data-insp-color-pop", "override-fill-c-root").all().find(e => e.classList.contains("cp-input"));
  hex.value = "#ab12cd"; hex.fire("change", { target: hex });
  expect(await h.saved()).toMatch(/#ab12cd/i);
  expect(overrides()["c-root"].style.fill.toLowerCase()).toBe("#ab12cd");
  const html = await h.click("data-insp-override-fill-clear", "c-root");
  expect(html).not.toMatch(/#ab12cd/i);
  expect(overrides()["c-root"]?.style?.fill).toBeUndefined();
  expect(overrides()["c-label"].text).toBe("Buy");
  await h.click("data-insp-override-text-clear", "c-label");
  expect(overrides()["c-label"]?.text).toBeUndefined();
});

test("variants are created from an instance, updated and deleted; the default is protected", async () => {
  const h = await mount(page), variants = () => h.ast().components.cta.variants;
  h.select("inst");
  expect(h.get("data-insp-variant-update").disabled).toBe(true);
  expect(h.get("data-insp-variant-delete").disabled).toBe(true);
  await h.click("data-insp-variant-create");
  expect(h.error("variant-name")).toContain("Name");
  await h.set(h.get("data-insp-override-text", "c-label"), "Buy");
  await h.set(h.field("variant-name"), "ghost");
  await h.click("data-insp-variant-create");
  expect(h.toasts.at(-1)).toContain("already a variant");
  await h.set(h.field("variant-name"), "buy");
  const before = h.writes;
  await h.click("data-insp-variant-create");
  await h.saved();
  expect(variants().buy["c-label"].text).toBe("Buy");
  expect(h.writes).toBe(before + 1);                             // the variant and the instance in one save
  h.S.act("board", ed => ed.undo());                            // so one undo takes both back
  await h.saved();
  expect(variants().buy).toBeUndefined();
  expect(h.node("inst").variant).toBeUndefined();
  expect(h.node("inst").overrides).toBeDefined();
  h.S.act("board", ed => ed.redo());
  await h.saved();
  expect(h.node("inst").variant).toBe("buy");
  expect(Object.keys(h.node("inst").overrides ?? {})).toEqual([]);
  await h.set(h.get("data-insp-override-text", "c-label"), "Buy now");
  await h.click("data-insp-variant-update");
  await h.saved();
  expect(variants().buy["c-label"].text).toBe("Buy now");
  await h.click("data-insp-variant-delete");
  await h.saved();
  expect(variants().buy).toBeUndefined();
  expect(variants().ghost).toBeDefined();
  expect(h.node("inst").variant ?? "default").toBe("default");
});

test("Make component shows its shortcut and only works where it can; Copy CSS gets the layer", async () => {
  let can = false, made = 0;
  const copied = [];
  const h = await mount(page, { options: { makeComponent: () => { made++; }, canMakeComponent: () => can, copyCss: t => copied.push(t) } });
  h.select("txt");
  const button = () => h.get("data-insp-make-component");
  expect(button().textContent).toContain("⌘⌥K");
  expect(button().disabled).toBe(true);
  const key = h.inspector.key();
  can = true;
  expect(h.inspector.key()).not.toBe(key);
  h.inspector.render(h.host);
  button().click();
  expect(made).toBe(1);
  h.get("data-export-css").click();
  expect(copied[0].row).toMatchObject({ nodeId: "txt", rect: h.rects.txt });
  for (const attr of ["data-export-react", "data-export-html", "data-export-jsx"]) expect(h.get(attr)).toBeDefined();
  h.select(null);
  expect(Boolean(button())).toBe(false);
});

test("Dev Mode's panel copies CSS, React and HTML and has nothing to edit", async () => {
  const h = await mount(page), copied = [];
  const panel = createInspectPanel({
    getTarget: () => ({ el: h.element(), ast: h.ast(), nodeId: "txt", rect: h.rects.txt }), getTokens: () => ({}), copyText: (text, label) => copied.push([label, text]), onExit: () => {},
  });
  panel.render(h.host);
  const before = h.ast();
  for (const b of h.host.all().filter(e => e.attrs?.["data-inspect-copy"])) b.click();
  expect(copied).toHaveLength(3);
  expect(copied.every(([, text]) => text.length > 0)).toBe(true);
  expect(h.host.all().filter(e => ["INPUT", "SELECT", "TEXTAREA"].includes(e.tagName))).toEqual([]);
  expect(h.ast()).toBe(before);
});
