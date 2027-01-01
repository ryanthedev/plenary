import { describe, test, expect, afterAll } from "bun:test";
import { paint } from "../../web/adapters/dom/paint.js";
import { clipboardKey } from "../../web/core/roles.js";
import { createOfflineQueue } from "../../web/core/offline-queue.js";
import { contextualPropKeys, isStyledNativeElement } from "../../web/core/ribbon.js";
import { propsModel } from "../../web/adapters/dom/panel.js";
import { localRoom } from "../../web/adapters/transport/local.js";
import { createSession } from "../../web/core/session.js";
import { memoryStore } from "../../web/adapters/storage/memory.js";
import { mountApp } from "../../web/adapters/dom/app.js";
import { makeElement } from "../../packages/core/model.js";
import { installPage as install, stub, restoreGlobals } from "./stub-page.js";

let page;
const installPage = () => (page = install());
const savedInnerWidth = Object.getOwnPropertyDescriptor(globalThis, "innerWidth");
const savedInnerHeight = Object.getOwnPropertyDescriptor(globalThis, "innerHeight");
afterAll(() => {
  restoreGlobals();
  if (savedInnerWidth) Object.defineProperty(globalThis, "innerWidth", savedInnerWidth);
  else delete globalThis.innerWidth;
  if (savedInnerHeight) Object.defineProperty(globalThis, "innerHeight", savedInnerHeight);
  else delete globalThis.innerHeight;
});

function makeCtx({ nativeSpacing = true } = {}) {
  const calls = [];
  const ctx = {
    font: "",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    textAlign: "left",
    textBaseline: "alphabetic",
    globalAlpha: 1,
    save() { calls.push(["save"]); },
    restore() { calls.push(["restore"]); },
    setTransform() {},
    fillRect() {},
    translate(x, y) { calls.push(["translate", x, y]); },
    rotate(a) { calls.push(["rotate", a]); },
    beginPath() { calls.push(["beginPath"]); },
    moveTo(x, y) { calls.push(["moveTo", x, y]); },
    lineTo(x, y) { calls.push(["lineTo", x, y]); },
    stroke() { calls.push(["stroke", ctx.strokeStyle, ctx.lineWidth]); },
    setLineDash() {},
    measureText(s) { return { width: String(s).length * 10 }; },
    fillText(t, x, y) { calls.push(["fillText", t, x, y, ctx.textAlign, ctx.fillStyle, ctx.font]); },
  };
  if (nativeSpacing) ctx.letterSpacing = "0px";
  return { ctx, calls };
}

describe("Canvas2D paint.js alignment, letterSpacing fallback, and decorations", () => {
  test("honors all 3 horizontal x 3 vertical alignments on boxed text", () => {
    const box = { x: 100, y: 200, w: 200, h: 100 };
    for (const align of ["left", "center", "right"]) {
      for (const verticalAlign of ["top", "middle", "bottom"]) {
        const { ctx, calls } = makeCtx();
        paint(ctx, [{
          t: "text", text: "Hi", size: 20, lineHeight: 1.25, color: "#1971c2",
          align, verticalAlign, box, underline: true, strikethrough: true,
        }], { width: 400, height: 400, dpr: 1, background: "#ffffff" });
        const ft = calls.find(c => c[0] === "fillText");
        expect(ft[4]).toBe(align);
        const expectedX = align === "left" ? 100 : align === "right" ? 300 : 200;
        expect(ft[2]).toBeCloseTo(expectedX, 3);
        const lh = 25;
        const top = verticalAlign === "top" ? 200 : verticalAlign === "bottom" ? 300 - lh : 200 + (100 - lh) / 2;
        expect(ft[3]).toBeCloseTo(top + lh * 0.75, 3);
        // Both underline and strikethrough stroked in text color
        const strokes = calls.filter(c => c[0] === "stroke");
        expect(strokes.length).toBe(2);
        expect(strokes[0][1]).toBe("#1971c2");
        expect(strokes[1][1]).toBe("#1971c2");
      }
    }
  });

  test("per-character letterSpacing fallback works on boxed text and empty lines get no decoration", () => {
    const { ctx, calls } = makeCtx({ nativeSpacing: false });
    paint(ctx, [{
      t: "text", text: "AB\n\nCD", size: 20, lineHeight: 1.25, color: "#e03131",
      align: "center", verticalAlign: "middle", letterSpacing: 4,
      box: { x: 0, y: 0, w: 200, h: 100 }, underline: true,
    }], { width: 200, height: 100, dpr: 1, background: "#ffffff" });
    const fts = calls.filter(c => c[0] === "fillText");
    expect(fts.map(c => c[1])).toEqual(["A", "B", "C", "D"]);
    // Only 2 non-empty lines get underline strokes (empty middle line gets none)
    const strokes = calls.filter(c => c[0] === "stroke");
    expect(strokes.length).toBe(2);
  });
});

