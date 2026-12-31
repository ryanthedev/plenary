// What comment mode (web/adapters/dom/app.js) needs of the collab UI: a comment sent straight back to the board, a
// refused one put back in its composer, the page's one rule for who may comment, and pins that can all be pressed.
import { test, expect, beforeEach, afterAll } from "bun:test";
import { installDom, byClass, button } from "./fake-dom.js";
import { mountCollab, PIN_HIT_PX } from "../../../web/adapters/dom/collab/ui.js";
import { createFakePort } from "../../../web/adapters/collab/fake.js";
import { spreadPins, recordsView, reanchor } from "../../../web/core/collab/records-model.js";
import { commentProblem, moderationOf, recordProblem } from "../../../web/core/collab/gate.js";
import { mentionHandles } from "../../../web/core/mentions.js";
import { fakeClock } from "./clock.js";

let dom;
beforeEach(() => { dom = installDom(); });
const nodeWas = Object.getOwnPropertyDescriptor(globalThis, "Node");
afterAll(() => { if (nodeWas) Object.defineProperty(globalThis, "Node", nodeWas); else delete globalThis.Node; });

function setup(role = "commenter", ui = {}) {
  const clock = fakeClock();
  const port = createFakePort({ role, me: { user: "me", name: "Jo", client: "me-1" }, now: clock.now, elements: { "board:ship": { x: 100, y: 100, width: 80, height: 40 } } });
  let n = 0;
  const collab = mountCollab({ root: dom.root, port, view: { toScreen: p => p, toWorld: p => p, scale: 1 }, clock: { ...clock, raf: fn => clock.setTimer(fn, 16) }, idGen: () => `id${++n}`, isMobile: () => true, ...ui });
  return { clock, port, collab };
}
const sheet = () => byClass(dom.root, "mp2-sheet")[0];
const box = name => dom.root.find(e => e.tagName === "TEXTAREA" && e.getAttribute("aria-label") === name);
const pins = () => byClass(dom.root, "pin").filter(p => !p.hasClass("draft") && !p.hasClass("cluster"));
const at = el => [el.style.getPropertyValue("left"), el.style.getPropertyValue("top")];

test("stay: sending goes back to the board with the new pin, and opens no thread", () => {
  const { port, collab } = setup("commenter", { stay: () => true });
  collab.startComment({ x: 120, y: 130 }, { stream: "board", element: "ship" });
  expect(sheet().hasClass("compact")).toBe(true);
  expect(at(byClass(dom.root, "draft")[0])).toEqual(["120px", "102px"]);        // the spot is marked while typing
  port.setElement("board", "ship", { x: 200, y: 100, width: 80, height: 40 }); collab.layout();
  expect(at(byClass(dom.root, "draft")[0])).toEqual(["220px", "102px"]);        // and moves with its element
  box("Comment").value = "here"; button(sheet(), "Comment").click();
  expect([collab.state.compose, collab.state.open, sheet(), byClass(dom.root, "draft").length]).toEqual([null, null, undefined, 0]);
  expect(pins().map(p => p.getAttribute("aria-label"))).toEqual(["Comment by Jo: here"]);
  collab.destroy();
});

test("a refused comment opens its composer again, with its text, at its spot; a refused reply is back in its box", () => {
  const { port, collab } = setup("annotator", { stay: () => true });
  collab.startComment({ x: 120, y: 130 }, { stream: "board", element: "ship" });
  box("Comment").value = "keep me"; button(sheet(), "Comment").click();
  port.refuseNext("board-locked", "");
  expect(collab.state.toast).toBe("Not saved: the presenter has locked audience edits");
  expect(collab.state.compose).toEqual({ x: 120, y: 130, on: { stream: "board", element: "ship" } });
  expect(box("Comment").value).toBe("keep me");
  // One refused while another is being written joins it.
  button(sheet(), "Comment").click(); collab.startComment({ x: 1, y: 1 });
  box("Comment").value = "second"; port.refuseNext("board-locked", "");
  expect(box("Comment").value).toBe("second\nkeep me");
  collab.dismiss(); expect(collab.dismiss()).toBe(false);

  port.remote({ do: "thread", id: "t", anchor: { point: { x: 1, y: 1 } }, text: "hello" }, "maya", "Maya");
  collab.openThread("t"); box("Reply").value = "my reply"; button(sheet(), "Send").click();
  expect(box("Reply").value).toBe("");
  port.refuseNext("user-muted", "");
  expect(box("Reply").value).toBe("my reply");
  collab.destroy();
});

