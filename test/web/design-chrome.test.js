// Slice A: Adaptive design workspace chrome — visibility rules, role/viewport mounts,
// Mod+\ shortcut, ribbon coexistence, frame presets, and + New UI Artboard.
import { describe, test, expect, afterAll } from "bun:test";
import {
  FRAME_PRESETS,
  designSelectionKind,
  designChromeVisibility,
  shouldExpandRibbon,
} from "../../web/core/ribbon.js";
import { RESERVED_COMBOS, resolveKeybind } from "../../web/core/settings.js";
import { assertValidUiAst } from "../../packages/core/ui-ast.js";
import { artboardOf } from "../../packages/core/artboard.js";
import { makeElement } from "../../packages/core/model.js";
import { createUiArtboard, createAstWriter, renameNode } from "../../web/adapters/dom/artboard-edit.js";
import { decodeAst } from "../../web/adapters/dom/artboard-blob.js";
import { localRoom } from "../../web/adapters/transport/local.js";
import { createSession } from "../../web/core/session.js";
import { memoryStore } from "../../web/adapters/storage/memory.js";
import { mountApp } from "../../web/adapters/dom/app.js";
import { installPage as install, stub, restoreGlobals } from "./stub-page.js";

let page;
const installPage = () => (page = install());
afterAll(restoreGlobals);

const USERS = {
  "t-owner": { user: "owner", role: "owner" },
  "t-editor": { user: "editor", role: "editor" },
  "t-annot": { user: "annot", role: "annotator" },
  "t-comm": { user: "comm", role: "commenter" },
  "t-view": { user: "view", role: "viewer" },
};

function setViewportWidth(px) {
  const narrow = px <= 640;
  const phone = px <= 1023;
  for (const [q, val] of [
    ["(max-width: 640px)", narrow],
    ["(max-width: 1023px)", phone],
  ]) {
    if (!stub.media.has(q)) stub.media.set(q, { matches: val, listeners: [] });
    else stub.media.get(q).matches = val;
  }
}

function setup({ token = "t-owner", width = 1280, uploadOk = true, blobs = new Map(), net: sharedNet = null, users = USERS } = {}) {
  installPage();
  page.doc.defaultView = globalThis;
  for (const el of page.doc.body.all()) el.ownerDocument = page.doc;
  setViewportWidth(width);
  const net = sharedNet ?? localRoom({ board: "b-design", users, clock: true });
  const app = mountApp({
    startSession: ({ mine, onChange }) => {
      const s = createSession({
        join: () => net.join(),
        token,
        board: "b-design",
        client: users[token].user + "-" + Math.random().toString(36).slice(2, 6),
        user: users[token].user,
        mine,
        onChange,
        clock: net.clock,
      });
      s.uploadBlob = async (hash, bytes) => {
        if (!uploadOk) return false;
        blobs.set(hash, new Uint8Array(bytes));
        return true;
      };
      s.fetchAstBytes = async (hash) => {
        const b = blobs.get(hash);
        if (!b) throw new Error("missing blob");
        return b;
      };
      return s;
    },
    net: { kind: "local", put() {}, onFile() {} },
    board: "b-design",
    me: { user: users[token].user, name: users[token].user, role: null },
    prefs: memoryStore(),
    theme: "light",
    clock: net.clock,
  });
  const step = (n = 1) => {
    for (let i = 0; i < n; i++) {
      while (net.step());
      net.advance(16);
      while (net.step());
      const q = stub.frames;
      stub.frames = [];
      for (const fn of q) fn();
    }
  };
  step(4);
  return { net, app, S: app.S, step, blobs };
}

const find = (root, pred) => root.all().find(pred);
const findDock = () => find(page.doc.body, e => e.attrs?.["data-design-dock"] === "1");
const findInspector = () => find(page.doc.body, e => e.attrs?.["data-design-inspector"] === "1");

