// The design panels inside the page (web/adapters/dom/app.js): an edit made in the dock or the inspector redraws only
// them, a change from someone else reaches them, and a narrow screen keeps all of it in the Design Sheet.
import { afterAll, describe, expect, test } from "bun:test";
import { artboardOf } from "../../packages/core/artboard.js";
import { makeElement, textSize } from "../../packages/core/model.js";
import { memoryStore } from "../../web/adapters/storage/memory.js";
import { localRoom } from "../../web/adapters/transport/local.js";
import { createSession } from "../../web/core/session.js";
import { mountApp } from "../../web/adapters/dom/app.js";
import { installPage as install, stub, restoreGlobals } from "./stub-page.js";

afterAll(restoreGlobals);
const USERS = { "t-ada": { user: "ada", role: "owner" }, "t-bo": { user: "bo", role: "editor" }, "t-vi": { user: "vi", role: "viewer" } };
const find = (root, pred) => root.all().find(pred);
const by = (root, attr, value) => find(root, e => e.attrs?.[attr] === value);

function setup({ phone = false, token = "t-ada" } = {}) {
  const page = install();
  for (const q of ["(max-width: 640px)", "(max-width: 1023px)"]) {
    if (!stub.media.has(q)) stub.media.set(q, { matches: phone, listeners: [] }); else stub.media.get(q).matches = phone;
  }
  const net = localRoom({ board: "b1", users: USERS, clock: true });
  const bo = createSession({ join: () => net.join(), token: "t-bo", board: "b1", client: "bo", user: "bo", clock: net.clock });
  bo.setSize(1200, 800);
  const app = mountApp({
    startSession: ({ mine, onChange }) => createSession({ join: () => net.join(), token, board: "b1", client: "me", user: USERS[token].user, mine, onChange, clock: net.clock }),
    net: { kind: "local", put() {}, onFile() {} }, board: "b1", me: { user: USERS[token].user, name: "Me", role: null }, prefs: memoryStore(), theme: "light", clock: net.clock,
  });
  const frames = (n = 1) => { for (let i = 0; i < n; i++) { while (net.step()); net.advance(16); while (net.step()); const q = stub.frames; stub.frames = []; for (const fn of q) fn(); } };
  /** Frames, with the microtasks and digests of a design's save in between. */
  const settle = async (n = 12) => { for (let i = 0; i < n; i++) { frames(2); await Bun.sleep(1); } };
  frames(4);
  return { page, net, bo, app, S: app.S, frames, settle, body: page.doc.body, rebuilds: () => ({ ...app.ui.rebuilds }) };
}
const styled = over => makeElement("rectangle", { x: 0, y: 0, width: 100, height: 60, customData: { style: { radii: [0, 0, 0, 0] } }, ...over });
const changedParts = (a, b) => Object.keys(a).filter(k => a[k] !== b[k]).sort();

function addStyled(rig, el = styled()) {
  rig.S.act("board", ed => { ed.transact(tx => tx.add(el)); ed.select([el.id]); });
  rig.frames(40);
  return el.id;
}

describe("only what an edit changes is redrawn", () => {
  test("an edit in the inspector, a tab and a filter in the dock leave every unrelated part alone", () => {
    const rig = setup(), id = addStyled(rig);
    const radius = find(rig.body, e => e.tagName === "INPUT" && /radius/i.test(e.attrs?.["aria-label"] ?? ""));
    expect(radius).toBeDefined();
    let before = rig.rebuilds();
    radius.value = "12"; radius.fire("change", { target: radius });
    rig.frames(30);
    expect(JSON.stringify(rig.S.eds.board.doc.get(id).customData.style.radii)).toContain("12");
    let parts = changedParts(before, rig.rebuilds());
    expect(parts).toContain("designInspector");
    for (const part of ["topbar", "panel", "drawer", "timeline", "overlays", "dock", "sheet", "dialogs", "inspect"]) expect(parts).not.toContain(part);

    before = rig.rebuilds();
    by(rig.body, "data-dock-tab", "tokens").click();
    rig.frames(3);
    by(rig.body, "data-dock-tab", "outline").click();
    rig.frames(30);
    parts = changedParts(before, rig.rebuilds());
    expect(parts.filter(p => !["designDock", "designInspector"].includes(p))).toEqual([]);
    expect(parts).toContain("designDock");
  });

  test("moving an element leaves the Outline alone; someone else's rename reaches it", () => {
    const rig = setup(), id = addStyled(rig);
    let before = rig.rebuilds();
    rig.S.act("board", ed => ed.transact(tx => { tx.get(id).x = 50; }));
    rig.frames(40);
    expect(changedParts(before, rig.rebuilds())).not.toContain("designDock");
    expect(changedParts(before, rig.rebuilds())).toContain("designInspector");

    before = rig.rebuilds();
    rig.bo.act("board", ed => ed.transact(tx => { tx.get(id).customData = { ...tx.get(id).customData, name: "Renamed by Bo" }; tx.get(id).name = "Renamed by Bo"; }));
    rig.frames(40);
    expect(rig.rebuilds().designDock).toBeGreaterThan(before.designDock);
    expect(by(rig.body, "data-design-dock", "1").textContent).toContain("Renamed by Bo");
  });

  test("someone else's token reaches the open Tokens tab", () => {
    const rig = setup(); addStyled(rig);
    by(rig.body, "data-dock-tab", "tokens").click(); rig.frames(3);
    rig.bo.act("board", ed => ed.setAppState({ tokens: { "--color-from-bo": "#112233" } }), { settings: true });
    rig.frames(40);
    expect(by(rig.body, "data-design-dock", "1").textContent + JSON.stringify(by(rig.body, "data-design-dock", "1").all().map(e => e.attrs))).toContain("--color-from-bo");
  });
});

