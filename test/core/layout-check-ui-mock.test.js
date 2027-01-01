// @ts-check
import { describe, test, expect } from "bun:test";
import { makeElement } from "../../packages/core/model.js";
import { Doc } from "../../packages/core/doc.js";
import { checkBoardLayout } from "../../packages/core/layout-check.js";

describe("checkBoardLayout mode validation and backward compatibility (B1, B2)", () => {
  test("invalid mode throws TypeError naming allowed modes", () => {
    const fn = () => checkBoardLayout([], [], { mode: /** @type {any} */ ("invalid") });
    expect(fn).toThrow(TypeError);
    try {
      fn();
    } catch (err) {
      expect(err.message).toContain("diagram");
      expect(err.message).toContain("ui-mock");
      expect(err.message).toContain("auto");
    }
  });

  test("omitted mode and explicit diagram mode produce deep-equal reports", () => {
    const outer = makeElement("rectangle", { id: "card", x: 0, y: 0, width: 300, height: 200 });
    const inner = makeElement("rectangle", { id: "btn", x: 20, y: 20, width: 100, height: 48 });
    const rDefault = checkBoardLayout([outer, inner], []);
    const rDiagram = checkBoardLayout([outer, inner], [], { mode: "diagram" });
    expect(rDefault).toEqual(rDiagram);
    expect(rDefault.clashes.some(c => c.kind === "shape-overlap")).toBe(true);
  });

  test("auto resolves to ui-mock when a non-frame shape strictly encloses another and no live arrow has bindings", () => {
    const card = makeElement("rectangle", { id: "card", x: 0, y: 0, width: 300, height: 200, backgroundColor: "#ffffff" });
    const btn = makeElement("rectangle", { id: "btn", x: 20, y: 20, width: 120, height: 48, backgroundColor: "#111113" });
    const unboundArrow = makeElement("arrow", { id: "a1", x: 350, y: 20, points: [[0, 0], [80, 0]] });

    const report = checkBoardLayout([card, btn, unboundArrow], [], { mode: "auto" });
    expect(report.clashes.filter(c => c.kind === "shape-overlap")).toEqual([]);
  });

  test("auto resolves to diagram when a live arrow has a binding or when there is no strict nesting", () => {
    const card = makeElement("rectangle", { id: "card", x: 0, y: 0, width: 300, height: 200 });
    const btn = makeElement("rectangle", { id: "btn", x: 20, y: 20, width: 120, height: 48 });
    const boundArrow = makeElement("arrow", {
      id: "a1", x: 300, y: 100, points: [[0, 0], [100, 0]],
      startBinding: { elementId: "card" },
    });
    const withArrow = checkBoardLayout([card, btn, boundArrow], [], { mode: "auto" });
    expect(withArrow.clashes.some(c => c.kind === "shape-overlap")).toBe(true);

    // No strict nesting (only partial overlap) -> resolves to diagram; standalone text contrast not checked in diagram
    const a = makeElement("rectangle", { id: "r1", x: 0, y: 0, width: 100, height: 100 });
    const b = makeElement("rectangle", { id: "r2", x: 50, y: 50, width: 100, height: 100 });
    const lowContrast = makeElement("text", { id: "t1", x: 400, y: 10, fontSize: 16, strokeColor: "#999999", text: "Muted" });
    const noNest = checkBoardLayout([a, b, lowContrast], [], { mode: "auto" });
    expect(noNest.clashes.some(c => c.kind === "contrast")).toBe(false);
  });
});

