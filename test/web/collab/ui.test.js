// The collab UI over the fake port, in a fake DOM where every HTML sink throws.
import { test, expect, beforeEach, afterAll } from "bun:test";
import { installDom, byClass, button } from "./fake-dom.js";
import { mountCollab } from "../../../web/adapters/dom/collab/ui.js";
import { createFakePort } from "../../../web/adapters/collab/fake.js";
import { announced } from "../../../web/adapters/dom/focus.js";
import { fakeClock } from "./clock.js";
import { bottomOverlap } from "../../../web/adapters/dom/collab/inset.js";

const EVIL = `<img src=x onerror="alert(1)">`, EVIL2 = `</p><script>alert(2)</script>`;
const ALLOWED = new Set(["DIV", "SPAN", "BUTTON", "B", "P", "HEADER", "H3", "TEXTAREA"]);
const view = { toScreen: p => ({ x: p.x, y: p.y }), toWorld: p => p, scale: 1 };
let dom;
beforeEach(() => { dom = installDom(); });
const nodeWas = Object.getOwnPropertyDescriptor(globalThis, "Node");
afterAll(() => { if (nodeWas) Object.defineProperty(globalThis, "Node", nodeWas); else delete globalThis.Node; });

function setup(role = "annotator", o = {}, ui = {}) {
  const clock = fakeClock();
  const port = createFakePort({ role, me: { user: "me", name: "Jordan P.", client: "me-1" }, now: clock.now, elements: { "board:ship": { x: 100, y: 100, width: 80, height: 40 } }, ...o });
  let n = 0;
  const collab = mountCollab({ root: dom.root, port, view, clock: { ...clock, raf: fn => clock.setTimer(fn, 16) }, idGen: () => `id${++n}`, ...ui });
  return { clock, port, collab };
}

test("hostile names, comment text and note text never reach the DOM as HTML", () => {
  const { port, collab } = setup("editor", {
    notes: [{ id: "n1", type: "rectangle", x: 0, y: 0, width: 10, height: 10, backgroundColor: "url(http://evil/x)", strokeColor: "#000" }, { id: "l1", type: "text", containerId: "n1", text: EVIL2, x: 0, y: 0 }],
    noteAuthors: { n1: "mal" },
  });
  port.here({ writers: [{ user: "mal", name: EVIL, role: "annotator" }], writerCount: 1, viewers: 3 });
  port.remote({ do: "thread", id: "t", anchor: { point: { x: 5, y: 5 } }, text: EVIL2 }, "mal", EVIL, "annotator");
  port.remote({ do: "react", id: "t", emoji: EVIL.slice(0, 30), on: true }, "mal", EVIL, "annotator");
  collab.openThread("t"); collab.showDrawer("notes");
  const all = [dom.root, collab.parts.avatars, collab.parts.drawer, collab.parts.emotes].flatMap(r => r.all());
  for (const el of all) expect(ALLOWED.has(el.tagName)).toBe(true);
  const text = all.map(e => e.textContent).join("\n");
  expect(text).toContain(EVIL2);                         // shown, as text
  expect(collab.parts.drawer.textContent).toContain(EVIL);
  expect(dom.root.textContent).toContain(EVIL.slice(0, 30));
  // Titles hold names as attribute text; no event-handler attribute was ever set (the fake throws on one).
  expect(collab.parts.avatars.find(e => e.getAttribute("title") === EVIL)).toBeTruthy();
  // A note color that isn't plain hex never reaches a style.
  const sw = collab.parts.drawer.find(e => e.hasClass("sw"));
  expect(sw.style.getPropertyValue("background")).toBe("#adb5bd");
  collab.destroy();
});

test("the count beside the avatars is VIEWERS only: two writers and no viewers read 0 viewers, one reads 1 viewer", () => {
  const { port, collab } = setup();
  const two = [{ user: "dev:ada", name: "ada", role: "owner" }, { user: "dev:bo", name: "bo", role: "editor" }];
  port.here({ writers: two, writerCount: 2, viewers: 0 });
  const w = () => byClass(collab.parts.avatars, "watching")[0];
  expect(w().textContent).toBe("0 viewers");
  expect(byClass(collab.parts.avatars, "av").length).toBe(2);
  port.here({ writers: two, writerCount: 2, viewers: 1 });
  expect(w().textContent).toBe("1 viewer");
  collab.destroy();
});

test("avatar row: ≤ 5 avatars, +N for the rest, viewers counted; stale when not live", () => {
  const { port, collab } = setup();
  port.here({ writers: [...Array(12).keys()].map(i => ({ user: `u${i}`, name: `User ${i}`, role: i < 2 ? "editor" : "annotator" })), writerCount: 42, viewers: 12408 });
  const a = collab.parts.avatars;
  expect(byClass(a, "av").filter(e => !e.hasClass("more")).length).toBe(5);
  expect(byClass(a, "more")[0].textContent).toBe("+37");
  expect(byClass(a, "watching")[0].textContent).toBe("12,408 viewers");
  port.setStatus("connecting");
  expect(a.hasClass("stale")).toBe(true);
  collab.destroy();
});

test("emote bar: viewers send but never float; writers float; disabled when not live", () => {
  const v = setup("viewer");
  button(v.collab.parts.emotes, "👍").click();
  expect(v.port.sent.map(m => [m.k, m.e])).toEqual([["emote", "👍"]]);
  expect(byClass(v.collab.layer, "collab-float")).toEqual([]);
  v.port.emotes({ counts: { "👍": 1200, "👏": 3 } });
  expect(button(v.collab.parts.emotes, "👍").textContent).toBe("👍1.2k");
  v.port.setStatus("connecting");
  expect(v.collab.parts.emotes.findAll(e => e.tagName === "BUTTON").every(b => b.disabled)).toBe(true);
  v.collab.destroy();
  dom = installDom();
  const w = setup("annotator");
  button(w.collab.parts.emotes, "🎉").click();
  expect(byClass(w.collab.layer, "collab-float").map(e => e.textContent)).toEqual(["🎉"]);
  w.clock.advance(3000);
  expect(byClass(w.collab.layer, "collab-float")).toEqual([]);
  // ✨ opens the full fixed set
  button(w.collab.parts.emotes, "✨").click();
  expect([...byClass(w.collab.layer, "collab-picker")[0].children].map(b => b.textContent)).toEqual(["👍", "❤️", "😂", "🎉", "👏", "😮", "🙏", "🔥"]);
  w.collab.destroy();
});

