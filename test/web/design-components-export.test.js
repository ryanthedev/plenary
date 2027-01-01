// Slice D: Components/Variants/Detach, + Add Node bar (all 8 types), and Code Export.
import { describe, test, expect, afterAll } from "bun:test";
import {
  ADD_NODE_TYPES,
  buildDefaultNode,
  resolveInsertTarget,
  exportArtboardCode,
  createDesignInspector,
} from "../../web/adapters/dom/design-inspector.js";
import { createUiArtboard, createAstWriter } from "../../web/adapters/dom/artboard-edit.js";
import { decodeAst } from "../../web/adapters/dom/artboard-blob.js";
import { designTokens } from "../../web/adapters/dom/artboard-overlay.js";
import { assertValidUiAst, getOrderedChildren } from "../../packages/core/ui-ast.js";
import { emitHtmlCss, emitReactTailwind } from "../../packages/core/ui-ast-emit.js";
import { artboardOf } from "../../packages/core/artboard.js";
import { makeElement } from "../../packages/core/model.js";
import { localRoom } from "../../web/adapters/transport/local.js";
import { createSession } from "../../web/core/session.js";
import { installPage as install, restoreGlobals } from "./stub-page.js";

let page;
const installPage = () => (page = install());
afterAll(restoreGlobals);

const USERS = { "t-a": { user: "alice", role: "owner" } };

function makeComponentAst() {
  return {
    schema: "ui-ast-v1",
    rootId: "root",
    width: 390,
    height: 640,
    components: {
      cta: {
        id: "cta",
        name: "CTA Button",
        rootId: "c-root",
        nodes: {
          "c-root": { id: "c-root", type: "box", parentId: null, orderKey: "a0", style: { fill: "#3B48E8", radius: 8 } },
          "c-label": { id: "c-label", type: "text", name: "Label", parentId: "c-root", orderKey: "a0", text: "Get started" },
        },
        variants: {
          primary: { "c-root": { style: { fill: "#3B48E8" } } },
          ghost: { "c-root": { style: { fill: "transparent" } } },
        },
      },
    },
    nodes: {
      root: { id: "root", type: "artboard", name: "Landing", parentId: null, orderKey: "a0", layout: { display: "flex", direction: "column", gap: 12 } },
      inst: { id: "inst", type: "instance", name: "Primary CTA", parentId: "root", orderKey: "a0", componentId: "cta", variant: "primary" },
      box1: { id: "box1", type: "box", name: "Container", parentId: "root", orderKey: "a1", layout: { display: "flex", direction: "column" } },
      leaf1: { id: "leaf1", type: "text", name: "Leaf", parentId: "box1", orderKey: "a0", text: "Hello" },
    },
  };
}

function makeHarness() {
  installPage();
  const net = localRoom({ board: "b-slice-d", users: USERS, clock: true });
  const blobs = new Map();
  const toasts = [];
  const S = createSession({
    join: () => net.join(),
    token: "t-a",
    board: "b-slice-d",
    client: "alice-1",
    user: "alice",
    clock: net.clock,
  });
  S.uploadBlob = async (hash, bytes) => { blobs.set(hash, new Uint8Array(bytes)); return true; };
  S.fetchAstBytes = async hash => { const b = blobs.get(hash); if (!b) throw new Error("missing"); return b; };
  net.settle();

  const astCache = new Map();
  let nodeSel = null;
  const host = page.doc.createElement("aside");
  page.doc.body.append(host);
  const writeAst = createAstWriter(S, () => {});
  const getAst = id => {
    const ptr = artboardOf(S.eds.board.doc.get(id));
    return ptr ? astCache.get(ptr.astSha256) ?? null : null;
  };
  const getAstHash = id => artboardOf(S.eds.board.doc.get(id))?.astSha256 ?? null;

  const inspector = createDesignInspector({
    session: S,
    getAst,
    getAstHash,
    getNodeSelection: () => nodeSel,
    setNodeSelection: next => { nodeSel = next; },
    writeAst,
    onChange: () => inspector.render(host),
    toast: msg => toasts.push(msg),
  });

  const syncAst = async id => {
    const ptr = artboardOf(S.eds.board.doc.get(id));
    if (ptr && blobs.has(ptr.astSha256)) {
      astCache.set(ptr.astSha256, await decodeAst(ptr.astSha256, blobs.get(ptr.astSha256)));
    }
  };
  const render = () => inspector.render(host);
  return { net, S, blobs, astCache, host, inspector, syncAst, render, toasts, getNodeSel: () => nodeSel, setNodeSel: v => { nodeSel = v; } };
}

