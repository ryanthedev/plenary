// The canvas session (web/ui/session.js): two Editors per person through the in-process reference Room,
// role gating counted at the transport (no forbidden op ever leaves), and annotators' note ownership.
import { test, expect } from "bun:test";
import { editorState } from "../../web/core/sync.js";
import { localRoom } from "../../web/adapters/transport/local.js";
import { createSession } from "../../web/core/session.js";
import { TOOLS } from "../../packages/core/editor.js";
import { browserClock } from "../../web/adapters/clock/browser.js";

const USERS = {
  "t-ada": { user: "ada", role: "owner" }, "t-bo": { user: "bo", role: "editor" },
  "t-cy": { user: "cy", role: "annotator" }, "t-di": { user: "di", role: "annotator" },
  "t-ed": { user: "ed", role: "viewer" }, "t-fi": { user: "fi", role: "commenter" },
};

// A person: a session whose transports count every op message they send, by stream.
function person(net, token, o = {}) {
  const sent = { board: 0, notes: 0, errors: 0 };
  const join = () => {
    const t = net.join();
    const send = t.send, on = t.onMessage;
    t.send = m => { if (m.t === "op" && !m.transient) sent[m.stream]++; send(m); };
    t.onMessage = fn => on(m => { if (m.t === "error") sent.errors++; if (m.t === "welcome" && o.role?.()) m = { ...m, role: o.role() }; fn(m); });
    return t;
  };
  const s = createSession({ join, token, board: "b1", client: token, user: USERS[token].user, clock: browserClock() });
  s.setSize(1000, 700);
  s.sent_ = sent;
  return s;
}
const resets = s => s.binds.board.resets + s.binds.notes.resets;

function drag(s, a, b, m = {}) { s.pointerDown(a, m); for (let i = 1; i <= 6; i++) s.pointerMove({ x: a.x + (b.x - a.x) * i / 6, y: a.y + (b.y - a.y) * i / 6 }, m); s.pointerUp(b, m); }

test("roles map to chrome; commenter reads like a viewer", () => {
  const net = localRoom({ users: USERS });
  const [ada, cy, ed, fi] = ["t-ada", "t-cy", "t-ed", "t-fi"].map(t => person(net, t));
  net.settle();
  expect([ada.role, cy.role, ed.role, fi.role]).toEqual(["presenter", "annotator", "viewer", "viewer"]);
  expect(ada.status).toBe("live");
  expect(ed.tool).toBe("hand");
});

test("presenter draws on the board with every tool; a second person sees it all", () => {
  const net = localRoom({ users: USERS });
  const ada = person(net, "t-ada"), bo = person(net, "t-bo");
  net.settle();
  const r0 = resets(ada) + resets(bo);
  let x = 40;
  for (const t of TOOLS) {
    expect(ada.setTool(t.id)).toBe(true);
    if (t.id === "text") { ada.pointerDown({ x, y: 400 }); ada.eds.board.setText("hi"); ada.eds.board.commitText(); }
    else drag(ada, { x, y: 100 }, { x: x + 50, y: 160 });
    net.settle(); x += 70;
  }
  ada.setTool("note"); ada.pointerDown({ x: 500, y: 500 }); ada.eds.notes.setText("a note"); ada.eds.notes.commitText();
  ada.setTool("highlighter"); drag(ada, { x: 100, y: 600 }, { x: 300, y: 600 });
  net.settle();
  for (const st of ["board", "notes"]) expect(editorState(bo.eds[st])).toEqual(editorState(ada.eds[st]));
  const types = new Set(editorState(bo.eds.board).elements.map(e => e.type));
  for (const t of ["rectangle", "diamond", "ellipse", "arrow", "line", "freedraw", "text", "frame"]) expect(types.has(t)).toBe(true);
  const hl = editorState(bo.eds.notes).elements.find(e => e.type === "freedraw");
  expect(hl.strokeWidth).toBe(16); expect(hl.opacity).toBe(40);
  // The highlighter's style doesn't leak into the pen.
  ada.setTool("freedraw"); expect(ada.eds.notes.style.strokeWidth).not.toBe(16);
  expect(resets(ada) + resets(bo)).toBe(r0);   // no resync after the first catch-up
  expect(ada.blocked + bo.blocked).toBe(0);
});