test("comment on an element: compose, send, pending pin, ack, reply and react through the port", () => {
  const { port, collab } = setup("commenter");
  expect(collab.startComment({ x: 120, y: 130 }, { stream: "board", element: "ship" })).toBe(true);
  const field = dom.root.find(e => e.tagName === "TEXTAREA");
  field.value = "Is Jan 14 locked?";
  button(dom.root, "Comment").click();
  expect(port.log.map(l => l.op)).toEqual([{ do: "thread", id: "id1", anchor: { stream: "board", element: "ship", x: 120, y: 130, spot: { x: 0.25, y: 0.75 } }, text: "Is Jan 14 locked?" }]);
  let pin = byClass(dom.root, "pin")[0];
  expect(pin.hasClass("pending")).toBe(true);
  expect([pin.style.getPropertyValue("left"), pin.style.getPropertyValue("top")]).toEqual(["120px", "102px"]);
  port.ackAll();
  pin = byClass(dom.root, "pin")[0];
  expect(pin.hasClass("pending")).toBe(false);
  // The element moves: the pin follows on layout, on the spot that was tapped.
  port.setElement("board", "ship", { x: 300, y: 300, width: 80, height: 40 }); collab.layout();
  expect(byClass(dom.root, "pin")[0].style.getPropertyValue("left")).toBe("320px");
  expect(byClass(dom.root, "pin")[0].style.getPropertyValue("top")).toBe("302px");
  // Reply with Enter, react, resolve.
  const reply = dom.root.find(e => e.tagName === "TEXTAREA" && e.getAttribute("aria-label") === "Reply");
  reply.value = "second"; reply.dispatch("keydown", { key: "Enter" });
  button(dom.root, "＋").click(); button(byClass(dom.root, "collab-reactrow")[0], "🔥").click();
  button(dom.root, "✓ Resolve").click();
  expect(port.log.slice(1).map(l => l.op)).toEqual([
    { do: "reply", id: "id2", thread: "id1", text: "second" },
    { do: "react", id: "id1", emoji: "🔥", on: true },
    { do: "resolve", id: "id1" },
  ]);
  expect(byClass(dom.root, "pin")[0].textContent).toBe("✓");
  // Deleting the element detaches the thread.
  port.setElement("board", "ship", null); collab.layout();
  expect(byClass(dom.root, "pin")[0].hasClass("detached")).toBe(true);
  collab.destroy();
});

test("a pin's tip is on its spot: ui.js alone lifts the pin, so no stylesheet may shift it again", async () => {
  for (const css of ["style.css", "adapters/dom/collab/collab.css"]) {
    const text = await Bun.file(new URL(`../../../web/${css}`, import.meta.url)).text();
    for (const [rule] of text.matchAll(/^[^{}\n]*\.pin\b[^{}]*\{[^}]*\}/gm)) expect(rule).not.toMatch(/transform|translate|margin/);
  }
});

test("viewers read threads but get no reply box, no resolve, no reactions, and can't start one", () => {
  const { port, collab } = setup("viewer");
  port.remote({ do: "thread", id: "t", anchor: { point: { x: 1, y: 1 } }, text: "hello" }, "maya", "Maya");
  port.remote({ do: "react", id: "t", emoji: "👍", on: true }, "maya", "Maya");
  collab.openThread("t");
  const pop = byClass(dom.root, "collab-pop")[0];
  expect(pop.textContent).toContain("hello");
  expect(button(pop, "✓ Resolve")).toBeUndefined();
  expect(byClass(pop, "reply").find(e => !e.hasClass("hint")).hidden).toBe(true);
  expect(byClass(pop, "hint").find(e => !e.hidden).textContent).toBe("Viewers read comments; they can't reply or react.");
  expect(byClass(pop, "chip-r").every(c => c.disabled)).toBe(true);
  expect(collab.startComment({ x: 0, y: 0 })).toBe(false);
  expect(port.log).toEqual([]);
  collab.destroy();
});

test("phone popovers clamp above the bottom sheet inset", () => {
  dom.root.clientHeight = 469;
  const { port, collab } = setup();
  port.remote({ do: "thread", id: "t", anchor: { point: { x: 600, y: 650 } }, text: "hello" }, "maya", "Maya");
  collab.openThread("t");
  collab.setBottomInset(260);
  const pop = byClass(dom.root, "collab-pop")[0];
  expect(byClass(dom.root, "collab-pophost")[0].style.getPropertyValue("bottom")).toBe("260px");
  expect(Number.parseFloat(pop.style.getPropertyValue("top"))).toBeLessThanOrEqual(152);
  collab.setBottomInset(0);
  expect(byClass(dom.root, "collab-pophost")[0].style.getPropertyValue("bottom")).toBe("0px");
  collab.destroy();
});

test("popover stays within a narrow root when its anchor is near the right edge", () => {
  dom.root.clientWidth = 220;
  const { port, collab } = setup();
  port.remote({ do: "thread", id: "edge", anchor: { point: { x: 215, y: 150 } }, text: "edge" }, "maya", "Maya");
  collab.openThread("edge");
  const pop = byClass(dom.root, "collab-pop")[0];
  const left = Number.parseFloat(pop.style.getPropertyValue("left"));
  const width = Number.parseFloat(pop.style.getPropertyValue("width"));
  expect(left + width).toBeLessThanOrEqual(220 - 8);
  expect(width).toBeLessThanOrEqual(220 - 16);
  collab.destroy();
});

test("a refused comment leaves the overlay and says why; an empty one is never sent", () => {
  const { port, collab } = setup("annotator");
  collab.startComment({ x: 5, y: 5 });
  button(dom.root, "Comment").click();
  expect(port.log).toEqual([]);
  expect(collab.state.toast).toBe("write something first");
  dom.root.find(e => e.tagName === "TEXTAREA").value = "hi";
  button(dom.root, "Comment").click();
  expect(byClass(dom.root, "pin").length).toBe(1);
  expect(byClass(dom.root, "draft").length).toBe(0);
  port.refuseNext("limit", "the board's comments are full");
  expect(collab.records().threads).toEqual([]);
  // The one pin left is the temporary one of the composer, which holds the text again.
  expect(byClass(dom.root, "pin").map(p => [p.hasClass("draft"), p.getAttribute("data-thread") ?? null])).toEqual([[true, null]]);
  expect(dom.root.find(e => e.tagName === "TEXTAREA").value).toBe("hi");
  expect(collab.state.toast).toBe("Not saved: the board's comments are full");
  collab.destroy();
});

