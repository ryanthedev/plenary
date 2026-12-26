// Comment mode (web/adapters/dom/app.js setReview) on the mounted page, with a second person in the in-page room: what a
// tap, a drag, two fingers and the keys do, who may turn it on, and what ends it.
import { test, expect, afterAll } from "bun:test";
import { localRoom } from "../../web/adapters/transport/local.js";
import { createSession } from "../../web/core/session.js";
import { memoryStore } from "../../web/adapters/storage/memory.js";
import { syncCollabPort } from "../../web/adapters/collab/sync.js";
import { mountApp } from "../../web/adapters/dom/app.js";
import { createTapPan } from "../../web/core/tap-pan.js";
import { DEFAULT_KEYBINDS } from "../../web/core/settings.js";
import { makeElement } from "../../packages/core/model.js";
import { installPage, stub, restoreGlobals } from "./stub-page.js";
afterAll(restoreGlobals);

const USERS = { "t-ada": { user: "ada", role: "owner" }, "t-bo": { user: "bo", role: "owner" }, "t-cy": { user: "cy", role: "annotator" }, "t-fi": { user: "fi", role: "commenter" }, "t-vi": { user: "vi", role: "viewer" } };

/** `token`'s page; bo, headless, is the other person. `sent`: the page's ops by stream. `room.role`: the role the next welcome gives. */
function setup({ token = "t-ada", phone = false } = {}) {
  const page = installPage();
  page.doc.body.removeAttribute = k => { delete page.doc.body.attrs[k]; };
  if (phone) for (const q of ["(max-width: 640px)", "(max-width: 1023px)", "(pointer: coarse)"]) { matchMedia(q); stub.media.get(q).matches = true; }
  const net = localRoom({ users: USERS, clock: true }), sent = [], room = { role: null };
  const bo = createSession({ join: () => net.join(), token: "t-bo", board: "b1", client: "bo", user: "bo", clock: net.clock });
  bo.setSize(1200, 800);
  const user = USERS[token].user;
  const join = () => {
    const t = net.join(), send = t.send, on = t.onMessage;
    t.send = m => { if (m.t === "op" && !m.transient) sent.push(m.stream); send(m); };
    t.onMessage = fn => on(m => fn(m.t === "welcome" && room.role ? { ...m, role: room.role } : m));
    return t;
  };
  const app = mountApp({
    startSession: ({ mine, onChange }) => createSession({ join, token, board: "b1", client: user, user, mine, onChange, clock: net.clock }),
    net: { kind: "local", put() {}, onFile() {} }, board: "b1", me: { user, name: user, role: null }, prefs: memoryStore(), theme: "light", clock: net.clock,
    collab: (S, o) => syncCollabPort(S, { name: user, frame: fn => net.clock.set(fn, 16), ...o }),
  });
  const step = (n = 2) => { for (let i = 0; i < n; i++) { while (net.step()); net.advance(16); while (net.step()); const q = stub.frames; stub.frames = []; for (const fn of q) fn(); } };
  step(3);
  bo.act("board", ed => ed.transact(tx => { tx.add(makeElement("rectangle", { id: "shot", x: 0, y: 0, width: 400, height: 300, backgroundColor: "#ffffff", fillStyle: "solid" })); return true; }));
  step(20); app.S.setView({ x: 0, y: 0, scale: 1 }); step();
  const all = pred => page.doc.body.all().filter(pred), cls = c => all(e => e.classList.contains(c));
  const ev = (x, y, o = {}) => ({ clientX: x, clientY: y, pointerId: 1, pointerType: "touch", isPrimary: true, button: 0, ...o });
  const fire = (t, x, y, o) => { page.board.fire(t, ev(x, y, o)); };
  const tap = (x, y, o) => { fire("pointerdown", x, y, o); fire("pointerup", x, y, o); step(); };
  const key = (k, o = {}) => { page.doc.fire("keydown", { key: k, code: "", ...o }); step(); };
  const field = () => all(e => e.tagName === "TEXTAREA" && e.getAttribute("aria-label") === "Comment")[0];
  const send = text => { field().value = text; all(e => e.tagName === "BUTTON" && e.classList.contains("mp2-comment-send") && e.textContent === "Comment")[0].click(); step(3); };
  const threads = () => bo.connection.recordsState().threads;
  const view = () => ({ ...app.S.eds.board.view });
  const moderate = moderation => { bo.act("board", e => e.setAppState({ moderation }), { settings: true }); step(20); };
  const button = () => page.byId.dock.all().find(e => e.getAttribute("data-review-toggle"));
  sent.length = 0;
  return { page, app, S: app.S, ui: app.ui, collab: app.collab, bo, net, step, room, sent, all, cls, fire, tap, key, field, send, threads, view, moderate, button };
}