test("a viewer never sends an op, whatever it presses or clicks", () => {
  const net = localRoom({ users: USERS });
  const ada = person(net, "t-ada"), ed = person(net, "t-ed");
  net.settle();
  ada.setTool("rectangle"); drag(ada, { x: 100, y: 100 }, { x: 200, y: 200 }); net.settle();
  const r0 = resets(ed);
  for (const t of [...TOOLS.map(t => t.id), "note", "highlighter", "image"]) { ed.setTool(t); drag(ed, { x: 120, y: 120 }, { x: 300, y: 300 }); }
  for (const k of ["a", "v", "delete", "backspace", "c", "b", "s", "w", "g", "q", "]", "[", "enter", "escape", "left", "=", "-"]) ed.key(k, {});
  for (const k of ["z", "y", "d", "a", "g", "'", "l", "]"]) { ed.key(k, { cmd: true }); ed.key(k, { cmd: true, shift: true }); }
  ed.key("a", { alt: true }); ed.key("h", { shift: true }); ed.key(">", {});
  ed.paste("flowchart LR\n A --> B"); ed.paste("hello");
  ed.placeNote({ x: 10, y: 10 }, "x");
  ed.addPicture({ id: "f1", mimeType: "image/png", dataURL: "data:image/png;base64,iVBORw0KGgo=", width: 10, height: 10 });
  for (const st of ["board", "notes"]) ed.act(st, e => e.addLayer("x"));
  net.settle();
  expect(ed.sent_).toEqual({ board: 0, notes: 0, errors: 0 });
  expect(ed.pending).toBe(0);
  expect(resets(ed)).toBe(r0);
  expect(ed.blocked).toBe(0);
  expect(ed.tool).toBe("hand");
  // It can still look around.
  const v = { ...ed.eds.board.view }; drag(ed, { x: 100, y: 100 }, { x: 200, y: 150 });
  expect(ed.eds.board.view.x).not.toBe(v.x);
  expect(ed.eds.notes.view).toEqual(ed.eds.board.view);
});

test("an annotator writes only notes, and only its own", () => {
  const net = localRoom({ users: USERS });
  const ada = person(net, "t-ada"), cy = person(net, "t-cy"), di = person(net, "t-di");
  net.settle();
  ada.setTool("rectangle"); drag(ada, { x: 600, y: 100 }, { x: 700, y: 200 }); net.settle();
  di.setTool("note"); di.pointerDown({ x: 200, y: 400 }); di.eds.notes.setText("di's"); di.eds.notes.commitText(); net.settle();
  cy.setTool("note"); cy.pointerDown({ x: 600, y: 450 }); cy.eds.notes.setText("cy's"); cy.eds.notes.commitText(); net.settle();
  const r0 = resets(cy), before = { ...cy.sent_ };
  // Board tools aren't theirs.
  expect(cy.setTool("rectangle")).toBe(false);
  expect(cy.setTool("frame")).toBe(false);
  // Try to touch di's note: click, drag, delete, erase, double-click to edit, select all + delete, nudge.
  cy.setTool("select");
  drag(cy, { x: 200, y: 400 }, { x: 260, y: 460 });
  cy.key("delete"); cy.key("left");
  cy.key("a", { cmd: true }); cy.key("delete");
  cy.setTool("eraser"); drag(cy, { x: 150, y: 400 }, { x: 260, y: 400 });
  cy.setTool("select"); cy.pointerDown({ x: 200, y: 400 }, { clickCount: 2 }); cy.pointerUp({ x: 200, y: 400 });
  cy.key("'", { cmd: true });                           // grid is a stream setting: moderators only
  expect(cy.act("notes", e => e.addLayer("mine"), { settings: true })).toBe(false);   // so is a layer
  // ...and the board, which an annotator can't write at all.
  cy.act("board", e => e.addLayer("nope"));
  net.settle();
  expect(cy.sent_.errors).toBe(0);
  expect(cy.sent_.board).toBe(0);
  expect(resets(cy)).toBe(r0);
  expect(cy.blocked).toBe(0);
  const diNote = editorState(ada.eds.notes).elements.find(e => e.type === "text" && e.text === "di's");
  expect(diNote).toBeTruthy();
  // cy's own note was deleted by select-all + delete (its own), di's survived.
  expect(editorState(ada.eds.notes).elements.some(e => e.text === "cy's")).toBe(false);
  expect(cy.sent_.notes).toBeGreaterThan(before.notes);
  for (const st of ["board", "notes"]) expect(editorState(cy.eds[st])).toEqual(editorState(ada.eds[st]));
});

