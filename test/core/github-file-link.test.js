// GitHub file link cards (/blob/<ref>/<path>#L21[-L40]) and compact clickable text links (`text.link`).
import { describe, test, expect } from "bun:test";
import {
  parseLinkCardUrl,
  parseStrictHttpsUrl,
  safeHttpsUrl,
  safeLinkCardUrl,
  textLinkUrl,
  buildLinkCard,
  parseLinkCardFromElement,
  isLinkCard,
} from "../../packages/core/link-card.js";
import { opProblem } from "../../packages/protocol/envelope.js";
import { Doc } from "../../packages/core/doc.js";
import { Editor } from "../../packages/core/editor.js";
import { paintScene } from "../../packages/core/render.js";
import { SpatialIndex, spatialIndex } from "../../packages/core/spatial.js";
import { LIGHT } from "../../packages/core/export.js";
import { makeElement } from "../../packages/core/model.js";

describe("parseLinkCardUrl — GitHub file links", () => {
  test("single line anchor: shows filename and line, keeps the exact URL", () => {
    const url = "https://github.com/acme/plenary/blob/main/packages/core/link-card.js#L21";
    const res = parseLinkCardUrl(url);
    expect(res).toMatchObject({
      provider: "github",
      kind: "File",
      key: "acme/plenary/blob/main/packages/core/link-card.js#L21",
      shortKey: "L21",
      subtitle: "acme/plenary@main",
      title: "link-card.js · L21",
      url,
      displayUrl: "github.com/acme/plenary/blob/main/packages/core/link-card.js#L21",
    });
    expect(res.file).toEqual({
      owner: "acme", repo: "plenary", ref: "main", path: "packages/core/link-card.js",
      filename: "link-card.js", lines: { start: 21, end: 21 },
    });
  });

  test("line range, commit-sha ref, www host canonicalized, query preserved", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const res = parseLinkCardUrl(`https://www.github.com/acme/plenary/blob/${sha}/src/app.ts?plain=1#L21-L40`);
    expect(res.title).toBe("app.ts · L21–L40");
    expect(res.shortKey).toBe("L21–L40");
    expect(res.file.lines).toEqual({ start: 21, end: 40 });
    expect(res.file.ref).toBe(sha);
    expect(res.url).toBe(`https://github.com/acme/plenary/blob/${sha}/src/app.ts?plain=1#L21-L40`);
  });

  test("no anchor: filename only; same-line range collapses; column form keeps URL", () => {
    const readme = parseLinkCardUrl("https://github.com/acme/plenary/blob/main/README.md");
    expect(readme.title).toBe("README.md");
    expect(readme.shortKey).toBe("");
    expect(readme.file.lines).toBeNull();

    const same = parseLinkCardUrl("https://github.com/acme/plenary/blob/main/a.js#L7-L7");
    expect(same.title).toBe("a.js · L7");

    const cols = parseLinkCardUrl("https://github.com/acme/plenary/blob/main/a.js#L5C3-L9C12");
    expect(cols.title).toBe("a.js · L5–L9");
    expect(cols.url).toBe("https://github.com/acme/plenary/blob/main/a.js#L5C3-L9C12");
  });

  test("percent-encoded file names are decoded and sanitized for display", () => {
    const res = parseLinkCardUrl("https://github.com/acme/plenary/blob/main/app/%5Bid%5D/page%20one.tsx#L3");
    expect(res.title).toBe("[id]/page one.tsx".split("/").pop() + " · L3");
    expect(res.file.path).toBe("app/[id]/page one.tsx");
    expect(res.url).toBe("https://github.com/acme/plenary/blob/main/app/%5Bid%5D/page%20one.tsx#L3");
  });

  test("re-parsing the canonical URL is stable (cards re-validate el.link)", () => {
    for (const u of [
      "https://github.com/acme/plenary/blob/main/packages/core/link-card.js#L21",
      "https://www.github.com/acme/plenary/blob/v1.2.0/src/a.ts#L21-L40",
      "https://github.com/acme/plenary/blob/main/README.md",
    ]) {
      const parsed = parseLinkCardUrl(u);
      expect(parseLinkCardUrl(parsed.url)).toEqual(parsed);
      expect(safeLinkCardUrl(u)).toBe(parsed.url);
    }
  });

  test("rejects malformed GitHub file links", () => {
    const bad = [
      "https://github.com/acme/plenary/blob/main",                    // no path
      "https://github.com/acme/plenary/blob/main/",                   // empty path
      "https://github.com/acme/plenary/blob/main/src/",               // directory (trailing slash)
      "https://github.com/acme/plenary/blob/main//a.js",              // empty segment
      "https://github.com/acme/plenary/blob/main/../secret.js",       // traversal
      "https://github.com/acme/plenary/blob/main/%2e%2e/secret.js",   // encoded traversal
      "https://github.com/acme/plenary/blob/main/a%2Fb.js",           // encoded slash
      "https://github.com/acme/plenary/blob/main/a%5Cb.js",           // encoded backslash
      "https://github.com/acme/plenary/blob/%2e%2e/a.js",             // traversal ref
      "https://github.com/acme/plenary/blob/main/a.js#L0",            // line 0
      "https://github.com/acme/plenary/blob/main/a.js#L40-L21",       // reversed range
      "https://github.com/acme/plenary/blob/main/a.js#L21-40",        // missing L on end
      "https://github.com/acme/plenary/blob/main/a.js#L21-",          // dangling range
      "https://github.com/acme/plenary/blob/main/a.js#Labc",          // not a number
      "https://github.com/acme/plenary/blob/main/a.js#L012",          // leading zero
      "https://github.com/acme/plenary/blob/main/a.js#L12345678",     // absurd line number
      "https://github.com/acme/plenary/blob/main/a.js#L1#L2",         // double hash
      "https://github.com/acme/plenary/blob/main/a.js#install",       // non-line anchor
      "http://github.com/acme/plenary/blob/main/a.js#L1",             // not https
      "https://github.com:443/acme/plenary/blob/main/a.js#L1",        // explicit port
      "https://me@github.com/acme/plenary/blob/main/a.js#L1",         // userinfo
      "https://github.com/acme/plenary/blob/main/a.js#L1 extra",      // whitespace
      "https://github.com/-acme/plenary/blob/main/a.js",              // bad owner
      "https://github.com/acme/../blob/main/a.js",                    // bad repo
      "https://github.com/acme/plenary/tree/main/src",                // tree, not a file
      "https://github.com/acme/plenary/blob/main/a%0aB.js",           // encoded control char
      "https://github.com/acme/plenary/blob/main/f%ZZ",               // malformed escape
      "https://github.com/acme/plenary/blob/main/a%2Fb%GG",           // encoded slash hidden by a malformed escape
      "https://github.com/acme/plenary/blob/main/a%20b%2",            // valid then truncated escape
      "https://github.com/acme/plenary/blob/main/%FF.js",             // not UTF-8
      "https://github.com/acme/plenary/blob/ma%ZZin/a.js",            // malformed escape in the ref
      `https://github.com/acme/plenary/blob/${"r".repeat(256)}/a.js`, // ref too long
    ];
    for (const u of bad) {
      expect({ u, parsed: parseLinkCardUrl(u) }).toEqual({ u, parsed: null });
    }
  });

  test("issue/PR/discussion parsing is unchanged", () => {
    expect(parseLinkCardUrl("https://github.com/acme/plenary/issues/30")?.kind).toBe("Issue");
    expect(parseLinkCardUrl("https://github.com/acme/plenary/pull/42/files")?.kind).toBe("PR");
    expect(parseLinkCardUrl("https://github.com/acme/plenary/issues/30/extra/more")).toBeNull();
  });
});