test("tap, type, send: the other person gets the thread on the tapped spot; the mode, the view and the tool stay", () => {
  const x = setup({ token: "t-fi", phone: true });
  const before = x.view(), tool = x.S.tool;
  x.button().click(); x.step();
  expect([x.ui.review, x.button().getAttribute("aria-pressed"), x.page.doc.body.getAttribute("data-review")]).toEqual(["comment", "true", "comment"]);
  x.tap(100, 75);
  expect(x.cls("draft").length).toBe(1);
  expect(x.page.board.fire("touchend").defaultPrevented).toBe(true);             // no click follows onto the sheet's backdrop
  expect(x.page.doc.body.classList.contains("comment-field")).toBe(true);
  x.send("too small");
  expect(x.threads().map(t => [t.anchor.element, t.anchor.spot, t.comments[0].text])).toEqual([["shot", { x: 0.25, y: 0.25 }, "too small"]]);
  expect([x.ui.review, x.collab.state.open, x.view(), x.cls("mp2-sheet").length, x.page.doc.body.classList.contains("comment-field")]).toEqual(["comment", null, before, 0, false]);
  expect(x.cls("pin").length).toBe(1);
  x.tap(300, 200); x.send("and this");
  expect(x.threads().length).toBe(2);
  x.button().click(); x.step();                                                  // the active button leaves
  expect([x.ui.review, x.S.tool, x.page.doc.body.getAttribute("data-review")]).toEqual([null, tool, null]);
  expect(new Set(x.sent)).toEqual(new Set(["records"]));
});

test("a drag pans, two fingers pinch: neither leaves a pin, nor does a cancelled press", () => {
  const x = setup({ phone: true }); x.button().click(); x.step();
  x.fire("pointerdown", 100, 100); x.fire("pointermove", 160, 130); x.fire("pointerup", 160, 130); x.step();
  expect(x.view()).toEqual({ x: 60, y: 30, scale: 1 });
  x.fire("pointerdown", 100, 100); x.fire("pointerdown", 200, 100, { pointerId: 2, isPrimary: false });
  x.fire("pointermove", 300, 100, { pointerId: 2, isPrimary: false });
  x.fire("pointerup", 300, 100, { pointerId: 2, isPrimary: false }); x.fire("pointerup", 100, 100); x.step();
  expect(x.view().scale).toBe(2);
  // A quick tap with two fingers is Undo elsewhere; here it is nothing.
  x.fire("pointerdown", 100, 100); x.fire("pointerdown", 200, 100, { pointerId: 2, isPrimary: false }); x.fire("pointerup", 200, 100, { pointerId: 2, isPrimary: false }); x.fire("pointerup", 100, 100);
  x.fire("pointerdown", 100, 100); x.fire("pointercancel", 100, 100); x.step();
  expect([x.collab.state.compose, x.sent]).toEqual([null, []]);
});

test("a finger on a pin counts as a finger: with one on the board it leaves no pin, in either order", () => {
  const x = setup({ phone: true }); x.button().click(); x.step(); x.tap(100, 75); x.send("one");
  const pin = x.cls("pin")[0], second = { pointerId: 2, isPrimary: false };
  const onPin = (t, px, py, o) => { const e = { target: pin, pointerType: "touch", pointerId: 1, isPrimary: true, button: 0, clientX: px, clientY: py, ...o }; if (t === "pointerdown") pin.fire(t, e); else x.page.doc.fire(t, e); };
  x.fire("pointerdown", 300, 200); onPin("pointerdown", 110, 60, second); x.fire("pointerup", 300, 200); onPin("pointerup", 110, 60, second); x.step();
  expect(x.collab.state.compose).toBe(null);
  onPin("pointerdown", 110, 60); x.fire("pointerdown", 300, 200, second); x.fire("pointerup", 300, 200, second); onPin("pointerup", 110, 60); x.step();
  expect(x.collab.state.compose).toBe(null);
  // They pinch too; the browser taking one back ends it.
  const was = x.view().scale;
  x.fire("pointerdown", 300, 60); onPin("pointerdown", 100, 60, second); onPin("pointermove", 200, 60, second); expect(x.view().scale).toBeCloseTo(was / 2, 6);
  onPin("pointercancel", 200, 60, second); x.fire("pointerup", 300, 60); x.step();
  expect(x.collab.state.compose).toBe(null);
  // One finger on a pin is still a press on the pin: it moves nothing and opens the thread.
  const view = x.view();
  onPin("pointerdown", 110, 60); onPin("pointermove", 160, 90); onPin("pointerup", 160, 90); pin.click(); x.step();
  expect([x.view(), x.collab.state.open, x.collab.state.compose]).toEqual([view, pin.getAttribute("data-thread"), null]);
  x.collab.openThread(null); x.tap(300, 200); expect(x.collab.state.compose).not.toBe(null);   // and the next tap is a tap
});

