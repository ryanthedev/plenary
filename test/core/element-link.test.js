// A plain `link` on any element (#126): shapes, lines and pictures open theirs as linked text does, behind a painted ↗ chip.
import { describe, test, expect } from "bun:test";
import { Editor } from "../../packages/core/editor.js";
import { makeElement } from "../../packages/core/model.js";
import { bbox, hitTest } from "../../packages/core/geometry.js";
import { paintScene, topPaintAt } from "../../packages/core/render.js";
import { exportScene } from "../../packages/core/export.js";
import { exportToExcalidraw, parseExcalidraw } from "../../packages/core/excalidraw.js";
import { buildLinkCard, elementLinkUrl, safeHttpUrl, shapeLinkUrl, textLinkUrl } from "../../packages/core/link-card.js";

const LIGHT = { fg: "#1e1e1e", bg: "#ffffff", accent: "#3b48e8", dim: "#868e96" };
const DARK = { fg: "#f4f4f5", bg: "#121212", accent: "#8b93ff", dim: "#71717a" };
const URL_ = "https://github.com/acme/plenary";

const rect = (fields = {}) => makeElement("rectangle", { id: "r", x: 100, y: 100, width: 200, height: 120, backgroundColor: "#ffec99", link: URL_, ...fields });
function setup({ readOnly = false, elements = [rect()] } = {}) {
  const opened = [];
  const ed = new Editor({ scene: { elements }, onOpenLink: (url, el) => opened.push({ url, id: el.id }), readOnly });
  ed.setSize(800, 600);
  if (!readOnly) ed.setTool("select");
  return { ed, opened, center: ed.toScreen({ x: 200, y: 160 }) };
}
const chipOf = (ed, theme = LIGHT) => ed.displayList(theme).find(i => i.indicatorKey);
const click = (ed, p, m = {}) => { ed.pointerDown(p, { button: "left", ...m }); ed.pointerUp(p, { button: "left", ...m }); };

describe("which links an element may open", () => {
  test("safeHttpUrl takes strict http and https URLs and nothing else", () => {
    expect(safeHttpUrl("https://Example.COM/Docs?q=A#Top")).toBe("https://example.com/Docs?q=A#Top");
    expect(safeHttpUrl("http://Example.com/a")).toBe("http://example.com/a");
    expect(safeHttpUrl("  HTTP://example.com  ")).toBe("http://example.com/");
    for (const bad of [
      null, undefined, 42, "", "javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<script>1</script>", "data:text/html;base64,PHNjcmlwdD4=",
      "file:///etc/passwd", "vbscript:x", "blob:https://example.com/1", "//example.com", "example.com", "ftp://example.com/",
      "http:example.com", "http:/example.com", "https://", "http://user:pw@example.com", "http://example.com:8080/x", "http://example.com/a b",
      "http://example.com\\x", "http://example.com/%0d%0a", "http://localhost/x", " javascript:alert(1)//http://example.com",
      "javascript://example.com/%0aalert(1)", "httpx://example.com", "http+evil://example.com", `http://example.com/${"a".repeat(2100)}`,
    ]) expect({ bad, url: safeHttpUrl(bad) }).toEqual({ bad, url: null });
  });

  test("shapes, lines and pictures carry a plain link; cards, embeds, frames and labels do not", () => {
    for (const type of ["rectangle", "ellipse", "diamond", "arrow", "line", "freedraw", "image"]) {
      expect({ type, url: shapeLinkUrl(makeElement(type, { link: URL_ })) }).toEqual({ type, url: URL_ });
      expect(elementLinkUrl(makeElement(type, { link: URL_ }))).toBe(URL_);
    }
    expect(shapeLinkUrl(rect({ link: "http://example.com/plain" }))).toBe("http://example.com/plain");
    for (const link of ["javascript:alert(1)", "data:text/html,x", "", null, 7]) expect(shapeLinkUrl(rect({ link }))).toBeNull();
    expect(shapeLinkUrl(rect({ isDeleted: true }))).toBeNull();
    expect(shapeLinkUrl(makeElement("frame", { link: URL_ }))).toBeNull();
    expect(shapeLinkUrl(makeElement("text", { text: "x", link: URL_ }))).toBeNull();
    // A rectangle that says it is a card or an embed is never an ordinary link, whether or not its URL passes as one.
    const card = buildLinkCard("https://github.com/acme/plenary/issues/30", { x: 0, y: 0 });
    expect(shapeLinkUrl(card)).toBeNull();
    expect(shapeLinkUrl({ ...card, link: URL_ })).toBeNull();
    expect(elementLinkUrl({ ...card, link: URL_ })).toBeNull();
    expect(shapeLinkUrl(rect({ customData: { embed: { url: URL_ } } }))).toBeNull();
  });

  test("linked text takes http as well as https", () => {
    expect(textLinkUrl(makeElement("text", { text: "x", link: "http://example.com/a" }))).toBe("http://example.com/a");
    expect(textLinkUrl(makeElement("text", { text: "x", link: "javascript:alert(1)" }))).toBeNull();
    expect(textLinkUrl(makeElement("text", { text: "x", link: "data:text/html,x" }))).toBeNull();
  });
});