describe("checkBoardLayout ui-mock containment and collisions (B3, B4)", () => {
  test("3-level containment (frame > card > button) and interior divider line produce no overlap or crossing clash", () => {
    const frame = makeElement("frame", { id: "f1", x: 0, y: 0, width: 1200, height: 800, name: "Desktop" });
    const card = makeElement("rectangle", { id: "card", x: 40, y: 40, width: 400, height: 300, backgroundColor: "#ffffff" });
    const btn = makeElement("rectangle", { id: "btn", x: 64, y: 220, width: 120, height: 48, backgroundColor: "#111113" });
    const btnLabel = makeElement("text", { id: "lbl", containerId: "btn", x: 64, y: 220, fontSize: 16, strokeColor: "#1e1e1e", text: "Continue" });
    const divider = makeElement("line", { id: "div", x: 56, y: 180, points: [[0, 0], [368, 0]] });

    const report = checkBoardLayout([frame, card, btn, btnLabel, divider], [], { mode: "ui-mock" });
    expect(report.ok).toBe(true);
    expect(report.clashes).toEqual([]);
  });

  test("reports shape-overlap once per pair for partial collisions, straddling frame edge, overlapping siblings, and identical boxes", () => {
    const frame = makeElement("frame", { id: "f1", x: 0, y: 0, width: 500, height: 400, name: "Screen" });
    const card = makeElement("rectangle", { id: "card", x: 20, y: 20, width: 400, height: 300 });
    // Overlapping siblings inside card
    const sib1 = makeElement("rectangle", { id: "s1", x: 40, y: 40, width: 120, height: 60 });
    const sib2 = makeElement("rectangle", { id: "s2", x: 100, y: 60, width: 120, height: 60 });
    // Identical boxes inside card
    const dup1 = makeElement("rectangle", { id: "d1", x: 40, y: 160, width: 100, height: 50 });
    const dup2 = makeElement("rectangle", { id: "d2", x: 40, y: 160, width: 100, height: 50 });
    // Shape straddling the right edge of frame
    const straddle = makeElement("rectangle", { id: "str", x: 450, y: 100, width: 120, height: 80 });

    const report = checkBoardLayout([frame, card, sib1, sib2, dup1, dup2, straddle], [], { mode: "ui-mock" });
    const overlaps = report.clashes.filter(c => c.kind === "shape-overlap");
    const pairs = overlaps.map(c => [...c.ids].sort((a, b) => a.localeCompare(b)).join(":"));

    expect(pairs).toContain("s1:s2");
    expect(pairs).toContain("d1:d2");
    expect(pairs).toContain("f1:str");
    // Reported exactly once per pair
    expect(pairs.filter(p => p === "s1:s2").length).toBe(1);
    expect(pairs.filter(p => p === "d1:d2").length).toBe(1);
    expect(pairs.filter(p => p === "f1:str").length).toBe(1);
    expect(overlaps.every(c => c.severity === "error")).toBe(true);
  });

  test("minOverlapPx still applies, frame-to-frame stays frame-overlap, and note rules stay unchanged", () => {
    const f1 = makeElement("frame", { id: "f1", x: 0, y: 0, width: 300, height: 300, name: "F1" });
    const f2 = makeElement("frame", { id: "f2", x: 200, y: 0, width: 300, height: 300, name: "F2" });
    const s1 = makeElement("rectangle", { id: "s1", x: 10, y: 10, width: 100, height: 60 });
    // Only 3 px overlap with s1 (below default minOverlapPx=4)
    const s2 = makeElement("rectangle", { id: "s2", x: 107, y: 10, width: 100, height: 60 });
    const note = makeElement("rectangle", { id: "n1", x: 20, y: 20, width: 100, height: 60 });

    const report = checkBoardLayout([f1, f2, s1, s2], [note], { mode: "ui-mock", minOverlapPx: 4 });
    expect(report.clashes.some(c => c.kind === "frame-overlap")).toBe(true);
    expect(report.clashes.some(c => c.kind === "note-covers-shape")).toBe(true);
    expect(report.clashes.some(c => c.kind === "shape-overlap" && c.ids.includes("s1") && c.ids.includes("s2"))).toBe(false);
  });
});