test("nothing but records is written: keys, paste, right-click, a long press and a link do nothing to the board", () => {
  const x = setup();
  x.S.act("board", ed => ed.transact(tx => { tx.add(makeElement("rectangle", { id: "mine", x: 20, y: 20, width: 100, height: 60, link: "https://example.com/", backgroundColor: "#ffffff" })); return true; }));
  x.S.eds.board.select(["mine"]); x.step(); x.sent.length = 0;
  let opened = 0; const open = globalThis.open; globalThis.open = () => { opened++; };
  try {
    x.key("j"); expect(x.ui.review).toBe("comment");
    expect(x.S.eds.board.sel.size).toBe(0);
    const doc = JSON.stringify(x.S.eds.board.doc.live());
    for (const k of ["Delete", "Backspace", "c", "b", "s", "g", "q", "Enter", "ArrowLeft", "]", "["]) x.key(k);
    for (const k of ["z", "y", "a", "d", "g", "'"]) for (const shiftKey of [false, true]) x.key(k, { metaKey: true, shiftKey });
    x.page.doc.fire("paste", { clipboardData: { files: [], getData: () => "hello" } });
    x.page.doc.fire("cut", { clipboardData: { setData() {} } });
    x.page.board.fire("contextmenu", { clientX: 50, clientY: 50 });
    expect(x.cls("ctx-menu").filter(e => !e.hidden)).toEqual([]);
    x.fire("pointerdown", 50, 50, { button: 2, pointerType: "mouse" }); x.fire("pointerup", 50, 50, { button: 2, pointerType: "mouse" }); x.step();
    expect(x.collab.state.compose).toBe(null);
    x.fire("pointerdown", 50, 50); x.net.advance(600); x.step(); expect(x.ui.sheet).toBe(null);
    x.fire("pointerup", 50, 50); x.step();
    expect(x.collab.state.compose.on).toEqual({ stream: "board", element: "mine" });       // the tap commented on the link's shape
    expect([JSON.stringify(x.S.eds.board.doc.live()), x.S.eds.board.sel.size, opened, x.sent, x.S.toolLock()]).toEqual([doc, 0, 0, [], false]);
  } finally { globalThis.open = open; }
});

