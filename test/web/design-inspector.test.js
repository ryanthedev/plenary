// Slice C: Right Floating Numeric Design Inspector + Color Picker Token Swatch Tab.
import { describe, test, expect, afterAll } from "bun:test";
import {
  createDesignInspector,
  parseNumericField,
  validateInspectorLink,
  hexWithOpacityToRgba,
} from "../../web/adapters/dom/design-inspector.js";
import { createColorPicker } from "../../web/adapters/dom/color-picker.js";
import { createUiArtboard, createAstWriter, toggleNodeLock } from "../../web/adapters/dom/artboard-edit.js";
import { decodeAst } from "../../web/adapters/dom/artboard-blob.js";
import { artboardOf } from "../../packages/core/artboard.js";
import { linearFill, radiiOf, shadowsOf } from "../../packages/core/style.js";
import { makeElement } from "../../packages/core/model.js";
import { localRoom } from "../../web/adapters/transport/local.js";
import { createSession } from "../../web/core/session.js";
import { installPage as install, restoreGlobals } from "./stub-page.js";

let page;
const installPage = () => (page = install());
afterAll(restoreGlobals);

const USERS = { "t-a": { user: "alice", role: "owner" } };

function makeHarness() {
  installPage();
  const net = localRoom({ board: "b-insp", users: USERS, clock: true });
  const blobs = new Map();
  const S = createSession({
    join: () => net.join(),
    token: "t-a",
    board: "b-insp",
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
  });

  const syncAst = async id => {
    const ptr = artboardOf(S.eds.board.doc.get(id));
    if (ptr && blobs.has(ptr.astSha256)) {
      astCache.set(ptr.astSha256, await decodeAst(ptr.astSha256, blobs.get(ptr.astSha256)));
    }
  };
  const render = () => inspector.render(host);
  return { net, S, blobs, astCache, host, inspector, writeAst, syncAst, render, setNodeSel: v => { nodeSel = v; } };
}

const find = (root, pred) => root.all().find(pred);
const findAll = (root, pred) => root.all().filter(pred);
/** Let a write finish: a fixed wait, then behind whatever hashing it still has queued (slow on a busy machine). */
const tick = async () => {
  await new Promise(r => setTimeout(r, 15));
  for (let i = 0; i < 4; i++) { await crypto.subtle.digest("SHA-256", new Uint8Array(1)); await new Promise(r => setTimeout(r, 1)); }
};

