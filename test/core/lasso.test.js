// Select's drag from an empty spot: a freehand loop or a box. The pure loop geometry, what a loop takes (groups, labels,
// locked, crossed), what a press grabs, and that a cancel gives the earlier selection back.
import { test, expect } from "bun:test";
import { Editor } from "../../packages/core/editor.js";
import { makeElement } from "../../packages/core/model.js";
import { insideLoop, crossesPolyline, loopTouches, outlinePoints } from "../../packages/core/geometry.js";
import { RegionPick } from "../../packages/core/region.js";
import { THEMES } from "../../web/adapters/dom/paint.js";

const FILL = { backgroundColor: "#a5d8ff" };
const rect = (id, x, y, o = {}) => makeElement("rectangle", { id, x, y, width: 60, height: 60, ...o });
const TOUCH = { pointerType: "touch", pointerId: 1, isPrimary: true };

function board(elements, o = {}) {
  let t = 1000;
  const ed = new Editor({ scene: { elements }, clock: () => t, ...o });
  ed.setSize(800, 600); ed.view = { x: 0, y: 0, scale: 1 };
  return Object.assign(ed, { wait: ms => { t += ms; } });
}
const at = ([x, y]) => ({ x, y });
const ids = ed => [...ed.sel].sort();
function trace(ed, pts, m = { lasso: true }) {
  ed.pointerDown(at(pts[0]), m);
  for (let i = 1; i < pts.length; i++) for (let k = 1; k <= 8; k++) ed.pointerMove({ x: pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k / 8, y: pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k / 8 }, m);
}
function lasso(ed, pts, m) { trace(ed, pts, m); ed.pointerUp(at(pts[pts.length - 1]), m); }
const tap = (ed, p, m = {}) => { ed.pointerDown(at(p), m); ed.pointerUp(at(p), m); };

// ── geometry ──

test("insideLoop: concave loops, either direction, and a loop drawn over itself has no hole", () => {
  const c = [[0, 0], [100, 0], [100, 30], [30, 30], [30, 70], [100, 70], [100, 100], [0, 100]];
  for (const loop of [c, [...c].reverse()]) {
    expect(insideLoop([10, 50], loop)).toBe(true);
    expect(insideLoop([60, 50], loop)).toBe(false);   // in the mouth of the C
    expect(insideLoop([-5, 50], loop)).toBe(false);
  }
  const sq = [[0, 0], [100, 0], [100, 100], [0, 100]];
  expect(insideLoop([50, 50], [...sq, ...sq])).toBe(true);
  expect(insideLoop([50, 50], [])).toBe(false);
});

test("loopTouches: encloses, crosses, and leaves alone what lies around it", () => {
  const loop = [[0, 0], [100, 0], [100, 100], [0, 100]];
  expect(loopTouches(loop, [[20, 20], [40, 40]])).toBe(true);
  expect(loopTouches(loop, [[-50, 50], [150, 50]])).toBe(true);     // right through, no point inside
  expect(loopTouches(loop, [[120, 20], [140, 40]])).toBe(false);
  expect(loopTouches(loop, [[-50, -50], [150, -50], [150, 150], [-50, 150], [-50, -50]])).toBe(false);   // a shape around the loop
  expect(loopTouches(loop, [[50, 50]])).toBe(true);
  expect(crossesPolyline([0, 0], [10, 10], [[0, 10], [10, 0]])).toBe(true);
  expect(crossesPolyline([0, 0], [10, 10], [[20, 10], [30, 0]])).toBe(false);
});

test("outlinePoints follow rotation and the shape, not its box", () => {
  const ed = board([rect("r", 0, 0, { width: 100, height: 20, angle: Math.PI / 2 }), makeElement("diamond", { id: "d", x: 200, y: 0, width: 100, height: 100 })]);
  const xs = outlinePoints(ed.doc, ed.doc.get("r")).map(p => p[0]);
  expect(Math.min(...xs)).toBeCloseTo(40); expect(Math.max(...xs)).toBeCloseTo(60);
  const d = outlinePoints(ed.doc, ed.doc.get("d"));
  expect(d[0]).toEqual(d[d.length - 1]);
  expect(d.some(p => p[0] < 210 && p[1] < 10)).toBe(false);
});