test("no button pastes or inserts either: the More sheet, the top bar, the panel, the notes list and the dialogs", async () => {
  const x = setup({ phone: true }), had = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let reads = 0, picked = 0;
  Object.defineProperty(globalThis, "navigator", { value: { clipboard: { readText: async () => { reads++; return "hello"; } } }, configurable: true, writable: true });
  x.page.byId.picker.click = () => { picked++; };
  const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); x.step(); };
  const more = () => { if (x.ui.sheet !== "tools") { x.page.byId.dock.all().find(e => e.getAttribute("data-dock-more")).click(); x.step(); } return x.page.byId.sheet; };
  const by = (root, k, v) => root().all().find(e => e.tagName === "BUTTON" && e.getAttribute(k) === v), top = () => x.page.byId.topbar;
  const routes = [
    [more, "data-action", "paste"], [more, "data-action", "media"], [more, "aria-label", "Insert swimlane"], [more, "aria-label", "Insert table"],
    [more, "aria-label", "Embed URL"], [more, "aria-label", "Import .excalidraw"], [more, "aria-label", "Toggle grid"],
    [top, "data-action", "paste"], [top, "aria-label", "Import .excalidraw"], [top, "aria-label", "Mermaid"], [top, "aria-label", "Insert swimlane"],
    [top, "aria-label", "Insert table"], [top, "aria-label", "Embed URL"], [top, "aria-label", "Toggle grid"],
  ];
  try {
    for (const [root, k, v] of routes) expect([v, by(root, k, v).disabled]).toEqual([v, false]);
    x.ui.sheet = null; x.button().click(); x.step(); x.sent.length = 0;
    const doc = JSON.stringify(x.S.eds.board.doc.live());
    for (const [root, k, v] of routes) {
      const b = by(root, k, v);
      expect([v, b.disabled]).toEqual([v, true]);
      if (v !== "Embed URL" && v !== "Mermaid") { b.disabled = false; b.click(); await settle(); }          // pressed all the same (a press that was under way)
    }
    expect(x.page.byId.toast.textContent).toMatch(/^Comment mode: nothing is /);
    x.page.byId.picker.files = [{ name: "a.png", type: "image/png" }]; x.page.byId.picker.fire("change");
    x.page.byId.canvas.fire("drop", { dataTransfer: { files: [{ name: "a.png", type: "image/png" }] }, clientX: 5, clientY: 5 });
    // A dialog that was open already.
    x.app.openDialog("mermaid"); x.step();
    expect(x.page.byId.dialogs.all().find(e => e.classList.contains("primary")).disabled).toBe(true);
    x.key("Escape"); x.ui.dialog = null; x.ui.sheet = "panel"; x.ui.library = [{ id: "i", name: "Box", elements: [makeElement("rectangle", { id: "b", width: 10, height: 10 })] }]; x.app.setPanel({ type: "tab", id: "library" }); x.step();
    const lib = x.page.byId.sheet.all().filter(e => /^Insert Box/.test(e.getAttribute("title") ?? ""));
    expect(lib.length).toBeGreaterThan(0);
    for (const b of lib) { expect(b.disabled).toBe(true); b.disabled = false; b.click(); }
    x.ui.sheet = "notes"; x.app.setPanel({ type: "open" }); x.step();
    expect(x.page.byId.sheet.all().some(e => e.tagName === "TEXTAREA")).toBe(false);
    expect([reads, picked, JSON.stringify(x.S.eds.board.doc.live()), x.S.eds.notes.doc.live().length, Boolean(x.S.eds.board.grid), x.sent]).toEqual([0, 0, doc, 0, false, []]);
    // Out of the mode they work again.
    x.ui.sheet = null; x.ui.review = "comment"; x.button().click(); x.step();
    by(more, "data-action", "media").click(); x.step(); expect(picked).toBe(1);
    by(more, "aria-label", "Insert table").click(); x.step(); expect(x.sent).toContain("board");
  } finally { if (had) Object.defineProperty(globalThis, "navigator", had); }
});

test("with a thread open a tap only closes it; Escape closes the composer first, then leaves", () => {
  const x = setup(); x.key("j");
  x.tap(100, 75); x.send("one");
  const pin = x.cls("pin")[0]; pin.click(); x.step();
  expect(x.collab.state.open).toBe(pin.getAttribute("data-thread"));
  x.tap(300, 250);
  expect([x.collab.state.open, x.collab.state.compose]).toEqual([null, null]);
  x.tap(300, 250); expect(x.collab.state.compose).not.toBe(null);
  x.key("Escape"); expect([x.collab.state.compose, x.ui.review]).toEqual([null, "comment"]);
  x.key("Escape"); expect(x.ui.review).toBe(null);
});

test("it goes to Draw and clears a paused cue; Animate, Present and playback leave it; a tool leaves it for that tool", () => {
  const x = setup(); x.S.setTool("ellipse");
  const mode = id => x.page.byId.topbar.all().find(e => e.getAttribute("data-mode") === id);
  mode("animate").click(); x.step(); x.S.eds.board.seekTo(0); expect(x.S.eds.board.time()).toBe(0);
  x.key("j");
  expect([x.ui.workspaceMode, x.S.eds.board.time(), x.ui.review]).toEqual(["draw", null, "comment"]);
  mode("present").click(); x.step(); expect([x.ui.review, x.S.tool]).toEqual([null, "ellipse"]);
  x.key("j"); x.S.eds.board.seekTo(0); x.step(20); expect(x.ui.review).toBe(null);
  x.key("j"); x.key("r"); expect([x.ui.review, x.S.tool]).toEqual([null, "rectangle"]);
  x.key("j"); x.key("j", { metaKey: true }); expect(x.ui.review).toBe("comment");           // Mod+J is still Views
  expect([DEFAULT_KEYBINDS["action.comment"], DEFAULT_KEYBINDS["action.views"]]).toEqual(["J", "Mod+J"]);
});

