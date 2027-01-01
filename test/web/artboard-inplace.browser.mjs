// The artboard runtime in a real browser: the production page, session, sandbox iframe, MessagePort and canvas.
// Run from the repository root with Playwright on NODE_PATH and a screenshot directory as argv[2]:
//   NODE_PATH=… node test/web/artboard-inplace.browser.mjs /tmp/shots
// Unlike artboard-direct.browser.mjs it never waits for a new iframe: an edit must NOT replace it. It waits for the
// design's revision and for what the iframe shows.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright");
const output = process.argv[2];
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const problems = [];

/** A page with the app mounted as `role`, in a room that also holds the owner's headless session. */
async function open(role, viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 800 });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", e => problems.push(`${role}: ${e.message}`));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://fixture.test") { problems.push("request to " + url.origin); return route.abort(); }
    if (url.pathname === "/artboard-sandbox.html") return route.fulfill({ path: resolve("web/artboard-sandbox.html") });
    if (url.pathname === "/web/main.js") return route.fulfill({ body: "", contentType: "text/javascript" });
    return route.fulfill({ path: resolve("." + url.pathname) });
  });
  await page.goto("https://fixture.test/web/index.html");
  await page.evaluate(async role => {
    const { localRoom } = await import("./adapters/transport/local.js");
    const { memoryStore } = await import("./adapters/storage/memory.js");
    const { mountApp } = await import("./adapters/dom/app.js");
    const { createSession } = await import("./core/session.js");
    const { browserClock } = await import("./adapters/clock/browser.js");
    const { decodeAst } = await import("./adapters/dom/artboard-blob.js");
    const edit = await import("./adapters/dom/artboard-edit.js");
    const clock = browserClock(), board = "Design review", blobs = new Map(), uploads = [];
    const room = localRoom({ board, users: { owner: { user: "ada", role: "owner" }, me: { user: "me", role } }, auto: true });
    const session = (token, extra = {}) => {
      const s = createSession({ join: () => room.join(), token, board, client: token, user: token, clock, ...extra });
      s.fetchAstBytes = async key => { if (!blobs.has(key)) throw new Error("missing blob"); return blobs.get(key); };
      s.uploadBlob = async (key, bytes) => { uploads.push([token, key]); blobs.set(key, new Uint8Array(bytes)); return true; };
      return s;
    };
    let onFile;
    const app = mountApp({
      startSession: o => session("me", o), board, me: { user: "me", name: "Me", role: null }, prefs: memoryStore(), theme: "light", clock,
      net: { kind: "local", put() {}, onFile(fn) { onFile = fn; }, want(id) {
        if (!blobs.has(id)) return;
        const bytes = blobs.get(id);
        setTimeout(() => onFile({ id, mimeType: "image/png", dataURL: "data:image/png;base64," + btoa(String.fromCharCode(...bytes)) }), 60);
      } },
    });
    const ready = ok => new Promise(done => { const check = () => (ok() ? done() : requestAnimationFrame(check)); check(); });
    await ready(() => app.S.status === "live");
    const S = app.S, owner = role === "owner" ? S : session("owner");
    await ready(() => owner.canWriteStream("board"));
    const element = id => S.connection.element("board", id);
    window.t = {
      app, S, owner, blobs, uploads, edit, element, ready,
      pointer: id => element(id).customData.artboard,
      design: async id => decodeAst(window.t.pointer(id).astSha256, blobs.get(window.t.pointer(id).astSha256)),
      artboards: () => S.eds.board.doc.live().filter(e => e.customData?.artboard).map(e => e.id),
      poster: async id => {
        const el = element(id), png = blobs.get(el.fileId);
        if (!png) return null;
        const bitmap = await createImageBitmap(new Blob([png], { type: "image/png" }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), ctx = canvas.getContext("2d");
        ctx.drawImage(bitmap, 0, 0);
        const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height), colours = new Set();
        for (let i = 0; i < data.length; i += 4) colours.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
        // How many pink cards a line down their left edge crosses.
        let cards = 0;
        for (let y = 0, was = false; y < bitmap.height; y++) {
          const i = (y * bitmap.width + 64) * 4, is = ((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]) === 0xc026d3;
          if (is && !was) cards++;
          was = is;
        }
        return { cards, fileId: el.fileId, width: bitmap.width, height: bitmap.height, colours: colours.size, sheet: colours.has(0xc026d3) };
      },
    };
    // Every iframe ever mounted, and every moment a shown one was hidden.
    window.frames_ = { mounted: 0, hidden: 0, measured: 0 };
    new MutationObserver(list => {
      for (const m of list) {
        for (const n of m.addedNodes) if (n.tagName === "IFRAME") frames_[n.hasAttribute("data-artboard-measure") ? "measured" : "mounted"]++;
        if (m.type === "attributes" && m.oldValue?.includes("visibility: visible") && m.target.style.visibility !== "visible") frames_.hidden++;
      }
    }).observe(document.querySelector(".artboard-overlay-layer"), { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ["style"] });
  }, role);
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const inside = page.frameLocator("iframe[sandbox='allow-scripts']:not([data-artboard-measure])");
  return {
    page, inside, settle,
    shot: async name => { await settle(); await page.screenshot({ path: resolve(output, name + ".png") }); },
    until: (fn, arg) => page.waitForFunction(fn, arg),
    centre: async selector => { const r = await inside.locator(selector).boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; },
    fit: id => page.evaluate(id => { const { S } = t; S.eds.board.fit([t.element(id)], 60, { animate: false }); S.syncView("board"); }, id),
  };
}