test("comments drawer lists open and resolved threads; notes drawer shows authors and locks", () => {
  const { port, collab } = setup("annotator", {
    notes: [{ id: "a", type: "rectangle", x: 0, y: 0, width: 10, height: 10, backgroundColor: "#ffec99", updated: 2 }, { id: "b", type: "rectangle", x: 0, y: 0, width: 10, height: 10, backgroundColor: "#ffec99", updated: 1 }],
    noteAuthors: { a: "me", b: "pri" },
  });
  port.editNote = () => {}; port.deleteNote = () => {};
  port.here({ writers: [{ user: "pri", name: "Priya", role: "annotator" }], writerCount: 1, viewers: 0 });
  port.remote({ do: "thread", id: "t1", anchor: { point: { x: 1, y: 1 } }, text: "open one" }, "pri", "Priya");
  port.remote({ do: "thread", id: "t2", anchor: { point: { x: 2, y: 2 } }, text: "done one" }, "pri", "Priya");
  port.remote({ do: "resolve", id: "t2" }, "pri", "Priya");
  const d = collab.parts.drawer;
  collab.showDrawer("comments");
  expect(byClass(d, "thread-row").map(r => r.getAttribute("data-thread"))).toEqual(["t1"]);
  button(d, "Resolved").click();
  expect(byClass(d, "thread-row").map(r => r.getAttribute("data-thread"))).toEqual(["t2"]);
  byClass(d, "thread-row")[0].click();
  expect(collab.state.open).toBe("t2");
  expect(port.jumps).toEqual([{ x: 2, y: 2 }]);
  collab.showDrawer("notes");
  const rows = byClass(d, "note-row");
  expect(rows.map(r => r.find(e => e.hasClass("author")).textContent)).toEqual(["You", "Priya"]);
  expect(rows[0].textContent).toContain("edit"); expect(rows[0].textContent).toContain("delete");
  expect(rows[1].textContent).toContain("🔒 Priya's"); expect(rows[1].textContent).not.toContain("delete");
  collab.destroy();
});

test("focus survives a drawer rebuild: a focused thread row is found again after the list changes", () => {
  const { port, collab } = setup("annotator");
  port.here({ writers: [{ user: "pri", name: "Priya", role: "annotator" }], writerCount: 1, viewers: 0 });
  port.remote({ do: "thread", id: "t1", anchor: { point: { x: 1, y: 1 } }, text: "first one" }, "pri", "Priya");
  const d = collab.parts.drawer, doc = globalThis.document, body = {};
  collab.showDrawer("comments");
  doc.body = body; const orig = Object.getPrototypeOf(d).focus;
  Object.getPrototypeOf(d).focus = function () { doc.activeElement = this; };
  try {
    const row = byClass(d, "thread-row")[0]; doc.activeElement = row;
    port.remote({ do: "thread", id: "t2", anchor: { point: { x: 2, y: 2 } }, text: "second one" }, "pri", "Priya");   // the list is rebuilt
    const rows = byClass(d, "thread-row");
    expect(rows.length).toBe(2);
    const now = doc.activeElement;
    expect(rows.includes(now)).toBe(true);                         // focus is on a row of the new list, not lost
    expect(now.textContent).toContain("first one");                // the same thread's row
  } finally { Object.getPrototypeOf(d).focus = orig; collab.destroy(); }
});

// Focus is restored by the control's own key (note id + action), never by its label or position.
function focusRig() {
  const doc = globalThis.document, body = doc.createElement("body"); doc.body = body; doc.activeElement = body;
  const proto = Object.getPrototypeOf(dom.root), orig = proto.focus;
  proto.focus = function () { doc.activeElement = this; };
  return { doc, restore: () => { proto.focus = orig; } };
}
const note = (id, updated) => ({ id, type: "rectangle", x: 0, y: 0, width: 10, height: 10, backgroundColor: "#ffec99", updated });

test("notes drawer: a note arriving above the focused one keeps focus on THAT note's delete", () => {
  const { port, collab } = setup("annotator", { notes: [note("n1", 1), note("n2", 2), note("n3", 3)], noteAuthors: { n1: "me", n2: "me", n3: "me" } });
  port.editNote = () => {}; port.deleteNote = () => {};
  const d = collab.parts.drawer, f = focusRig();
  try {
    collab.showDrawer("notes");
    const dels = () => d.all().filter(e => e.tagName === "BUTTON" && /^note:.+:delete$/.test(e.getAttribute("data-fk") ?? ""));
    const target = dels()[1], key = target.getAttribute("data-fk");
    f.doc.activeElement = target;
    port.setElement("notes", "n0", note("n0", 100)); port.setNoteAuthor("n0", "me");        // a new note arrives (it sorts above the others)
    port.setElement("notes", "n4", note("n4", 0)); port.setNoteAuthor("n4", "me");
    port.remote({ do: "thread", id: "tx", anchor: { point: { x: 1, y: 1 } }, text: "tick" }, "pri", "Priya");   // any change refreshes the drawer
    expect(dels().length).toBe(5);
    expect(f.doc.activeElement).not.toBe(target);                                             // the row was rebuilt ...
    expect(f.doc.activeElement.getAttribute("data-fk")).toBe(key);                            // ... and focus is on the same note's delete
    expect(dels().includes(f.doc.activeElement)).toBe(true);
  } finally { f.restore(); collab.destroy(); }
});

test("comments drawer: threads that start with identical text keep their own focus", () => {
  const { port, collab } = setup("annotator");
  port.here({ writers: [{ user: "pri", name: "Priya", role: "annotator" }], writerCount: 1, viewers: 0 });
  for (const id of ["t1", "t2", "t3"]) port.remote({ do: "thread", id, anchor: { point: { x: 1, y: 1 } }, text: "same words" }, "pri", "Priya");
  const d = collab.parts.drawer, f = focusRig();
  try {
    collab.showDrawer("comments");
    const rows = () => byClass(d, "thread-row");
    const target = rows().find(r => r.getAttribute("data-thread") === "t2");
    f.doc.activeElement = target;
    port.remote({ do: "thread", id: "t0", anchor: { point: { x: 3, y: 3 } }, text: "same words" }, "pri", "Priya");   // another identical thread joins
    expect(rows().length).toBe(4);
    expect(f.doc.activeElement).not.toBe(target);
    expect(f.doc.activeElement.getAttribute("data-thread")).toBe("t2");                       // by id, not by the text they share
  } finally { f.restore(); collab.destroy(); }
});