test("a viewer is offered no way in; the lock, a mute or another role ends the mode and says why, and the text stays", () => {
  const v = setup({ token: "t-vi", phone: true });
  expect(v.button()).toBeUndefined();
  v.key("j"); expect(v.ui.review).toBe(null);
  v.fire("pointerdown", 700, 600); v.net.advance(500); v.step(); expect(v.ui.sheet).toBe(null);

  const x = setup({ token: "t-fi", phone: true }), toast = () => x.page.byId.toast.textContent;
  x.button().click(); x.step(); x.tap(100, 75); x.field().value = "half";
  x.moderate({ locked: true, mutedUsers: [] });
  expect([x.ui.review, toast()]).toEqual([null, "Comment mode is off. You can't comment now: the presenter has locked audience edits."]);
  expect(x.field().value).toBe("half");
  x.collab.dismiss(); x.step();
  expect(x.button().getAttribute("aria-disabled")).toBe("true");
  x.button().click(); x.step(); expect(x.ui.review).toBe(null);
  x.moderate({ locked: false, mutedUsers: [] }); x.button().click(); x.step(); expect(x.ui.review).toBe("comment");
  x.moderate({ locked: false, mutedUsers: ["fi"] }); expect(x.ui.review).toBe(null);
  x.moderate({ locked: false, mutedUsers: [] }); x.button().click(); x.step();
  x.room.role = "viewer"; x.S.reconnect(); x.net.advance(1000); x.step(20);
  expect([x.ui.review, x.button()]).toEqual([null, undefined]);
});

test("a comment that crossed the lock on its way comes back to the composer", () => {
  const x = setup({ token: "t-cy", phone: true }); x.button().click(); x.step(); x.tap(100, 75);
  x.bo.act("board", e => e.setAppState({ moderation: { locked: true, mutedUsers: [] } }), { settings: true });
  x.send("crossed"); x.step(5);
  expect(x.threads()).toEqual([]);
  expect(x.field().value).toBe("crossed");
  expect(x.collab.state.toast).toBe("Not saved: the presenter has locked audience edits");
});

test("a tap through a highlighter stroke is a comment on what is under it", () => {
  const x = setup();
  x.S.act("notes", n => n.transact(tx => { tx.add(makeElement("freedraw", { id: "ink", x: 50, y: 75, points: [[0, 0], [100, 0]], strokeWidth: 16 })); return true; }));
  x.S.act("notes", n => n.transact(tx => { tx.add(makeElement("freedraw", { id: "far", x: 700, y: 600, points: [[0, 0], [100, 0]], strokeWidth: 16 })); return true; }));
  x.key("j"); x.tap(100, 75); expect(x.collab.state.compose.on).toEqual({ stream: "board", element: "shot" });
  x.key("Escape"); x.tap(750, 600); expect(x.collab.state.compose.on).toEqual({ stream: "notes", element: "far" });
});

test("a long press on empty board offers Add comment, but not under a drawing tool; the Comments list's button turns the mode on", () => {
  const x = setup({ phone: true });
  x.S.setTool("freedraw"); x.fire("pointerdown", 700, 600); x.net.advance(500); x.step(); expect(x.ui.sheet).toBe(null);
  x.fire("pointercancel", 700, 600); x.S.setTool("hand");
  x.fire("pointerdown", 700, 600); x.net.advance(500); x.step();
  const rows = () => x.page.byId.sheet.all().filter(e => e.getAttribute("data-sheet-action"));
  expect(rows().map(e => e.getAttribute("data-sheet-action"))).toEqual(["comment"]);
  rows()[0].click(); x.fire("pointerup", 700, 600); x.step();
  expect(x.collab.state.compose).toEqual({ x: 700, y: 600, on: null });
  x.collab.dismiss(); x.step();
  x.page.byId.dock.all().find(e => e.getAttribute("data-dock-discuss")).click(); x.step();
  x.page.byId.sheet.all().find(e => e.tagName === "BUTTON" && e.textContent.startsWith("Comments")).click(); x.step();
  x.page.byId.sheet.all().find(e => e.classList.contains("collab-add")).click(); x.step();
  expect([x.ui.sheet, x.ui.review]).toEqual([null, "comment"]);
});