describe("GitHub file link cards — build, protocol, render", () => {
  test("builds a protocol-valid card that renders the filename, lines, and repo@ref", () => {
    const url = "https://github.com/acme/plenary/blob/main/packages/core/link-card.js#L21-L40";
    const card = buildLinkCard(url, { x: 0, y: 0, id: "gh-file" });
    expect(card).not.toBeNull();
    expect(card.link).toBe(url);
    expect(card.customData.linkCard).toMatchObject({ provider: "github", kind: "File", title: "link-card.js · L21–L40" });
    expect(isLinkCard(card)).toBe(true);
    expect(parseLinkCardFromElement(card)?.file?.lines).toEqual({ start: 21, end: 40 });
    expect(opProblem({ t: "op", stream: "board", id: "c1:1", sentAt: 0, op: { elements: [card] } })).toBeNull();

    const texts = paintScene(new Doc({ elements: [card] }), { x: 0, y: 0, scale: 1 }, LIGHT, { allText: true })
      .filter(it => it.t === "text").map(it => it.text);
    expect(texts).toEqual(expect.arrayContaining(["File L21–L40", "link-card.js · L21–L40", "acme/plenary@main"]));
  });

  test("a file card without lines paints a plain 'File' pill (no trailing space)", () => {
    const card = buildLinkCard("https://github.com/acme/plenary/blob/main/README.md");
    const texts = paintScene(new Doc({ elements: [card] }), { x: 0, y: 0, scale: 1 }, LIGHT, { allText: true })
      .filter(it => it.t === "text").map(it => it.text);
    expect(texts).toContain("File");
    expect(texts).toContain("README.md");
  });
});