test("outside comment mode a refused comment is kept for the next composer", () => {
  const { port, collab } = setup();
  collab.startComment({ x: 5, y: 5 }); box("Comment").value = "keep me"; button(sheet(), "Comment").click();
  port.refuseNext("board-locked", "");
  collab.startComment({ x: 9, y: 9 });
  expect(box("Comment").value).toBe("keep me");
  collab.destroy();
});

test("a refused comment joins an unrelated draft that holds the same letters, once", () => {
  const { port, collab } = setup("annotator", { stay: () => true });
  collab.startComment({ x: 1, y: 1 }); box("Comment").value = "yes"; button(sheet(), "Comment").click();
  collab.startComment({ x: 500, y: 500 }); box("Comment").value = "yesterday";
  port.refuseNext("board-locked", ""); expect(box("Comment").value).toBe("yesterday\nyes");
  port.refuseAgain(); expect(box("Comment").value).toBe("yesterday\nyes");             // the same action, told twice
  collab.dismiss();

  port.remote({ do: "thread", id: "t", anchor: { point: { x: 1, y: 1 } }, text: "hello" }, "maya", "Maya");
  collab.openThread("t"); box("Reply").value = "no"; button(sheet(), "Send").click();
  box("Reply").value = "not now"; port.refuseNext("board-locked", ""); port.refuseAgain();
  expect(box("Reply").value).toBe("not now\nno");
  collab.destroy();
});

test("a refused comment is in sight at once, wherever it was sent from, also while commenting is not allowed", () => {
  let why = "";
  const { port, collab } = setup("commenter", { whyNotComment: () => why });
  collab.startComment({ x: 5, y: 6 }); box("Comment").value = "keep me"; button(sheet(), "Comment").click();
  expect(collab.state.open).toBe("id1");                                         // not comment mode: its thread opens
  why = "You can't comment now."; port.refuseNext("board-locked", "");
  expect([collab.state.open, collab.state.compose]).toEqual([null, { x: 5, y: 6, on: null }]);
  expect([box("Comment").value, button(sheet(), "Comment").disabled]).toEqual(["keep me", true]);
  collab.destroy();
});

test("replies written on a comment that is then refused come back with it: sent ones, and one half typed", () => {
  const { port, collab } = setup("annotator", { stay: () => true });
  collab.startComment({ x: 5, y: 6 }); box("Comment").value = "first"; button(sheet(), "Comment").click();
  const id = collab.records().threads[0].id;
  collab.openThread(id); box("Reply").value = "sent reply"; button(sheet(), "Send").click();
  box("Reply").value = "half"; box("Reply").dispatch("input", { currentTarget: box("Reply") });
  port.refuseNext("board-locked", "");                                           // the comment, while its thread is open
  expect([collab.state.open, collab.state.compose]).toEqual([null, { x: 5, y: 6, on: null }]);
  expect(box("Comment").value).toBe("first\nhalf");
  port.refuseNext("board-locked", "");                                           // then its reply
  expect(box("Comment").value).toBe("first\nhalf\nsent reply");
  collab.destroy();
});

test("a reply refused after the composer of its comment was closed opens it again; another thread's draft stays there", () => {
  const { port, collab } = setup("annotator", { stay: () => true });
  port.remote({ do: "thread", id: "t", anchor: { point: { x: 1, y: 1 } }, text: "hello" }, "maya", "Maya");
  collab.startComment({ x: 5, y: 6 }); box("Comment").value = "first"; button(sheet(), "Comment").click();
  const id = collab.records().threads.find(t => t.id !== "t").id;
  collab.openThread(id); box("Reply").value = "sent reply"; button(sheet(), "Send").click();
  collab.openThread("t"); box("Reply").value = "for t"; box("Reply").dispatch("input", { currentTarget: box("Reply") });
  port.refuseNext("board-locked", ""); expect(box("Comment").value).toBe("first");
  button(sheet(), "Cancel")?.click(); collab.dismiss();
  port.refuseNext("board-locked", "");
  expect(collab.state.compose).toEqual({ x: 5, y: 6, on: null });
  expect(box("Comment").value).toContain("sent reply");
  collab.openThread("t"); expect(box("Reply").value).toBe("for t");
  collab.destroy();
});