// ── what a loop takes ──

test("a loop selects what it encloses or crosses, not what its box covers", () => {
  const ed = board([rect("in", 100, 100, FILL), rect("cut", 280, 100, FILL), rect("corner", 330, 330, FILL), rect("far", 600, 400, FILL)]);
  lasso(ed, [[60, 60], [310, 60], [310, 130], [60, 350]]);
  expect(ids(ed)).toEqual(["cut", "in"]);
  expect(ed.g).toBe(null);
  // The same drag as a box takes only what lies wholly in it.
  lasso(ed, [[60, 60], [310, 60], [310, 180]], {});
  expect(ids(ed)).toEqual(["in"]);
});

test("the incremental pick is the plain rule for every element, all along the loop and across a remote edit", () => {
  const els = [], types = ["rectangle", "ellipse", "diamond", "arrow", "freedraw"];
  for (let i = 0; i < 120; i++) {
    const type = types[i % 5], x = (i * 97) % 760, y = (i * 53) % 560;
    els.push(makeElement(type, { id: `e${i}`, x, y, ...(i % 5 < 3 ? { width: 40, height: 26, angle: i % 3 ? 0 : 0.7 } : { points: [[0, 0], [30, 12], [44, -20]] }) }));
  }
  const ed = board(els), pick = new RegionPick(ed.doc), path = [[400, 90]];
  let most = 0;
  for (let i = 1; i <= 60; i++) {
    const a = i / 60 * Math.PI * 2 - Math.PI / 2, tip = [400 + Math.cos(a) * 260, 300 + Math.sin(a) * 210 * (i % 7 ? 1 : 0.8)];
    if (i === 30) ed.receive({ elements: [{ ...ed.doc.get("e7"), x: 390, y: 290, version: 50 }] });
    const got = [...pick.inLoop(path, tip)].sort();
    const want = ed.doc.visible().filter(el => loopTouches([...path, tip], outlinePoints(ed.doc, el))).map(el => el.id).sort();
    expect(got).toEqual(want);
    most = Math.max(most, got.length);
    if (i % 3) path.push(tip);
  }
  expect(most).toBeGreaterThan(30);
});

test("groups go whole, a label picks its container, locked elements follow the box's rule", () => {
  const els = [
    rect("g1", 100, 100, { ...FILL, groupIds: ["inner", "outer"] }), rect("g2", 600, 100, { ...FILL, groupIds: ["outer"] }),
    rect("lock", 100, 200, { ...FILL, locked: true }),
    makeElement("arrow", { id: "arrow", x: 100, y: 450, points: [[0, 0], [400, 0]] }),
    makeElement("text", { id: "label", containerId: "arrow", text: "yes\nor\nno", x: 270, y: 410, width: 60, height: 75, fontSize: 28 }),
  ];
  const ed = board(els);
  lasso(ed, [[80, 80], [180, 80], [180, 280], [80, 280]]);
  expect(ids(ed)).toEqual(["g1", "g2", "lock"]);
  const box = board(els);
  lasso(box, [[80, 80], [180, 280]], {});
  expect(ids(box)).toEqual(ids(ed));
  // Only the top of the arrow's label, well above the line itself.
  ed.pointerDown({ x: 240, y: 380 }, { lasso: true });
  for (const p of [[360, 380], [360, 420], [240, 420]]) ed.pointerMove(at(p), { lasso: true });
  ed.pointerUp({ x: 240, y: 420 }, { lasso: true });
  expect(ids(ed)).toEqual(["arrow"]);
});

test("elements on a hidden layer are not taken", () => {
  const ed = board([rect("a", 100, 100, FILL)]);
  ed.doc.setLocalLayerFilter(() => false);
  lasso(ed, [[80, 80], [200, 80], [200, 200], [80, 200]]);
  expect(ids(ed)).toEqual([]);
});

test("Shift adds to the selection; without it the loop starts afresh", () => {
  const ed = board([rect("a", 100, 100, FILL), rect("b", 400, 100, FILL)]), round = [[380, 80], [480, 80], [480, 180], [380, 180]];
  ed.select(["a"]);
  lasso(ed, round, { lasso: true, shift: true });
  expect(ids(ed)).toEqual(["a", "b"]);
  lasso(ed, round);
  expect(ids(ed)).toEqual(["b"]);
});