test("popover: when the focused comment's delete disappears, focus goes to the popover heading, never to another comment's delete", () => {
  const { port, collab } = setup("editor");
  port.remote({ do: "thread", id: "t1", anchor: { point: { x: 1, y: 1 } }, text: "first" }, "me", "Jordan P.");
  port.remote({ do: "reply", id: "c2", thread: "t1", text: "second" }, "me", "Jordan P.");
  port.remote({ do: "reply", id: "c3", thread: "t1", text: "third" }, "me", "Jordan P.");
  collab.openThread("t1");
  const f = focusRig();
  try {
    const dels = () => dom.root.all().filter(e => /^msg:.+:delete$/.test(e.getAttribute?.("data-fk") ?? ""));
    expect(dels().length).toBe(3);
    f.doc.activeElement = dels().find(e => e.getAttribute("data-fk") === "msg:c2:delete");
    port.remote({ do: "delete", id: "c2" }, "me", "Jordan P.");                                // removed from outside
    expect(dels().some(e => e.getAttribute("data-fk") === "msg:c2:delete")).toBe(false);
    expect(/:delete$/.test(f.doc.activeElement.getAttribute("data-fk") ?? "")).toBe(false);   // not c1's or c3's delete
    expect(f.doc.activeElement.getAttribute("data-fk")).toBe("heading");
  } finally { f.restore(); collab.destroy(); }
});

test("Resolve / Reopen is one control with one key: it keeps focus when its label flips", () => {
  const { port, collab } = setup("editor");
  port.remote({ do: "thread", id: "t1", anchor: { point: { x: 1, y: 1 } }, text: "first" }, "me", "Jordan P.");
  collab.openThread("t1");
  const f = focusRig();
  try {
    const resolve = () => dom.root.all().find(e => e.getAttribute?.("data-fk") === "thread:t1:resolve");
    expect(resolve().textContent).toContain("Resolve");
    f.doc.activeElement = resolve(); resolve().click();
    expect(resolve().textContent).toContain("Reopen");                                        // the label flipped and the head was rebuilt ...
    expect(f.doc.activeElement).toBe(resolve());                                              // ... focus is on the new button, same key
    expect(resolve().disabled).toBeFalsy();                                                   // while the change is pending it is aria-disabled, never `disabled` (that would blur it)
    expect(resolve().getAttribute("aria-disabled")).toBe("true");
    const n = port.log.length; resolve().click();
    expect(port.log.length).toBe(n);                                                          // and a second press is ignored
    port.ackAll();
    expect(resolve().getAttribute("aria-disabled")).toBe(null);
    expect(f.doc.activeElement).toBe(resolve());
  } finally { f.restore(); collab.destroy(); }
});

test("notes drawer a11y: a role=list of listitems named \"Note: <text>, by <author>\"; a note lost under focus is announced", () => {
  const { port, collab } = setup("annotator", { notes: [note("n1", 1), note("n2", 2)], noteAuthors: { n1: "me", n2: "me" } });
  port.editNote = () => {}; port.deleteNote = () => {};
  const d = collab.parts.drawer, f = focusRig();
  try {
    collab.showDrawer("notes");
    const list = d.all().find(e => e.getAttribute?.("role") === "list");
    expect(list.getAttribute("aria-label")).toBe("Notes");
    const rows = d.all().filter(e => e.getAttribute?.("role") === "listitem");
    expect(rows.length).toBe(2);
    for (const r of rows) expect(r.getAttribute("aria-label")).toMatch(/^Note: .*, by You$/);
    expect(rows.every(r => list.all().includes(r))).toBe(true);
    f.doc.activeElement = d.all().find(e => e.getAttribute?.("data-fk") === "note:n2:delete");
    port.setElement("notes", "n2", null);
    port.remote({ do: "thread", id: "tx", anchor: { point: { x: 1, y: 1 } }, text: "tick" }, "pri", "Priya");
    expect(announced()).toMatch(/^That note is no longer here; moved to (the next|the previous) one\.$/);
  } finally { f.restore(); collab.destroy(); }
});

test("a deleted note's focus falls to a NEUTRAL control (a note row), never to another note's delete", () => {
  const { port, collab } = setup("annotator", { notes: [note("n1", 1), note("n2", 2)], noteAuthors: { n1: "me", n2: "me" } });
  port.editNote = () => {}; port.deleteNote = () => {};
  const d = collab.parts.drawer, f = focusRig();
  try {
    collab.showDrawer("notes");
    const del = id => d.all().find(e => e.getAttribute("data-fk") === `note:${id}:delete`);
    f.doc.activeElement = del("n2");
    port.setElement("notes", "n2", null);
    port.remote({ do: "thread", id: "tx", anchor: { point: { x: 1, y: 1 } }, text: "tick" }, "pri", "Priya");
    expect(f.doc.activeElement.getAttribute("data-fk")).toBe("note:n1:row");                   // the neighbouring row, not n1's delete
    expect(/:(delete|edit)$/.test(f.doc.activeElement.getAttribute("data-fk"))).toBe(false);
    port.setElement("notes", "n1", null);
    port.remote({ do: "thread", id: "ty", anchor: { point: { x: 1, y: 1 } }, text: "tick" }, "pri", "Priya");
    expect(/:(delete|edit)$/.test(f.doc.activeElement?.getAttribute?.("data-fk") ?? "")).toBe(false);   // nothing left: no action control gets focus
  } finally { f.restore(); collab.destroy(); }
});

test("presence in: cursors are drawn on the overlay with names; going offline clears them", () => {
  const { port, collab, clock } = setup("viewer");
  port.here({ writers: [{ user: "maya", name: "Maya", role: "owner" }, { user: "pri", name: "Priya", role: "annotator" }], writerCount: 2, viewers: 1 });
  port.presence([{ user: "maya", client: "m", k: "cursor", x: 10, y: 20 }, { user: "pri", client: "p", k: "cursor", x: 1, y: 1 }]);
  const texts = [];
  const ctx = new Proxy({ measureText: t => ({ width: t.length * 6 }), fillText: t => texts.push(t) }, { get: (o, k) => (k in o ? o[k] : () => {}), set: () => true });
  collab.draw(ctx);
  expect(texts).toEqual(["Maya"]);           // viewers see presenters' cursors only (flag)
  port.setPreviews("board", [{ el: { id: "x", x: 0, y: 0, width: 5, height: 5 }, user: "maya", client: "m" }, { el: { id: "y", x: 0, y: 0, width: 5, height: 5 }, user: "pri", client: "p" }]);
  texts.length = 0; collab.draw(ctx);
  expect(texts).toEqual(["Maya · drawing", "Maya"]);   // previews too: presenters' only, for a viewer
  port.setStatus("connecting");
  texts.length = 0; collab.draw(ctx);
  expect(texts).toEqual([]);
  port.presence([{ user: "maya", client: "m", k: "cursor", x: 10, y: 20 }]);   // a straggler while down
  collab.draw(ctx); expect(texts).toEqual([]);
  port.setStatus("live"); port.presence([{ user: "maya", client: "m", k: "cursor", x: 10, y: 20 }]);
  collab.draw(ctx); expect(texts).toEqual(["Maya · drawing", "Maya"]);
  clock.advance(1000);
  collab.destroy();
  expect(clock.pending).toBe(0);
});

