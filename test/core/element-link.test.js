// A plain `link` on any element (#126): shapes, lines and pictures open theirs as linked text does, behind a painted ↗ chip.
import { describe, test, expect } from "bun:test";
import { Editor } from "../../packages/core/editor.js";
import { makeElement } from "../../packages/core/model.js";
import { bbox, hitTest } from "../../packages/core/geometry.js";
import { paintScene, topPaintAt } from "../../packages/core/render.js";
import { exportScene } from "../../packages/core/export.js";
import { exportToExcalidraw, parseExcalidraw } from "../../packages/core/excalidraw.js";
import { buildLinkCard, linkCardOpenBadgeRect, elementLinkUrl, safeHttpUrl, shapeLinkUrl, textLinkUrl } from "../../packages/core/link-card.js";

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

// The defaults that users get: the MCP tools and the shape tools make unfilled shapes with no label.
describe("a linked shape opens wherever it can be selected", () => {
  const open = (fields = {}) => rect({ backgroundColor: "transparent", ...fields });

  test("an unfilled, unlabelled shape opens from its middle, as it is selected from there", () => {
    for (const type of ["rectangle", "ellipse", "diamond"]) {
      const viewer = setup({ readOnly: true, elements: [open({ type })] });
      expect(hitTest(viewer.ed.doc, { x: 200, y: 160 }, viewer.ed.tol())?.id).toBe("r");
      viewer.ed.pointerMove(viewer.center);
      expect(viewer.ed.cursor()).toBe("pointer");
      click(viewer.ed, viewer.center);
      expect({ type, opened: viewer.opened }).toEqual({ type, opened: [{ url: URL_, id: "r" }] });
      const editor = setup({ elements: [open({ type })] });
      click(editor.ed, editor.center);
      expect([...editor.ed.sel]).toEqual(["r"]);
      expect(editor.opened).toEqual([]);
      click(editor.ed, editor.center, { cmd: true });
      expect({ type, opened: editor.opened }).toEqual({ type, opened: [{ url: URL_, id: "r" }] });
    }
  });

  test("it opens what a click there selects: the smallest unfilled shape, and what lies on top and can be hit", () => {
    const inner = fields => makeElement("rectangle", { id: "i", x: 150, y: 130, width: 100, height: 60, ...fields });
    for (const [name, elements, want] of [
      ["a linked shape inside a linked shape", [open(), inner({ link: "https://example.com/inner" })], [{ url: "https://example.com/inner", id: "i" }]],
      ["a linked shape under a bigger unfilled one", [inner({ link: "https://example.com/inner" }), open({ link: null })], [{ url: "https://example.com/inner", id: "i" }]],
      ["an unlinked unfilled shape inside it", [open(), inner({})], []],
      ["a filled shape on top", [open(), inner({ backgroundColor: "#ffffff" })], []],
      ["a line across it", [open(), makeElement("line", { id: "i", x: 150, y: 160, width: 100, height: 0, points: [[0, 0], [100, 0]] })], []],
      ["a text on top", [open(), makeElement("text", { id: "i", x: 180, y: 148, width: 40, height: 25, text: "Hey", fontSize: 20 })], []],
    ]) {
      const { ed, opened, center } = setup({ readOnly: true, elements });
      const sel = hitTest(ed.doc, ed.toWorld(center), ed.tol());
      click(ed, center);
      expect({ name, opened }).toEqual({ name, opened: want });
      expect({ name, selects: sel?.id ?? null }).toEqual({ name, selects: want[0]?.id ?? "i" });
    }
  });
});

