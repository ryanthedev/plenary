// Comments on a layer inside an artboard: where the pin is, what the thread is called, mention chips, and when @ai is
// offered. The real port and overlay geometry, over a hand-driven layout.
import { test, expect, beforeEach, afterAll } from "bun:test";
import { installDom, byClass, button } from "./fake-dom.js";
import { fakeClock } from "./clock.js";
import { mountCollab } from "../../../web/adapters/dom/collab/ui.js";
import { collabFrame } from "../../../web/adapters/dom/collab/frame.js";
import { createArtboardLayouts, nodeBoundsOf, withNode, worldBounds } from "../../../web/adapters/dom/collab/node-bounds.js";
import { createFakePort } from "../../../web/adapters/collab/fake.js";
import { syncCollabPort } from "../../../web/adapters/collab/sync.js";
import { fakeAiRuns } from "../../../web/adapters/ai-runs/fake.js";
import { httpAiRuns } from "../../../web/adapters/ai-runs/http.js";
import { answersOn, botSignal } from "../../../web/core/collab/ai-signal.js";
import { anchorLabel } from "../../../web/core/collab/anchor-label.js";
import { mentionSegments, parseMentions } from "../../../web/core/mentions.js";
import { recordProblem } from "../../../packages/protocol/envelope.js";

const EVIL = `<img src=x onerror="alert(1)">`;
const SHA = "a".repeat(64), SHA2 = "b".repeat(64);
let dom;
beforeEach(() => { dom = installDom(); });
const nodeWas = Object.getOwnPropertyDescriptor(globalThis, "Node");
afterAll(() => { if (nodeWas) Object.defineProperty(globalThis, "Node", nodeWas); else delete globalThis.Node; });

const artboard = (o = {}, title = "Dashboard Screen", sha = SHA) => ({ id: "art", type: "image", x: 100, y: 50, width: 400, height: 200, angle: 0,
  customData: { artboard: { kind: "ui-ast-v1", astSha256: sha, rev: 1, width: 400, height: 200, title } }, ...o });
const AST = { rootId: "root", nodes: { root: { type: "artboard", name: "Root" }, cta: { type: "button", name: "Primary CTA" }, t: { type: "text" }, gone: { type: "text", name: "Old", isDeleted: true } } };

/** An overlay driven by hand: `rects` is what its iframe laid out; `live` false is an artboard with no iframe. */
function stage(el = artboard()) {
  const w = { el, live: true, rects: { root: { x: 0, y: 0, width: 400, height: 200 }, cta: { x: 40, y: 20, width: 80, height: 40 } }, tokens: {} };
  const doc = { get: id => (id === "art" ? w.el : null), get appState() { return { herdr: { tokens: w.tokens } }; } };
  w.rectOf = nodeBoundsOf({ nodeRectOf: (_s, _id, node) => (w.live && w.rects[node]) || null, getAst: () => (w.live ? AST : null) }, () => doc);
  return w;
}
function setup(w, { role = "editor", ui = {} } = {}) {
  const clock = fakeClock();
  const port = createFakePort({ role, me: { user: "me", name: "Jo", client: "c" }, now: clock.now, elements: { "board:art": w.el } });
  port.nodeRectOf = w.rectOf;
  port.anchorLabel = (stream, _id, nodeId) => (stream === "board" ? anchorLabel(w.el, { nodeId, ast: w.ast === undefined ? AST : w.ast }) : null);
  let n = 0;
  const collab = mountCollab({ root: dom.root, port, view: { toScreen: p => p, toWorld: p => p, scale: 1 }, clock: { ...clock, raf: fn => clock.setTimer(fn, 16) }, idGen: () => `id${++n}`, isMobile: () => false, ...ui });
  const move = o => { w.el = { ...w.el, ...o }; port.setElement("board", "art", w.el); collab.layout(); };
  return { port, collab, move };
}
const pin = () => { const p = byClass(dom.root, "pin").find(p => !p.hasClass("draft")); return [parseFloat(p.style.getPropertyValue("left")), parseFloat(p.style.getPropertyValue("top")) + 28].map(v => Math.round(v * 1000) / 1000); };
const box = name => dom.root.find(e => e.tagName === "TEXTAREA" && e.getAttribute("aria-label") === name);
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