describe("strict reusable https validation for ordinary text links", () => {
  test("safeHttpsUrl accepts any strict https host and lower-cases only the host", () => {
    expect(safeHttpsUrl("https://Example.COM/Docs/Page?q=A#Top")).toBe("https://example.com/Docs/Page?q=A#Top");
    expect(safeHttpsUrl("  https://docs.example.org  ")).toBe("https://docs.example.org/");
    expect(parseStrictHttpsUrl("https://example.com/a/b")?.segments).toEqual(["a", "b"]);
  });

  test("safeHttpsUrl rejects unsafe or malformed URLs", () => {
    for (const bad of [
      null, undefined, 42, "", "   ", "javascript:alert(1)", "http://example.com", "//example.com",
      "https://user:pw@example.com", "https://example.com:8443/x", "https://example.com/a b",
      "https://example.com/\"onmouseover=x", "https://example.com/<script>", "https://example.com\\x",
      "https://example.com/%0d%0aSet-Cookie:a", "https://localhost/x", "https://exa_mple.com/x",
      `https://example.com/${"a".repeat(2100)}`,
    ]) {
      expect(safeHttpsUrl(bad)).toBeNull();
    }
  });

  test("safeHttpsUrl accepts only hosts a browser accepts", () => {
    for (const host of ["example.123", "999.999.999.999", "1.2.3", "01.2.3.4", "a.0x1f", "xn--.com", "xn--a.com", "xn--abc.com", `${"a.".repeat(130)}com`]) {
      expect({ host, url: safeHttpsUrl(`https://${host}/`) }).toEqual({ host, url: null });
    }
    for (const host of ["1.2.3.4", "3m.com", "a.1b", "ab--c.com", "xn--mnchen-3ya.de", "xn--fsqu00a.xn--0zwm56d"]) {
      expect(URL.canParse(`https://${host}/`)).toBe(true);
      expect(safeHttpsUrl(`https://${host}/`)).toBe(`https://${host}/`);
    }
  });

  test("textLinkUrl only treats standalone text elements with a strict https link as linked text", () => {
    const linked = makeElement("text", { text: "Docs", link: "https://example.com/docs" });
    expect(textLinkUrl(linked)).toBe("https://example.com/docs");
    expect(textLinkUrl({ ...linked, link: "javascript:alert(1)" })).toBeNull();
    expect(textLinkUrl({ ...linked, link: null })).toBeNull();
    expect(textLinkUrl({ ...linked, containerId: "box" })).toBeNull();
    expect(textLinkUrl(makeElement("rectangle", { link: "https://example.com" }))).toBeNull();
    // Cards keep provider restrictions: an ordinary https URL never becomes a card.
    expect(parseLinkCardUrl("https://example.com/docs")).toBeNull();
  });
});

