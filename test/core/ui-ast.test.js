// @ts-check
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { keyBetween, generateNKeysBetween } from "../../packages/core/fractional-index.js";
import {
  UI_AST_SCHEMA,
  MAX_TREE_DEPTH,
  PRIMITIVE_TYPES,
  validateUiAst,
  assertValidUiAst,
  resolveUiAst,
  detachInstance,
  mergeUiAst,
  getOrderedChildren,
} from "../../packages/core/ui-ast.js";
import { ICONS } from "../../packages/core/vector-path.js";
import * as api from "../../packages/core/ui-ast.js";
import { isValidSvgPath } from "../../packages/core/ui-ast.js";
import { emitHtmlCss, emitReactTailwind, validateToken, isValidCssShadow } from "../../packages/core/ui-ast-emit.js";

const VALID_PNG_DATA = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const VALID_BLOB_URI = "blob:https://app.plenary.example/550e8400-e29b-41d4-a716-446655440000";

/**
 * Helper to create a minimal valid UI-AST document.
 * @param {Partial<import("../../packages/core/ui-ast.js").UiAstDocument>} [overrides]
 * @returns {import("../../packages/core/ui-ast.js").UiAstDocument}
 */
function makeBaseDoc(overrides = {}) {
  return {
    schema: UI_AST_SCHEMA,
    rootId: "root",
    width: 1280,
    height: 720,
    tokensRef: "tokens/studio-light",
    tokens: {
      "--bg-surface": "#F8F7F4",
      "--ink-primary": "#18181B",
      "--accent": "#3B48E8",
      "--space-md": "16px",
    },
    components: {},
    nodes: {
      root: {
        id: "root",
        type: "artboard",
        parentId: null,
        orderKey: "a0",
        layout: {
          direction: "column",
          gap: "var(--space-md)",
          padding: 24,
          align: "stretch",
          justify: "start",
        },
        style: {
          fill: "var(--bg-surface)",
          color: "var(--ink-primary)",
        },
      },
    },
    ...overrides,
  };
}

/**
 * Build a reusable card component with variants & slots.
 * @returns {import("../../packages/core/ui-ast.js").ComponentDef}
 */
function makeCardComponent() {
  const [kTitle, kBody, kCta] = generateNKeysBetween(null, null, 3);
  return {
    id: "comp_card",
    name: "FeatureCard",
    rootId: "card_root",
    defaultVariant: "default",
    variants: {
      default: {
        card_root: {
          style: {
            fill: "#FFFFFF",
            border: { width: 1, style: "solid", color: "#E4E4E7" },
          },
        },
      },
      accent: {
        card_root: {
          style: {
            fill: "linear-gradient(135deg, #3B48E8 0%, #6366F1 100%)",
            color: "#FFFFFF",
          },
        },
        cta: {
          style: {
            fill: "#FFFFFF",
            color: "#3B48E8",
          },
        },
      },
    },
    nodes: {
      card_root: {
        id: "card_root",
        type: "box",
        parentId: null,
        orderKey: "a0",
        layout: { direction: "column", gap: 12, padding: 16, width: "fill" },
        style: {
          radius: { topLeft: 12, topRight: 12, bottomRight: 12, bottomLeft: 12 },
          shadows: [{ type: "drop", x: 0, y: 4, blur: 12, spread: 0, color: "rgba(0, 0, 0, 0.08)" }],
        },
      },
      card_title: {
        id: "card_title",
        type: "text",
        parentId: "card_root",
        orderKey: kTitle,
        slot: "title",
        text: "Default Title",
        props: { tag: "h2" },
        style: {
          typography: { weight: 700, size: 20, lineHeight: 1.3, letterSpacing: "-0.01em", align: "left", ellipsis: true },
        },
      },
      card_body: {
        id: "card_body",
        type: "text",
        parentId: "card_root",
        orderKey: kBody,
        slot: "body",
        text: "Default description",
        props: { tag: "p" },
      },
      card_cta: {
        id: "card_cta",
        type: "button",
        parentId: "card_root",
        orderKey: kCta,
        slot: "cta",
        text: "Learn more",
        link: "#frame=details",
        style: {
          fill: "var(--accent)",
          color: "#FFFFFF",
          radius: 8,
        },
      },
    },
  };
}