const find = (root, pred) => root.all().find(pred);
/** Let a write finish: a fixed wait, then behind whatever hashing it still has queued (slow on a busy machine). */
const tick = async () => {
  await new Promise(r => setTimeout(r, 20));
  for (let i = 0; i < 4; i++) { await crypto.subtle.digest("SHA-256", new Uint8Array(1)); await new Promise(r => setTimeout(r, 1)); }
};

describe("D1: Component instance badge, variant selector, overrides, and Detach + undo", () => {
  test("instance node shows badge, variant selector, overrides, detach (and undo restores instance); non-instance shows none", async () => {
    const h = makeHarness();
    const ab = await createUiArtboard(h.S, { title: "Landing", ast: makeComponentAst() });
    h.net.settle();
    await h.syncAst(ab.id);

    // Non-instance node ("box1") shows NO component section
    h.setNodeSel({ el: h.S.eds.board.doc.get(ab.id), ast: h.astCache.get(ab.hash), hash: ab.hash, row: { nodeId: "box1" } });
    h.render();
    expect(find(h.host, e => Boolean(e.attrs?.["data-insp-component"]))).toBeUndefined();

    // Instance node ("inst") shows badge, variant selector, override fields, and Detach button
    h.setNodeSel({ el: h.S.eds.board.doc.get(ab.id), ast: h.astCache.get(ab.hash), hash: ab.hash, row: { nodeId: "inst" } });
    h.render();
    expect(find(h.host, e => e.attrs?.["data-insp-component-badge"] === "1")?.textContent).toContain("CTA Button");

    // Change variant to "ghost"
    const varSel = find(h.host, e => e.attrs?.["data-insp-variant"] === "1");
    expect(varSel).toBeDefined();
    varSel.value = "ghost";
    varSel.fire("change", { target: varSel });
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    expect(h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256).nodes.inst.variant).toBe("ghost");

    // Set text override on c-label
    h.render();
    const ovText = find(h.host, e => e.attrs?.["data-insp-override-text"] === "c-label");
    expect(ovText).toBeDefined();
    ovText.value = "Sign up now";
    ovText.fire("change", { target: ovText });
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    expect(h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256).nodes.inst.overrides["c-label"].text).toBe("Sign up now");

    // Detach instance -> keeps resolved content as a box with text child, and ONE undo restores the instance!
    h.render();
    find(h.host, e => e.attrs?.["data-insp-detach"] === "1").click();
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    const afterDetach = h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256);
    expect(afterDetach.nodes.inst.type).toBe("box");
    const detachedKids = getOrderedChildren(afterDetach.nodes, "inst");
    expect(detachedKids.some(k => k.text === "Sign up now")).toBe(true);

    // One undo restores the instance!
    h.S.act("board", ed => ed.undo());
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    const afterUndo = h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256);
    expect(afterUndo.nodes.inst.type).toBe("instance");
  });
});