test("worldBounds: all four corners, turned about the element's centre", () => {
  const r = { x: 40, y: 20, width: 80, height: 40 };
  expect(worldBounds(artboard(), r)).toEqual({ x: 140, y: 70, width: 80, height: 40 });
  // A quarter turn clockwise about (300, 150): (140,70)-(220,110) becomes (340,-10)-(380,70).
  const q = worldBounds(artboard({ angle: Math.PI / 2 }), r);
  for (const [k, v] of Object.entries({ x: 340, y: -10, width: 40, height: 80 })) expect(q[k]).toBeCloseTo(v, 9);
  // At 45° the box is wider than any two corners would give.
  const d = worldBounds(artboard({ angle: Math.PI / 4 }), r), side = (80 + 40) * Math.SQRT1_2;
  expect(d.width).toBeCloseTo(side, 9); expect(d.height).toBeCloseTo(side, 9);
});

test("withNode: only the same board element, and only an id the protocol takes", () => {
  const on = { stream: "board", element: "art" }, hit = (id, nodeId) => ({ el: { id }, row: { nodeId } });
  expect(withNode(on, hit("art", "cta"))).toEqual({ ...on, nodeId: "cta" });
  expect(withNode(on, hit("other", "cta"))).toBe(on);
  expect(withNode(on, null)).toBe(on);
  expect(withNode(null, hit("art", "cta"))).toBe(null);
  expect(withNode({ stream: "notes", element: "art" }, hit("art", "cta"))).toEqual({ stream: "notes", element: "art" });
  for (const [n, ok] of [[64, true], [65, false]]) {
    const anchor = { ...on, nodeId: "n".repeat(n), x: 1, y: 1 };
    expect(withNode(on, hit("art", anchor.nodeId))).toEqual(ok ? { ...on, nodeId: anchor.nodeId } : on);
    expect(recordProblem({ do: "thread", id: "t", text: "x", anchor }) === null).toBe(ok);
  }
});

test("a comment on a layer: what is saved, and the pin through move, rotation, a new layout and a reload", () => {
  const w = stage(), { port, collab, move } = setup(w, { ui: { stay: () => true } });
  collab.startComment({ x: 160, y: 80 }, { stream: "board", element: "art", nodeId: "cta" });
  box("Comment").value = "hi"; button(dom.root, "Comment").click();
  const { anchor } = port.log[0].op;
  expect(anchor).toEqual({ stream: "board", element: "art", nodeId: "cta", x: 160, y: 80, spot: { x: 0.25, y: 0.25 } });
  expect(recordProblem({ do: "thread", id: "t", text: "hi", anchor })).toBe(null);
  port.ackAll();
  expect(pin()).toEqual([160, 80]);
  move({ x: 200, y: 60 }); expect(pin()).toEqual([260, 90]);
  move({ x: 100, y: 50, angle: Math.PI / 2 }); expect(pin()).toEqual([370, 10]);   // (-140, -70) from the centre turns to (70, -140)
  move({ angle: 0 });
  w.rects.cta = { x: 200, y: 100, width: 80, height: 40 }; collab.layout(); expect(pin()).toEqual([320, 160]);
  const threads = port.records().threads;
  collab.destroy();
  dom = installDom();
  const again = createFakePort({ me: { user: "me", name: "Jo", client: "c2" }, threads, elements: { "board:art": w.el } });
  again.nodeRectOf = w.rectOf;
  const back = mountCollab({ root: dom.root, port: again, view: { toScreen: p => p, toWorld: p => p, scale: 1 }, clock: fakeClock() });
  expect(pin()).toEqual([320, 160]);
  back.destroy();
});