describe("UI-AST v1: primitives, layout, styling, validation", () => {
  test("validates and emits all 12 primitive types with rich layout and styles", () => {
    const keys = generateNKeysBetween(null, null, 11);
    const doc = makeBaseDoc();
    doc.nodes.grid_1 = {
      id: "grid_1",
      type: "grid",
      parentId: "root",
      orderKey: keys[0],
      layout: {
        columns: 3,
        gap: 16,
        padding: { top: 12, right: 16, bottom: 12, left: 16 },
        width: "fill",
        height: "hug",
      },
      style: {
        border: {
          top: { width: 2, style: "solid", color: "var(--accent)" },
          bottom: { width: 1, style: "dashed", color: "#D4D4D8" },
        },
        radius: { topLeft: 8, topRight: 8, bottomRight: 4, bottomLeft: 4 },
        shadows: [
          { type: "drop", x: 0, y: 2, blur: 6, color: "rgba(0,0,0,0.12)" },
          { type: "inner", x: 0, y: 1, blur: 2, color: "rgba(255,255,255,0.4)" },
        ],
        opacity: 0.95,
      },
    };
    doc.nodes.box_1 = {
      id: "box_1",
      type: "box",
      parentId: "grid_1",
      orderKey: "a0",
      props: { tag: "section" },
      layout: { direction: "row", wrap: "wrap", align: "center", justify: "between", width: { mode: "fixed", value: 320 } },
      style: { fill: { type: "linear-gradient", angle: 90, stops: [{ color: "#18181B", position: "0%" }, { color: "#3B48E8", position: "100%" }] } },
    };
    doc.nodes.text_1 = {
      id: "text_1",
      type: "text",
      parentId: "root",
      orderKey: keys[1],
      text: "Hello <Plenary> & {friends}",
      props: { tag: "h1" },
      style: {
        typography: { fontFamily: "Inter, sans-serif", weight: 700, size: 28, lineHeight: 1.2, letterSpacing: "0.02em", align: "center", ellipsis: true },
      },
    };
    doc.nodes.btn_1 = {
      id: "btn_1",
      type: "button",
      parentId: "root",
      orderKey: keys[2],
      text: "Open View",
      link: "#view=overview",
      layout: { position: "absolute", top: 16, right: 24, zIndex: 10 },
    };
    doc.nodes.input_1 = {
      id: "input_1",
      type: "input",
      parentId: "root",
      orderKey: keys[3],
      props: { inputType: "email", placeholder: "you@example.com", value: "a@b.com", label: "Email" },
    };
    doc.nodes.img_1 = {
      id: "img_1",
      type: "image",
      parentId: "root",
      orderKey: keys[4],
      props: { src: VALID_PNG_DATA, alt: "Tiny pixel", objectFit: "cover" },
    };
    doc.nodes.avatar_1 = {
      id: "avatar_1",
      type: "avatar",
      parentId: "root",
      orderKey: keys[5],
      props: { src: VALID_BLOB_URI, alt: "User avatar", size: 40 },
    };
    doc.nodes.icon_1 = {
      id: "icon_1",
      type: "icon",
      parentId: "root",
      orderKey: keys[6],
      props: { path: "M12 2L2 22h20L12 2z", viewBox: "0 0 24 24", size: 24, stroke: "#18181B", strokeWidth: 2 },
    };
    doc.nodes.badge_1 = {
      id: "badge_1",
      type: "badge",
      parentId: "root",
      orderKey: keys[7],
      text: "BETA",
      link: "#back",
    };
    doc.nodes.divider_1 = {
      id: "divider_1",
      type: "divider",
      parentId: "root",
      orderKey: keys[8],
      props: { orientation: "horizontal" },
    };
    doc.nodes.table_1 = {
      id: "table_1",
      type: "table",
      parentId: "root",
      orderKey: keys[9],
      props: {
        caption: "Metrics",
        columns: ["Metric", "Value"],
        rows: [["Latency", "12ms"], ["Uptime", "99.99%"]],
      },
    };
    doc.nodes.hidden_text = {
      id: "hidden_text",
      type: "text",
      parentId: "root",
      orderKey: keys[10],
      visible: false,
      text: "Hidden note",
    };

    expect(PRIMITIVE_TYPES.length).toBe(12);
    const validation = validateUiAst(doc, { allowedBlobOrigins: ["https://app.plenary.example"] });
    expect(validation).toEqual({ ok: true, errors: [] });

    const htmlOut = emitHtmlCss(doc, { allowedBlobOrigins: ["https://app.plenary.example"] });
    expect(htmlOut.document).toContain("<!DOCTYPE html>");
    expect(htmlOut.css).toContain("--accent: #3B48E8;");
    expect(htmlOut.html).toContain('data-node-id="root"');
    expect(htmlOut.html).toContain('data-node-id="table_1"');
    expect(htmlOut.html).toContain("Hello &lt;Plenary&gt; &amp; {friends}");
    expect(htmlOut.html).toContain('href="#view=overview"');
    expect(htmlOut.html).toContain('href="#back"');
    expect(htmlOut.html).toContain("hidden");
    expect(htmlOut.html).not.toContain("<script");

    const jsxOut = emitReactTailwind(doc, { allowedBlobOrigins: ["https://app.plenary.example"], componentName: "StudioBoard" });
    expect(jsxOut.jsx).toContain("export function StudioBoard()");
    expect(jsxOut.jsx).toContain('data-node-id="grid_1"');
    expect(jsxOut.jsx).toContain("grid-cols-3");
    expect(jsxOut.jsx).toContain("hidden");
    const transpiler = new Bun.Transpiler({ loader: "jsx" });
    const compiled = transpiler.transformSync(jsxOut.jsx);
    expect(compiled).toContain("StudioBoard");
  });

  test("rejects malformed documents and structural violations", () => {
    // Bad schema
    expect(validateUiAst({ ...makeBaseDoc(), schema: "ui-ast-v2" }).ok).toBe(false);
    // Missing rootId
    const missingRoot = makeBaseDoc();
    delete missingRoot.nodes.root;
    expect(validateUiAst(missingRoot).ok).toBe(false);
    // Non-null root parentId
    const badRootParent = makeBaseDoc();
    badRootParent.nodes.root.parentId = "ghost";
    expect(validateUiAst(badRootParent).ok).toBe(false);
    // Mismatched node.id
    const badId = makeBaseDoc();
    badId.nodes.child = { id: "other", type: "text", parentId: "root", orderKey: "a0", text: "x" };
    expect(validateUiAst(badId).ok).toBe(false);
    // Dangling parentId
    const dangling = makeBaseDoc();
    dangling.nodes.child = { id: "child", type: "text", parentId: "missing_parent", orderKey: "a0", text: "x" };
    expect(validateUiAst(dangling).ok).toBe(false);
    // Invalid orderKey
    const badKey = makeBaseDoc();
    badKey.nodes.child = { id: "child", type: "text", parentId: "root", orderKey: "a00", text: "x" };
    expect(validateUiAst(badKey).ok).toBe(false);
    // Leaf node cannot have children
    const leafChild = makeBaseDoc();
    leafChild.nodes.t1 = { id: "t1", type: "text", parentId: "root", orderKey: "a0", text: "hi" };
    leafChild.nodes.t2 = { id: "t2", type: "text", parentId: "t1", orderKey: "a0", text: "nested" };
    expect(validateUiAst(leafChild).ok).toBe(false);
    // Cycle in parentId
    const cyclic = makeBaseDoc();
    cyclic.nodes.a = { id: "a", type: "box", parentId: "b", orderKey: "a0" };
    cyclic.nodes.b = { id: "b", type: "box", parentId: "a", orderKey: "a0" };
    const cycRes = validateUiAst(cyclic);
    expect(cycRes.ok).toBe(false);
    expect(cycRes.errors.some(e => e.includes("cycle"))).toBe(true);
  });

  test("enforces depth boundary: depth 32 passes, depth 33 fails (raw and component-expanded)", () => {
    /**
     * @param {number} depth
     */
    function buildChain(depth) {
      const doc = makeBaseDoc();
      let parentId = "root";
      for (let d = 1; d <= depth; d++) {
        const id = "n_" + d;
        doc.nodes[id] = { id, type: "box", parentId, orderKey: "a0" };
        parentId = id;
      }
      return doc;
    }

    expect(MAX_TREE_DEPTH).toBe(32);
    expect(validateUiAst(buildChain(32)).ok).toBe(true);
    const over = validateUiAst(buildChain(33));
    expect(over.ok).toBe(false);
    expect(over.errors.some(e => e.includes("depth"))).toBe(true);

    // Component expansion crossing depth 32 must fail during resolveUiAst / emit
    const deepWithComp = buildChain(31);
    deepWithComp.components.mini = {
      id: "mini",
      rootId: "m_root",
      nodes: {
        m_root: { id: "m_root", type: "box", parentId: null, orderKey: "a0" },
        m_child: { id: "m_child", type: "text", parentId: "m_root", orderKey: "a0", text: "too deep" },
      },
    };
    deepWithComp.nodes.inst_32 = {
      id: "inst_32",
      type: "instance",
      parentId: "n_31",
      orderKey: "a0",
      componentId: "mini",
    };
    expect(validateUiAst(deepWithComp).ok).toBe(true);
    expect(() => resolveUiAst(deepWithComp)).toThrow(/depth/i);
    expect(() => emitHtmlCss(deepWithComp)).toThrow(/depth/i);
  });
});

describe("UI-AST v1: components, variants, overrides, and detachInstance", () => {
  test("resolves variants before per-slot and per-node overrides and detaches independently", () => {
    const doc = makeBaseDoc({
      components: { comp_card: makeCardComponent() },
    });
    doc.nodes.inst_1 = {
      id: "inst_1",
      type: "instance",
      parentId: "root",
      orderKey: "a1",
      componentId: "comp_card",
      variant: "accent",
      commentAnchors: ["thread_42"],
      overrides: {
        title: { text: "Custom Hero Title" },
        card_body: { visible: false },
        cta: { text: "Get Started", style: { radius: 16 } },
      },
    };

    const resolved = resolveUiAst(doc);
    expect(resolved.nodes.inst_1.type).toBe("box");
    expect(resolved.nodes.inst_1.parentId).toBe("root");
    expect(resolved.nodes.inst_1.orderKey).toBe("a1");
    expect(resolved.nodes.inst_1.style?.fill).toBe("linear-gradient(135deg, #3B48E8 0%, #6366F1 100%)");
    expect(resolved.nodes.inst_1__card_title.text).toBe("Custom Hero Title");
    expect(resolved.nodes.inst_1__card_body.visible).toBe(false);
    expect(resolved.nodes.inst_1__card_cta.text).toBe("Get Started");
    expect(resolved.nodes.inst_1__card_cta.style?.fill).toBe("#FFFFFF"); // from variant
    expect(resolved.nodes.inst_1__card_cta.style?.radius).toBe(16); // from instance override

    // Detach instance
    const detached = detachInstance(doc, "inst_1");
    expect(detached.nodes.inst_1.type).toBe("box");
    expect(detached.nodes.inst_1.parentId).toBe("root");
    expect(detached.nodes.inst_1.orderKey).toBe("a1");
    expect(detached.nodes.inst_1.commentAnchors).toEqual(["thread_42"]);
    expect(detached.nodes.inst_1__card_title.text).toBe("Custom Hero Title");

    // Mutating the component after detachment does NOT affect the detached subtree
    const editedAfterDetach = structuredClone(detached);
    editedAfterDetach.components.comp_card.nodes.card_title.text = "MUTATED COMPONENT";
    editedAfterDetach.components.comp_card.variants.accent.card_root.style.fill = "#000000";
    const resolvedAfter = resolveUiAst(editedAfterDetach);
    expect(resolvedAfter.nodes.inst_1.style?.fill).toBe("linear-gradient(135deg, #3B48E8 0%, #6366F1 100%)");
    expect(resolvedAfter.nodes.inst_1__card_title.text).toBe("Custom Hero Title");
  });

  test("rejects missing component references, unknown variants, and recursive components", () => {
    // Missing component
    const missingComp = makeBaseDoc();
    missingComp.nodes.i1 = { id: "i1", type: "instance", parentId: "root", orderKey: "a0", componentId: "nope" };
    expect(validateUiAst(missingComp).ok).toBe(false);

    // Unknown variant
    const badVariant = makeBaseDoc({ components: { comp_card: makeCardComponent() } });
    badVariant.nodes.i1 = {
      id: "i1",
      type: "instance",
      parentId: "root",
      orderKey: "a0",
      componentId: "comp_card",
      variant: "nonexistent",
    };
    expect(validateUiAst(badVariant).ok).toBe(false);

    // Self-recursive component
    const selfRec = makeBaseDoc({
      components: {
        loop: {
          id: "loop",
          rootId: "l_root",
          nodes: {
            l_root: { id: "l_root", type: "box", parentId: null, orderKey: "a0" },
            l_inst: { id: "l_inst", type: "instance", parentId: "l_root", orderKey: "a0", componentId: "loop" },
          },
        },
      },
    });
    const selfRes = validateUiAst(selfRec);
    expect(selfRes.ok).toBe(false);
    expect(selfRes.errors.some(e => e.includes("recursive"))).toBe(true);

    // Mutual recursion A -> B -> A
    const mutualRec = makeBaseDoc({
      components: {
        compA: {
          id: "compA",
          rootId: "a_root",
          nodes: {
            a_root: { id: "a_root", type: "box", parentId: null, orderKey: "a0" },
            a_b: { id: "a_b", type: "instance", parentId: "a_root", orderKey: "a0", componentId: "compB" },
          },
        },
        compB: {
          id: "compB",
          rootId: "b_root",
          nodes: {
            b_root: { id: "b_root", type: "box", parentId: null, orderKey: "a0" },
            b_a: { id: "b_a", type: "instance", parentId: "b_root", orderKey: "a0", componentId: "compA" },
          },
        },
      },
    });
    expect(validateUiAst(mutualRec).ok).toBe(false);
  });
});