describe("A1: pure design chrome visibility rule (web/core/ribbon.js)", () => {
  const base = {
    workspaceMode: "draw",
    effectiveRole: "presenter",
    canWriteBoard: true,
    readOnly: false,
    review: null,
    markup: false,
    viewport: "desktop",
    selectionKind: "artboard",
    toggledHidden: false,
  };

  test("visible on desktop Draw presenter with board write access and eligible selection", () => {
    for (const kind of ["artboard", "artboard-node", "styled-native"]) {
      expect(designChromeVisibility({ ...base, selectionKind: kind })).toEqual({
        visible: true,
        eligible: true,
        dock: true,
        inspector: true,
        mobileSheet: false,
      });
    }
  });

  test("hidden for Animate, Present, review, markup, readOnly, non-presenter, no write access, empty, plain", () => {
    const hiddenCases = [
      { workspaceMode: "animate" },
      { workspaceMode: "present" },
      { review: "comment" },
      { review: "markup" },
      { markup: true },
      { readOnly: true },
      { effectiveRole: "annotator" },
      { effectiveRole: "viewer" },
      { canWriteBoard: false },
      { selectionKind: "none" },
      { selectionKind: "plain" },
    ];
    for (const patch of hiddenCases) {
      expect(designChromeVisibility({ ...base, ...patch })).toEqual({
        visible: false,
        eligible: false,
        dock: false,
        inspector: false,
        mobileSheet: false,
      });
    }
  });

  test("user toggle hides desktop sidebars while staying eligible; narrow viewport enables mobileSheet only", () => {
    expect(designChromeVisibility({ ...base, toggledHidden: true })).toEqual({
      visible: false,
      eligible: true,
      dock: false,
      inspector: false,
      mobileSheet: false,
    });
    for (const vp of ["narrow", 390, 640, 768, 1023]) {
      expect(designChromeVisibility({ ...base, viewport: vp })).toEqual({
        visible: false,
        eligible: true,
        dock: false,
        inspector: false,
        mobileSheet: true,
      });
    }
    expect(designChromeVisibility({ ...base, viewport: 1024 })).toEqual({
      visible: true,
      eligible: true,
      dock: true,
      inspector: true,
      mobileSheet: false,
    });
  });

  test("designSelectionKind classifies artboard, artboard-node, styled-native, plain, and none", () => {
    expect(designSelectionKind({ selectedElements: [], hasArtboardNode: false })).toBe("none");
    expect(designSelectionKind({ selectedElements: [], hasArtboardNode: true })).toBe("artboard-node");
    const plainRect = makeElement("rectangle", { width: 100, height: 60 });
    expect(designSelectionKind({ selectedElements: [plainRect] })).toBe("plain");
    const styledRect = makeElement("rectangle", { customData: { style: { fill: "#ff0000" } } });
    expect(designSelectionKind({ selectedElements: [styledRect] })).toBe("styled-native");
    const autoFrame = makeElement("frame", { customData: { autoLayout: { dir: "row" } } });
    expect(designSelectionKind({ selectedElements: [autoFrame] })).toBe("styled-native");
    const clipFrame = makeElement("frame", { customData: { frame: { clipsContent: true } } });
    expect(designSelectionKind({ selectedElements: [clipFrame] })).toBe("styled-native");
    const ab = makeElement("image", {
      customData: { artboard: { kind: "ui-ast-v1", astSha256: "a".repeat(64), rev: 1, width: 390, height: 640 } },
    });
    expect(designSelectionKind({ selectedElements: [ab] })).toBe("artboard");
  });
});

describe("A2 & A3: roles, mid-session demotion, and viewport boundaries", () => {
  test("presenter sees dock and inspector on styled frame; plain rectangle keeps them unmounted", () => {
    const { S, step } = setup({ token: "t-owner", width: 1280 });
    expect(findDock()).toBeUndefined();
    expect(findInspector()).toBeUndefined();

    // Plain rectangle -> still unmounted
    S.act("board", ed => {
      const r = makeElement("rectangle", { x: 10, y: 10, width: 80, height: 60 });
      ed.transact(tx => tx.add(r));
      ed.select([r.id]);
    });
    step(20);
    expect(findDock()).toBeUndefined();
    expect(findInspector()).toBeUndefined();

    // Styled frame -> mounts both
    S.act("board", ed => {
      const f = makeElement("frame", { x: 100, y: 100, width: 390, height: 844, customData: { frame: { clipsContent: true } } });
      ed.transact(tx => tx.add(f));
      ed.select([f.id]);
    });
    step(20);
    expect(findDock()).toBeDefined();
    expect(findInspector()).toBeDefined();
  });

  test("Viewer, Commenter, and Annotator never have dock or inspector nodes in DOM", () => {
    const net = localRoom({ board: "b-design", users: USERS, clock: true });
    // Seed a styled frame from an owner session on the shared room
    const owner = createSession({
      join: () => net.join(),
      token: "t-owner",
      board: "b-design",
      client: "seed-owner",
      user: "owner",
      clock: net.clock,
    });
    net.settle();
    let frameId = null;
    owner.act("board", ed => {
      const f = makeElement("frame", { x: 0, y: 0, width: 390, height: 844, customData: { frame: { clipsContent: true } } });
      ed.transact(tx => tx.add(f));
      frameId = f.id;
    });
    net.settle();

    for (const token of ["t-view", "t-comm", "t-annot"]) {
      const { S, step } = setup({ token, width: 1280, net });
      expect(S.canWriteStream("board")).toBe(false);
      S.eds.board.select([frameId]);
      step(20);
      expect(findDock()).toBeUndefined();
      expect(findInspector()).toBeUndefined();
    }
  });

  test("demoting a presenter mid-session removes dock and inspector on the next chrome pass", () => {
    const users = structuredClone(USERS);
    const { S, net, step } = setup({ token: "t-editor", width: 1280, users });
    S.act("board", ed => {
      const f = makeElement("frame", { x: 0, y: 0, width: 390, height: 844, customData: { frame: { clipsContent: true } } });
      ed.transact(tx => tx.add(f));
      ed.select([f.id]);
    });
    step(20);
    expect(findDock()).toBeDefined();
    expect(findInspector()).toBeDefined();

    // Demote editor to viewer and reconnect (the real room demotion path)
    users["t-editor"].role = "viewer";
    S.dropConnection();
    net.advance(2000);
    step(40);
    expect(S.canWriteStream("board")).toBe(false);
    expect(findDock()).toBeUndefined();
    expect(findInspector()).toBeUndefined();
  });

  test("viewport boundaries: 390, 640, 768, 1023 never mount sidebars; 1024 mounts sidebars", () => {
    for (const width of [390, 640, 768, 1023]) {
      const { S, step } = setup({ token: "t-owner", width });
      S.act("board", ed => {
        const f = makeElement("frame", { x: 0, y: 0, width: 390, height: 844, customData: { frame: { clipsContent: true } } });
        ed.transact(tx => tx.add(f));
        ed.select([f.id]);
      });
      step(20);
      expect(findDock()).toBeUndefined();
      expect(findInspector()).toBeUndefined();
    }
    const { S, step } = setup({ token: "t-owner", width: 1024 });
    S.act("board", ed => {
      const f = makeElement("frame", { x: 0, y: 0, width: 390, height: 844, customData: { frame: { clipsContent: true } } });
      ed.transact(tx => tx.add(f));
      ed.select([f.id]);
    });
    step(20);
    expect(findDock()).toBeDefined();
    expect(findInspector()).toBeDefined();
  });
});