test("live controls survive events: same buttons, same textareas with their text, same list element", () => {
  const { port, collab, clock } = setup("editor", { notes: [{ id: "a", type: "rectangle", x: 0, y: 0, width: 1, height: 1, backgroundColor: "#ffec99" }], noteAuthors: { a: "pri" } });
  port.remote({ do: "thread", id: "t", anchor: { point: { x: 1, y: 1 } }, text: "first" }, "maya", "Maya");
  const thumbs = button(collab.parts.emotes, "👍");
  port.emotes({ counts: { "👍": 5 } }); clock.advance(1000);
  expect(thumbs.textContent).toBe("👍5");
  port.setStatus("connecting"); port.setStatus("live");
  expect(button(collab.parts.emotes, "👍")).toBe(thumbs);
  expect(thumbs.textContent).toBe("👍");          // counts are presence: dropped with the connection
  // The open thread's reply box keeps its node and its text through others' entries and a pan.
  collab.openThread("t");
  const reply = dom.root.find(e => e.getAttribute?.("aria-label") === "Reply");
  reply.value = "half typed";
  port.remote({ do: "reply", id: "r", thread: "t", text: "someone else" }, "dev", "Dev");
  port.remote({ do: "thread", id: "t2", anchor: { point: { x: 9, y: 9 } }, text: "elsewhere" }, "dev", "Dev");
  collab.layout(); port.here({ writers: [], writerCount: 0, viewers: 4 });
  expect(dom.root.find(e => e.getAttribute?.("aria-label") === "Reply")).toBe(reply);
  expect(reply.value).toBe("half typed");
  expect(byClass(dom.root, "collab-pop")[0].textContent).toContain("someone else");
  // The compose box too.
  collab.startComment({ x: 3, y: 3 });
  const compose = dom.root.find(e => e.getAttribute?.("aria-label") === "Comment");
  compose.value = "drafting";
  port.remote({ do: "reply", id: "r2", thread: "t", text: "more" }, "dev", "Dev");
  collab.layout(); port.here({ writers: [{ user: "x", name: "X", role: "editor" }], writerCount: 1, viewers: 4 }); clock.advance(2000);
  expect(dom.root.find(e => e.getAttribute?.("aria-label") === "Comment")).toBe(compose);
  expect(compose.value).toBe("drafting");
  // The drawer's scroller and its rows stay put when nothing they show changed.
  collab.showDrawer("notes");
  const list = collab.parts.drawer.find(e => e.hasClass("notes-list")), row = list.children[0];
  port.here({ writers: [{ user: "pri", name: "Priya", role: "annotator" }], writerCount: 1, viewers: 9 });
  expect(collab.parts.drawer.find(e => e.hasClass("notes-list"))).toBe(list);
  expect(row.textContent).toContain("Someone");
  expect(list.children[0].textContent).toContain("Priya");   // the author's name arrived: rows rebuilt inside the same scroller
  const row2 = list.children[0];
  port.here({ writers: [{ user: "pri", name: "Priya", role: "annotator" }], writerCount: 1, viewers: 10 });
  expect(list.children[0]).toBe(row2);
  // Pins are kept per thread.
  const pin = byClass(dom.root, "pin").find(p => p.getAttribute("data-thread") === "t");
  port.remote({ do: "reply", id: "r3", thread: "t", text: "again" }, "dev", "Dev");
  expect(byClass(dom.root, "pin").find(p => p.getAttribute("data-thread") === "t")).toBe(pin);
  expect(pin.textContent).toBe("4");
  collab.destroy();
});

// ── phones: the composer and the thread in the bottom sheet (mobile/sheet.js's router) ──
const phone = (o = {}) => ({ isMobile: () => true, ...o });
const sheet = () => byClass(dom.root, "mp2-sheet")[0];
const box = name => dom.root.find(e => e.tagName === "TEXTAREA" && e.getAttribute("aria-label") === name);
const hello = port => port.remote({ do: "thread", id: "t", anchor: { point: { x: 1, y: 1 } }, text: "hello" }, "maya", "Maya");

test("phone sheet: compose, send, then reply, react, resolve, reopen and delete through the port", () => {
  const { port, collab } = setup("commenter", {}, phone());
  collab.startComment({ x: 5, y: 6 });
  expect(sheet().getAttribute("data-sheet-kind")).toBe("comment-composer");
  expect(byClass(dom.root, "collab-pop")).toEqual([]);                          // one or the other, never both
  box("Comment").value = "Is this locked?";
  button(sheet(), "Comment").click();
  expect(collab.state.compose).toBe(null);
  expect(collab.state.open).toBe("id1");
  expect(byClass(dom.root, "mp2-sheet").length).toBe(1);                        // the composer's sheet gave way to the thread's
  expect(sheet().getAttribute("data-sheet-kind")).toBe("comment-thread");
  expect(sheet().textContent).toContain("sending…");
  port.ackAll();
  expect(sheet().textContent).not.toContain("sending…");
  const reply = box("Reply");
  reply.value = "with Enter"; reply.dispatch("keydown", { key: "Enter" });
  expect(reply.value).toBe("with Enter");                                       // Return on a phone is a new line, not Send
  reply.dispatch("keydown", { key: "Enter", metaKey: true });
  expect(reply.value).toBe("");
  reply.value = "with the button"; button(sheet(), "Send").click();
  button(sheet(), "＋").click(); button(byClass(sheet(), "collab-reactrow")[0], "🔥").click();
  port.ackAll();
  button(sheet(), "✓ Resolve").click(); port.ackAll();
  expect(sheet().textContent).toContain("Resolved by");
  button(sheet(), "Reopen").click(); port.ackAll();
  sheet().find(e => e.getAttribute("data-fk") === "msg:id2:delete").click(); port.ackAll();
  expect(sheet().textContent).toContain("Comment deleted");
  expect(port.log.map(l => l.op)).toEqual([
    { do: "thread", id: "id1", anchor: { point: { x: 5, y: 6 } }, text: "Is this locked?" },
    { do: "reply", id: "id2", thread: "id1", text: "with Enter" },
    { do: "reply", id: "id3", thread: "id1", text: "with the button" },
    { do: "react", id: "id1", emoji: "🔥", on: true },
    { do: "resolve", id: "id1" }, { do: "reopen", id: "id1" }, { do: "delete", id: "id2" },
  ]);
  collab.destroy();
  expect(sheet()).toBeUndefined();
});