describe("UI-AST v1: security & seeded XSS/CSS injection fuzzing", () => {
  test("rejects disallowed tags, schemes, handlers, CSS injections, SVG payloads, and prototype pollution", () => {
    const badDocs = [
      // Disallowed tags
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "box", parentId: "root", orderKey: "a0", props: { tag: "script" } }; return d; },
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "box", parentId: "root", orderKey: "a0", props: { tag: "iframe" } }; return d; },
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "box", parentId: "root", orderKey: "a0", props: { tag: "object" } }; return d; },
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "text", parentId: "root", orderKey: "a0", props: { tag: "foreignObject" } }; return d; },
      // Event handlers
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "button", parentId: "root", orderKey: "a0", props: { onclick: "alert(1)" } }; return d; },
      () => { const d = makeBaseDoc(); d.nodes.x = /** @type {any} */ ({ id: "x", type: "box", parentId: "root", orderKey: "a0", onLoad: "evil()" }); return d; },
      // Unsafe links
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "button", parentId: "root", orderKey: "a0", link: "javascript:alert(1)" }; return d; },
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "button", parentId: "root", orderKey: "a0", link: "https://evil.example" }; return d; },
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "button", parentId: "root", orderKey: "a0", link: "#other=123" }; return d; },
      // Unsafe image sources
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "image", parentId: "root", orderKey: "a0", props: { src: "https://evil.example/a.png" } }; return d; },
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "image", parentId: "root", orderKey: "a0", props: { src: "data:image/svg+xml;base64,PHN2Zz4=" } }; return d; },
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "image", parentId: "root", orderKey: "a0", props: { src: "data:text/html;base64,PHNjcmlwdD4=" } }; return d; },
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "image", parentId: "root", orderKey: "a0", props: { src: "javascript:alert(1)" } }; return d; },
      // CSS injections
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "box", parentId: "root", orderKey: "a0", style: { fill: "url(https://evil.example/track.png)" } }; return d; },
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "box", parentId: "root", orderKey: "a0", style: { fill: "#fff; @import url(https://evil.example/x.css)" } }; return d; },
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "box", parentId: "root", orderKey: "a0", style: { color: "expression(alert(1))" } }; return d; },
      () => { const d = makeBaseDoc(); d.tokens["--evil"] = "@import url(https://evil.example/a.css)"; return d; },
      // Non-geometric SVG path
      () => { const d = makeBaseDoc(); d.nodes.x = { id: "x", type: "icon", parentId: "root", orderKey: "a0", props: { path: "M0 0\"><foreignObject><script>alert(1)</script></foreignObject>" } }; return d; },
      // Prototype-polluting keys
      () => JSON.parse('{"schema":"ui-ast-v1","rootId":"root","width":100,"height":100,"components":{},"nodes":{"root":{"id":"root","type":"artboard","parentId":null,"orderKey":"a0"},"__proto__":{"id":"__proto__","type":"box","parentId":"root","orderKey":"a1"}}}'),
      () => { const d = makeBaseDoc(); d.nodes.root.style = /** @type {any} */ ({ constructor: { prototype: {} } }); return d; },
      // Component override injection
      () => {
        const d = makeBaseDoc({ components: { comp_card: makeCardComponent() } });
        d.nodes.i1 = {
          id: "i1",
          type: "instance",
          parentId: "root",
          orderKey: "a0",
          componentId: "comp_card",
          overrides: { cta: { link: "javascript:alert(1)" } },
        };
        return d;
      },
    ];

    for (const makeBad of badDocs) {
      const bad = makeBad();
      expect(validateUiAst(bad).ok).toBe(false);
      expect(() => emitHtmlCss(bad)).toThrow();
      expect(() => emitReactTailwind(bad)).toThrow();
    }

    // Host-authorized blob URI enforcement
    const blobDoc = makeBaseDoc();
    blobDoc.nodes.av = { id: "av", type: "avatar", parentId: "root", orderKey: "a0", props: { src: VALID_BLOB_URI } };
    expect(validateUiAst(blobDoc, { allowedBlobOrigins: ["https://app.plenary.example"] }).ok).toBe(true);
    expect(validateUiAst(blobDoc, { allowedBlobOrigins: ["https://other.example"] }).ok).toBe(false);
    expect(validateUiAst(blobDoc, { allowedBlobOrigins: [] }).ok).toBe(false);
  });

  test("seeded XSS/CSS fuzz suite: every attack payload is either rejected or safely escaped", () => {
    // Deterministic Mulberry32 PRNG
    let seed = 0x51a7f00d;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const payloads = [
      "<script>alert(1)</script>",
      "<iframe src='javascript:alert(1)'></iframe>",
      "<object data='evil.swf'></object>",
      "<foreignObject><body onload=alert(1)></foreignObject>",
      "javascript:alert(document.cookie)",
      "JaVaScRiPt:alert(1)",
      "url(https://attacker.invalid/exfil)",
      "@import url(https://attacker.invalid/x.css);",
      "red; background-image: url(https://evil.test/x)",
      "expression(alert(1))",
      "\" onmouseover=\"alert(1)",
      "' onclick='alert(1)",
      "${alert(1)}{dangerouslySetInnerHTML}",
      "var(--ok); } body { display: none",
    ];

    const transpiler = new Bun.Transpiler({ loader: "jsx" });

    for (let i = 0; i < 40; i++) {
      const payload = payloads[Math.floor(rand() * payloads.length)];
      const slot = i % 4;
      const doc = makeBaseDoc();

      if (slot === 0) {
        // Style injection must be rejected
        doc.nodes.n = { id: "n", type: "box", parentId: "root", orderKey: "a0", style: { fill: payload } };
        expect(validateUiAst(doc).ok).toBe(false);
      } else if (slot === 1) {
        // Link injection must be rejected
        doc.nodes.n = { id: "n", type: "button", parentId: "root", orderKey: "a0", link: payload };
        expect(validateUiAst(doc).ok).toBe(false);
      } else if (slot === 2) {
        // Image src injection must be rejected
        doc.nodes.n = { id: "n", type: "image", parentId: "root", orderKey: "a0", props: { src: payload } };
        expect(validateUiAst(doc).ok).toBe(false);
      } else {
        // Plain text content is allowed but MUST be escaped in HTML and compile safely in JSX
        doc.nodes.n = { id: "n", type: "text", parentId: "root", orderKey: "a0", text: payload };
        expect(validateUiAst(doc).ok).toBe(true);
        const { html, document } = emitHtmlCss(doc);
        expect(html).not.toContain("<script>");
        expect(html).not.toContain("<iframe");
        expect(html).not.toContain("<foreignObject");
        expect(document).not.toContain("<script>");
        const { jsx } = emitReactTailwind(doc);
        expect(() => transpiler.transformSync(jsx)).not.toThrow();
      }
    }
  });
});