const turn = (p, angle, c = { x: 300, y: 150 }) => ({
  x: c.x + (p.x - c.x) * Math.cos(angle) - (p.y - c.y) * Math.sin(angle), y: c.y + (p.x - c.x) * Math.sin(angle) + (p.y - c.y) * Math.cos(angle) });

test("a comment made on a turned artboard keeps the very point that was clicked, at every later angle", () => {
  for (const made of [0, Math.PI / 4, Math.PI / 2, 2.5, -0.3]) {
    const w = stage(artboard({ angle: made })), { port, collab, move } = setup(w, { ui: { stay: () => true } });
    collab.startComment(turn({ x: 160, y: 80 }, made), { stream: "board", element: "art", nodeId: "cta" });
    box("Comment").value = "hi"; button(dom.root, "Comment").click();
    const { anchor } = port.log[0].op, at = turn({ x: 160, y: 80 }, made);
    expect(anchor.spot.x).toBeCloseTo(0.25, 9); expect(anchor.spot.y).toBeCloseTo(0.25, 9);
    expect(anchor.x).toBeCloseTo(at.x, 9); expect(anchor.y).toBeCloseTo(at.y, 9);
    port.ackAll();
    for (const angle of [0, Math.PI / 4, Math.PI, 5]) {
      move({ angle });
      const want = turn({ x: 160, y: 80 }, angle), is = pin();
      expect(is[0]).toBeCloseTo(want.x, 2); expect(is[1]).toBeCloseTo(want.y, 2);
    }
    collab.destroy();
  }
});

/** What the sandbox would answer for AST, and everything a commenter's page has: no iframe of its own. */
const ROWS = [["root", null, 0, 0, 400, 200], ["cta", "root", 40, 20, 80, 40], ["cta~label", "cta", 50, 25, 20, 10]]
  .map(([nodeId, parentId, x, y, width, height]) => ({ nodeId, parentId, type: "box", rect: { x, y, width, height }, isText: false }));
function reader(el = artboard()) {
  const w = { el, tokens: {}, asked: [], changes: 0, fail: false, gate: null, pauses: 0 };
  const doc = { get: id => (id === "art" ? w.el : null), get appState() { return { herdr: { tokens: w.tokens } }; } };
  const overlay = { nodeRectOf: () => null, getAst: () => null, shownLayout: () => null,
    layout: async (_ast, size) => { w.asked.push(size); await w.gate; if (w.fail) throw new Error("no answer"); return ROWS; } };
  w.layouts = createArtboardLayouts({ overlay, read: async () => AST, doc: () => doc, changed: () => { w.changes++; w.onChange?.(); }, pause: ms => { w.pauses++; return ms > 1000 ? new Promise(() => {}) : Promise.resolve(); } });
  w.rectOf = nodeBoundsOf(overlay, () => doc, w.layouts);
  return w;
}
const warned = async run => { const warn = console.warn, said = []; console.warn = (...a) => said.push(a); try { await run(); } finally { console.warn = warn; } return said; };
const rest = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

test("without any live iframe a layer's place is measured once, and again only when the design, size or tokens change", async () => {
  const w = reader();
  for (let i = 0; i < 5; i++) expect(w.rectOf("board", "art", "cta")).toBe(null);
  await rest();
  expect(w.rectOf("board", "art", "cta")).toEqual({ x: 140, y: 70, width: 80, height: 40 });
  expect(w.rectOf("board", "art", "missing")).toBe(null);
  w.el = { ...w.el, x: 110 };
  expect(w.rectOf("board", "art", "cta").x).toBe(150);
  await rest();
  expect([w.asked, w.changes]).toEqual([[{ width: 400, height: 200 }], 1]);
  w.el = { ...w.el, width: 500 }; w.rectOf("board", "art", "cta"); await rest();
  w.tokens = {}; w.rectOf("board", "art", "cta"); await rest();
  expect(w.asked.map(s => s.width)).toEqual([400, 500, 500]);
  const said = await warned(async () => {
    w.fail = true; w.tokens = {};
    for (let i = 0; i < 3; i++) { w.rectOf("board", "art", "cta"); await rest(); }
  });
  expect([w.asked.length, said.length]).toEqual([4, 1]);           // not tried again for its pins
  w.fail = false; w.layouts.retry(); w.rectOf("board", "art", "cta"); await rest();   // the link came back
  expect(w.rectOf("board", "art", "cta")).not.toBe(null);
});