test("phone sheet: every way of closing it cancels the composer or closes the thread", () => {
  const { port, collab } = setup("commenter", {}, phone());
  hello(port);
  const ways = {
    button: () => byClass(sheet(), "mp2-sheet-close")[0].click(),
    backdrop: () => byClass(dom.root, "mp2-sheet-backdrop")[0].click(),
    escape: () => sheet().dispatch("keydown", { key: "Escape" }),
    drag: () => { const g = byClass(sheet(), "mp2-sheet-grabber")[0]; g.click(); g.setPointerCapture = () => {}; g.dispatch("pointerdown", { clientY: 100 }); g.dispatch("pointerup", { clientY: 300 }); },
  };
  for (const [way, close] of Object.entries(ways)) {
    collab.startComment({ x: 5, y: 5 });
    expect(byClass(sheet(), "mp2-sheet-close")[0].getAttribute("aria-label")).toBe("Cancel");
    close();
    expect([way, collab.state.compose, sheet()]).toEqual([way, null, undefined]);
    collab.openThread("t"); close();
    expect([way, collab.state.open, sheet()]).toEqual([way, null, undefined]);
  }
  // And the other way round: the state closing closes the sheet.
  collab.openThread("t"); collab.openThread(null);
  expect(sheet()).toBeUndefined();
  expect(port.log).toEqual([]);
  collab.destroy();
});

test("phone sheet: a field keeps its keys from the page but leaves Escape and Tab to the sheet", () => {
  const { port, collab } = setup("commenter", {}, phone());
  hello(port); collab.openThread("t");
  const stopped = key => { let s = false; box("Reply").dispatch("keydown", { key, stopPropagation: () => { s = true; } }); return s; };
  expect(["v", "Enter", "Escape", "Tab"].map(stopped)).toEqual([true, true, false, false]);
  collab.destroy();
});

test("phone sheet: live updates keep the reply box, its text and the draft across a close; so does the composer", () => {
  const { port, collab } = setup("annotator", {}, phone());
  hello(port); collab.openThread("t");
  const el = sheet(), reply = box("Reply");
  reply.value = "half typed"; reply.dispatch("input");
  port.remote({ do: "reply", id: "r", thread: "t", text: "someone else" }, "dev", "Dev");
  collab.layout(); collab.setBottomInset(120);
  expect(sheet()).toBe(el);
  expect(box("Reply")).toBe(reply);
  expect(reply.value).toBe("half typed");
  expect(el.textContent).toContain("someone else");
  collab.openThread(null); collab.openThread("t");
  expect(box("Reply").value).toBe("half typed");
  collab.startComment({ x: 3, y: 3 });
  const compose = box("Comment"); compose.value = "drafting";
  port.remote({ do: "reply", id: "r2", thread: "t", text: "more" }, "dev", "Dev"); collab.layout();
  expect(box("Comment")).toBe(compose);
  expect(compose.value).toBe("drafting");
  collab.destroy();
});

test("phone sheet: read-only roles read why instead of a reply box", () => {
  const { port, collab } = setup("viewer", {}, phone());
  hello(port); collab.openThread("t");
  expect(sheet().textContent).toContain("hello");
  expect(byClass(sheet(), "mp2-comment-composer")[0].hidden).toBe(true);
  expect(byClass(sheet(), "hint").find(e => !e.hidden).textContent).toBe("Viewers read comments; they can't reply or react.");
  expect(button(sheet(), "✓ Resolve")).toBeUndefined();
  collab.destroy();
});

test("phone sheet: a refusal shows inside the sheet, and outlives it", () => {
  const { port, collab } = setup("annotator", {}, phone());
  collab.startComment({ x: 5, y: 5 });
  button(sheet(), "Comment").click();
  const toast = () => byClass(dom.root, "collab-toast")[0];
  expect(toast().textContent).toBe("write something first");
  expect(sheet().contains(toast())).toBe(true);
  box("Comment").value = "hi"; button(sheet(), "Comment").click();
  const thread = sheet();
  port.refuseNext("limit", "the board's comments are full");                     // the thread, and its sheet, are gone
  expect(sheet()).not.toBe(thread);
  expect([box("Comment").value, sheet().contains(toast())]).toEqual(["hi", true]);   // the composer is back, with the text
  collab.dismiss();
  expect(sheet()).toBeUndefined();
  expect([toast().hidden, toast().textContent]).toEqual([false, "Not saved: the board's comments are full"]);
  collab.destroy();
});

test("phone sheet: focus starts in the composer's field; the page puts its own sheet away first and gets focus back", () => {
  const f = focusRig(), calls = [];
  const { port, collab } = setup("annotator", {}, phone({ beforeSheet: () => { calls.push(sheet() ? "over" : "before"); return { focus: () => calls.push("back") }; } }));
  try {
    collab.startComment({ x: 5, y: 5 });
    expect(f.doc.activeElement).toBe(box("Comment"));
    expect(calls).toEqual(["before"]);
    byClass(sheet(), "mp2-sheet-close")[0].click();
    expect(calls).toEqual(["before", "back"]);
    hello(port); collab.openThread("t");
    expect(f.doc.activeElement.getAttribute("data-fk")).toBe("heading");         // not the reply box: that would raise the keyboard
  } finally { f.restore(); collab.destroy(); }
});

test("what opened as a sheet or a popover stays one until it closes (a keyboard may resize the page)", () => {
  let mobile = false;
  const { collab } = setup("annotator", {}, { isMobile: () => mobile });
  collab.startComment({ x: 5, y: 5 });
  const field = box("Comment"); mobile = true; collab.layout();
  expect(box("Comment")).toBe(field);
  expect(sheet()).toBeUndefined();
  collab.startComment({ x: 6, y: 6 });
  expect(byClass(dom.root, "collab-pop")).toEqual([]);
  mobile = false; collab.layout();
  expect(sheet().contains(box("Comment"))).toBe(true);
  collab.destroy();
});