describe("UI-AST v1: deterministic 3-way merge (mergeUiAst)", () => {
  test("merges independent node & nested property edits, preserves commentAnchors, and is commutative & idempotent", () => {
    const base = makeBaseDoc();
    base.nodes.card = {
      id: "card",
      type: "box",
      parentId: "root",
      orderKey: "a0",
      commentAnchors: ["c1", "c2"],
      layout: { direction: "column", gap: 8, padding: { top: 12, right: 12, bottom: 12, left: 12 } },
      style: { fill: "#FFFFFF", opacity: 1, typography: { size: 16, weight: 400 } },
      provenance: { lastEditedBy: "human", lamport: 1, peer: "p1" },
    };

    const local = structuredClone(base);
    local.nodes.card.style.fill = "#F4F4F5";
    local.nodes.card.layout.padding.top = 24;
    local.nodes.card.commentAnchors = ["c1", "c2", "c3"];
    local.nodes.card.provenance = { lastEditedBy: "human", lamport: 2, peer: "peer_a" };

    const remote = structuredClone(base);
    remote.nodes.card.style.opacity = 0.85;
    remote.nodes.card.style.typography.weight = 600;
    remote.nodes.card.layout.gap = 20;
    remote.nodes.card.provenance = { lastEditedBy: "ai", lamport: 2, peer: "peer_b" };

    const mergedLR = mergeUiAst(base, local, remote);
    const mergedRL = mergeUiAst(base, remote, local);

    expect(mergedLR).toEqual(mergedRL);
    expect(mergeUiAst(base, mergedLR, mergedLR)).toEqual(mergedLR);
    expect(mergedLR.nodes.card.style?.fill).toBe("#F4F4F5");
    expect(mergedLR.nodes.card.style?.opacity).toBe(0.85);
    expect(mergedLR.nodes.card.style?.typography?.weight).toBe(600);
    expect(mergedLR.nodes.card.layout?.gap).toBe(20);
    expect(mergedLR.nodes.card.layout?.padding).toEqual({ top: 24, right: 12, bottom: 12, left: 12 });
    expect(mergedLR.nodes.card.commentAnchors).toEqual(["c1", "c2", "c3"]);
    expect(mergedLR.nodes.card.provenance?.humanEditedProps).toContain("style.fill");
    expect(mergedLR.nodes.card.provenance?.humanEditedProps).toContain("layout.padding.top");
  });

  test("protects lockedByUser nodes and humanEditedProps from conflicting AI edits", () => {
    const base = makeBaseDoc();
    base.nodes.locked_box = {
      id: "locked_box",
      type: "text",
      parentId: "root",
      orderKey: "a0",
      text: "Approved Legal Copy",
      style: { color: "#111111" },
      provenance: { lastEditedBy: "human", lockedByUser: true, lamport: 1, peer: "human_1" },
    };
    base.nodes.partial_box = {
      id: "partial_box",
      type: "text",
      parentId: "root",
      orderKey: "a1",
      text: "Human Headline",
      style: { color: "#222222", opacity: 1 },
      provenance: { lastEditedBy: "human", lockedByUser: false, humanEditedProps: ["text"], lamport: 1, peer: "human_1" },
    };

    const local = structuredClone(base);
    // Remote AI tries to overwrite locked node, unlock it, overwrite humanEditedProp `text`, and edit unprotected `opacity`
    const remote = structuredClone(base);
    remote.nodes.locked_box.text = "AI Rewritten Copy";
    remote.nodes.locked_box.provenance = { lastEditedBy: "ai", lockedByUser: false, lamport: 10, peer: "ai_1" };
    remote.nodes.partial_box.text = "AI Rewritten Headline";
    remote.nodes.partial_box.style.opacity = 0.7;
    remote.nodes.partial_box.provenance = { lastEditedBy: "ai", lockedByUser: false, lamport: 10, peer: "ai_1" };

    const merged = mergeUiAst(base, local, remote);
    expect(merged).toEqual(mergeUiAst(base, remote, local));

    // Locked node is completely protected from AI
    expect(merged.nodes.locked_box.text).toBe("Approved Legal Copy");
    expect(merged.nodes.locked_box.provenance?.lockedByUser).toBe(true);

    // Human-edited `text` prop is protected, while unprotected `style.opacity` accepts AI edit
    expect(merged.nodes.partial_box.text).toBe("Human Headline");
    expect(merged.nodes.partial_box.style?.opacity).toBe(0.7);
  });

  test("handles concurrent insertion, deletion, and delete-versus-edit conflicts deterministically", () => {
    const base = makeBaseDoc();
    base.nodes.keep_me = {
      id: "keep_me",
      type: "text",
      parentId: "root",
      orderKey: "a0",
      text: "Original",
      commentAnchors: ["anchor_keep"],
    };
    base.nodes.drop_me = {
      id: "drop_me",
      type: "text",
      parentId: "root",
      orderKey: "a1",
      text: "Stale",
    };

    const local = structuredClone(base);
    delete local.nodes.keep_me; // deletes keep_me
    delete local.nodes.drop_me; // deletes drop_me
    local.nodes.new_l = { id: "new_l", type: "badge", parentId: "root", orderKey: keyBetween("a1", null), text: "Local" };

    const remote = structuredClone(base);
    remote.nodes.keep_me.text = "Edited concurrently"; // edit vs delete -> survives!
    // remote leaves drop_me untouched -> deletion wins!
    remote.nodes.new_r = { id: "new_r", type: "badge", parentId: "root", orderKey: keyBetween("a1", null), text: "Remote" };

    const mergedLR = mergeUiAst(base, local, remote);
    const mergedRL = mergeUiAst(base, remote, local);
    expect(mergedLR).toEqual(mergedRL);

    expect(mergedLR.nodes.keep_me.text).toBe("Edited concurrently");
    expect(mergedLR.nodes.keep_me.commentAnchors).toEqual(["anchor_keep"]);
    expect(mergedLR.nodes.drop_me).toBeUndefined();
    expect(mergedLR.nodes.new_l).toBeDefined();
    expect(mergedLR.nodes.new_r).toBeDefined();
  });

  test("breaks concurrent reparenting cycles deterministically using (lamport, peer, nodeId)", () => {
    const base = makeBaseDoc();
    base.nodes.boxA = { id: "boxA", type: "box", parentId: "root", orderKey: "a0", provenance: { lamport: 1, peer: "p0" } };
    base.nodes.boxB = { id: "boxB", type: "box", parentId: "root", orderKey: "a1", provenance: { lamport: 1, peer: "p0" } };

    // Case 1: Higher lamport wins (boxB has lamport 5, boxA has lamport 3 -> boxA reverts to root, boxB stays under boxA)
    const local1 = structuredClone(base);
    local1.nodes.boxA.parentId = "boxB";
    local1.nodes.boxA.provenance = { lamport: 3, peer: "peer_z" };

    const remote1 = structuredClone(base);
    remote1.nodes.boxB.parentId = "boxA";
    remote1.nodes.boxB.provenance = { lamport: 5, peer: "peer_a" };

    const m1 = mergeUiAst(base, local1, remote1);
    expect(m1).toEqual(mergeUiAst(base, remote1, local1));
    expect(validateUiAst(m1).ok).toBe(true);
    expect(m1.nodes.boxA.parentId).toBe("root");
    expect(m1.nodes.boxB.parentId).toBe("boxA");

    // Case 2: Equal lamport, higher peer wins (peer_z > peer_a -> boxA keeps move under boxB, boxB reverts to root)
    const local2 = structuredClone(base);
    local2.nodes.boxA.parentId = "boxB";
    local2.nodes.boxA.provenance = { lamport: 4, peer: "peer_z" };

    const remote2 = structuredClone(base);
    remote2.nodes.boxB.parentId = "boxA";
    remote2.nodes.boxB.provenance = { lamport: 4, peer: "peer_a" };

    const m2 = mergeUiAst(base, local2, remote2);
    expect(m2).toEqual(mergeUiAst(base, remote2, local2));
    expect(validateUiAst(m2).ok).toBe(true);
    expect(m2.nodes.boxB.parentId).toBe("root");
    expect(m2.nodes.boxA.parentId).toBe("boxB");

    // Case 3: Equal lamport & peer, higher nodeId wins ("boxB" > "boxA" -> boxA reverts to root)
    const local3 = structuredClone(base);
    local3.nodes.boxA.parentId = "boxB";
    local3.nodes.boxA.provenance = { lamport: 4, peer: "same" };

    const remote3 = structuredClone(base);
    remote3.nodes.boxB.parentId = "boxA";
    remote3.nodes.boxB.provenance = { lamport: 4, peer: "same" };

    const m3 = mergeUiAst(base, local3, remote3);
    expect(m3).toEqual(mergeUiAst(base, remote3, local3));
    expect(validateUiAst(m3).ok).toBe(true);
    expect(m3.nodes.boxA.parentId).toBe("root");
    expect(m3.nodes.boxB.parentId).toBe("boxA");
  });

  test("preserves empty component variants across 3-way merge (commutativity & idempotence)", () => {
    const comp = makeCardComponent();
    comp.variants.default = {};
    const base = makeBaseDoc({
      components: { comp_card: comp },
    });
    base.nodes.card1 = {
      id: "card1",
      type: "instance",
      parentId: "root",
      orderKey: "a0",
      componentId: "comp_card",
      variant: "default",
    };

    const local = structuredClone(base);
    local.components.comp_card.name = "Updated Card";
    local.components.comp_card.variants.minimal = {};

    const remote = structuredClone(base);
    remote.components.comp_card.variants.accent.card_root.style.fill = "#0F172A";

    const mLR = mergeUiAst(base, local, remote);
    const mRL = mergeUiAst(base, remote, local);
    expect(mLR).toEqual(mRL);
    expect(mergeUiAst(base, mLR, mLR)).toEqual(mLR);
    expect(validateUiAst(mLR).ok).toBe(true);
    expect(mLR.components.comp_card.variants.default).toEqual({});
    expect(mLR.components.comp_card.variants.minimal).toEqual({});
    expect(mLR.components.comp_card.variants.accent.card_root.style.fill).toBe("#0F172A");

    // Clearing all keys from an existing variant keeps it as `{}` rather than deleting it
    const clearedLocal = structuredClone(base);
    clearedLocal.components.comp_card.variants.accent = {};
    const mCleared = mergeUiAst(base, clearedLocal, base);
    expect(mCleared).toEqual(mergeUiAst(base, base, clearedLocal));
    expect(validateUiAst(mCleared).ok).toBe(true);
    expect(mCleared.components.comp_card.variants.accent).toEqual({});
  });

  test("restores deleted component or variant when a surviving/added instance still references it", () => {
    const base = makeBaseDoc({
      components: { comp_card: makeCardComponent() },
    });

    // Local deletes unchanged comp_card; remote adds an instance referencing comp_card (variant: "accent")
    const local = structuredClone(base);
    delete local.components.comp_card;

    const remote = structuredClone(base);
    remote.nodes.new_card = {
      id: "new_card",
      type: "instance",
      parentId: "root",
      orderKey: "a0",
      componentId: "comp_card",
      variant: "accent",
    };

    const mLR = mergeUiAst(base, local, remote);
    const mRL = mergeUiAst(base, remote, local);
    expect(mLR).toEqual(mRL);
    expect(mergeUiAst(base, mLR, mLR)).toEqual(mLR);
    expect(validateUiAst(mLR).ok).toBe(true);
    expect(mLR.components.comp_card).toBeDefined();
    expect(mLR.nodes.new_card.componentId).toBe("comp_card");

    // Variant deletion vs concurrent instance referencing that variant
    const localDelVariant = structuredClone(base);
    delete localDelVariant.components.comp_card.variants.accent;
    const mVarLR = mergeUiAst(base, localDelVariant, remote);
    const mVarRL = mergeUiAst(base, remote, localDelVariant);
    expect(mVarLR).toEqual(mVarRL);
    expect(validateUiAst(mVarLR).ok).toBe(true);
    expect(mVarLR.components.comp_card.variants.accent).toBeDefined();

    // Variant deletion vs concurrent `defaultVariant` switch to that variant
    const remoteSetDefault = structuredClone(base);
    remoteSetDefault.components.comp_card.defaultVariant = "accent";
    const mDefLR = mergeUiAst(base, localDelVariant, remoteSetDefault);
    const mDefRL = mergeUiAst(base, remoteSetDefault, localDelVariant);
    expect(mDefLR).toEqual(mDefRL);
    expect(mergeUiAst(base, mDefLR, mDefLR)).toEqual(mDefLR);
    expect(validateUiAst(mDefLR).ok).toBe(true);
    expect(mDefLR.components.comp_card.defaultVariant).toBe("accent");
    expect(mDefLR.components.comp_card.variants.accent).toBeDefined();
  });

  test("merges independent edits inside variants and slots named `link` without treating them as atomic hyperlinks", () => {
    const comp = makeCardComponent();
    comp.nodes.card_cta = {
      id: "card_cta",
      type: "button",
      parentId: "card_root",
      orderKey: "a2",
      slot: "link",
      text: "Open",
      style: { color: "#111111" },
    };
    comp.variants.link = {
      title: { text: "Link Variant Title" },
      body: { text: "Link Variant Body" },
    };
    comp.variants.default = {
      link: { text: "Default CTA", style: { color: "#222222" } },
    };

    const base = makeBaseDoc({
      components: { comp_card: comp },
    });
    base.nodes.card1 = {
      id: "card1",
      type: "instance",
      parentId: "root",
      orderKey: "a0",
      componentId: "comp_card",
      variant: "link",
      overrides: {
        link: {
          text: "Click me",
          style: { color: "#333333" },
          link: "#frame=start",
        },
      },
    };

    const local = structuredClone(base);
    local.components.comp_card.variants.link.title.text = "Local Title";
    local.components.comp_card.variants.default.link.text = "Local CTA";
    local.nodes.card1.overrides.link.text = "Local Instance CTA";

    const remote = structuredClone(base);
    remote.components.comp_card.variants.link.body.text = "Remote Body";
    remote.components.comp_card.variants.default.link.style.color = "#4F46E5";
    remote.nodes.card1.overrides.link.style.color = "#0EA5E9";
    remote.nodes.card1.overrides.link.link = "#frame=dest";

    const mLR = mergeUiAst(base, local, remote);
    const mRL = mergeUiAst(base, remote, local);
    expect(mLR).toEqual(mRL);
    expect(mergeUiAst(base, mLR, mLR)).toEqual(mLR);
    expect(validateUiAst(mLR).ok).toBe(true);

    expect(mLR.components.comp_card.variants.link.title.text).toBe("Local Title");
    expect(mLR.components.comp_card.variants.link.body.text).toBe("Remote Body");
    expect(mLR.components.comp_card.variants.default.link.text).toBe("Local CTA");
    expect(mLR.components.comp_card.variants.default.link.style.color).toBe("#4F46E5");
    expect(mLR.nodes.card1.overrides.link.text).toBe("Local Instance CTA");
    expect(mLR.nodes.card1.overrides.link.style.color).toBe("#0EA5E9");
    expect(mLR.nodes.card1.overrides.link.link).toBe("#frame=dest");
  });

  test("component and instance overrides replace sizing-mode and mismatched border shapes atomically", () => {
    const comp = makeCardComponent();
    comp.nodes.card_root.layout = {
      direction: "column",
      width: { mode: "fixed", value: 320 },
      height: { mode: "fixed", value: 200 },
    };
    comp.nodes.card_root.style = {
      fill: "#FFFFFF",
      border: { width: 1, style: "solid", color: "#E4E4E7" },
    };
    comp.variants.fluid = {
      card_root: {
        layout: { width: { mode: "fill" }, height: { mode: "hug" } },
        style: {
          border: {
            top: { width: 2, style: "dashed", color: "#3B48E8" },
            bottom: { width: 1, style: "dotted", color: "#94A3B8" },
          },
        },
      },
    };

    const doc = makeBaseDoc({ components: { comp_card: comp } });
    doc.nodes.inst_fluid = {
      id: "inst_fluid",
      type: "instance",
      parentId: "root",
      orderKey: "a0",
      componentId: "comp_card",
      variant: "fluid",
      overrides: {
        card_root: {
          layout: { width: { mode: "hug" } },
          style: { border: { width: 3, style: "double", color: "#111827" } },
        },
      },
    };
    doc.nodes.inst_variant_only = {
      id: "inst_variant_only",
      type: "instance",
      parentId: "root",
      orderKey: "a1",
      componentId: "comp_card",
      variant: "fluid",
    };

    const resolved = resolveUiAst(doc);
    expect(validateUiAst(resolved).ok).toBe(true);
    expect(resolved.nodes.inst_variant_only.layout.width).toEqual({ mode: "fill" });
    expect(resolved.nodes.inst_variant_only.layout.height).toEqual({ mode: "hug" });
    expect(resolved.nodes.inst_variant_only.style.border).toEqual({
      top: { width: 2, style: "dashed", color: "#3B48E8" },
      bottom: { width: 1, style: "dotted", color: "#94A3B8" },
    });
    expect(resolved.nodes.inst_fluid.layout.width).toEqual({ mode: "hug" });
    expect(resolved.nodes.inst_fluid.style.border).toEqual({ width: 3, style: "double", color: "#111827" });

    const detached = detachInstance(doc, "inst_variant_only");
    expect(validateUiAst(detached).ok).toBe(true);
    expect(detached.nodes.inst_variant_only.layout.width).toEqual({ mode: "fill" });
  });
});