test("a commenter with no live artboard comments on a layer: the box opens at once and Send waits for the layer", async () => {
  for (const angle of [0, Math.PI / 4]) {
    dom = installDom();
    const w = reader(artboard({ angle })), { port, collab } = setup(w, { role: "commenter", ui: { stay: () => true } });
    let release; w.gate = new Promise(r => { release = r; });
    const on = { stream: "board", element: "art" }, at = turn({ x: 155, y: 77 }, angle);       // on a part inside the button
    const layer = w.layouts.nodeAt("art", at);
    expect(layer).toBeInstanceOf(Promise);
    collab.startComment(at, on, { layer });
    box("Comment").value = "hi"; button(dom.root, "Comment").click();
    await rest();
    expect(port.log).toEqual([]);
    expect(dom.root.textContent).toContain("Finding the layer");
    release(); await rest(); await rest();
    const { anchor } = port.log[0].op;
    expect(anchor.nodeId).toBe("cta");
    expect(anchor.spot.x).toBeCloseTo(15 / 80, 9); expect(anchor.spot.y).toBeCloseTo(7 / 40, 9);
    expect(port.log).toHaveLength(1);
    expect(w.layouts.nodeAt("art", at)).toMatchObject({ nodeId: "cta" });                 // known now: no wait
    expect(w.layouts.nodeAt("art", { x: -5000, y: 0 })).toBe(null);
    collab.destroy();
  }
});

test("when the layers can't be read the comment goes on the artboard, and says so; a closed box sends nothing", async () => {
  await warned(async () => {
    const w = reader(), { port, collab } = setup(w, { role: "commenter", ui: { stay: () => true } });
    w.fail = true;
    const begin = () => { collab.startComment({ x: 160, y: 80 }, { stream: "board", element: "art" }, { layer: w.layouts.nodeAt("art", { x: 160, y: 80 }) }); box("Comment").value = "hi"; button(dom.root, "Comment").click(); };
    begin(); collab.dismiss(); await rest();
    expect(port.log).toEqual([]);
    begin(); await rest();
    expect(port.log[0].op.anchor).toEqual({ stream: "board", element: "art", x: 160, y: 80, spot: { x: 0.15, y: 0.15 } });
    expect(dom.root.textContent).toContain("Couldn't read this artboard's layers");
    collab.destroy();
  });
});

test("the bot signal: only an Admin's list is read, and any live bot token that reaches this board counts", async () => {
  const token = o => ({ id: "k", name: "B", user: "bot:x", tenant: "t", boardScope: null, scopes: ["boards:write"], createdAt: 1, lastUsedAt: null, revokedAt: null, ...o });
  for (const [o, want] of [[{}, true], [{ scopes: ["*"] }, true], [{ boardScope: "b" }, true], [{ boardScope: "other" }, false], [{ revokedAt: 5 }, false], [{ user: "dev:ada" }, false], [{ scopes: ["boards:read"] }, true], [{ scopes: ["boards:read"], boardScope: "other" }, false]])
    expect(answersOn(token(o), "b")).toBe(want);
  const calls = [], ask = (isAdmin, listTokens = async o => { calls.push(o); return [token({})]; }, selected = "t") =>
    botSignal({ board: "b", loadWorkspaces: async () => ({ tenants: [{ id: "t", isAdmin }], selected }), listTokens })();
  expect(await ask(false)).toBe(false);
  expect(await ask(true, undefined, null)).toBe(false);
  expect(calls).toEqual([]);
  expect(await ask(true)).toBe(true);
  expect(calls).toEqual([{ tenant: "t" }]);
  expect(await ask(true, async () => { throw new Error("403"); })).toBe(false);
});

