// Web integration for Jira, Linear & GitHub rich link cards:
// desktop paste, mobile clipboard paste, Canvas2D paint smoke test, and click-to-open (badge, Cmd+Click, HUD pill).
import { test, expect, afterAll } from "bun:test";
import { localRoom } from "../../web/adapters/transport/local.js";
import { createSession } from "../../web/core/session.js";
import { memoryStore } from "../../web/adapters/storage/memory.js";
import { mountApp } from "../../web/adapters/dom/app.js";
import { paint, THEMES } from "../../web/adapters/dom/paint.js";
import { buildLinkCard, linkCardOpenBadgeRect, parseLinkCardFromElement } from "../../packages/core/link-card.js";
import { Editor } from "../../packages/core/editor.js";
import { makeElement } from "../../packages/core/model.js";

class N {
  constructor(type) { this.nodeType = type; this.parentNode = null; this.childNodes = []; }
  append(...ns) { for (const n of ns) { const x = n instanceof N ? n : new T(String(n)); x.parentNode?.removeChild(x); x.parentNode = this; this.childNodes.push(x); } }
  removeChild(n) { const i = this.childNodes.indexOf(n); if (i >= 0) this.childNodes.splice(i, 1); n.parentNode = null; }
  replaceChildren(...ns) { for (const c of [...this.childNodes]) this.removeChild(c); this.append(...ns); }
  remove() { this.parentNode?.removeChild(this); }
  get textContent() { return this.childNodes.map(c => c.textContent).join(""); }
  set textContent(v) { for (const c of [...this.childNodes]) this.removeChild(c); this.append(new T(String(v))); }
}
class T extends N { constructor(t) { super(3); this.data = t; } get textContent() { return this.data; } }
const CTX = { measureText: t => ({ width: String(t).length * 7 }), getImageData: () => ({ data: [] }), createLinearGradient: () => ({ addColorStop() {} }), createPattern: () => null };
class E extends N {
  constructor(tag) {
    super(1); this.tagName = tag.toUpperCase(); this.className = ""; this.listeners = {}; this.attrs = {}; this.dataset = {};
    this.style = { setProperty(k, v) { this[k] = v; }, getPropertyValue(k) { return this[k] ?? ""; } };
    this.hidden = false; this.disabled = false; this.value = ""; this.scrollTop = 0; this.width = 1200; this.height = 800;
    const self = this;
    this.classList = {
      contains: c => self.className.split(/\s+/).includes(c),
      add: c => self.classList.toggle(c, true),
      remove: c => self.classList.toggle(c, false),
      toggle: (c, on) => { const s = new Set(self.className.split(/\s+/).filter(Boolean)); if (on ?? !s.has(c)) s.add(c); else s.delete(c); self.className = [...s].join(" "); },
    };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(t, fn) { (this.listeners[t] ??= []).push(fn); }
  removeEventListener(t, fn) { this.listeners[t] = (this.listeners[t] ?? []).filter(f => f !== fn); }
  fire(t, ev = {}) { const e = { target: this, currentTarget: this, button: 0, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...ev }; for (const fn of this.listeners[t] ?? []) fn(e); return e; }
  click() { if (!this.disabled) this.fire("click"); }
  focus() {} blur() {} setPointerCapture() {} setSelectionRange() {} select() {}
  after(n) { this.parentNode.append(n); }
  contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  closest() { return null; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800 }; }
  getContext() { return new Proxy({}, { get: (_, k) => (k in CTX ? CTX[k] : () => {}), set: () => true }); }
  get children() { return this.childNodes.filter(c => c.nodeType === 1); }
  all() { return [this, ...this.children.flatMap(c => c.all())]; }
}