describe("the chip does not decide for the whole element", () => {
  const cell = (i, fields = {}) => makeElement("rectangle", { id: `c${i}`, x: 100 + i * 120, y: 100, width: 120, height: 40, link: `https://example.com/${i}`, ...fields });
  const chips = ed => new Map(ed.displayList(LIGHT).filter(i => i.indicatorKey && i.linkChip).map(i => [i.id.split(":")[0], i.linkChip]));

  test("a row of linked table cells, each touching the next, opens from every body and from every chip", () => {
    for (const order of [[0, 1, 2, 3], [3, 2, 1, 0], [2, 0, 3, 1]]) {
      for (const scale of [1, 0.5, 1.5]) {
        const { ed, opened } = setup({ readOnly: true, elements: order.map(i => cell(i)) });
        ed.view = { x: -90, y: -80, scale };   // all of the row in the pane
        const at = chips(ed);
        expect(at.size).toBe(4);
        for (let i = 0; i < 4; i++) {
          const want = [{ url: `https://example.com/${i}`, id: `c${i}` }];
          const body = ed.toScreen({ x: 160 + i * 120, y: 120 });
          opened.length = 0; click(ed, body);
          expect({ order, scale, i, at: "body", opened: [...opened] }).toEqual({ order, scale, i, at: "body", opened: want });
          const c = at.get(`c${i}`), d = c.r * 0.6;
          for (const [dx, dy] of [[0, 0], [d, -d], [-d, -d], [d, d], [-d, d], [c.r - 0.5, 0], [0, c.r - 0.5]]) {
            opened.length = 0; click(ed, { x: c.x + dx, y: c.y + dy });
            expect({ order, scale, i, dx, dy, opened: [...opened] }).toEqual({ order, scale, i, dx, dy, opened: want });
          }
          ed.pointerMove({ x: c.x, y: c.y });
          expect(ed.cursor()).toBe("pointer");
        }
      }
    }
  });

  test("a shape over the chip takes the chip there and nothing else: the body opens, and so does the chip beside the cover", () => {
    const cover = makeElement("rectangle", { id: "cover", x: 300, y: 70, width: 40, height: 60, backgroundColor: "#ffffff", strokeColor: "transparent" });
    for (const backgroundColor of ["#ffec99", "transparent"]) {
      const { ed, opened, center } = setup({ readOnly: true, elements: [rect({ backgroundColor }), cover] });
      const c = chipOf(ed).linkChip;
      click(ed, { x: c.x + 4, y: c.y - 4 });   // on the cover
      expect(opened).toEqual([]);
      click(ed, { x: c.x - 4, y: c.y - 4 });   // on the half of the chip that shows, off the shape and off the cover
      expect(opened.length).toBe(1);
      click(ed, center);
      expect(opened.length).toBe(2);
    }
    // Something that only touches the disc, or lies under it, covers no part of it.
    const beside = makeElement("rectangle", { id: "b", x: 307, y: 60, width: 40, height: 40, backgroundColor: "#ffffff" });
    for (const elements of [[rect(), beside], [beside, rect()]]) {
      const { ed, opened, center } = setup({ readOnly: true, elements });
      const c = chipOf(ed).linkChip;
      click(ed, { x: c.x, y: c.y }); click(ed, { x: c.x - 4, y: c.y - 4 }); click(ed, center);
      expect(opened.length).toBe(3);
    }
  });

  test("a chip that is out of view leaves the body open", () => {
    const { ed, opened } = setup({ readOnly: true });
    ed.view = { x: -150, y: -122.5, scale: 8 };   // the middle of the shape fills the pane; its corner is far off it
    const c = chipOf(ed).linkChip;
    expect(c.x > 800 && c.y < 0).toBe(true);
    expect(ed.toWorld({ x: 400, y: 300 })).toEqual({ x: 200, y: 160 });
    click(ed, { x: 400, y: 300 });
    expect(opened).toEqual([{ url: URL_, id: "r" }]);
  });

  test("the element's own label never covers its chip: labelled shapes that fit tightly, at every zoom", () => {
    const labelled = (i, text) => [
      cell(i, { width: 60, height: 30, x: 100 + i * 60, boundElements: [{ id: `l${i}`, type: "text" }] }),
      makeElement("text", { id: `l${i}`, x: 100 + i * 60, y: 100, width: 60, height: 30, text, fontSize: 24, containerId: `c${i}`, textAlign: "center", verticalAlign: "middle" }),
    ];
    for (const scale of [0.5, 0.25, 1, 3]) {
      const { ed, opened } = setup({ readOnly: true, elements: [...labelled(0, "WWWW"), ...labelled(1, "MMMM"), ...labelled(2, "WWWW")] });
      ed.view = { x: -90, y: -80, scale };   // all of the row in the pane
      const at = chips(ed);
      for (let i = 0; i < 3; i++) {
        const want = [{ url: `https://example.com/${i}`, id: `c${i}` }], c = at.get(`c${i}`), d = c.r * 0.6;
        for (const [dx, dy] of [[0, 0], [-d, d], [-d, -d], [d, -d], [d, d]]) {
          opened.length = 0; click(ed, { x: c.x + dx, y: c.y + dy });
          expect({ scale, i, dx, dy, opened: [...opened] }).toEqual({ scale, i, dx, dy, opened: want });
        }
        opened.length = 0; click(ed, ed.toScreen({ x: 130 + i * 60, y: 115 }));
        expect({ scale, i, opened: [...opened] }).toEqual({ scale, i, opened: want });
      }
    }
  });

  test("the chip fades with its shape in the eraser's preview", () => {
    const { ed } = setup();
    const before = ed.displayList(LIGHT).filter(i => i.linkChip);
    expect(before.length).toBe(3);
    expect(before.every(i => i.opacity === 1)).toBe(true);
    ed.setTool("eraser");
    ed.pointerDown(ed.toScreen({ x: 200, y: 160 }));
    const items = ed.displayList(LIGHT), shape = items.find(i => i.id === "r");
    expect(shape.opacity).toBe(0.25);
    expect(items.filter(i => i.linkChip).map(i => i.opacity)).toEqual([0.25, 0.25, 0.25]);
    ed.cancel?.();
  });
});

