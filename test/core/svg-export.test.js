import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import * as coreSvg from "../../packages/core/svg-export.js";
import * as webExport from "../../web/adapters/dom/export.js";
import { FACES as webFaces } from "../../web/adapters/dom/paint.js";
import { Doc } from "../../packages/core/doc.js";
import { makeElement } from "../../packages/core/model.js";

describe("packages/core/svg-export.js", () => {
  test("web adapters re-export exact same references as core", () => {
    expect(webFaces).toBe(coreSvg.FACES);
    expect(webExport.toSvg).toBe(coreSvg.toSvg);
    expect(webExport.exportBounds).toBe(coreSvg.exportBounds);
    expect(webExport.exportOptions).toBe(coreSvg.exportOptions);
    expect(webExport.exportSvg).toBe(coreSvg.exportSvg);
    expect(webExport.buildPrintHtml).toBe(coreSvg.buildPrintHtml);
  });

  test("clipToViewBox: true prevents double-shift when doc is passed alongside exportOptions", () => {
    const frame = makeElement("frame", { id: "f1", x: 320, y: 240, width: 400, height: 300, name: "Offset Frame" });
    const rect = makeElement("rectangle", { id: "r1", x: 350, y: 270, width: 120, height: 80, frameId: "f1", strokeColor: "#18181b" });
    const label = makeElement("text", { id: "t1", x: 360, y: 290, width: 100, height: 24, text: "Inside Offset", frameId: "f1" });
    const doc = new Doc({ elements: [frame, rect, label] });

    const s = coreSvg.exportOptions(doc, { frameId: "f1" });
    expect(s.clipToViewBox).toBe(true);
    const viaOptionsWithDoc = coreSvg.toSvg(s.items, { ...s, doc });
    const viaExportSvg = coreSvg.exportSvg(doc, { frameId: "f1" });

    expect(viaOptionsWithDoc).toBe(viaExportSvg);
    expect(viaOptionsWithDoc).toContain('viewBox="0 0 400 300"');
    expect(viaOptionsWithDoc).toContain("Inside Offset");
  });

  test("world-coordinate items without clipToViewBox still use frame world rect for viewBox", () => {
    const frame = makeElement("frame", { id: "f1", x: 320, y: 240, width: 400, height: 300, name: "Offset Frame" });
    const doc = new Doc({ elements: [frame] });

    const svg = coreSvg.toSvg(
      [{ t: "text", x: 360, y: 290, text: "World Coords", size: 16, color: "#18181b", opacity: 1 }],
      { frameId: "f1", doc, scale: 1 },
    );
    expect(svg).toContain('width="400" height="300" viewBox="320 240 400 300"');
    expect(svg).toContain("<clipPath");
    expect(svg).toContain("World Coords");
  });

  test("imports only sibling packages/core/ files and uses no DOM, Node or network globals", () => {
    const src = readFileSync(new URL("../../packages/core/svg-export.js", import.meta.url), "utf8")
      .replace(/\/\/.*$/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, spec] of src.matchAll(/(?:import|export)[^"']*from\s*["']([^"']+)["']/g)) {
      expect(spec).toMatch(/^\.\/[a-z-]+\.js$/);
    }
    for (const g of ["document", "window", "Image", "fetch(", "process", "Buffer", "require("]) {
      expect(src.includes(g)).toBe(false);
    }
  });
});