test("the page's rule stops a new comment, says why, and keeps what was typed", () => {
  let why = "";
  const { port, collab } = setup("commenter", { whyNotComment: () => why });
  collab.startComment({ x: 5, y: 5 }); box("Comment").value = "typed";
  why = "You can't comment now."; collab.layout();
  expect(button(sheet(), "Comment").disabled).toBe(true);
  expect(byClass(sheet(), "collab-why")[0].textContent).toBe(why);
  expect(box("Comment").value).toBe("typed");
  collab.dismiss(); expect(collab.startComment({ x: 5, y: 5 })).toBe(false);
  expect(port.log).toEqual([]);
  collab.destroy();
});

test("the page hears when a field is in use, and where the comment is written", () => {
  const fields = [], composes = [];
  const { port, collab, clock } = setup("commenter", { onField: on => fields.push(on), onCompose: (c, el) => composes.push(c && [c.x, c.y, el === sheet()]) });
  collab.startComment({ x: 5, y: 6 }); collab.dismiss();
  expect([fields, composes]).toEqual([[true, false], [[5, 6, true], null]]);
  port.remote({ do: "thread", id: "t", anchor: { point: { x: 1, y: 1 } }, text: "hello" }, "maya", "Maya");
  collab.openThread("t"); expect(fields.length).toBe(2);                         // reading is not writing
  box("Reply").dispatch("focus"); box("Reply").dispatch("blur"); expect(fields.at(-1)).toBe(true);   // the tap on Send comes after the blur
  clock.advance(400); expect(fields).toEqual([true, false, true, false]);
  collab.destroy();
});

test("the Comments list's Add comment button is there for who may write, and its rows jump to where the thread is now", () => {
  let added = 0;
  const { port, collab } = setup("commenter", { onAdd: () => { added++; } });
  port.remote({ do: "thread", id: "t", anchor: { stream: "board", element: "ship", x: 180, y: 100 }, text: "hello" }, "maya", "Maya");
  const d = collab.parts.drawer;
  button(d, "Add comment").click(); expect(added).toBe(1);
  port.setElement("board", "ship", { x: 500, y: 300, width: 80, height: 40 }); collab.layout();
  byClass(d, "thread-row")[0].click();
  expect(port.jumps).toEqual([{ x: 580, y: 300 }]);
  port.setStatus("live", "viewer"); expect(button(d, "Add comment").hidden).toBe(true);
  collab.destroy();
});

test("the composer's popover keeps off the new pin: on its right, else on its left, else over it", () => {
  const { collab } = setup("commenter", { isMobile: () => false });
  const box = (x, y) => {
    collab.startComment({ x, y });
    const s = byClass(dom.root, "collab-pop")[0].style, [left, top, width] = ["left", "top", "width"].map(k => Number.parseFloat(s.getPropertyValue(k)));
    collab.dismiss();
    return { left, top, width };
  };
  const w = dom.root.clientWidth, r = box(200, 300), l = box(w - 60, 300);
  expect(r.left).toBeGreaterThanOrEqual(230);
  expect(l.left + l.width).toBeLessThanOrEqual(w - 60);
  dom.root.clientWidth = 420;                                                    // room on neither side
  expect(box(200, 100).top).toBeGreaterThanOrEqual(100);
  dom.root.clientWidth = w;
  collab.destroy();
});

test("two pins on one spot, or close together, are set a finger apart; both open", () => {
  const { port, collab } = setup();
  for (const [id, x] of [["a", 300], ["b", 300], ["c", 320]]) port.remote({ do: "thread", id, anchor: { point: { x, y: 200 } }, text: id }, "maya", "Maya");
  const where = pins().map(p => at(p).map(Number.parseFloat));
  expect(where[0]).toEqual([300, 172]);                                          // the first keeps its spot
  for (const [i, a] of where.entries()) for (const b of where.slice(i + 1)) expect(Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]))).toBeGreaterThanOrEqual(PIN_HIT_PX);
  for (const p of pins()) { p.click(); expect(collab.state.open).toBe(p.getAttribute("data-thread")); collab.openThread(null); }
  collab.destroy();
});