describe("a text's visible address and its link", () => {
  test("a text whose content is an http address keeps its link in step when it is edited", () => {
    const ed = new Editor({ scene: { elements: [makeElement("text", { id: "t", x: 0, y: 0, text: "http://example.com/old", link: "http://example.com/old" })] } });
    const edit = v => { ed.beginText(ed.doc.get("t"), { x: 0, y: 0 }); ed.setText(v); ed.commitText(); return ed.doc.get("t").link; };
    expect(textLinkUrl(ed.doc.get("t"))).toBe("http://example.com/old");
    expect(edit("http://example.com/new")).toBe("http://example.com/new");
    expect(textLinkUrl(ed.doc.get("t"))).toBe("http://example.com/new");
    expect(edit("https://Example.com/secure")).toBe("https://example.com/secure");
    expect(edit("http://example.com/back")).toBe("http://example.com/back");
    expect(edit("javascript:alert(1)")).toBeNull();
    expect(edit("http://example.com/again")).toBeNull();   // no longer its own address: the link does not come back by itself
  });

  test("a custom label keeps its http link through an edit", () => {
    const ed = new Editor({ scene: { elements: [makeElement("text", { id: "t", x: 0, y: 0, text: "Docs", link: "http://example.com/docs" })] } });
    ed.beginText(ed.doc.get("t"), { x: 0, y: 0 }); ed.setText("http://other.example/"); ed.commitText();
    expect(ed.doc.get("t").link).toBe("http://example.com/docs");
  });
});