describe("C1 & C2: Write paths, validation, locked targets, geometry & layout", () => {
  test("native frame edits commit in one undo step, locked disables fields, invalid numbers revert with inline error, and Grid is absent", () => {
    const h = makeHarness();
    let frameId;
    h.S.act("board", ed => {
      const f = makeElement("frame", { name: "Card", x: 10, y: 20, width: 300, height: 200, customData: { frame: { clipsContent: true } } });
      ed.transact(tx => tx.add(f));
      ed.select([f.id]);
      frameId = f.id;
    });
    h.net.settle();
    h.render();

    // Native frames do NOT show Grid display option
    expect(find(h.host, e => e.attrs?.["data-insp-display"] === "grid")).toBeUndefined();
    expect(find(h.host, e => e.attrs?.["data-insp-display"] === "flex")).toBeDefined();
    // Native frames DO show Rotation
    expect(find(h.host, e => e.attrs?.["data-insp-input"] === "rotation")).toBeDefined();

    // Invalid number reverts with inline error and writes nothing
    const revBefore = h.S.eds.board.doc.rev;
    const xInput = find(h.host, e => e.attrs?.["data-insp-input"] === "x");
    xInput.value = "not-a-number";
    xInput.fire("change", { target: xInput });
    expect(h.S.eds.board.doc.rev).toBe(revBefore);
    expect(find(h.host, e => e.attrs?.["data-insp-error"] === "x")).toBeDefined();
    expect(parseNumericField("abc").ok).toBe(false);

    // Valid X edit -> one undo step
    const xInput2 = find(h.host, e => e.attrs?.["data-insp-input"] === "x");
    xInput2.value = "120";
    xInput2.fire("change", { target: xInput2 });
    h.net.settle();
    expect(h.S.eds.board.doc.get(frameId).x).toBe(120);
    h.S.act("board", ed => ed.undo());
    h.net.settle();
    expect(h.S.eds.board.doc.get(frameId).x).toBe(10);

    // Enable Flex auto-layout & edit padding/gap/clipsContent
    h.render();
    find(h.host, e => e.attrs?.["data-insp-display"] === "flex").click();
    h.net.settle();
    h.render();
    const gapInput = find(h.host, e => e.attrs?.["data-insp-input"] === "gap");
    gapInput.value = "16";
    gapInput.fire("change", { target: gapInput });
    const padT = find(h.host, e => e.attrs?.["data-insp-input"] === "pad-T");
    padT.value = "24";
    padT.fire("change", { target: padT });
    h.net.settle();
    const fAfter = h.S.eds.board.doc.get(frameId);
    expect(fAfter.customData.autoLayout.dir).toBe("row");
    expect(fAfter.customData.autoLayout.gap).toBe(16);
    expect(fAfter.customData.autoLayout.pad[0]).toBe(24);
    expect(fAfter.customData.frame.clipsContent).toBe(true);

    // Toggle Clips Content off
    find(h.host, e => e.attrs?.["data-insp-toggle"] === "clips").click();
    h.net.settle();
    expect(h.S.eds.board.doc.get(frameId).customData.frame.clipsContent).toBe(false);

    // Locked target disables fields
    h.S.act("board", ed => ed.transact(tx => { tx.get(frameId).locked = true; }));
    h.net.settle();
    h.render();
    expect(find(h.host, e => e.attrs?.["data-insp-locked"] === "1")).toBeDefined();
    expect(find(h.host, e => e.attrs?.["data-insp-input"] === "x").disabled).toBe(true);
  });

  test("C2: moving a native frame via X/Y moves its children together in one undo step", () => {
    const h = makeHarness();
    let frameId, childId;
    h.S.act("board", ed => {
      const f = makeElement("frame", { name: "Card", x: 100, y: 100, width: 300, height: 200, customData: { frame: { clipsContent: true } } });
      const c = makeElement("rectangle", { x: 120, y: 130, width: 80, height: 40, frameId: f.id });
      ed.transact(tx => { tx.add(f); tx.add(c); });
      ed.select([f.id]);
      frameId = f.id;
      childId = c.id;
    });
    h.net.settle();
    h.render();

    const xInput = find(h.host, e => e.attrs?.["data-insp-input"] === "x");
    xInput.value = "250";
    xInput.fire("change", { target: xInput });
    h.net.settle();
    expect(h.S.eds.board.doc.get(frameId).x).toBe(250);
    expect(h.S.eds.board.doc.get(childId).x).toBe(270);

    h.render();
    const yInput = find(h.host, e => e.attrs?.["data-insp-input"] === "y");
    yInput.value = "180";
    yInput.fire("change", { target: yInput });
    h.net.settle();
    expect(h.S.eds.board.doc.get(frameId).y).toBe(180);
    expect(h.S.eds.board.doc.get(childId).y).toBe(210);

    // One undo reverts the Y move for BOTH the frame and its child
    h.S.act("board", ed => ed.undo());
    h.net.settle();
    expect(h.S.eds.board.doc.get(frameId).y).toBe(100);
    expect(h.S.eds.board.doc.get(childId).y).toBe(130);
    expect(h.S.eds.board.doc.get(frameId).x).toBe(250);
    expect(h.S.eds.board.doc.get(childId).x).toBe(270);
  });

  test("C1: sequential edits to radii, padding, and borders without re-render preserve sibling values", () => {
    const h = makeHarness();
    let frameId;
    h.S.act("board", ed => {
      const f = makeElement("frame", {
        name: "Auto",
        x: 0, y: 0, width: 320, height: 200,
        customData: { autoLayout: { dir: "row", gap: 8, pad: [0, 0, 0, 0], align: "start", justify: "start" }, style: {} },
      });
      ed.transact(tx => tx.add(f));
      ed.select([f.id]);
      frameId = f.id;
    });
    h.net.settle();
    h.render();

    // Edit pad-T then pad-R WITHOUT re-rendering between them
    const padT = find(h.host, e => e.attrs?.["data-insp-input"] === "pad-T");
    const padR = find(h.host, e => e.attrs?.["data-insp-input"] === "pad-R");
    padT.value = "10";
    padT.fire("change", { target: padT });
    padR.value = "20";
    padR.fire("change", { target: padR });

    // Edit rad-TL then rad-TR WITHOUT re-rendering
    const radTL = find(h.host, e => e.attrs?.["data-insp-input"] === "rad-TL");
    const radTR = find(h.host, e => e.attrs?.["data-insp-input"] === "rad-TR");
    radTL.value = "12";
    radTL.fire("change", { target: radTL });
    radTR.value = "24";
    radTR.fire("change", { target: radTR });

    // Edit bw-T then bw-B WITHOUT re-rendering
    const bwT = find(h.host, e => e.attrs?.["data-insp-input"] === "bw-T");
    const bwB = find(h.host, e => e.attrs?.["data-insp-input"] === "bw-B");
    bwT.value = "2";
    bwT.fire("change", { target: bwT });
    bwB.value = "4";
    bwB.fire("change", { target: bwB });
    h.net.settle();

    const el = h.S.eds.board.doc.get(frameId);
    expect(el.customData.autoLayout.pad).toEqual([10, 20, 0, 0]);
    expect(el.customData.style.radii).toEqual([12, 24, 0, 0]);
    expect(el.customData.style.borders.top.width).toBe(2);
    expect(el.customData.style.borders.bottom.width).toBe(4);
  });

  test("artboard inner node shows Grid, Absolute Breakout, omits Rotation, and writes through createAstWriter", async () => {
    const h = makeHarness();
    const ab = await createUiArtboard(h.S, { title: "Screen" });
    h.net.settle();
    await h.syncAst(ab.id);
    const ast = h.astCache.get(ab.hash);
    h.setNodeSel({ el: h.S.eds.board.doc.get(ab.id), ast, hash: ab.hash, row: { nodeId: "card" } });
    h.render();

    // Artboard inner node shows Grid and omits Rotation (Known Gap)
    expect(find(h.host, e => e.attrs?.["data-insp-display"] === "grid")).toBeDefined();
    expect(find(h.host, e => e.attrs?.["data-insp-input"] === "rotation")).toBeUndefined();

    // Toggle Absolute Breakout -> writes layout.position = "absolute"
    find(h.host, e => e.attrs?.["data-insp-toggle"] === "absolute").click();
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    const ast2 = h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256);
    expect(ast2.nodes.card.layout.position).toBe("absolute");

    // Switch to Grid display
    h.render();
    find(h.host, e => e.attrs?.["data-insp-display"] === "grid").click();
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    const ast3 = h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256);
    expect(ast3.nodes.card.layout.display).toBe("grid");

    // Lock the node -> inspector shows locked badge & disabled fields
    await h.writeAst({ id: ab.id, base: ast3, hash: artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256, nodeId: "card" },
      (b, p) => toggleNodeLock(b, "card", p));
    h.net.settle();
    await h.syncAst(ab.id);
    h.render();
    expect(find(h.host, e => e.attrs?.["data-insp-locked"] === "1")).toBeDefined();
    expect(find(h.host, e => e.attrs?.["data-insp-input"] === "gap").disabled).toBe(true);
  });
});

