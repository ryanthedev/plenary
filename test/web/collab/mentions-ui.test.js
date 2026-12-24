// @mentions, the Unread filter and the notification bell in the real collab UI (mountCollab, #13), over the fake
// collab port and a mentions port that answers like the server, in a fake DOM where every HTML sink throws.
import { test, expect, beforeEach } from "bun:test";
import { installDom, byClass, button } from "./fake-dom.js";
import { mountCollab } from "../../../web/adapters/dom/collab/ui.js";
import { createFakePort } from "../../../web/adapters/collab/fake.js";
import { fakeClock } from "./clock.js";

const EVIL = `<img src=x onerror="alert(1)">`;
const view = { toScreen: p => ({ x: p.x, y: p.y }), toWorld: p => p, scale: 1 };
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
let dom;
beforeEach(() => { dom = installDom(); });

/** A mentions port as the server answers: the people it offers for a text, a notification list, what was marked. */
function fakeMentions({ people = [], notifications = [] } = {}) {
  const calls = { people: [], read: [], lists: 0 };
  let notes = notifications.map(n => ({ ...n }));
  return {
    calls,
    add(n) { notes.unshift({ ...n }); },
    async people(q) { calls.people.push(q); const f = String(q ?? "").toLowerCase(); return { people: people.filter(p => p.name.toLowerCase().includes(f)).slice(0, 8) }; },
    async list() { calls.lists++; return { notifications: notes.map(n => ({ ...n })), unread: notes.filter(n => !n.read).length }; },
    async markRead(o) { calls.read.push(o); for (const n of notes) if (o.all || o.items.some(i => i.board === n.board && i.comment === n.comment)) n.read = true; return { ok: true }; },
  };
}
function setup(o = {}) {
  const clock = fakeClock();
  const port = createFakePort({ role: "commenter", me: { user: "dev:me", name: "Jordan P.", client: "me-1" }, now: clock.now });
  const sent = [];
  for (const m of ["thread", "reply"]) { const real = port[m]; port[m] = a => { sent.push({ do: m, ...a }); return real(a); }; }
  const store = { v: o.stored ?? null, get() { return this.v; }, set(x) { this.v = x; } };
  const opened = [];
  let n = 0;
  const collab = mountCollab({ root: dom.root, port, view, clock: { ...clock, raf: fn => clock.setTimer(fn, 16) }, idGen: () => `id${++n}`,
    board: "b1", readStore: store, onOpenBoard: (b, t) => opened.push([b, t]), ...("mentions" in o ? { mentions: o.mentions } : {}) });
  return { clock, port, collab, sent, store, opened };
}
const type = async (field, text) => { field.value = text; field.dispatch("input"); await flush(); };
const key = (field, k) => field.dispatch("keydown", { key: k });
const options = root => byClass(root, "mention-option");