describe("A4 & A5: Mod+\\ toggle and ribbon coexistence", () => {
  test("RESERVED_COMBOS documents Mod+\\ and resolveKeybind preserves override semantics", () => {
    expect(RESERVED_COMBOS["Mod+\\"].label).toContain("design");
    expect(resolveKeybind({ keybinds: {} }, "Mod+\\")?.action).toBe("action.panel");
    expect(resolveKeybind({ keybinds: { "action.views": "Mod+\\" } }, "Mod+\\")?.action).toBe("action.views");
  });

  test("Mod+\\ toggles dock and inspector together when design selection is eligible, and runs action.panel otherwise", () => {
    const { S, app, step } = setup({ token: "t-owner", width: 1280 });
    // Empty selection -> Mod+\ toggles side panel open state
    const panelOpenBefore = app.ui.panel.open;
    page.doc.fire("keydown", { key: "\\", metaKey: true });
    step(20);
    expect(app.ui.panel.open).toBe(!panelOpenBefore);

    // Select a styled frame -> dock + inspector visible, top ribbon NOT auto-expanded
    S.act("board", ed => {
      const f = makeElement("frame", { x: 0, y: 0, width: 390, height: 844, customData: { frame: { clipsContent: true } } });
      ed.transact(tx => tx.add(f));
      ed.select([f.id]);
    });
    step(20);
    expect(findDock()).toBeDefined();
    expect(findInspector()).toBeDefined();
    expect(page.byId.panel.attrs["data-ribbon-expanded"]).toBe("false");

    // Mod+\ hides dock and inspector together
    page.doc.fire("keydown", { key: "\\", metaKey: true });
    step(20);
    expect(findDock()).toBeUndefined();
    expect(findInspector()).toBeUndefined();

    // Mod+\ brings them back
    page.doc.fire("keydown", { key: "\\", metaKey: true });
    step(20);
    expect(findDock()).toBeDefined();
    expect(findInspector()).toBeDefined();

    // Pinned-open ribbon still opens even while inspector is visible
    expect(shouldExpandRibbon({ selectionCount: 1, pinnedOpen: true, designInspectorVisible: true })).toBe(true);
    expect(shouldExpandRibbon({ selectionCount: 1, pinnedOpen: false, designInspectorVisible: true })).toBe(false);
    expect(shouldExpandRibbon({ selectionCount: 1 })).toBe(true);
  });
});