describe("UI-AST v1: deterministic emission & end-to-end production workflow", () => {
  test("emits parent-axis-aware fill sizing and per-side border styles in both HTML/CSS and React/Tailwind", () => {
    const doc = makeBaseDoc({
      nodes: {
        root: { id: "root", type: "artboard", parentId: null, orderKey: "a0", layout: { direction: "column" } },
        col_child_w: {
          id: "col_child_w",
          type: "box",
          parentId: "root",
          orderKey: "a0",
          layout: { width: "fill", height: { mode: "fixed", value: 40 } },
          style: {
            border: {
              top: { width: 2, style: "dashed", color: "#3B48E8" },
              bottom: { width: 1, style: "dotted", color: "#94A3B8" },
            },
          },
        },
        col_child_h: {
          id: "col_child_h",
          type: "box",
          parentId: "root",
          orderKey: "a1",
          layout: { width: "fill", height: "fill" },
        },
        row_box: {
          id: "row_box",
          type: "box",
          parentId: "root",
          orderKey: "a2",
          layout: { direction: "row", width: "fill", height: 80 },
        },
        row_child_w: {
          id: "row_child_w",
          type: "box",
          parentId: "row_box",
          orderKey: "a0",
          layout: { width: "fill", height: "fill" },
        },
        grid_box: {
          id: "grid_box",
          type: "grid",
          parentId: "root",
          orderKey: "a3",
          layout: { columns: 2, width: "fill" },
        },
        grid_child: {
          id: "grid_child",
          type: "box",
          parentId: "grid_box",
          orderKey: "a0",
          layout: { width: "fill", height: "fill" },
        },
        abs_child: {
          id: "abs_child",
          type: "box",
          parentId: "row_box",
          orderKey: "a1",
          layout: { position: "absolute", top: 0, left: 0, width: "fill", height: "fill" },
        },
      },
    });

    const { css } = emitHtmlCss(doc);
    const { jsx } = emitReactTailwind(doc);

    // Helper to extract CSS rule body for a given node id
    const cssRule = (id) => {
      const m = css.match(new RegExp(`\\.ui-n-${id} \\{([\\s\\S]*?)\\}`));
      return m ? m[1] : "";
    };
    // Helper to extract className for a given node id in JSX
    const jsxClass = (id) => {
      const m = jsx.match(new RegExp(`data-node-id="${id}"[^>]*className="([^"]*)"`));
      return m ? m[1].split(/\s+/) : [];
    };

    // Column child with width:fill -> width: 100% / w-full, NO flex: 1 1 0% / flex-1
    expect(cssRule("col_child_w")).toContain("width: 100%;");
    expect(cssRule("col_child_w")).not.toContain("flex: 1 1 0%;");
    expect(jsxClass("col_child_w")).toContain("w-full");
    expect(jsxClass("col_child_w")).not.toContain("flex-1");

    // Per-side border styles in both HTML/CSS and Tailwind
    expect(cssRule("col_child_w")).toContain("border-top: 2px dashed #3B48E8;");
    expect(cssRule("col_child_w")).toContain("border-bottom: 1px dotted #94A3B8;");
    expect(jsxClass("col_child_w")).toContain("[border-top-style:dashed]");
    expect(jsxClass("col_child_w")).toContain("[border-bottom-style:dotted]");

    // Column child with height:fill -> flex: 1 1 0% / flex-1 (vertical main axis) + width: 100% / w-full
    expect(cssRule("col_child_h")).toContain("width: 100%;");
    expect(cssRule("col_child_h")).toContain("flex: 1 1 0%;");
    expect(jsxClass("col_child_h")).toContain("w-full");
    expect(jsxClass("col_child_h")).toContain("flex-1");

    // Row child with width:fill + height:fill -> flex: 1 1 0% / flex-1 (horizontal main axis) + height: 100% / h-full
    expect(cssRule("row_child_w")).toContain("flex: 1 1 0%;");
    expect(cssRule("row_child_w")).toContain("height: 100%;");
    expect(cssRule("row_child_w")).not.toContain("width: 100%;");
    expect(jsxClass("row_child_w")).toContain("flex-1");
    expect(jsxClass("row_child_w")).toContain("h-full");
    expect(jsxClass("row_child_w")).not.toContain("w-full");

    // Grid child with width:fill + height:fill -> width: 100% + height: 100%, NO flex
    expect(cssRule("grid_child")).toContain("width: 100%;");
    expect(cssRule("grid_child")).toContain("height: 100%;");
    expect(cssRule("grid_child")).not.toContain("flex: 1 1 0%;");
    expect(jsxClass("grid_child")).toContain("w-full");
    expect(jsxClass("grid_child")).toContain("h-full");
    expect(jsxClass("grid_child")).not.toContain("flex-1");

    // Absolute child inside row -> width: 100% + height: 100%, NO flex
    expect(cssRule("abs_child")).toContain("width: 100%;");
    expect(cssRule("abs_child")).toContain("height: 100%;");
    expect(cssRule("abs_child")).not.toContain("flex: 1 1 0%;");
    expect(jsxClass("abs_child")).toContain("w-full");
    expect(jsxClass("abs_child")).toContain("h-full");
    expect(jsxClass("abs_child")).not.toContain("flex-1");

    // Generated JSX must still compile cleanly
    const transpiler = new Bun.Transpiler({ loader: "jsx" });
    expect(transpiler.transformSync(jsx)).toContain("GeneratedUi");
  });

  test("produces byte-identical HTML/CSS and React/Tailwind for equivalent maps with different key insertion orders", () => {
    const [k1, k2] = generateNKeysBetween(null, null, 2);

    const docA = makeBaseDoc({
      tokens: { "--z-color": "#111111", "--a-color": "#EEEEEE" },
      nodes: {
        root: { id: "root", type: "artboard", parentId: null, orderKey: "a0" },
        b: { id: "b", type: "text", parentId: "root", orderKey: k2, text: "Second", style: { color: "var(--z-color)", opacity: 0.9 } },
        a: { id: "a", type: "text", parentId: "root", orderKey: k1, text: "First", style: { opacity: 0.8, color: "var(--a-color)" } },
      },
    });

    const docB = makeBaseDoc({
      tokens: { "--a-color": "#EEEEEE", "--z-color": "#111111" },
      nodes: {
        a: { id: "a", type: "text", parentId: "root", orderKey: k1, text: "First", style: { color: "var(--a-color)", opacity: 0.8 } },
        root: { id: "root", type: "artboard", parentId: null, orderKey: "a0" },
        b: { id: "b", type: "text", parentId: "root", orderKey: k2, text: "Second", style: { opacity: 0.9, color: "var(--z-color)" } },
      },
    });

    for (const doc of [docA, docB]) {
      doc.tokens["--card"] = "0 4px 12px rgba(0, 0, 0, 0.15)";
      doc.nodes.icon = { id: "icon", type: "icon", parentId: "root", orderKey: "a5", props: { name: "search" } };
      doc.nodes.table = { id: "table", type: "table", parentId: "root", orderKey: "a6", props: { striped: true, rows: [["A"], ["B"]] } };
    }
    expect(emitHtmlCss(docA)).toEqual(emitHtmlCss(docB));
    expect(emitReactTailwind(docA)).toEqual(emitReactTailwind(docB));

    // Verify sibling order in emitted markup: "First" appears before "Second"
    const html = emitHtmlCss(docA).html;
    expect(html.indexOf("First")).toBeLessThan(html.indexOf("Second"));
  });

  test("end-to-end production path: component doc -> sibling allocation -> human+AI merge -> validate -> emit HTML/CSS & compile JSX", () => {
    const [kHeader, kCard1, kCard2] = generateNKeysBetween(null, null, 3);
    const base = makeBaseDoc({
      components: { comp_card: makeCardComponent() },
    });
    base.nodes.header = {
      id: "header",
      type: "text",
      parentId: "root",
      orderKey: kHeader,
      text: "Launch Dashboard",
      props: { tag: "h1" },
      commentAnchors: ["comment_header_1"],
      provenance: { lastEditedBy: "human", lamport: 1, peer: "designer" },
    };
    base.nodes.card_1 = {
      id: "card_1",
      type: "instance",
      parentId: "root",
      orderKey: kCard1,
      componentId: "comp_card",
      variant: "default",
      overrides: { title: { text: "Realtime Canvas" } },
      provenance: { lastEditedBy: "human", lamport: 1, peer: "designer" },
    };
    base.nodes.card_2 = {
      id: "card_2",
      type: "instance",
      parentId: "root",
      orderKey: kCard2,
      componentId: "comp_card",
      variant: "accent",
      overrides: { title: { text: "Enterprise SSO" } },
      provenance: { lastEditedBy: "human", lamport: 1, peer: "designer" },
    };

    // Human edits header text & locks it, and inserts a badge between header and card_1
    const humanEdit = structuredClone(base);
    humanEdit.nodes.header.text = "Plenary Launch Dashboard";
    humanEdit.nodes.header.provenance = { lastEditedBy: "human", lockedByUser: true, lamport: 2, peer: "designer" };
    humanEdit.nodes.status_badge = {
      id: "status_badge",
      type: "badge",
      parentId: "root",
      orderKey: keyBetween(kHeader, kCard1),
      text: "LIVE",
      link: "#frame=status",
      style: { fill: "var(--accent)", color: "#FFFFFF", radius: 999 },
      provenance: { lastEditedBy: "human", lamport: 2, peer: "designer" },
    };

    // AI concurrently tries to overwrite header text (should be blocked by human/lock!)
    // AND updates card_1's body override & appends a divider at the end
    const aiEdit = structuredClone(base);
    aiEdit.nodes.header.text = "AI Overwritten Title";
    aiEdit.nodes.header.provenance = { lastEditedBy: "ai", lamport: 3, peer: "copilot" };
    aiEdit.nodes.card_1.overrides.body = { text: "100k concurrent live viewers." };
    aiEdit.nodes.card_1.provenance = { lastEditedBy: "ai", lamport: 3, peer: "copilot" };
    aiEdit.nodes.footer_div = {
      id: "footer_div",
      type: "divider",
      parentId: "root",
      orderKey: keyBetween(kCard2, null),
      provenance: { lastEditedBy: "ai", lamport: 3, peer: "copilot" },
    };

    const merged = mergeUiAst(base, humanEdit, aiEdit);
    assertValidUiAst(merged);
    expect(merged).toEqual(mergeUiAst(base, aiEdit, humanEdit));

    // Verify merged sibling order
    const orderedIds = getOrderedChildren(merged.nodes, "root").map(n => n.id);
    expect(orderedIds).toEqual(["header", "status_badge", "card_1", "card_2", "footer_div"]);
    expect(merged.nodes.header.text).toBe("Plenary Launch Dashboard");
    expect(merged.nodes.header.commentAnchors).toEqual(["comment_header_1"]);

    // Emit standalone HTML/CSS
    const htmlExport = emitHtmlCss(merged, { title: "Plenary Export" });
    expect(htmlExport.document).toContain("<title>Plenary Export</title>");
    expect(htmlExport.css).toContain("--accent: #3B48E8;");
    expect(htmlExport.html).toContain("Plenary Launch Dashboard");
    expect(htmlExport.html).toContain("100k concurrent live viewers.");
    expect(htmlExport.html).toContain('href="#frame=status"');
    expect(htmlExport.html).toContain('data-node-id="card_1__card_title"');
    expect(htmlExport.document).not.toContain("<script");

    // Emit React JSX + Tailwind and compile with Bun's real JSX transpiler
    const jsxExport = emitReactTailwind(merged, { componentName: "LaunchDashboard" });
    expect(jsxExport.jsx).toContain("export function LaunchDashboard()");
    expect(jsxExport.jsx).toContain("Plenary Launch Dashboard");
    expect(jsxExport.jsx).toContain("100k concurrent live viewers.");
    const transpiler = new Bun.Transpiler({ loader: "jsx" });
    const jsCode = transpiler.transformSync(jsxExport.jsx);
    expect(jsCode).toContain("LaunchDashboard");
  });

  test("purity: UI-AST modules have no external/Node imports and no QuickJS-incompatible globals", () => {
    const files = [
      "../../packages/core/icon-registry.js",
      "../../packages/core/fractional-index.js",
      "../../packages/core/ui-ast.js",
      "../../packages/core/ui-ast-validate.js",
      "../../packages/core/ui-ast-resolve.js",
      "../../packages/core/ui-ast-merge.js",
      "../../packages/core/artboard.js",
      "../../packages/core/ui-ast-emit.js",
    ];
    for (const rel of files) {
      const path = new URL(rel, import.meta.url).pathname;
      const raw = readFileSync(path, "utf8");
      const noComments = raw.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const [, spec] of noComments.matchAll(/(?:import|export)[^"']*from\s*["']([^"']+)["']/g)) {
        expect([rel, spec].join(" ")).toMatch(/ \.\/(fractional-index|ui-ast|ui-ast-validate|ui-ast-resolve|ui-ast-merge|artboard|icon-registry)\.js$/);
      }
      // Strip string literals and check for any forbidden host global identifier or call
      const codeOnly = noComments.replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
      const forbiddenGlobals = [
        "TextDecoder",
        "TextEncoder",
        "Buffer",
        "process",
        "window",
        "document",
        "setTimeout",
        "setInterval",
        "structuredClone",
      ];
      for (const g of forbiddenGlobals) {
        // Reject any global reference (not a property access like obj.document or object literal key/shorthand)
        const re = new RegExp("(?<![.\\w])" + g + "\\b(?!\\s*[:},)])");
        const declRe = new RegExp("\\b(?:const|let|var)\\s+" + g + "\\b");
        const stripped = codeOnly.replace(declRe, "const _local");
        expect([rel, re.test(stripped) ? g : ""]).toEqual([rel, ""]);
      }
      for (const fn of ["require", "fetch"]) {
        const re = new RegExp("(?<![.\\w])" + fn + "\\s*\\(");
        expect([rel, re.test(codeOnly) ? fn : ""]).toEqual([rel, ""]);
      }
    }
  });
});

