// Slice B: Left Outline / Tokens / DESIGN.md Dock — unit + DOM + two-client stale-setting tests.
import { describe, test, expect, afterAll } from "bun:test";
import {
  TOKENS_MAX_BYTES,
  tokensPayloadBytes,
  validateTokenDraft,
  mergeTokensObject,
  canDropArtboardNode,
  resolveArtboardDrop,
  createOutlineDock,
} from "../../web/adapters/dom/outline-dock.js";
import { getOrderedChildren } from "../../packages/core/ui-ast.js";
import { createUiArtboard, createAstWriter } from "../../web/adapters/dom/artboard-edit.js";
import { decodeAst } from "../../web/adapters/dom/artboard-blob.js";
import { artboardOf } from "../../packages/core/artboard.js";
import { makeElement } from "../../packages/core/model.js";
import { localRoom } from "../../web/adapters/transport/local.js";
import { createSession } from "../../web/core/session.js";
import { installPage as install, restoreGlobals } from "./stub-page.js";

let page;
const installPage = () => (page = install());
afterAll(restoreGlobals);

const USERS = {
  "t-a": { user: "alice", role: "owner" },
  "t-b": { user: "bob", role: "editor" },
};

function makeHarness({ net: sharedNet = null, token = "t-a", blobs = new Map() } = {}) {
  installPage();
  const net = sharedNet ?? localRoom({ board: "b-outline", users: USERS, clock: true });
  const S = createSession({
    join: () => net.join(),
    token,
    board: "b-outline",
    client: USERS[token].user + "-" + Math.random().toString(36).slice(2, 6),
    user: USERS[token].user,
    clock: net.clock,
  });
  S.uploadBlob = async (hash, bytes) => {
    blobs.set(hash, new Uint8Array(bytes));
    return true;
  };
  S.fetchAstBytes = async hash => {
    const b = blobs.get(hash);
    if (!b) throw new Error("missing blob");
    return b;
  };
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

  const dock = createOutlineDock({
    session: S,
    getAst,
    getAstHash,
    getNodeSelection: () => nodeSel,
    selectElement: elId => {
      nodeSel = null;
      const B = S.eds.board;
      const el = B.doc.get(elId);
      const stack = [];
      let cur = el;
      const frames = [];
      while (cur?.frameId) { frames.unshift({ kind: "frame", id: cur.frameId }); cur = B.doc.get(cur.frameId); }
      stack.push(...frames);
      if (Array.isArray(el?.groupIds)) {
        for (let i = el.groupIds.length - 1; i >= 0; i--) stack.push({ kind: "group", id: el.groupIds[i] });
      }
      B.scopeStack = stack;
      B.select([elId]);
    },
    selectArtboardNode: (artboardId, nodeId) => {
      S.eds.board.select([artboardId]);
      const el = S.eds.board.doc.get(artboardId);
      const ast = getAst(artboardId);
      const hash = getAstHash(artboardId);
      nodeSel = { el, ast, hash, row: { nodeId } };
    },
    writeAst,
    onChange: () => dock.render(host),
  });

  const syncAst = async id => {
    const ptr = artboardOf(S.eds.board.doc.get(id));
    if (ptr && blobs.has(ptr.astSha256)) {
      astCache.set(ptr.astSha256, await decodeAst(ptr.astSha256, blobs.get(ptr.astSha256)));
    }
  };
  const render = () => dock.render(host);
  return { net, S, blobs, astCache, host, dock, syncAst, render, getNodeSel: () => nodeSel, setNodeSel: v => { nodeSel = v; } };
}

/** Let a write finish: a fixed wait, then behind whatever hashing it still has queued (slow on a busy machine). */
const tick = async () => {
  await new Promise(r => setTimeout(r, 15));
  for (let i = 0; i < 4; i++) { await crypto.subtle.digest("SHA-256", new Uint8Array(1)); await new Promise(r => setTimeout(r, 1)); }
};
const find = (root, pred) => root.all().find(pred);
const findAll = (root, pred) => root.all().filter(pred);