// A click opens the link of the element that the person sees at that point at that moment: while a timeline plays, or is
// paused at a cue, that is where the elements are painted, not where they rest.
describe("a linked shape with an animation opens where it is painted", () => {
  const HOLD = { t: 0 }, FILLS = ["#ffec99", "transparent"];
  const anim = (from, back = {}) => ({ customData: { anim: { keys: [{ ...HOLD, ...from }, { t: 1000, ...from }, { t: 2000, ...back }] } } });
  const box = (id, x, fields = {}) => makeElement("rectangle", { id, x, y: 100, width: 200, height: 120, link: `https://example.com/${id}`, ...fields });
  // The three moments: playing (500 ms in), paused at the cue (1000 ms), at rest (the timeline stopped).
  function moments(elements, check) {
    for (const moment of ["playing", "paused at a cue", "at rest"]) {
      let now = 0;
      const opened = [];
      const ed = new Editor({ scene: { elements: elements() }, onOpenLink: (url, el) => opened.push(el.id), clock: () => now });
      ed.setSize(900, 600);
      expect(ed.addCueAt(1000, "hold")).not.toBeNull();
      ed.readOnly = true;
      ed.playToNextCue();
      now = moment === "playing" ? 500 : 1500;
      if (moment === "at rest") ed.stopPlay();
      expect({ moment, time: ed.paintTime() }).toEqual({ moment, time: moment === "playing" ? 500 : moment === "at rest" ? null : 1000 });
      const tap = (x, y = 160) => { click(ed, ed.toScreen({ x, y })); return opened.splice(0); };
      const pointer = (x, y = 160) => { ed.pointer = ed.toScreen({ x, y }); return ed.cursor(); };
      check({ ed, tap, pointer, moved: moment !== "at rest", moment });
    }
  }

  test("a moved shape opens at its painted place and not at its resting place", () => {
    for (const backgroundColor of FILLS) {
      moments(() => [box("m", 100, { backgroundColor, ...anim({ dx: 400 }) })], ({ tap, pointer, moved, moment }) => {
        expect({ moment, backgroundColor, rest: tap(200), painted: tap(600) }).toEqual({ moment, backgroundColor, rest: moved ? [] : ["m"], painted: moved ? ["m"] : [] });
        expect({ moment, rest: pointer(200), painted: pointer(600) }).toEqual({ moment, rest: moved ? "grab" : "pointer", painted: moved ? "pointer" : "grab" });
      });
    }
  });

  test("its chip is painted, and opens, where the shape is painted", () => {
    moments(() => [box("m", 100, anim({ dx: 400 }))], ({ ed, tap, moved }) => {
      const chip = chipOf(ed).linkChip, corner = ed.toScreen({ x: moved ? 700 : 300, y: 100 });
      expect({ x: chip.x, y: chip.y }).toEqual(corner);
      const w = ed.toWorld({ x: chip.x + 4, y: chip.y - 4 });   // on the chip, outside the shape
      expect(tap(w.x, w.y)).toEqual(["m"]);
      expect(tap(w.x + (moved ? -400 : 400), w.y)).toEqual([]);
    });
  });

  test("a hidden shape never opens and does not block the one under it", () => {
    for (const backgroundColor of FILLS) {
      moments(() => [box("under", 100, { backgroundColor }), box("hidden", 120, { width: 160, backgroundColor, ...anim({ opacity: 0 }) })], ({ tap, moved, moment }) => {
        expect({ moment, backgroundColor, opened: tap(200) }).toEqual({ moment, backgroundColor, opened: [moved ? "under" : "hidden"] });
      });
    }
    // Hidden for good (its own opacity, or its layer's): the same, with no timeline at all.
    const { ed, opened, center } = setup({ readOnly: true, elements: [box("under", 100), box("hidden", 100, { opacity: 0 })] });
    click(ed, center);
    expect(opened.map(o => o.id)).toEqual(["under"]);
  });

  test("two shapes that swap places open the one that is painted there", () => {
    for (const backgroundColor of FILLS) {
      moments(() => [box("a", 100, { backgroundColor, ...anim({ dx: 400 }) }), box("b", 500, { backgroundColor, ...anim({ dx: -400 }) })], ({ tap, moved, moment }) => {
        expect({ moment, backgroundColor, left: tap(200), right: tap(600) }).toEqual({ moment, backgroundColor, left: [moved ? "b" : "a"], right: [moved ? "a" : "b"] });
      });
    }
  });

  test("the smallest unfilled shape painted round the point opens, as at rest", () => {
    const open = { backgroundColor: "transparent" };
    const small = (id, x, fields = {}) => box(id, x, { ...open, y: 130, width: 80, height: 60, ...fields });
    // At rest the big frame-like box is round the small one on the left; while it plays it is round the one on the right.
    moments(() => [small("left", 160), small("right", 560), box("big", 100, { ...open, ...anim({ dx: 400 }) })], ({ tap, moved, moment }) => {
      expect({ moment, left: tap(200), right: tap(600), bigOnly: tap(moved ? 520 : 120) }).toEqual({ moment, left: ["left"], right: ["right"], bigOnly: ["big"] });
      expect({ moment, away: tap(moved ? 120 : 520) }).toEqual({ moment, away: [] });
    });
  });

  test("a shape that is scaled or turned opens inside what is painted of it and nowhere else", () => {
    moments(() => [box("s", 100, anim({ scale: 0.5 }))], ({ tap, moved, moment }) => {   // painted 100 × 60 about (200, 160)
      expect({ moment, middle: tap(200), edge: tap(120, 110) }).toEqual({ moment, middle: ["s"], edge: moved ? [] : ["s"] });
    });
    moments(() => [box("t", 100, anim({ rotate: Math.PI / 2 }))], ({ tap, moved, moment }) => {   // painted 120 × 200 about (200, 160)
      expect({ moment, side: tap(110, 160), above: tap(200, 80) }).toEqual({ moment, side: moved ? [] : ["t"], above: moved ? ["t"] : [] });
    });
  });

  test("a shape that has faded too far to be seen does not open; a shape above that has moved away uncovers the one below", () => {
    moments(() => [box("faint", 100, anim({ opacity: 0.05 }))], ({ tap, moved, moment }) => {
      expect({ moment, opened: tap(200) }).toEqual({ moment, opened: moved ? [] : ["faint"] });
    });
    moments(() => [box("below", 100, { backgroundColor: "#ffec99" }), box("cover", 100, { link: null, backgroundColor: "#ffffff", ...anim({ dx: 400 }) })], ({ tap, moved, moment }) => {
      expect({ moment, opened: tap(200) }).toEqual({ moment, opened: moved ? ["below"] : [] });
    });
  });

  test("an editor's Cmd or Ctrl click follows the same rule", () => {
    moments(() => [box("a", 100, anim({ dx: 400 })), box("b", 500, anim({ dx: -400 }))], ({ ed, tap, moved, moment }) => {
      ed.readOnly = false; ed.setTool("select");
      const at = ed.toScreen({ x: 200, y: 160 }), opened = [];
      ed.onOpenLink = (url, el) => opened.push(el.id);
      click(ed, at, { cmd: true });
      expect({ moment, opened }).toEqual({ moment, opened: [moved ? "b" : "a"] });
    });
  });
});