test("production resets precede higher-specificity authored rules and match React behavior", () => {
  const doc = makeBaseDoc();
  doc.nodes.save = { id: "save", type: "button", parentId: "root", orderKey: "a1",
    layout: { padding: 9 }, style: { fill: "#123", border: { width: 2, style: "solid", color: "#456" } } };
  doc.nodes.go = { id: "go", type: "button", parentId: "root", orderKey: "a2", link: "#back" };
  doc.nodes.find = { id: "find", type: "icon", parentId: "root", orderKey: "a3", props: { name: "search" } };
  doc.nodes.data = { id: "data", type: "table", parentId: "root", orderKey: "a4",
    layout: { width: { mode: "fixed", value: 180 } }, props: { rows: [["A"], ["B"]] } };
  expect(emitHtmlCss(doc).html).toMatch(/<a href="#back" role="button" [^>]*ui-button/);
  expect(emitReactTailwind(doc).jsx).toContain("no-underline");
  for (const striped of [undefined, false]) {
    doc.nodes.data.props.striped = striped;
    expect(emitHtmlCss(doc).html).not.toContain("data-striped");
    expect(emitReactTailwind(doc).jsx).not.toContain("even:bg-");
  }
  doc.nodes.data.props.striped = true;
  doc.nodes.go.style = { color: "#abc", typography: { decoration: "underline" } };
  doc.nodes.find.visible = false;
  const { css, html } = emitHtmlCss(doc);
  const { jsx } = emitReactTailwind(doc);
  let last = -1;
  for (const fragment of [
    "*, *::before, *::after { box-sizing: border-box; }",
    'html, body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif; line-height: 1.4; -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale;',
    '.ui-artboard { font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif; line-height: 1.4;',
    "p, h1, h2, h3, h4, h5, h6, hr { margin: 0; }",
    "button, input, textarea, select { font: inherit; color: inherit; margin: 0; }",
    "button.ui-button { border: none; background: transparent; padding: 0; appearance: none; cursor: pointer; }",
    "a.ui-button, .ui-link { color: inherit; text-decoration: none; }",
    "svg.ui-icon { display: block; flex-shrink: 0; }",
    "table.ui-table { border-collapse: collapse; width: 100%; }",
    "table.ui-table th, table.ui-table td { padding: 8px 12px; text-align: left; }",
    'table.ui-table[data-striped="true"] tbody tr:nth-child(even) { background: rgba(127,127,127,0.06); }',
    ".ui-node.ui-n-root {",
  ]) {
    expect(css.indexOf(fragment)).toBeGreaterThan(last);
    last = css.indexOf(fragment);
  }
  const rule = id => css.split(".ui-node.ui-n-" + id + " {")[1].split("}")[0];
  expect(rule("save")).toContain("padding: 9px;");
  expect(rule("save")).toContain("background: #123;");
  expect(rule("save")).toContain("border: 2px solid #456;");
  expect(rule("go")).toContain("color: #abc;");
  expect(rule("go")).toContain("text-decoration: underline;");
  expect(rule("data")).toContain("width: 180px;");
  expect(rule("find")).toContain("display: none;");
  expect(html).toMatch(/<table [^>]*data-striped="true"/);
  expect(jsx.split("even:bg-[rgba(127,127,127,0.06)]")).toHaveLength(3);
  expect(jsx).toContain("underline");
  expect(jsx).not.toContain("no-underline");
  expect(jsx).toMatch(/<svg [^>]*className="hidden shrink-0"/);
});