test("asked for during a box drag, the loop takes over from the press and stays", () => {
  const ed = board([rect("mid", 200, 200, FILL)]);
  trace(ed, [[100, 100], [400, 100], [400, 400]], {});
  expect(ed.g.lasso).toBe(false); expect(ids(ed)).toEqual(["mid"]);
  ed.pointerMove({ x: 390, y: 120 }, { lasso: true });
  expect(ed.g.lasso).toBe(true);
  ed.pointerMove({ x: 380, y: 110 }, {});
  ed.pointerUp({ x: 380, y: 110 }, {});
  expect(ids(ed)).toEqual([]);   // the drag went along two sides and back: nothing is inside
});

// ── what a press takes ──

test("an unselected element is selected by the press and moves with the same drag", () => {
  const ed = board([rect("a", 100, 100, FILL)]);
  trace(ed, [[130, 130], [180, 150]], { ...TOUCH, lasso: true });
  expect(ids(ed)).toEqual(["a"]);
  ed.pointerUp({ x: 180, y: 150 }, { ...TOUCH, lasso: true });
  expect(ed.doc.get("a").x).toBeCloseTo(150);
});

test("the empty middle of an unfilled shape starts the selection gesture; a tap there selects the shape", () => {
  for (const m of [{}, { lasso: true }, { ...TOUCH, lasso: true }]) {
    const ed = board([rect("big", 100, 100, { width: 400, height: 300 }), rect("in", 200, 200, FILL)]);
    lasso(ed, [[180, 180], [300, 180], [300, 300], [180, 290]], m);
    expect(ed.doc.get("big").x).toBe(100);
    if (m.lasso) expect(ids(ed)).toEqual(["in"]);
    tap(ed, [400, 300], m);
    expect(ids(ed)).toEqual(["big"]);
    tap(ed, [400, 300], { ...m, shift: true });
    expect(ids(ed)).toEqual([]);
    // Selected, it moves from its middle as before.
    ed.select(["big"]);
    trace(ed, [[400, 300], [420, 330]], m); ed.pointerUp({ x: 420, y: 330 }, m);
    expect(ed.doc.get("big").x).toBeCloseTo(120);
  }
});

test("a labelled or filled shape is still grabbed by its middle, and so is any outline", () => {
  const ed = board([
    rect("lab", 100, 100, { width: 200, height: 120 }), makeElement("text", { id: "t", containerId: "lab", text: "Hi", x: 190, y: 150, width: 20, height: 25 }),
    rect("open", 400, 100, { width: 200, height: 120 }),
  ]);
  for (const [id, p] of /** @type {[string, number[]][]} */ ([["lab", [120, 200]], ["open", [400, 160]]])) {
    ed.select([]);
    const x = ed.doc.get(id).x;
    lasso(ed, [p, [p[0] + 40, p[1]]]);
    expect(ids(ed)).toEqual([id]);
    expect(ed.doc.get(id).x).toBeCloseTo(x + 40);
  }
});

test("a drag inside the selection's box moves it, a tap there on another shape's empty middle selects that shape", () => {
  const ed = board([rect("big", 50, 50, { width: 500, height: 400 }), rect("a", 100, 100, FILL), rect("b", 300, 300, FILL)]);
  ed.select(["a", "b"]);
  lasso(ed, [[230, 230], [250, 230]]);
  expect(ids(ed)).toEqual(["a", "b"]);
  expect(ed.doc.get("a").x).toBeCloseTo(120);
  tap(ed, [230, 230]);
  expect(ids(ed)).toEqual(["big"]);
});

test("the cursor says 'move' only where a drag would move", () => {
  const ed = board([rect("big", 100, 100, { width: 300, height: 300 })]);
  ed.pointerMove({ x: 250, y: 250 }); expect(ed.hover).toBe("big"); expect(ed.cursor()).toBe("default");
  ed.pointerMove({ x: 100, y: 250 }); expect(ed.cursor()).toBe("move");
  ed.select(["big"]); ed.pointerMove({ x: 250, y: 250 }); expect(ed.cursor()).toBe("move");
});