test("a configured bot offers @ai once, and a revoked one no longer does", async () => {
  let ready = true;
  const { port, collab } = setup(stage(), { ui: { botConfigured: async () => ready } });
  port.here({ writers: [{ user: "google:1", name: "Ada", role: "editor" }], writerCount: 1, viewers: 0 });
  const offered = async () => {
    collab.startComment({ x: 1, y: 1 });
    const field = box("Comment"); field.value = "@"; field.dispatch("input"); await settle();
    const n = byClass(dom.root, "mention-option").filter(o => o.getAttribute("data-handle") === "ai").length;
    collab.dismiss(); return n;
  };
  expect(await offered()).toBe(1);
  ready = false;
  expect(await offered()).toBe(0);
  collab.destroy();
});

test("without an iframe a layer keeps its last place until its design, size or tokens change; then the host is used", () => {
  const w = stage(), at = () => w.rectOf("board", "art", "cta");
  const was = at();
  w.live = false;
  expect(at()).toEqual(was);
  w.el = artboard({ x: 110 }); expect(at()).toEqual({ ...was, x: was.x + 10 });
  for (const change of [() => { w.el = artboard({}, "D", SHA2); }, () => { w.el = artboard({ width: 500 }); }, () => { w.tokens = {}; }]) {
    w.el = artboard(); w.live = true; at(); w.live = false; expect(at()).toEqual(was);
    change(); expect(at()).toBe(null);
  }
  w.el = artboard(); w.live = true; at();
  delete w.rects.cta; expect(at()).toBe(null);           // laid out now, and not there
  w.live = false; expect(at()).toBe(null);
  expect(w.rectOf("notes", "art", "root")).toBe(null);
  // Never laid out here (a viewer): the spot is taken on the artboard, as PROTOCOL.md § Records says.
  const v = stage(); v.live = false;
  const { port, collab } = setup(v, { role: "viewer" });
  port.remote({ do: "thread", id: "t", anchor: { stream: "board", element: "art", nodeId: "cta", x: 160, y: 80, spot: { x: 0.25, y: 0.25 } }, text: "x" }, "a", "Ada");
  expect(pin()).toEqual([200, 100]);
  // Deleted: its own point, detached.
  port.setElement("board", "art", null); v.el = null; collab.layout();
  expect(pin()).toEqual([160, 80]);
  collab.openThread("t");
  expect(byClass(dom.root, "anchor")[0].textContent).toBe("Detached: its element was deleted");
  collab.destroy();
});

test("collabFrame re-resolves anchors when an artboard was laid out again, and only then", () => {
  const calls = []; let laid = 0;
  const ed = { sel: new Set(), view: { x: 0, y: 0, scale: 1 }, version: 1, doc: { rev: 1 } };
  const tick = collabFrame({ active: "board", eds: { board: ed, notes: { ...ed, doc: { rev: 1 } } }, version: () => 1 },
    { selection: () => true, layout: o => calls.push(o) }, { layoutRev: () => laid });
  tick(); tick(); expect(calls).toEqual([{ board: true }]);
  laid++; tick(); tick(); expect(calls).toEqual([{ board: true }, { board: true }]);
  ed.view = { x: 5, y: 0, scale: 1 }; tick(); expect(calls[2]).toEqual({ board: false });
});