describe("checkBoardLayout ui-mock standalone text overflow (B5)", () => {
  test("covers x-only, y-only, both, fitting text, and text with no container", () => {
    const cardX = makeElement("rectangle", { id: "cx", x: 0, y: 0, width: 100, height: 80, backgroundColor: "#ffffff" });
    const textX = makeElement("text", { id: "tx", x: 10, y: 10, fontSize: 16, fontFamily: 2, text: "This single line is way too wide for 100px" });

    const cardY = makeElement("rectangle", { id: "cy", x: 200, y: 0, width: 200, height: 40, backgroundColor: "#ffffff" });
    const textY = makeElement("text", { id: "ty", x: 210, y: 10, fontSize: 16, fontFamily: 2, text: "Line 1\nLine 2\nLine 3" });

    const cardBoth = makeElement("rectangle", { id: "cb", x: 500, y: 0, width: 80, height: 30, backgroundColor: "#ffffff" });
    const textBoth = makeElement("text", { id: "tb", x: 510, y: 10, fontSize: 16, fontFamily: 2, text: "Very long line one\nVery long line two\nLine three" });

    const cardFit = makeElement("rectangle", { id: "cf", x: 700, y: 0, width: 200, height: 80, backgroundColor: "#ffffff" });
    const textFit = makeElement("text", { id: "tf", x: 710, y: 10, fontSize: 16, fontFamily: 2, text: "Fits fine" });

    const orphan = makeElement("text", { id: "to", x: 1200, y: 500, fontSize: 16, fontFamily: 2, text: "Floating text with no container" });

    const report = checkBoardLayout(
      [cardX, textX, cardY, textY, cardBoth, textBoth, cardFit, textFit, orphan],
      [],
      { mode: "ui-mock" },
    );
    const overflows = report.clashes.filter(c => c.kind === "text-overflow");

    const xClash = overflows.find(c => c.ids.includes("tx"));
    expect(xClash).toBeTruthy();
    expect(xClash?.severity).toBe("warning");
    expect(xClash?.ids).toEqual(["cx", "tx"]);
    expect(xClash?.axis).toBe("x");

    const yClash = overflows.find(c => c.ids.includes("ty"));
    expect(yClash).toBeTruthy();
    expect(yClash?.ids).toEqual(["cy", "ty"]);
    expect(yClash?.axis).toBe("y");

    const bothClash = overflows.find(c => c.ids.includes("tb"));
    expect(bothClash).toBeTruthy();
    expect(bothClash?.ids).toEqual(["cb", "tb"]);
    expect(bothClash?.axis).toBe("both");

    expect(overflows.find(c => c.ids.includes("tf"))).toBeUndefined();
    expect(overflows.find(c => c.ids.includes("to"))).toBeUndefined();
  });
});