// ── cancel ──

test("a second finger, Escape and pointercancel all bring the earlier selection back", () => {
  const m = { ...TOUCH, lasso: true }, second = { x: 500, y: 500 }, two = { ...TOUCH, pointerId: 2, isPrimary: false };
  const cancels = {
    finger: ed => ed.pointerDown(second, two), escape: ed => ed.key("escape"), cancel: ed => ed.pointerCancel({ x: 300, y: 300 }, m),
  };
  for (const [how, cancel] of Object.entries(cancels)) for (const shift of [false, true]) {
    const ed = board([rect("a", 100, 100, FILL), rect("b", 400, 100, FILL)]);
    ed.select(["a"]);
    trace(ed, [[380, 80], [480, 80], [480, 180], [380, 180]], { ...m, shift });
    expect(ed.sel.has("b")).toBe(true);
    ed.wait(500);
    cancel(ed);
    expect([how, ids(ed)]).toEqual([how, ["a"]]);
    if (how !== "finger") { expect(ed.g).toBe(null); continue; }
    expect(ed.g.kind).toBe("pinch");
    const { scale } = ed.view;
    ed.pointerMove({ x: 700, y: 560 }, two);
    expect(ed.view.scale).toBeGreaterThan(scale);
    expect(ids(ed)).toEqual(["a"]);
  }
});

test("the loop is painted while it is drawn, in both themes, and gone after", () => {
  for (const theme of Object.values(THEMES)) {
    const ed = board([]), loops = () => ed.displayList(theme).filter(i => i.t === "path" && i.stroke === theme.accent && i.cmds.length > 10);
    trace(ed, [[100, 100], [300, 100], [300, 300]]);
    expect(loops().length).toBe(1);
    ed.pointerUp({ x: 300, y: 300 });
    expect(loops().length).toBe(0);
  }
});

test("a move of the loop asks the spatial index, not the whole board", () => {
  const els = [];
  for (let i = 0; i < 4000; i++) els.push(rect(`e${i}`, 1000 + (i % 80) * 100, 1000 + Math.floor(i / 80) * 100, FILL));
  const ed = board([...els, rect("near", 100, 100, FILL)]);
  trace(ed, [[80, 80], [200, 80], [200, 200], [80, 200]]);
  expect(ids(ed)).toEqual(["near"]);
  expect(ed.region.pick.outlines.size).toBeLessThan(10);
});

// ── hidden elements ──

const layer = (id, visible = true) => ({ id, name: id, visible, locked: false });
const onLayer = (id, o = {}) => ({ ...FILL, customData: { layer: id, z: 1 }, ...o });

test("a hidden member of a group is never selected, by click, box or loop, and Delete leaves it", () => {
  const els = [rect("seen", 100, 100, onLayer("top", { groupIds: ["g"] })), rect("also", 200, 100, onLayer("top", { groupIds: ["g"] })), rect("hid", 600, 400, onLayer("low", { groupIds: ["g"] }))];
  const around = [[80, 80], [180, 80], [180, 180], [80, 180]];
  const picks = {
    click: ed => tap(ed, [130, 130]), shift: ed => tap(ed, [130, 130], { shift: true }),
    box: ed => lasso(ed, [around[0], around[2]], {}), loop: ed => lasso(ed, around),
  };
  for (const how of ["shared", "local"]) for (const [name, pick] of Object.entries(picks)) {
    const ed = new Editor({ scene: { elements: els.map(e => structuredClone(e)), appState: { herdr: { layers: [layer("low", how !== "shared"), layer("top")] } } } });
    ed.setSize(800, 600); ed.view = { x: 0, y: 0, scale: 1 };
    if (how === "local") ed.doc.setLocalLayerFilter(id => id !== "low");
    pick(ed);
    expect([how, name, ids(ed)]).toEqual([how, name, ["also", "seen"]]);
    ed.key("delete");
    expect(ed.doc.live().map(e => e.id)).toEqual(["hid"]);
  }
});