test("the comment field offers the people the server answers, by keyboard and by mouse; the op names their ids; names are text", async () => {
  const mentions = fakeMentions({ people: [{ user: "dev:bo", name: "Bo Burnham" }, { user: "dev:cy", name: "Cy Young" }, { user: "dev:mal", name: `Mal ${EVIL}` }] });
  const { collab, sent } = setup({ mentions });
  collab.startComment({ x: 5, y: 5 });
  const field = dom.root.find(e => e.tagName === "TEXTAREA");
  // A screen reader is told what the field controls, and which option is active.
  const list = dom.root.find(e => e.getAttribute("role") === "listbox");
  expect(field.getAttribute("aria-controls")).toBe(list.getAttribute("id"));
  expect(field.getAttribute("aria-expanded")).toBe("false");

  await type(field, "ask @b");
  expect(mentions.calls.people).toEqual(["b"]);                      // the list is the server's, asked per typed text
  expect(options(dom.root).map(o => o.textContent)).toEqual(["Bo Burnham@Bo.Burnham"]);
  expect(field.getAttribute("aria-expanded")).toBe("true");
  expect(field.getAttribute("aria-activedescendant")).toBe(options(dom.root)[0].getAttribute("id"));
  expect(options(dom.root)[0].getAttribute("role")).toBe("option");
  key(field, "Enter");                                               // Enter picks; it does not send the comment
  expect(sent).toEqual([]);
  expect(field.value).toBe("ask @Bo.Burnham ");

  await type(field, field.value + "and @");                          // everybody, then the mouse
  expect(options(dom.root).length).toBe(3);
  key(field, "ArrowDown");
  expect(options(dom.root).map(o => o.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
  options(dom.root)[1].click();
  expect(field.value).toBe("ask @Bo.Burnham and @Cy.Young ");

  await type(field, field.value + "@Mal");                           // a hostile name is shown as text, never as HTML
  expect(options(dom.root)[0].textContent).toContain(EVIL);
  expect(dom.root.all().some(e => e.tagName === "IMG")).toBe(false);
  key(field, "Escape");                                              // Escape closes the picker, not the comment box
  expect(options(dom.root).length).toBe(0);
  expect(collab.state.compose).toBeTruthy();

  await type(field, "ask @Bo.Burnham and @Cy.Young please");
  key(field, "Enter");
  expect(sent).toEqual([{ do: "thread", id: "id1", anchor: { point: { x: 5, y: 5 } }, text: "ask @Bo.Burnham and @Cy.Young please", mentions: ["dev:bo", "dev:cy"] }]);
  expect(dom.root.textContent).toContain("ask @Bo.Burnham and @Cy.Young please");   // the mention reads as plain text in the thread
  collab.destroy();
});

test("a reply names only the picks still in its text; a typed @name that was never picked names nobody; no port, no picker", async () => {
  const mentions = fakeMentions({ people: [{ user: "dev:bo", name: "Bo Burnham" }, { user: "dev:cy", name: "Cy Young" }] });
  const { collab, port, sent } = setup({ mentions });
  port.remote({ do: "thread", id: "t", anchor: { point: { x: 5, y: 5 } }, text: "first" }, "dev:bo", "Bo Burnham", "commenter");
  collab.openThread("t");
  const field = dom.root.find(e => e.tagName === "TEXTAREA");
  await type(field, "@cy");
  key(field, "Tab");
  await type(field, field.value + "@bo");
  key(field, "Enter");
  expect(field.value).toBe("@Cy.Young @Bo.Burnham ");
  await type(field, "thanks @Bo.Burnham and @Somebody.Else");          // cy's mention deleted again; Somebody.Else never picked
  key(field, "Enter");
  expect(sent).toEqual([{ do: "reply", id: "id1", thread: "t", text: "thanks @Bo.Burnham and @Somebody.Else", mentions: ["dev:bo"] }]);
  await type(field, "plain");
  key(field, "Enter");
  expect(sent[1]).toEqual({ do: "reply", id: "id2", thread: "t", text: "plain" });
  collab.destroy();

  dom = installDom();
  const bare = setup();
  bare.collab.startComment({ x: 1, y: 1 });
  expect(dom.root.find(e => e.getAttribute("role") === "listbox")).toBeFalsy();
  expect(byClass(bare.collab.parts.drawer, "notification-bell").length).toBe(0);
  bare.collab.destroy();
});

test("a guest is offered nobody: the server answers no names, so no picker opens and no id is sent", async () => {
  const mentions = fakeMentions({ people: [] });
  const { collab, sent } = setup({ mentions });
  collab.startComment({ x: 5, y: 5 });
  const field = dom.root.find(e => e.tagName === "TEXTAREA");
  await type(field, "hi @bo");
  expect(options(dom.root).length).toBe(0);
  key(field, "Enter");
  expect(sent).toEqual([{ do: "thread", id: "id1", anchor: { point: { x: 5, y: 5 } }, text: "hi @bo" }]);
  collab.destroy();
});

test("the Unread filter lists threads with someone else's comment not opened yet; opening reads it; a new reply makes it unread again; it is kept", () => {
  const { collab, port, clock, store } = setup();
  const d = collab.parts.drawer;
  const rows = () => byClass(d, "thread-row").map(r => r.getAttribute("data-thread"));
  port.remote({ do: "thread", id: "a", anchor: { point: { x: 5, y: 5 } }, text: "from bo" }, "dev:bo", "Bo", "commenter");
  port.remote({ do: "thread", id: "b", anchor: { point: { x: 9, y: 9 } }, text: "also bo" }, "dev:bo", "Bo", "commenter");
  port.thread({ id: "mine", anchor: { point: { x: 1, y: 1 } }, text: "my own" });
  port.remote({ do: "resolve", id: "b" }, "dev:bo", "Bo", "commenter");
  expect(button(d, "Unread").textContent).toBe("Unread 2");            // never one's own; a resolved thread counts too
  expect(button(d, "Resolved").textContent).toBe("Resolved 1");
  button(d, "Unread").click();
  expect(rows().sort()).toEqual(["a", "b"]);
  expect(button(d, "Unread").hasClass("on")).toBe(true);
  button(d, "Resolved").click();
  expect(rows()).toEqual(["b"]);
  button(d, "Unread").click();

  collab.openThread("a");                                              // opening a thread reads it
  expect(button(d, "Unread").textContent).toBe("Unread 1");
  expect(rows()).toEqual(["b"]);
  expect(Object.keys(JSON.parse(store.v))).toEqual(["a"]);
  collab.openThread(null);
  clock.advance?.(5000);
  port.remote({ do: "reply", id: "r1", thread: "a", text: "more" }, "dev:bo", "Bo", "commenter");
  expect(button(d, "Unread").textContent).toBe("Unread 2");
  collab.openThread("b"); collab.openThread("a"); collab.openThread(null);
  expect(button(d, "Unread").textContent).toBe("Unread 0");
  expect(d.textContent).toContain("Nothing unread.");
  collab.destroy();

  // The next visit starts from what was read.
  dom = installDom();
  const next = setup({ stored: store.v });
  next.port.remote({ do: "thread", id: "a", anchor: { point: { x: 5, y: 5 } }, text: "from bo" }, "dev:bo", "Bo", "commenter");
  next.port.remote({ do: "thread", id: "z", anchor: { point: { x: 5, y: 5 } }, text: "new" }, "dev:bo", "Bo", "commenter");
  button(next.collab.parts.drawer, "Unread").click();
  expect(byClass(next.collab.parts.drawer, "thread-row").map(r => r.getAttribute("data-thread"))).toEqual(["z"]);
  next.collab.destroy();
});

test("the bell shows the server's unread mentions, opens the thread here or the other board, marks read once, and asks again later", async () => {
  const mentions = fakeMentions({ notifications: [
    { board: "b1", boardTitle: "Q3 plan", thread: "t", comment: "c2", by: "dev:bo", name: `Bo ${EVIL}`, at: 30, read: false },
    { board: "b2", boardTitle: "Roadmap", thread: "x", comment: "x", by: "dev:cy", name: "Cy Young", at: 20, read: false },
    { board: "b2", boardTitle: "Roadmap", thread: "old", comment: "old", by: "dev:cy", name: "Cy Young", at: 10, read: true },
  ] });
  const { collab, port, clock, opened } = setup({ mentions });
  port.remote({ do: "thread", id: "t", anchor: { point: { x: 5, y: 5 } }, text: "first" }, "dev:bo", "Bo", "commenter");
  await flush();
  const d = collab.parts.drawer, bell = byClass(d, "notification-bell")[0];
  const items = () => byClass(d, "notification-item");
  expect(bell.getAttribute("aria-label")).toBe("Notifications (2 unread)");
  bell.click();
  expect(bell.getAttribute("aria-expanded")).toBe("true");
  expect(items().map(i => i.textContent)).toEqual([`Bo ${EVIL} mentioned youon this board`, "Cy Young mentioned youon Roadmap"]);
  expect(d.all().some(e => e.tagName === "IMG")).toBe(false);          // a hostile name is text

  items()[0].click();                                                  // this board: its thread opens, and it is read
  expect(collab.state.open).toBe("t");
  expect(mentions.calls.read).toEqual([{ items: [{ board: "b1", comment: "c2" }] }]);
  expect(bell.getAttribute("aria-label")).toBe("Notifications (1 unread)");
  bell.click();
  items()[0].click();                                                  // another board: the host opens it
  expect(opened).toEqual([["b2", "x"]]);
  expect(bell.getAttribute("aria-label")).toBe("Notifications");
  await flush();

  // A mention made while this board is open arrives without a reload (asked again on the slow tick)…
  mentions.add({ board: "b2", boardTitle: "Roadmap", thread: "y", comment: "y", by: "dev:cy", name: "Cy Young", at: 40, read: false });
  mentions.add({ board: "b1", boardTitle: "Q3 plan", thread: "t", comment: "c9", by: "dev:bo", name: "Bo", at: 50, read: false });
  const before = mentions.calls.lists;
  for (let i = 0; i < 60; i++) clock.advance(1000);
  await flush();
  expect(mentions.calls.lists).toBe(before + 1);
  expect(bell.getAttribute("aria-label")).toBe("Notifications (2 unread)");
  // …and "Mark all read" clears them at the server.
  bell.click();
  byClass(d, "notification-mark-all")[0].click();
  expect(mentions.calls.read.at(-1)).toEqual({ all: true });
  expect(bell.getAttribute("aria-label")).toBe("Notifications");
  await flush();
  port.setStatus("connecting"); port.setStatus("live");               // back to live: asked again, nothing unread is left
  await flush();
  expect(bell.getAttribute("aria-label")).toBe("Notifications");
  collab.destroy();
});
