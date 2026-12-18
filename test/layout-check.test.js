// @ts-check
import { describe, test, expect } from "bun:test";
import { makeElement } from "../packages/core/model.js";
import { fitLabelFontSize, labelHostHeight } from "../packages/core/text.js";
import { checkBoardLayout, findClearRect } from "../packages/core/layout-check.js";
import { Editor } from "../packages/core/editor.js";

describe("fitLabelFontSize", () => {
  test("scales short labels up to fill large boxes and shrinks dense labels to avoid overflow", () => {
    const bigBox = { type: "rectangle", width: 260, height: 120 };
    const shortFs = fitLabelFontSize("API Gateway", bigBox);
    expect(shortFs).toBeGreaterThanOrEqual(28);
    expect(shortFs).toBeLessThanOrEqual(44);

    const denseText = "7 First Principles:\n1. Unit of work = accepted change\n2. Attention is scarce\n3. Deterministic transitions\n4. Sealed Oracle\n5. Cross-model diversity";
    const denseFs = fitLabelFontSize(denseText, { type: "rectangle", width: 220, height: 160 }, { min: 14, max: 44 });
    expect(denseFs).toBeLessThan(shortFs);
    expect(denseFs).toBeGreaterThanOrEqual(14);
  });

  test("Editor defaults to fontSize 28, auto-fits box labels, and respects manual fontSize overrides", () => {
    const ed = new Editor();
    expect(ed.style.fontSize).toBe(28);

    const rect = makeElement("rectangle", { id: "r1", x: 0, y: 0, width: 280, height: 140 });
    ed.transact(tx => tx.add(rect));
    ed.beginText(ed.doc.get("r1"), { x: 140, y: 70 });
    ed.text.value = "API";
    ed.commitText();

    const lbl = ed.doc.labelOf(ed.doc.get("r1"));
    expect(lbl).toBeTruthy();
    expect(lbl.fontSize).toBeGreaterThanOrEqual(36);

    // Explicit user override locks fixedFontSize
    ed.select(["r1"]);
    ed.setStyle({ fontSize: 20 });
    const updatedLbl = ed.doc.labelOf(ed.doc.get("r1"));
    expect(updatedLbl.fontSize).toBe(20);
    expect(updatedLbl.customData?.fixedFontSize).toBe(true);
  });
});

describe("checkBoardLayout & findClearRect", () => {
  test("clean non-overlapping layout passes with ok: true", () => {
    const a = makeElement("rectangle", { id: "r1", x: 0, y: 0, width: 180, height: 90 });
    const b = makeElement("rectangle", { id: "r2", x: 260, y: 0, width: 180, height: 90 });
    const outer = makeElement("frame", { id: "f1", x: -40, y: -40, width: 520, height: 200, name: "Outer" });
    const inner = makeElement("frame", { id: "f2", x: -20, y: -20, width: 220, height: 140, name: "Inner" });
    const arrow = makeElement("arrow", {
      id: "a1", x: 180, y: 45, points: [[0, 0], [80, 0]],
      startBinding: { elementId: "r1" }, endBinding: { elementId: "r2" },
    });
    const report = checkBoardLayout([outer, inner, a, b, arrow], []);
    expect(report.ok).toBe(true);
    expect(report.clashes).toEqual([]);
  });

  test("detects shape-overlap, note-covers-shape, frame-overlap, text-overflow, arrow-crosses-box, and escaped-newline", () => {
    const a = makeElement("rectangle", { id: "r1", x: 0, y: 0, width: 200, height: 100 });
    const b = makeElement("rectangle", { id: "r2", x: 120, y: 40, width: 200, height: 100 });
    const c = makeElement("rectangle", { id: "r3", x: 500, y: 0, width: 180, height: 100 });
    const mid = makeElement("rectangle", { id: "rMid", x: 260, y: 0, width: 140, height: 100 });
    // Arrow from r1 to r3 cutting straight across rMid
    const arrow = makeElement("arrow", {
      id: "a1", x: 200, y: 50, points: [[0, 0], [300, 0]],
      startBinding: { elementId: "r1" }, endBinding: { elementId: "r3" },
    });
    // Partially overlapping sibling frames
    const f1 = makeElement("frame", { id: "f1", x: 0, y: 200, width: 300, height: 200, name: "Fleet" });
    const f2 = makeElement("frame", { id: "f2", x: 180, y: 260, width: 300, height: 200, name: "Adapters" });
    // Sticky note covering r3 AND overflowing height AND containing literal \n
    const note = makeElement("rectangle", { id: "n1", x: 510, y: 10, width: 180, height: 60 });
    const noteText = makeElement("text", {
      id: "nt1", containerId: "n1", x: 510, y: 10, fontSize: 24, fontFamily: 2,
      text: "Principles:\\n1. One\\n2. Two\\n3. Three\\n4. Four",
    });

    const report = checkBoardLayout([a, b, c, mid, arrow, f1, f2], [note, noteText]);
    expect(report.ok).toBe(false);
    const kinds = new Set(report.clashes.map(x => x.kind));
    expect(kinds.has("shape-overlap")).toBe(true);
    expect(kinds.has("note-covers-shape")).toBe(true);
    expect(kinds.has("frame-overlap")).toBe(true);
    expect(kinds.has("text-overflow")).toBe(true);
    expect(kinds.has("arrow-crosses-box")).toBe(true);
    expect(kinds.has("escaped-newline")).toBe(true);

    // Suggested clear position for the note has zero overlap with board shapes
    const noteClash = report.clashes.find(x => x.kind === "note-covers-shape");
    expect(noteClash?.suggestedPosition).toBeTruthy();
    const clear = findClearRect([a, b, c, mid], [], { width: 180, height: 120 });
    const movedNote = { ...note, x: clear.x, y: clear.y, height: 120 };
    const after = checkBoardLayout([a, c], [movedNote]);
    expect(after.clashes.filter(x => x.kind === "note-covers-shape")).toEqual([]);
    expect(labelHostHeight(noteText, note)).toBeGreaterThan(60);
  });
});
