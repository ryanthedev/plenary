import { describe, test, expect } from "bun:test";
import { Doc } from "../../packages/core/doc.js";
import { Editor } from "../../packages/core/editor.js";
import { makeElement, textSize } from "../../packages/core/model.js";
import {
  nativeTextStyleOf,
  labelArea,
  labelLines,
  labelHostWidth,
  labelHostHeight,
  fitLabelFontSize,
  standaloneLayout,
  LABEL_PAD,
} from "../../packages/core/text.js";
import { labelBox, outlinePoints, fileScene, rotate, center, bbox } from "../../packages/core/geometry.js";
import { spatialIndex } from "../../packages/core/spatial.js";
import { paintElement, topPaintAt } from "../../packages/core/render.js";
import { toSvg } from "../../packages/core/svg-export.js";
import { exportToExcalidraw, parseExcalidraw } from "../../packages/core/excalidraw.js";
import { isStyledNativeElement } from "../../web/core/ribbon.js";

const LIGHT = { fg: "#18181b", bg: "#ffffff", accent: "#3b48e8", dim: "#625f57" };
const DARK = { fg: "#f4f4f5", bg: "#111113", accent: "#818cf8", dim: "#91919e" };

const ID_P = (x, y) => [x, y];
const VIEW_1 = { x: 0, y: 0, scale: 1 };

describe("nativeTextStyleOf & schema defaults", () => {
  test("resolves per-property in priority textStyle -> style.typography -> style with clamps", () => {
    const el = makeElement("text", {
      text: "Hello",
      customData: {
        style: {
          weight: 500,
          italic: false,
          underline: true,
          letterSpacing: 2,
          color: "#111111",
          maxLines: 5,
          typography: {
            weight: "bold",
            italic: true,
            letterSpacing: 4,
            maxLines: 2,
          },
        },
        textStyle: {
          weight: 1500, // clamped to 1000
          strikethrough: true,
          color: "#e03131",
        },
      },
    });
    const ts = nativeTextStyleOf(el);
    expect(ts.weight).toBe(1000);
    expect(ts.italic).toBe(true); // from typography
    expect(ts.underline).toBe(true); // from flat style
    expect(ts.strikethrough).toBe(true); // from textStyle
    expect(ts.letterSpacing).toBe(4); // from typography
    expect(ts.color).toBe("#e03131"); // from textStyle
    expect(ts.maxLines).toBe(2); // from typography
  });

  test("maps 'bold' to 700, clamps letterSpacing, and keeps flat customData.style working", () => {
    const el1 = makeElement("text", {
      text: "Bold",
      customData: { style: { weight: "bold", italic: true, letterSpacing: -2000, maxLines: 3 } },
    });
    const ts1 = nativeTextStyleOf(el1);
    expect(ts1.weight).toBe(700);
    expect(ts1.italic).toBe(true);
    expect(ts1.letterSpacing).toBe(-1000);
    expect(ts1.maxLines).toBe(3);

    const el2 = makeElement("text", {
      text: "A very long line that wraps across multiple lines when fixed width",
      width: 80,
      height: 200,
      autoResize: false,
      fontSize: 20,
      fontFamily: 2,
      customData: { style: { typography: { weight: "bold", italic: true, letterSpacing: 3, maxLines: 2 } } },
    });
    const layout = standaloneLayout(el2);
    expect(layout.weight).toBe(700);
    expect(layout.italic).toBe(true);
    expect(layout.letterSpacing).toBe(3);
    expect(layout.text.split("\n").length).toBe(2);
    expect(layout.text.endsWith("…")).toBe(true);
  });

  test("makeElement('text') defaults standalone to left/top and bound labels to center/middle, with explicit values winning", () => {
    const standalone = makeElement("text", { text: "Solo" });
    expect(standalone.textAlign).toBe("left");
    expect(standalone.verticalAlign).toBe("top");

    const bound = makeElement("text", { text: "Label", containerId: "box1" });
    expect(bound.textAlign).toBe("center");
    expect(bound.verticalAlign).toBe("middle");

    const explicit = makeElement("text", { text: "ER", containerId: "box1", textAlign: "left", verticalAlign: "top" });
    expect(explicit.textAlign).toBe("left");
    expect(explicit.verticalAlign).toBe("top");
  });

  test("measurement helpers honor weight, letterSpacing, and lineHeight", () => {
    const base = makeElement("text", { text: "Hello World", fontSize: 20, fontFamily: 2, lineHeight: 1.5 });
    const styled = makeElement("text", {
      text: "Hello World",
      fontSize: 20,
      fontFamily: 2,
      lineHeight: 1.5,
      customData: { textStyle: { weight: 700, letterSpacing: 4 } },
    });
    const sBase = textSize(base.text, base.fontSize, base.lineHeight, base.fontFamily);
    const sStyled = textSize(styled.text, styled.fontSize, styled.lineHeight, styled.fontFamily, nativeTextStyleOf(styled));
    expect(sStyled.w).toBeGreaterThan(sBase.w);
    expect(sStyled.h).toBe(20 * 1.5);

    const host = { type: "rectangle", width: 120, height: 80 };
    expect(labelHostWidth(styled, "rectangle")).toBeGreaterThan(labelHostWidth(base, "rectangle"));
    expect(labelLines(styled, host).length).toBeGreaterThanOrEqual(labelLines(base, host).length);
    expect(labelHostHeight(styled, host)).toBeGreaterThanOrEqual(labelHostHeight(base, host));
    const wideHost = { type: "rectangle", width: 220, height: 80 };
    const fsBase = fitLabelFontSize("WideWord", wideHost, { fontFamily: 2, lineHeight: 1.25 });
    const fsStyled = fitLabelFontSize("WideWord", wideHost, { fontFamily: 2, lineHeight: 1.25, style: nativeTextStyleOf(styled) });
    expect(fsStyled).toBeLessThan(fsBase);
  });
});