test("many comments on one spot: the open pin and the cluster of the others can both be pressed", () => {
  const { port, collab } = setup();
  for (let i = 0; i < 6; i++) port.remote({ do: "thread", id: `t${i}`, anchor: { point: { x: 300, y: 200 } }, text: `n${i}` }, "maya", "Maya");
  collab.openThread("t3");
  const place = () => [...pins(), ...byClass(dom.root, "cluster")].map(p => at(p).map(Number.parseFloat));
  const [open, cluster] = place();
  expect([place().length, open]).toEqual([2, [300, 172]]);                       // the open one keeps its spot
  expect(Math.max(Math.abs(open[0] - cluster[0]), Math.abs(open[1] - cluster[1]))).toBeGreaterThanOrEqual(PIN_HIT_PX);
  collab.openThread(null); expect(place()).toEqual([[300, 172]]);                // on its own the cluster has the spot back
  expect(byClass(dom.root, "cluster")[0].textContent).toBe("6");
  collab.destroy();
});

test("spreadPins: a crowd becomes one cluster, never the open pin; far pins are left alone", () => {
  const same = Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, x: 10, y: 10 })), far = { id: "far", x: 900, y: 900 };
  const { pins, clusters } = spreadPins([...same, far], { scale: 1, gap: 44, keep: ["s3"] });
  expect(pins.map(p => p.t.id)).toEqual(["s3", "far"]);
  expect(pins.every(p => p.dx === 0 && p.dy === 0)).toBe(true);
  expect(clusters.map(c => [c.n, c.ids.includes("s3")])).toEqual([[8, false]]);
  // Coordinates so large that a gap adds nothing to them: it still ends.
  expect(spreadPins([{ id: "a", x: 1e300, y: 1e300 }, { id: "b", x: 1e300, y: 1e300 }], { scale: 8, gap: 44 }).pins.length).toBe(2);
});

test("commentProblem: every role but the viewer, not under the lock or a mute; owner and editor always", () => {
  const why = (role, moderation = { locked: false, mutedUsers: [] }) => commentProblem({ role, user: "u", moderation })?.code ?? null;
  const roles = ["owner", "editor", "annotator", "commenter", "viewer", null];
  expect(roles.map(r => why(r))).toEqual([null, null, null, null, "forbidden", "connecting"]);
  expect(roles.map(r => why(r, { locked: true, mutedUsers: [] }))).toEqual([null, null, "board-locked", "board-locked", "forbidden", "connecting"]);
  expect(why("commenter", { locked: false, mutedUsers: ["u"] })).toBe("user-muted");
  expect(moderationOf({ herdr: { moderation: { locked: 1, mutedUsers: ["a", "a", 3] } } })).toEqual({ locked: false, mutedUsers: ["a"] });
});

test("a point anchor carries nothing else, as the room says", () => {
  const op = anchor => recordProblem("editor", "u", { do: "thread", id: "x", anchor, text: "hi" }, [])?.code ?? null;
  expect(op({ point: { x: 1, y: 1 } })).toBe(null);
  expect(op({ point: { x: 1, y: 1 }, spot: { x: 0, y: 0 } })).toBe("bad-op");
  expect(op({ point: null, stream: "board", element: "e", x: 1, y: 1 })).toBe("bad-op");
});

