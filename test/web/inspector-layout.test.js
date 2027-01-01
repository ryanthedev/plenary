// The Design Inspector's sizes, places and lengths, and what it does while a design loads or the selection moves.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { parseLengthField, sizingMode } from "../../web/adapters/dom/inspector-values.js";
import { mount } from "./inspector-harness.js";
import { installPage, restoreGlobals } from "./stub-page.js";

let page;
beforeEach(() => { page = installPage(); });
afterAll(restoreGlobals);

describe("lengths", () => {
  test("px, %, rem, em and tokens are taken; anything else is not", () => {
    for (const [raw, value] of [["12", 12], ["-3", -3], ["12px", "12px"], ["50%", "50%"], ["1.5rem", "1.5rem"], ["2em", "2em"], ["var(--space-2)", "var(--space-2)"]])
      expect(parseLengthField(raw)).toEqual({ ok: true, value });
    for (const raw of ["", "abc", "12 px;", "var(--x);color:red", "var(x)", "url(x)", "1fr", "calc(1px)", "Infinity"]) expect(parseLengthField(raw).ok).toBe(false);
    expect(parseLengthField("-1rem", { min: 0 }).ok).toBe(false);
    expect(parseLengthField("-1", { min: 0 }).ok).toBe(false);
  });
  test("every spelling of a size has a mode", () => {
    expect([undefined, "hug", { mode: "hug" }, "fill", { mode: "fill" }, "100%", 12, "2rem", { mode: "fixed", value: 4 }].map(sizingMode))
      .toEqual(["auto", "hug", "hug", "fill", "fill", "fill", "fixed", "fixed", "fixed"]);
  });
  test("padding, gap, radius and width keep the unit; a bad one is refused at the field", async () => {
    const h = await mount(page);
    h.select("col");
    await h.set(h.field("pad-T"), "var(--space-2)");
    await h.set(h.field("pad-L"), "2em");
    await h.set(h.field("gap"), "1rem");
    await h.set(h.field("rad-TL"), "50%");
    const css = await h.set(h.field("w"), "80%");
    expect(h.node("col").layout).toMatchObject({ padding: { top: "var(--space-2)", right: 0, bottom: 0, left: "2em" }, gap: "1rem", width: "80%" });
    expect(h.node("col").style.radius.topLeft).toBe("50%");
    for (const part of ["var(--space-2)", "1rem", "80%"]) expect(css).toContain(part);
    const before = h.ast();
    await h.set(h.field("gap"), "1rem; color: red");
    expect(h.ast()).toBe(before);
    expect(h.error("gap")).toContain("Enter a number");
    expect(h.field("gap").value).toBe("1rem");
  });
});

describe("sizing", () => {
  test("object and literal modes are recognized, hug and fill are written as literals", async () => {
    const h = await mount(page);
    h.select("col");
    const sizing = axis => h.get("data-insp-sizing", axis);
    const chosen = axis => sizing(axis).all().find(o => o.tagName === "OPTION" && o.hasAttribute("selected"))?.value;
    expect([chosen("w"), chosen("h")]).toEqual(["fixed", "hug"]);
    expect(h.field("w").value).toBe("300");
    await h.set(sizing("w"), "fill");
    expect(h.node("col").layout.width).toBe("fill");
    const css = await h.set(sizing("w"), "hug");
    expect(h.node("col").layout.width).toBe("hug");
    expect(css).toContain("fit-content");
    await h.set(sizing("w"), "fixed");
    expect(h.node("col").layout.width).toBe(300);
    await h.set(sizing("w"), "auto");
    expect(h.node("col").layout.width).toBeUndefined();
  });
  test("the artboard itself is edited through its root layer", async () => {
    const h = await mount(page);
    h.select(null);
    await h.set(h.field("gap"), "24");
    await h.set(h.field("pad-T"), "8");
    await h.set(h.get("data-insp-sizing", "h"), "hug");
    expect(h.node("root").layout).toMatchObject({ gap: 24, padding: { top: 8 }, height: "hug" });
    expect(h.element().customData?.style).toBeUndefined();
  });
});

describe("places", () => {
  test("a flow child shows where it is laid out, and a coordinate takes it out of the flow there", async () => {
    const h = await mount(page);
    h.select("txt");
    expect(["x", "y", "w", "h"].map(k => h.field(k).value)).toEqual(["24", "40", "120", "20"]);
    expect(h.node("txt").layout?.position).toBeUndefined();
    await h.set(h.field("x"), "50");
    expect(h.node("txt").layout).toMatchObject({ position: "absolute", left: 50, top: 40 });
    await h.set(h.field("y"), "10%");
    expect(h.node("txt").layout).toMatchObject({ left: 50, top: "10%" });
  });
  test("an unmeasured child says so and stays in the flow", async () => {
    const h = await mount(page);
    h.rects = {};
    h.select("txt");
    expect(h.field("x").value).toBe("");
    await h.set(h.field("x"), "50");
    expect(h.node("txt").layout?.position).toBeUndefined();
    expect(h.error("x")).toContain("still being laid out");
  });
});

