// Select's box and loop through the session: which stream a press goes to, notes and their owners, and a cancel that
// restores both streams' selections.
import { test, expect } from "bun:test";
import { localRoom } from "../../web/adapters/transport/local.js";
import { createSession } from "../../web/core/session.js";
import { makeElement } from "../../packages/core/model.js";
import { browserClock } from "../../web/adapters/clock/browser.js";

const USERS = { "t-ada": { user: "ada", role: "owner" }, "t-cy": { user: "cy", role: "annotator" }, "t-di": { user: "di", role: "annotator" } };
const L = { lasso: true }, FILL = { backgroundColor: "#ffec99", width: 60, height: 60 };
const TOUCH = { ...L, pointerType: "touch", pointerId: 1, isPrimary: true };

function people() {
  const net = localRoom({ users: USERS });
  const [ada, cy, di] = ["t-ada", "t-cy", "t-di"].map(token => {
    const s = createSession({ join: () => net.join(), token, board: "b1", client: token, user: USERS[token].user, clock: browserClock() });
    s.setSize(1000, 700);
    return s;
  });
  net.settle();
  for (const s of [ada, cy, di]) { for (const ed of Object.values(s.eds)) ed.view = { x: 0, y: 0, scale: 1 }; s.setTool("select"); }
  const add = (s, stream, id, x, y, o = FILL) => { s.act(stream, ed => ed.transact(tx => { tx.add(makeElement("rectangle", { id, x, y, ...o })); })); net.settle(); };
  return { net, ada, cy, di, add };
}
const around = (x, y, r = 100) => [[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]];
function trace(s, pts, m = L) { pts.forEach(([x, y], i) => (i ? s.pointerMove({ x, y }, m) : s.pointerDown({ x, y }, m))); }
function loop(s, pts, m = L) { trace(s, pts, m); const [x, y] = pts[pts.length - 1]; s.pointerUp({ x, y }, m); }
const tap = (s, x, y, m = L) => { s.pointerDown({ x, y }, m); s.pointerUp({ x, y }, m); };
const sel = s => ({ board: [...s.eds.board.sel].sort(), notes: [...s.eds.notes.sel].sort() });

test("an annotator's loop takes their own notes and leaves others'", () => {
  const { cy, di, add } = people();
  add(cy, "notes", "mine", 200, 200); add(di, "notes", "theirs", 300, 200);
  loop(cy, around(280, 230, 120));
  expect(sel(cy)).toEqual({ board: [], notes: ["mine"] });
  // Someone else's note does not move, and says so.
  loop(cy, [[330, 230], [400, 300]]);
  expect(cy.takeFlash()).toContain("someone else's");
  expect(cy.eds.notes.doc.get("theirs").x).toBe(300);
});

test("the empty middle of someone else's shape: a drag selects, a tap is refused and keeps the selection", () => {
  const { cy, di, add } = people();
  add(di, "notes", "ring", 100, 100, { width: 500, height: 400 }); add(cy, "notes", "mine", 200, 200);
  loop(cy, around(230, 230, 60));
  expect(sel(cy).notes).toEqual(["mine"]);
  expect(cy.takeFlash()).toBeFalsy();
  tap(cy, 500, 400);
  expect(cy.takeFlash()).toContain("someone else's");
  expect(sel(cy).notes).toEqual(["mine"]);
});

test("a presenter's loop takes board elements, or notes where there are none", () => {
  const { ada, cy, add } = people();
  add(ada, "board", "b", 200, 200); add(cy, "notes", "n", 300, 200); add(cy, "notes", "n2", 700, 500);
  loop(ada, around(280, 230, 120));
  expect(sel(ada)).toEqual({ board: ["b"], notes: [] }); expect(ada.active).toBe("board");
  loop(ada, around(730, 530));
  expect(sel(ada)).toEqual({ board: [], notes: ["n2"] }); expect(ada.active).toBe("notes");
  loop(ada, around(330, 230, 60), { ...L, shift: true });
  expect(sel(ada)).toEqual({ board: [], notes: ["n", "n2"] });
  // Inside the selected notes' box a drag moves them.
  loop(ada, [[500, 400], [520, 400]]);
  expect(ada.eds.notes.doc.get("n").x).toBeCloseTo(320);
});