for (const mobile of [false, true]) for (const label of ["Comment", "Reply"]) {
  test(`${label} picker owns all five keys and saves selections (mobile=${mobile})`, () => {
    const { port, collab } = setup("editor", { isMobile: () => mobile });
    port.here({ writers: [{ user: "google:123", name: "Maya" }, { user: "bot:x", name: "Robot" }] });
    port.remote({ do: "thread", id: "t", anchor: { point: { x: 4, y: 5 } }, text: "hey" }, "google:456", "Maya");
    const open = () => label === "Comment" ? collab.startComment({ x: 1, y: 1 }) : collab.openThread("t");
    open();
    const field = box(label);
    const type = () => { field.value = "@"; field.dispatch("input"); };
    type();
    if (!mobile) {
      // The thread body does not shrink. Only the sticky reply footer stays visible when it overflows.
      const host = byClass(dom.root, "mention-host")[0];
      expect(host.parentNode).toBe(field.parentNode);
      expect(host.parentNode.hasClass("reply")).toBe(true);
    }
    const choices = byClass(dom.root, "mention-option").map(e => e.getAttribute("data-handle"));
    expect(choices.filter(h => h === "ai")).toHaveLength(1);
    expect(new Set(choices.filter(h => h.startsWith("maya_"))).size).toBe(2);
    expect(choices).toHaveLength(3);
    field.dispatch("keydown", { key: "Enter", isComposing: true });
    field.dispatch("keydown", { key: "Escape", keyCode: 229 });
    expect(field.value).toBe("@");
    for (const key of ["ArrowDown", "ArrowUp", "Escape", "Tab", "Enter"]) {
      let stopped = false, prevented = false;
      field.dispatch("keydown", { key, stopPropagation() { stopped = true; }, preventDefault() { prevented = true; } });
      field.dispatch("keyup", { key });
      expect([stopped, prevented]).toEqual([true, true]);
      expect(box(label)).toBe(field);
      expect(port.records().pending.length).toBe(0);
      if (key === "Escape") expect(byClass(dom.root, "mention-picker")[0].hidden).toBe(true);
      if (["Tab", "Enter"].includes(key)) expect(field.value).toBe("@" + choices[0] + " ");
      if (key === "Escape" || key === "Tab") type();
    }
    collab.dismiss(); open();
    expect(box(label).value).toBe(field.value);
    collab.destroy();
  });
}

test("presence, earlier signatures and id-only picks all identify the same reader", () => {
  const { port, collab } = setup();
  const drawer = collab.parts.drawer;
  const thread = (id, text, user, name) => port.remote({ do: "thread", id, anchor: { point: { x: 1, y: 2 } }, text }, user, name);
  thread("old", "Earlier comment", "me", "Jo Smith");
  const handles = ["Jo Smith", "Jo Live", ""].flatMap(name => mentionHandles("me", name));
  handles.forEach((handle, i) => thread("topic" + i, "@" + handle, "jo", "Another Jo"));
  button(drawer, "Mentions").click();
  const rows = () => byClass(drawer, "thread-row").length;
  expect(rows()).toBe(4);
  port.here({ writers: [{ user: "me", name: "Jo Live" }] });
  expect(rows()).toBe(6);
  port.here({ writers: [] });
  byClass(drawer, "notification-bell")[0].click();
  expect(byClass(drawer, "notification-item")).toHaveLength(6);
  collab.destroy();
});

test("mentions filter, read badge and unread filter survive reopening the board", () => {
  const prefs = new Map();
  for (const read of [false, true]) {
    const { port, collab } = setup("commenter", { prefs, board: "b" });
    for (const id of ["a", "b"]) port.remote({ do: "thread", id, anchor: { point: { x: 2, y: 3 } }, text: id === "a" ? "@jo hi" : "hey" }, "other", "Other");
    const drawer = collab.parts.drawer;
    const rows = () => byClass(drawer, "thread-row").length;
    button(drawer, "Mentions").click(); expect(rows()).toBe(1);
    button(drawer, "Unread").click(); expect(rows()).toBe(read ? 1 : 2);
    expect(byClass(drawer, "notification-badge")[0].hidden).toBe(read);
    if (!read) {
      byClass(drawer, "notification-bell")[0].click();
      byClass(drawer, "notification-item")[0].click();
      expect(collab.state.open).toBe("a");
      expect(rows()).toBe(1);
    }
    button(drawer, "Resolved").click(); expect(collab.state.list).toBe("resolved");
    button(drawer, "All").click(); expect(rows()).toBe(2);
    collab.destroy();
  }
});

