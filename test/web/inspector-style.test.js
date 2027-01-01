// The Design Inspector's borders, shadows and type.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { isValidCssLength } from "../../packages/core/ui-ast.js";
import { patchBorder } from "../../web/adapters/dom/inspector-values.js";
import { mount } from "./inspector-harness.js";
import { installPage, restoreGlobals } from "./stub-page.js";

let page;
beforeEach(() => { page = installPage(); });
afterAll(restoreGlobals);

test("shadows are added, changed one by one and removed", async () => {
  const h = await mount(page), shadows = () => h.node("col").style?.shadows;
  h.select("col");
  await h.click("data-insp-shadow-add");
  await h.click("data-insp-shadow-add");
  expect(shadows()).toHaveLength(2);
  const first = structuredClone(shadows()[0]);
  await h.set(h.field("sh-a-1"), "40");
  await h.set(h.field("sh-y-1"), "9");
  const css = await h.click("data-insp-shadow-inset", "1");
  expect(shadows()[0]).toEqual(first);
  expect(shadows()[1]).toMatchObject({ y: 9, inset: true, color: "rgba(24, 24, 27, 0.4)" });
  expect(css).toContain("inset 0px 9px");
  h.get("data-insp-color", "shadow-1").click();
  const hex = h.get("data-insp-color-pop", "shadow-1").all().find(e => e.classList.contains("cp-input"));
  hex.value = "#ff0000"; hex.fire("change", { target: hex });
  await h.saved();
  expect(shadows()[1].color.toLowerCase()).not.toContain("24, 24, 27");
  expect(shadows()[0]).toEqual(first);
  await h.click("data-insp-shadow-remove", "0");
  expect(shadows()).toHaveLength(1);
  expect(shadows()[0].y).toBe(9);
  await h.click("data-insp-shadow-remove", "0");
  expect(shadows()).toBeUndefined();
});

test("a border's style changes without its sides' colors; one side can be edited alone", async () => {
  const h = await mount(page), border = () => h.node("brd").style.border;
  h.select("brd");
  await h.set(h.get("data-insp-border-style"), "dashed");
  expect(border()).toMatchObject({ top: { width: 1, style: "dashed", color: "#ff0000" }, left: { width: 2, style: "dashed", color: "#00ff00" } });
  h.get("data-insp-border-side", "L").click();
  const css = await h.set(h.get("data-insp-border-style"), "dotted");
  expect(border().top).toEqual({ width: 1, style: "dashed", color: "#ff0000" });
  expect(border().left).toEqual({ width: 2, style: "dotted", color: "#00ff00" });
  expect(css).toContain("2px dotted #00ff00");
  await h.set(h.field("bw-T"), "3");
  expect(border().top).toEqual({ width: 3, style: "dashed", color: "#ff0000" });
  expect(patchBorder({ width: 1, style: "solid", color: "#111" }, [1], { color: "#222" }).top).toEqual({ width: 1, style: "solid", color: "#111" });
});

test("case, decoration and fonts are saved; italic is never written", async () => {
  const h = await mount(page), type = () => h.node("txt").style.typography;
  h.select("txt");
  await h.set(h.get("data-insp-transform"), "uppercase");
  await h.set(h.get("data-insp-decoration"), "line-through");
  await h.set(h.get("data-insp-font"), "Georgia, serif");
  expect(type()).toMatchObject({ size: 16, transform: "uppercase", decoration: "line-through", fontFamily: "Georgia, serif" });
  await h.set(h.get("data-insp-font"), "custom");
  await h.set(h.field("font-custom"), "x; } body { color: red");
  expect(h.error("font-custom")).toContain("separated by commas");
  const css = await h.set(h.field("font-custom"), "Brand Sans, sans-serif");
  expect(type().fontFamily).toBe("Brand Sans, sans-serif");
  for (const part of ["Brand Sans", "uppercase", "line-through"]) expect(css).toContain(part);
  await h.set(h.field("font-size"), "1.5rem");
  expect(isValidCssLength(type().size)).toBe(true);
  const italic = h.get("data-insp-italic-unsupported");
  expect(italic.disabled).toBe(true);
  expect(italic.attrs.title).toContain("can't store italic");
  expect(type()).not.toHaveProperty("italic");
});
