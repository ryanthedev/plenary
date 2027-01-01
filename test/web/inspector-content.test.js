// The Design Inspector's editors for icons, pictures, avatars, inputs, dividers and tables.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { createImageImporter, MAX_DESIGN_IMAGE_BYTES, MAX_IMAGE_SOURCE_BYTES } from "../../web/adapters/dom/image-import.js";
import { isValidImageSrc } from "../../packages/core/ui-ast.js";
import { PNG, mount } from "./inspector-harness.js";
import { installPage, restoreGlobals } from "./stub-page.js";

let page;
beforeEach(() => { page = installPage(); });
afterAll(restoreGlobals);
const HOSTILE = `"><img src=x onerror=alert(1)>`;
const png = (size = 64) => { const b = new Uint8Array(size); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b; };

test("an icon is found by name and given a size, a stroke and a color", async () => {
  const h = await mount(page);
  h.select("ico");
  const search = h.get("data-insp-icon-search");
  search.value = "trash"; search.fire("input", { target: search });
  const shown = h.host.all().filter(e => e.attrs?.["data-insp-icon"] && !e.hidden).map(e => e.attrs["data-insp-icon"]);
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.every(n => n.includes("trash"))).toBe(true);
  await h.click("data-insp-icon", shown[0]);
  expect(h.get("data-insp-icon-search") === search).toBe(true);
  await h.set(h.field("icon-size"), "32");
  const html = await h.set(h.field("icon-stroke"), "1.5");
  expect(h.node("ico").props).toEqual({ name: shown[0], size: 32, strokeWidth: 1.5 });
  expect(html).toContain('stroke-width="1.5"');
  h.get("data-insp-color", "icon-color").click();
  const hex = h.get("data-insp-color-pop", "icon-color").all().find(e => e.classList.contains("cp-input"));
  hex.value = "#ff0000"; hex.fire("change", { target: hex });
  expect(await h.saved()).toMatch(/#ff0000/i);
});

test("a picture comes from a file or an address as stored data; a refused one changes nothing", async () => {
  const asked = [];
  const importImage = async source => { asked.push(source); if (source === "https://no.example/a.png") throw new Error("no.example can't be read"); return source === "https://raw.example/a.png" ? source : PNG; };
  const h = await mount(page, { options: { importImage } });
  h.select("img");
  const file = new File([png()], "a.png", { type: "image/png" }), input = h.get("data-insp-image-file");
  input.fire("change", { target: { files: [file], value: "a.png" } });
  expect(await h.saved()).toContain(PNG);
  expect(asked).toEqual([file]);
  await h.set(h.field("alt"), HOSTILE);
  const html = await h.set(h.get("data-insp-fit"), "contain");
  expect(h.node("img").props).toEqual({ src: PNG, alt: HOSTILE, objectFit: "contain" });
  expect(html).toContain("object-fit: contain");
  expect(html).not.toContain(HOSTILE);
  const before = h.ast();
  await h.set(h.field("src"), "https://no.example/a.png");
  expect(h.error("src")).toContain("can't be read");
  await h.set(h.field("src"), "https://raw.example/a.png");
  expect(h.error("src")).toContain("can't be stored");
  expect(h.ast()).toBe(before);
  await h.click("data-insp-image-remove");
  expect(h.node("img").props.src).toBeUndefined();
});

test("an avatar has initials, a picture and a size", async () => {
  const h = await mount(page, { options: { importImage: async () => PNG } });
  h.select("ava");
  await h.set(h.field("initials"), "TOOLONG");
  expect(h.error("initials")).toContain("4 letters");
  await h.set(h.field("initials"), "RT");
  expect(await h.set(h.field("avatar-size"), "64")).toContain("RT");
  expect(await h.set(h.field("src"), "https://ok.example/me.png")).toContain(PNG);
  expect(h.node("ava").props).toEqual({ initials: "RT", size: 64, src: PNG });
});