test("named icon catalog and path precedence in both emitters", () => {
  expect(Object.keys(ICONS)).toHaveLength(76);
  for (const d of Object.values(ICONS)) expect(isValidSvgPath(d)).toBe(true);
  const doc = makeBaseDoc();
  doc.nodes.i = { id: "i", type: "icon", parentId: "root", orderKey: "a1", props: { name: "search" } };
  for (const d of [ICONS.search, "M1 1", "M2 2"]) {
    if (d === "M1 1") doc.nodes.i.props.path = d;
    if (d === "M2 2") doc.nodes.i.props.paths = [d];
    const { html } = emitHtmlCss(doc);
    const { jsx } = emitReactTailwind(doc);
    for (const output of [html, jsx]) expect(output).toContain('<path d="' + d + '"');
    expect(html).toContain('stroke-linecap="round" stroke-linejoin="round"');
    expect(jsx).toContain('strokeLinecap="round" strokeLinejoin="round"');
    expect(jsx).toContain("block shrink-0");
  }
  for (const name of ["missing", "constructor", "__proto__", 42, null]) {
    doc.nodes.i.props.name = name;
    expect(validateUiAst(doc).ok).toBe(false);
  }
});

test("shadow lists preserve functional colors and reject malformed or unsafe tokens", () => {
  const card = "0 4px 12px rgba(0, 0, 0, 0.15)";
  expect(isValidCssShadow(card + ", inset -1px 0 2px -1px var(--ink, #fff), 0 0 hsla(20, 30%, 40%, .5)")).toBe(true);
  const doc = makeBaseDoc({ tokens: { "--card": card } });
  assertValidUiAst(doc);
  for (const { css } of [emitHtmlCss(doc), emitReactTailwind(doc)]) {
    expect(css).toContain(":root {");
    expect(css).toContain("--card: " + card + ";");
  }
  for (const bad of ["0 #fff", "0 0", "0 0 -1px #fff", "0 0 0 0 0 #fff", "0 0 #fff,", "0 0 rgb(0,0,0", 1]) {
    expect(isValidCssShadow(bad)).toBe(false);
  }
  for (const suffix of ["url(x)", ";", "expression(x)", "@import", "javascript:", "{", "}", "<", ">", "\\", "\n"]) {
    expect(isValidCssShadow(card + suffix)).toBe(false);
    expect(() => validateToken("--card", card + suffix)).toThrow();
  }
});