describe("render.js, svg-export.js, geometry.js, and spatial.js alignment & formatting", () => {
  test("all 3 horizontal x 3 vertical alignments in render.js, geometry.js, and svg-export.js", () => {
    for (const hAlign of ["left", "center", "right"]) {
      for (const vAlign of ["top", "middle", "bottom"]) {
        const rect = makeElement("rectangle", { id: "r1", x: 100, y: 200, width: 240, height: 140 });
        const lbl = makeElement("text", {
          id: "l1",
          containerId: "r1",
          text: "Hi",
          fontSize: 20,
          fontFamily: 2,
          textAlign: hAlign,
          verticalAlign: vAlign,
          customData: { textStyle: { weight: 700, italic: true, underline: true, strikethrough: true, letterSpacing: 2, color: "#1971c2" } },
        });
        rect.boundElements = [{ id: "l1", type: "text" }];
        const doc = new Doc({ elements: [rect, lbl] });

        // render.js
        const items = [];
        paintElement(doc, lbl, ID_P, VIEW_1, LIGHT, items, { allText: true });
        expect(items.length).toBe(1);
        const it = items[0];
        expect(it.align).toBe(hAlign);
        expect(it.verticalAlign).toBe(vAlign);
        expect(it.weight).toBe(700);
        expect(it.italic).toBe(true);
        expect(it.underline).toBe(true);
        expect(it.strikethrough).toBe(true);
        expect(it.letterSpacing).toBe(2);
        expect(it.color).toBe("#1971c2");
        expect(it.box).toEqual({
          x: 100 + LABEL_PAD,
          y: 200 + LABEL_PAD,
          w: 240 - LABEL_PAD * 2,
          h: 140 - LABEL_PAD * 2,
        });

        // geometry.js labelBox
        const lb = labelBox(doc, lbl, rect);
        const area = labelArea(rect);
        if (hAlign === "left") expect(lb.x).toBeCloseTo(area.x, 5);
        if (hAlign === "center") expect(lb.x + lb.width / 2).toBeCloseTo(area.x + area.w / 2, 5);
        if (hAlign === "right") expect(lb.x + lb.width).toBeCloseTo(area.x + area.w, 5);
        if (vAlign === "top") expect(lb.y).toBeCloseTo(area.y, 5);
        if (vAlign === "middle") expect(lb.y + lb.height / 2).toBeCloseTo(area.y + area.h / 2, 5);
        if (vAlign === "bottom") expect(lb.y + lb.height).toBeCloseTo(area.y + area.h, 5);

        // fileScene matches labelBox
        const fs = fileScene(doc, doc.toScene());
        const fl = fs.elements.find(e => e.id === "l1");
        expect(fl.x).toBeCloseTo(lb.x, 5);
        expect(fl.y).toBeCloseTo(lb.y, 5);

        // svg-export.js
        const svg = toSvg([it], { width: 400, height: 400, background: "#ffffff" });
        expect(svg).toContain('font-weight="700"');
        expect(svg).toContain('font-style="italic"');
        expect(svg).toContain('text-decoration="underline line-through"');
        if (hAlign === "center") expect(svg).toContain('text-anchor="middle"');
        else if (hAlign === "right") expect(svg).toContain('text-anchor="end"');
        else expect(svg).not.toContain('text-anchor=');
      }
    }
  });

  test("diamond and ellipse labels stay inside their outline when aligned left/top", () => {
    for (const type of ["diamond", "ellipse"]) {
      const host = makeElement(type, { id: "s1", x: 0, y: 0, width: 200, height: 120 });
      const lbl = makeElement("text", { id: "l1", containerId: "s1", text: "A", textAlign: "left", verticalAlign: "top", fontSize: 16, fontFamily: 2 });
      const doc = new Doc({ elements: [host, lbl] });
      const items = [];
      paintElement(doc, lbl, ID_P, VIEW_1, LIGHT, items, { allText: true });
      const box = items[0].box;
      // All 4 corners of the padded label box must lie inside the shape
      const corners = [
        [box.x, box.y],
        [box.x + box.w, box.y],
        [box.x + box.w, box.y + box.h],
        [box.x, box.y + box.h],
      ];
      for (const [cx, cy] of corners) {
        const nx = Math.abs(cx - 100) / 100;
        const ny = Math.abs(cy - 60) / 60;
        if (type === "diamond") expect(nx + ny).toBeLessThan(1);
        else expect(nx * nx + ny * ny).toBeLessThan(1);
      }
    }
  });

  test("transparent or missing label strokeColor paints readable default ink (never #888888 or null)", () => {
    for (const strokeColor of ["transparent", "", undefined]) {
      const rect = makeElement("rectangle", { id: "r1", x: 0, y: 0, width: 120, height: 80, strokeColor: "transparent", backgroundColor: "#ffffff" });
      const lbl = makeElement("text", { id: "l1", containerId: "r1", text: "Visible", strokeColor, fontSize: 20, fontFamily: 2 });
      const doc = new Doc({ elements: [rect, lbl] });
      const itemsLight = [];
      paintElement(doc, lbl, ID_P, VIEW_1, LIGHT, itemsLight, { allText: true });
      expect(itemsLight[0].color).toBeTruthy();
      expect(itemsLight[0].color).not.toBe("#888888");

      const itemsDark = [];
      paintElement(doc, lbl, ID_P, VIEW_1, DARK, itemsDark, { allText: true });
      expect(itemsDark[0].color).toBeTruthy();
      expect(itemsDark[0].color).not.toBe("#888888");
    }
  });

  test("arrow label uses styled measurement for box and background patch and honors textAlign", () => {
    const arrow = makeElement("arrow", { id: "a1", x: 0, y: 0, points: [[0, 0], [200, 0]], width: 200, height: 0 });
    const lbl = makeElement("text", {
      id: "al1",
      containerId: "a1",
      text: "Short\nLonger line",
      fontSize: 20,
      fontFamily: 2,
      textAlign: "right",
      customData: { textStyle: { weight: 700, letterSpacing: 3 } },
    });
    const doc = new Doc({ elements: [arrow, lbl] });
    const items = [];
    paintElement(doc, lbl, ID_P, VIEW_1, LIGHT, items, { allText: true });
    const bg = items.find(i => i.id === "al1:bg");
    const txt = items.find(i => i.id === "al1");
    expect(bg).toBeTruthy();
    expect(txt.align).toBe("right");
    expect(txt.weight).toBe(700);
    expect(txt.letterSpacing).toBe(3);
    const expectedSz = textSize(lbl.text, 20, 1.25, 2, nativeTextStyleOf(lbl));
    expect(txt.box.w).toBeCloseTo(expectedSz.w, 3);
    expect(txt.box.h).toBeCloseTo(expectedSz.h, 3);
  });

  test("SVG empty lines get no text-decoration and reveal trims text", () => {
    const svg = toSvg([{
      t: "text",
      id: "t1",
      x: 10,
      y: 20,
      text: "Line1\n\nLine3",
      size: 20,
      color: "#1e1e1e",
      align: "left",
      lineHeight: 1.25,
      underline: true,
      strikethrough: true,
    }], { width: 200, height: 200, background: "#ffffff" });
    const textTags = svg.match(/<text [^>]*>[^<]*<\/text>/g) ?? [];
    expect(textTags.length).toBe(3);
    expect(textTags[0]).toContain('text-decoration="underline line-through"');
    expect(textTags[1]).not.toContain("text-decoration");
    expect(textTags[2]).toContain('text-decoration="underline line-through"');

    const revealed = toSvg([{
      t: "text", id: "t2", x: 10, y: 20, text: "ABCDEF", size: 20, color: "#1e1e1e", align: "left", lineHeight: 1.25, underline: true, reveal: 0.5,
    }], { width: 200, height: 200, background: "#ffffff" });
    expect(revealed).toContain(">ABC</text>");
  });

  test("rotated shape with left/top label: paint position, outlinePoints, spatialIndex, and labelCoversAt agree", () => {
    const rect = makeElement("rectangle", {
      id: "r1", x: 100, y: 100, width: 300, height: 120, angle: Math.PI / 2,
    });
    const lbl = makeElement("text", {
      id: "l1", containerId: "r1", text: "TopLeft", fontSize: 20, fontFamily: 2,
      textAlign: "left", verticalAlign: "top",
    });
    rect.boundElements = [{ id: "l1", type: "text" }];
    const doc = new Doc({ elements: [rect, lbl] });

    // 1. Paint item rotates around host center
    const items = [];
    paintElement(doc, lbl, ID_P, VIEW_1, LIGHT, items, { allText: true });
    const hc = center(bbox(rect));
    expect(items[0].cx).toBeCloseTo(hc.x, 4);
    expect(items[0].cy).toBeCloseTo(hc.y, 4);
    expect(items[0].angle).toBeCloseTo(Math.PI / 2, 5);

    // 2. outlinePoints rotates labelBox corners around host center
    const lb = labelBox(doc, lbl, rect);
    const expectedTopLeft = rotate({ x: lb.x, y: lb.y }, hc, Math.PI / 2);
    const pts = outlinePoints(doc, lbl);
    expect(pts[0][0]).toBeCloseTo(expectedTopLeft.x, 4);
    expect(pts[0][1]).toBeCloseTo(expectedTopLeft.y, 4);

    // 3. spatialIndex finds the label at its rotated world position
    const midWorld = rotate({ x: lb.x + lb.width / 2, y: lb.y + lb.height / 2 }, hc, Math.PI / 2);
    const found = spatialIndex(doc).queryPoint(midWorld.x, midWorld.y, 2);
    expect(found.some(e => e.id === "l1")).toBe(true);

    // 4. topPaintAt / labelCoversAt hits the label at its rotated world position
    const top = topPaintAt(doc, midWorld, VIEW_1);
    expect(top?.el.id).toBe("l1");
  });
});

