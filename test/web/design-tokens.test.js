// Board tokens as categories, editable shadows and exports (web/core/design-tokens.js).
import { describe, expect, test } from "bun:test";
import { formatShadow, parseShadow, tokenCategory, tokensToCss, tokensToDtcg } from "../../web/core/design-tokens.js";

const TOKENS = {
  "--color-brand": "#3B48E8", "--color-veil": "rgba(0, 0, 0, 0.5)", "--color-hsl": "hsl(120, 100%, 50%)", "--color-link": "var(--color-brand)",
  "--space-md": "16px", "--space-none": "0", "--radius-sm": "0.5rem",
  "--font-body": "'Inter', sans-serif", "--font-weight-bold": "700", "--line-height-body": "1.5", "--text-lg": "18px",
  "--shadow-card": "0 1px 2px rgba(0, 0, 0, 0.2), inset 0 -2px 4px 1px var(--color-brand)",
  designMd: "# Secret notes", theme: { dark: true }, count: 3,
};

describe("token categories", () => {
  test.each([
    ["--color-a", "#fff", "color"], ["--anything", "rgb(1, 2, 3)", "color"], ["--background", "var(--x)", "color"],
    ["--border-width", "1px", "other"], ["--space-1", "4px", "spacing"], ["--radius-card", "8px", "radius"], ["--surface-radius", "8px", "radius"],
    ["--font-size", "14px", "typography"], ["--text-color", "#000", "color"],
    ["--shadow-md", "0 1px 2px #000", "shadow"], ["--card", "0 1px 2px #000", "shadow"], ["--shadow-alias", "var(--shadow-md)", "shadow"], ["--shadow-color", "#000", "color"],
  ])("%s: %s is %s", (name, value, category) => expect(tokenCategory(name, value)).toBe(category));
});

describe("shadows", () => {
  test("layers survive a round trip, commas in colors included", () => {
    expect(parseShadow(TOKENS["--shadow-card"])).toEqual([
      { inset: false, x: "0", y: "1px", blur: "2px", spread: "0", color: "rgba(0, 0, 0, 0.2)" },
      { inset: true, x: "0", y: "-2px", blur: "4px", spread: "1px", color: "var(--color-brand)" },
    ]);
    const text = formatShadow(parseShadow(TOKENS["--shadow-card"]));
    expect(formatShadow(parseShadow(text))).toBe(text);
  });
  test("what is no shadow has no layers", () => { for (const v of ["12px", "var(--shadow)", "0 1px -2px #000", "0 1px"]) expect(parseShadow(v)).toBeNull(); });
});

describe("export", () => {
  test("CSS holds every token and nothing else kept beside them", () => {
    const css = tokensToCss(TOKENS);
    expect(css.startsWith(":root {\n")).toBe(true);
    for (const [name, value] of Object.entries(TOKENS).filter(([k]) => k.startsWith("--"))) expect(css).toContain(`  ${name}: ${value};\n`);
    expect(css).not.toContain("Secret");
    expect(css).not.toContain("theme");
  });

  test("DTCG is typed JSON for all five categories", () => {
    const { document, skipped } = tokensToDtcg(TOKENS);
    const json = JSON.parse(JSON.stringify(document));
    expect(skipped).toEqual([]);
    expect(Object.keys(json).sort()).toEqual(["color", "radius", "shadow", "spacing", "typography"]);
    expect(json.color["color-brand"]).toEqual({ $type: "color", $value: { colorSpace: "srgb", components: [0.2314, 0.2824, 0.9098], alpha: 1, hex: "#3b48e8" } });
    expect(json.color["color-veil"].$value.alpha).toBe(0.5);
    expect(json.color["color-hsl"].$value.hex).toBe("#00ff00");
    expect(json.color["color-link"]).toEqual({ $type: "color", $value: "{color.color-brand}" });
    expect(json.spacing["space-md"]).toEqual({ $type: "dimension", $value: { value: 16, unit: "px" } });
    expect(json.spacing["space-none"]).toEqual({ $type: "dimension", $value: { value: 0, unit: "px" } });
    expect(json.radius["radius-sm"]).toEqual({ $type: "dimension", $value: { value: 0.5, unit: "rem" } });
    expect(json.typography["font-body"]).toEqual({ $type: "fontFamily", $value: ["Inter", "sans-serif"] });
    expect(json.typography["font-weight-bold"]).toEqual({ $type: "fontWeight", $value: 700 });
    expect(json.typography["line-height-body"]).toEqual({ $type: "number", $value: 1.5 });
    const [drop, inner] = json.shadow["shadow-card"].$value;
    expect(json.shadow["shadow-card"].$type).toBe("shadow");
    expect(drop).toEqual({ color: { colorSpace: "srgb", components: [0, 0, 0], alpha: 0.2, hex: "#000000" }, offsetX: { value: 0, unit: "px" }, offsetY: { value: 1, unit: "px" }, blur: { value: 2, unit: "px" }, spread: { value: 0, unit: "px" }, inset: false });
    expect(inner).toMatchObject({ color: "{color.color-brand}", offsetY: { value: -2, unit: "px" }, inset: true });
    expect(JSON.stringify(json)).not.toContain("Secret");
  });

  test("what the format can't say is named, never dropped in silence", () => {
    const { document, skipped } = tokensToDtcg({ "--space-a": "4px", "--radius-pill": "50%", "--color-a": "var(--color-b)", "--color-b": "var(--color-a)", "--color-gone": "var(--nope)", "--color-fallback": "var(--nope, #fff)" });
    expect(skipped.map(s => s.name).sort()).toEqual(["--color-a", "--color-b", "--color-gone", "--radius-pill"]);
    expect(Object.keys(document.color)).toEqual(["color-fallback"]);
  });

  test("nothing to export, or unsafe CSS, throws", () => {
    for (const fn of [tokensToCss, tokensToDtcg]) { expect(() => fn({ designMd: "x" })).toThrow("no tokens"); expect(() => fn(null)).toThrow("no tokens"); }
    expect(() => tokensToCss({ "--a": "red;} body{display:none" })).toThrow();
    expect(() => tokensToDtcg({ "--radius-a": "50%" })).toThrow("No token fits");
  });
});