describe("a chip and what is painted round it", () => {
  test("a visible chip painted over a rich link card opens the chip's link, not the card", () => {
    const card = buildLinkCard("https://github.com/acme/plenary/issues/30", { x: 100, y: 100 });
    // The linked shape lies above the card, its top right corner (and so its chip) in the middle of the card's own ↗ badge.
    const badge = linkCardOpenBadgeRect(card), corner = { x: badge.x + badge.w / 2, y: badge.y + badge.h / 2 };
    const mk = () => [card, makeElement("rectangle", { id: "s", x: corner.x - 100, y: corner.y, width: 100, height: 80, link: URL_ })];
    for (const readOnly of [true, false]) {
      const { ed, opened } = setup({ readOnly, elements: mk() });
      const chip = chipOf(ed).linkChip, on = { x: chip.x + 5, y: chip.y - 5 };   // on the chip, clear of the shape's outline
      expect(ed.linkCardAt(on)).toBeNull();
      expect(ed.elementLinkAt(on)?.el.id).toBe("s");
      click(ed, on, readOnly ? {} : { cmd: true });
      expect({ readOnly, opened }).toEqual({ readOnly, opened: [{ url: URL_, id: "s" }] });
      // Beside the chip the card is still the card.
      const beside = ed.toScreen({ x: card.x + card.width / 2, y: card.y + 10 });
      expect(ed.linkCardAt(beside)?.el.id).toBe(card.id);
      opened.length = 0;
      if (readOnly) { click(ed, on, { cmd: true }); expect(opened.splice(0)).toEqual([{ url: URL_, id: "s" }]); }
      // A double click on the chip opens neither: the card is not what is seen there, and a double click opens no plain link.
      opened.length = 0;
      if (!readOnly) { ed.pointerDown(on, { button: "left", clickCount: 2 }); ed.pointerUp(on, { button: "left", clickCount: 2 }); expect(opened).toEqual([]); }
    }
    // A card above the shape hides the chip: there the card opens.
    const [c, s] = mk();
    const { ed, opened } = setup({ readOnly: true, elements: [s, c] });
    const at = ed.toScreen({ x: s.x + s.width, y: s.y });
    expect(ed.elementLinkAt({ x: at.x + 5, y: at.y - 5 })).toBeNull();
    ed.pointerDown({ x: at.x + 5, y: at.y - 5 }, { button: "left" });
    expect(opened).toEqual([{ url: "https://github.com/acme/plenary/issues/30", id: c.id }]);
  });

  test("the label background of a line hides the chips of everything below it, also below the line itself", () => {
    // A linked box whose chip is at (300, 100); a labelled line whose label patch lies over that chip.
    const line = makeElement("line", { id: "ln", x: 200, y: 100, width: 200, height: 0, points: [[0, 0], [200, 0]] });
    const label = makeElement("text", { id: "lb", containerId: "ln", text: "label", fontSize: 20, x: 275, y: 88, width: 50, height: 25 });
    line.boundElements = [{ id: "lb", type: "text" }];
    for (const order of [[rect({ backgroundColor: "transparent" }), line, label], [rect({ backgroundColor: "transparent" }), label, line]]) {
      const { ed, opened } = setup({ readOnly: true, elements: order });
      const chip = ed.toScreen({ x: 300, y: 100 });
      expect(chipOf(ed).linkChip).toMatchObject(chip);
      expect(ed.linkChipAt({ x: chip.x + 3, y: chip.y - 6 })).toBeNull();
      click(ed, { x: chip.x + 3, y: chip.y - 6 });   // on the chip's disc, outside the box, under the label's patch
      expect(opened).toEqual([]);
    }
    // The line's own chip is not hidden by its own label.
    const own = setup({ readOnly: true, elements: [makeElement("line", { ...line, link: URL_, points: [[0, 0], [100, 0]], width: 100 }), { ...label, x: 225 }] });
    const at = chipOf(own.ed).linkChip;
    expect(own.ed.linkChipAt({ x: at.x, y: at.y })?.el.id).toBe("ln");
  });
});