describe("Editor text formatting, resize, textBox, and shortcuts", () => {
  test("single standalone text exposes w, e, rotate handles; dragging w/e wraps without scaling fontSize, works when rotated, and is 1 undo step", () => {
    const ed = new Editor();
    const el = makeElement("text", {
      id: "t1", x: 100, y: 100, width: 240, height: 35,
      text: "Hello world this is a wrapping sentence",
      fontSize: 28, fontFamily: 2, lineHeight: 1.25, autoResize: true,
    });
    ed.transact(tx => tx.add(el));
    ed.select(["t1"]);

    const hs = ed.handles();
    expect(hs.map(h => h.kind === "resize" ? h.dir : h.kind).sort()).toEqual(["e", "rotate", "w"]);

    // Drag 'e' handle inward by 120px to narrow width and wrap
    const b0 = bbox(ed.doc.get("t1"));
    const eHandle = hs.find(h => h.dir === "e");
    const undoBefore = ed.undoStack.length;
    ed.pointerDown({ x: eHandle.x, y: eHandle.y });
    ed.pointerMove({ x: eHandle.x - 120, y: eHandle.y });
    ed.pointerUp({ x: eHandle.x - 120, y: eHandle.y });

    const afterE = ed.doc.get("t1");
    expect(afterE.autoResize).toBe(false);
    expect(afterE.fontSize).toBe(28);
    expect(afterE.x).toBeCloseTo(100, 3); // left edge fixed
    expect(afterE.width).toBeCloseTo(b0.w - 120, 3);
    expect(afterE.height).toBeGreaterThan(35); // wrapped into multiple lines
    expect(ed.undoStack.length).toBe(undoBefore + 1); // 1 undo step

    // Undo restores original
    ed.undo();
    expect(ed.doc.get("t1").width).toBeCloseTo(240, 3);
    expect(ed.doc.get("t1").autoResize).toBe(true);

    // Rotated text: dragging 'w' handle keeps top-right corner fixed in world space
    ed.transact(tx => { tx.get("t1").angle = Math.PI / 4; });
    const beforeRot = ed.doc.get("t1");
    const bBefore = bbox(beforeRot);
    const cBefore = center(bBefore);
    const trBefore = rotate({ x: bBefore.x + bBefore.w, y: bBefore.y }, cBefore, beforeRot.angle);
    const wHandle = ed.handles().find(h => h.dir === "w");
    ed.pointerDown({ x: wHandle.x, y: wHandle.y });
    ed.pointerMove({ x: wHandle.x + 40, y: wHandle.y + 40 });
    ed.pointerUp({ x: wHandle.x + 40, y: wHandle.y + 40 });
    const afterRot = ed.doc.get("t1");
    const bAfter = bbox(afterRot);
    const cAfter = center(bAfter);
    const trAfter = rotate({ x: bAfter.x + bAfter.w, y: bAfter.y }, cAfter, afterRot.angle);
    expect(trAfter.x).toBeCloseTo(trBefore.x, 2);
    expect(trAfter.y).toBeCloseTo(trBefore.y, 2);
    expect(afterRot.fontSize).toBe(28);
    expect(afterRot.autoResize).toBe(false);
  });

  test("multi-selection resize preserves font scaling", () => {
    const ed = new Editor();
    const t = makeElement("text", { id: "t1", x: 0, y: 0, width: 100, height: 35, text: "Hello", fontSize: 28, fontFamily: 2 });
    const r = makeElement("rectangle", { id: "r1", x: 120, y: 0, width: 80, height: 80 });
    ed.transact(tx => { tx.add(t); tx.add(r); });
    ed.select(["t1", "r1"]);
    const se = ed.handles().find(h => h.dir === "se");
    ed.pointerDown({ x: se.x, y: se.y });
    ed.pointerMove({ x: se.x + 200, y: se.y + 80 });
    ed.pointerUp({ x: se.x + 200, y: se.y + 80 });
    expect(ed.doc.get("t1").fontSize).toBeGreaterThan(28);
  });

  test("Editor.setStyle applies to standalone text, shape labels, and arrow labels without creating customData.style or writing text keys on host", () => {
    const ed = new Editor();
    const solo = makeElement("text", { id: "t1", x: 0, y: 0, width: 100, height: 35, text: "Solo", fontSize: 24, fontFamily: 2 });
    const rect = makeElement("rectangle", { id: "r1", x: 100, y: 100, width: 160, height: 80 });
    const rLbl = makeElement("text", { id: "rl1", containerId: "r1", text: "Box", fontSize: 20, fontFamily: 2 });
    rect.boundElements = [{ id: "rl1", type: "text" }];
    const arrow = makeElement("arrow", { id: "a1", x: 0, y: 200, points: [[0, 0], [200, 0]], width: 200, height: 0 });
    const aLbl = makeElement("text", { id: "al1", containerId: "a1", text: "Edge", fontSize: 18, fontFamily: 2 });
    arrow.boundElements = [{ id: "al1", type: "text" }];
    ed.transact(tx => { tx.add(solo); tx.add(rect); tx.add(rLbl); tx.add(arrow); tx.add(aLbl); });

    // selectedFont() works on arrow labels
    ed.select(["a1"]);
    expect(ed.selectedFont()).toBe(18);

    // Apply all draw-side text formatting to all three
    ed.select(["t1", "r1", "a1"]);
    ed.setStyle({
      textAlign: "right",
      verticalAlign: "bottom",
      lineHeight: 1.75,
      bold: true,
      italic: true,
      underline: true,
      strikethrough: true,
      textColor: "#e03131",
      fontFamily: 3,
      fontSize: 32,
    });

    for (const id of ["t1", "rl1", "al1"]) {
      const el = ed.doc.get(id);
      expect(el.textAlign).toBe("right");
      expect(el.verticalAlign).toBe("bottom");
      expect(el.lineHeight).toBe(1.75);
      expect(el.fontFamily).toBe(3);
      expect(el.fontSize).toBe(32);
      expect(el.customData.textStyle).toEqual({
        weight: 700, italic: true, underline: true, strikethrough: true, color: "#e03131",
      });
      expect(el.customData.style).toBeUndefined();
      expect(isStyledNativeElement(el)).toBe(false);
    }

    // Host shape and arrow must never receive text keys
    for (const hostId of ["r1", "a1"]) {
      const host = ed.doc.get(hostId);
      expect(host.textAlign).toBeUndefined();
      expect(host.verticalAlign).toBeUndefined();
      expect(host.lineHeight).toBeUndefined();
      expect(host.fontSize).toBeUndefined();
      expect(host.fontFamily).toBeUndefined();
      expect(host.customData.textStyle).toBeUndefined();
      expect(isStyledNativeElement(host)).toBe(false);
    }

    // Changing shape strokeColor does NOT change label with independent textColor
    ed.select(["r1"]);
    ed.setStyle({ strokeColor: "#2f9e44" });
    expect(ed.doc.get("r1").strokeColor).toBe("#2f9e44");
    const items = [];
    paintElement(ed.doc, ed.doc.get("rl1"), ID_P, VIEW_1, LIGHT, items, { allText: true });
    expect(items[0].color).toBe("#e03131");

    // Setting strokeColor on standalone text clears textStyle.color so Stroke stays effective
    ed.select(["t1"]);
    ed.setStyle({ strokeColor: "#2f9e44" });
    expect(ed.doc.get("t1").strokeColor).toBe("#2f9e44");
    expect(ed.doc.get("t1").customData.textStyle.color).toBeUndefined();
  });

  test("Editor.style remembers formatting chosen with nothing selected for next beginText", () => {
    const ed = new Editor();
    ed.setStyle({ bold: true, italic: true, lineHeight: 1.5, textColor: "#1971c2" });
    // Before user picks alignment: standalone -> left/top, label -> center/middle
    ed.beginText(null, { x: 50, y: 50 });
    expect(ed.text.draft.textAlign).toBe("left");
    expect(ed.text.draft.verticalAlign).toBe("top");
    expect(ed.text.draft.lineHeight).toBe(1.5);
    expect(ed.text.draft.customData.textStyle).toEqual({ weight: 700, italic: true, color: "#1971c2" });
    ed.cancelText();

    const r = makeElement("rectangle", { id: "r1", x: 0, y: 0, width: 120, height: 80 });
    ed.transact(tx => tx.add(r));
    ed.beginText(r, { x: 60, y: 40 });
    expect(ed.text.draft.textAlign).toBe("center");
    expect(ed.text.draft.verticalAlign).toBe("middle");
    expect(ed.text.draft.customData.textStyle).toEqual({ weight: 700, italic: true, color: "#1971c2" });
    ed.cancelText();

    // Once user picks alignment, next beginText uses it
    ed.select([]);
    ed.setStyle({ textAlign: "right", verticalAlign: "bottom" });
    ed.beginText(null, { x: 50, y: 50 });
    expect(ed.text.draft.textAlign).toBe("right");
    expect(ed.text.draft.verticalAlign).toBe("bottom");
  });

  test("textBox() returns full typography and padded bounds; shortcuts toggle on selection and uncommitted draft", () => {
    const ed = new Editor();
    const r = makeElement("rectangle", { id: "r1", x: 100, y: 100, width: 200, height: 100 });
    ed.transact(tx => tx.add(r));
    ed.beginText(r, { x: 200, y: 150 });
    ed.setText("Draft text");

    // Toggle B/I/U/S while editing uncommitted draft
    expect(ed.key("b", { cmd: true })).toBe(true);
    expect(ed.key("i", { cmd: true })).toBe(true);
    expect(ed.key("u", { cmd: true })).toBe(true);
    expect(ed.key("x", { cmd: true, shift: true })).toBe(true);

    const tb = ed.textBox();
    expect(tb.align).toBe("center");
    expect(tb.verticalAlign).toBe("middle");
    expect(tb.weight).toBe(700);
    expect(tb.italic).toBe(true);
    expect(tb.underline).toBe(true);
    expect(tb.strikethrough).toBe(true);
    expect(tb.lineHeight).toBe(1.25);
    expect(tb.x).toBeCloseTo(100 + LABEL_PAD + ed.view.x, 3);
    expect(tb.w).toBeCloseTo(200 - LABEL_PAD * 2, 3);

    ed.commitText();
    const lbl = ed.doc.labelOf(ed.doc.get("r1"));
    expect(lbl.customData.textStyle).toEqual({ weight: 700, italic: true, underline: true, strikethrough: true });

    // Frame-name editing is unchanged
    const f = makeElement("frame", { id: "f1", x: 0, y: 0, width: 300, height: 200, name: "Frame 1" });
    ed.transact(tx => tx.add(f));
    ed.beginText(f, { x: 10, y: 10 });
    const ftb = ed.textBox();
    expect(ftb.size).toBe(13);
    expect(ftb.align).toBe("left");
    expect(ftb.h).toBe(24);
  });

  test("rotated shape resize measures label with resolved weight and letterSpacing", () => {
    const ed = new Editor();
    const r = makeElement("rectangle", { id: "r1", x: 100, y: 100, width: 220, height: 180, angle: Math.PI / 6 });
    const lNormal = makeElement("text", { id: "l1", containerId: "r1", text: "Heading", fontSize: 24, fontFamily: 2 });
    r.boundElements = [{ id: "l1", type: "text" }];
    ed.transact(tx => { tx.add(r); tx.add(lNormal); });
    ed.select(["r1"]);
    const eHandle = ed.handles().find(h => h.dir === "e");
    expect(eHandle).toBeTruthy();
    ed.pointerDown(eHandle, {});
    ed.pointerMove({ x: eHandle.x - 20, y: eHandle.y }, {});
    ed.pointerUp({ x: eHandle.x - 20, y: eHandle.y }, {});
    const normalFont = ed.doc.get("l1").fontSize;

    // Repeat with bold + wide letterSpacing: fitted font must be strictly smaller because styled text is wider
    const ed2 = new Editor();
    const r2 = makeElement("rectangle", { id: "r2", x: 100, y: 100, width: 220, height: 180, angle: Math.PI / 6 });
    const lWide = makeElement("text", {
      id: "l2", containerId: "r2", text: "Heading", fontSize: 24, fontFamily: 2,
      customData: { textStyle: { weight: 800, letterSpacing: 6 } },
    });
    r2.boundElements = [{ id: "l2", type: "text" }];
    ed2.transact(tx => { tx.add(r2); tx.add(lWide); });
    ed2.select(["r2"]);
    const eHandle2 = ed2.handles().find(h => h.dir === "e");
    ed2.pointerDown(eHandle2, {});
    ed2.pointerMove({ x: eHandle2.x - 20, y: eHandle2.y }, {});
    ed2.pointerUp({ x: eHandle2.x - 20, y: eHandle2.y }, {});
    expect(ed2.doc.get("l2").fontSize).toBeLessThan(normalFont);
  });

  test("Excalidraw export and re-import preserves textStyle, alignment, and lineHeight", () => {
    const ed = new Editor();
    const t = makeElement("text", {
      id: "t1", x: 20, y: 30, width: 180, height: 60, text: "Exported",
      fontSize: 24, fontFamily: 2, textAlign: "right", verticalAlign: "bottom", lineHeight: 1.5, autoResize: false,
      customData: { textStyle: { weight: 700, italic: true, underline: true, strikethrough: true, color: "#1971c2" } },
    });
    ed.transact(tx => tx.add(t));
    const raw = JSON.stringify(exportToExcalidraw(ed.scene()));
    const parsed = parseExcalidraw(raw);
    expect(parsed.ok).toBe(true);
    const re = parsed.elements.find(e => e.type === "text");
    expect(re.textAlign).toBe("right");
    expect(re.verticalAlign).toBe("bottom");
    expect(re.lineHeight).toBe(1.5);
    expect(re.customData.textStyle).toEqual({
      weight: 700, italic: true, underline: true, strikethrough: true, color: "#1971c2",
    });
  });
});