test("createTapPan: a tap is one pointer inside the slop; a lost release starts over", () => {
  let view = { x: 0, y: 0, scale: 1 }; const taps = [];
  const t = createTapPan({ getView: () => view, setView: v => { view = v; }, slop: () => 5, minScale: 0.5, maxScale: 3, onTap: p => taps.push(p) });
  t.down(1, { x: 10, y: 10 }); t.move(1, { x: 12, y: 12 }); t.up(1, { x: 13, y: 12 }); expect([taps.length, view.x]).toEqual([1, 0]);
  t.down(1, { x: 10, y: 10 }, { tap: false }); t.up(1, { x: 10, y: 10 }); expect(taps.length).toBe(1);
  t.down(1, { x: 10, y: 10 }, { primary: true }); t.down(5, { x: 40, y: 40 }, { primary: true }); t.up(5, { x: 40, y: 40 }); expect(taps.length).toBe(2);
  t.down(1, { x: 0, y: 0 }); t.move(1, { x: 20, y: 0 }); t.move(1, { x: 0, y: 0 }); t.up(1, { x: 0, y: 0 }); expect(taps.length).toBe(2);   // out and back is a drag
  // A pinch keeps what is between the fingers there, and stops at the zoom limit; the finger left over pans.
  view = { x: 0, y: 0, scale: 1 }; t.down(1, { x: 0, y: 0 }); t.down(2, { x: 100, y: 0 }); t.move(2, { x: 1000, y: 0 });
  expect(view.scale).toBe(3); expect((50 + view.x) * 3).toBeCloseTo(500, 6);
  t.up(1, { x: 0, y: 0 }); const at = view.x; t.move(2, { x: 1030, y: 0 }); expect(view.x).toBeCloseTo(at + 10, 6);
  t.up(2, { x: 1030, y: 0 }); expect(taps.length).toBe(2);
});

test("Markup switches directly with Comment, clears paused time, and drops a stroke for pinch", () => {
  const x = setup({ phone: true });
  x.S.setTool("ellipse");
  x.S.eds.board.seekTo(0);
  x.key("x");
  expect([x.ui.review, x.S.tool, x.S.eds.board.time()]).toEqual(["markup", "freedraw", null]);
  x.key("r");
  x.fire("pointerdown", 10, 20);
  x.fire("pointermove", 100, 80);
  const second = { pointerId: 2, isPrimary: false };
  x.fire("pointerdown", 150, 90, second);
  x.fire("pointermove", 200, 100, second);
  x.fire("pointerup", 200, 100, second);
  x.fire("pointerup", 100, 80);
  x.step();
  expect(x.sent).toEqual([]);
  expect(x.S.ed.doc.live()).toHaveLength(0);
  x.key("j");
  expect(x.ui.review).toBe("comment");
  x.key("x");
  x.key("Escape");
  expect([x.ui.review, x.S.tool]).toEqual([null, "ellipse"]);
});

test("audience lock ends markup and viewer can toggle visibility only", () => {
  const x = setup({ token: "t-cy" });
  x.key("x");
  expect(x.ui.review).toBe("markup");
  x.moderate({ locked: true, mutedUsers: [] });
  expect(x.ui.review).toBe(null);
  const v = setup({ token: "t-vi" });
  v.key("x");
  expect(v.ui.review).toBe(null);
  v.all(e => e.getAttribute("aria-label") === "Hide markup")[0].click();
  expect(v.S.markupVisible).toBe(false);
});

test("hiding markup hides only its pins and removes it from selection and picking", () => {
  const x = setup({ phone: true });
  x.key("x");
  x.fire("pointerdown", 500, 120);
  x.fire("pointermove", 600, 120);
  x.fire("pointerup", 600, 120);
  x.step();
  const n = x.S.eds.notes;
  const id = n.doc.live()[0].id;
  x.key("j"); x.tap(550, 120); x.send("stroke");
  x.tap(100, 75); x.send("board");
  expect(x.cls("pin")).toHaveLength(2);
  x.key("j");
  n.select([id]);
  const toggle = label => { x.all(e => e.getAttribute("aria-label") === label)[0].click(); x.step(); };
  toggle("Hide markup");
  expect(n.sel.size).toBe(0);
  expect(x.cls("pin")).toHaveLength(1);
  x.key("j"); x.tap(550, 120);
  expect(x.collab.state.compose.on).toBeNull();
  x.collab.dismiss(); x.step();
  toggle("Markup hidden, Show");
  expect(x.cls("pin")).toHaveLength(2);
  expect(x.sent).not.toContain("board");
});