test("an input's label, placeholder, type, value and disabled state", async () => {
  const h = await mount(page);
  h.select("inp");
  await h.set(h.field("input-label"), HOSTILE);
  await h.set(h.field("input-placeholder"), "you@work");
  await h.set(h.field("input-value"), "a@b.c");
  for (const type of ["password", "search", "number", "text", "email"]) expect(await h.set(h.get("data-insp-input-type"), type)).toContain(`type="${type}"`);
  const html = await h.click("data-insp-input-disabled");
  expect(h.node("inp").props).toEqual({ label: HOSTILE, placeholder: "you@work", value: "a@b.c", inputType: "email", disabled: true });
  expect(html).toContain("disabled");
  expect(html).not.toContain(HOSTILE);
  expect(h.host.all().some(e => e.tagName === "IMG")).toBe(false);
});

test("a divider turns, and its length turns with it", async () => {
  const h = await mount(page);
  h.select("div");
  await h.click("data-insp-orientation", "vertical");
  expect(h.node("div").props.orientation).toBe("vertical");
  expect(h.node("div").layout).toMatchObject({ height: "fill" });
  expect(h.node("div").layout.width).toBeUndefined();
  await h.click("data-insp-orientation", "horizontal");
  expect(h.node("div").layout.width).toBe("fill");
});

test("a table's cells, rows, columns and stripes", async () => {
  const h = await mount(page), table = () => h.node("tab").props;
  h.select("tab");
  await h.set(h.field("col-1"), "Name");
  await h.click("data-insp-row-add");
  await h.click("data-insp-column-add");
  expect(table()).toMatchObject({ columns: ["A", "Name", "Column 3"], rows: [["1", "2", ""], ["", "", ""]] });
  await h.set(h.field("cell-1-2"), HOSTILE);
  const html = await h.click("data-insp-striped");
  expect(table().striped).toBe(true);
  expect(html).toContain("Name");
  expect(html).not.toContain(HOSTILE);
  await h.click("data-insp-column-remove", "0");
  await h.click("data-insp-row-remove", "0");
  expect(table()).toMatchObject({ columns: ["Name", "Column 3"], rows: [["", HOSTILE]] });
});

test("the importer stores what a design takes and says why it can't", async () => {
  const calls = [], answer = (body, init) => async (url, o) => { calls.push([url, o]); return new Response(body, init); };
  const ok = createImageImporter({ fetch: answer(png(), { headers: { "content-type": "text/plain" } }) });
  const src = await ok("https://a.example/x.png");
  expect(src).toStartWith("data:image/png;base64,");
  expect(isValidImageSrc(src)).toBe(true);
  expect(calls[0][1]).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
  expect(await ok(PNG)).toBe(PNG);
  const why = async (importer, source) => importer(source).then(() => "stored", e => e.message);
  for (const bad of ["", "a.png", "http://a.example/x.png", "javascript:alert(1)", "file:///etc/passwd"]) expect(await why(ok, bad)).not.toBe("stored");
  expect(calls).toHaveLength(1);
  expect(await why(createImageImporter({ fetch: async () => { throw new TypeError("CORS"); } }), "https://a.example/x")).toContain("a.example can't be read");
  expect(await why(createImageImporter({ fetch: answer("no", { status: 404 }) }), "https://a.example/x")).toContain("404");
  expect(await why(createImageImporter({ fetch: answer("<html>", { headers: { "content-type": "text/html" } }) }), "https://a.example/x")).toContain("isn't a picture");
  expect(await why(createImageImporter({ fetch: answer(png(), { headers: { "content-length": String(MAX_IMAGE_SOURCE_BYTES + 1) } }) }), "https://a.example/x")).toContain("larger than");
  const notes = [], shrink = createImageImporter({ convert: async () => new Blob([png(100)]), note: n => notes.push(n) });
  expect(await shrink(new Blob([png(MAX_DESIGN_IMAGE_BYTES + 1)]))).toStartWith("data:image/png");
  expect(await shrink(new Blob(["<svg/>"], { type: "image/svg+xml" }))).toStartWith("data:image/png");
  expect(notes).toHaveLength(2);
  expect(await why(createImageImporter({ convert: async b => b }), new Blob(["<svg/>"], { type: "image/svg+xml" }))).toContain("couldn't be converted");
});