describe("who may not write changes nothing", () => {
  test("a viewer gets no panels, no Design entry, and the component shortcut does nothing", () => {
    const rig = setup({ token: "t-vi" });
    const board = styled();
    rig.bo.act("board", ed => ed.transact(tx => tx.add(board))); rig.frames(40);
    const rev = rig.S.eds.board.doc.rev;
    rig.page.doc.fire("keydown", { key: "k", code: "KeyK", metaKey: true, altKey: true, target: rig.body, preventDefault() {}, stopPropagation() {} });
    rig.frames(10);
    expect(rig.S.eds.board.doc.rev).toBe(rev);
    expect(by(rig.body, "data-design-dock", "1")).toBeUndefined();
  });
});

describe("the Design Sheet on a narrow screen", () => {
  const sheet = rig => rig.page.byId.sheet;
  function openMore(rig) {
    find(rig.body, e => e.attrs?.["aria-label"] === "More options").click();
    rig.frames(3);
  }

  test("More opens it with nothing selected, on each of its tabs, in the same element", () => {
    const rig = setup({ phone: true });
    openMore(rig);
    by(sheet(rig), "data-action", "design-sheet").click(); rig.frames(3);
    const root = by(sheet(rig), "data-design-sheet", "1");
    expect(root).toBeDefined();
    for (const tab of ["inspector", "components", "tokens", "design-md", "outline"]) {
      by(sheet(rig), "data-design-sheet-tab", tab).click(); rig.frames(3);
      expect(by(sheet(rig), "data-design-sheet-tab", tab).attrs["aria-selected"]).toBe("true");
      expect(by(sheet(rig), "data-design-sheet", "1")).toBe(root);
      expect(root.all().filter(e => e.attrs?.role === "tabpanel" && !e.hidden)).toHaveLength(1);
    }
    expect(by(rig.body, "data-design-dock", "1")).toBeUndefined();   // the desktop's own stay off the page
  });

  test("More offers a new UI artboard in every preset", async () => {
    const rig = setup({ phone: true });
    const uploads = [];
    rig.S.uploadBlob = async hash => { uploads.push(hash); return true; };   // the in-page room keeps no files
    openMore(rig);
    const presets = sheet(rig).all().filter(e => e.attrs?.["data-artboard-preset"]);
    expect(presets.map(e => e.attrs["data-artboard-preset"])).toEqual(["mobile", "tablet", "desktop", "card"]);
    presets[3].click();
    await rig.settle(30);
    const made = rig.S.eds.board.doc.live().find(el => artboardOf(el));
    expect(made).toMatchObject({ width: 420, height: 620 });
    expect(uploads).toContain(artboardOf(made).astSha256);
    expect(sheet(rig).hidden).toBe(true);
  });

  test("a viewer's More has neither", () => {
    const rig = setup({ phone: true, token: "t-vi" });
    openMore(rig);
    expect(by(sheet(rig), "data-action", "design-sheet")).toBeUndefined();
    expect(sheet(rig).all().some(e => e.attrs?.["data-artboard-preset"])).toBe(false);
  });

  function openDesign(rig) { by(rig.body, "data-action", "design").click(); rig.frames(3); }

  test("a flat token takes the place of a stored gradient", () => {
    const rig = setup({ phone: true });
    rig.S.act("board", ed => ed.setAppState({ tokens: { "--color-brand": "#3b48e8" } }), { settings: true });
    const fill = { type: "linear", angle: 90, stops: [{ offset: 0, color: "#ff0000" }, { offset: 1, color: "#00ff00" }] };
    const id = addStyled(rig, styled({ customData: { style: { fill, opacity: 0.5 } } }));
    openDesign(rig);
    by(sheet(rig), "data-mobile-token", "--color-brand").click(); rig.frames(5);
    const el = rig.S.eds.board.doc.get(id);
    expect(el.backgroundColor).toBe("#3b48e8");
    expect(el.customData.style).toEqual({ opacity: 0.5 });
    rig.S.act("board", ed => ed.undo());
    expect(rig.S.eds.board.doc.get(id).customData.style.fill).toEqual(fill);
  });

  test("editing a text measures it again, and an empty text is refused", () => {
    const rig = setup({ phone: true }), size = textSize("Hi", 20, 1.25, 2);
    const id = addStyled(rig, makeElement("text", { text: "Hi", originalText: "Hi", fontSize: 20, fontFamily: 2, x: 0, y: 0, width: size.w, height: size.h, customData: { style: {} } }));
    openDesign(rig);
    const input = by(sheet(rig), "data-mobile-design-text", "1");
    input.value = "A much longer line of text"; input.fire("change", { target: input }); rig.frames(5);
    const el = rig.S.eds.board.doc.get(id);
    expect(el.text).toBe("A much longer line of text");
    expect(el.width).toBe(textSize(el.text, 20, 1.25, 2).w);
    expect(el.width).toBeGreaterThan(size.w);
    const again = by(sheet(rig), "data-mobile-design-text", "1");
    again.value = "  "; again.fire("change", { target: again }); rig.frames(5);
    expect(rig.S.eds.board.doc.get(id)).toMatchObject({ text: "A much longer line of text", isDeleted: false });
  });
});