test("presenter's Select reaches notes; the view stays shared", () => {
  const net = localRoom({ users: USERS });
  const ada = person(net, "t-ada"), cy = person(net, "t-cy");
  net.settle();
  cy.setTool("note"); cy.pointerDown({ x: 300, y: 300 }); cy.eds.notes.setText("move me"); cy.eds.notes.commitText(); net.settle();
  ada.setTool("select");
  drag(ada, { x: 300, y: 300 }, { x: 400, y: 340 });
  net.settle();
  expect(ada.active).toBe("notes");
  const host = editorState(cy.eds.notes).elements.find(e => e.type === "rectangle");
  expect(Math.round(host.x)).toBe(300 - 95 + 100 - 40);
  ada.key("1", { shift: true });
  expect(ada.eds.notes.view).toEqual(ada.eds.board.view);
  expect(ada.blocked + cy.blocked + cy.sent_.errors + ada.sent_.errors).toBe(0);
});

test("the backstop drops a write that slipped past the chrome and reloads the stream", () => {
  const net = localRoom({ users: USERS });
  const ada = person(net, "t-ada"), cy = person(net, "t-cy");
  net.settle();
  cy.act("notes", e => e.addLayer("sneaky"));           // no settings flag: the chrome let it through
  net.settle();
  expect(cy.blocked).toBe(1);
  expect(cy.sent_).toEqual({ board: 0, notes: 0, errors: 0 });
  expect(cy.eds.notes.doc.layers.some(l => l.name === "sneaky")).toBe(false);
  expect(editorState(cy.eds.notes)).toEqual(editorState(ada.eds.notes));
});

test("an annotator's highlighter keeps its style after switching to the pen", () => {
  const net = localRoom({ users: USERS });
  const cy = person(net, "t-cy"), ada = person(net, "t-ada");
  net.settle();
  cy.setTool("highlighter"); drag(cy, { x: 100, y: 100 }, { x: 300, y: 100 });
  cy.setTool("freedraw"); drag(cy, { x: 100, y: 300 }, { x: 300, y: 320 });
  net.settle();
  const strokes = editorState(ada.eds.notes).elements.filter(e => e.type === "freedraw").sort((a, b) => a.y - b.y);
  expect(strokes.map(e => [e.strokeWidth, e.opacity])).toEqual([[16, 40], [2, 100]]);
});