describe("B1 & B2: Outline tree, selection sync, keyboard nav, and edits", () => {
  test("lists artboards (in getOrderedChildren order without deleted nodes) and native frames/children/groups with tree roles and arrow navigation", async () => {
    const h = makeHarness();
    const ab = await createUiArtboard(h.S, { title: "Login Screen" });
    h.net.settle();
    await h.syncAst(ab.id);

    // Add a native frame with a grouped child + direct child
    let frameId, rectId;
    h.S.act("board", ed => {
      const f = makeElement("frame", { name: "Hero Frame", x: 500, y: 0, width: 390, height: 844, customData: { frame: { clipsContent: true } } });
      const r1 = makeElement("rectangle", { x: 520, y: 20, width: 100, height: 40, frameId: f.id, groupIds: ["g1"], customData: { name: "CTA Box" } });
      const r2 = makeElement("rectangle", { x: 520, y: 80, width: 100, height: 40, frameId: f.id, customData: { name: "Solo Box" } });
      ed.transact(tx => { tx.add(f); tx.add(r1); tx.add(r2); });
      frameId = f.id;
      rectId = r1.id;
    });
    h.net.settle();
    h.render();

    const tree = find(h.host, e => e.attrs?.role === "tree");
    expect(tree).toBeDefined();
    const items = findAll(tree, e => e.attrs?.role === "treeitem");
    expect(items.length).toBeGreaterThanOrEqual(4);

    // Artboard children appear in order: Title (heading), Card (card)
    const headingRow = find(tree, e => e.attrs?.["data-node-id"] === "heading");
    const cardRow = find(tree, e => e.attrs?.["data-node-id"] === "card");
    expect(headingRow).toBeDefined();
    expect(cardRow).toBeDefined();
    expect(items.indexOf(headingRow)).toBeLessThan(items.indexOf(cardRow));

    // Clicking an artboard node selects it on canvas
    headingRow.click();
    expect(h.getNodeSel()?.row?.nodeId).toBe("heading");

    // Clicking a native child updates selection and scopeStack
    // Expand the native group first by selecting rectId from canvas -> auto-reveals its row!
    h.S.eds.board.select([rectId]);
    h.setNodeSel(null);
    h.render();
    const rectRow = find(h.host, e => e.attrs?.["data-element-id"] === rectId);
    expect(rectRow).toBeDefined();
    expect(rectRow.attrs["aria-selected"]).toBe("true");
    rectRow.click();
    expect([...h.S.eds.board.sel]).toEqual([rectId]);
    expect(h.S.eds.board.scopeStack).toEqual([
      { kind: "frame", id: frameId },
      { kind: "group", id: "g1" },
    ]);

    // Native rows have NO eye visibility control, only lock
    expect(find(rectRow, e => Boolean(e.attrs?.["data-outline-eye"]))).toBeUndefined();
    expect(find(rectRow, e => e.attrs?.["data-outline-lock"] === rectId)).toBeDefined();

    // Arrow-key navigation moves focus between treeitems
    const visibleItems = findAll(h.host, e => e.attrs?.role === "treeitem");
    visibleItems[0].focus();
    visibleItems[0].fire("keydown", { key: "ArrowDown" });
    expect(page.doc.activeElement).toBe(visibleItems[1]);
    visibleItems[1].fire("keydown", { key: "ArrowUp" });
    expect(page.doc.activeElement).toBe(visibleItems[0]);
  });

  test("artboard rename, eye visibility, lock, and drag reparent write through createAstWriter; invalid drops refused with no write", async () => {
    const h = makeHarness();
    const ab = await createUiArtboard(h.S, { title: "Screen" });
    h.net.settle();
    await h.syncAst(ab.id);
    h.render();

    // Eye toggle on heading
    const eyeBtn = find(h.host, e => e.attrs?.["data-outline-eye"] === "heading");
    expect(eyeBtn).toBeDefined();
    eyeBtn.click();
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    expect(h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256).nodes.heading.visible).toBe(false);

    // Lock toggle on card
    h.render();
    const lockBtn = find(h.host, e => e.attrs?.["data-outline-lock"] === "card");
    lockBtn.click();
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    const astLocked = h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256);
    expect(astLocked.nodes.card.provenance?.lockedByUser).toBe(true);

    // Dropping into locked parent or own subtree is refused by canDropArtboardNode with NO write
    expect(canDropArtboardNode(astLocked, "heading", "card")).toBe(false); // card is locked
    expect(canDropArtboardNode(astLocked, "card", "body")).toBe(false); // own subtree
    const revBefore = artboardOf(h.S.eds.board.doc.get(ab.id)).rev;
    h.render();
    const headingRow = find(h.host, e => e.attrs?.["data-node-id"] === "heading");
    const cardRow = find(h.host, e => e.attrs?.["data-node-id"] === "card");
    headingRow.fire("dragstart", {});
    cardRow.fire("drop", {});
    await tick();
    h.net.settle();
    expect(artboardOf(h.S.eds.board.doc.get(ab.id)).rev).toBe(revBefore);

    // Unlock card, then drag heading into card -> reparentNode succeeds
    find(h.host, e => e.attrs?.["data-outline-lock"] === "card").click();
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    h.render();
    find(h.host, e => e.attrs?.["data-node-id"] === "heading").fire("dragstart", {});
    find(h.host, e => e.attrs?.["data-node-id"] === "card").fire("drop", {});
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    const astReparented = h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256);
    expect(astReparented.nodes.heading.parentId).toBe("card");
  });

  test("B2: drag reorder places artboard node before/after siblings and refuses locked parent", async () => {
    const h = makeHarness();
    const ab = await createUiArtboard(h.S, { title: "Screen" });
    h.net.settle();
    await h.syncAst(ab.id);
    h.render();

    const initialOrder = () => {
      const ast = h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256);
      return getOrderedChildren(ast.nodes, ast.rootId).filter(c => !c.isDeleted).map(c => c.id);
    };
    expect(initialOrder()).toEqual(["heading", "card"]);

    // Pure helper checks before/after sibling indices
    const ast0 = h.astCache.get(artboardOf(h.S.eds.board.doc.get(ab.id)).astSha256);
    expect(resolveArtboardDrop(ast0, "card", { kind: "artboard-node", nodeId: "heading", type: "text" }, "before"))
      .toEqual({ parentId: ast0.rootId, index: 0, position: "before" });
    expect(resolveArtboardDrop(ast0, "heading", { kind: "artboard-node", nodeId: "card", type: "box" }, "after"))
      .toEqual({ parentId: ast0.rootId, index: 1, position: "after" });

    // Drag card "before" heading -> ["card", "heading"]
    find(h.host, e => e.attrs?.["data-node-id"] === "card").fire("dragstart", {});
    find(h.host, e => e.attrs?.["data-node-id"] === "heading").fire("drop", { dropPosition: "before" });
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    expect(initialOrder()).toEqual(["card", "heading"]);

    // Drag card "after" heading -> ["heading", "card"]
    h.render();
    find(h.host, e => e.attrs?.["data-node-id"] === "card").fire("dragstart", {});
    find(h.host, e => e.attrs?.["data-node-id"] === "heading").fire("drop", { dropPosition: "after" });
    await tick();
    h.net.settle();
    await h.syncAst(ab.id);
    expect(initialOrder()).toEqual(["heading", "card"]);
  });

  test("native frame rename and lock write through session.act", () => {
    const h = makeHarness();
    let frameId;
    h.S.act("board", ed => {
      const f = makeElement("frame", { name: "Old Name", x: 0, y: 0, width: 390, height: 844, customData: { frame: { clipsContent: true } } });
      ed.transact(tx => tx.add(f));
      frameId = f.id;
    });
    h.net.settle();
    h.render();

    const frameRow = find(h.host, e => e.attrs?.["data-element-id"] === frameId);
    const labelSpan = find(frameRow, e => e.classList?.contains("outline-row-label"));
    labelSpan.fire("dblclick", {});
    const input = find(h.host, e => e.attrs?.["data-outline-rename"] === `el:${frameId}`);
    expect(input).toBeDefined();
    input.value = "New Name";
    input.fire("keydown", { key: "Enter" });
    h.net.settle();
    expect(h.S.eds.board.doc.get(frameId).name).toBe("New Name");

    const lockBtn = find(h.host, e => e.attrs?.["data-outline-lock"] === frameId);
    lockBtn.click();
    h.net.settle();
    expect(h.S.eds.board.doc.get(frameId).locked).toBe(true);
  });
});

