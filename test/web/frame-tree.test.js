import { test, expect } from "bun:test";
import { makeElement } from "../../packages/core/model.js";
import { Doc } from "../../packages/core/doc.js";
import { exportSvg, buildPrintHtml } from "../../web/adapters/dom/export.js";
import { mediaClip } from "../../web/adapters/dom/media-clip.js";

test("cropping retains frame paint and nested clips while dropping the target title", () => {
  const frame = (id, frameId) =>
    makeElement("frame", {
      id,
      name: id,
      frameId,
      width: 120,
      height: 100,
      roughness: 0,
      backgroundColor: "#abcdef",
      customData: { frame: { clipsContent: true }, style: { radii: [8, 8, 8, 8] } },
    });
  const elements = [
    frame("Outer", null),
    frame("Inner", "Outer"),
    makeElement("rectangle", { frameId: "Inner", width: 60, height: 60 }),
  ];
  const doc = new Doc({ elements });
  const svg = exportSvg(doc, { frameId: "Outer" });
  expect(svg).toContain(">Inner<");
  expect(svg).not.toContain(">Outer<");
  expect(svg.match(/fill="#abcdef"/g)).toHaveLength(2);
  expect(svg.match(/<clipPath/g).length).toBeGreaterThanOrEqual(4);
  expect(buildPrintHtml(doc, { frameIds: ["Outer"] })).toContain("#abcdef");
  expect(
    mediaClip(elements, { x: 0, y: 0, scale: 1 })(elements[2], { cx: 0, cy: 0, w: 60, h: 60, angle: 0 }),
  ).toMatch(/^polygon\(/);
});

test("DOM media inherits hidden clipping ancestors from its own stream", () => {
  for (const type of ["video", "rectangle"]) {
    const parent = makeElement("frame", {
      id: "parent", width: 100, height: 100, angle: Math.PI / 4,
      customData: { layer: "hidden", frame: { clipsContent: true }, style: { radii: [10, 10, 10, 10] } },
    });
    const media = makeElement(type, { id: "media", frameId: "parent", width: 200, height: 200 });
    const doc = new Doc({ elements: [parent, media] });
    doc.setLocalLayerFilter(id => id !== "hidden");
    const other = new Doc({ elements: [{ ...media }] });
    const view = { x: 0, y: 0, scale: 1 }, rect = { cx: 100, cy: 100, w: 200, h: 200, angle: 0 };
    const visible = doc.visible();
    expect(visible.map(e => e.id)).toEqual(["media"]);
    const clip = mediaClip(visible, view, [other, doc]);
    const expected = mediaClip(doc.live(), view)(visible[0], rect);
    expect(expected).toMatch(/^polygon\(/);
    expect(clip(visible[0], rect)).toBe(expected);
    expect(clip(other.get("media"), rect)).toBe("");
  }
});
