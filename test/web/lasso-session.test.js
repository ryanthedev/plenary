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