test("a downgrade to viewer keeps the chrome, greys it, and sends nothing", () => {
  const net = localRoom({ users: USERS });
  let role = null;
  const ada = person(net, "t-ada", { role: () => role });
  net.settle();
  expect([ada.role, ada.readOnly, ada.may()]).toEqual(["presenter", false, true]);
  role = "viewer"; ada.reconnect(); net.settle();
  expect([ada.role, ada.effective, ada.readOnly, ada.may()]).toEqual(["presenter", "viewer", true, false]);
  const before = { ...ada.sent_ };
  expect(ada.setTool("rectangle")).toBe(false);
  expect(ada.setTool("note")).toBe(false);
  expect(ada.act("board", e => e.addLayer("x"))).toBe(false);
  expect(ada.act("notes", e => e.addLayer("x"))).toBe(false);
  drag(ada, { x: 100, y: 100 }, { x: 200, y: 200 });
  for (const k of ["r", "delete", "c", "q"]) ada.key(k);
  ada.key("z", { cmd: true }); ada.paste("hi"); ada.placeNote({ x: 0, y: 0 }, "x");
  net.settle();
  expect(ada.sent_).toEqual(before);
  expect(ada.blocked).toBe(0);
  expect(ada.pending).toBe(0);
});

// p6-landv L5: the note lock compares a note's author with the user the ROOM named in welcome, never the page's
// display identity (which comes from sign-in and is display-only).
test("note lock: the author is checked against welcome.user, not the display identity passed in", () => {
  const net = localRoom({ users: USERS, clock: true });
  const s = createSession({ join: () => net.join(), token: "t-cy", board: "b1", client: "cy", user: "not-cy", noteAuthor: () => "cy", clock: net.clock });
  expect(s.isMine("n1")).toBe(false);                 // before welcome: only the display identity, which isn't cy
  net.settle();
  expect(s.effective).toBe("annotator");
  expect(s.isMine("n1")).toBe(true);                  // the room says this connection is cy
  const other = createSession({ join: () => net.join(), token: "t-di", board: "b1", client: "di", user: "cy", noteAuthor: () => "cy", clock: net.clock });
  net.settle();
  expect(other.isMine("n1")).toBe(false);             // claiming "cy" for display doesn't make di the author
});

test("a comment refused by the audience lock or a mute is reported, and the rule for commenting follows the room's role", () => {
  const net = localRoom({ users: USERS }), ada = person(net, "t-ada"), cy = person(net, "t-cy"), ed = person(net, "t-ed"), fi = person(net, "t-fi");
  net.settle();
  expect([ada, cy, ed, fi].map(s => s.commentProblem()?.code ?? null)).toEqual([null, null, "forbidden", null]);
  const refused = [];
  fi.onRoom((_, ev) => { if (ev.type === "refused") refused.push([ev.code, ev.op.text]); });
  const say = (id, text) => fi.connection.record({ do: "thread", id, anchor: { point: { x: 1, y: 1 } }, text });
  const moderate = moderation => { ada.act("board", e => e.setAppState({ moderation }), { settings: true }); };
  say("c1", "before"); net.settle();
  moderate({ locked: true, mutedUsers: [] }); net.settle(); say("c2", "locked out"); net.settle();
  expect(fi.commentProblem().code).toBe("board-locked");
  expect(ada.commentProblem()).toBe(null);
  moderate({ locked: false, mutedUsers: ["fi"] }); net.settle();
  expect([fi.commentProblem().code, cy.commentProblem()]).toEqual(["user-muted", null]);
  say("c3", "muted"); net.settle();
  expect(refused).toEqual([["board-locked", "locked out"], ["user-muted", "muted"]]);
  expect(ada.connection.recordsState().threads.map(t => t.id)).toEqual(["c1"]);
  expect(fi.may()).toBe(false);                            // S.may() stays the canvas's rule: a commenter draws nothing
});