describe("checkBoardLayout ui-mock contrast checks (B6, B7)", () => {
  test("default-ink text on dark solid fill adapts to light and is not flagged", () => {
    const darkCard = makeElement("rectangle", { id: "dark", x: 0, y: 0, width: 300, height: 120, backgroundColor: "#111113" });
    const standalone = makeElement("text", { id: "t1", x: 20, y: 20, fontSize: 16, strokeColor: "#1e1e1e", text: "Dark card heading" });
    const darkBtn = makeElement("rectangle", { id: "btn", x: 20, y: 60, width: 120, height: 44, backgroundColor: "#000000" });
    const bound = makeElement("text", { id: "t2", containerId: "btn", x: 20, y: 60, fontSize: 16, strokeColor: "#1e1e1e", text: "Save" });

    const report = checkBoardLayout([darkCard, standalone, darkBtn, bound], [], { mode: "ui-mock" });
    expect(report.clashes.filter(c => c.kind === "contrast")).toEqual([]);
  });

  test("#999999 16px on white is flagged; 3:1..4.5:1 color fails at 16px and passes at 24px", () => {
    const doc = new Doc({
      appState: { viewBackgroundColor: "#ffffff" },
      elements: [
        makeElement("text", { id: "low16", x: 0, y: 0, fontSize: 16, strokeColor: "#999999", text: "Too light" }),
        // #888888 on #ffffff is ~3.54:1 (between 3:1 and 4.5:1)
        makeElement("text", { id: "mid16", x: 0, y: 50, fontSize: 16, strokeColor: "#888888", text: "Mid 16px" }),
        makeElement("text", { id: "mid24", x: 0, y: 100, fontSize: 24, strokeColor: "#888888", text: "Mid 24px" }),
      ],
    });
    const report = checkBoardLayout(doc, [], { mode: "ui-mock" });
    const contrast = report.clashes.filter(c => c.kind === "contrast");

    const low = contrast.find(c => c.ids.includes("low16"));
    expect(low).toBeTruthy();
    expect(low?.severity).toBe("warning");
    expect(low?.ratio).toBeLessThan(4.5);
    expect(low?.requiredRatio).toBe(4.5);

    const mid16 = contrast.find(c => c.ids.includes("mid16"));
    expect(mid16).toBeTruthy();
    expect(mid16?.ratio).toBeGreaterThan(3);
    expect(mid16?.ratio).toBeLessThan(4.5);
    expect(mid16?.requiredRatio).toBe(4.5);

    expect(contrast.find(c => c.ids.includes("mid24"))).toBeUndefined();
  });

  test("translucent fill blends down to board background and text over image/video is skipped", () => {
    // #000000 at 50% opacity over white = #808080; #777777 text on #808080 has ~1.1:1 contrast
    const translucent = makeElement("rectangle", { id: "tr", x: 0, y: 0, width: 240, height: 80, backgroundColor: "#000000", opacity: 50 });
    const textOnTr = makeElement("text", { id: "tTr", x: 20, y: 20, fontSize: 16, strokeColor: "#777777", text: "Blended" });

    const img = makeElement("image", { id: "img1", x: 300, y: 0, width: 240, height: 120, fileId: "f1" });
    const textOnImg = makeElement("text", { id: "tImg", x: 320, y: 20, fontSize: 16, strokeColor: "#999999", text: "Over photo" });

    const vid = makeElement("video", { id: "vid1", x: 600, y: 0, width: 240, height: 120, fileId: "f2" });
    const textOnVid = makeElement("text", { id: "tVid", x: 620, y: 20, fontSize: 16, strokeColor: "#999999", text: "Over video" });

    const report = checkBoardLayout([translucent, textOnTr, img, textOnImg, vid, textOnVid], [], { mode: "ui-mock" });
    const contrast = report.clashes.filter(c => c.kind === "contrast");
    expect(contrast.some(c => c.ids.includes("tTr"))).toBe(true);
    expect(contrast.some(c => c.ids.includes("tImg"))).toBe(false);
    expect(contrast.some(c => c.ids.includes("tVid"))).toBe(false);
  });
});