describe("D2: + Add Node quick-insert bar", () => {
  test("all 12 node types insert valid AST nodes into selected container or after selected leaf and become selection", async () => {
    const h = makeHarness();
    const ab = await createUiArtboard(h.S, { title: "Landing", ast: makeComponentAst() });
    h.net.settle();
    await h.syncAst(ab.id);

    expect(ADD_NODE_TYPES.map(t => t.type)).toEqual([
      "box", "text", "button", "input", "select", "progress", "slider", "switch", "badge", "icon", "image", "divider",
    ]);

    // Verify resolveInsertTarget: container -> inside container; leaf -> after leaf in parent
    const ast0 = h.astCache.get(ab.hash);
    expect(resolveInsertTarget(ast0, "box1")).toEqual({ parentId: "box1", index: 1 });
    expect(resolveInsertTarget(ast0, "leaf1")).toEqual({ parentId: "box1", index: 1 });

    // Click each of the 8 + Add Node buttons with box1 selected
    for (const { type } of ADD_NODE_TYPES) {
      const curHash = artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256;
      const curAst = h.astCache.get(curHash);
      h.setNodeSel({ el: h.S.eds.board.doc.get(ab.id), ast: curAst, hash: curHash, row: { nodeId: "box1" } });
      h.render();
      const btn = find(h.host, e => e.attrs?.["data-add-node"] === type);
      expect(btn).toBeDefined();
      btn.click();
      await tick();
      h.net.settle();
      await h.syncAst(ab.id);
      const nextHash = artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256;
      const nextAst = h.astCache.get(nextHash);
      expect(() => assertValidUiAst(nextAst)).not.toThrow();
      const selectedId = h.getNodeSel()?.row?.nodeId;
      expect(selectedId).toBeTruthy();
      expect(nextAst.nodes[selectedId]?.type).toBe(type);
      expect(nextAst.nodes[selectedId]?.parentId).toBe("box1");
    }
  });
});

describe("D3: Code Export (React + Tailwind, HTML + CSS, Download JSX)", () => {
  test("output equals direct emitter call with designTokens-filtered board tokens; hidden for native; clipboard error shows error", async () => {
    const h = makeHarness();
    const rawTokens = { "--color-brand": "#3B48E8", designMd: "# notes", "bad-key": "ignored" };
    h.S.act("board", ed => ed.setAppState({ tokens: rawTokens }), { settings: true });
    const ab = await createUiArtboard(h.S, { title: "Landing", ast: makeComponentAst() });
    h.net.settle();
    await h.syncAst(ab.id);
    const ast = h.astCache.get(ab.hash);

    // Verify exact equality with direct emitter calls
    const filtered = designTokens(rawTokens);
    const expectedReact = emitReactTailwind(ast, { tokens: filtered, componentName: "Landing" });
    const expectedReactStr = typeof expectedReact === "string" ? expectedReact : expectedReact.jsx;
    expect(expectedReactStr).toContain("export function Landing");
    expect(exportArtboardCode(ast, rawTokens, "react", { componentName: "Landing" })).toBe(expectedReactStr);

    const expectedHtml = emitHtmlCss(ast, { tokens: filtered, title: "Landing" });
    const expectedHtmlStr = typeof expectedHtml === "string" ? expectedHtml : `<style>\n${expectedHtml.css}\n</style>\n${expectedHtml.html}`;
    expect(expectedHtmlStr).toContain("<style>");
    expect(exportArtboardCode(ast, rawTokens, "html", { title: "Landing" })).toBe(expectedHtmlStr);

    // Clipboard failure shows error, never success toast
    const savedNav = globalThis.navigator;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { writeText: async () => { throw new Error("denied"); } } },
    });
    try {
      h.S.eds.board.select([ab.id]);
      h.setNodeSel(null);
      h.render();
      expect(find(h.host, e => e.attrs?.["data-insp-code-export"] === "1")).toBeDefined();
      find(h.host, e => e.attrs?.["data-export-react"] === "1").click();
      await tick();
      expect(find(h.host, e => e.attrs?.["data-insp-error"] === "export")?.textContent).toContain("denied");
      expect(h.toasts.some(t => t.startsWith("Copied"))).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: savedNav });
    }

    // Native-only selection hides Code Export panel
    let rectId;
    h.S.act("board", ed => {
      const r = makeElement("rectangle", { x: 0, y: 0, width: 100, height: 60, customData: { style: {} } });
      ed.transact(tx => tx.add(r));
      ed.select([r.id]);
      rectId = r.id;
    });
    h.net.settle();
    h.render();
    expect(find(h.host, e => e.attrs?.["data-insp-code-export"] === "1")).toBeUndefined();
  });
});