const done = [];
async function check(name, fn) { await fn(); done.push(name); console.log("ok  " + name); }

try {
  // ── someone who edits ──
  const o = await open("owner"), { page, inside } = o;
  let id;
  const rev = () => page.evaluate(id => t.pointer(id).rev, id);
  const design = () => page.evaluate(id => t.design(id), id);
  const reach = n => o.until(([id, n]) => t.pointer(id).rev >= n, [id, n]);
  await check("Shift+U creates a Mobile artboard and its iframe goes live", async () => {
    await page.keyboard.press("Shift+U");
    await o.until(() => t.artboards().length === 1);
    id = await page.evaluate(() => t.artboards()[0]);
    const { width, height } = await design();
    assert.deepEqual([width, height], [390, 844]);
    await o.fit(id);
    await o.until(() => document.querySelector("iframe[sandbox]")?.style.visibility === "visible");
    await page.evaluate(() => { window.first = { frame: document.querySelector("iframe[sandbox]"), win: document.querySelector("iframe[sandbox]").contentWindow }; });
  });
  const same = async () => {
    const [frame, mounted, hidden] = await page.evaluate(() => {
      const f = document.querySelector("iframe[sandbox]");
      return [f === first.frame && f.contentWindow === first.win, frames_.mounted, frames_.hidden];
    });
    assert.deepEqual([frame, mounted, hidden], [true, 1, 0], "the iframe was replaced or hidden");
  };
  await check("the first poster follows, as a decodable 2× PNG, without a history entry", async () => {
    const undo = await page.evaluate(() => t.S.eds.board.undoStack.length);
    await o.until(id => t.element(id).fileId, id);
    const poster = await page.evaluate(id => t.poster(id), id);
    assert.deepEqual([poster.width, poster.height], [780, 1688]);
    assert.ok(poster.colours > 10, "the poster is blank");
    assert.equal(await page.evaluate(() => t.S.eds.board.undoStack.length), undo);
  });
  await check("text edits, undo, redo and a run of token changes render in the same iframe, never hidden", async () => {
    await page.mouse.dblclick(...await o.centre('[data-node-id="heading"]'));
    await page.mouse.dblclick(...await o.centre('[data-node-id="heading"]'));
    await page.locator("#ink").fill("In place");
    await page.keyboard.press("Control+Enter");
    await reach(2);
    await inside.getByText("In place").waitFor();
    await same();
    await page.keyboard.press("Control+z");
    await inside.locator('[data-node-id="heading"]', { hasText: "Mobile" }).waitFor();
    await page.keyboard.press("Control+Shift+z");
    await inside.getByText("In place").waitFor();
    for (let i = 0; i < 12; i++) await page.evaluate(i => new Promise(done => {
      t.S.act("board", ed => ed.setAppState({ tokens: { designMd: "# notes", brand: { sheet: i === 11 ? "#c026d3" : "#0000" + (10 + i) } } }), { settings: true });
      requestAnimationFrame(done);
    }), i);
    await page.evaluate(async id => {
      const el = t.S.eds.board.doc.get(id), ast = await t.design(id);
      window.write = t.edit.createAstWriter(t.S, () => {});
      await write({ id, base: ast, hash: t.pointer(id).astSha256, nodeId: "card" }, (d, p) => t.edit.updateNodeStyle(d, "card", { background: "var(--brand-sheet)" }, p));
      return el.id;
    }, id);
    await o.until(() => true);
    await inside.locator('[data-node-id="card"]').evaluate(el => new Promise((ok, no) => {
      const end = Date.now() + 5000;
      const look = () => (getComputedStyle(el.isConnected ? el : document.querySelector('[data-node-id="card"]')).backgroundColor === "rgb(192, 38, 211)" ? ok() : Date.now() > end ? no(new Error("token colour missing")) : requestAnimationFrame(look));
      look();
    }));
    await same();
  });
  await check("a text draft survives a failed save and can be saved again", async () => {
    await page.keyboard.press("Escape");
    const before = await rev();
    await page.evaluate(() => { window.upload = t.S.uploadBlob; t.S.uploadBlob = () => { throw new Error("offline"); }; });
    await page.mouse.dblclick(...await o.centre('[data-node-id="heading"]'));
    await page.mouse.dblclick(...await o.centre('[data-node-id="heading"]'));
    await page.locator("#ink").fill("In place again");
    for (const fail of [null, async () => false]) {             // thrown at once, then refused later
      if (fail) await page.evaluate(() => { t.S.uploadBlob = async () => false; });
      await page.keyboard.press("Control+Enter");
      await page.waitForTimeout(200);
      assert.deepEqual(await page.evaluate(() => { const i = document.querySelector("#ink"); return [i.value, i.readOnly]; }), ["In place again", false]);
      await page.locator("#ink").focus();
    }
    await page.evaluate(() => { t.S.uploadBlob = upload; });
    await page.locator("#ink").fill("In place");
    await page.locator("#ink").fill("In place, saved");
    await page.keyboard.press("Control+Enter");
    await reach(before + 1);
    await inside.getByText("In place, saved").waitFor();
    await same();
    await page.waitForTimeout(300);       // its layout answers, and the next click is no double click
  });
  await check("Shift+click selects siblings; Shift+A wraps both; one undo step", async () => {
    await page.keyboard.down("Control");
    await page.mouse.click(...await o.centre('[data-node-id="heading"]'));
    await page.keyboard.up("Control");
    await page.keyboard.down("Shift");
    const [x, y] = await o.centre('[data-node-id="card"]');
    await page.mouse.click(x, y);
    await page.keyboard.up("Shift");
    await o.shot("multi-select");
    const before = await rev();
    await page.keyboard.press("Shift+A");
    await reach(before + 1);
    const { nodes } = await design();
    assert.equal(nodes.heading.parentId, nodes.card.parentId);
    assert.equal(nodes[nodes.card.parentId].name, "Auto layout");
    await page.keyboard.press("Control+z");
    await reach(before + 2);
    assert.equal((await design()).nodes.card.parentId, "root");
    await o.settle();
    await same();
  });
  await check("the east handle resizes an in-flow node; its cursor says so", async () => {
    await page.waitForTimeout(150);
    await page.keyboard.down("Control");
    const r = await inside.locator('[data-node-id="card"]').boundingBox();
    await page.mouse.click(r.x + 4, r.y + 4);
    await page.keyboard.up("Control");
    await page.mouse.move(r.x + r.width, r.y + r.height / 2);
    await o.settle();
    assert.equal(await page.evaluate(() => document.querySelector("#board").style.cursor), "ew-resize");
    await o.shot("resize-handles");
    const before = await rev(), scale = await page.evaluate(() => t.S.eds.board.view.scale);
    await page.mouse.down();
    await page.mouse.move(r.x + r.width - 80 * scale, r.y + r.height / 2, { steps: 6 });
    await page.mouse.up();
    await reach(before + 1);
    assert.ok(Math.abs((await design()).nodes.card.layout.width - 262) <= 2, "width " + (await design()).nodes.card.layout.width);
    await same();
  });
  await check("every handle of an in-flow node keeps the opposite edge, under a parent that starts, centres or ends its children", async () => {
    const card = () => inside.locator('[data-node-id="card"]'), box = async () => { const r = await card().boundingBox(); return { w: r.x, n: r.y, e: r.x + r.width, s: r.y + r.height }; };
    const edit = (nodeId, patch) => page.evaluate(async ([id, nodeId, patch]) => write({ id, base: await t.design(id), hash: t.pointer(id).astSha256, nodeId }, (d, p) => t.edit.updateNodeLayout(d, nodeId, patch, p)), [id, nodeId, patch]);
    const opposite = { n: "s", s: "n", e: "w", w: "e" }, scale = 0.6;
    await page.evaluate(() => t.S.zoomAt(0.6));                // clear of the toolbar
    const start = await page.evaluate(() => t.S.eds.board.undoStack.length);
    for (const at of ["start", "center", "end"]) {
      await edit("root", { align: at, justify: at });
      await edit("card", { width: 200, height: 120, position: undefined, left: undefined, top: undefined });
      for (const dir of ["w", "n", "nw", "e", "s", "se"]) {
        await page.waitForTimeout(200);
        const was = await box(), x = dir.includes("w") ? was.w : dir.includes("e") ? was.e : (was.w + was.e) / 2, y = dir.includes("n") ? was.n : dir.includes("s") ? was.s : (was.n + was.s) / 2;
        const before = await rev();
        await page.mouse.move(x, y);
        await o.until(() => document.querySelector("#board").style.cursor.endsWith("-resize"));
        await page.mouse.down();
        await page.mouse.move(x + (dir.includes("w") ? -1 : 1) * 24 * scale, y + (dir.includes("n") ? -1 : 1) * 24 * scale, { steps: 4 });
        await page.mouse.up();
        await reach(before + 1);
        await page.waitForTimeout(200);
        const now = await box();
        for (const side of dir) {
          assert.ok(Math.abs(now[opposite[side]] - was[opposite[side]]) <= 1, `${at} ${dir}: the ${opposite[side]} edge moved by ${now[opposite[side]] - was[opposite[side]]}`);
          assert.ok(Math.abs(Math.abs(now[side] - was[side]) - 24 * scale) <= 1.5, `${at} ${dir}: the ${side} edge moved by ${now[side] - was[side]}`);
        }
        if (at === "center" && dir === "nw") await o.shot("resize-in-flow-centred");
      }
    }
    assert.ok(await page.evaluate(() => frames_.measured) >= 18);
    assert.equal(await page.locator("[data-artboard-measure]").count(), 0);
    await same();
    while (await page.evaluate(() => t.S.eds.board.undoStack.length) > start) await page.evaluate(() => t.S.act("board", ed => ed.undo()));
    await o.fit(id);
    await page.waitForTimeout(300);
  });
  await check("copy and paste go through the real clipboard events, with fresh ids and a text fallback", async () => {
    const before = await rev();
    const text = await page.evaluate(() => {
      const data = new DataTransfer();
      document.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
      window.clip = data;
      return [data.getData("text/plain"), [...data.types]];
    });
    assert.ok(text[0].includes("Design Inspector"));
    assert.ok(text[1].includes("application/x-plenary-ui-ast+json"));
    await page.evaluate(() => document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clip, bubbles: true, cancelable: true })));
    await reach(before + 1);
    const cards = Object.values((await design()).nodes).filter(n => n.name === "Card" && !n.isDeleted);
    assert.equal(cards.length, 2);
    assert.equal(await page.evaluate(() => t.S.eds.board.doc.live().length), 1, "the outer clipboard ran too");
  });
  await check("node and artboard menus", async () => {
    const r = await inside.locator('[data-node-id="body"]').boundingBox();
    await page.mouse.click(r.x + 5, r.y + 5, { button: "right" });
    await o.shot("menu-node");
    const ids = () => page.evaluate(() => [...document.querySelectorAll(".ctx-menu [data-ctx-id]")].map(e => e.dataset.ctxId));
    assert.deepEqual((await ids()).slice(0, 5), ["copy-css", "copy-react", "copy-html", "wrap-auto-layout", "make-component"]);
    await page.keyboard.press("Escape");
    const sheet = await page.locator("iframe[sandbox]").boundingBox();
    await page.mouse.click(sheet.x + sheet.width / 2, sheet.y + sheet.height * 0.6, { button: "right" });
    await o.shot("menu-artboard");
    const menu = await ids();
    assert.ok(menu.includes("refresh-poster") && menu.includes("rename-artboard") && !menu.some(x => x.startsWith("splice")), menu.join());
    await page.locator('[data-ctx-id="rename-artboard"]').click();
    await page.getByLabel("Artboard name").fill("Checkout");
    await page.keyboard.press("Enter");
    await o.until(id => t.pointer(id).title === "Checkout", id);
  });
  await check("resizing the artboard resizes its design; undo restores both", async () => {
    const sizes = () => page.evaluate(async id => { const e = t.element(id), p = t.pointer(id), d = await t.design(id); return [[e.width, e.height], [p.width, p.height], [d.width, d.height]]; }, id);
    await page.evaluate(id => t.S.act("board", ed => ed.transact(tx => { tx.get(id).width = 500; })), id);
    await o.until(id => t.pointer(id).width === 500, id);
    assert.deepEqual(await sizes(), [[500, 844], [500, 844], [500, 844]]);
    await page.evaluate(() => t.S.act("board", ed => ed.undo()));
    await o.until(id => t.pointer(id).width === 390, id);
    // A resize whose design can't be saved goes back.
    await page.evaluate(id => { window.upload = t.S.uploadBlob; t.S.uploadBlob = async () => false; t.S.act("board", ed => ed.transact(tx => { tx.get(id).width = 777; })); }, id);
    await o.until(id => t.element(id).width === 390, id);
    await page.evaluate(() => { t.S.uploadBlob = upload; });
    assert.deepEqual(await sizes(), [[390, 844], [390, 844], [390, 844]]);
    await same();
  });
  await check("the poster catches up with the edits and is what shows zoomed out and while dragging", async () => {
    let posted;                           // waitForFunction takes a promise for a yes, so this polls from here
    for (const end = Date.now() + 15_000; (posted = await page.evaluate(id => t.poster(id), id)).cards !== 2;) {
      assert.ok(Date.now() < end, "the poster never caught up: " + JSON.stringify(posted));
      await page.waitForTimeout(100);
    }
    assert.deepEqual([posted.width, posted.height], [780, 1688]);
    await page.evaluate(() => t.S.zoomAt(0.25));
    await o.until(() => !document.querySelector("iframe[sandbox]"));
    // Both cards on the canvas: some line down it crosses two pink bands.
    const pink = look => page[look](() => {
      const c = document.querySelector("#board"), { data } = c.getContext("2d").getImageData(0, 0, c.width, c.height);
      for (let x = 0; x < c.width; x += 4) for (let y = 0, was = false, bands = 0; y < c.height; y++) {
        const i = (y * c.width + x) * 4, is = Math.abs(data[i] - 192) < 6 && Math.abs(data[i + 1] - 38) < 6 && Math.abs(data[i + 2] - 211) < 6;
        if (is && !was && ++bands === 2) return true;
        was = is;
      }
      return false;
    });
    await pink("waitForFunction");        // zoomed out, the canvas paints the new poster
    await o.shot("poster-zoomed-out");
    await o.fit(id);
    await o.until(() => document.querySelector("iframe[sandbox]")?.style.visibility === "visible");
    await page.keyboard.press("Escape"); await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
    const box = await page.locator("iframe[sandbox]").boundingBox();
    await page.mouse.move(box.x + 30, box.y + box.height - 60);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, box.y + box.height - 40, { steps: 5 });
    await o.settle();
    assert.ok(await pink("evaluate"), "dragging, the canvas doesn't show the poster");
    await o.shot("poster-dragging");
    await page.mouse.up();
    await page.keyboard.press("Control+z");
  });
  await check("presets: frame bar and Board menu, blank and starter", async () => {
    await page.evaluate(() => { t.S.eds.board.select([]); });
    await page.keyboard.press("f");
    await page.locator('[data-artboard-content="blank"]').click();
    await o.shot("frame-presets");
    await page.locator('.frame-presets-bar [data-ui-artboard-preset="tablet"]').click();
    await o.until(() => t.artboards().length === 2);
    const blank = await page.evaluate(async id => t.design(t.artboards().find(x => x !== id)), id);
    assert.deepEqual([blank.width, blank.height, Object.keys(blank.nodes).length], [834, 1194, 1]);
    await page.locator(".header-more").click();
    await o.shot("board-menu");
    await page.locator('[data-ui-artboard-preset="card"][data-content="starter"]').click();
    await o.until(() => t.artboards().length === 3);
    await page.waitForTimeout(50);
  });
  await check("Cmd/Ctrl+click previews a link while drawing, and a #back link returns", async () => {
    const other = await page.evaluate(() => t.artboards().find(x => t.element(x).width === 420));
    const link = (from, url) => page.evaluate(async ([from, url]) => write({ id: from, base: await t.design(from), hash: t.pointer(from).astSha256, nodeId: "heading" },
      (d, p) => t.edit.updateNodeProps(d, "heading", { link: url }, p)), [from, url]);
    await link(id, "#frame=" + other);
    await link(other, "#back");
    // Far apart, so that one iframe at a time is in view.
    await page.evaluate(id => {
      t.S.act("board", ed => ed.transact(tx => { t.artboards().filter(x => x !== id).forEach((x, i) => { tx.get(x).x += 6000 * (i + 1); }); }));
      t.S.setTool("select"); t.S.eds.board.select([id]);
    }, id);
    await o.fit(id);
    const follow = async to => {
      await o.until(() => document.querySelectorAll("iframe[sandbox]").length === 1 && document.querySelector("iframe[sandbox]").style.visibility === "visible");
      await inside.locator("a [data-node-id='heading'], a[data-node-id='heading']").first().waitFor();
      await page.waitForTimeout(150);
      const at = await o.centre('[data-node-id="heading"]');
      await page.keyboard.down("Control");
      await page.mouse.click(...at);
      await page.keyboard.up("Control");
      await o.until(to => { const { view, size } = t.S.eds.board, e = t.element(to), p = t.S.eds.board.toScreen({ x: e.x + e.width / 2, y: e.y + e.height / 2 }); return view.scale > 0 && p.x > 0 && p.x < size.w && p.y > 0 && p.y < size.h; }, to);
    };
    await follow(other);
    await page.evaluate(other => t.S.eds.board.select([other]), other);
    await follow(id);
  });


  // ── someone who looks ──
  const seed = async v => v.page.evaluate(async () => {
    const { createAstStore } = await import("./adapters/dom/artboard-store.js");
    const { createPosterRefresher } = await import("./adapters/dom/artboard-poster.js");
    const { browserClock } = await import("./adapters/clock/browser.js");
    const store = createAstStore(t.owner), posters = createPosterRefresher(t.owner, { store, clock: browserClock() });
    const make = async (title, x) => (await t.edit.createUiArtboard(t.owner, { title, width: 390, height: 560, x, y: 0, store })).id;
    const one = await make("Sign in", 0), two = await make("Welcome", 500);
    t.owner.act("board", ed => ed.setAppState({ tokens: { color: { ink: "#1d4ed8" } } }), { settings: true });
    const write = t.edit.createAstWriter(t.owner, () => {}, { store });
    await t.ready(() => t.owner.pending === 0);
    const hash = () => t.owner.connection.element("board", one).customData.artboard.astSha256;
    await write({ id: one, base: store.get(hash()), hash: hash(), nodeId: "heading" }, (d, p) =>
      t.edit.updateNodeStyle(t.edit.updateNodeProps(d, "heading", { link: "#frame=" + two }, p), "heading", { color: "var(--color-ink)" }, p));
    for (const id of [one, two]) await posters.refresh(id);
    await t.ready(() => t.owner.pending === 0 && t.S.eds.board.doc.get(one)?.fileId && t.S.eds.board.doc.get(two)?.fileId);
    t.S.fit({ animate: false });
    return [one, two];
  });
  for (const role of ["viewer", "commenter", "annotator"]) {
    const v = await open(role);
    const [one, two] = await seed(v);
    await check(role + ": posters only, until Inspect; one iframe there; nothing written; zero after", async () => {
      await v.page.waitForTimeout(400);
      await v.page.mouse.click(700, 400);
      assert.equal(await v.page.evaluate(() => frames_.mounted), 0);
      if (role === "viewer") await v.shot("viewer-passive");
      const before = await v.page.evaluate(() => [t.S.sent, t.uploads.filter(([who]) => who === "me").length]);
      await v.page.evaluate(() => { window.copied = []; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async s => { copied.push(s); } } }); });
      await v.page.locator("[data-inspect-toggle]").click();
      const at = await v.page.evaluate(one => { const e = t.element(one), p = t.S.eds.board.toScreen({ x: e.x + 200, y: e.y + 400 }), c = document.querySelector("#board").getBoundingClientRect(); return [p.x + c.left, p.y + c.top]; }, one);
      await v.page.mouse.click(...at);
      await v.until(() => document.querySelector("iframe[sandbox]")?.style.visibility === "visible");
      assert.equal(await v.page.locator("iframe[sandbox]").count(), 1);
      await v.page.keyboard.down("Alt");
      await v.page.mouse.click(...await v.centre('[data-node-id="heading"]'));
      await v.page.mouse.move(...await v.centre('[data-node-id="body"]'));
      await v.settle();
      await v.page.locator('[data-inspect-token="--color-ink"]').waitFor();
      if (role === "viewer") await v.shot("viewer-inspect");
      await v.page.keyboard.up("Alt");
      assert.equal(await v.page.locator("#inspectPanel :is(input,textarea,select,[contenteditable])").count(), 0);
      for (const kind of ["css", "react", "html"]) await v.page.locator(`[data-inspect-copy="${kind}"]`).click();
      const copied = await v.page.evaluate(() => copied);
      assert.ok(copied[0].includes("color: var(--color-ink)") && copied[1].includes("export function") && copied[2].includes("<style>"), JSON.stringify(copied).slice(0, 400));
      await v.page.mouse.click(...await v.centre('[data-node-id="heading"]'));          // the prototype link
      await v.until(two => t.app.ui.inspect.id === two && document.querySelector("iframe[sandbox]")?.style.visibility === "visible", two);
      assert.equal(await v.page.locator("iframe[sandbox]").count(), 1);
      await v.page.keyboard.press("Escape");
      await v.until(() => !document.querySelector("iframe[sandbox]"));
      assert.deepEqual(await v.page.evaluate(() => [t.S.sent, t.uploads.filter(([who]) => who === "me").length]), before);
    });
    await v.page.context().close();
  }
  const phone = await open("viewer", { width: 390, height: 844 });
  await seed(phone);
  await check("phone: the Inspect panel leaves the artboard in sight", async () => {
    await phone.page.locator("[data-inspect-toggle]").click();
    await phone.page.evaluate(() => t.S.eds.board.fit([t.element(t.artboards()[0])], 24, { animate: false }));
    await phone.page.touchscreen.tap(195, 250);
    await phone.until(() => document.querySelector("iframe[sandbox]")?.style.visibility === "visible");
    await phone.shot("phone-inspect");
  });
  assert.deepEqual(problems, []);
  console.log(`${done.length} checks passed`);
} finally {
  if (problems.length) console.error("page problems:", problems);
  await browser.close();
}
