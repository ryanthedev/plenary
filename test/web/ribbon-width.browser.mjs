// The Draw Properties ribbon, laid out by a real browser: it fits from 1440px up, and scrolls to its end elsewhere.
// Run from the repository root with Playwright on NODE_PATH and a screenshot directory as argv[2].
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright");
const output = process.argv[2];
await mkdir(output, { recursive: true });
const GROUPS = ["Colors", "Line", "Shape", "Text", "Effects", "Metadata", "Actions", "More"];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e);
  });
  // Serve only local modules, replacing the production composition root with a synthetic room.
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://fixture.test") return route.abort();
    if (url.pathname === "/artboard-sandbox.html") return route.fulfill({ path: resolve("web/artboard-sandbox.html") });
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
    const board = "Ribbon width",
      clock = browserClock();
    const room = localRoom({ board, users: { demo: { user: "ada", role: "owner" } }, auto: true });
    window.app = mountApp({
      startSession: ({ mine, onChange }) =>
        createSession({
          join: () => room.join(),
          token: "demo",
          board,
          client: "demo",
          user: "ada",
          mine,
          onChange,
          clock,
        }),
      net: { kind: "local", put() {}, onFile() {} },
      board,
      me: { user: "ada", name: "Ada", role: null },
      prefs: memoryStore(),
      theme: "light",
      clock,
    });
    await new Promise((done) => {
      const check = () => (window.app.S.may() ? done() : requestAnimationFrame(check));
      check();
    });
    const { S } = window.app;
    const rect = makeElement("rectangle", { id: "rect", x: 300, y: 420, width: 200, height: 120 });
    S.act("board", (ed) => ed.transact((tx) => tx.add(rect)));
    S.act("board", (ed) => ed.select(["rect"]));
  });
  const settle = () =>
    page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const resize = async (width) => {
    await page.setViewportSize({ width, height: 900 });
    await settle();
  };
  const section = page.locator('#panel .sec[data-sec="properties"]');
  /** What the section and its groups measure. `scroll`: first go to the start or the end of the section. */
  const measure = async (scroll) => {
    await settle();
    return section.evaluate((sec, scroll) => {
      sec.scrollTo({ left: scroll === "end" ? sec.scrollWidth : 0, behavior: "instant" });
      const box = sec.getBoundingClientRect();
      const left = box.left + sec.clientLeft,
        right = left + sec.clientWidth;
      const visible = (el) => el.checkVisibility() && el.getBoundingClientRect().width > 0;
      const groups = [...sec.querySelectorAll(".ribbon-group")].map((g) => {
        const r = g.getBoundingClientRect();
        const controls = [...g.querySelectorAll("button, input, select")].filter(visible);
        return {
          name: g.querySelector(".ribbon-group-label").textContent,
          inside: r.left >= left - 0.5 && r.right <= right + 0.5 && r.top >= box.top && r.bottom <= box.bottom,
          // A control outside its group lies over the next one, or is cut off.
          spills: controls
            .filter((c) => c.getBoundingClientRect().left < r.left - 0.5 || c.getBoundingClientRect().right > r.right + 0.5)
            .map((c) => c.dataset.fk),
          clipped: controls.filter((c) => c.tagName === "BUTTON" && c.scrollWidth > c.clientWidth + 1).map((c) => c.dataset.fk),
          small: controls
            .filter((c) => c.tagName === "BUTTON")
            .filter((c) => c.getBoundingClientRect().width < 23.99 || c.getBoundingClientRect().height < 23.99)
            .map((c) => c.dataset.fk),
          tinyText: [...g.querySelectorAll("*")].filter(
            (e) => visible(e) && e.textContent.trim() && parseFloat(getComputedStyle(e).fontSize) < 11,
          ).length,
        };
      });
      return {
        scrollWidth: sec.scrollWidth,
        clientWidth: sec.clientWidth,
        overflowX: getComputedStyle(sec).overflowX,
        layout: sec.closest("#panel").dataset.ribbonLayout,
        designChrome: document.body.dataset.designChrome,
        link: Boolean(sec.querySelector("[data-meta-link]")),
        metaInputs: [...sec.querySelectorAll(".meta-input")].map((i) => i.getBoundingClientRect().width),
        groups,
      };
    }, scroll);
  };
  const scrollsToEnd = async (label) => {
    const m = await measure("end");
    console.log(label, m.scrollWidth + " in " + m.clientWidth);
    assert.equal(m.overflowX, "auto", label);
    for (const name of ["Actions", "More"]) assert.ok(m.groups.find((g) => g.name === name)?.inside, `${label}: ${name} is out of view`);
    return m;
  };

  for (const width of [1440, 1500, 1600, 1920]) {
    await resize(width);
    const m = await measure("start");
    console.log(width, m.scrollWidth + " in " + m.clientWidth);
    assert.equal(m.layout, "horizontal");
    assert.equal(m.designChrome, "closed");
    assert.ok(m.scrollWidth <= m.clientWidth, `${width}: ${m.scrollWidth} in ${m.clientWidth}`);
    assert.deepEqual(m.groups.map((g) => g.name), GROUPS);
    for (const g of m.groups)
      assert.deepEqual(g, { name: g.name, inside: true, spills: [], clipped: [], small: [], tinyText: 0 }, `${width}: ${g.name}`);
    assert.equal(m.metaInputs.length, 3);
    for (const w of m.metaInputs) assert.ok(w >= 120 && w <= 136, `${width}: metadata field ${w}px`);
    if (width !== 1440) continue;
    for (const name of ["group", "ungroup", "dup", "lock", "del"]) assert.ok(await page.locator(`[data-fk="prop-act:${name}"]`).isVisible());
    await page.screenshot({ path: resolve(output, "ribbon-1440x900.png") });
  }

  for (const width of [1024, 1280, 1360]) {
    await resize(width);
    await scrollsToEnd(String(width));
  }

  await resize(1440);
  await page.locator("[data-ribbon-all]").click();
  await page.locator('[data-ribbon-all][aria-pressed="true"]').waitFor();
  await scrollsToEnd("1440, all properties");
  await page.locator("[data-ribbon-all]").click();
  await page.locator('[data-ribbon-all][aria-pressed="false"]').waitFor();

  await page.locator('[data-fk="meta:runbookUrl"]').fill("https://runbooks.example.com/ribbon");
  await page.locator('[data-fk="meta:runbookUrl"]').press("Tab");
  await page.locator("[data-meta-link]").waitFor({ state: "attached" });
  assert.ok((await scrollsToEnd("1440, runbook link")).link);

  // An artboard opens the design panels; its design never loads, which the ribbon does not need.
  await page.evaluate(async () => {
    const { makeElement } = await import("../packages/core/model.js");
    const { S } = window.app;
    const design = makeElement("image", { id: "design", x: 600, y: 420, width: 300, height: 200, fileId: "a".repeat(40) });
    design.customData.artboard = { kind: "ui-ast-v1", rev: 0, width: 300, height: 200, astSha256: "b".repeat(64) };
    S.fetchAstBytes = async () => null;
    S.act("board", (ed) => ed.transact((tx) => tx.add(design)));
    S.act("board", (ed) => ed.select(["design"]));
  });
  await settle();
  await page.locator('.ribbon-tab:has-text("Properties")').click();
  assert.equal((await scrollsToEnd("1440, design panels open")).designChrome, "open");

  assert.deepEqual(errors, []);
  console.log("ribbon width: ok");
} finally {
  await browser.close();
}
