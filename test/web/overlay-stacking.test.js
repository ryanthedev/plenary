// @ts-check
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { createEmbedOverlay } from "../../web/adapters/dom/embed-overlay.js";

function extractZIndex(css, selectorPattern) {
  const m = selectorPattern.exec(css);
  if (!m) throw new Error(`Could not find selector ${selectorPattern} in CSS`);
  const zm = /z-index:\s*(-?\d+)/.exec(m[0]);
  if (!zm) throw new Error(`Could not find z-index in rule: ${m[0]}`);
  return Number(zm[1]);
}

describe("canvas overlay z-index stacking order (D1, D2)", () => {
  test("video < embed < collab overlay < ink < HUD rail using real CSS and createEmbedOverlay", () => {
    const styleCss = readFileSync(new URL("../../web/style.css", import.meta.url), "utf8");
    const collabCss = readFileSync(new URL("../../web/adapters/dom/collab/collab.css", import.meta.url), "utf8");

    const videoZ = extractZIndex(styleCss, /\.canvas\s+\.video-overlay-layer\s*\{[^}]+\}/);
    const inkZ = extractZIndex(styleCss, /\.canvas\s+textarea\.ink\s*\{[^}]+\}/);
    const hudRailZ = extractZIndex(styleCss, /\.hud-rail\s*\{[^}]+\}/);
    const collabRuleMatch = /\.canvas\s+canvas\.collab-overlay\s*\{[^}]+\}/.exec(collabCss);
    expect(collabRuleMatch).toBeTruthy();
    expect(collabRuleMatch[0]).toContain("pointer-events: none");
    const collabZ = extractZIndex(collabCss, /\.canvas\s+canvas\.collab-overlay\s*\{[^}]+\}/);

    const children = [];
    const root = { appendChild: child => { children.push(child); return child; } };
    const doc = {
      createElement: tag => ({
        tagName: tag.toUpperCase(),
        className: "",
        style: {},
        attrs: {},
        setAttribute(k, v) { this.attrs[k] = v; },
      }),
    };
    const overlay = createEmbedOverlay({ root, doc, win: {} });
    const embedLayer = children.find(c => c.className === "embed-overlay-layer");
    expect(embedLayer).toBeTruthy();
    const embedZ = Number(embedLayer.style.zIndex);
    overlay.destroy();

    expect(videoZ).toBe(1);
    expect(embedZ).toBe(2);
    expect(collabZ).toBe(3);
    expect(inkZ).toBe(4);
    expect(hudRailZ).toBe(5);

    expect(videoZ).toBeLessThan(embedZ);
    expect(embedZ).toBeLessThan(collabZ);
    expect(collabZ).toBeLessThan(inkZ);
    expect(inkZ).toBeLessThan(hudRailZ);
  });
});