test("bottom inset: a dock or sheet across the bottom counts, a side-rail dock does not", () => {
  const r = (left, top, right, bottom) => ({ left, top, right, bottom });
  const hidden = r(0, 0, 0, 0);
  expect(bottomOverlap(r(0, 50, 386, 257), [hidden, r(8, 191, 378, 247)])).toBe(66);              // portrait dock
  expect(bottomOverlap(r(0, 50, 386, 532), [r(0, 200, 386, 532), r(8, 466, 378, 522)])).toBe(332); // the sheet over it
  expect(bottomOverlap(r(52, 0, 844, 390), [hidden, r(784, 8, 836, 382)])).toBe(0);               // landscape rail
  expect(bottomOverlap(r(0, 50, 386, 532), [hidden, hidden])).toBe(0);
  expect(bottomOverlap(r(0, 46, 1920, 1000), [r(600, 898, 1320, 942)], 0)).toBe(102);             // the desktop toolbar, however wide the page
  expect(bottomOverlap(r(0, 46, 1920, 1000), [hidden], 0)).toBe(0);
});

test("the popover's CSS adds no bottom offset of its own: the host already ends above the dock", async () => {
  const css = await Bun.file(new URL("../../../web/adapters/dom/collab/collab.css", import.meta.url)).text();
  const rules = [...css.matchAll(/\.collab-pop\s*\{([^}]*)\}/g)].map(m => m[1]);
  expect(rules.length).toBeGreaterThan(0);
  for (const rule of rules) expect(rule).not.toMatch(/--canvas-bottom|!important|(^|[\s;])(top|bottom|left|right):/);
});

// ── two reviews of the comment sheet ──
const type = (name, text) => { const f = box(name); f.value = text; f.dispatch("input"); };
const closeButton = () => byClass(sheet(), "mp2-sheet-close")[0];

test("a new comment's text survives the backdrop, a drag, Escape and Back; Cancel and sending clear it", () => {
  const { port, collab } = setup("commenter", {}, phone());
  const ways = {
    backdrop: () => byClass(dom.root, "mp2-sheet-backdrop")[0].click(),
    escape: () => sheet().dispatch("keydown", { key: "Escape" }),
    drag: () => { const g = byClass(sheet(), "mp2-sheet-grabber")[0]; g.click(); g.setPointerCapture = () => {}; g.dispatch("pointerdown", { clientY: 100 }); g.dispatch("pointerup", { clientY: 300 }); },
    back: () => expect(collab.closeSheet()).toBe(true),
  };
  for (const [way, close] of Object.entries(ways)) {
    collab.startComment({ x: 5, y: 5 }); type("Comment", `by ${way}`); close();
    expect([way, collab.state.compose, sheet()]).toEqual([way, null, undefined]);
    collab.startComment({ x: 50, y: 60 });
    expect(box("Comment").value).toBe(`by ${way}`);
    collab.closeSheet();
  }
  expect(collab.closeSheet()).toBe(false);                                       // nothing open: Back is the page's
  collab.startComment({ x: 5, y: 5 }); closeButton().click();                    // "Cancel"
  collab.startComment({ x: 5, y: 5 });
  expect(box("Comment").value).toBe("");
  type("Comment", "sent"); button(sheet(), "Comment").click();
  collab.startComment({ x: 5, y: 5 });
  expect(box("Comment").value).toBe("");
  expect(port.log.map(l => l.op.text)).toEqual(["sent"]);
  collab.destroy();
});

test("popover: Escape and opening a thread keep a new comment's text; ✕ Cancel clears it", () => {
  const { port, collab } = setup("commenter");
  hello(port);
  collab.startComment({ x: 5, y: 5 }); type("Comment", "later"); box("Comment").dispatch("keydown", { key: "Escape" });
  expect(collab.state.compose).toBe(null);
  collab.startComment({ x: 9, y: 9 }); expect(box("Comment").value).toBe("later");
  collab.openThread("t"); collab.startComment({ x: 9, y: 9 }); expect(box("Comment").value).toBe("later");
  dom.root.find(e => e.getAttribute("title") === "Cancel").click();
  collab.startComment({ x: 9, y: 9 }); expect(box("Comment").value).toBe("");
  collab.destroy();
});

test("the page hears of the comment sheet opening and closing, whichever way it closes", () => {
  const calls = [], { port, collab } = setup("commenter", {}, phone({ onSheet: open => calls.push(open) }));
  const heard = () => calls.splice(0);
  hello(port);
  collab.startComment({ x: 5, y: 5 }); expect(heard()).toEqual([true]);
  closeButton().click(); expect(heard()).toEqual([false]);
  collab.openThread("t"); collab.openThread(null); expect(heard()).toEqual([true, false]);
  collab.startComment({ x: 5, y: 5 }); type("Comment", "x"); button(sheet(), "Comment").click();
  expect(heard()).toEqual([true, false, true]);                                   // the composer gave way to its thread
  collab.destroy(); expect(heard()).toEqual([false]);
  const desk = setup("commenter", {}, { onSheet: open => calls.push(open) });
  desk.collab.startComment({ x: 5, y: 5 }); desk.collab.destroy();
  expect(heard()).toEqual([]);
});

test("popover chosen from the page's own sheet: that closes first, focus goes to the heading, and back when it closes", () => {
  const f = focusRig(), calls = [];
  let listOpen = true;
  const { port, collab } = setup("annotator", {}, { beforeSheet: ({ popover }) => {
    calls.push([popover, byClass(dom.root, "collab-pop").length]);
    return listOpen ? { focus: () => calls.push("back") } : null;
  } });
  try {
    hello(port); collab.openThread("t");
    expect(calls).toEqual([[true, 0]]);
    expect(f.doc.activeElement.getAttribute("data-fk")).toBe("heading");
    expect(f.doc.activeElement.textContent).toContain("On a spot on the board");
    dom.root.find(e => e.getAttribute("title") === "Close").click();
    expect(calls).toEqual([[true, 0], "back"]);
    // From a pin, with no sheet open: focus is left where it was, at both ends.
    listOpen = false; const pin = byClass(dom.root, "pin")[0]; f.doc.activeElement = pin;
    collab.openThread("t"); expect(f.doc.activeElement).toBe(pin);
    collab.openThread(null); expect(f.doc.activeElement).toBe(pin);
    expect(calls).toEqual([[true, 0], "back", [true, 0]]);
  } finally { f.restore(); collab.destroy(); }
});