describe("C3 & C4: Style shapes (native + artboard) and color-picker Tokens tab", () => {
  test("native element stores gradient, per-corner radii, per-side borders, and shadows readable by packages/core/style.js", () => {
    const h = makeHarness();
    let id;
    h.S.act("board", ed => {
      const r = makeElement("rectangle", { x: 0, y: 0, width: 160, height: 100, customData: { style: {} } });
      ed.transact(tx => tx.add(r));
      ed.select([r.id]);
      id = r.id;
    });
    h.net.settle();
    h.render();

    // Switch fill to linear gradient
    find(h.host, e => e.attrs?.["data-insp-fill-mode"] === "gradient").click();
    h.net.settle();
    const el1 = h.S.eds.board.doc.get(id);
    expect(linearFill(el1)).not.toBeNull();
    expect(el1.customData.style.fill.type).toBe("linear");

    // Per-corner radius TL = 16
    h.render();
    const tl = find(h.host, e => e.attrs?.["data-insp-input"] === "rad-TL");
    tl.value = "16";
    tl.fire("change", { target: tl });
    h.net.settle();
    expect(radiiOf(h.S.eds.board.doc.get(id), { w: 160, h: 100 })[0]).toBe(16);

    // Per-side border top = 2
    const bwT = find(h.host, e => e.attrs?.["data-insp-input"] === "bw-T");
    bwT.value = "2";
    bwT.fire("change", { target: bwT });
    h.net.settle();
    expect(h.S.eds.board.doc.get(id).customData.style.borders.top.width).toBe(2);

    // Elevation shadow preset Medium
    find(h.host, e => e.attrs?.["data-insp-shadow-preset"] === "md").click();
    h.net.settle();
    expect(shadowsOf(h.S.eds.board.doc.get(id))).toHaveLength(1);
    expect(shadowsOf(h.S.eds.board.doc.get(id))[0].blur).toBe(16);
  });

  test("artboard node stores ui-ast-v1 gradient, radius, borders, shadows, and binds var(--token) via color-picker Tokens tab", async () => {
    const h = makeHarness();
    h.S.act("board", ed => ed.setAppState({ tokens: { "--color-brand": "#3B48E8" } }), { settings: true });
    const ab = await createUiArtboard(h.S, { title: "Card" });
    h.net.settle();
    await h.syncAst(ab.id);
    h.setNodeSel({ el: h.S.eds.board.doc.get(ab.id), ast: h.astCache.get(ab.hash), hash: ab.hash, row: { nodeId: "card" } });
    h.render();

    // Open Fill color picker, switch to Tokens tab, pick --color-brand -> stores var(--color-brand)
    find(h.host, e => e.attrs?.["data-insp-color"] === "fill").click();
    const tokTab = find(h.host, e => e.attrs?.["data-cp-tab"] === "tokens");
    expect(tokTab).toBeDefined();
    tokTab.click();
    const tokChip = find(h.host, e => e.attrs?.["data-cp-token"] === "--color-brand");
    expect(tokChip).toBeDefined();
    tokChip.click();
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    const ast2 = h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256);
    expect(ast2.nodes.card.style.fill).toBe("var(--color-brand)");

    // Radius TL = 20 then TR = 12 without re-render -> both preserved (C1)
    h.render();
    const tl = find(h.host, e => e.attrs?.["data-insp-input"] === "rad-TL");
    const tr = find(h.host, e => e.attrs?.["data-insp-input"] === "rad-TR");
    tl.value = "20";
    tl.fire("change", { target: tl });
    tr.value = "12";
    tr.fire("change", { target: tr });
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    const ast3 = h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256);
    expect(ast3.nodes.card.style.radius.topLeft).toBe(20);
    expect(ast3.nodes.card.style.radius.topRight).toBe(12);

    // Elevation shadow preset preserves opacity as rgba(...) (C3)
    expect(hexWithOpacityToRgba("#18181b", 0.16)).toBe("rgba(24, 24, 27, 0.16)");
    h.render();
    find(h.host, e => e.attrs?.["data-insp-shadow-preset"] === "md").click();
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    const ast4 = h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256);
    expect(ast4.nodes.card.style.shadows).toHaveLength(1);
    expect(ast4.nodes.card.style.shadows[0].color).toBe("rgba(24, 24, 27, 0.16)");
    expect(ast4.nodes.card.style.shadows[0].blur).toBe(16);
  });

  test("C1 & C3: sequential settled artboard edits to radii, shadows, and padding without re-render preserve prior edits", async () => {
    const h = makeHarness();
    const ab = await createUiArtboard(h.S, { title: "Card" });
    h.net.settle();
    await h.syncAst(ab.id);
    h.setNodeSel({ el: h.S.eds.board.doc.get(ab.id), ast: h.astCache.get(ab.hash), hash: ab.hash, row: { nodeId: "card" } });

    // Apply a shadow preset first so shadow inputs are rendered, then render once and do NOT re-render between edits
    h.render();
    find(h.host, e => e.attrs?.["data-insp-shadow-preset"] === "md").click();
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    h.render();

    // Grab inputs from a single render (simulating focus staying inside inspector so chrome rebuild skips it)
    const tl = find(h.host, e => e.attrs?.["data-insp-input"] === "rad-TL");
    const tr = find(h.host, e => e.attrs?.["data-insp-input"] === "rad-TR");
    const br = find(h.host, e => e.attrs?.["data-insp-input"] === "rad-BR");
    const shX = find(h.host, e => e.attrs?.["data-insp-input"] === "sh-x");
    const shY = find(h.host, e => e.attrs?.["data-insp-input"] === "sh-y");
    const shB = find(h.host, e => e.attrs?.["data-insp-input"] === "sh-b");
    const padT = find(h.host, e => e.attrs?.["data-insp-input"] === "pad-T");
    const padR = find(h.host, e => e.attrs?.["data-insp-input"] === "pad-R");

    // 1. Commit rad-TL, let the write COMPLETELY finish & settle (queue empties), WITHOUT syncing astCache or re-rendering
    tl.value = "20";
    tl.fire("change", { target: tl });
    await tick();
    h.net.settle();

    // 2. Commit rad-TR (still un-synced astCache, queue is empty -> tests createAstWriter rebase on own recent commit)
    tr.value = "14";
    tr.fire("change", { target: tr });
    await tick();
    h.net.settle();

    // 3. Sync astCache (but still do NOT re-render inspector DOM), then commit rad-BR -> tests commitArtboard fresh-AST lookup
    await h.syncAst(ab.id);
    br.value = "8";
    br.fire("change", { target: br });
    await tick();
    h.net.settle();

    // 4. Sequential settled shadow edits (sh-x, settle, sh-y, settle, sh-b, settle) without re-rendering
    shX.value = "4";
    shX.fire("change", { target: shX });
    await tick();
    h.net.settle();

    shY.value = "10";
    shY.fire("change", { target: shY });
    await tick();
    h.net.settle();

    shB.value = "24";
    shB.fire("change", { target: shB });
    await tick();
    h.net.settle();

    // 5. Sequential settled padding edits (pad-T, settle, pad-R, settle) without re-rendering
    padT.value = "32";
    padT.fire("change", { target: padT });
    await tick();
    h.net.settle();

    padR.value = "18";
    padR.fire("change", { target: padR });
    await tick();
    h.net.settle();

    await h.syncAst(ab.id);
    const finalAst = h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256);
    expect(finalAst.nodes.card.style.radius).toEqual({ topLeft: 20, topRight: 14, bottomRight: 8, bottomLeft: 12 });
    expect(finalAst.nodes.card.style.shadows).toEqual([{ x: 4, y: 10, blur: 24, spread: 0, color: "rgba(24, 24, 27, 0.16)" }]);
    expect(finalAst.nodes.card.layout.padding).toEqual({ top: 32, right: 18, bottom: 16, left: 16 });
  });

  test("C4: createColorPicker without tokens is unchanged; copy mode applies hex and labels it as a copy", () => {
    installPage();
    // Without tokens: no cp-tabs rendered
    const pickedPlain = [];
    const plain = createColorPicker({ value: "#3b48e8", onChange: c => pickedPlain.push(c) });
    expect(find(plain, e => Boolean(e.attrs?.["data-cp-tab"]))).toBeUndefined();

    // With tokens in copy mode: applies hex and displays copy note
    const pickedCopy = [];
    const withTokens = createColorPicker({
      value: "#ffffff",
      tokens: { "--color-brand": "#3b48e8" },
      tokenMode: "copy",
      onChange: c => pickedCopy.push(c),
    });
    expect(find(withTokens, e => e.attrs?.["data-cp-token-copy-note"] === "1")).toBeDefined();
    find(withTokens, e => e.attrs?.["data-cp-tab"] === "tokens").click();
    find(withTokens, e => e.attrs?.["data-cp-token"] === "--color-brand").click();
    expect(pickedCopy).toEqual(["#3b48e8"]);
  });
});