describe("the cue: a ↗ chip the editor paints on a linked shape", () => {
  test("in the light and the dark theme, on every kind of shape, and only for a link that can open", () => {
    for (const theme of [LIGHT, DARK]) {
      for (const type of ["rectangle", "ellipse", "diamond", "image"]) {
        const { ed } = setup({ elements: [rect({ type })] });
        const items = ed.displayList(theme), i = items.findIndex(it => it.indicatorKey), chip = items[i];
        expect({ type, chip: !!chip }).toEqual({ type, chip: true });
        expect(chip.stroke).toBe("#000000");
        expect(items[i - 2].fill).toBe("#ffffff");   // black on white reads on any board
        expect(items.slice(i - 2, i + 1).every(it => it.opacity === 1 && !it.blendMode)).toBe(true);
      }
    }
    const line = makeElement("arrow", { id: "a", x: 100, y: 100, width: 200, height: 0, points: [[0, 0], [200, 0]], link: URL_ });
    expect(chipOf(setup({ elements: [line] }).ed)).toBeTruthy();
    for (const fields of [{ link: null }, { link: "javascript:alert(1)" }, { link: "data:text/html,x" }, { opacity: 5 }, { opacity: 0 }]) {
      expect({ fields, chip: !!chipOf(setup({ elements: [rect(fields)] }).ed) }).toEqual({ fields, chip: false });
    }
    expect(chipOf(setup({ elements: [buildLinkCard("https://github.com/acme/plenary/issues/30", { x: 100, y: 100 })] }).ed)).toBeUndefined();
  });

  test("it sits on the shape's top right corner at a size that does not follow the zoom", () => {
    const { ed } = setup();
    const at = () => { const c = chipOf(ed).linkChip; return { w: ed.toWorld(c), r: c.r }; };
    const one = at();
    expect(one.w.x).toBeCloseTo(300); expect(one.w.y).toBeCloseTo(100);
    ed.zoomAt(4, { x: 400, y: 300 });
    const four = at();
    expect(four.w.x).toBeCloseTo(300); expect(four.w.y).toBeCloseTo(100);
    expect(four.r).toBe(one.r);
  });

  test("it changes neither the element's size, nor where it is grabbed, nor what is exported", () => {
    const plain = rect({ link: null, seed: 7 }), linked = rect({ seed: 7 });
    expect(bbox(linked)).toEqual(bbox(plain));
    const { ed } = setup({ elements: [linked] }), bare = setup({ elements: [plain] }).ed;
    const corner = { x: 306, y: 94 };   // on the chip, off the rectangle
    expect(hitTest(ed.doc, corner, ed.tol())).toBeNull();
    for (const w of [corner, { x: 200, y: 160 }, { x: 100, y: 100 }, { x: 320, y: 80 }]) {
      expect(hitTest(ed.doc, w, ed.tol())?.id).toBe(hitTest(bare.doc, w, bare.tol())?.id);
    }
    // The picture exports (SVG, PNG) are the same with or without the link; only the editor's own display list has the chip.
    const view = { x: 0, y: 0, scale: 1 };
    expect(paintScene(ed.doc, view, LIGHT, { allText: true })).toEqual(paintScene(bare.doc, view, LIGHT, { allText: true }));
    expect(exportScene(ed.doc, LIGHT).items.some(i => i.linkChip)).toBe(false);
    expect({ ...exportScene(ed.doc, LIGHT), files: null }).toEqual({ ...exportScene(bare.doc, LIGHT), files: null });
    // Excalidraw files kept the link before, and still do.
    const file = exportToExcalidraw(ed.doc);
    expect(file.elements.find(e => e.id === "r").link).toBe(URL_);
    expect(parseExcalidraw(file).elements.find(e => e.id === "r").link).toBe(URL_);
  });
});