test("popover: placed by its size in the page, and again when its content or the canvas changes size", () => {
  const seen = [], was = globalThis.ResizeObserver, proto = Object.getPrototypeOf(dom.root);
  globalThis.ResizeObserver = class { constructor(fn) { this.fn = fn; this.on = []; seen.push(this); } observe(el) { this.on.push(el); } disconnect() { this.on = []; } };
  let tall = 600;
  // Like a browser: no size until it is in the page.
  Object.defineProperty(proto, "offsetHeight", { configurable: true, get() { return dom.root.contains(this) ? tall : 0; } });
  try {
    const { port, collab } = setup();
    port.remote({ do: "thread", id: "low", anchor: { point: { x: 100, y: 780 } }, text: "low" }, "maya", "Maya");
    collab.openThread("low");
    const pop = byClass(dom.root, "collab-pop")[0], top = () => Number.parseFloat(pop.style.getPropertyValue("top"));
    expect(top()).toBe(800 - 600 - 8);
    expect(seen.length).toBe(1);
    expect(seen[0].on).toEqual([dom.root, pop]);
    tall = 700; seen[0].fn(); expect(top()).toBe(800 - 700 - 8);                  // a reply made it taller
    dom.root.clientHeight = 750; seen[0].fn(); expect(top()).toBe(750 - 700 - 8);  // the window got lower
    collab.openThread(null); expect(seen[0].on).toEqual([]);
    tall = 200; collab.startComment({ x: 100, y: 740 });
    expect(Number.parseFloat(byClass(dom.root, "collab-pop")[0].style.getPropertyValue("top"))).toBe(750 - 200 - 8);
    collab.destroy(); expect(seen.at(-1).on).toEqual([]);
  } finally { delete proto.offsetHeight; if (was) globalThis.ResizeObserver = was; else delete globalThis.ResizeObserver; }
});

test("Enter never sends while an input method is composing, in the sheet or the popover", () => {
  for (const mobile of [true, false]) {
    dom = installDom();
    const { port, collab } = setup("commenter", {}, { isMobile: () => mobile });
    collab.startComment({ x: 5, y: 5 }); type("Comment", "にほ");
    const key = o => { let page = false, kept = true; box("Comment").dispatch("keydown", { key: "Enter", stopPropagation: () => { page = true; }, preventDefault: () => { kept = false; }, ...o }); return [page, kept]; };
    for (const o of [{ isComposing: true }, { keyCode: 229 }, { isComposing: true, metaKey: true }, { isComposing: true, key: "Escape" }]) {
      expect(key(o)).toEqual([true, true]);                                       // the input method's own key: not the page's, not prevented
      expect([collab.state.compose !== null, port.log.length]).toEqual([true, 0]);
    }
    if (mobile) { key({}); expect(port.log.length).toBe(0); key({ ctrlKey: true }); } else { key({ shiftKey: true }); expect(port.log.length).toBe(0); key({}); }
    expect(port.log.map(l => l.op.text)).toEqual(["にほ"]);
    collab.destroy();
  }
});

test("a change to viewer while composing disables Send with the reason and keeps the text; a change back enables it", () => {
  for (const mobile of [true, false]) {
    dom = installDom();
    const { port, collab } = setup("annotator", {}, { isMobile: () => mobile });
    collab.startComment({ x: 5, y: 5 }); type("Comment", "half a thought");
    const field = box("Comment"), send = byClass(dom.root, "mp2-comment-send")[0], why = byClass(dom.root, "collab-why")[0];
    expect([send.disabled, why.textContent, why.getAttribute("role")]).toEqual([false, "", "status"]);
    port.setStatus("live", "viewer");
    expect(send.disabled).toBe(true);
    expect(why.textContent).toBe("Viewers read comments; they can't write them.");
    expect(send.getAttribute("title")).toBe(why.textContent);
    expect(box("Comment")).toBe(field);
    expect(field.value).toBe("half a thought");
    port.setStatus("live", "annotator");
    expect([send.disabled, why.textContent, field.value]).toEqual([false, "", "half a thought"]);
    collab.destroy();
  }
});

test("phone sheet: the heading says what the thread is on, and has a name, when it gets focus", () => {
  const { port, collab } = setup("annotator", {}, phone());
  hello(port);
  const proto = Object.getPrototypeOf(dom.root), orig = proto.focus, got = [];
  proto.focus = function () { got.push([this.getAttribute("data-fk"), this.getAttribute("role"), this.getAttribute("aria-label"), this.textContent, sheet()?.textContent.includes("hello")]); };
  try {
    collab.openThread("t");
    expect(got).toEqual([["heading", "group", "Comment thread: On a spot on the board", "On a spot on the board✓ Resolve", true]]);
    port.remote({ do: "resolve", id: "t" }, "maya", "Maya");
    expect(dom.root.find(e => e.getAttribute("data-fk") === "heading").getAttribute("aria-label")).toBe("Comment thread: resolved by Maya");
  } finally { proto.focus = orig; collab.destroy(); }
});

test("popover: Return is a new line where the primary pointer is a finger, and sends with a mouse", () => {
  const was = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
  let coarse = true;
  globalThis.matchMedia = /** @type {any} */ (q => ({ matches: q === "(pointer: coarse)" && coarse }));
  try {
    const { port, collab } = setup("commenter", {}, { isMobile: () => false });
    const press = (name, o = {}) => { let kept = true; box(name).dispatch("keydown", { key: "Enter", preventDefault: () => { kept = false; }, ...o }); return kept; };
    const sent = () => port.log.map(l => l.op.text);
    collab.startComment({ x: 5, y: 5 }); type("Comment", "one");
    expect([press("Comment"), sent()]).toEqual([true, []]);                        // the browser's own: a new line
    expect([press("Comment", { ctrlKey: true }), sent()]).toEqual([false, ["one"]]);
    type("Reply", "two");
    expect([press("Reply"), sent()]).toEqual([true, ["one"]]);
    button(dom.root, "Send").click(); expect(sent()).toEqual(["one", "two"]);
    coarse = false; type("Reply", "three");                                        // a mouse now (a tablet in its dock)
    expect([press("Reply", { shiftKey: true }), sent().length]).toEqual([true, 2]);
    expect([press("Reply"), sent()]).toEqual([false, ["one", "two", "three"]]);
    collab.destroy();
  } finally { if (was) Object.defineProperty(globalThis, "matchMedia", was); else delete globalThis.matchMedia; }
});