test("node pins follow bounds, fall back to the host and detach without looking up a deleted host", () => {
  let rect = { x: 10, y: 20, width: 20, height: 10 }, deleted = false;
  const locator = {
    element: () => deleted ? null : { x: 0, y: 0, width: 100, height: 80 },
    spotAt: () => ({ x: 50, y: 20 }),
    nodeRectOf(...args) {
      expect(deleted).toBe(false);
      expect(args).toEqual(["board", "ship", "n"]);
      return rect;
    },
  };
  const threads = [{ x: 0.5, y: 0.25 }, undefined].map((spot, id) => ({
    id, anchor: { stream: "board", element: "ship", nodeId: "n", x: 4, y: 5, spot }, comments: [{ id, text: "hi" }],
  }));
  const rv = recordsView({ threads }, { me: { user: "me" }, role: "editor", ...locator });
  const pinsAt = () => rv.threads.map(t => [t.x, t.y, t.detached]);
  expect(pinsAt()).toEqual([[20, 22.5, false], [30, 20, false]]);
  rect = { x: 50, y: 30, width: 40, height: 20 }; reanchor(rv, locator);
  expect(pinsAt()).toEqual([[70, 35, false], [90, 30, false]]);
  for (rect of [null, { x: NaN, y: 1, width: 1, height: 1 }, {}]) {
    reanchor(rv, locator);
    expect(pinsAt()).toEqual([[50, 20, false], [100, 0, false]]);
  }
  rect = { x: 10, y: 20, width: 20, height: 10 }; reanchor(rv, locator);
  expect(pinsAt()[0]).toEqual([20, 22.5, false]);
  deleted = true; reanchor(rv, locator);
  expect(pinsAt()).toEqual([[4, 5, true], [4, 5, true]]);
});

test("draft, sent thread and refused composer retain a node-relative spot", () => {
  const { port, collab } = setup("editor", { stay: () => true });
  const on = { stream: "board", element: "ship", nodeId: "child" };
  let x = 110;
  port.nodeRectOf = () => ({ x, y: 120, width: 20, height: 20 });
  collab.startComment({ x: 115, y: 130 }, on);
  x = 120; collab.layout();
  expect(at(byClass(dom.root, "draft")[0])).toEqual(["125px", "102px"]);
  box("Comment").value = "test"; button(sheet(), "Comment").click();
  expect(port.records().pending[0].op.anchor).toEqual({ ...on, x: 115, y: 130, spot: { x: 0.25, y: 0.5 } });
  port.refuseNext("board-locked", "");
  expect(collab.state.compose.on).toEqual(on);
  collab.destroy();
});

for (const role of ["owner", "editor", "annotator", "commenter", "viewer"]) {
  test(`human run reference preserves author and gates changelog actions for ${role}`, async () => {
    let lists = 0;
    const aiRuns = { async list() { lists++; return { runs: [{ id: "change" }], aiAvailable: false }; } };
    const { port, collab } = setup(role, { aiRuns });
    const anchor = { point: { x: 3, y: 1 } };
    port.remote({ do: "thread", id: "t", anchor, text: "Looks good\n[ai-run:change]" }, "google:2", "Jamie");
    port.remote({ do: "reply", thread: "t", id: "r", text: "Also\n[ai-run:unknown]" }, "google:2", "Jamie");
    port.remote({ do: "reply", thread: "t", id: "b", text: "Updated" }, "bot:1", "Helper");
    expect(lists).toBe(0);
    collab.openThread("t"); await Promise.resolve();
    const messages = byClass(dom.root, "msg");
    expect(messages[0].textContent).toContain("Jamie");
    expect(messages[0].textContent).not.toContain("[ai-run:");
    expect(byClass(messages[0], "av")).toHaveLength(1);
    expect(port.records().threads[0].comments[0].text).toContain("[ai-run:change]");
    expect(byClass(dom.root, "changelog-badge")).toHaveLength(3);
    const editor = ["owner", "editor"].includes(role);
    expect(lists).toBe(editor ? 1 : 0);
    expect(byClass(messages[0], "revert")).toHaveLength(editor ? 1 : 0);
    expect(byClass(dom.root, "revert")).toHaveLength(editor ? 1 : 0);
    expect(byClass(messages[0], "resolve")).toHaveLength(role === "viewer" ? 0 : 1);
    if (role === "commenter") {
      byClass(messages[0], "resolve")[0].click();
      expect(port.records().pending[0].op.do).toBe("resolve");
    }
    port.setStatus("live", "viewer");
    expect(byClass(dom.root, "revert")).toHaveLength(0);
    collab.destroy();
  });
}

