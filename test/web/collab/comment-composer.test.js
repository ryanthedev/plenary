// What comment mode (web/adapters/dom/app.js) needs of the collab UI: a comment sent straight back to the board, a
// refused one put back in its composer, the page's one rule for who may comment, and pins that can all be pressed.
import { test, expect, beforeEach, afterAll } from "bun:test";
import { installDom, byClass, button } from "./fake-dom.js";
import { mountCollab, PIN_HIT_PX } from "../../../web/adapters/dom/collab/ui.js";
import { createFakePort } from "../../../web/adapters/collab/fake.js";
import { spreadPins } from "../../../web/core/collab/records-model.js";
import { commentProblem, moderationOf, recordProblem } from "../../../web/core/collab/gate.js";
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