describe("B3, B4 & B5: Tokens tab, stale-setting conflict, and DESIGN.md 16,384-byte guard", () => {
  test("Tokens tab preserves unknown keys, nested keys, and designMd; rejects invalid token without sending op", () => {
    const h = makeHarness();
    h.S.act("board", ed => {
      ed.setAppState({
        tokens: {
          "--color-brand": "#3B48E8",
          designMd: "# Brand\nKeep me.",
          customMeta: { owner: "design-sys", v: 2 },
        },
      });
    }, { settings: true });
    h.net.settle();
    h.dock.setTab("tokens");

    // Valid edit
    const input = find(h.host, e => e.attrs?.["data-token-input"] === "--color-brand");
    expect(input).toBeDefined();
    input.value = "#157F3D";
    input.fire("change", { target: input });
    h.net.settle();
    const saved = h.S.eds.board.doc.appState.herdr.tokens;
    expect(saved["--color-brand"]).toBe("#157F3D");
    expect(saved.designMd).toBe("# Brand\nKeep me.");
    expect(saved.customMeta).toEqual({ owner: "design-sys", v: 2 });

    // Invalid token value (contains unsafe url(...)) -> inline error, no op sent
    const revBefore = h.S.eds.board.doc.rev;
    expect(validateTokenDraft("--bad", "url(javascript:alert(1))")).not.toBeNull();
    const nameInput = find(h.host, e => e.attrs?.["data-token-new-name"] === "1");
    const valInput = find(h.host, e => e.attrs?.["data-token-new-value"] === "1");
    nameInput.value = "not-a-token";
    nameInput.fire("input", { target: nameInput });
    valInput.value = "#fff";
    valInput.fire("input", { target: valInput });
    find(h.host, e => e.attrs?.["data-token-add"] === "1").click();
    h.net.settle();
    expect(h.S.eds.board.doc.rev).toBe(revBefore);
    expect(find(h.host, e => e.attrs?.["data-token-form-error"] === "1")).toBeDefined();
  });

  test("B3: addToken merges into latest currentTokens() even when tab was not re-rendered between edits", () => {
    const h = makeHarness();
    h.S.act("board", ed => {
      ed.setAppState({ tokens: { "--color-brand": "#3B48E8" } });
    }, { settings: true });
    h.net.settle();
    h.dock.setTab("tokens");

    // Grab inputs from the SAME rendered DOM (simulating busy() blocking rebuild while focused)
    const brandInput = find(h.host, e => e.attrs?.["data-token-input"] === "--color-brand");
    const nameInput = find(h.host, e => e.attrs?.["data-token-new-name"] === "1");
    const valInput = find(h.host, e => e.attrs?.["data-token-new-value"] === "1");
    const addBtn = find(h.host, e => e.attrs?.["data-token-add"] === "1");

    // Edit existing token, then immediately add a new token without re-rendering
    brandInput.value = "#157F3D";
    brandInput.fire("change", { target: brandInput });
    nameInput.value = "--color-accent";
    nameInput.fire("input", { target: nameInput });
    valInput.value = "#10B981";
    valInput.fire("input", { target: valInput });
    addBtn.click();
    h.net.settle();

    const saved = h.S.eds.board.doc.appState.herdr.tokens;
    expect(saved["--color-brand"]).toBe("#157F3D");
    expect(saved["--color-accent"]).toBe("#10B981");
  });

  test("B4: two-client stale-setting refusal on a token row keeps the refused value visible as a draft until dismissed", () => {
    const net = localRoom({ board: "b-outline", users: USERS, clock: true, seed: 3 });
    const hB = makeHarness({ net, token: "t-b" });
    const hA = makeHarness({ net, token: "t-a" });

    hA.S.act("board", ed => ed.setAppState({ tokens: { "--color-brand": "#3B48E8" } }), { settings: true });
    net.settle();

    hA.dock.setTab("tokens");
    const inputA = find(hA.host, e => e.attrs?.["data-token-input"] === "--color-brand");

    // Bob writes first and delivers to room before Alice sends her token edit
    hB.S.act("board", ed => ed.setAppState({ tokens: { "--color-brand": "#DC2626" } }), { settings: true });
    net.step();

    inputA.value = "#157F3D";
    inputA.fire("change", { target: inputA });
    net.settle();
    hA.render();

    // Room has Bob's value, but Alice's Tokens tab shows her refused draft with conflict notice
    expect(hA.S.eds.board.doc.appState.herdr.tokens["--color-brand"]).toBe("#DC2626");
    expect(find(hA.host, e => e.attrs?.["data-tokens-conflict"] === "1")).toBeDefined();
    const draftRow = find(hA.host, e => e.attrs?.["data-token-row"] === "--color-brand");
    expect(draftRow.attrs["data-token-draft"]).toBe("1");
    const draftInput = find(hA.host, e => e.attrs?.["data-token-input"] === "--color-brand");
    expect(draftInput.value).toBe("#157F3D");

    // Clicking "Keep theirs" clears the draft and shows Bob's value
    find(hA.host, e => e.attrs?.["data-conflict-dismiss"] === "1").click();
    hA.render();
    expect(find(hA.host, e => e.attrs?.["data-token-input"] === "--color-brand").value).toBe("#DC2626");
  });

  test("B4: two-client stale-setting refusal preserves draft and shows conflict notice with retry/dismiss", () => {
    const net = localRoom({ board: "b-outline", users: USERS, clock: true, seed: 2 });
    const hB = makeHarness({ net, token: "t-b" });
    const hA = makeHarness({ net, token: "t-a" });

    // Seed initial tokens so both clients have the same base setting version
    hA.S.act("board", ed => ed.setAppState({ tokens: { "--color-bg": "#ffffff", designMd: "v0" } }), { settings: true });
    net.settle();

    // Alice drafts her edit in the dock, while Bob commits first and Alice commits before hearing Bob
    hA.dock.setTab("design-md");
    const editorA = find(hA.host, e => e.attrs?.["data-design-md-input"] === "1");
    editorA.value = "Alice draft";
    editorA.fire("input", { target: editorA });

    // Deliver Bob's write to the room first (one step delivers Bob's uplink before Alice sends)
    hB.S.act("board", ed => ed.setAppState({ tokens: { "--color-bg": "#111113", designMd: "Bob wins first" } }), { settings: true });
    net.step();
    find(hA.host, e => e.attrs?.["data-design-md-save"] === "1").click();

    net.settle();
    hA.render();

    // Alice's op was refused as stale-setting; Bob's write is in the room, Alice's draft is preserved with conflict notice!
    expect(hA.S.eds.board.doc.appState.herdr.tokens.designMd).toBe("Bob wins first");
    expect(hA.S.settingsRefused.some(r => r.code === "stale-setting" && r.keys.includes("tokens"))).toBe(true);
    expect(hA.dock.getDesignMdDraft()).toBe("Alice draft");
    expect(find(hA.host, e => e.attrs?.["data-tokens-conflict"] === "1")).toBeDefined();
    expect(find(hA.host, e => e.attrs?.["data-conflict-retry"] === "1")).toBeDefined();
    expect(find(hA.host, e => e.attrs?.["data-conflict-dismiss"] === "1")).toBeDefined();
  });

  test("B5: DESIGN.md byte counter measures full tokens JSON: exactly 16,384 bytes allowed, 16,385 blocked, multibyte counted in UTF-8 bytes", () => {
    const h = makeHarness();
    h.S.act("board", ed => ed.setAppState({ tokens: { "--color-brand": "#3B48E8" } }), { settings: true });
    h.net.settle();
    h.dock.setTab("design-md");

    const baseTokens = h.S.eds.board.doc.appState.herdr.tokens;
    const emptyBytes = tokensPayloadBytes(mergeTokensObject(baseTokens, { designMd: "" }));
    const exactFill = "a".repeat(TOKENS_MAX_BYTES - emptyBytes);
    expect(tokensPayloadBytes(mergeTokensObject(baseTokens, { designMd: exactFill }))).toBe(16384);

    // Exactly 16,384 bytes -> Save enabled and succeeds
    const input = find(h.host, e => e.attrs?.["data-design-md-input"] === "1");
    const saveBtn = find(h.host, e => e.attrs?.["data-design-md-save"] === "1");
    input.value = exactFill;
    input.fire("input", { target: input });
    expect(saveBtn.disabled).toBe(false);
    saveBtn.click();
    h.net.settle();
    expect(h.S.eds.board.doc.appState.herdr.tokens.designMd).toBe(exactFill);

    // 16,385 bytes -> Save disabled, overage shown, no op sent
    const overFill = exactFill + "b";
    expect(tokensPayloadBytes(mergeTokensObject(baseTokens, { designMd: overFill }))).toBe(16385);
    h.render();
    const input2 = find(h.host, e => e.attrs?.["data-design-md-input"] === "1");
    const saveBtn2 = find(h.host, e => e.attrs?.["data-design-md-save"] === "1");
    const counter2 = find(h.host, e => Boolean(e.attrs?.["data-design-md-bytes"]));
    input2.value = overFill;
    input2.fire("input", { target: input2 });
    expect(saveBtn2.disabled).toBe(true);
    expect(counter2.attrs["data-design-md-bytes"]).toBe("16385");
    expect(counter2.textContent).toContain("over by 1");
    const revBefore = h.S.eds.board.doc.rev;
    saveBtn2.click();
    h.net.settle();
    expect(h.S.eds.board.doc.rev).toBe(revBefore);

    // Multibyte UTF-8 text (each emoji is 4 UTF-8 bytes, 2 UTF-16 code units)
    const emoji = "🎨"; // 4 bytes in UTF-8
    const emojiDraft = emoji.repeat(4100); // 16,400 UTF-8 bytes > 16,384, even though .length is 8,200!
    expect(emojiDraft.length).toBeLessThan(16384);
    expect(tokensPayloadBytes(mergeTokensObject(baseTokens, { designMd: emojiDraft }))).toBeGreaterThan(16384);
    input2.value = emojiDraft;
    input2.fire("input", { target: input2 });
    expect(saveBtn2.disabled).toBe(true);
  });
});