describe("C5: Typography and Prototype Links", () => {
  test("artboard text gets ellipsis (no italic/maxLines) and prototype links only; native text gets italic/maxLines and https:// validation", async () => {
    const h = makeHarness();
    let frameId, textId;
    h.S.act("board", ed => {
      const f = makeElement("frame", { name: "Page 2", x: 0, y: 0, width: 390, height: 844, customData: { frame: { clipsContent: true } } });
      const t = makeElement("text", { x: 20, y: 20, width: 200, height: 40, text: "Hello", customData: { style: {} } });
      ed.transact(tx => { tx.add(f); tx.add(t); });
      ed.select([t.id]);
      frameId = f.id;
      textId = t.id;
    });
    h.net.settle();
    h.render();

    // Native text has Italic, Max lines, and HTTPS link input
    expect(find(h.host, e => e.attrs?.["data-insp-italic"] === "1")).toBeDefined();
    expect(find(h.host, e => e.attrs?.["data-insp-input"] === "max-lines")).toBeDefined();
    find(h.host, e => e.attrs?.["data-insp-italic"] === "1").click();
    h.net.settle();
    expect(h.S.eds.board.doc.get(textId).customData.style.typography.italic).toBe(true);

    // Native rejects javascript: and http:, accepts https:// and #frame=<id>
    expect(validateInspectorLink("javascript:alert(1)", { allowHttps: true }).ok).toBe(false);
    expect(validateInspectorLink("http://example.com", { allowHttps: true }).ok).toBe(false);
    expect(validateInspectorLink("https://plenary.dev", { allowHttps: true }).ok).toBe(true);
    const linkInput = find(h.host, e => e.attrs?.["data-insp-link-url"] === "1");
    linkInput.value = "javascript:alert(1)";
    linkInput.fire("change", { target: linkInput });
    expect(h.S.eds.board.doc.get(textId).link).toBeNull();
    expect(find(h.host, e => e.attrs?.["data-insp-error"] === "link")).toBeDefined();
    linkInput.value = `https://plenary.dev`;
    linkInput.fire("change", { target: linkInput });
    h.net.settle();
    expect(h.S.eds.board.doc.get(textId).link).toBe("https://plenary.dev");

    // Artboard text node: ellipsis present, italic/max-lines/https-url omitted, #frame=<id> written
    const ab = await createUiArtboard(h.S, { title: "Screen" });
    h.net.settle();
    await h.syncAst(ab.id);
    h.setNodeSel({ el: h.S.eds.board.doc.get(ab.id), ast: h.astCache.get(ab.hash), hash: ab.hash, row: { nodeId: "heading" } });
    h.render();
    expect(find(h.host, e => e.attrs?.["data-insp-ellipsis"] === "1")).toBeDefined();
    expect(find(h.host, e => e.attrs?.["data-insp-italic"] === "1")).toBeUndefined();
    expect(find(h.host, e => e.attrs?.["data-insp-input"] === "max-lines")).toBeUndefined();
    expect(find(h.host, e => e.attrs?.["data-insp-link-url"] === "1")).toBeUndefined();

    find(h.host, e => e.attrs?.["data-insp-ellipsis"] === "1").click();
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    expect(h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256).nodes.heading.style.typography.ellipsis).toBe(true);

    h.render();
    const sel = find(h.host, e => e.attrs?.["data-insp-link-select"] === "1");
    sel.value = `#frame=${frameId}`;
    sel.fire("change", { target: sel });
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    expect(h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256).nodes.heading.link).toBe(`#frame=${frameId}`);

    // Choosing "None" ("") clears the artboard link (C5)
    h.render();
    const sel2 = find(h.host, e => e.attrs?.["data-insp-link-select"] === "1");
    sel2.value = "";
    sel2.fire("change", { target: sel2 });
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    expect(h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256).nodes.heading.link).toBeUndefined();
  });
});