describe("A6 & A7: Frame presets and + New UI Artboard", () => {
  test("all four frame presets insert exact size, centered, selected, and undo in one step", () => {
    const { S, step } = setup({ token: "t-owner", width: 1280 });
    expect(FRAME_PRESETS.map(p => [p.id, p.width, p.height])).toEqual([
      ["mobile", 390, 844],
      ["tablet", 768, 1024],
      ["desktop", 1440, 900],
      ["slide", 1920, 1080],
    ]);

    for (const preset of FRAME_PRESETS) {
      const btn = find(page.byId.topbar, e => e.attrs?.["data-frame-preset"] === preset.id);
      expect(btn).toBeDefined();
      btn.click();
      step(20);
      const sel = S.eds.board.selected();
      expect(sel).toHaveLength(1);
      expect(sel[0].type).toBe("frame");
      expect(sel[0].width).toBe(preset.width);
      expect(sel[0].height).toBe(preset.height);
      expect(sel[0].customData?.frame?.clipsContent).toBe(true);
      const countBeforeUndo = S.eds.board.doc.live().length;
      S.act("board", ed => ed.undo());
      step(20);
      expect(S.eds.board.doc.live().length).toBe(countBeforeUndo - 1);
    }

    // Plain F drag-to-draw still works unchanged
    S.setTool("frame");
    S.pointerDown({ x: 50, y: 50 });
    S.pointerMove({ x: 250, y: 200 });
    S.pointerUp({ x: 250, y: 200 });
    step(20);
    const drawn = S.eds.board.selected();
    expect(drawn).toHaveLength(1);
    expect(drawn[0].type).toBe("frame");
    expect(drawn[0].customData?.frame).toBeUndefined();
  });

  test("createUiArtboard uploads valid ui-ast-v1 rev 1 and later edits go through createAstWriter", async () => {
    const { S, step, blobs } = setup({ token: "t-owner", width: 1280 });
    const created = await createUiArtboard(S, { title: "Hero Card", width: 390, height: 640 });
    step(20);
    const el = S.eds.board.doc.get(created.id);
    expect(el?.type).toBe("image");
    const ptr = artboardOf(el);
    expect(ptr).toMatchObject({ kind: "ui-ast-v1", rev: 1, width: 390, height: 640, title: "Hero Card" });
    const decoded = await decodeAst(ptr.astSha256, blobs.get(ptr.astSha256));
    expect(() => assertValidUiAst(decoded)).not.toThrow();

    // Subsequent edit through createAstWriter
    const write = createAstWriter(S, () => {});
    await write({ id: created.id, base: decoded, hash: ptr.astSha256 }, (base, peer) =>
      renameNode(base, "heading", "Updated Title", peer),
    );
    step(20);
    const ptr2 = artboardOf(S.eds.board.doc.get(created.id));
    expect(ptr2.rev).toBe(2);
    const decoded2 = await decodeAst(ptr2.astSha256, blobs.get(ptr2.astSha256));
    expect(decoded2.nodes.heading.name).toBe("Updated Title");
  });

  test("failed upload in createUiArtboard adds no element and rejects", async () => {
    const { S, step } = setup({ token: "t-owner", width: 1280, uploadOk: false });
    const beforeCount = S.eds.board.doc.live().length;
    await expect(createUiArtboard(S, { title: "Broken" })).rejects.toThrow();
    step(20);
    expect(S.eds.board.doc.live().length).toBe(beforeCount);
  });
});

describe("Inspect for people who only look", () => {
  const toggle = () => find(page.doc.body, e => e.attrs?.["data-inspect-toggle"] !== undefined);
  const frames = () => page.doc.body.all().filter(e => e.tagName?.toLowerCase() === "iframe").length;
  test("viewer, commenter and annotator can opt in; no iframe before or after; nothing is sent", async () => {
    for (const token of ["t-view", "t-comm", "t-annot"]) {
      const blobs = new Map(), net = localRoom({ board: "b-design", users: USERS, clock: true });
      const owner = createSession({ join: () => net.join(), token: "t-owner", board: "b-design", client: "author", user: "owner", clock: net.clock });
      owner.uploadBlob = async (k, v) => (blobs.set(k, v), true);
      owner.fetchAstBytes = async k => blobs.get(k);
      const { S, step } = setup({ token, net, blobs });
      const { id } = await createUiArtboard(owner, {});
      step(20);
      expect(S.eds.board.doc.get(id)).toBeTruthy();
      S.eds.board.select([id]);
      step(10);
      expect([token, frames()]).toEqual([token, 0]);
      const sent = S.sent;
      expect(toggle().attrs["aria-pressed"]).toBe("false");
      toggle().click();
      step(10);
      expect(toggle().attrs["aria-pressed"]).toBe("true");
      page.doc.fire("keydown", { key: "Escape", target: page.doc.body });
      step(10);
      expect([toggle().attrs["aria-pressed"], frames(), S.sent]).toEqual(["false", 0, sent]);
      S.connection.close(); owner.connection.close();
    }
  });
});