describe("opening a linked shape", () => {
  test("a viewer's click opens it on release, anywhere the shape is grabbed and on its chip", () => {
    const { ed, opened, center } = setup({ readOnly: true });
    ed.pointerDown(center, { button: "left" });
    expect(opened).toEqual([]);
    ed.pointerUp(center, { button: "left" });
    expect(opened).toEqual([{ url: URL_, id: "r" }]);
    const c = chipOf(ed).linkChip;
    click(ed, { x: c.x + 3, y: c.y - 3 });
    expect(opened.length).toBe(2);
    click(ed, { x: 500, y: 400 });
    expect(opened.length).toBe(2);
    ed.pointerMove(center); expect(ed.cursor()).toBe("pointer");
    ed.pointerMove({ x: 500, y: 400 }); expect(ed.cursor()).toBe("grab");
  });

  test("a viewer's drag from it pans and does not open it", () => {
    const { ed, opened, center } = setup({ readOnly: true });
    const far = { x: center.x + 80, y: center.y };
    ed.pointerDown(center); ed.pointerMove(far); ed.pointerUp(far);
    ed.pointerDown(center); ed.pointerMove(far); ed.pointerMove(center); ed.pointerUp(center);
    expect(opened).toEqual([]);
  });

  test("an editor's plain click selects it, a double click edits its label, a drag moves it: none opens it", () => {
    const { ed, opened, center } = setup();
    const c = chipOf(ed).linkChip;
    const bare = setup({ elements: [rect({ link: null })] }).ed;
    for (const d of [0, 3, 5, 7]) {   // the chip is a cue, not a button: a click on it does what it does on a shape with no link
      const p = { x: c.x + d, y: c.y - d };
      click(ed, p); click(bare, p);
      expect({ d, sel: [...ed.sel] }).toEqual({ d, sel: [...bare.sel] });
      ed.select([]); bare.select([]);
    }
    expect(bare.sel.size + ed.sel.size).toBe(0);
    click(ed, center);
    expect([...ed.sel]).toEqual(["r"]);
    ed.pointerDown(center); ed.pointerMove({ x: center.x + 50, y: center.y }); ed.pointerUp({ x: center.x + 50, y: center.y });
    expect(ed.doc.get("r").x).toBe(150);
    const at = ed.toScreen({ x: 250, y: 160 });
    click(ed, at); click(ed, at, { clickCount: 2 });
    expect(ed.text).toBeTruthy();
    expect(opened).toEqual([]);
  });

  test("an editor's Cmd or Ctrl click opens it on release, and not after a drag", () => {
    for (const m of [{ cmd: true }, { ctrl: true }]) {
      const { ed, opened, center } = setup();
      ed.pointerDown(center, { button: "left", ...m });
      expect(opened).toEqual([]);
      ed.pointerUp(center, { button: "left", ...m });
      expect(opened).toEqual([{ url: URL_, id: "r" }]);
      const far = { x: center.x + 80, y: center.y };
      ed.pointerDown(center, m); ed.pointerMove(far, m); ed.pointerUp(far, m);
      expect(opened.length).toBe(1);
    }
  });

  test("javascript:, data: and other schemes are refused; http and https open", () => {
    for (const link of ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "file:///etc/passwd", "//example.com", "example.com"]) {
      for (const readOnly of [true, false]) {
        const { ed, opened, center } = setup({ readOnly, elements: [rect({ link })] });
        click(ed, center, readOnly ? {} : { cmd: true });
        expect({ link, opened }).toEqual({ link, opened: [] });
      }
    }
    for (const link of ["http://example.com/a", "https://example.com/a"]) {
      const { ed, opened, center } = setup({ readOnly: true, elements: [rect({ link })] });
      click(ed, center);
      expect(opened).toEqual([{ url: link, id: "r" }]);
    }
  });

  test("a click on a linked shape's label opens the shape's link", () => {
    const label = makeElement("text", { id: "l", x: 150, y: 148, width: 100, height: 25, text: "Repo", fontSize: 20, containerId: "r", textAlign: "center", verticalAlign: "middle" });
    const { ed, opened, center } = setup({ readOnly: true, elements: [rect({ backgroundColor: "transparent", boundElements: [{ id: "l", type: "text" }] }), label] });
    expect(topPaintAt(ed.doc, center, ed.view)?.el.id).toBe("l");
    click(ed, center);
    expect(opened).toEqual([{ url: URL_, id: "r" }]);
  });

  test("a shape over the chip, or a chip out of view, leaves the link closed: it never opens unseen", () => {
    const cover = makeElement("rectangle", { id: "c", x: 280, y: 80, width: 40, height: 40, backgroundColor: "#ffffff" });
    const covered = setup({ readOnly: true, elements: [rect(), cover] });
    click(covered.ed, covered.center);
    expect(covered.opened).toEqual([]);
    const below = setup({ readOnly: true, elements: [cover, rect()] });   // under the linked shape, it hides nothing
    click(below.ed, below.center);
    expect(below.opened.length).toBe(1);
    const away = setup({ readOnly: true });
    away.ed.view = { x: -550, y: 0, scale: 4 };   // the middle of the shape fills the pane; its corner is off to the right
    click(away.ed, { x: 400, y: 300 });
    expect(away.opened).toEqual([]);
  });

  test("another shape above takes the click; the link below it stays closed", () => {
    const over = makeElement("rectangle", { id: "o", x: 150, y: 130, width: 100, height: 60, backgroundColor: "#ffffff" });
    const { ed, opened, center } = setup({ readOnly: true, elements: [rect(), over] });
    click(ed, center);
    expect(opened).toEqual([]);
  });

  test("link cards open as before", () => {
    const card = buildLinkCard("https://github.com/acme/plenary/issues/30", { x: 100, y: 100 });
    const { ed, opened } = setup({ elements: [card] });
    const c = ed.toScreen({ x: card.x + card.width / 2, y: card.y + card.height / 2 });
    click(ed, c);
    expect(opened).toEqual([]);
    ed.pointerDown(c, { button: "left", cmd: true });
    expect(opened).toEqual([{ url: "https://github.com/acme/plenary/issues/30", id: card.id }]);
  });
});