const IDS = ["topbar", "panel", "drawer", "timeline", "hudBL", "hudBC", "hudBR", "dock", "sheet", "dialogs", "overlays", "veil", "toast", "picker"];
const GLOBALS = ["document", "window", "open", "Node", "devicePixelRatio", "matchMedia", "ResizeObserver", "requestAnimationFrame", "addEventListener", "removeEventListener", "visualViewport", "navigator"];
const saved = Object.fromEntries(GLOBALS.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
afterAll(() => {
  for (const k of GLOBALS) {
    if (saved[k]) Object.defineProperty(globalThis, k, saved[k]);
    else delete globalThis[k];
  }
});

const USERS = {
  "t-ada": { user: "ada", role: "owner" },
  "t-vi": { user: "vi", role: "viewer" },
  "t-cy": { user: "cy", role: "annotator" },
};

function setupApp({ token = "t-ada", phone = false, clipboard = undefined } = {}) {
  let frames = [];
  const docL = {}, opened = [];
  const body = new E("body"), main = new E("div"), canvasBox = new E("div"), board = new E("canvas"), ink = new E("textarea");
  main.className = "main"; body.append(main); main.append(canvasBox); canvasBox.append(board, ink);
  const byId = { canvas: canvasBox, board, ink };
  for (const id of IDS) { byId[id] = new E(id === "picker" ? "input" : "div"); body.append(byId[id]); }
  const doc = {
    body, documentElement: new E("html"), activeElement: board, visibilityState: "visible",
    createElement: t => new E(t), createTextNode: t => new T(t),
    querySelector: s => (s === ".main" ? main : s.startsWith("#") ? byId[s.slice(1)] ?? null : null),
    addEventListener: (t, fn) => { (docL[t] ??= []).push(fn); },
  };
  const resizes = [];
  const winOpen = (url, target, features) => { opened.push({ url, target, features }); return null; };
  Object.defineProperty(globalThis, "navigator", { value: { clipboard }, configurable: true, writable: true });
  Object.assign(globalThis, {
    document: doc,
    window: { open: winOpen },
    open: winOpen,
    Node: N,
    devicePixelRatio: 2,
    matchMedia: q => ({
      matches: phone && (q.includes("max-width: 640px") || q.includes("pointer: coarse")),
      addEventListener() {},
    }),
    ResizeObserver: class { constructor(fn) { this.fn = fn; } observe() { resizes.push(this.fn); this.fn([]); } },
    requestAnimationFrame: fn => frames.push(fn),
    addEventListener() {},
    removeEventListener() {},
    visualViewport: undefined,
  });

  const net = localRoom({ board: "link-card-board", users: USERS, clock: true });
  const app = mountApp({
    startSession: ({ mine, onChange }) => createSession({
      join: () => net.join(),
      token, board: "link-card-board",
      client: USERS[token].user, user: USERS[token].user,
      mine, onChange, clock: net.clock,
    }),
    net: { kind: "local", put() {}, onFile() {} },
    board: "link-card-board",
    me: { user: USERS[token].user, name: "Ada", role: null },
    prefs: memoryStore(),
    theme: "light",
    clock: net.clock,
  });
  const step = (n = 1) => {
    for (let i = 0; i < n; i++) {
      while (net.step());
      net.advance(16);
      while (net.step());
      const q = frames; frames = [];
      for (const fn of q) fn();
    }
  };
  step(3);
  const fireDoc = (t, ev = {}) => {
    const e = { target: board, preventDefault() { this.defaultPrevented = true; }, ...ev };
    for (const fn of docL[t] ?? []) fn(e);
    return e;
  };
  return { app, net, doc, byId, board, ink, opened, step, fireDoc, resize: () => resizes.forEach(fn => fn([])) };
}

test("desktop paste creates a rich link card, toasts, and supports click-to-open via badge, Cmd+Click, and HUD pill", () => {
  const { app, byId, board, opened, step, fireDoc } = setupApp();

  fireDoc("paste", {
    clipboardData: {
      files: [],
      getData: type => (type === "text/plain" ? "https://github.com/acme/plenary/pull/30" : ""),
    },
  });
  step(2);

  const live = app.S.eds.board.doc.live();
  expect(live.length).toBe(1);
  expect(parseLinkCardFromElement(live[0])?.key).toBe("acme/plenary#30");
  expect(byId.toast.textContent).toBe("Added GitHub PR card");

  // Floating HUD open-link button appears when card is selected
  const openBtn = byId.hudBL.all().find(el => el.getAttribute("data-action") === "open-link");
  expect(openBtn).toBeDefined();
  openBtn.click();
  expect(opened).toEqual([{
    url: "https://github.com/acme/plenary/pull/30",
    target: "_blank",
    features: "noopener,noreferrer",
  }]);

  // Clicking the top-right ↗ badge on canvas opens safely
  const badge = linkCardOpenBadgeRect(live[0]);
  const pt = app.S.eds.board.toScreen({ x: badge.x + badge.w / 2, y: badge.y + badge.h / 2 });
  board.fire("pointerdown", { clientX: pt.x, clientY: pt.y, button: 0, pointerId: 1, pointerType: "mouse" });
  expect(opened.length).toBe(2);

  // Cmd+Click on card center opens safely
  const mid = app.S.eds.board.toScreen({ x: live[0].x + live[0].width / 2, y: live[0].y + live[0].height / 2 });
  board.fire("pointerdown", { clientX: mid.x, clientY: mid.y, button: 0, metaKey: true, pointerId: 2, pointerType: "mouse" });
  expect(opened.length).toBe(3);
  expect(opened[2]).toEqual({
    url: "https://github.com/acme/plenary/pull/30",
    target: "_blank",
    features: "noopener,noreferrer",
  });
});

test("paste while editing text inside #ink does not hijack into a link card", () => {
  const { app, doc, ink, step, fireDoc } = setupApp();
  doc.activeElement = ink;
  const ev = fireDoc("paste", {
    target: ink,
    clipboardData: {
      files: [],
      getData: () => "https://github.com/acme/plenary/issues/99",
    },
  });
  step(2);
  expect(ev.defaultPrevented).toBeUndefined();
  expect(app.S.eds.board.doc.live().length).toBe(0);
});

test("mobile clipboard paste button creates a Linear rich link card and toasts", async () => {
  const clipboard = {
    async read() {
      return [{
        types: ["text/plain"],
        async getType() {
          return { async text() { return "https://linear.app/plenary/issue/ENG-55/mobile-link-card"; } };
        },
      }];
    },
  };
  const { app, byId, step } = setupApp({ phone: true, clipboard });
  const pasteBtn = byId.topbar.all().find(el => el.getAttribute("data-action") === "paste");
  expect(pasteBtn).toBeDefined();
  pasteBtn.click();
  await new Promise(r => setTimeout(r, 20));
  step(2);

  const live = app.S.eds.board.doc.live();
  expect(live.length).toBe(1);
  expect(parseLinkCardFromElement(live[0])?.title).toBe("Mobile link card");
  expect(byId.toast.textContent).toBe("Added Linear Issue card");
});

test("Canvas2D paint() renders GitHub, Linear, and Jira cards cleanly in light & dark themes", () => {
  const ed = new Editor({
    scene: {
      elements: [
        buildLinkCard("https://github.com/acme/plenary/pull/30", { x: 0, y: 0 }),
        buildLinkCard("https://linear.app/plenary/issue/ENG-42/ship-link-cards", { x: 380, y: 0 }),
        buildLinkCard("https://plenary.atlassian.net/browse/DEV-7", { x: 760, y: 0 }),
      ],
    },
  });
  for (const theme of [THEMES.light, THEMES.dark]) {
    const calls = [];
    const ctx = new Proxy({}, {
      get: (_, k) => (k === "calls" ? calls : (...args) => { calls.push([k, ...args]); }),
      set: (_, k, v) => { calls.push(["=" + String(k), v]); return true; },
    });
    paint(ctx, ed.displayList(theme), { width: 1200, height: 600, dpr: 2, background: theme.bg });
    const drawnTexts = calls.filter(c => c[0] === "fillText").map(c => c[1]);
    expect(drawnTexts).toEqual(expect.arrayContaining(["PR #30", "ENG-42", "Ship link cards", "DEV-7"]));
    expect(calls.some(c => c[0] === "fill")).toBe(true);
    expect(calls.some(c => c[0] === "stroke")).toBe(true);
  }
});

/**
 * A viewer (or `token`) looking at linked text that another person put in the room (an element only pushed into the local
 * Editor would be dropped by the next sync). `edit(stream, fn)` runs that person's edit; `tap()` is a plain click.
 */
function linkedTextApp({ token = "t-vi", stream = "board", fields = {}, ...o } = {}) {
  const a = setupApp({ token, ...o });
  const author = createSession({ join: () => a.net.join(), token: "t-ada", board: "link-card-board", client: "author", user: "ada", clock: a.net.clock });
  a.step(3);
  const edit = (to, fn) => { expect(author.act(to, ed => ed.transact(tx => fn(tx)))).toBe(true); a.step(3); };
  edit(stream, tx => tx.add(makeElement("text", { id: "lt", x: 200, y: 200, width: 60, height: 25, text: "Docs", fontSize: 20, link: "https://example.com/docs", ...fields })));
  expect(a.app.S.eds[stream].doc.get("lt")).not.toBeNull();
  const pt = a.app.S.eds.board.toScreen({ x: 210, y: 212 });
  const ev = (type, dx = 0, more = {}) => a.board.fire(type, { clientX: pt.x + dx, clientY: pt.y, pointerId: 1, pointerType: "mouse", ...more });
  const tap = () => { ev("pointerdown"); ev("pointerup"); };
  return { ...a, pt, ev, tap, edit };
}

test("linked text opens on release of a viewer's click or tap, not on press", () => {
  const { ev, opened } = linkedTextApp();
  ev("pointerdown");
  expect(opened).toEqual([]);
  ev("pointermove", 1); ev("pointerup", 1);
  expect(opened).toEqual([{ url: "https://example.com/docs", target: "_blank", features: "noopener,noreferrer" }]);
});

test("a pan that starts on linked text pans and does not open it, even if it comes back", () => {
  const { app, ev, opened } = linkedTextApp();
  const x0 = app.S.eds.board.view.x;
  ev("pointerdown"); ev("pointermove", 60);
  expect(app.S.eds.board.view.x).not.toBe(x0);
  ev("pointermove", 0); ev("pointerup", 0);
  expect(opened).toEqual([]);
});

test("a pinch, a cancelled pointer, a context menu or a changed link drops the press", () => {
  const touch = { pointerType: "touch" }, second = { pointerType: "touch", pointerId: 2 };
  for (const [first, last] of [[0, 150], [150, 0]]) {   // the link under the first finger, then under the second
    const { ev, opened } = linkedTextApp();
    ev("pointerdown", first, touch); ev("pointerdown", last, second);
    ev("pointerup", last, second); ev("pointerup", first, touch);
    expect(opened).toEqual([]);
  }
  for (const spoil of [
    a => a.ev("pointercancel"),
    a => a.ev("contextmenu"),
    a => a.fireDoc("keydown", { key: "Escape", code: "Escape" }),
    a => a.edit("board", tx => { tx.get("lt").link = "https://evil.example"; }),
  ]) {
    const a = linkedTextApp();
    a.ev("pointerdown"); spoil(a); a.ev("pointerup");
    expect(a.opened).toEqual([]);
    expect(a.app.S.textLinkAt(a.pt)).not.toBeNull();   // the link is still there: only the press was dropped
  }
});

test("invisible or oversized linked notes do not take a viewer's clicks", () => {
  for (const fields of [{ opacity: 0 }, { text: "" }, { text: "x", x: 100, y: 100, width: 4000, height: 4000 }]) {
    const { tap, opened } = linkedTextApp({ stream: "notes", fields });
    tap();
    expect(opened).toEqual([]);
  }
});

for (const state of ["faint", "10% opacity", "multiply", "header off-screen", "cleared", "changed", "faded layer"]) {
  test(`a ${state} card cannot take a viewer's click`, () => {
    const a = linkedTextApp({ fields: { link: null } });
    const card = buildLinkCard("https://github.com/example/demo/issues/7", { id: "card", x: 100, y: 170 });
    if (state === "faint") card.opacity = 1;
    if (state === "10% opacity") card.opacity = 10;
    if (state === "multiply") card.customData = { ...card.customData, effects: { blendMode: "multiply" } };
    if (state === "header off-screen") Object.assign(card, { y: -4000, height: 5000 });
    a.edit("notes", tx => tx.add(card));
    const doc = a.app.S.eds.notes.doc;
    if (state === "cleared") a.resize();
    if (state === "changed") doc.get("card").link = "https://github.com/example/demo/issues/8";
    if (state === "faded layer") doc.layer = (get => id => ({ ...get(id), opacity: 25 }))(doc.layer.bind(doc));
    a.tap();
    expect(a.opened).toEqual([]);
  });
}

test("Present Laser leaves links and the camera alone", () => {
  const a = linkedTextApp({ token: "t-ada" });
  a.byId.topbar.all().find(n => n.attrs["data-mode"] === "present").click();
  a.app.S.setTool("laser");
  const before = { ...a.app.S.eds.board.view };
  a.tap();
  a.ev("pointerdown"); a.ev("pointermove", 45, { buttons: 1 }); a.ev("pointerup", 45);
  expect(a.opened).toEqual([]);
  expect(a.app.S.eds.board.view).toEqual(before);
});

test("linked notes open while painted, not while the timeline hides them", () => {
  const hidden = linkedTextApp({ stream: "notes" });
  hidden.app.S.eds.board.scrub = 0;
  hidden.tap();
  expect(hidden.opened).toEqual([]);
  const shown = linkedTextApp({ stream: "notes" });
  shown.tap();
  expect(shown.opened.length).toBe(1);
});

test("a note covering the board's linked text covers its link too; an outline around it does not", () => {
  for (const [backgroundColor, opens] of [["#ffec99", 0], ["transparent", 1]]) {
    const { edit, tap, opened } = linkedTextApp();
    edit("notes", tx => tx.add(makeElement("rectangle", { id: "n", x: 150, y: 150, width: 200, height: 200, backgroundColor })));
    tap();
    expect(opened.length).toBe(opens);
  }
});

test("an editor's Cmd+click opens linked text on release; a plain click selects it", () => {
  const { app, ev, opened } = linkedTextApp({ token: "t-ada" });
  app.S.setTool("select");
  ev("pointerdown", 0, { metaKey: true });
  expect(opened).toEqual([]);
  ev("pointerup", 0, { metaKey: true });
  expect(opened.length).toBe(1);
  const b = linkedTextApp({ token: "t-ada" });
  b.app.S.setTool("select");
  b.ev("pointerdown"); b.ev("pointerup");
  expect(b.opened).toEqual([]);
  expect(b.app.S.eds.board.sel.has("lt")).toBe(true);
});

test("an annotator's Cmd+click opens the link on someone else's note without the locked notice", () => {
  const { app, ev, opened } = linkedTextApp({ token: "t-cy", stream: "notes" });
  app.S.setTool("select");
  ev("pointerdown", 0, { metaKey: true }); ev("pointerup", 0, { metaKey: true });
  expect(opened.length).toBe(1);
  expect(app.S.takeFlash()).toBeNull();
});

test("a long press on linked text opens the action sheet, not the link", () => {
  const { app, ev, step, opened } = linkedTextApp({ phone: true });
  ev("pointerdown", 0, { pointerType: "touch" });
  step(60);   // about a second
  expect(app.S.gesture).toBeNull();
  ev("pointerup", 0, { pointerType: "touch" });
  expect(opened).toEqual([]);
});

test("a presenter's Cmd+click opens locked linked text and linked text on a locked layer, on release only", () => {
  const cmd = { metaKey: true };
  const lockLayer = a => a.app.S.eds.board.doc.layer = (get => id => ({ ...get(id), locked: true }))(a.app.S.eds.board.doc.layer.bind(a.app.S.eds.board.doc));
  for (const [fields, prepare] of [[{ locked: true }, () => {}], [{}, lockLayer]]) {
    const a = linkedTextApp({ token: "t-ada", fields });
    prepare(a);
    a.app.S.setTool("select");
    expect(a.app.S.eds.board.doc.editable(a.app.S.eds.board.doc.get("lt"))).toBe(false);
    a.ev("pointerdown", 0, cmd); a.ev("pointermove", 60, cmd); a.ev("pointerup", 0, cmd);   // a drag
    expect(a.opened).toEqual([]);
    a.step(60);   // long enough not to be a double-click
    a.ev("pointerdown", 0, cmd);
    expect(a.opened).toEqual([]);
    a.ev("pointerup", 0, cmd);
    expect(a.opened.length).toBe(1);
  }
});

test("only what a note paints covers the board's link: not a blank, faint or oversized text note", () => {
  const box = { x: 150, y: 150, width: 400, height: 400, fontSize: 20 };
  for (const [fields, opens] of [
    [{ text: "" }, 1],
    [{ text: "x" }, 1],                                    // its box is over the link, its glyph is not
    [{ text: "\n\n\n\nCovering words" }, 1],
    [{ x: 195, y: 200, text: "Covering words" }, 0],
    [{ x: 195, y: 200, text: "Covering words", opacity: 1 }, 1],
  ]) {
    const { edit, tap, opened } = linkedTextApp();
    edit("notes", tx => tx.add(makeElement("text", { id: "n", ...box, ...fields })));
    tap();
    expect({ fields, opens: opened.length }).toEqual({ fields, opens });
  }
  // A blank note on top doesn't uncover the link under a filled one either.
  const { edit, tap, opened } = linkedTextApp();
  edit("notes", tx => { tx.add(makeElement("rectangle", { id: "f", ...box, backgroundColor: "#ffec99" })); tx.add(makeElement("text", { id: "n", ...box, text: "" })); });
  tap();
  expect(opened).toEqual([]);
});

test("a note over the underline of the board's linked text covers its link", () => {
  for (const [y, opens] of [[218, 0], [260, 1]]) {   // the underline is at y = 223.75
    const { edit, tap, opened } = linkedTextApp();
    edit("notes", tx => tx.add(makeElement("rectangle", { id: "n", x: 150, y, width: 200, height: 20, backgroundColor: "#ffffff" })));
    tap();
    expect(opened.length).toBe(opens);
  }
});

test("hovering linked text names its destination above the page, whatever the board paints", () => {
  const hintOf = a => a.doc.body.all().find(e => e.classList.contains("link-hint"));
  const white = { strokeColor: "#ffffff", link: `https://example.com/${"a".repeat(200)}`, customData: { effects: { blendMode: "multiply" } } };
  const a = linkedTextApp({ fields: white }), hint = hintOf(a);
  expect(hint.parentNode).toBe(a.doc.body);
  expect(hint.hidden).toBe(true);
  a.ev("pointermove"); a.step();
  expect(hint.hidden).toBe(false);
  expect(hint.textContent).toMatch(/^Open example\.com\/a+… ↗$/);
  expect(a.board.style.cursor).toBe("pointer");
  a.ev("pointermove", 300); a.step();
  expect(hint.hidden).toBe(true);
  expect(a.board.style.cursor).toBe("grab");
  a.ev("pointermove"); a.step(); a.ev("pointerleave"); a.step();
  expect(hint.hidden).toBe(true);
  // It follows the board, not just the pointer.
  a.ev("pointermove"); a.step();
  a.edit("board", tx => { tx.get("lt").link = null; });
  expect(hint.hidden).toBe(true);

  // An editor is told how; a finger sees it from press to release, but not while panning.
  const b = linkedTextApp({ token: "t-ada" });
  b.app.S.setTool("select"); b.ev("pointermove"); b.step();
  expect(hintOf(b).textContent).toBe("Cmd/Ctrl+click to open example.com/docs ↗");
  const c = linkedTextApp(), touch = { pointerType: "touch" };
  c.ev("pointerdown", 0, touch); c.step();
  expect(hintOf(c).hidden).toBe(false);
  c.ev("pointermove", 60, touch); c.step();
  expect(hintOf(c).hidden).toBe(true);
  c.ev("pointerup", 60, touch); c.step();
  expect(hintOf(c).hidden).toBe(true);
});

test("browser-invalid IDNA cannot open or stop later hint frames", () => {
  const a = linkedTextApp({ fields: { link: "https://xn--0ug.example/" } });
  const hint = a.doc.body.all().find(e => e.classList.contains("link-hint"));
  a.ev("pointermove"); a.step();
  expect(hint.hidden).toBe(true);
  a.tap();
  expect(a.opened).toEqual([]);
  a.edit("board", tx => { tx.get("lt").link = "https://example.com/docs"; });
  a.ev("pointermove"); a.step();
  expect(hint.hidden).toBe(false);
  for (const type of ["keydown", "keyup"]) {
    a.fireDoc(type, { key: " ", code: "Space" }); a.step();
    expect(hint.hidden).toBe(type === "keydown");
  }
});

test("a linked note above a card badge previews and opens the same destination", () => {
  const a = linkedTextApp({ stream: "notes" });
  const card = buildLinkCard("https://github.com/a/b/pull/1", { x: 0, y: 0 });
  const badge = linkCardOpenBadgeRect(card);
  card.x += 210 - badge.x - badge.w / 2;
  card.y += 212 - badge.y - badge.h / 2;
  a.edit("board", tx => tx.add(card));
  expect(a.app.S.eds.board.linkCardAt(a.pt, { badgeOnly: true })).toBeTruthy();
  a.ev("pointermove"); a.step();
  expect(a.doc.body.all().find(e => e.classList.contains("link-hint")).textContent).toContain("example.com/docs");
  a.tap();
  expect(a.opened.map(o => o.url)).toEqual(["https://example.com/docs"]);
});

test("same-frame touch cannot open text with its contrasting halo covered", () => {
  for (const stream of ["board", "notes"]) {
    const a = linkedTextApp({ fields: { x: 100, y: 100, width: 600, height: 200, fontSize: 160, strokeColor: "#ffffff" } });
    expect(a.app.S.textLinkAt(a.pt)).toBeTruthy();
    a.edit(stream, tx => {
      for (const y of [268, 293]) tx.add(makeElement("rectangle", { id: "mask" + y, x: 50, y, width: 700, height: 19, backgroundColor: "#ffffff", customData: { z: y } }));
    });
    for (const type of ["pointerdown", "pointerup"]) a.ev(type, 0, { pointerType: "touch" });
    expect(a.opened).toEqual([]);
  }
});

test("same-frame touch requires a continuous visible underline despite subpixel mask gaps", () => {
  for (const [stream, scale, gap, strokeColor] of [["board", 1, 0.2, "#ffffff"], ["notes", 1.5, 0.0003, "transparent"]]) {
    const a = linkedTextApp({ fields: { x: 100, y: 100, width: 600, height: 200, fontSize: 160, strokeColor: "#ffffff" } });
    a.app.S.zoomAt(scale, a.pt);
    expect(a.app.S.textLinkAt(a.pt)).toBeTruthy();
    a.edit(stream, tx => {
      let y = 275;
      for (const edge of [290 - 100 / 14, 290, 290 + 100 / 14, 305]) {
        tx.add(makeElement("rectangle", { id: "slab" + y, x: 50, y, width: 700, height: edge - gap / 2 - y,
          backgroundColor: "#ffffff", strokeWidth: 0, strokeColor, roughness: 0, customData: { z: y } }));
        y = edge + gap / 2;
      }
    });
    for (const type of ["pointerdown", "pointerup"]) a.ev(type, 0, { pointerType: "touch" });
    expect(a.opened).toEqual([]);
    expect(a.app.S.textLinkAt(a.pt)).toBeNull();
  }
});

test("a persistent contrasting link indicator follows both streams before a same-frame tap", () => {
  const a = linkedTextApp({ fields: { strokeColor: "#ffffff", customData: { effects: { blendMode: "multiply" } } } });
  a.edit("notes", tx => tx.add(makeElement("rectangle", { id: "last", x: 500, y: 200, width: 70, height: 70 })));
  const items = a.app.S.displayList(THEMES.light);
  const [halo, mark] = items.slice(-2);
  expect(items.findIndex(i => i.id === "last")).toBeGreaterThan(0);
  expect(mark.id).toBe("lt:indicator");
  expect(halo.cmds).toEqual(mark.cmds);
  expect(mark.cmds.length).toBeGreaterThan(2);
  expect(halo.width).toBeGreaterThan(mark.width);
  expect([halo.stroke, mark.stroke]).toEqual(["#ffffff", "#000000"]);
  for (const item of [halo, mark]) {
    expect(item.opacity).toBe(1);
    expect(item.blendMode).toBeUndefined();
  }
  for (const type of ["pointerdown", "pointerup"]) a.ev(type, 0, { pointerType: "touch" });
  expect(a.opened.length).toBe(1);
});

test("an unpainted destination cannot open before the next frame", () => {
  const a = linkedTextApp();
  a.app.S.eds.board.doc.get("lt").link = "https://changed.example/";
  a.tap();
  expect(a.opened).toEqual([]);
});

test("malformed widths, bowed strokes and higher shape labels block same-frame taps", () => {
  const path = { x: 50, y: 290, points: [[0, 0], [700, 0]], roughness: 0 };
  for (const [type, fields] of [
    ["rectangle", { x: 50, y: 270, width: 700, height: 15, backgroundColor: "#ffffff", strokeWidth: -20 }],
    ["rectangle", { x: 50, y: 150, width: 500, height: 300, backgroundColor: "#ffffff", strokeWidth: -150 }],
    ["freedraw", { ...path, strokeWidth: -20 }],
    ["line", { ...path, strokeWidth: undefined }],
    ["line", { ...path, strokeWidth: "bad" }],
    ["line", { ...path, y: 330, roughness: 100, strokeWidth: 20 }],
    ["text", { containerId: "host", text: "████████", fontSize: 40 }],
  ]) {
    const a = linkedTextApp({ fields: { x: 100, y: 100, width: 600, height: 200, fontSize: 160, strokeColor: "#ffffff" } });
    a.edit("board", tx => {
      if (type === "text") tx.add(makeElement("rectangle", { id: "host", x: 60, y: 250, width: 300, height: 80, customData: { z: -1 } }));
      tx.add(makeElement(type, { id: "mask", customData: { z: 100 }, ...fields }));
    });
    for (const event of ["pointerdown", "pointerup"]) a.ev(event, 0, { pointerType: "touch" });
    expect({ type, fields, opened: a.opened }).toEqual({ type, fields, opened: [] });
  }
});

test("resizing clears painted link targets until the canvas is repainted", () => {
  const a = linkedTextApp();
  a.resize();
  a.tap();
  expect(a.opened).toEqual([]);
  a.step(30);
  a.tap();
  expect(a.opened.length).toBe(1);
});

test("viewer link survives a frame between two sub-slop pan moves", () => {
  const a = linkedTextApp();
  a.ev("pointerdown");
  a.ev("pointermove", 1);
  a.step();
  a.ev("pointermove", 2);
  a.ev("pointerup", 2);
  expect(a.opened).toHaveLength(1);
});

test("pointer-transparent DOM media block the tap or its indicator, including on release", () => {
  for (const dy of [0, 12]) {
    const a = linkedTextApp({ stream: "notes" });
    const media = new E("div");
    const y = a.pt.y + dy;
    media.style.pointerEvents = "none";
    media.getBoundingClientRect = () => ({ left: a.pt.x - 60, top: y - 2, right: a.pt.x + 340, bottom: y + 2, width: 400, height: 4 });
    const touch = { pointerType: "touch" };
    a.ev("pointerdown", 0, touch);
    document.querySelectorAll = selector => selector.includes(".video-el") ? [media] : [];
    a.ev("pointerup", 0, touch);
    a.ev("pointermove"); a.step();
    expect(a.doc.body.all().find(e => e.classList.contains("link-hint")).hidden).toBe(true);
    a.ev("pointerdown", 0, touch);
    a.ev("pointerup", 0, touch);
    expect(a.opened).toEqual([]);
  }
});

test("opaque notes hide foreground indicators while transparent interiors preserve them", () => {
  for (const backgroundColor of ["#ffffff", "transparent"]) {
    const a = linkedTextApp();
    a.edit("notes", tx => tx.add(makeElement("rectangle", { x: 130, y: 140, width: 300, height: 150, backgroundColor })));
    expect(a.app.S.displayList(THEMES.light).some(i => i.indicatorKey)).toBe(backgroundColor === "transparent");
  }
});

test("a covered line cannot lend its indicator to another line of the same link", () => {
  const a = linkedTextApp({ fields: { text: "Docs\nMore", height: 50 } });
  a.edit("notes", tx => tx.add(makeElement("rectangle", {
    x: 140, y: 190, width: 200, height: 37, backgroundColor: "#ffffff", roughness: 0,
  })));
  const marks = a.app.S.displayList(THEMES.light).filter(i => i.indicatorKey);
  expect(marks).toHaveLength(1);
  a.tap();
  expect(a.opened).toEqual([]);
  const second = { clientY: a.pt.y + 25, pointerType: "touch" };
  a.ev("pointerdown", 0, second);
  a.ev("pointerup", 0, second);
  expect(a.opened).toHaveLength(1);
});

for (const mode of ["hand", "present", "viewer"]) {
  for (const card of [false, true]) {
    test(`${mode} opens ${card ? "card body" : "note text"} only on a clean release`, () => {
      const a = linkedTextApp({ token: mode === "viewer" ? "t-vi" : "t-ada", stream: "notes" });
      const url = card ? "https://github.com/example/demo/issues/7" : "https://example.com/docs";
      if (card) a.edit("notes", tx => tx.add(buildLinkCard(url, { x: 100, y: 170, z: 5 })));
      if (mode === "hand") a.app.S.setTool("hand");
      if (mode === "present") a.byId.topbar.all().find(n => n.attrs["data-mode"] === "present").click();
      a.ev("pointermove"); a.step();
      expect(a.board.style.cursor).toBe("pointer");
      expect(a.doc.body.all().find(n => n.classList.contains("link-hint")).textContent).toContain(url.slice(8));
      a.ev("pointerdown"); a.ev("pointermove", 45); a.ev("pointermove"); a.ev("pointerup");
      expect(a.opened).toEqual([]);
      a.step(30);
      a.ev("pointerdown");
      expect(a.opened).toEqual([]);
      a.ev("pointerup");
      expect(a.opened).toEqual([{ url, target: "_blank", features: "noopener,noreferrer" }]);
    });
  }
}

test("selected text has an explicit Open action that rejects a stale destination", () => {
  const a = linkedTextApp({ token: "t-ada" });
  a.tap(); a.step();
  const button = a.byId.hudBL.all().find(n => n.attrs["data-action"] === "open-link");
  expect(button.textContent).toContain("↗");
  button.click();
  a.edit("board", tx => { tx.get("lt").link = "javascript:alert(1)"; });
  button.click();
  expect(a.opened.map(o => o.url)).toEqual(["https://example.com/docs"]);
});

test("Draw opens the painted inline arrow on release, leaving text editable", () => {
  const a = linkedTextApp({ token: "t-ada" });
  const mark = a.app.S.displayList(THEMES.light).find(i => i.indicatorKey);
  const [, clientX, clientY] = mark.cmds[3];
  a.ev("pointerdown", 0, { clientX, clientY });
  expect(a.opened).toEqual([]);
  a.ev("pointerup", 0, { clientX, clientY });
  expect(a.opened.map(o => o.url)).toEqual(["https://example.com/docs"]);
  a.tap(); a.tap();
  expect(a.app.S.textEditor()).toBeTruthy();
  expect(a.opened).toHaveLength(1);
});

test("card badge cannot open on pinch, cancel, wheel or provider change in Hand", () => {
  for (const spoil of [
    a => { a.ev("pointerdown", 80, { pointerId: 2, pointerType: "touch" }); a.ev("pointerup", 80, { pointerId: 2, pointerType: "touch" }); },
    a => a.ev("pointercancel"),
    a => a.ev("wheel", 0, { deltaX: 1, deltaY: 0 }),
    a => a.edit("notes", tx => { tx.get("card").link = "https://example.com/unsupported"; }),
  ]) {
    const a = linkedTextApp({ token: "t-ada" });
    a.app.S.setTool("hand");
    const card = buildLinkCard("https://github.com/example/demo/issues/7", { id: "card" });
    const badge = linkCardOpenBadgeRect(card);
    card.x = 210 - badge.x - badge.w / 2;
    card.y = 212 - badge.y - badge.h / 2;
    a.edit("notes", tx => tx.add(card));
    const touch = { pointerType: "touch" };
    a.ev("pointerdown", 0, touch);
    expect(a.opened).toEqual([]);
    spoil(a);
    a.ev("pointerup", 0, touch);
    expect(a.opened).toEqual([]);
  }
});

test("Ctrl-click in Select rechecks the destination on release", () => {
  const a = linkedTextApp({ token: "t-ada" });
  const ctrl = { ctrlKey: true };
  a.ev("pointerdown", 0, ctrl);
  expect(a.opened).toEqual([]);
  a.ev("pointerup", 0, ctrl);
  expect(a.opened.map(o => o.url)).toEqual(["https://example.com/docs"]);
  a.step(30);
  a.ev("pointerdown", 0, ctrl);
  a.edit("board", tx => { tx.get("lt").link = "https://example.com/changed"; });
  a.ev("pointerup", 0, ctrl);
  expect(a.opened).toHaveLength(1);
});

// ── a plain `link` on a shape (#126) ──

/** As linkedTextApp, with a linked rectangle `lr` under the pointer instead of linked text. */
function linkedShapeApp({ link = "https://github.com/acme/plenary", shape = {}, stream = "board", ...o } = {}) {
  const a = linkedTextApp({ ...o, fields: { link: null, x: 900, y: 900 } });
  a.edit(stream, tx => tx.add(makeElement("rectangle", { id: "lr", x: 150, y: 180, width: 120, height: 60, backgroundColor: "#ffec99", link, ...shape })));
  const chip = () => a.app.S.displayList(THEMES.light).find(i => i.indicatorKey && i.linkChip)?.linkChip ?? null;
  return { ...a, chip };
}

test("a viewer's click or tap on a linked shape opens it on release, in a new tab that cannot reach this one", () => {
  for (const link of ["https://github.com/acme/plenary", "http://example.com/plain"]) {
    for (const more of [{}, { pointerType: "touch" }]) {
      const a = linkedShapeApp({ link });
      a.ev("pointerdown", 0, more);
      expect(a.opened).toEqual([]);
      a.ev("pointerup", 0, more);
      expect(a.opened).toEqual([{ url: link, target: "_blank", features: "noopener,noreferrer" }]);
    }
  }
});

test("linked text opens an http link too", () => {
  const a = linkedTextApp({ fields: { link: "http://example.com/docs" } });
  a.tap();
  expect(a.opened).toEqual([{ url: "http://example.com/docs", target: "_blank", features: "noopener,noreferrer" }]);
});

test("javascript:, data: and other non-http links on a shape or on text never open, show no chip and offer no Open action", () => {
  for (const link of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,<script>alert(1)</script>", "file:///etc/passwd", "//example.com/x", "javascript://example.com/%0aalert(1)"]) {
    const viewer = linkedShapeApp({ link });
    viewer.tap();
    expect(viewer.chip()).toBeNull();
    const editor = linkedShapeApp({ link, token: "t-ada" });
    editor.app.S.setTool("select");
    editor.ev("pointerdown", 0, { metaKey: true }); editor.ev("pointerup", 0, { metaKey: true });
    editor.tap(); editor.step();
    expect(editor.app.S.eds.board.sel.has("lr")).toBe(true);
    expect(editor.byId.hudBL.all().find(n => n.attrs["data-action"] === "open-link")).toBeUndefined();
    const text = linkedTextApp({ fields: { link } });
    text.tap();
    expect({ link, opened: [...viewer.opened, ...editor.opened, ...text.opened] }).toEqual({ link, opened: [] });
  }
});

test("an editor's plain click selects a linked shape and a drag moves it; Cmd or Ctrl click opens it on release", () => {
  const a = linkedShapeApp({ token: "t-ada" });
  a.app.S.setTool("select");
  a.tap();
  expect(a.app.S.eds.board.sel.has("lr")).toBe(true);
  expect(a.opened).toEqual([]);
  const d = linkedShapeApp({ token: "t-ada" }), plain = linkedShapeApp({ token: "t-ada", link: null });
  for (const x of [d, plain]) {   // a drag moves a linked shape as it moves any other
    x.app.S.setTool("select");
    x.ev("pointerdown"); x.ev("pointermove", 40, { buttons: 1 }); x.ev("pointerup", 40);
  }
  expect(d.app.S.eds.board.doc.get("lr").x).toBe(190);
  expect(plain.app.S.eds.board.doc.get("lr").x).toBe(190);
  const m = linkedShapeApp({ token: "t-ada" });   // with Cmd held as well: a drag is never a click
  m.app.S.setTool("select");
  m.ev("pointerdown", 0, { metaKey: true }); m.ev("pointermove", 60, { metaKey: true, buttons: 1 }); m.ev("pointerup", 60, { metaKey: true });
  expect([...d.opened, ...m.opened]).toEqual([]);
  for (const mod of [{ metaKey: true }, { ctrlKey: true }]) {
    const b = linkedShapeApp({ token: "t-ada" });
    b.app.S.setTool("select");
    b.ev("pointerdown", 0, mod);
    expect(b.opened).toEqual([]);
    b.ev("pointerup", 0, mod);
    expect(b.opened).toEqual([{ url: "https://github.com/acme/plenary", target: "_blank", features: "noopener,noreferrer" }]);
  }
});

test("a linked shape opens on a plain click in Present mode", () => {
  const a = linkedShapeApp({ token: "t-ada" });
  a.byId.topbar.all().find(n => n.attrs["data-mode"] === "present").click();
  a.step();
  a.tap();
  expect(a.opened.map(o => o.url)).toEqual(["https://github.com/acme/plenary"]);
});

test("a selected linked shape has an Open action a keyboard can reach, which rejects a stale destination", () => {
  const a = linkedShapeApp({ token: "t-ada" });
  a.app.S.setTool("select");
  a.tap(); a.step();
  const button = a.byId.hudBL.all().find(n => n.attrs["data-action"] === "open-link");
  expect(button.tagName).toBe("BUTTON");
  expect(button.textContent).toContain("↗");
  expect(button.attrs["aria-label"]).toBe("Open https://github.com/acme/plenary");
  button.click();
  a.edit("board", tx => { tx.get("lr").link = "javascript:alert(1)"; });
  button.click();
  expect(a.opened.map(o => o.url)).toEqual(["https://github.com/acme/plenary"]);
});

test("hovering a linked shape names its destination, lights its chip and shows a pointer", () => {
  const a = linkedShapeApp();
  a.ev("pointermove"); a.step();
  const hint = a.doc.body.all().find(e => e.classList.contains("link-hint"));
  expect(hint.hidden).toBe(false);
  expect(hint.textContent).toBe("Open github.com/acme/plenary ↗");
  expect(a.board.style.cursor).toBe("pointer");
  a.ev("pointermove", 400); a.step();
  expect(hint.hidden).toBe(true);
  expect(a.board.style.cursor).not.toBe("pointer");
});

test("a linked shape's body opens whatever is over its chip or wherever the chip is; one not yet painted does not open", () => {
  for (const [stream, backgroundColor] of [["board", "#ffffff"], ["notes", "#ffffff"], ["notes", "transparent"]]) {
    const a = linkedShapeApp();
    const at = a.chip(), c = a.app.S.eds.board.toWorld(at);
    a.edit(stream, tx => tx.add(makeElement("rectangle", { id: "over", x: c.x - 15, y: c.y - 15, width: 30, height: 30, backgroundColor, strokeColor: "transparent" })));
    a.tap();
    expect({ stream, backgroundColor, opened: a.opened.length }).toEqual({ stream, backgroundColor, opened: 1 });
    // The chip itself opens only where nothing hides it at the pointer.
    const onChip = type => a.board.fire(type, { clientX: a.pt.x + (at.x - a.pt.x) + 2, clientY: a.pt.y + (at.y - a.pt.y) - 2, pointerId: 1, pointerType: "mouse" });
    onChip("pointerdown"); onChip("pointerup");
    expect({ stream, backgroundColor, opened: a.opened.length }).toEqual({ stream, backgroundColor, opened: backgroundColor === "transparent" ? 2 : 1 });
  }
  const off = linkedShapeApp({ shape: { x: 150, y: -4000, height: 4240 } });   // its top right corner is far above the pane
  off.tap();
  expect(off.opened.length).toBe(1);
  const stale = linkedShapeApp();
  stale.app.S.eds.board.doc.get("lr").link = "https://changed.example/";   // changed since the last paint
  stale.tap();
  expect(stale.opened).toEqual([]);
  const cleared = linkedShapeApp();
  cleared.resize();
  cleared.tap();
  expect(cleared.opened).toEqual([]);
});

test("an unfilled, unlabelled linked shape (the default of the tools) opens from its middle, for a viewer, an editor and in Present mode", () => {
  const open = { backgroundColor: "transparent" };
  const viewer = linkedShapeApp({ shape: open });
  viewer.ev("pointermove"); viewer.step();
  expect(viewer.board.style.cursor).toBe("pointer");
  expect(viewer.doc.body.all().find(e => e.classList.contains("link-hint")).textContent).toBe("Open github.com/acme/plenary ↗");
  viewer.tap();
  expect(viewer.opened.map(o => o.url)).toEqual(["https://github.com/acme/plenary"]);
  const editor = linkedShapeApp({ token: "t-ada", shape: open });
  editor.app.S.setTool("select");
  editor.tap();
  expect(editor.app.S.eds.board.sel.has("lr")).toBe(true);
  expect(editor.opened).toEqual([]);
  editor.step(40);   // a second click at once would be a double click, which edits
  editor.ev("pointerdown", 0, { metaKey: true }); editor.ev("pointerup", 0, { metaKey: true });
  expect(editor.opened.map(o => o.url)).toEqual(["https://github.com/acme/plenary"]);
  const present = linkedShapeApp({ token: "t-ada", shape: open });
  present.byId.topbar.all().find(n => n.attrs["data-mode"] === "present").click();
  present.step();
  present.tap();
  expect(present.opened.map(o => o.url)).toEqual(["https://github.com/acme/plenary"]);
  // An unfilled note drawn round it on the layer above (a ring to point it out) does not close it.
  const ringed = linkedShapeApp({ shape: open });
  ringed.edit("notes", tx => tx.add(makeElement("ellipse", { id: "ring", x: 100, y: 130, width: 220, height: 160 })));
  ringed.tap();
  expect(ringed.opened.length).toBe(1);
});

test("a row of linked table cells, side by side, opens from every body and from every chip", () => {
  const a = linkedShapeApp({ link: null, shape: { x: 2000, y: 2000 } });
  a.edit("board", tx => { for (let i = 0; i < 3; i++) tx.add(makeElement("rectangle", { id: `c${i}`, x: 150 + i * 100, y: 180, width: 100, height: 40, link: `https://example.com/${i}` })); });
  const ed = a.app.S.eds.board, { left = 0, top = 0 } = a.board.getBoundingClientRect?.() ?? {};
  const tapAt = p => { for (const type of ["pointerdown", "pointerup"]) a.board.fire(type, { clientX: left + p.x, clientY: top + p.y, pointerId: 1, pointerType: "mouse" }); };
  const chips = new Map(a.app.S.displayList(THEMES.light).filter(i => i.indicatorKey && i.linkChip).map(i => [i.linkChip.el, i.linkChip]));
  for (let i = 0; i < 3; i++) {
    const c = chips.get(`c${i}`);
    tapAt(ed.toScreen({ x: 200 + i * 100, y: 200 }));
    tapAt(c);
    tapAt({ x: c.x + 3, y: c.y + 3 });
    expect(a.opened.splice(0).map(o => o.url)).toEqual(Array(3).fill(`https://example.com/${i}`));
  }
});

test("a press on a linked shape is dropped by a pan, a cancel, Escape or a changed link", () => {
  for (const spoil of [
    a => { a.ev("pointermove", 60); a.ev("pointermove", 0); },
    a => a.ev("pointercancel"),
    a => a.fireDoc("keydown", { key: "Escape", code: "Escape" }),
    a => a.edit("board", tx => { tx.get("lr").link = "https://evil.example"; }),
    a => a.edit("board", tx => { tx.get("lr").link = "javascript:alert(1)"; }),
  ]) {
    const a = linkedShapeApp();
    a.ev("pointerdown"); spoil(a); a.ev("pointerup");
    expect(a.opened).toEqual([]);
  }
});

// ── a click opens the link of what is seen there, and the hint names the same link (#126) ──

test("a visible chip painted over a rich link card opens the chip's link and is what the hint names, for a viewer and an editor", () => {
  for (const token of ["t-vi", "t-ada"]) {
    const a = linkedShapeApp({ token, link: null, shape: { x: 2000, y: 2000 } });
    const card = buildLinkCard("https://github.com/acme/plenary/issues/30", { x: 150, y: 180 }), badge = linkCardOpenBadgeRect(card);
    // An unfilled linked shape above the card, its top right corner (and so its chip) in the middle of the card's ↗ badge.
    const corner = { x: badge.x + badge.w / 2, y: badge.y + badge.h / 2 };
    a.edit("board", tx => { tx.add(card); tx.add(makeElement("rectangle", { id: "s", x: corner.x - 100, y: corner.y, width: 100, height: 40, link: "https://example.com/shape" })); });
    if (token === "t-ada") a.app.S.setTool("select");
    const { left = 0, top = 0 } = a.board.getBoundingClientRect?.() ?? {};
    const chip = a.app.S.displayList(THEMES.light).find(i => i.linkChip?.el === "s").linkChip;
    expect({ x: chip.x, y: chip.y }).toEqual(a.app.S.eds.board.toScreen(corner));
    // On the chip, clear of the shape's outline: the card is what lies under the pointer there.
    const fire = (type, more = {}) => a.board.fire(type, { clientX: left + chip.x + 5, clientY: top + chip.y - 5, pointerId: 1, pointerType: "mouse", ...more });
    fire("pointermove"); a.step();
    const hint = a.doc.body.all().find(e => e.classList.contains("link-hint"));
    expect({ token, hidden: hint.hidden, text: hint.textContent }).toEqual({ token, hidden: false, text: `${token === "t-vi" ? "Open" : "Cmd/Ctrl+click to open"} example.com/shape ↗` });
    const mod = token === "t-vi" ? {} : { metaKey: true };
    fire("pointerdown", mod); fire("pointerup", mod);
    expect({ token, opened: a.opened.splice(0).map(o => o.url) }).toEqual({ token, opened: ["https://example.com/shape"] });
    if (token === "t-ada") {   // an editor's plain click there is no click on the card's badge: the chip is what is seen
      a.step(40);
      fire("pointerdown"); fire("pointerup");
      expect(a.opened).toEqual([]);
    }
  }
});

test("in Present mode a linked shape opens where it is painted while the timeline plays and while it is paused at a cue", () => {
  const hold = { dx: 300 }, anim = { keys: [{ t: 0, ...hold }, { t: 1000, ...hold }, { t: 2000 }] };
  for (const moment of ["playing", "paused at a cue"]) {
    const a = linkedShapeApp({ token: "t-ada", shape: { backgroundColor: "transparent", customData: { anim } } });
    const B = a.app.S.eds.board;
    expect(B.addCueAt(1000, "hold")).not.toBeNull();
    a.byId.topbar.all().find(n => n.attrs["data-mode"] === "present").click();
    a.step();
    B.playToNextCue({ explicit: true });   // what Next Cue does
    a.step(moment === "playing" ? 10 : 90);
    const time = B.paintTime();
    expect({ moment, ok: moment === "playing" ? time > 0 && time < 1000 : time === 1000 && !B.play }).toEqual({ moment, ok: true });
    const hint = a.doc.body.all().find(e => e.classList.contains("link-hint"));
    // Where it rests: nothing is seen there now.
    a.ev("pointermove"); a.step();
    expect({ moment, hidden: hint.hidden }).toEqual({ moment, hidden: true });
    a.tap();
    expect(a.opened).toEqual([]);
    // Where it is painted, 300 to the right.
    const dx = 300 * B.view.scale;
    a.ev("pointermove", dx); a.step();
    expect({ moment, hidden: hint.hidden, text: hint.textContent }).toEqual({ moment, hidden: false, text: "Click or tap to open github.com/acme/plenary ↗" });
    a.ev("pointerdown", dx); a.ev("pointerup", dx);
    expect({ moment, opened: a.opened.map(o => o.url) }).toEqual({ moment, opened: ["https://github.com/acme/plenary"] });
  }
});

test("prototype Ctrl+click survives a macOS primary-button contextmenu and stays in the tab", () => {
  const a = linkedShapeApp({ token: "t-ada", link: "#frame=destination" });
  a.edit("board", tx => tx.add(makeElement("frame", { id: "destination", x: 1400, y: 0, width: 400, height: 300 })));
  const ctrl = { ctrlKey: true, button: 0 };
  a.ev("pointerdown", 0, ctrl);
  a.ev("contextmenu", 0, ctrl);
  a.ev("pointerup", 0, ctrl);
  expect(a.app.S.eds.board.frameAt).toBe("destination");
  expect(a.app.S.eds.board.hasCameraMotion()).toBe(true);
  expect(a.opened).toEqual([]);
});