test("names: artboard and layer, frame, inside a frame, or none", () => {
  const label = (nodeId, o = {}) => anchorLabel(artboard(), { nodeId, ast: AST, ...o });
  expect(label("cta")).toBe('On "Dashboard Screen" → Primary CTA');
  expect(label("t")).toBe('On "Dashboard Screen" → Text');
  for (const id of ["root", "gone", "missing", "constructor", undefined]) expect(label(id)).toBe('On "Dashboard Screen"');
  expect(label("cta", { ast: null })).toBe('On "Dashboard Screen"');
  expect(anchorLabel(artboard({}, " "), { nodeId: "cta", ast: AST })).toBe('On "Root" → Primary CTA');
  expect(anchorLabel(artboard({}, ""))).toBe('On "Artboard"');
  const frame = { id: "f", type: "frame", name: "Flow" };
  expect(anchorLabel(frame)).toBe('On "Flow"');
  expect(anchorLabel({ ...frame, name: null })).toBe('On "Frame"');
  expect(anchorLabel({ type: "rectangle", frameId: "f" }, { get: () => frame })).toBe('On an element in "Flow"');
  expect(anchorLabel({ type: "rectangle" })).toBe(null);
  expect(anchorLabel(null)).toBe(null);
});

test("header and drawer row say what a thread is on, follow a rename and a late design, and hold markup as text", () => {
  const w = stage(); w.ast = null;
  const { port, collab, move } = setup(w);
  port.remote({ do: "thread", id: "t", anchor: { stream: "board", element: "art", nodeId: "cta", x: 1, y: 1 }, text: "x" }, "a", "Ada");
  collab.openThread("t");
  const said = () => [byClass(dom.root, "anchor")[0].textContent, byClass(collab.parts.drawer, "on-what")[0].textContent];
  expect(said()).toEqual(Array(2).fill('On "Dashboard Screen"'));
  w.ast = AST; collab.layout();
  expect(said()).toEqual(Array(2).fill('On "Dashboard Screen" → Primary CTA'));
  const row = byClass(collab.parts.drawer, "thread-row")[0];
  move({ x: 300 });
  expect(byClass(collab.parts.drawer, "thread-row")[0]).toBe(row);   // only moved: the same row
  move(artboard({}, EVIL));
  expect(said()).toEqual(Array(2).fill(`On "${EVIL}" → Primary CTA`));
  expect(dom.created).not.toContain("IMG");
  collab.destroy();
});

test("the session's port carries nodeRectOf and names only when it is given them", () => {
  const els = { art: artboard() };
  const session = { connection: { client: "c", user: "me", status: "live", role: "editor", element: (_s, id) => els[id] ?? null }, roomUser: () => "me", onStatus: () => () => {}, onRoom: () => () => {} };
  const rect = { x: 1, y: 2, width: 3, height: 4 };
  const port = syncCollabPort(/** @type {any} */ (session), { name: "Jo", frame: fn => fn(), nodeRectOf: () => rect, artboardAst: () => /** @type {any} */ (AST) });
  expect(port.nodeRectOf("board", "art", "cta")).toBe(rect);
  expect(port.anchorLabel("board", "art", "cta")).toBe('On "Dashboard Screen" → Primary CTA');
  const plain = syncCollabPort(/** @type {any} */ (session), { name: "Jo", frame: fn => fn() });
  expect("nodeRectOf" in plain).toBe(false);
  expect(plain.anchorLabel("board", "art", "cta")).toBe('On "Dashboard Screen"');
});

test("mentionSegments: every occurrence, the text unchanged, the same tokens as parseMentions", () => {
  expect(mentionSegments("Hi @Ada, (@ai). @ada!")).toEqual([
    { text: "Hi ", mention: null }, { text: "@Ada", mention: "ada" }, { text: ", (", mention: null },
    { text: "@ai", mention: "ai" }, { text: "). ", mention: null }, { text: "@ada", mention: "ada" }, { text: "!", mention: null }]);
  for (const text of ["", "no one", "foo@bar.com", "@@al", "@a@b.co.", "@ai @ai\n@ai", "@" + "x".repeat(129), `@ada${EVIL}@bo`, "é@zoë @a.b_-"]) {
    const parts = mentionSegments(text);
    expect(parts.map(p => p.text).join("")).toBe(text);
    expect([...new Set(parts.flatMap(p => p.mention ?? []))]).toEqual(parseMentions(text));
  }
});