describe("roles.js, offline-queue.js, and ribbon.js", () => {
  test("clipboardKey excludes Cmd/Ctrl+Shift+X while keeping Cmd/Ctrl+X, C, V", () => {
    expect(clipboardKey("x", { cmd: true })).toBe(true);
    expect(clipboardKey("x", { ctrl: true })).toBe(true);
    expect(clipboardKey("c", { cmd: true })).toBe(true);
    expect(clipboardKey("v", { cmd: true })).toBe(true);
    expect(clipboardKey("x", { cmd: true, shift: true })).toBe(false);
    expect(clipboardKey("x", { ctrl: true, shift: true })).toBe(false);
  });

  test("offline-queue coalesces consecutive lineHeight edits", () => {
    const q = createOfflineQueue({ boardId: "b1" });
    const base = makeElement("text", { id: "t1", text: "Hi", lineHeight: 1.25 });
    const r1 = q.enqueue({ stream: "board", elements: [{ ...base, lineHeight: 1.5, version: 2 }] });
    const r2 = q.enqueue({ stream: "board", elements: [{ ...base, lineHeight: 1.75, version: 3 }] });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r2.coalesced).toBe(true);
    expect(q.pending().length).toBe(1);
    expect(q.pending()[0].elements[0].lineHeight).toBe(1.75);
  });

  test("contextualPropKeys handles labeled arrows and auto-sized standalone text", () => {
    const plainArrow = contextualPropKeys({ selectionTypes: ["arrow"] });
    expect(plainArrow).not.toContain("fontFamily");
    expect(plainArrow).not.toContain("textAlign");

    const labeledArrow = contextualPropKeys({ selectionTypes: ["arrow"], hasArrowLabel: true });
    expect(labeledArrow).toContain("fontFamily");
    expect(labeledArrow).toContain("fontSize");
    expect(labeledArrow).toContain("textAlign");
    expect(labeledArrow).toContain("textFormat");
    expect(labeledArrow).toContain("textColor");
    expect(labeledArrow).toContain("lineHeight");
    expect(labeledArrow).not.toContain("verticalAlign");

    const autoText = contextualPropKeys({ selectionTypes: ["text"], showVerticalAlign: false });
    expect(autoText).toContain("textAlign");
    expect(autoText).not.toContain("verticalAlign");

    const fixedText = contextualPropKeys({ selectionTypes: ["text"], showVerticalAlign: true });
    expect(fixedText).toContain("verticalAlign");
  });
});