test("native Colour controls survive a remote note and apply live and final picks", () => {
  const x = setup({ phone: true });
  x.key("x");
  const inputs = () => x.all(e => e.tagName === "INPUT" && e.getAttribute("aria-label") === "Colour");
  const controls = inputs();
  expect(controls).toHaveLength(2);
  for (const input of controls) {
    expect(input.getAttribute("type")).toBe("color");
    expect(input.hidden).toBe(false);
    input.focus();
    input.value = "#123456"; input.fire("input");
    expect(x.S.ed.style.strokeColor).toBe("#123456");
    x.bo.placeNote({ x: 50, y: 60 }, "review"); x.step(22);
    expect(inputs().includes(input)).toBe(true);
    input.value = "#abcdef"; input.fire("change");
    expect(x.S.ed.style.strokeColor).toBe("#abcdef");
  }
});

test("after a pick, a focused Colour control still takes the tool keys and Escape", () => {
  const x = setup();
  x.key("x");
  const colour = x.all(e => e.tagName === "INPUT" && e.getAttribute("aria-label") === "Colour")[0];
  colour.focus();
  x.key("t", { target: colour });
  expect(x.S.tool).toBe("text");
  colour.focus();
  x.key("Escape", { target: colour });
  expect([x.ui.review, x.S.markup]).toEqual([null, false]);
});

for (const markup of [false, true]) test(`phone Text focuses inside the tap and commits on blur (markup=${markup})`, () => {
  const x = setup({ phone: true }), ink = x.page.byId.ink;
  if (markup) x.key("x");
  x.S.setTool("text");
  x.fire("pointerdown", 500, 120); x.fire("pointerup", 500, 120);
  x.page.board.fire("touchend");
  expect(x.page.doc.activeElement === ink).toBe(true);
  expect(x.page.doc.body.classList.contains("ink-field")).toBe(true);
  ink.value = "keep"; ink.fire("input"); ink.fire("blur"); x.step();
  expect(x.page.doc.body.classList.contains("ink-field")).toBe(false);
  expect(x.S.eds[markup ? "notes" : "board"].doc.live().some(e => e.text === "keep")).toBe(true);
});

for (const menu of ["moreOpen", "statusOpen"]) test(`Escape closes ${menu}, then unfocused Text, then Markup`, () => {
  const x = setup();
  x.key("x");
  x.ui[menu] = true;
  x.key("Escape");
  const state = () => [x.ui.review, x.page.doc.body.getAttribute("data-review"), x.S.markup];
  expect(state()).toEqual(["markup", "markup", true]);
  expect(x.ui[menu]).toBe(false);
  x.key("t"); x.fire("pointerdown", 450, 100); x.fire("pointerup", 450, 100);
  x.S.ed.setText("keep"); x.page.board.focus(); x.key("Escape");
  expect(x.S.textEditor()).toBeFalsy();
  expect(x.S.eds.notes.doc.live().some(e => e.text === "keep")).toBe(true);
  expect(state()).toEqual(["markup", "markup", true]);
  x.key("Escape");
  expect(state()).toEqual([null, null, false]);
});

for (const tool of ["eraser", "freedraw"]) test(`pin hit areas are inert during a two-finger ${tool} gesture`, () => {
  const x = setup({ phone: true });
  x.key("j"); x.tap(240, 100); x.send("pin");
  x.bo.setMarkup(true);
  x.bo.pointerDown({ x: 30, y: 90 }); x.bo.pointerMove({ x: 100, y: 90 }); x.bo.pointerUp({ x: 100, y: 90 });
  x.step(20);
  x.key("x"); x.S.setTool(tool);
  const pins = x.cls("collab-pins")[0], second = { pointerId: 2, isPrimary: false };
  expect(x.cls("pin")).toHaveLength(1);
  expect(pins.inert).toBe(true);
  x.fire("pointerdown", 50, 90); x.fire("pointermove", 80, 90);
  x.fire("pointerdown", 250, 90, second); x.fire("pointermove", 350, 90, second);
  x.fire("pointerup", 350, 90, second); x.fire("pointerup", 80, 90); x.step(20);
  expect(x.view().scale).toBeGreaterThan(1);
  expect(x.bo.ed.doc.live()).toHaveLength(1);
  expect(x.sent).not.toContain("notes");
  x.key("j");
  expect(pins.inert).toBe(false);
});