test("mentions are chips in the thread and the drawer; markup round them stays text", () => {
  const { port, collab } = setup(stage());
  const text = `@ai, see @Ada ${EVIL} @ai!`;
  port.remote({ do: "thread", id: "t", anchor: { point: { x: 1, y: 1 } }, text }, "a", "Ada");
  collab.openThread("t");
  for (const host of [byClass(dom.root, "mbody")[0].find(e => e.tagName === "P"), byClass(collab.parts.drawer, "txt")[0].childNodes[0]]) {
    expect(host.textContent).toBe(text);
    const chips = byClass(host, "mention-chip");
    expect(chips.map(c => [c.tagName, c.getAttribute("data-mention"), c.textContent])).toEqual([["SPAN", "ai", "@ai"], ["SPAN", "ada", "@Ada"], ["SPAN", "ai", "@ai"]]);
  }
  expect(dom.created).not.toContain("IMG");
  collab.destroy();
});

test("@ai is offered once when an AI is there, and not when it is off, refused or out of reach", async () => {
  const http = (status, body) => httpAiRuns({ token: "session", fetch: /** @type {any} */ (async () => Response.json(body, { status })) });
  const bot = [{ user: "bot:ai", name: "AI", role: "editor" }, { user: "bot:2", name: "Helper", role: "editor" }];
  for (const [aiRuns, writers, want] of [
    [fakeAiRuns({ state: "on" }), [], 1], [fakeAiRuns({ state: "on" }), bot, 1], [fakeAiRuns(), bot, 1], [null, bot, 1],
    [fakeAiRuns(), [], 0], [fakeAiRuns({ state: "forbidden" }), [], 0], [null, [], 0],
    [http(403, { error: { message: "forbidden" } }), [], 0], [http(401, {}), [], 0], [http(200, { runs: [] }), [], 0],
    [http(200, { runs: [], aiAvailable: true }), [], 1],
  ]) {
    dom = installDom();
    const { port, collab } = setup(stage(), { role: "commenter", ui: { board: "b", aiRuns } });
    port.here({ writers: [...writers, { user: "google:1", name: "Ada", role: "editor" }], writerCount: 1, viewers: 0 });
    collab.startComment({ x: 1, y: 1 });
    const field = box("Comment"); field.value = "@"; field.dispatch("input");
    for (let i = 0; i < 5; i++) { await settle(); await Bun.sleep(0); }
    const handles = byClass(dom.root, "mention-option").map(o => o.getAttribute("data-handle"));
    expect(handles.filter(x => x === "ai")).toHaveLength(want);
    expect(handles).toContain("ada");
    expect(dom.root.textContent).not.toContain("forbidden");
    collab.destroy();
  }
});

test("@ai goes away when the server stops allowing the question", async () => {
  let answer = /** @type {any} */ ({ runs: [], aiAvailable: true });
  const { port, collab } = setup(stage(), { ui: { aiRuns: { list: async () => answer, revert: async () => ({ error: "x" }) } } });
  const offered = async () => {
    collab.startComment({ x: 1, y: 1 });
    const field = box("Comment"); field.value = "@ai"; field.dispatch("input"); await settle();
    const on = byClass(dom.root, "mention-option").some(o => o.getAttribute("data-handle") === "ai");
    collab.dismiss(); return on;
  };
  expect(await offered()).toBe(true);
  answer = { error: "forbidden" };
  port.remote({ do: "thread", id: "t", anchor: { point: { x: 1, y: 1 } }, text: "done\n[ai-run:new]" }, "bot:1", "Helper");
  collab.openThread("t"); await settle();                 // a run it doesn't know: asks again
  expect(await offered()).toBe(false);
  collab.destroy();
});