describe("guards", () => {
  test("while the design loads nothing that needs it is shown, and a kept control of a locked artboard writes nothing", async () => {
    const h = await mount(page);
    h.select(null);
    const gap = h.field("gap"), width = h.get("data-insp-sizing", "w");
    h.loaded = false;
    h.inspector.render(h.host);
    expect(Boolean(h.get("data-insp-loading"))).toBe(true);
    for (const attr of ["data-insp-sizing", "data-insp-add-bar", "data-insp-code-export", "data-insp-shadow-add"]) expect(Boolean(h.get(attr))).toBe(false);
    const before = h.ast();
    h.S.eds.board.doc.get(h.id).locked = true;
    gap.value = "9"; gap.fire("change", { target: gap });
    width.value = "hug"; width.fire("change", { target: width });
    await h.saved();
    expect(h.ast()).toBe(before);
    expect(h.toasts).toEqual([]);
  });
  test("a deleted layer's controls write nothing; no selection draws an empty panel", async () => {
    const h = await mount(page);
    h.select("txt");
    const size = h.field("font-size");
    h.S.act("board", ed => ed.transact(tx => { tx.get(h.id).isDeleted = true; }));
    h.sel = null;
    h.writes = 0;
    size.value = "30"; size.fire("change", { target: size });
    h.S.eds.board.select([]);
    h.inspector.render(h.host);
    expect(h.writes).toBe(0);
    expect(h.host.textContent).toContain("Select a UI artboard");
    expect(h.inspector.key()).toStartWith("-");
  });
  test("another target drops the errors and the open picker; what was typed is kept on the old one", async () => {
    const h = await mount(page);
    h.select("col");
    await h.set(h.field("gap"), "nope");
    await h.click("data-insp-color", "fill");
    expect(h.error("gap")).not.toBeNull();
    expect(h.get("data-insp-color-pop")).toBeDefined();
    h.select("brd");
    expect(h.error("gap")).toBeNull();
    expect(Boolean(h.get("data-insp-color-pop"))).toBe(false);
    h.select("col");
    expect(h.error("gap")).toBeNull();
  });
  test("a viewer can change nothing", async () => {
    const h = await mount(page, { role: "viewer" });
    h.select("txt");
    const controls = h.host.all().filter(e => ["INPUT", "SELECT", "TEXTAREA"].includes(e.tagName));
    expect(controls.length).toBeGreaterThan(5);
    expect(controls.every(e => e.disabled)).toBe(true);
    h.writes = 0;
    const size = h.field("font-size");
    size.value = "30"; size.fire("change", { target: size });
    expect(h.writes).toBe(0);
  });
});

describe("redraws", () => {
  test("scroll and the open picker survive; a draft postpones the redraw", async () => {
    const h = await mount(page);
    h.select("txt");
    h.get("data-insp-color", "text-color").click();
    const body = () => h.host.children.find(e => e.classList.contains("design-insp-body")), picker = h.get("data-insp-color-pop").children[0];
    body().scrollTop = 120;
    const old = body();
    expect(h.inspector.render(h.host)).toBe(true);
    expect(body() === old).toBe(false);
    expect(body().scrollTop).toBe(120);
    expect(h.get("data-insp-color-pop").children[0] === picker).toBe(true);
    const size = h.field("font-size");
    size.focus();
    expect(h.inspector.render(h.host)).toBe(true);
    const again = h.field("font-size");
    expect(page.doc.activeElement === again).toBe(true);
    again.value = "3";
    expect(h.inspector.render(h.host)).toBe(false);
    expect(h.field("font-size") === again).toBe(true);
    h.select("col");
    expect(body().scrollTop).toBe(0);
  });
  test("the key follows the design, the layer, the tokens, the lock and the layout", async () => {
    const h = await mount(page), keys = new Set();
    const note = () => { const key = h.inspector.key(); expect(h.inspector.key()).toBe(key); expect(keys.has(key)).toBe(false); keys.add(key); };
    h.select("txt"); note();
    h.select("col"); note();
    h.rects.col.width = 310; note();
    h.loaded = false; h.sel = null; note();
    h.loaded = true; note();
    h.S.act("board", ed => ed.setAppState({ tokens: { "--brand": "#123456" } }), { settings: true }); note();
    h.S.act("board", ed => ed.transact(tx => { tx.get(h.id).locked = true; })); note();
  });
  test("embedded leaves the title out", async () => {
    const h = await mount(page);
    h.select("txt");
    expect(h.host.children[0].classList.contains("design-insp-head")).toBe(true);
    h.inspector.render(h.host, { embedded: true });
    expect(h.host.children[0].classList.contains("design-insp-body")).toBe(true);
  });
  test("links list artboards and frames once per revision, and say when a target is gone", async () => {
    const h = await mount(page);
    h.select("txt");
    const options = () => h.get("data-insp-link-select").all().filter(o => o.tagName === "OPTION").map(o => o.textContent);
    expect(options()).toContain("Artboard: Page");
    await h.set(h.get("data-insp-link-select"), `#frame=${h.id}`);
    expect(h.node("txt").link).toBe(`#frame=${h.id}`);
    const { makeElement } = await import("../../packages/core/model.js");
    const key = h.inspector.key();
    h.S.act("board", ed => ed.transact(tx => tx.add(makeElement("frame", { x: 900, y: 0, width: 100, height: 100, name: "<b>Done</b>" }))));
    expect(h.inspector.key()).not.toBe(key);
    h.inspector.render(h.host);
    expect(options()).toContain("Frame: <b>Done</b>");
    expect(h.host.all().some(e => e.tagName === "B")).toBe(false);
  });
});