/** fi's comment refused under the lock and one accepted after it, the link gone before either answer. `turn` changes what fi is told. */
function lostAnswers({ turn = m => m, lock = true } = {}) {
  const net = localRoom({ users: USERS, clock: true }), ada = person(net, "t-ada");
  let link = null, deaf = false;
  const join = () => { const t = link = net.join(), on = t.onMessage; t.onMessage = fn => on(m => { if (!deaf) fn(turn(m)); }); return t; };
  const fi = createSession({ join, token: "t-fi", board: "b1", client: "fi", user: "fi", clock: net.clock });
  net.settle();
  const told = [], deliver = () => { while (net.step()); };     // no timers: fi's answer timeout never runs out
  fi.onRoom((_, ev) => { if (ev.type === "refused") told.push([ev.code, ev.op.do, ev.op.text, fi.status]); });
  const moderate = locked => { ada.act("board", e => e.setAppState({ moderation: { locked, mutedUsers: [] } }), { settings: true }); deliver(); };
  const say = op => { fi.connection.record(op); deliver(); };
  const thread = (id, text) => say({ do: "thread", id, anchor: { point: { x: 1, y: 1 } }, text });
  if (lock) {
    moderate(true); deaf = true;
    thread("a", "refused"); say({ do: "reply", id: "r", thread: "a", text: "and its reply" });
    moderate(false); thread("b", "accepted");
    deaf = false; link.fail();
  } else { thread("a", "saved"); thread("b", "accepted"); }
  net.settle();
  return { told, fi, net, texts: ada.connection.recordsState().threads.map(t => t.comments[0].text) };
}

test("a refused comment whose answer was lost with the link is reported after the resync, with its reply, once", () => {
  const { told, texts, fi, net } = lostAnswers();
  expect(texts).toEqual(["accepted"]);
  expect(told).toEqual([["stale", "thread", "refused", "live"], ["stale", "reply", "and its reply", "live"]]);
  fi.reconnect(); net.settle(); expect(told.length).toBe(2);
});

test("a comment answered `stale` that the board has after the resync is not reported", () => {
  let n = 0;
  const { told, texts, fi } = lostAnswers({ lock: false, turn: m => (m.t === "ack" && !n++ ? { t: "error", id: m.id, code: "stale", message: "" } : m) });
  expect([n > 0, texts, told]).toEqual([true, ["saved", "accepted"], []]);
  expect(fi.connection.recordsState().threads.length).toBe(2);
});

test("markup is notes-only, local visibility and entry-scoped history survive two-client review", () => {
  const net = localRoom({ users: USERS });
  const owner = person(net, "t-ada"), ann = person(net, "t-cy");
  net.settle();
  const a = { x: 60, y: 60 }, b = { x: 160, y: 160 };
  owner.placeNote(a, "keep");
  owner.setTool("rectangle");
  const normal = { ...owner.eds.notes.style };
  net.settle();
  expect(owner.setMarkup(true)).toBe(true);
  owner.key("z", { ctrl: true });
  expect(owner.ed.doc.live()).toHaveLength(2);
  expect(owner.act("board", e => e.setAppState({ grid: 20 }))).toBe(false);
  expect(owner.paste("no")).toBe(false);
  expect(owner.setTool("rectangle")).toBe(false);
  owner.markupColour("#ff0000");
  owner.key("m");
  drag(owner, a, b);
  net.settle();
  const marks = s => s.eds.notes.doc.visible().filter(e => e.customData?.markup);
  expect(marks(ann)[0].strokeColor).toBe("#ff0000");
  ann.setMarkupVisible(false);
  expect(marks(ann)).toHaveLength(0);
  expect(marks(owner)).toHaveLength(1);
  ann.setMarkup(true);
  ann.key("e");
  drag(ann, a, b);
  expect(ann.takeFlash()).toContain("someone");
  expect(marks(ann)).toHaveLength(1);
  owner.key("e");
  drag(owner, a, b);
  net.settle();
  expect(owner.ed.doc.live()).toHaveLength(2);
  owner.key("z", { ctrl: true });
  net.settle();
  expect(marks(ann)).toHaveLength(1);
  owner.key("a");
  drag(owner, a, b);
  expect(owner.tool).toBe("arrow");
  expect(marks(owner).find(e => e.type === "arrow").startBinding).toBeFalsy();
  owner.key("t");
  owner.pointerDown(a, { clickCount: 2 });
  owner.ed.setText("free");
  owner.setMarkup(false);
  net.settle();
  expect(marks(ann).find(e => e.type === "text").containerId).toBeFalsy();
  expect(owner.tool).toBe("rectangle");
  expect(owner.eds.notes.style).toEqual(normal);
  expect(owner.sent_.board + owner.blocked + ann.blocked).toBe(0);
});