test("UI-AST facade exposes exactly the supported runtime API", () => {
  expect(Object.keys(api).sort()).toEqual([
    "ALLOWED_CONTAINER_TAGS",
    "ALLOWED_INPUT_TYPES",
    "ALLOWED_TEXT_TAGS",
    "CONTAINER_NODE_TYPES",
    "MAX_TREE_DEPTH",
    "NODE_TYPES",
    "PRIMITIVE_TYPES",
    "UI_AST_SCHEMA",
    "assertValidUiAst",
    "buildChildrenMap",
    "canonicalJson",
    "createComponentFromNode",
    "deleteComponentVariant",
    "detachInstance",
    "getOrderedChildren",
    "instantiateComponent",
    "isContainerNodeType",
    "isIconName",
    "isNodeLocked",
    "isValidCssColor",
    "isValidCssFill",
    "isValidCssLength",
    "isValidCssShadow",
    "isValidImageSrc",
    "isValidLink",
    "isValidSvgPath",
    "isValidTokenName",
    "mergeNodePatch",
    "mergePatchObject",
    "mergeUiAst",
    "nodeEditedFromBase",
    "resolveUiAst",
    "upsertComponentVariant",
    "validateUiAst",
  ]);
});

test("container types are frozen and match only the six container strings", () => {
  const types = ["artboard", "box", "grid", "button", "badge", "table"];
  expect(Object.isFrozen(api.CONTAINER_NODE_TYPES)).toBe(true);
  expect(api.CONTAINER_NODE_TYPES).toEqual(types);
  for (const type of [...api.NODE_TYPES, "other", null, ["box"]]) {
    expect(api.isContainerNodeType(type)).toBe(types.includes(type));
  }
});

test("locks include ancestors and stop at missing nodes or cycles", () => {
  const ast = makeBaseDoc();
  ast.nodes.child = { ...ast.nodes.root, id: "child", parentId: "root" };
  expect(api.isNodeLocked(undefined, "child")).toBe(false);
  expect(api.isNodeLocked(ast, "missing")).toBe(false);
  expect(api.isNodeLocked(ast, "child")).toBe(false);
  ast.nodes.root.parentId = "child";
  expect(api.isNodeLocked(ast, "child")).toBe(false);
  ast.nodes.root.provenance = { lockedByUser: true };
  expect(api.isNodeLocked(ast, "root")).toBe(true);
  expect(api.isNodeLocked(ast, "child")).toBe(true);
});

test("node patches merge nested objects, replace scalar fields and leave inputs intact", () => {
  const node = { ...makeBaseDoc().nodes.root, text: "before", visible: true, link: "#back",
    style: { typography: { fontSize: 12 } }, layout: { padding: { top: 2 } }, props: { a: 1 } };
  const patch = { text: "", visible: false, link: "#frame=x",
    style: { typography: { fontWeight: 600 } }, layout: { padding: { left: 3 } }, props: { b: 2 } };
  const before = structuredClone([node, patch]);
  expect(api.mergeNodePatch(node, patch)).toEqual({ ...node, ...patch,
    style: { typography: { fontSize: 12, fontWeight: 600 } }, layout: { padding: { top: 2, left: 3 } },
    props: { a: 1, b: 2 } });
  expect(api.mergeNodePatch(node, Object.fromEntries(Object.keys(patch).map(k => [k, undefined])))).toEqual(node);
  expect([node, patch]).toEqual(before);
});