test("a presenter inside an unfilled note: a board element there is grabbed, a drag loops, a tap selects the note", () => {
  const { ada, cy, add } = people();
  add(cy, "notes", "ring", 100, 100, { width: 500, height: 400 }); add(ada, "board", "b", 200, 200);
  loop(ada, around(230, 230, 60));
  expect(sel(ada)).toEqual({ board: ["b"], notes: [] });
  tap(ada, 500, 400);
  expect(sel(ada)).toEqual({ board: [], notes: ["ring"] }); expect(ada.active).toBe("notes");
  ada.key("escape");
  loop(ada, [[230, 230], [250, 230]]);
  expect(ada.eds.board.doc.get("b").x).toBeCloseTo(220);
  expect(ada.eds.notes.doc.get("ring").x).toBe(100);
});

test("a cancel restores the earlier selection of both streams", () => {
  const cancels = {
    escape: s => s.key("escape"), cancel: s => s.pointerCancel({ x: 300, y: 300 }, TOUCH),
    finger: s => s.pointerDown({ x: 600, y: 600 }, { ...TOUCH, pointerId: 2, isPrimary: false }),
  };
  for (const [how, cancel] of Object.entries(cancels)) {
    const { ada, cy, add } = people();
    add(ada, "board", "b", 200, 200); add(cy, "notes", "n", 700, 500);
    tap(ada, 730, 530, TOUCH);
    expect(sel(ada).notes).toEqual(["n"]);
    trace(ada, around(230, 230), TOUCH);
    expect(sel(ada)).toEqual({ board: ["b"], notes: [] });
    cancel(ada);
    expect([how, sel(ada), ada.active]).toEqual([how, { board: [], notes: ["n"] }, "notes"]);
    ada.pointerUp({ x: 600, y: 600 }, { ...TOUCH, pointerId: 2 }); ada.pointerUp({ x: 300, y: 300 }, TOUCH);
    expect(sel(ada).notes).toEqual(["n"]);
    expect(ada.gesture).toBe(null);
  }
});

// ── one tool, both Editors ──

const tools = s => [s.tool, s.eds.board.tool, s.eds.notes.tool];

test("after Eraser, then a Note placed, Select selects: a drag from an unfilled note's middle erases nothing", () => {
  for (const m of [L, {}]) {
    const { net, ada, cy, add } = people();
    add(cy, "notes", "ring", 100, 100, { width: 500, height: 400 }); add(ada, "board", "b", 200, 200);
    ada.setTool("eraser"); ada.setTool("note");
    ada.pointerDown({ x: 800, y: 600 }, m); ada.pointerUp({ x: 800, y: 600 }, m);
    ada.eds.notes.setText("hi"); ada.eds.notes.commitText();
    expect(tools(ada)).toEqual(["select", "select", "select"]);
    loop(ada, [[150, 150], [300, 150], [300, 300], [150, 300]], m);
    loop(ada, [[150, 150], [300, 300]], m);
    net.settle();
    expect(cy.eds.board.doc.get("b")).toBeTruthy();
    expect(sel(ada).board).toEqual(["b"]);
  }
});