describe("Editor — clickable linked text", () => {
  /** @returns {{ ed: Editor, opened: string[], el: any, center: { x: number, y: number } }} */
  function setup({ readOnly = false, link = "https://example.com/docs" } = {}) {
    const opened = [];
    const el = makeElement("text", { id: "t1", x: 100, y: 100, width: 120, height: 25, text: "Docs", fontSize: 20, link });
    const ed = new Editor({ scene: { elements: [el] }, onOpenLink: url => opened.push(url), readOnly });
    ed.setSize(800, 600);
    const center = ed.toScreen({ x: el.x + 20, y: el.y + 12 });
    return { ed, opened, el, center };
  }

  test("viewers open linked text with a plain click and see a pointer cursor", () => {
    const { ed, opened, center } = setup({ readOnly: true });
    ed.pointerMove(center);
    expect(ed.cursor()).toBe("pointer");
    ed.pointerDown(center, { button: "left" });
    expect(opened).toEqual([]);   // on release, not on press
    ed.pointerUp(center, { button: "left" });
    expect(opened).toEqual(["https://example.com/docs"]);
  });

  test("a drag, a second finger, a cancel, or a link changed under the press never opens", () => {
    const { ed, opened, center } = setup({ readOnly: true });
    const far = { x: center.x + 40, y: center.y }, touch = id => ({ button: "left", pointerId: id, pointerType: "touch" });
    const x0 = ed.view.x;
    ed.pointerDown(center); ed.pointerMove(far); ed.pointerUp(far);
    expect(ed.view.x).toBe(x0 + 40);   // the drag still pans
    ed.view = { ...ed.view, x: x0 }; ed.cancelCamera();
    ed.pointerDown(center); ed.pointerMove(far); ed.pointerMove(center); ed.pointerUp(center);   // out and back
    ed.pointerDown(center, touch(1)); ed.pointerDown(far, touch(2)); ed.pointerUp(far, touch(2)); ed.pointerUp(center, touch(1));
    ed.pointerDown(center, touch(1)); ed.pointerCancel(center, touch(1)); ed.pointerUp(center, touch(1));
    ed.pointerDown(center);
    ed.receive({ elements: [{ ...ed.doc.get("t1"), link: "https://evil.example", version: 99 }] });
    ed.pointerUp(center);
    expect(opened).toEqual([]);
  });

  test("Cmd+drag on linked text moves it and does not open; locked linked text still opens", () => {
    const { ed, opened, center } = setup();
    const m = { button: "left", cmd: true }, far = { x: center.x + 50, y: center.y };
    ed.pointerDown(center, m); ed.pointerMove(far, m); ed.pointerUp(far, m);
    expect(ed.doc.get("t1").x).toBeGreaterThan(100);
    expect(opened).toEqual([]);
    ed.receive({ elements: [{ ...ed.doc.get("t1"), locked: true, version: 99 }] });
    ed.pointerDown(far, m); ed.pointerUp(far, m);
    expect(opened.length).toBe(1);
  });

  test("only painted glyphs are a link: not empty, blank, transparent, tiny, hidden or oversized text", () => {
    const at = { x: 110, y: 112 };
    const hit = (fields, p = at, layers) => {
      const el = makeElement("text", { id: "t", x: 100, y: 100, width: 600, height: 400, text: "Docs", fontSize: 20, link: "https://example.com", ...fields });
      const ed = new Editor({ scene: { elements: [el], ...(layers ? { appState: { herdr: { layers } } } : {}) } });
      return ed.textLinkAt(ed.toScreen(p))?.url ?? null;
    };
    expect(hit({})).toBe("https://example.com/");
    for (const p of [{ x: 300, y: 112 }, { x: 110, y: 300 }, { x: 98, y: 112 }]) expect(hit({}, p)).toBeNull();   // in the box, off the text
    for (const f of [{ text: "" }, { text: null }, { text: "   \n  " }, { text: "\u200b\u3164" }, { opacity: 0 }, { opacity: 1 },
      { strokeColor: "transparent" }, { strokeColor: "#ff000000" }, { fontSize: 2 }]) expect({ f, url: hit(f) }).toEqual({ f, url: null });
    expect(hit({ text: "      Docs" })).toBeNull();                    // leading blanks
    expect(hit({ text: "\nDocs" })).toBeNull();                       // first line is empty
    expect(hit({ text: "\nDocs" }, { x: 110, y: 137 })).not.toBeNull();
    const layer = { id: "base", name: "L", visible: true, locked: false, opacity: 100 };
    expect(hit({}, at, [layer])).not.toBeNull();
    expect(hit({}, at, [{ ...layer, opacity: 0 }])).toBeNull();
    expect(hit({}, at, [{ ...layer, visible: false }])).toBeNull();
    // Clipped to an ellipse over its whole (oversized) box, the text near the corner isn't painted.
    expect(hit({ customData: { effects: { clipShape: "ellipse" } } })).toBeNull();
    expect(hit({ customData: { effects: { clipShape: "rect" } } })).not.toBeNull();
  });

  test("opacity is clamped as paint clamps it before the visibility check", () => {
    const at = { x: 110, y: 112 };
    const hit = fields => {
      const ed = new Editor({ scene: { elements: [makeElement("text", { id: "t", x: 100, y: 100, width: 60, height: 25, text: "Docs", fontSize: 20, link: "https://example.com", ...fields })] } });
      return ed.textLinkAt(ed.toScreen(at))?.url ?? null;
    };
    expect(hit({ opacity: 10000, strokeColor: "#00000001" })).toBeNull();
    expect(hit({ opacity: 10000, strokeColor: "#000000" })).not.toBeNull();
  });

  test("a linked text's underline shows on any backdrop, whatever its ink and blend mode", () => {
    for (const [strokeColor, halo] of [["#ffffff", "#000000"], ["#000001", "#ffffff"]]) {
      const el = makeElement("text", { id: "t", x: 100, y: 100, width: 60, height: 25, text: "Docs", fontSize: 20, strokeColor, link: "https://example.com", customData: { effects: { blendMode: "multiply" } } });
      const items = paintScene(new Doc({ elements: [el] }), { x: 0, y: 0, scale: 1 }, LIGHT);
      expect(items.map(i => [i.id, i.stroke ?? i.color, i.blendMode ?? null])).toEqual([["t:link-halo", halo, null], ["t", strokeColor, "multiply"], ["t:link", strokeColor, null]]);
      expect(items[0].width).toBeGreaterThan(items[2].width);   // it shows on both sides of the line
    }
  });

  test("glyphs whose underline is clipped away are not a link", () => {
    // Clipped to an ellipse over the box: at x = 150 its lower edge cuts the glyphs above the underline, at x = 250 it doesn't.
    const ed = new Editor({ scene: { elements: [makeElement("text", { id: "t", x: 100, y: 100, width: 300, height: 125, text: "Docs", fontSize: 100, lineHeight: 1.25, link: "https://example.com", customData: { effects: { clipShape: "ellipse" } } })] } });
    expect(ed.textLinkAt(ed.toScreen({ x: 150, y: 140 }))).toBeNull();
    expect(ed.textLinkAt(ed.toScreen({ x: 250, y: 140 }))).not.toBeNull();
  });

  test("a long inner run of blanks is trimmed in linear time", () => {
    const text = `a${" ".repeat(300_000)}b \u{e0001}`;   // quadratic: tens of seconds
    const doc = new Doc({ elements: [makeElement("text", { id: "t", text, fontSize: 20, link: "https://example.com" })] });
    const t0 = performance.now();
    const [[, x0], [, x1]] = paintScene(doc, { x: 0, y: 0, scale: 1 }, LIGHT).find(i => i.id === "t:link").cmds;
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(x1).toBeGreaterThan(x0);
  });

  test("a link not yet revealed by the timeline can't be clicked", () => {
    const { ed, center } = setup();
    ed.receive({ elements: [{ ...ed.doc.get("t1"), version: 99, customData: { layer: "base", z: 0, anim: { preset: "fade", start: 1000, duration: 500 } } }] });
    expect(ed.textLinkAt(center)).not.toBeNull();   // editing view
    ed.scrub = 0;
    expect(ed.textLinkAt(center)).toBeNull();
    ed.scrub = 1500;
    expect(ed.textLinkAt(center)).not.toBeNull();
  });

  test("editors select on plain click and open with Cmd/Ctrl+click", () => {
    const { ed, opened, center } = setup();
    ed.pointerDown(center, { button: "left" });
    ed.pointerUp(center, { button: "left" });
    expect(opened).toEqual([]);
    expect(ed.sel.has("t1")).toBe(true);
    ed.pointerDown(center, { button: "left", cmd: true });
    ed.pointerUp(center, { button: "left", cmd: true });
    expect(opened).toEqual(["https://example.com/docs"]);
    ed.pointerDown(center, { button: "left", ctrl: true });
    ed.pointerUp(center, { button: "left", ctrl: true });
    expect(opened.length).toBe(2);
  });

  test("an unsafe link on text is never opened", () => {
    const { ed, opened, center } = setup({ readOnly: true, link: "javascript:alert(1)" });
    expect(ed.doc.get("t1").link).toBe("javascript:alert(1)");
    ed.pointerDown(center, { button: "left" });
    ed.pointerUp(center, { button: "left" });
    expect(opened).toEqual([]);
  });

  test("the underline turns with rotated text, and its glyphs stay clickable", () => {
    const el = makeElement("text", { id: "r", x: 100, y: 100, width: 200, height: 25, text: "Docs", fontSize: 20, angle: Math.PI / 2, link: "https://example.com" });
    const ed = new Editor({ scene: { elements: [el] } });
    ed.view = { x: 0, y: 0, scale: 1 };
    const [[, ax, ay], [, bx, by]] = paintScene(ed.doc, ed.view, LIGHT).find(it => it.id === "r:link").cmds;
    // A quarter turn about the box centre (200, 112.5): the text runs downwards from (200, 12.5), the underline on its left.
    expect(bx).toBeCloseTo(ax); expect(ax).toBeLessThan(200);
    expect(ay).toBeCloseTo(12.5); expect(by).toBeGreaterThan(ay + 20);
    expect(ed.textLinkAt({ x: 200, y: 25 })?.url).toBe("https://example.com/");
    expect(ed.textLinkAt({ x: 110, y: 112 })).toBeNull();
  });

  test("text without content paints no underline", () => {
    const els = [null, "", "  "].map((text, i) => makeElement("text", { id: `n${i}`, text, link: "https://example.com" }));
    expect(paintScene(new Doc({ elements: els }), { x: 0, y: 0, scale: 1 }, LIGHT).filter(it => it.t === "path")).toEqual([]);
  });

  test("editing a pasted URL moves its link along; a custom label keeps its link", () => {
    const ed = new Editor();
    ed.paste("https://example.com/old");
    const id = ed.doc.live()[0].id;
    const edit = v => { ed.beginText(ed.doc.get(id), { x: 0, y: 0 }); ed.setText(v); ed.commitText(); return ed.doc.get(id).link; };
    expect(edit("https://example.com/new")).toBe("https://example.com/new");
    expect(edit("just words")).toBeNull();

    const { ed: ed2 } = setup();
    ed2.beginText(ed2.doc.get("t1"), { x: 0, y: 0 }); ed2.setText("https://other.example"); ed2.commitText();
    expect(ed2.doc.get("t1").link).toBe("https://example.com/docs");
  });

  test("linked text renders an underline; plain text does not", () => {
    const linked = makeElement("text", { id: "a", x: 0, y: 0, text: "Docs", fontSize: 20, link: "https://example.com" });
    const plain = makeElement("text", { id: "b", x: 0, y: 100, text: "Docs", fontSize: 20 });
    const items = paintScene(new Doc({ elements: [linked, plain] }), { x: 0, y: 0, scale: 1 }, LIGHT);
    expect(items.filter(it => it.id === "a:link").length).toBe(1);
    expect(items.filter(it => it.id === "b:link").length).toBe(0);
  });

  test("pasting a non-provider https URL makes clickable linked text; a GitHub file URL makes a card", () => {
    const ed = new Editor();
    ed.setSize(800, 600);
    ed.paste("https://example.com/docs");
    const [text] = ed.doc.live();
    expect(text.type).toBe("text");
    expect(text.link).toBe("https://example.com/docs");

    const ed2 = new Editor();
    ed2.setSize(800, 600);
    ed2.paste("https://github.com/acme/plenary/blob/main/a.js#L3-L9");
    expect(ed2.flash).toBe("Added GitHub File card");
    expect(parseLinkCardFromElement(ed2.doc.live()[0])?.title).toBe("a.js · L3–L9");

    const ed3 = new Editor();
    ed3.paste("see https://example.com/docs");
    expect(ed3.doc.live()[0].link ?? null).toBeNull();
  });

  /** An 800×600 view at 1:1 of `els`, and the link at a screen point. */
  const linkAt = (els, p) => {
    const ed = new Editor({ scene: { elements: els.map((el, i) => ({ ...el, customData: { layer: "base", z: i, ...el.customData } })) } });
    ed.view = { x: 0, y: 0, scale: 1 };
    ed.setSize(800, 600);
    return ed.textLinkAt(p)?.url ?? null;
  };
  const docs = (f = {}) => makeElement("text", { id: "t", x: 100, y: 100, width: 60, height: 25, text: "Docs", fontSize: 20, link: "https://example.com", ...f });

  test("glyphs whose underline is outside the viewport are not a link", () => {
    const big = { x: 0, y: 0, width: 2000, height: 1250, fontSize: 1000, strokeColor: "#ffffff", customData: { effects: { blendMode: "multiply" } } };
    expect(linkAt([docs(big)], { x: 400, y: 300 })).toBeNull();
    expect(linkAt([docs({ ...big, y: -700 })], { x: 400, y: 300 })).not.toBeNull();   // the underline is at y = 300
  });

  test("the full halo must clear the viewport, clip and minimum painted stroke", () => {
    const at = { x: 210, y: 212 };
    const big = { width: 600, height: 200, fontSize: 160 }; // halo extends from 281.43 to 298.57
    expect(linkAt([docs({ ...big, y: 402 })], { ...at, y: 514 })).toBeNull();
    expect(linkAt([docs({ ...big, height: 192, lineHeight: 1.2, customData: { effects: { clipShape: "rect" } } })], at)).toBeNull();
    const edge = y => makeElement("rectangle", { id: "edge", x: 50, y, width: 700, height: 10,
      backgroundColor: "transparent", strokeWidth: 0, roughness: 0 });
    expect(linkAt([docs(big), edge(298.7)], at)).toBeNull();
    expect(linkAt([docs(big), edge(299)], at)).not.toBeNull();
  });

  test("glyphs whose underline is painted over are not a link", () => {
    const at = { x: 110, y: 105 }, box = { id: "c", x: 90, y: 117, width: 100, height: 20 };   // the underline is at y = 123.75
    const card = { ...buildLinkCard("https://github.com/a/b/pull/1", { x: 90, y: 117 }), backgroundColor: "transparent" };
    const arrow = { id: "a", x: 0, y: 124, points: [[0, 0], [220, 0]], endArrowhead: null };
    const label = makeElement("text", { id: "l", containerId: "a", text: "label over", fontSize: 20 });
    for (const over of [
      [makeElement("rectangle", { ...box, backgroundColor: "#ffffff" })],
      [makeElement("image", { ...box, fileId: "f" })],
      [makeElement("text", { ...box, x: 100, y: 112, text: "Words", fontSize: 20 })],
      [card],   // painted opaque whatever its background says
      [makeElement("arrow", arrow)],
      [makeElement("arrow", { ...arrow, y: 124, points: [[0, 0], [220, 0]] }), label],
      [makeElement("arrow", { ...arrow, y: 60, points: [[110, 0], [110, 52]], endArrowhead: "triangle" })],
    ]) expect({ over: over[0].type, url: linkAt([docs(), ...over], at) }).toEqual({ over: over[0].type, url: null });
    expect(linkAt([docs(), makeElement("rectangle", { ...box, backgroundColor: "transparent", x: 50, y: 50, width: 300, height: 300 })], at)).not.toBeNull();
    expect(linkAt([docs(), makeElement("rectangle", { ...box, x: 200, backgroundColor: "#ffffff" })], at)).not.toBeNull();
    expect(linkAt([makeElement("rectangle", { ...box, backgroundColor: "#ffffff" }), docs()], at)).not.toBeNull();   // below it
    // The patch behind a line's label is wider than the line is thick.
    expect(linkAt([docs(), makeElement("arrow", { ...arrow, y: 135, points: [[0, 0], [220, 0]] }), label], at)).toBeNull();
    expect(linkAt([docs(), makeElement("arrow", { ...arrow, y: 135, points: [[0, 0], [220, 0]] })], at)).not.toBeNull();
  });

  test("something the timeline has moved over a link covers it, and uncovers where it rests", () => {
    const slab = keys => makeElement("rectangle", { id: "c", x: 90, y: 400, width: 100, height: 60, backgroundColor: "#ffffff", customData: { anim: { keys } } });
    const at = (dy, p) => {
      const els = [docs(), slab([{ t: 0, dy }, { t: 1000, dy }])].map((el, i) => ({ ...el, customData: { layer: "base", z: i, ...el.customData } }));
      const ed = new Editor({ scene: { elements: els } });
      ed.view = { x: 0, y: 0, scale: 1 }; ed.scrub = 500;
      return ed.paintAt(p)?.el.id ?? null;
    };
    expect(at(0, { x: 110, y: 112 })).toBe("t");
    expect(at(-300, { x: 110, y: 112 })).toBe("c");
    expect(at(-300, { x: 110, y: 420 })).toBeNull();
  });

  test("transparent metadata shapes cover links only at the badge", () => {
    const shape = makeElement("rectangle", { id: "shape", x: 50, y: 50, width: 450, height: 400, backgroundColor: "transparent", customData: { meta: { service: "router" } } });
    expect(linkAt([docs(), shape], { x: 110, y: 105 })).not.toBeNull();
    expect(linkAt([docs({ x: 60, y: 425 }), shape], { x: 70, y: 435 })).toBeNull();
  });

  test("negative widths never shrink grid bounds and rough outlines span adjacent cells", () => {
    const fill = makeElement("rectangle", { id: "fill", x: 0, y: 150, width: 500, height: 300, strokeWidth: -150 });
    const rough = makeElement("line", { id: "rough", x: 0, y: 330, points: [[0, 0], [500, 0]], roughness: 100 });
    const idx = spatialIndex(new Doc({ elements: [fill, rough] }));
    expect(idx.queryPoint(210, 242.5, 0).map(e => e.id)).toEqual(["fill", "rough"]);
  });

  test("empty grid queries preserve paint order after incremental patches", () => {
    const doc = new Doc({ elements: [docs(), docs({ id: "u", x: 1e21 }), docs({ id: "v", x: 1e21 })] });
    const idx = spatialIndex(doc);
    idx.patch(doc, 0, { ...idx.elements[0], x: 1e21 });
    for (const x of [NaN, 1e21]) expect(idx.queryPoint(x, 0)).toEqual(idx.elements);
  });

  test("queries at huge coordinates end, and find what is there", () => {
    const far = makeElement("text", { id: "far", x: 1e21, y: 0, width: 60, height: 25, text: "far", fontSize: 20 });
    const doc = new Doc({ elements: [docs(), far] }), idx = spatialIndex(doc);
    for (const v of [1e21, -1e21, 2 ** 53 * 256, Number.MAX_VALUE]) {
      expect(idx.queryPoint(v, 0, 5).map(e => e.id)).toEqual(["far"]);
      expect(idx.queryPoint(0, v, 5).map(e => e.id)).toEqual(["far"]);
    }
    expect(idx.queryRect(-1e21, -1e21, 1e21, 1e21).map(e => e.id).sort()).toEqual(["far", "t"]);
    const start = performance.now();
    for (const y of [1e14, -1e14, NaN]) expect(idx.queryRect(-1e15, y, 1e15, y + 25).map(e => e.id)).toEqual(["far"]);
    expect(performance.now() - start).toBeLessThan(500);
    expect(idx.queryPoint(NaN, NaN).map(e => e.id)).toEqual(["far"]);
    expect(idx.queryPoint(110, 110).map(e => e.id).sort()).toEqual(["far", "t"]);
    expect(linkAt([far, docs()], { x: 400, y: 300 })).toBeNull();
    expect(linkAt([docs(), far], { x: 110, y: 112 })).not.toBeNull();
    paintScene(doc, { x: 0, y: 0, scale: 1 }, LIGHT);   // its ink looks for a backdrop out there
  });

  test("a hit test makes one index query per point, however much text shares the cell", () => {
    const crowd = Array.from({ length: 2000 }, (_, i) => makeElement("text", { id: `c${i}`, x: 160, y: 130 + (i % 20), width: 60, height: 25, text: "crowd", fontSize: 20 }));
    const stack = Array.from({ length: 2000 }, (_, i) => makeElement("text", { id: `s${i}`, x: 100, y: 100, width: 60, height: 25, text: " ", fontSize: 20 }));   // over the link, painting nothing
    const real = SpatialIndex.prototype.queryRect;
    let queries = 0;
    SpatialIndex.prototype.queryRect = function (...a) { queries++; return real.apply(this, a); };
    try { expect(linkAt([docs(), ...crowd, ...stack], { x: 110, y: 112 })).not.toBeNull(); } finally { SpatialIndex.prototype.queryRect = real; }
    expect(queries).toBe(2);   // the pointer and the underline
  });
});

test("overflowing shape labels extend into adjacent grid cells", () => {
  const host = makeElement("rectangle", { id: "host", x: 290, y: 290, width: 20, height: 20 });
  const label = makeElement("text", { id: "label", containerId: host.id, text: "M", fontSize: 160 });
  expect(spatialIndex(new Doc({ elements: [host, label] })).queryPoint(300, 230).map(e => e.id)).toContain("label");
});

test("malformed roughness never erases a path hit or covers the entire board", () => {
  for (const roughness of ["bad", 1e308]) {
    const line = makeElement("line", { id: "bad", x: 100, y: 100, points: [[0, 0], [50, 0]], roughness });
    const ed = new Editor({ scene: { elements: [line] } });
    ed.view = { x: 0, y: 0, scale: 1 }; ed.setSize(800, 800);
    expect(ed.paintAt({ x: 120, y: 100 })?.el.id).toBe("bad");
    expect(ed.paintAt({ x: 120, y: 700 })).toBeNull();
  }
});
