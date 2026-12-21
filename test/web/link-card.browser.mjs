// Run from the repository root with Playwright on NODE_PATH and a screenshot directory as argv[2].
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright");
const output = process.argv[2];
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 780 }, hasTouch: true });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", e => { errors.push(e.message); console.error(e); });
  // Serve only local modules, replacing the production composition root with a synthetic room.
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://fixture.test") return route.abort();
    if (url.pathname === "/web/main.js") return route.fulfill({ body: "", contentType: "text/javascript" });
    return route.fulfill({ path: resolve("." + url.pathname) });
  });
  await page.goto("https://fixture.test/web/index.html");
  await page.evaluate(async () => {
    const { localRoom } = await import("./adapters/transport/local.js");
    const { memoryStore } = await import("./adapters/storage/memory.js");
    const { mountApp } = await import("./adapters/dom/app.js");
    const { createSession } = await import("./core/session.js");
    const { browserClock } = await import("./adapters/clock/browser.js");
    const { makeElement } = await import("../packages/core/model.js");
    const { buildLinkCard } = await import("../packages/core/link-card.js");
    const board = "synthetic-links", clock = browserClock();
    const room = localRoom({ board, users: { demo: { user: "ada", role: "owner" } }, auto: true });
    window.opened = [];
    window.open = (...args) => { window.opened.push(args); return null; };
    window.app = mountApp({
      startSession: ({ mine, onChange }) => createSession({
        join: () => room.join(), token: "demo", board, client: "demo", user: "ada", mine, onChange, clock,
      }),
      net: { kind: "local", put() {}, onFile() {} }, board, me: { user: "ada", name: "Ada", role: null },
      prefs: memoryStore(), theme: "light", clock,
    });
    await new Promise(resolve => {
      const check = () => window.app.S.may() ? resolve() : requestAnimationFrame(check);
      check();
    });
    const { S } = window.app;
    for (const stream of ["board", "notes"]) {
      S.act(stream, ed => ed.transact(tx => {
        tx.add(makeElement("text", { id: stream, x: 200, y: stream === "board" ? 200 : 270,
          width: 240, height: 35, fontSize: 28, text: stream === "board" ? "Project guide" : "Meeting notes",
          link: "https://example.com/" + stream }));
        if (stream === "board") tx.add(buildLinkCard("https://github.com/example/demo/issues/7", { x: 200, y: 350 }));
      }));
    }
    S.act("board", ed => ed.transact(tx => {
      for (const fields of [{ x: 600, y: 150, opacity: 10 }, { x: 600, y: 350, blend: true },
        { x: 980, y: -4000, width: 180, height: 5000 }]) {
        const { blend, ...geometry } = fields;
        const card = buildLinkCard("https://github.com/example/demo/issues/8");
        if (blend) card.customData = { ...card.customData, effects: { blendMode: "multiply" } };
        tx.add(Object.assign(card, geometry));
      }
    }));
    S.setTool("select");
  });
  const point = (y, x = 240) => page.evaluate(({ x, y }) => {
    const r = document.querySelector("#board").getBoundingClientRect();
    const p = window.app.S.eds.board.toScreen({ x, y });
    return [r.left + p.x, r.top + p.y];
  }, { x, y });
  const screenshot = name => page.screenshot({ path: resolve(output, name + ".png") });
  const opened = () => page.evaluate(() => window.opened);
  const hover = async y => {
    const pt = await point(y);
    await page.mouse.move(...pt);
    await page.locator(".link-hint").waitFor();
    await page.waitForFunction(() => document.querySelector("#board").style.cursor === "pointer");
    return pt;
  };
  await page.waitForTimeout(350);
  const text = await hover(216);
  await page.mouse.click(...text);
  await page.locator('[data-action="open-link"]').waitFor();
  await screenshot("draw");
  assert.deepEqual(await opened(), []);
  await page.locator('[data-action="open-link"]').click();
  await page.keyboard.down("ControlOrMeta");
  await hover(286);
  await page.mouse.down();
  assert.equal((await opened()).length, 1);
  await page.mouse.up();
  await page.keyboard.up("ControlOrMeta");
  assert.equal((await opened()).length, 2);
  await page.evaluate(() => window.app.S.setTool("hand"));
  for (const [x, y] of [[640, 200], [640, 400], [1020, 400]]) {
    const body = await point(y, x);
    await page.mouse.move(...body);
    await page.locator(".link-hint").waitFor({ state: "hidden" });
    await page.mouse.click(...body);
    assert.equal((await opened()).length, 2);
  }
  await screenshot("inactive-cards");
  const note = await hover(286);
  await screenshot("hand");
  await page.mouse.down();
  await page.mouse.move(note[0] + 70, note[1]);
  await page.mouse.move(...note);
  await page.waitForTimeout(120); // Release at rest, outside the camera fling window.
  await page.mouse.up();
  assert.equal((await opened()).length, 2);
  await page.locator(".link-hint").waitFor();
  await page.touchscreen.tap(...await point(286));
  assert.equal((await opened()).length, 3);
  await page.locator('button[data-mode="present"]').click();
  await hover(400);
  await screenshot("present");
  await page.mouse.down();
  assert.equal((await opened()).length, 3);
  await page.mouse.up();
  assert.deepEqual(await opened(), ["https://example.com/board", "https://example.com/notes", "https://example.com/notes",
    "https://github.com/example/demo/issues/7"].map(url => [url, "_blank", "noopener,noreferrer"]));
  const laser = page.locator('button[data-present-action="laser"]');
  await laser.click();
  const card = await point(400);
  await page.mouse.click(...card);
  await page.locator(".link-hint").waitFor({ state: "hidden" });
  await page.mouse.down();
  await page.mouse.move(card[0] + 80, card[1], { steps: 5 });
  await screenshot("laser");
  await page.mouse.up();
  assert.deepEqual(await point(400), card);
  assert.equal((await opened()).length, 4);
  await laser.click();
  const cdp = await page.context().newCDPSession(page);
  const [x, y] = await point(400);
  const touch = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  await touch("touchStart", [{ x, y }, { x: x + 80, y }]);
  await touch("touchMove", [{ x, y }, { x: x + 140, y }]);
  await touch("touchEnd", []);
  assert.equal((await opened()).length, 4);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