describe("checkBoardLayout ui-mock mobile touch targets (B8)", () => {
  test("43x44 is flagged, 44x44 is not, and 43x44 in a 1440x900 frame is not", () => {
    const mobile = makeElement("frame", { id: "mob", x: 0, y: 0, width: 390, height: 844, name: "iPhone" });
    const smallBtn = makeElement("rectangle", { id: "small", x: 20, y: 20, width: 43, height: 44, backgroundColor: "#ffffff" });
    const smallLbl = makeElement("text", { id: "slbl", containerId: "small", x: 20, y: 20, fontSize: 14, text: "Go" });
    const okBtn = makeElement("rectangle", { id: "ok", x: 100, y: 20, width: 44, height: 44, backgroundColor: "#ffffff" });
    const okLbl = makeElement("text", { id: "olbl", containerId: "ok", x: 100, y: 20, fontSize: 14, text: "OK" });
    const linkedSmall = makeElement("rectangle", { id: "lnk", x: 200, y: 20, width: 44, height: 40, link: "https://example.com" });
    const decorative = makeElement("rectangle", { id: "dec", x: 280, y: 20, width: 16, height: 16 });

    const desktop = makeElement("frame", { id: "desk", x: 600, y: 0, width: 1440, height: 900, name: "Desktop" });
    const deskSmall = makeElement("rectangle", { id: "dsmall", x: 620, y: 20, width: 43, height: 44, backgroundColor: "#ffffff" });
    const deskLbl = makeElement("text", { id: "dlbl", containerId: "dsmall", x: 620, y: 20, fontSize: 14, text: "Go" });

    const report = checkBoardLayout(
      [mobile, smallBtn, smallLbl, okBtn, okLbl, linkedSmall, decorative, desktop, deskSmall, deskLbl],
      [],
      { mode: "ui-mock" },
    );
    const touches = report.clashes.filter(c => c.kind === "touch-target");
    const flaggedIds = touches.map(c => c.ids[0]);

    expect(flaggedIds).toContain("small");
    expect(flaggedIds).toContain("lnk");
    expect(flaggedIds).not.toContain("ok");
    expect(flaggedIds).not.toContain("dec");
    expect(flaggedIds).not.toContain("dsmall");
    expect(touches.every(c => c.severity === "warning")).toBe(true);
  });

  test("landscape mobile frame (844x390) also flags undersized touch targets", () => {
    const mobileLand = makeElement("frame", { id: "mobL", x: 0, y: 0, width: 844, height: 390, name: "Phone Landscape" });
    const btn = makeElement("rectangle", { id: "b1", x: 20, y: 20, width: 40, height: 40, link: "https://example.com" });
    const report = checkBoardLayout([mobileLand, btn], [], { mode: "ui-mock" });
    expect(report.clashes.some(c => c.kind === "touch-target" && c.ids[0] === "b1")).toBe(true);
  });
});

describe("checkBoardLayout lookups", () => {
  const text = (/** @type {string} */ id, /** @type {number} */ x, /** @type {number} */ y) => makeElement("text", { id, x, y, width: 60, height: 20, text: "Caption", fontSize: 16, fontFamily: 2, strokeColor: "#999999" });
  const contrast = (/** @type {any[]} */ els) => checkBoardLayout(els, [], { mode: "ui-mock", maxClashes: 1000 }).clashes.filter(c => c.kind === "contrast").flatMap(c => c.ids);

  test("text is over a picture when its corner or its middle is, whichever picture that is", () => {
    const image = (/** @type {string} */ id, /** @type {number} */ x, /** @type {number} */ width) => makeElement("image", { id, x, y: 0, width, height: 100 });
    // The wide picture starts furthest left and reaches past the small ones that start after it.
    const pictures = [image("p3", 400, 20), image("wide", 0, 1000), image("p1", 100, 20), image("p2", 300, 20)];
    const els = [...pictures, text("over", 700, 40), text("edge", 1000, 100), text("middle", -20, 40), text("right", 1001, 40), text("below", 500, 101)];
    expect(contrast(els).sort()).toEqual(["below", "right"]);
    expect(contrast(els.toReversed()).sort()).toEqual(["below", "right"]);
  });

  test("a board with a bound elbow arrow is checked in every mode", () => {
    const shape = (/** @type {string} */ id, /** @type {number} */ x) => makeElement("rectangle", { id, x, y: 0, width: 80, height: 60 });
    const els = [shape("a", 0), shape("wall", 200), shape("b", 400),
      makeElement("arrow", { id: "r", elbowed: true, points: [[0, 0], [9, 9]], startBinding: { elementId: "a", focus: 0, gap: 6 }, endBinding: { elementId: "b", focus: 0, gap: 6 } })];
    for (const mode of /** @type {const} */ (["diagram", "ui-mock", "auto"])) expect(checkBoardLayout(els, [], { mode }).clashes).toEqual([]);
  });
});