test("both Editors hold the session's tool, however it changes", () => {
  const { ada, cy, add } = people();
  add(ada, "board", "b", 200, 200); add(cy, "notes", "n", 600, 400);
  const agree = (tool, core = tool) => expect(tools(ada)).toEqual([tool, core, core]);
  const drawRect = () => { ada.pointerDown({ x: 400, y: 100 }); ada.pointerMove({ x: 450, y: 150 }); ada.pointerUp({ x: 450, y: 150 }); };
  ada.setTool("eraser"); agree("eraser");
  ada.setTool("highlighter"); agree("highlighter", "freedraw");
  ada.setTool("image"); agree("image", "select");
  ada.setTool("rectangle"); agree("rectangle");
  drawRect(); agree("select");                                            // the release
  ada.setTool("text"); ada.pointerDown({ x: 700, y: 100 }); ada.pointerCancel({ x: 700, y: 100 }); agree("select");
  ada.eds.board.cancelText();
  ada.setTool("eraser"); ada.act("notes", n => n.beginText(n.doc.get("n"), { x: 630, y: 430 })); agree("select");   // a menu's "edit"
  ada.eds.notes.cancelText();
  ada.setTool("hand"); ada.key("escape"); agree("hand");
  ada.setTool("select"); ada.key("r", { alt: true }); agree("select");    // not a tool key: the toolbar says Select
  ada.setTool("arrow"); ada.pointerDown({ x: 50, y: 50 }); ada.pointerUp({ x: 50, y: 50 }); tap(ada, 90, 50, {}); ada.pointerMove({ x: 90, y: 90 }); ada.key("enter"); agree("select");
});

test("a note placed from a menu while highlighting gives the pen its own style back", () => {
  const { ada } = people();
  const pen = { ...ada.eds.notes.style };
  ada.setTool("highlighter"); expect(ada.eds.notes.style.strokeWidth).toBe(16);
  ada.placeNote({ x: 300, y: 300 });
  expect(tools(ada)).toEqual(["select", "select", "select"]);
  expect(ada.eds.notes.style).toEqual(pen);
  expect(ada.eds.notes.text).toBeTruthy();                               // still typing in the new note
});

test("with the tool locked, a note placed from a menu leaves the Eraser on its own stream", () => {
  const { ada, cy, add } = people();
  add(cy, "notes", "n", 200, 200); add(ada, "board", "b", 200, 400);
  ada.toggleLock(); ada.setTool("eraser"); ada.placeNote({ x: 700, y: 500 }, "hi");
  expect(tools(ada)).toEqual(["eraser", "eraser", "eraser"]);
  loop(ada, [[230, 150], [230, 440]], {});
  expect(ada.eds.notes.doc.get("n")).toBeTruthy();
  expect(ada.eds.board.doc.get("b")).toBe(null);
});

// ── cancels ──

test("undo and redo during a loop cancel it as Escape does: one stream is selected, as before the press", () => {
  const undos = {
    cmdZ: s => s.key("z", { cmd: true }), ctrlY: s => s.key("y", { ctrl: true }),
    button: s => s.act(s.active, ed => ed.undo()),
  };
  for (const [how, undo] of Object.entries(undos)) {
    const { ada, cy, add } = people();
    add(cy, "notes", "n", 700, 500); add(ada, "board", "b", 200, 200); add(ada, "board", "b2", 500, 100);
    if (how === "ctrlY") { ada.key("z", { cmd: true }); }
    tap(ada, 730, 530);
    trace(ada, around(230, 230));
    expect(sel(ada)).toEqual({ board: ["b"], notes: [] });
    undo(ada);
    expect([how, sel(ada), ada.active, ada.selecting()]).toEqual([how, { board: [], notes: ["n"] }, "notes", false]);
    ada.pointerMove({ x: 100, y: 300 }, L); ada.pointerUp({ x: 100, y: 300 }, L);
    expect([how, sel(ada)]).toEqual([how, { board: [], notes: ["n"] }]);
    expect(ada.gesture).toBe(null);
  }
});

test("a note whose layer was hidden during the loop does not come back with the cancel", () => {
  const { ada, cy, add } = people();
  add(cy, "notes", "n", 700, 500); add(ada, "board", "b", 200, 200);
  tap(ada, 730, 530);
  trace(ada, around(230, 230));
  ada.eds.notes.doc.setLocalLayerFilter(() => false);
  ada.key("escape");
  expect(sel(ada)).toEqual({ board: [], notes: [] });
});