test("markup history stops at entry for touch taps, including after leaving and entering again", () => {
  const net = localRoom({ users: USERS });
  const s = person(net, "t-bo");
  net.settle();
  const a = { x: 20, y: 20 }, b = { x: 120, y: 120 };
  const tap = count => {
    const fingers = Array.from({ length: count }, (_, i) => ({ pointerId: i + 1, pointerType: "touch", isPrimary: i === 0 }));
    for (const m of fingers) s.pointerDown(a, m);
    for (const m of fingers) s.pointerUp(a, m);
    net.settle();
  };
  s.placeNote(b, "old");
  s.setMarkup(true);
  drag(s, a, b);
  tap(2);
  expect(s.ed.doc.live()).toHaveLength(2);
  tap(2);
  expect(s.ed.doc.live()).toHaveLength(2);
  tap(3);
  expect(s.ed.doc.live()).toHaveLength(3);
  s.setMarkup(false);
  s.setMarkup(true);
  tap(2);
  s.markupHistory(false);
  expect(s.ed.doc.live()).toHaveLength(3);
  expect(s.sent_.board + s.blocked).toBe(0);
});

test("the session cancels markup when audience editing is locked, even during a stroke", () => {
  const net = localRoom({ users: USERS });
  const owner = person(net, "t-ada"), ann = person(net, "t-cy");
  net.settle();
  ann.setMarkup(true);
  ann.pointerDown({ x: 10, y: 10 });
  owner.act("board", ed => ed.setAppState({ moderation: { locked: true, mutedUsers: [] } }), { settings: true });
  net.settle();
  expect(ann.markup).toBe(false);
  expect(ann.takeFlash()).toContain("locked");
  ann.pointerUp({ x: 14, y: 25 });
  expect(ann.sent_.notes).toBe(0);
});

test("leaving Markup restores the undo stream even when Select normally targets the board", () => {
  const net = localRoom({ users: USERS }), s = person(net, "t-ada");
  net.settle();
  const a = { x: 20, y: 20 }, b = { x: 180, y: 180 };
  s.setTool("rectangle"); drag(s, a, b);
  s.placeNote(b, "sticky"); net.settle();
  const before = s.eds.notes.doc.live().length;
  s.setMarkup(true); drag(s, a, b); s.setMarkup(false);
  s.key("z", { ctrl: true }); net.settle();
  expect(s.eds.board.doc.live()).toHaveLength(1);
  expect(s.eds.notes.doc.live().length).toBeLessThan(before + 1);
});

test("hidden markup stays hidden for pinch but returns for drawing, tools, colour and erasing", () => {
  const net = localRoom({ users: USERS }), s = person(net, "t-ada");
  net.settle(); s.setMarkup(true);
  const a = { x: 20, y: 20 }, b = { x: 120, y: 20 };
  const one = { pointerId: 1, pointerType: "touch", isPrimary: true }, two = { ...one, pointerId: 2, isPrimary: false };
  s.setMarkupVisible(false);
  s.pointerDown(a, one); s.pointerDown(b, two); s.pointerMove({ x: 220, y: 20 }, two);
  s.pointerUp(b, two); s.pointerUp(a, one);
  expect(s.markupVisible).toBe(false);
  s.pointerDown(a, one); s.pointerMove(b, one);
  expect(s.markupVisible).toBe(true);
  s.pointerUp(b, one);
  s.setMarkupVisible(false); s.markupColour("#123456");
  expect(s.markupVisible).toBe(true);
  s.setMarkupVisible(false); s.key("e");
  expect(s.markupVisible).toBe(true);
  s.setMarkupVisible(false); s.pointerDown(a, one); s.pointerUp(a, one);
  expect(s.markupVisible).toBe(true);
  expect(s.ed.doc.live()).toHaveLength(0);
});
