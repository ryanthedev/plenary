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
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e);
  });
  // Serve only local modules, replacing the production composition root with a synthetic room.
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://fixture.test") return route.abort();
    if (url.pathname === "/artboard-sandbox.html")
      return route.fulfill({ path: resolve("web/artboard-sandbox.html") });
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
    const board = "Design process",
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
    await new Promise((resolve) => {
      const check = () => (window.app.S.may() ? resolve() : requestAnimationFrame(check));
      check();
    });
    const { S } = window.app;
    const { encodeAst, astHash, decodeAst } = await import("./adapters/dom/artboard-blob.js");
    const nodes = {
      root: {
        id: "root",
        parentId: null,
        type: "artboard",
        orderKey: "a0",
        layout: {
          display: "flex",
          direction: "row",
          width: 660,
          height: 280,
          padding: 40,
          gap: 32,
          align: "center",
        },
        style: { fill: "#ffffff", radius: 20 },
      },
    };
    for (const [i, text] of ["Discover", "Design", "Deliver"].entries()) {
      const id = "card" + i;
      nodes[id] = {
        id,
        parentId: "root",
        type: "text",
        text,
        orderKey: "a" + i,
        layout: { width: 165, height: 120, padding: { top: 44 } },
        style: {
          fill: ["#dceaff", "#ece4ff", "#d5f4e4"][i],
          radius: 12,
          color: "#1b2942",
          typography: { fontFamily: "sans-serif", size: 22, weight: 600, align: "center" },
        },
      };
    }
    const bytes = encodeAst({
      schema: "ui-ast-v1",
      width: 660,
      height: 280,
      rootId: "root",
      components: {},
      nodes,
    });
    const hash = await astHash(bytes),
      blobs = new Map([[hash, bytes]]);
    S.fetchAstBytes = async (key) => blobs.get(key);
    S.uploadBlob = async (key, value) => !!blobs.set(key, value);
    const el = makeElement("image", {
      id: "design",
      x: 140,
      y: 175,
      width: 660,
      height: 280,
      fileId: "a".repeat(40),
    });
    el.customData.artboard = { kind: "ui-ast-v1", rev: 0, width: 660, height: 280, astSha256: hash };
    S.act("board", (ed) => ed.transact((tx) => tx.add(el)));
    window.readDesign = async () => {
      const ptr = S.connection.element("board", "design").customData.artboard;
      return { rev: ptr.rev, ...(await decodeAst(ptr.astSha256, blobs.get(ptr.astSha256))) };
    };
  });
  const frame = page.frameLocator("iframe[sandbox='allow-scripts']");
  const card = (i) => frame.locator('[data-node-id="card' + i + '"]');
  let previous = "";
  const wait = async (rev) => {
    await page.waitForFunction(async (rev) => (await window.readDesign()).rev === rev, rev);
    previous = await (
      await page.waitForFunction((last) => {
        const frame = document.querySelector("iframe[sandbox]");
        return frame?.style.visibility === "visible" && frame.src !== last && frame.src;
      }, previous)
    ).jsonValue();
    return page.evaluate(() => window.readDesign());
  };
  const point = async (i) => {
    const r = await card(i).boundingBox();
    return [r.x + r.width / 2, r.y + r.height / 2];
  };
  const shot = async (name) => {
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    );
    const magenta = await page.evaluate(() => {
      const canvas = document.querySelector("#board-fg");
      const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 0; i < pixels.length; i += 4)
        if (pixels[i] === 237 && pixels[i + 1] === 0 && pixels[i + 2] === 140 && pixels[i + 3] === 255)
          return true;
      return false;
    });
    assert.equal(magenta, name === "redlines");
    await page.screenshot({ path: resolve(output, name + ".png") });
  };
  await wait(0);
  const a = await point(0),
    b = await point(1),
    c = await point(2);
  await page.keyboard.down("Control");
  await page.mouse.click(...a);
  await page.keyboard.up("Control");
  await page.mouse.move(...b);
  await shot("selected");
  await page.keyboard.down("Alt");
  await shot("redlines");
  await page.keyboard.up("Alt");
  await page.mouse.move(...a);
  await page.mouse.down();
  await page.mouse.move(c[0] + 36, c[1], { steps: 12 });
  await shot("drop");
  await page.mouse.up();
  const reordered = await wait(1);
  assert.ok(reordered.nodes.card0.orderKey > reordered.nodes.card2.orderKey);
  await page.keyboard.press("Delete");
  assert.equal((await wait(2)).nodes.card0.isDeleted, true);
  await page.keyboard.press("Control+z");
  assert.ok(!(await wait(3)).nodes.card0.isDeleted);

  await page.mouse.dblclick(...(await point(1)));

  await page.locator("#ink").fill("Research");
  await page.keyboard.press("Control+Enter");
  assert.equal((await wait(4)).nodes.card1.text, "Research");
  await page.keyboard.press("Control+Alt+g");
  await page.keyboard.press("Control+d");
  const duplicated = await wait(5);
  const copy = Object.values(duplicated.nodes).find((n) => n.id !== "card1" && n.text === "Research");
  assert.ok(copy);
  await page.keyboard.press("Shift+a");
  const wrapped = await wait(6);
  const parent = wrapped.nodes[copy.id].parentId;
  assert.equal(wrapped.nodes[parent].type, "box");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Delete");
  assert.ok((await wait(7)).nodes[parent].isDeleted);
  assert.deepEqual(errors, []);
  console.log("Verified redlines, reorder, delete, undo, text edit, duplicate, flex wrap and parent selection");
} finally {
  await browser.close();
}