describe("Mounted desktop ribbon, mobile sheet, annotator notes, and #ink", () => {
  const USERS = {
    "t-ada": { user: "ada", role: "owner" },
    "t-ann": { user: "ann", role: "annotator" },
    "t-vi": { user: "vi", role: "viewer" },
  };

  function setup({ token = "t-ada", phone = false } = {}) {
    installPage();
    if (phone) {
      globalThis.innerWidth = 390;
      globalThis.innerHeight = 844;
      globalThis.matchMedia = q => ({ matches: q.includes("coarse") || q.includes("max-width"), addEventListener() {}, removeEventListener() {} });
    } else {
      if (savedInnerWidth) Object.defineProperty(globalThis, "innerWidth", savedInnerWidth);
      else delete globalThis.innerWidth;
      if (savedInnerHeight) Object.defineProperty(globalThis, "innerHeight", savedInnerHeight);
      else delete globalThis.innerHeight;
    }
    const net = localRoom({ board: "b-txt", users: USERS, clock: true });
    const app = mountApp({
      startSession: ({ mine, onChange }) =>
        createSession({
          join: () => net.join(),
          token,
          board: "b-txt",
          client: USERS[token].user,
          user: USERS[token].user,
          mine,
          onChange,
          clock: net.clock,
        }),
      net: { kind: "local", put() {}, onFile() {} },
      board: "b-txt",
      me: { user: USERS[token].user, name: USERS[token].user, role: null },
      prefs: memoryStore(),
      theme: "light",
      clock: net.clock,
    });
    const step = (n = 1) => {
      for (let i = 0; i < n; i++) {
        while (net.step());
        net.advance(16);
        while (net.step());
        const q = stub.frames;
        stub.frames = [];
        for (const fn of q) fn();
      }
    };
    step(3);
    return { net, app, S: app.S, step, byId: page.byId };
  }

  const findAll = (root, pred) => root.all().filter(pred);

  test("desktop ribbon renders all text controls with aria-pressed, updates selection, and hides V-Align for auto-sized text and labeled arrows", () => {
    const { S, step, byId } = setup();
    const ed = S.eds.board;
    const rect = makeElement("rectangle", { id: "r1", x: 100, y: 100, width: 200, height: 100 });
    const lbl = makeElement("text", { id: "l1", containerId: "r1", text: "Hello", fontSize: 24, fontFamily: 2 });
    rect.boundElements = [{ id: "l1", type: "text" }];
    ed.transact(tx => { tx.add(rect); tx.add(lbl); });
    ed.select(["r1"]);
    step(3);

    const panel = byId.panel;
    const boldBtn = findAll(panel, e => e.attrs?.["aria-label"] === "Bold")[0];
    const italicBtn = findAll(panel, e => e.attrs?.["aria-label"] === "Italic")[0];
    const underlineBtn = findAll(panel, e => e.attrs?.["aria-label"] === "Underline")[0];
    const strikeBtn = findAll(panel, e => e.attrs?.["aria-label"] === "Strikethrough")[0];
    const alignLeftBtn = findAll(panel, e => e.attrs?.["aria-label"] === "Align left")[0];
    const vAlignTopBtn = findAll(panel, e => e.attrs?.["aria-label"] === "Align top")[0];
    const lhBtn = findAll(panel, e => e.attrs?.["aria-label"] === "Line height 1.5")[0];
    const sizeInput = findAll(panel, e => e.attrs?.["aria-label"] === "Font size" && e.tagName === "INPUT")[0];
    const textColorBtn = findAll(panel, e => e.attrs?.["data-color-popover"] === "textColor")[0];

    expect(boldBtn).toBeTruthy();
    expect(italicBtn).toBeTruthy();
    expect(underlineBtn).toBeTruthy();
    expect(strikeBtn).toBeTruthy();
    expect(alignLeftBtn).toBeTruthy();
    expect(vAlignTopBtn).toBeTruthy();
    expect(lhBtn).toBeTruthy();
    expect(sizeInput).toBeTruthy();
    expect(textColorBtn).toBeTruthy();
    expect(boldBtn.attrs["aria-pressed"]).toBe("false");

    boldBtn.click();
    alignLeftBtn.click();
    vAlignTopBtn.click();
    lhBtn.click();
    step(3);

    const updated = ed.doc.get("l1");
    expect(updated.customData.textStyle.weight).toBe(700);
    expect(updated.textAlign).toBe("left");
    expect(updated.verticalAlign).toBe("top");
    expect(updated.lineHeight).toBe(1.5);
    expect(isStyledNativeElement(updated)).toBe(false);

    // Auto-sized standalone text hides V-Align
    const solo = makeElement("text", { id: "t1", x: 10, y: 10, width: 100, height: 35, text: "Auto", autoResize: true });
    S.act("board", e => { e.transact(tx => tx.add(solo)); e.select(["t1"]); });
    step(20);
    const propsSec1 = findAll(panel, e => e.attrs?.["data-sec"] === "properties")[0];
    expect(findAll(propsSec1, e => e.attrs?.["aria-label"] === "Align top").length).toBe(0);
    expect(findAll(propsSec1, e => e.attrs?.["aria-label"] === "Align left").length).toBe(1);

    // Arrow with label shows text controls and hides V-Align
    const arrow = makeElement("arrow", { id: "a1", x: 0, y: 0, points: [[0, 0], [100, 0]], width: 100, height: 0 });
    const aLbl = makeElement("text", { id: "al1", containerId: "a1", text: "Edge", fontSize: 20, fontFamily: 2 });
    arrow.boundElements = [{ id: "al1", type: "text" }];
    S.act("board", e => { e.transact(tx => { tx.add(arrow); tx.add(aLbl); }); e.select(["a1"]); });
    step(20);
    const propsSec2 = findAll(panel, e => e.attrs?.["data-sec"] === "properties")[0];
    expect(propsModel(ed).fontSize).toBe(20);
    expect(findAll(propsSec2, e => e.attrs?.["aria-label"] === "Align left").length).toBe(1);
    expect(findAll(propsSec2, e => e.attrs?.["aria-label"] === "Align top").length).toBe(0);
  });

  test("annotator sees text controls on notes", () => {
    const { S, step, byId } = setup({ token: "t-ann" });
    const note = makeElement("rectangle", { id: "n1", x: 50, y: 50, width: 160, height: 120, backgroundColor: "#fff3bf" });
    const nLbl = makeElement("text", { id: "nl1", containerId: "n1", text: "Sticky", fontSize: 20, fontFamily: 1 });
    note.boundElements = [{ id: "nl1", type: "text" }];
    S.eds.notes.transact(tx => { tx.add(note); tx.add(nLbl); });
    S.eds.notes.select(["n1"]);
    step(3);

    const panel = byId.panel;
    expect(findAll(panel, e => e.attrs?.["aria-label"] === "Bold").length).toBe(1);
    expect(findAll(panel, e => e.attrs?.["aria-label"] === "Align left").length).toBe(1);
    expect(findAll(panel, e => e.attrs?.["aria-label"] === "Align top").length).toBe(1);
    expect(findAll(panel, e => e.attrs?.["aria-label"] === "Line height 1.5").length).toBe(1);
  });

  test("mobile sheet renders text controls with >= 44px touch targets, aria-pressed, and hides text rows for unlabeled arrows", () => {
    const { app, S, step, byId } = setup({ phone: true });
    const ed = S.eds.board;
    const rect = makeElement("rectangle", { id: "r1", x: 100, y: 100, width: 200, height: 100 });
    const lbl = makeElement("text", { id: "l1", containerId: "r1", text: "Box", fontSize: 20, fontFamily: 2 });
    rect.boundElements = [{ id: "l1", type: "text" }];
    ed.transact(tx => { tx.add(rect); tx.add(lbl); });
    ed.select(["r1"]);
    step(3);

    // Open mobile Style sheet via the dock's Style button
    const styleBtn = findAll(byId.dock, e => e.tagName === "BUTTON" && e.textContent.includes("Style"))[0];
    expect(styleBtn).toBeTruthy();
    styleBtn.click();
    step(3);

    expect(app.ui.sheet).toBe("panel");
    const sheet = byId.sheet;
    expect(sheet.hidden).toBe(false);

    // All text controls must exist with aria-pressed and >= 44px touch targets
    const requiredLabels = [
      "Bold", "Italic", "Underline", "Strikethrough",
      "Align left", "Align center", "Align right",
      "Align top", "Align middle", "Align bottom",
      "Line height 1.0", "Line height 1.25", "Line height 1.5", "Line height 1.75",
    ];
    for (const label of requiredLabels) {
      const btn = findAll(sheet, e => e.attrs?.["aria-label"] === label)[0];
      expect(btn).toBeTruthy();
      expect(["true", "false"]).toContain(btn.attrs["aria-pressed"]);
      expect(btn.style.minHeight).toBe("44px");
      expect(btn.style.minWidth).toBe("44px");
    }

    const sizeInput = findAll(sheet, e => e.attrs?.["aria-label"] === "Font size" && e.tagName === "INPUT")[0];
    expect(sizeInput).toBeTruthy();
    expect(sizeInput.style.minHeight).toBe("44px");

    const textSwatches = findAll(sheet, e => e.attrs?.["data-fk"]?.startsWith("chip:textColor:"));
    expect(textSwatches.length).toBeGreaterThan(0);
    for (const sw of textSwatches) {
      expect(["true", "false"]).toContain(sw.attrs["aria-pressed"]);
      expect(sw.style.minHeight).toBe("44px");
      expect(sw.style.minWidth).toBe("44px");
    }
    const strokeSwatches = findAll(sheet, e => e.attrs?.["data-fk"]?.startsWith("chip:strokeColor:"));
    expect(strokeSwatches.length).toBeGreaterThan(0);
    for (const sw of strokeSwatches) {
      expect(["true", "false"]).toContain(sw.attrs["aria-pressed"]);
    }

    // Unlabeled arrow hides text rows in the mobile sheet
    const arrow = makeElement("arrow", { id: "a1", x: 0, y: 0, points: [[0, 0], [100, 0]], width: 100, height: 0 });
    S.act("board", e => { e.transact(tx => tx.add(arrow)); e.select(["a1"]); });
    step(20);
    expect(findAll(sheet, e => e.attrs?.["aria-label"] === "Bold").length).toBe(0);
    expect(findAll(sheet, e => e.attrs?.["aria-label"] === "Align left").length).toBe(0);
    expect(findAll(sheet, e => e.attrs?.["aria-label"] === "Align top").length).toBe(0);
    expect(findAll(sheet, e => e.attrs?.["aria-label"] === "Font size").length).toBe(0);

    // Labeled arrow shows text controls (except V-Align) in the mobile sheet
    const aLbl = makeElement("text", { id: "al1", containerId: "a1", text: "Edge", fontSize: 20, fontFamily: 2 });
    S.act("board", e => {
      e.transact(tx => {
        tx.add(aLbl);
        tx.get("a1").boundElements = [{ id: "al1", type: "text" }];
      });
      e.select(["a1"]);
    });
    step(20);
    expect(findAll(sheet, e => e.attrs?.["aria-label"] === "Bold").length).toBe(1);
    expect(findAll(sheet, e => e.attrs?.["aria-label"] === "Align left").length).toBe(1);
    expect(findAll(sheet, e => e.attrs?.["aria-label"] === "Font size").length).toBe(1);
    expect(findAll(sheet, e => e.attrs?.["aria-label"] === "Align top").length).toBe(0);
  });

  test("unchanged shortcuts: Cmd+X cuts, Cmd+Shift+L locks, Cmd+Shift+E opens export, plain B/S/I keep behavior", () => {
    const { S, step, byId } = setup();
    const ed = S.eds.board;
    const rect = makeElement("rectangle", { id: "r1", x: 50, y: 50, width: 120, height: 80, backgroundColor: "transparent", strokeStyle: "solid" });
    ed.transact(tx => tx.add(rect));
    ed.select(["r1"]);
    step(3);

    // Plain B cycles fill color, plain S cycles stroke style
    const bgBefore = ed.doc.get("r1").backgroundColor;
    expect(S.key("b", {})).toBe(true);
    expect(ed.doc.get("r1").backgroundColor).not.toBe(bgBefore);

    const styleBefore = ed.doc.get("r1").strokeStyle;
    expect(S.key("s", {})).toBe(true);
    expect(ed.doc.get("r1").strokeStyle).not.toBe(styleBefore);

    // Cmd/Ctrl+Shift+L toggles lock on selection
    expect(ed.doc.get("r1").locked).toBeFalsy();
    expect(S.key("l", { cmd: true, shift: true })).toBe(true);
    expect(ed.doc.get("r1").locked).toBe(true);
    expect(S.key("l", { cmd: true, shift: true })).toBe(true);
    expect(ed.doc.get("r1").locked).toBe(false);

    // Cmd/Ctrl+X is still claimed as clipboard cut, and cuts selection via clipboard handler
    expect(clipboardKey("x", { cmd: true })).toBe(true);
    expect(clipboardKey("x", { ctrl: true })).toBe(true);
    let cutPayload = "";
    page.doc.fire("cut", {
      target: page.doc.body,
      clipboardData: { setData(_t, d) { cutPayload = d; } },
    });
    step(2);
    expect(cutPayload).toContain("r1");
    expect(ed.doc.get("r1")).toBeNull();

    // Plain I toggles the Properties/Side panel (and does NOT toggle italic)
    const italicBefore = Boolean(ed.style.italic);
    const panelOpenBefore = !byId.panel.hidden;
    page.doc.fire("keydown", { target: page.doc.body, key: "i", code: "KeyI", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false });
    step(2);
    expect(Boolean(ed.style.italic)).toBe(italicBefore);
    expect(!byId.panel.hidden).not.toBe(panelOpenBefore);

    // Cmd/Ctrl+Shift+E still opens the Export dialog
    page.doc.fire("keydown", { target: page.doc.body, key: "E", code: "KeyE", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false });
    step(2);
    expect(byId.dialogs.textContent).toContain("Export");
  });

  test("leaving highlighter tool does not clobber remembered text style or active text edit", () => {
    const { S, step } = setup();
    const ed = S.eds.board;
    ed.setStyle({ bold: true, textAlign: "right" });
    S.setTool("highlighter");
    step(2);
    S.setTool("select");
    step(2);
    expect(ed.style.bold).toBe(true);
    expect(ed.style.textAlign).toBe("right");
  });

  test("syncText mirrors typography live onto #ink, shortcuts preserve text/caret, and closing resets styles", () => {
    const { S, step, byId } = setup();
    const ed = S.eds.board;
    const ink = byId.ink;
    ed.beginText(null, { x: 100, y: 100 });
    ed.setText("Hello");
    step(2);

    ink.value = "Hello";
    ink.selectionStart = 2;
    ink.selectionEnd = 2;
    const firedB = ink.fire("keydown", { key: "b", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false });
    expect(firedB.defaultPrevented).toBe(true);
    expect(ink.value).toBe("Hello");
    expect(ink.selectionStart).toBe(2);
    expect(ink.style.fontWeight).toBe("700");

    // Toggle italic, underline, and strikethrough too
    ink.fire("keydown", { key: "i", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false });
    expect(ink.style.fontStyle).toBe("italic");
    ink.fire("keydown", { key: "u", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false });
    expect(ink.style.textDecoration).toContain("underline");
    ink.fire("keydown", { key: "x", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false });
    expect(ink.style.textDecoration).toContain("line-through");

    // Closing #ink resets typography styles so nothing leaks
    ed.commitText();
    step(2);
    expect(ink.style.display).toBe("none");
    expect(ink.style.fontWeight).toBe("");
    expect(ink.style.fontStyle).toBe("");
    expect(ink.style.textDecoration).toBe("");
    expect(ink.style.color).toBe("");
  });
});