test("a layer hidden during the loop stays out of the restored selection, and out of what Shift adds to", () => {
  const ed = board([rect("a", 100, 100, onLayer("low")), rect("b", 100, 200, onLayer("top")), rect("c", 400, 100, onLayer("top"))], {});
  ed.receive({ appState: { layers: [layer("low"), layer("top")] } });
  const round = [[380, 80], [480, 80], [480, 180], [380, 180]];
  for (const end of ["cancel", "release"]) {
    ed.select(["a", "b"]);
    trace(ed, round, { lasso: true, shift: true });
    expect(ids(ed)).toEqual(["a", "b", "c"]);
    ed.receive({ appState: { layers: [layer("low", false), layer("top")] } });
    ed.pointerMove({ x: 381, y: 170 }, { lasso: true, shift: true });
    if (end === "cancel") ed.key("escape"); else ed.pointerUp({ x: 381, y: 170 });
    expect([end, ids(ed)]).toEqual([end, end === "cancel" ? ["b"] : ["b", "c"]]);
    ed.receive({ appState: { layers: [layer("low"), layer("top")] } });
  }
});

// ── a cancelled gesture is not a tap ──

test("a finger that moved past the drag slop makes no two- or three-finger tap; one that stayed put does", () => {
  const f = (pointerId, isPrimary = false) => ({ ...TOUCH, pointerId, isPrimary, lasso: true });
  // Where the first finger goes down: an empty spot (loop), on an element (move), and an empty spot with the Hand (pan).
  const starts = { loop: [300, 300], move: [130, 150], hand: [300, 300], locked: [530, 430] };
  for (const [kind, [x, y]] of Object.entries(starts)) for (const fingers of [2, 3]) for (const far of [0, 5, 8, 10]) {
    const ed = board([rect("a", 100, 100, FILL), rect("lock", 500, 400, { ...FILL, locked: true })]);
    ed.select(["a"]); ed.nudge(0, 40); if (fingers === 3) ed.undo();
    ed.select([]); ed.setTool(kind === "hand" ? "hand" : "select");
    const was = ed.doc.get("a").y;
    ed.pointerDown({ x, y }, f(1, true)); ed.wait(20);
    if (far) ed.pointerMove({ x: x + far, y }, f(1));
    if (kind === "loop") expect(ed.g.dragged).toBe(far >= 8);
    ed.wait(20);
    for (let i = 2; i <= fingers; i++) ed.pointerDown({ x: x + 60 * i, y }, f(i));
    ed.wait(40);
    for (let i = 1; i <= fingers; i++) ed.pointerUp({ x: i === 1 ? x + far : x + 60 * i, y }, f(i));
    const tapped = fingers === 2 ? 100 : 140;
    expect([kind, fingers, far, ed.doc.get("a").y]).toEqual([kind, fingers, far, far >= 8 ? was : tapped]);
  }
});

// ── cost ──

test("a move looks at the new end of the loop only, however long it is and however much it encloses", () => {
  const els = [];
  for (let i = 0; i < 400; i++) els.push(rect(`e${i}`, 200 + (i % 20) * 20, 100 + Math.floor(i / 20) * 20, { width: 8, height: 8 }));
  const ed = board(els), pick = new RegionPick(ed.doc);
  let reads = 0;
  const N = 1000, on = i => {   // a point on the loop that counts how often it is looked at
    const a = i / N * Math.PI * 2, y = 300 + Math.sin(a) * 390;
    return Object.defineProperty([400 + Math.cos(a) * 390, y], 1, { get: () => { reads++; return y; } });
  };
  const path = [];
  for (let i = 0; i < N; i++) { path.push(on(i)); pick.inLoop(path, on(i + 1)); }
  const move = () => { reads = 0; const n = pick.inLoop(path, on(N)).size; return { n, reads }; };
  const quiet = move();
  expect(quiet.n).toBe(400);
  expect(quiet.reads).toBeLessThan(400 * 20);
  // Someone else's edit does not start the windings over: at most one more pass along the loop.
  ed.receive({ elements: [{ ...ed.doc.get("e7"), strokeColor: "#e03131", version: 50 }] });
  const edited = move();
  expect(edited.n).toBe(400);
  expect(edited.reads).toBeLessThan(400 * 20 + N * 20);
});