test("revert prevents double posts, retries failures and persists the reported outcome", async () => {
  let finish, posts = 0, revertedAt = null;
  const aiRuns = {
    async list() { return { runs: [{ id: "run", revertedAt }], aiAvailable: true }; },
    revert(board, id) {
      expect([board, id]).toEqual(["board", "run"]);
      posts++;
      return new Promise(resolve => { finish = resolve; });
    },
  };
  const control = () => byClass(dom.root, "revert")[0];
  for (const reload of [false, true]) {
    const { port, collab } = setup("editor", { aiRuns, board: "board" });
    port.remote({ do: "thread", id: "t", anchor: { point: { x: 1, y: 1 } }, text: "[ai-run:run]" }, "bot:1", "Bot");
    collab.openThread("t"); await Promise.resolve();
    if (!reload) {
      const first = control();
      first.click(); first.click();
      expect(posts).toBe(1); expect(control().disabled).toBe(true);
      finish({ error: "Permission denied" }); await Promise.resolve();
      expect(collab.state.toast).toContain("Permission denied");
      expect(control().disabled).toBe(false);
      control().click(); revertedAt = 123;
      finish({ revertedAt }); await Promise.resolve();
      expect(collab.state.toast).toContain("reverted");
    }
    expect(control().textContent).toBe("Reverted"); expect(control().disabled).toBe(true);
    collab.destroy();
  }
});

test("AI availability is lazy, reserves @ai, and refreshes both composers", async () => {
  let calls = 0;
  const aiRuns = { async list() { calls++; return { runs: [], aiAvailable: true }; } };
  const { port, collab } = setup("commenter", { aiRuns });
  port.here({ writers: [{ user: "google:1", name: "Ai" }] });
  collab.startComment({ x: 1, y: 1 });
  const input = field => { field.value = "@ai"; field.dispatch("input"); };
  const options = () => byClass(dom.root, "mention-option").map(o => o.getAttribute("data-handle"));
  expect(calls).toBe(0);
  input(box("Comment"));
  expect(options()[0]).toStartWith("ai_");
  await Promise.resolve();
  expect(options()[0]).toBe("ai");
  box("Comment").dispatch("keydown", { key: "Enter" });
  button(sheet(), "Comment").click();
  expect(port.records().pending[0].op.text).toBe("@ai");
  input(box("Reply")); expect(options()[0]).toBe("ai");
  expect(calls).toBe(1);
  collab.destroy();
});

test("Mark all read is scoped by board and user, and a missing AI port hides Revert", () => {
  const prefs = new Map();
  for (const [board, user, read] of [["b", "mo", false], ["b", "mo", true], ["c", "mo", false], ["b", "alex", false]]) {
    const { port, collab } = setup("owner", { board, prefs });
    port.me.user = user;
    port.remote({ do: "thread", id: "a", anchor: { point: { x: 1, y: 2 } }, text: "@jo hi\n[ai-run:abc]" }, "google:1", "Ada");
    const drawer = collab.parts.drawer;
    const badge = byClass(drawer, "notification-badge")[0];
    expect(badge.hidden).toBe(read);
    byClass(drawer, "notification-bell")[0].click();
    button(drawer, "Mark all read").click();
    expect(badge.hidden).toBe(true);
    collab.openThread("a");
    expect(byClass(dom.root, "revert")).toHaveLength(0);
    expect(byClass(dom.root, "changelog-badge")).toHaveLength(1);
    collab.destroy();
  }
});

test("Escape stays closed when a delayed availability response arrives", async () => {
  let finish;
  const aiRuns = { list: () => new Promise(resolve => { finish = resolve; }) };
  const { port, collab } = setup("editor", { aiRuns });
  port.here({ writers: [{ user: "google:1", name: "Tess" }] });
  collab.startComment({ x: 0, y: 0 });
  const field = box("Comment");
  field.value = "@"; field.dispatch("input");
  field.dispatch("keydown", { key: "Escape" });
  field.dispatch("keyup", { key: "Escape" });
  finish({ runs: [], aiAvailable: true }); await Promise.resolve();
  expect(byClass(dom.root, "mention-picker")[0].hidden).toBe(true);
  collab.destroy();
});
