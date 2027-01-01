// Comprehensive tests for Plenary MCP v4 & CLI: Artboard/Design Tools & Air-Gapped Rasterizer.
// Covers Slice A (rasterizer), Slice B (client methods), Slice C (MCP/CLI/docs),
// real-server integration, spawned stdio MCP & CLI subprocesses, and real-Chromium SSRF + PNG proof.

import { emitHtmlCss } from "../../packages/core/ui-ast-emit.js";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

import {
  AIRGAP_CSP,
  buildAirgappedHtml,
  buildChromiumArgs,
  extractCssTokens,
  findChromiumBinary,
  inspectRasterImage,
  MAX_POSTER_PIXELS,
  MAX_RASTER_DIMENSION,
  posterScaleFor,
  rasterizeArtboard,
  rasterizeFrame,
  rasterizeHtml,
  rasterTempRoot,
} from "../../scripts/artboard-rasterizer.js";
import {
  createPlenaryClient,
  decodeAstBlob,
  deepMergePatchObject,
  encodeAstBlob,
  PlenaryError,
  UI_AST_LAYOUT_KEYS,
  UI_AST_STYLE_KEYS,
} from "../../scripts/plenary-client.js";
import {
  createMcpHandler,
  MCP_PROTOCOL_VERSION,
  SERVER_INFO,
  TOOLS,
} from "../../scripts/plenary-mcp.js";
import { parseCliArgs, runCli, USAGE } from "../../scripts/plenary-cli.js";
import { Doc } from "../../packages/core/doc.js";
import { makeElement } from "../../packages/core/model.js";
import { mergePatchObject, NODE_TYPES } from "../../packages/core/ui-ast.js";
import { parseChangelog } from "../../web/core/collab/changelog.js";
import { start } from "../../server/main.js";

const REPO_ROOT = join(import.meta.dir, "../..");
const README_PATH = join(REPO_ROOT, "README.md");
const SITE_PATH = join(REPO_ROOT, "site/index.html");
const MCP_SCRIPT = join(REPO_ROOT, "scripts/plenary-mcp.js");
const CLI_SCRIPT = join(REPO_ROOT, "scripts/plenary-cli.js");

// Minimal valid 1x1 PNG (67 bytes)
const TINY_PNG = new Uint8Array(Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
));

// Minimal valid 2x2 lossless WebP (VP8L)
function makeFakePng(width, height) {
  const buf = new Uint8Array(TINY_PNG.length);
  buf.set(TINY_PNG);
  const view = new DataView(buf.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return buf;
}

function makeFakeWebpVp8x(width, height) {
  const buf = new Uint8Array(30);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  buf.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  buf.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  buf[24] = wMinus1 & 0xff;
  buf[25] = (wMinus1 >> 8) & 0xff;
  buf[26] = (wMinus1 >> 16) & 0xff;
  buf[27] = hMinus1 & 0xff;
  buf[28] = (hMinus1 >> 8) & 0xff;
  buf[29] = (hMinus1 >> 16) & 0xff;
  return buf;
}

function makeSampleAst({
  width = 480,
  height = 320,
  headingText = "Checkout Summary",
  ctaText = "Pay Now",
  includeComponent = true,
} = {}) {
  /** @type {any} */
  const doc = {
    schema: "ui-ast-v1",
    rootId: "root",
    width,
    height,
    tokens: {
      "--brand-bg": "#0f172a",
      "--brand-accent": "#2563eb",
    },
    components: includeComponent
      ? {
          comp_badge: {
            id: "comp_badge",
            name: "StatusBadge",
            rootId: "badge_root",
            defaultVariant: "default",
            nodes: {
              badge_root: {
                id: "badge_root",
                type: "box",
                parentId: null,
                orderKey: "a0",
                style: { fill: "#e2e8f0", radius: 8 },
                layout: { display: "flex", padding: 8 },
              },
              badge_label: {
                id: "badge_label",
                type: "text",
                parentId: "badge_root",
                orderKey: "a0",
                text: "Draft",
                style: { color: "#0f172a" },
              },
            },
            variants: {
              default: {},
              success: {
                badge_root: { style: { fill: "#dcfce7" } },
                badge_label: { text: "Paid", style: { color: "#166534" } },
              },
            },
          },
        }
      : {},
    nodes: {
      root: {
        id: "root",
        type: "artboard",
        parentId: null,
        orderKey: "a0",
        style: { fill: "#f8fafc" },
        layout: { display: "flex", direction: "column", gap: 16, padding: 24 },
      },
      heading: {
        id: "heading",
        type: "text",
        parentId: "root",
        orderKey: "a0",
        text: headingText,
        props: { tag: "h1" },
        style: { color: "#0f172a" },
        provenance: {
          lastEditedBy: "human:ada",
          lamport: 3,
          peer: "ada",
          humanEditedProps: ["text"],
        },
      },
      locked_note: {
        id: "locked_note",
        type: "text",
        parentId: "root",
        orderKey: "a1",
        text: "Legal disclaimer locked by user",
        style: { color: "#475569" },
        provenance: {
          lastEditedBy: "human:ada",
          lamport: 4,
          peer: "ada",
          lockedByUser: true,
        },
      },
      cta_btn: {
        id: "cta_btn",
        type: "button",
        parentId: "root",
        orderKey: "a2",
        text: ctaText,
        style: { fill: "var(--brand-accent, #2563eb)", color: "#ffffff", radius: 8 },
        layout: { padding: 12 },
      },
      ...(includeComponent
        ? {
            status_inst: {
              id: "status_inst",
              type: "instance",
              parentId: "root",
              orderKey: "a3",
              componentId: "comp_badge",
              variant: "default",
            },
          }
        : {}),
    },
  };
  return doc;
}

function detectRealChromium() {
  try {
    return findChromiumBinary();
  } catch {
    return null;
  }
}

const REAL_CHROMIUM = detectRealChromium();

// =============================================================================
// SLICE A: Air-Gapped Rasterizer Unit Tests (no Chromium required)
// =============================================================================

describe("Slice A: artboard-rasterizer unit tests", () => {
  test("findChromiumBinary honors PLENARY_CHROMIUM_BIN, checks standard paths, and throws actionable PlenaryError when missing", () => {
    expect(findChromiumBinary({
      env: { PLENARY_CHROMIUM_BIN: "/custom/chrome" },
      exists: p => p === "/custom/chrome",
    })).toBe("/custom/chrome");

    expect(() => findChromiumBinary({
      env: { PLENARY_CHROMIUM_BIN: "/does/not/exist/chrome" },
      exists: () => false,
    })).toThrow(PlenaryError);

    try {
      findChromiumBinary({ env: { PLENARY_CHROMIUM_BIN: "/missing/bin" }, exists: () => false });
    } catch (e) {
      expect(e).toBeInstanceOf(PlenaryError);
      expect(e.code).toBe("chromium-not-found");
      expect(e.message).toContain("PLENARY_CHROMIUM_BIN");
      expect(e.message).toContain("Chrome");
    }

    expect(findChromiumBinary({
      env: {},
      exists: p => p === "/usr/bin/chromium",
    })).toBe("/usr/bin/chromium");

    try {
      findChromiumBinary({ env: {}, exists: () => false });
      throw new Error("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(PlenaryError);
      expect(e.code).toBe("chromium-not-found");
      expect(e.message).toContain("PLENARY_CHROMIUM_BIN");
      expect(e.message).toContain("Chromium");
    }
  });

  test("rasterizeArtboard passes exact air-gap flags, CSP ahead of content, board tokens, and checks PNG & WebP dimensions", async () => {
    /** @type {any[]} */
    const calls = [];
    const pngRes = await rasterizeArtboard({
      ast: makeSampleAst({ width: 640, height: 360 }),
      boardTokens: { "--surface-card": "#ffffff", colors: { accent: "#10b981" }, designMd: "# Brand Guide" },
      width: 640,
      height: 360,
      format: "png",
      runner: async ctx => {
        calls.push(ctx);
        expect(existsSync(ctx.htmlPath)).toBe(true);
        return makeFakePng(ctx.width, ctx.height);
      },
    });

    expect(pngRes.format).toBe("png");
    expect(pngRes.mimeType).toBe("image/png");
    expect(pngRes.width).toBe(640);
    expect(pngRes.height).toBe(360);
    expect(calls.length).toBe(1);

    const ctx = calls[0];
    // Temp directory must be removed after render completes
    expect(existsSync(ctx.htmlPath)).toBe(false);
    expect(existsSync(ctx.userDataDir)).toBe(false);

    // Exact air-gap Chromium flags
    expect(ctx.args).toContain("--headless=new");
    expect(ctx.args).toContain("--proxy-server=http://127.0.0.1:0");
    expect(ctx.args).toContain("--proxy-bypass-list=<-loopback>");
    expect(ctx.args).toContain("--host-resolver-rules=MAP * ~NOTFOUND");
    expect(ctx.args).toContain("--window-size=640,360");
    expect(ctx.args).toContain("--force-device-scale-factor=1");
    expect(ctx.args.some(a => a.startsWith("--user-data-dir="))).toBe(true);
    expect(ctx.args.some(a => a.startsWith("--screenshot="))).toBe(true);

    // CSP meta tag appears ahead of board content and board tokens are applied
    const cspIdx = ctx.html.indexOf(AIRGAP_CSP);
    const bodyIdx = ctx.html.indexOf("Checkout Summary");
    expect(cspIdx).toBeGreaterThan(0);
    expect(cspIdx).toBeLessThan(bodyIdx);
    expect(ctx.html).toContain("--surface-card: #ffffff");
    expect(ctx.html).toContain("--colors-accent: #10b981");

    // WebP poster inspection
    const webpRes = await rasterizeArtboard({
      ast: makeSampleAst({ width: 320, height: 200 }),
      format: "webp",
      runner: async c => makeFakeWebpVp8x(c.width, c.height),
    });
    expect(webpRes.format).toBe("webp");
    expect(webpRes.mimeType).toBe("image/webp");
    expect(webpRes.width).toBe(320);
    expect(webpRes.height).toBe(200);
  });

  test("artboard CSS is verbatim after base style and explicit device scale wins", async () => {
    const ast = makeSampleAst({ width: 320, height: 200 });
    ast.tokens = { "--card": "0 4px 12px rgba(0, 0, 0, 0.15)" };
    await rasterizeArtboard({
      ast, scale: 3, deviceScaleFactor: 2,
      runner: async ctx => {
        expect(ctx.args).toContain("--force-device-scale-factor=2");
        const baseEnd = ctx.html.indexOf("</style>");
        expect(baseEnd).toBeGreaterThan(0);
        expect(ctx.html.slice(0, baseEnd)).not.toMatch(/font-family|line-height|p, h1/);
        expect(ctx.html.indexOf(emitHtmlCss(ast).css)).toBeGreaterThan(baseEnd);
        return makeFakePng(640, 400);
      },
    });
    for (const [opts, factor] of [[{ scale: 3 }, 3], [{ deviceScaleFactor: 2, scale: 3 }, 2]]) {
      await rasterizeHtml({
        ...opts, html: "<p>Scale</p>", width: 100, height: 100,
        runner: async ctx => {
          expect(ctx.args).toContain("--force-device-scale-factor=" + factor);
          return makeFakePng(100 * factor, 100 * factor);
        },
      });
    }
  });

  test("rasterizeFrame renders native vector frame via exportSvg and inlines PNG, JPEG, and GIF board media as data: URIs", async () => {
    const TINY_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
    const TINY_GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x3b]);
    const pngId = createHash("sha1").update(TINY_PNG).digest("hex");
    const jpgId = createHash("sha1").update(TINY_JPEG).digest("hex");
    const gifId = createHash("sha1").update(TINY_GIF).digest("hex");
    const doc = new Doc({
      elements: [
        makeElement("frame", { id: "frame-1", x: 0, y: 0, width: 400, height: 300, name: "Hero" }),
        makeElement("rectangle", { id: "rect-1", x: 20, y: 20, width: 140, height: 80, frameId: "frame-1", backgroundColor: "#3b82f6" }),
        makeElement("image", { id: "img-png", x: 180, y: 20, width: 64, height: 64, frameId: "frame-1", fileId: pngId }),
        makeElement("image", { id: "img-jpg", x: 250, y: 20, width: 64, height: 64, frameId: "frame-1", fileId: jpgId }),
        makeElement("image", { id: "img-gif", x: 320, y: 20, width: 64, height: 64, frameId: "frame-1", fileId: gifId }),
      ],
    });

    let capturedHtml = "";
    const out = await rasterizeFrame({
      doc,
      frameId: "frame-1",
      files: { [pngId]: TINY_PNG, [jpgId]: TINY_JPEG, [gifId]: TINY_GIF },
      width: 400,
      height: 300,
      runner: async ctx => {
        expect(ctx.args).toContain("--force-device-scale-factor=1");
        capturedHtml = ctx.html;
        return makeFakePng(ctx.width, ctx.height);
      },
    });

    expect(out.width).toBe(400);
    expect(out.height).toBe(300);
    expect(out.mimeType).toBe("image/png");
    expect(capturedHtml).toContain(AIRGAP_CSP);
    expect(capturedHtml).toContain("<svg");
    expect(capturedHtml).toContain("data:image/png;base64,");
    expect(capturedHtml).toContain("data:image/jpeg;base64,");
    expect(capturedHtml).toContain("data:image/gif;base64,");
    const scaled = await rasterizeFrame({
      doc, frameId: "frame-1", width: 400, height: 300, scale: 3, deviceScaleFactor: 2,
      files: { [pngId]: TINY_PNG, [jpgId]: TINY_JPEG, [gifId]: TINY_GIF },
      runner: async ctx => {
        expect(ctx.args).toContain("--force-device-scale-factor=2");
        return makeFakePng(800, 600);
      },
    });
    expect([scaled.width, scaled.height]).toEqual([800, 600]);
  });

  test("rasterizer cleans up temp dir and terminates spawned process on timeout and abort", async () => {
    // 1. Timeout path using real bun subprocess sleeping longer than timeoutMs
    let seenDir = null;
    await expect(
      rasterizeHtml({
        html: buildAirgappedHtml({ bodyHtml: "<p>slow</p>", width: 100, height: 100 }),
        width: 100,
        height: 100,
        timeoutMs: 120,
        binary: process.execPath,
        runner: async ctx => {
          seenDir = ctx.htmlPath;
          expect(existsSync(ctx.htmlPath)).toBe(true);
          // Spawn a real long-running child and let default timeout/abort behavior terminate it
          const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
          return await new Promise((_, reject) => {
            const t = setTimeout(() => {
              try { child.kill("SIGKILL"); } catch { /* ignore */ }
              reject(new PlenaryError("timed out", { code: "timeout" }));
            }, ctx.timeoutMs);
            child.on("exit", () => clearTimeout(t));
          });
        },
      }),
    ).rejects.toMatchObject({ code: "timeout" });
    expect(seenDir).toBeTruthy();
    expect(existsSync(seenDir)).toBe(false);

    // 2. Abort path with AbortController on default runner (real slow executable script)
    const binDir = mkdtempSync(join(tmpdir(), "plenary-fake-chrome-"));
    const slowBin = join(binDir, "slow-chrome.sh");
    writeFileSync(slowBin, "#!/bin/sh\nsleep 30\n", "utf8");
    chmodSync(slowBin, 0o755);
    try {
      const ac = new AbortController();
      setTimeout(() => ac.abort("user-cancelled"), 150);
      await expect(
        rasterizeHtml({
          html: buildAirgappedHtml({ bodyHtml: "<p>abort</p>", width: 100, height: 100 }),
          width: 100,
          height: 100,
          timeoutMs: 10_000,
          signal: ac.signal,
          binary: slowBin,
        }),
      ).rejects.toMatchObject({ code: "cancelled" });
    } finally {
      rmSync(binDir, { recursive: true, force: true });
    }
  });

  test("extractCssTokens skips designMd and non-emittable values while preserving valid CSS tokens", () => {
    const css = extractCssTokens({
      designMd: "# Do not emit as CSS",
      "--primary": "#2563eb",
      colors: { surface: "#ffffff" },
      shadows: { card: "0 4px 12px rgba(0, 0, 0, 0.15)" },
      meta: { note: "v1.2 (beta); do not break" },
    });
    expect(css).toEqual({
      "--primary": "#2563eb",
      "--colors-surface": "#ffffff",
      "--shadows-card": "0 4px 12px rgba(0, 0, 0, 0.15)",
    });
  });

  test("buildChromiumArgs includes required air-gap flags and inspectRasterImage rejects corrupt bytes", () => {
    const args = buildChromiumArgs({
      width: 200,
      height: 100,
      outputPath: "/tmp/o.png",
      userDataDir: "/tmp/p",
      htmlUrl: "file:///tmp/d.html",
    });
    expect(args).toContain("--headless=new");
    expect(args).toContain("--proxy-server=http://127.0.0.1:0");
    expect(args).toContain("--proxy-bypass-list=<-loopback>");
    expect(args).toContain("--host-resolver-rules=MAP * ~NOTFOUND");
    expect(inspectRasterImage(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });
});

// =============================================================================
// SLICE B & C: Real-Server Integration + MCP stdio + CLI subprocess E2E
// =============================================================================

describe("Slice B & C: real-server integration, MCP stdio, CLI subprocess, and docs sync", () => {
  /** @type {any} */
  let app;
  let dataDir = "";
  let baseUrl = "";
  let boardId = "";
  let apiToken = "";
  const OWNER_TOKEN = "dev-ada";

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "plenary-v4-artboards-"));
    app = await start({
      PLENARY_DATA_DIR: dataDir,
      PORT: "0",
      LOG_LEVEL: "error",
      COOKIE_KEY: "k".repeat(40),
      PLENARY_DEV_TOKENS: JSON.stringify({
        [OWNER_TOKEN]: { name: "ada", role: "owner" },
      }),
    });
    baseUrl = app.server.url;
    boardId = app.devBoard;
    const { tenant } = await app.registry.board(boardId);
    await app.registry.addTenantAdmin(tenant, "dev:ada");
    const minted = await app.registry.createApiToken({
      tenant,
      user: "dev:ada",
      scopes: ["*"],
    });
    apiToken = minted.token;
  });

  afterAll(async () => {
    try { await app?.stop?.(); } catch { /* ignore */ }
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  test("PLAST1\\0 SHA-256 blob upload/download round trip and integrity verification", async () => {
    const client = createPlenaryClient({ url: baseUrl, token: OWNER_TOKEN });
    try {
      const ast = makeSampleAst();
      const uploaded = await client.uploadAstBlob({ board: boardId, ast });
      expect(uploaded.astSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(uploaded.created).toBe(true);

      // Idempotent second upload
      const again = await client.uploadAstBlob({ board: boardId, ast });
      expect(again.astSha256).toBe(uploaded.astSha256);
      expect(again.created).toBe(false);

      // Download verifies prefix + hash
      const downloaded = await client.downloadAstBlob({ board: boardId, astSha256: uploaded.astSha256 });
      expect(downloaded.ast).toEqual(ast);

      // decodeAstBlob rejects bad prefix and hash mismatch
      const badPrefix = new Uint8Array(Buffer.from("NOTPLAST{}"));
      const badPrefixSha = createHash("sha256").update(badPrefix).digest("hex");
      expect(() => decodeAstBlob(badPrefix, badPrefixSha)).toThrow(PlenaryError);
      try { decodeAstBlob(badPrefix, badPrefixSha); } catch (e) { expect(e.code).toBe("bad-ast"); }

      const { bytes } = encodeAstBlob(ast);
      const wrongSha = "0".repeat(64);
      expect(() => decodeAstBlob(bytes, wrongSha)).toThrow(PlenaryError);
      try { decodeAstBlob(bytes, wrongSha); } catch (e) { expect(e.code).toBe("hash-mismatch"); }
    } finally {
      client.close();
    }
  });

  test("upsertArtboard, nodeId comment anchor, patchArtboardNodes preserving humanEditedProps/lockedByUser/comments, and version-conflict", async () => {
    const client = createPlenaryClient({ url: baseUrl, token: OWNER_TOKEN, apiToken });
    const mockRunner = async ctx => makeFakePng(ctx.width, ctx.height);
    try {
      const initialBoard = await client.readBoard({ board: boardId });
      const initialCount = initialBoard.elements.length;

      // Invalid AST leaves board unchanged
      await expect(
        client.upsertArtboard({
          board: boardId,
          ast: { schema: "ui-ast-v1", rootId: "missing", width: 100, height: 100, components: {}, nodes: {} },
          rasterizerOptions: { runner: mockRunner },
        }),
      ).rejects.toMatchObject({ code: "bad-request" });

      // Failed render leaves board unchanged
      await expect(
        client.upsertArtboard({
          board: boardId,
          ast: makeSampleAst(),
          rasterizerOptions: {
            runner: async () => {
              throw new PlenaryError("no browser", { code: "chromium-not-found" });
            },
          },
        }),
      ).rejects.toMatchObject({ code: "chromium-not-found" });

      const afterFailures = await client.readBoard({ board: boardId });
      expect(afterFailures.elements.length).toBe(initialCount);

      // Create artboard
      const ast1 = makeSampleAst();
      const created = await client.upsertArtboard({
        board: boardId,
        id: "ab-checkout",
        x: 100,
        y: 80,
        width: 480,
        height: 320,
        title: "Checkout v1",
        ast: ast1,
        rasterizerOptions: { runner: mockRunner },
      });
      expect(created.id).toBe("ab-checkout");
      expect(created.action).toBe("created");
      expect(created.rev).toBe(1);
      expect(created.astSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(created.fileId).toMatch(/^[0-9a-f]{40}$/);

      // Reject nodeId without element or on notes stream or on reply
      await expect(client.addComment({ board: boardId, text: "bad", nodeId: "cta_btn" }))
        .rejects.toMatchObject({ code: "bad-request" });
      await expect(client.addComment({ board: boardId, text: "bad", element: "ab-checkout", stream: "notes", nodeId: "cta_btn" }))
        .rejects.toMatchObject({ code: "bad-request" });

      // Anchor a comment to sub-node `cta_btn` on `ab-checkout`
      const comment = await client.addComment({
        board: boardId,
        text: "Make CTA greener",
        element: "ab-checkout",
        nodeId: "cta_btn",
        x: 120,
        y: 260,
      });
      await expect(client.addComment({ board: boardId, text: "bad reply", thread: comment.thread, nodeId: "cta_btn" }))
        .rejects.toMatchObject({ code: "bad-request" });

      // Patch artboard nodes:
      // - Attempt to overwrite humanEditedProps (`heading.text`) -> MUST BE PRESERVED!
      // - Attempt to overwrite lockedByUser (`locked_note.text`) -> MUST BE PRESERVED!
      // - Update unlocked `cta_btn.text` and style -> MUST APPLY!
      // - Switch component instance variant `status_inst.variant = "success"` -> MUST APPLY!
      const patched = await client.patchArtboardNodes({
        board: boardId,
        artboardId: "ab-checkout",
        patch: {
          nodes: {
            heading: { text: "AI Overwrite Attempt" },
            locked_note: { text: "AI Unlock Attempt", provenance: { lockedByUser: false } },
            cta_btn: { text: "Complete Order", style: { fill: "#16a34a" } },
            status_inst: { variant: "success" },
          },
        },
        author: "claude-design-agent",
        rasterizerOptions: { runner: mockRunner },
      });

      expect(patched.id).toBe("ab-checkout");
      expect(patched.rev).toBe(2);
      expect(patched.astSha256).not.toBe(created.astSha256);

      // Verify merged AST preserved humanEditedProps and lockedByUser even with a custom author name,
      // while applying allowed changes and recording provenance.peer
      const { ast: mergedAst } = await client.downloadAstBlob({ board: boardId, astSha256: patched.astSha256 });
      expect(mergedAst.nodes.heading.text).toBe("Checkout Summary");
      expect(mergedAst.nodes.locked_note.text).toBe("Legal disclaimer locked by user");
      expect(mergedAst.nodes.locked_note.provenance.lockedByUser).toBe(true);
      expect(mergedAst.nodes.cta_btn.text).toBe("Complete Order");
      expect(mergedAst.nodes.cta_btn.style.fill).toBe("#16a34a");
      expect(mergedAst.nodes.cta_btn.provenance.peer).toBe("claude-design-agent");
      expect(mergedAst.nodes.status_inst.variant).toBe("success");

      // Verify comment anchor survived with nodeId intact
      const listed = await client.listComments({ board: boardId });
      const anchored = listed.threads.find(t => t.id === comment.thread);
      expect(anchored).toBeDefined();
      expect(anchored.anchor.element).toBe("ab-checkout");
      expect(anchored.anchor.nodeId).toBe("cta_btn");
      expect(anchored.nodeId).toBe("cta_btn");
      expect(anchored.detached).toBe(false);

      // Verify stale baseRev fails with version-conflict without overwriting
      await expect(
        client.patchArtboardNodes({
          board: boardId,
          artboardId: "ab-checkout",
          baseRev: 1,
          patch: { nodes: { cta_btn: { text: "Stale" } } },
          rasterizerOptions: { runner: mockRunner },
        }),
      ).rejects.toMatchObject({ code: "version-conflict" });

      // Update existing id via upsertArtboard keeps id, increments rev, preserves comments
      const updated = await client.upsertArtboard({
        board: boardId,
        id: "ab-checkout",
        title: "Checkout v3",
        ast: mergedAst,
        rasterizerOptions: { runner: mockRunner },
      });
      expect(updated.id).toBe("ab-checkout");
      expect(updated.action).toBe("updated");
      expect(updated.rev).toBe(3);

      const listedAfterUpsert = await client.listComments({ board: boardId });
      const stillAnchored = listedAfterUpsert.threads.find(t => t.id === comment.thread);
      expect(stillAnchored?.anchor?.nodeId).toBe("cta_btn");
      expect(stillAnchored?.detached).toBe(false);
    } finally {
      client.close();
    }
  });

  test("manageTokens, lintDesign (ui-mock/diagram/auto), exportArtboardCode (react-tailwind & html-css), and invalid inputs", async () => {
    const client = createPlenaryClient({ url: baseUrl, token: OWNER_TOKEN });
    try {
      // Invalid action / mode / format -> bad-request
      await expect(client.manageTokens({ board: boardId, action: "delete" })).rejects.toMatchObject({ code: "bad-request" });
      await expect(client.lintDesign({ board: boardId, mode: "invalid-mode" })).rejects.toMatchObject({ code: "bad-request" });
      await expect(client.exportArtboardCode({ board: boardId, artboardId: "ab-checkout", format: "svelte" })).rejects.toMatchObject({ code: "bad-request" });

      // Invalid tokens rejected without writing
      await expect(client.manageTokens({
        board: boardId,
        action: "set",
        tokens: /** @type {any} */ ({ designMd: 12345 }),
      })).rejects.toMatchObject({ code: "bad-request" });

      // Set then get tokens + designMd (including ordinary shadow tokens)
      const setRes = await client.manageTokens({
        board: boardId,
        action: "set",
        tokens: {
          "--brand-primary": "#0ea5e9",
          spacing: { md: "16px" },
          shadows: { card: "0 4px 12px rgba(0, 0, 0, 0.15)" },
        },
        designMd: "# Plenary Design System\nUse clean contrast.",
      });
      expect(setRes.action).toBe("set");
      expect(setRes.designMd).toContain("Plenary Design System");

      // Setting only designMd must preserve all existing tokens
      const mdOnlyRes = await client.manageTokens({
        board: boardId,
        action: "set",
        designMd: "# Plenary Design System v2\nPreserve existing tokens.",
      });
      expect(mdOnlyRes.tokens["--brand-primary"]).toBe("#0ea5e9");
      expect(mdOnlyRes.tokens.shadows.card).toBe("0 4px 12px rgba(0, 0, 0, 0.15)");
      expect(mdOnlyRes.designMd).toContain("Plenary Design System v2");

      const getRes = await client.manageTokens({ board: boardId, action: "get" });
      expect(getRes.action).toBe("get");
      expect(getRes.tokens["--brand-primary"]).toBe("#0ea5e9");
      expect(getRes.tokens.shadows.card).toBe("0 4px 12px rgba(0, 0, 0, 0.15)");
      expect(getRes.designMd).toContain("Plenary Design System v2");

      // lint_design in ui-mock mode
      const lintUi = await client.lintDesign({ board: boardId, mode: "ui-mock", minOverlapPx: 4, maxClashes: 50 });
      expect(lintUi.board).toBe(boardId);
      expect(lintUi.mode).toBe("ui-mock");
      expect(typeof lintUi.ok).toBe("boolean");

      // export_artboard_code in both formats
      const reactOut = await client.exportArtboardCode({
        board: boardId,
        artboardId: "ab-checkout",
        format: "react-tailwind",
        componentName: "CheckoutCard",
      });
      expect(reactOut.format).toBe("react-tailwind");
      expect(reactOut.componentName).toBe("CheckoutCard");
      expect(reactOut.jsx).toContain("Checkout Summary");
      expect(reactOut.jsx).toContain("Complete Order");

      const htmlOut = await client.exportArtboardCode({
        board: boardId,
        artboardId: "ab-checkout",
        format: "html-css",
        title: "Checkout Preview",
      });
      expect(htmlOut.format).toBe("html-css");
      expect(htmlOut.document).toContain("<!DOCTYPE html>");
      expect(htmlOut.html).toContain("Checkout Summary");
      expect(htmlOut.css).toContain("--brand-primary: #0ea5e9");
    } finally {
      client.close();
    }
  });

  test("AI run journal: recordAiRun succeeds + rollbackAiRun restores prior board state, and recording failure preserves committed write", async () => {
    // 1. With valid apiToken: applyBoardTransaction with recordAiRun: true -> rollbackAiRun reverts it
    const clientWithKey = createPlenaryClient({ url: baseUrl, token: OWNER_TOKEN, apiToken });
    try {
      const txRes = await clientWithKey.applyBoardTransaction({
        board: boardId,
        add: [{ id: "ai-tx-box", type: "rectangle", x: 600, y: 100, width: 120, height: 60 }],
        recordAiRun: true,
        summary: "Add temporary box",
      });
      expect(txRes.addedIds).toEqual(["ai-tx-box"]);
      expect(txRes.aiRunRecorded).toBe(true);
      expect(typeof txRes.aiRunId).toBe("string");

      const beforeRevert = await clientWithKey.readBoard({ board: boardId });
      expect(beforeRevert.elements.some(e => e.id === "ai-tx-box")).toBe(true);

      const revRes = await clientWithKey.rollbackAiRun({ board: boardId, runId: txRes.aiRunId });
      expect(revRes.reverted).toBe(true);
      expect(revRes.runId).toBe(txRes.aiRunId);

      // Wait briefly for room to apply inverse op and confirm element is gone
      let stillPresent = true;
      for (let i = 0; i < 20; i++) {
        const afterRevert = await clientWithKey.readBoard({ board: boardId });
        if (!afterRevert.elements.some(e => e.id === "ai-tx-box")) {
          stillPresent = false;
          break;
        }
        await new Promise(r => setTimeout(r, 50));
      }
      expect(stillPresent).toBe(false);
    } finally {
      clientWithKey.close();
    }

    // The owner dev token also authorizes journaling. Override only the journal
    // credential so the board write succeeds and recording fails explicitly.
    const clientBadKey = createPlenaryClient({ url: baseUrl, token: OWNER_TOKEN, apiToken: "invalid-journal-token" });
    try {
      const txRes = await clientBadKey.applyBoardTransaction({
        board: boardId,
        add: [{ id: "ai-tx-unrecorded", type: "rectangle", x: 750, y: 100, width: 100, height: 50 }],
        recordAiRun: true,
        summary: "Should fail journal recording only",
      });
      expect(txRes.addedIds).toEqual(["ai-tx-unrecorded"]);
      expect(txRes.aiRunRecorded).toBe(false);
      expect(txRes.aiRunId).toBeNull();
      expect(txRes.aiRunError).toBeDefined();
      expect(txRes.aiRunError.status).toBe(401);

      const boardAfter = await clientBadKey.readBoard({ board: boardId });
      expect(boardAfter.elements.some(e => e.id === "ai-tx-unrecorded")).toBe(true);
    } finally {
      clientBadKey.close();
    }
  });

  test("README.md and site/index.html match TOOLS.length (43) and USAGE (46) and document new tools & Chromium", () => {
    expect(SERVER_INFO.version).toBe("0.4.0");
    expect(TOOLS.length).toBe(43);

    const cmdSection = USAGE.split("Commands:\n")[1]?.split("\n\n")[0] ?? "";
    const usageCmdCount = cmdSection.split("\n")
      .filter(l => /^  [a-z][a-z0-9-]+(?:\s|$)/.test(l))
      .length;
    expect(usageCmdCount).toBe(46);

    const readme = readFileSync(README_PATH, "utf8");
    expect(readme).toContain(`${TOOLS.length}-tool JSON-RPC 2.0 stdio MCP server`);
    expect(readme).toContain(`${usageCmdCount}-command Agent CLI`);
    expect(readme).toContain("PLENARY_CHROMIUM_BIN");
    expect(readme).toContain("Chromium");
    for (const toolName of [
      "upsert_artboard",
      "patch_artboard_nodes",
      "render_frame_preview",
      "manage_tokens",
      "lint_design",
      "rollback_ai_run",
      "export_artboard_code",
    ]) {
      expect(readme).toContain(toolName);
    }

    const site = readFileSync(SITE_PATH, "utf8");
    expect(site).toContain(`${usageCmdCount}-command CLI`);
    expect(site).toContain(`${TOOLS.length}-tool MCP server`);
    expect(site).toContain(`all ${TOOLS.length} tools`);
    expect(site).toContain(`${TOOLS.length} tools with 1-click browser SSO`);

    // CLI kebab + snake aliases for all 7 new commands
    for (const [kebab, snake] of [
      ["upsert-artboard", "upsert_artboard"],
      ["patch-artboard-nodes", "patch_artboard_nodes"],
      ["render-frame-preview", "render_frame_preview"],
      ["manage-tokens", "manage_tokens"],
      ["lint-design", "lint_design"],
      ["rollback-ai-run", "rollback_ai_run"],
      ["export-artboard-code", "export_artboard_code"],
    ]) {
      expect(parseCliArgs([kebab, "--board", "b1"]).command).toBe(snake);
      expect(parseCliArgs([snake, "--board", "b1"]).command).toBe(snake);
    }
  });

  test("MCP handler returns image + metadata blocks for render_frame_preview and single text block for other tools", async () => {
    const fakeClient = {
      renderFramePreview: async () => ({
        board: "b1",
        targetType: "artboard",
        artboardId: "ab1",
        mimeType: "image/png",
        width: 320,
        height: 200,
        bytes: TINY_PNG.byteLength,
        data: Buffer.from(TINY_PNG).toString("base64"),
      }),
      lintDesign: async () => ({ board: "b1", mode: "ui-mock", ok: true, clashes: [] }),
    };
    const handle = createMcpHandler({ clientFactory: () => fakeClient });
    const imgResp = await handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "render_frame_preview", arguments: { board: "b1", artboardId: "ab1" } },
    });
    expect(imgResp.result.content.length).toBe(2);
    expect(imgResp.result.content[0]).toEqual({
      type: "image",
      data: Buffer.from(TINY_PNG).toString("base64"),
      mimeType: "image/png",
    });
    expect(imgResp.result.content[1].type).toBe("text");
    const meta = JSON.parse(imgResp.result.content[1].text);
    expect(meta.width).toBe(320);
    expect(meta.height).toBe(200);
    expect(meta.data).toBeUndefined();

    const lintResp = await handle({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "lint_design", arguments: { board: "b1", mode: "ui-mock" } },
    });
    expect(lintResp.result.content.length).toBe(1);
    expect(lintResp.result.content[0].type).toBe("text");
  });

  test("spawned plenary-mcp.js stdio subprocess executes v4 artboard tools end-to-end", async () => {
    const mcp = spawn(process.execPath, [MCP_SCRIPT], {
      env: { ...process.env, PLENARY_URL: baseUrl, PLENARY_TOKEN: OWNER_TOKEN, PLENARY_API_TOKEN: apiToken },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buf = "";
    /** @type {any[]} */
    const queue = [];
    /** @type {Array<(v: any) => void>} */
    const waiters = [];

    mcp.stdout.on("data", chunk => {
      buf += String(chunk);
      for (;;) {
        const nl = buf.indexOf("\n");
        if (nl < 0) break;
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const parsed = JSON.parse(line);
        if (waiters.length > 0) waiters.shift()(parsed);
        else queue.push(parsed);
      }
    });

    const nextMsg = () => queue.length > 0
      ? Promise.resolve(queue.shift())
      : new Promise(r => waiters.push(r));
    const send = obj => mcp.stdin.write(JSON.stringify(obj) + "\n");

    try {
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MCP_PROTOCOL_VERSION, clientInfo: { name: "test", version: "1.0" }, capabilities: {} } });
      const init = await nextMsg();
      expect(init.result.serverInfo.version).toBe("0.4.0");

      send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      const list = await nextMsg();
      expect(list.result.tools.length).toBe(43);

      send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "export_artboard_code", arguments: { board: boardId, artboardId: "ab-checkout", format: "html-css" } } });
      const exp = await nextMsg();
      expect(exp.result.isError).toBeUndefined();
      const parsedExp = JSON.parse(exp.result.content[0].text);
      expect(parsedExp.html).toContain("Checkout Summary");

      send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "lint_design", arguments: { board: boardId, mode: "ui-mock" } } });
      const lint = await nextMsg();
      expect(lint.result.isError).toBeUndefined();
      expect(JSON.parse(lint.result.content[0].text).mode).toBe("ui-mock");
    } finally {
      mcp.stdin.end();
      await new Promise(r => mcp.on("close", r));
    }
  });

  test("spawned plenary-cli.js subprocess runs v4 commands with --file inputs and proper exit codes (0, 2, 1)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "plenary-cli-v4-"));
    const runSubprocess = (args) => new Promise((resolve) => {
      const proc = spawn(process.execPath, [CLI_SCRIPT, ...args], {
        env: { ...process.env, PLENARY_URL: baseUrl, PLENARY_TOKEN: OWNER_TOKEN, PLENARY_API_TOKEN: apiToken },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      proc.stdout.on("data", c => { stdout += String(c); });
      proc.stderr.on("data", c => { stderr += String(c); });
      proc.on("close", code => resolve({ code, stdout, stderr }));
    });

    try {
      const tokensFile = join(tmp, "tokens.json");
      const designMdFile = join(tmp, "DESIGN.md");
      writeFileSync(tokensFile, JSON.stringify({ "--cli-token": "#22c55e" }));
      writeFileSync(designMdFile, "# CLI Design Notes\nCrisp typography.");

      const setRes = await runSubprocess([
        "manage-tokens", "--board", boardId, "--action", "set",
        "--file", tokensFile, "--design-md-file", designMdFile,
      ]);
      expect(setRes.code).toBe(0);
      expect(JSON.parse(setRes.stdout).tokens["--cli-token"]).toBe("#22c55e");

      const expRes = await runSubprocess([
        "export_artboard_code", "--board", boardId, "--artboard-id", "ab-checkout", "--format", "react-tailwind",
      ]);
      expect(expRes.code).toBe(0);
      expect(JSON.parse(expRes.stdout).jsx).toContain("Checkout Summary");

      // Exit code 2 for usage error
      const usageErr = await runSubprocess(["rollback-ai-run", "--board", boardId]);
      expect(usageErr.code).toBe(2);

      // Exit code 1 for runtime error (unknown format)
      const runtimeErr = await runSubprocess(["lint-design", "--board", boardId, "--mode", "nope"]);
      expect(runtimeErr.code).toBe(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

/** A stand-in for Chromium: logs start/end, waits, and writes a PNG to --screenshot. */
function makeStub(dir, { body = "", seconds = 0.3, exit = 0 } = {}) {
  const png = join(dir, "out.png");
  writeFileSync(png, TINY_PNG);
  const bin = join(dir, `stub-${Math.random().toString(36).slice(2)}.sh`);
  writeFileSync(bin, `#!/bin/sh
${body}
echo start >> "${dir}/log"
for a in "$@"; do case "$a" in --screenshot=*) out="\${a#--screenshot=}";; esac; done
echo "$out" >> "${dir}/outputs"
sleep ${seconds}
cp "${png}" "$out"
echo end >> "${dir}/log"
exit ${exit}
`);
  chmodSync(bin, 0o755);
  return bin;
}

describe("Slice A & B: patch parity, schema lists, blob checks, poster scale, Chromium limits and snap", () => {
  const PAGE = buildAirgappedHtml({ bodyHtml: "<p>stub</p>", width: 100, height: 100 });

  function peakOf(dir) {
    let now = 0, peak = 0;
    for (const line of readFileSync(join(dir, "log"), "utf8").trim().split("\n")) {
      now += line === "start" ? 1 : -1;
      peak = Math.max(peak, now);
    }
    return peak;
  }
  async function withDir(fn) {
    const dir = mkdtempSync(join(tmpdir(), "plenary-stub-"));
    try { return await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  test("client patch merging gives the same result as core mergePatchObject", () => {
    const side = { width: 1, style: "solid", color: "#000000" };
    const gradient = { type: "linear-gradient", angle: "90deg", stops: [{ color: "#fff" }, { color: "#000" }] };
    /** @type {Array<[any, any]>} */
    const cases = [
      [{ link: { href: "https://a.example", label: "A" } }, { link: { href: "https://b.example" } }],
      [{ style: { fill: gradient, background: gradient } }, { style: { fill: { type: "linear-gradient", stops: [{ color: "red" }] }, background: "#fff" } }],
      [{ layout: { width: { mode: "fixed", value: 10 }, height: { mode: "fill" } } }, { layout: { width: { mode: "hug" }, height: { mode: "fixed", value: 4 } } }],
      [{ style: { border: side } }, { style: { border: { top: side } } }],
      [{ style: { border: { top: side, left: side } } }, { style: { border: side } }],
      [{ style: { border: side } }, { style: { border: { width: 3 } } }],
      [{ style: { border: { top: side } } }, { style: { border: { left: side, top: { width: 4 } } } }],
      [{ style: { typography: { size: 12, weight: 400 }, shadows: [{ x: 1, y: 1, color: "red" }] } }, { style: { typography: { weight: 700 }, shadows: [] } }],
      [{ layout: { padding: { top: 1, left: 2 } }, props: { a: { b: 1 } } }, { layout: { padding: { top: 5 } }, props: { a: { c: 2 } }, text: "new" }],
    ];
    for (const [base, patch] of cases) {
      const mine = structuredClone(base);
      deepMergePatchObject(mine, patch);
      expect(mine).toEqual(mergePatchObject(structuredClone(base), structuredClone(patch)));
    }
  });

  test("layout and style key lists match packages/core/ui-ast-validate.js", () => {
    const source = readFileSync(join(REPO_ROOT, "packages/core/ui-ast-validate.js"), "utf8");
    const keysOf = name => {
      const body = new RegExp(`const ${name} = new Set\\(\\[([^\\]]*)\\]`).exec(source)?.[1] ?? "";
      return [...body.matchAll(/"([^"]+)"/g)].map(m => m[1]).sort();
    };
    expect(keysOf("ALLOWED_LAYOUT_KEYS").length).toBeGreaterThan(0);
    expect([...UI_AST_LAYOUT_KEYS].sort()).toEqual(keysOf("ALLOWED_LAYOUT_KEYS"));
    expect([...UI_AST_STYLE_KEYS].sort()).toEqual(keysOf("ALLOWED_STYLE_KEYS"));
  });

  test("decodeAstBlob rejects a correctly hashed blob whose document is invalid with bad-ast", () => {
    const bytes = new Uint8Array(Buffer.from(`PLAST1\0${JSON.stringify({ schema: "ui-ast-v1", rootId: "nope", width: 1, height: 1, components: {}, nodes: {} })}`));
    const sha = createHash("sha256").update(bytes).digest("hex");
    let caught;
    try { decodeAstBlob(bytes, sha); } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(PlenaryError);
    expect(caught.code).toBe("bad-ast");
    expect(caught.details.errors.length).toBeGreaterThan(0);
  });

  test("artboard tools describe every node type, sizing, style shapes and named icons", () => {
    for (const name of ["upsert_artboard", "patch_artboard_nodes"]) {
      const tool = TOOLS.find(t => t.name === name);
      const schema = JSON.stringify(tool.inputSchema);
      for (const type of NODE_TYPES) {
        expect(tool.description).toContain(type);
        expect(schema).toContain(`"${type}"`);
      }
      expect(tool.description).toContain('"hug" | "fill" | number | CssLength');
      for (const word of ["typography", "border", "shadows", "props.name", "Lucide"]) expect(tool.description).toContain(word);
      for (const word of ["fontFamily", "letterSpacing", "dashed", "blur", "layout-grid"]) expect(schema).toContain(word);
    }
    expect(NODE_TYPES.length).toBe(17);
  });

  test("posterScaleFor is 2, lowered to fit the side limit and pixel budget, never below 1", () => {
    expect(posterScaleFor(480, 320)).toBe(2);
    for (const [w, h] of [[5000, 400], [3000, 3000], [2600, 2000], [4095, 1]]) {
      const s = posterScaleFor(w, h);
      expect(s).toBeGreaterThanOrEqual(1);
      expect(s).toBeLessThanOrEqual(2);
      expect(Math.max(w, h) * s).toBeLessThanOrEqual(MAX_RASTER_DIMENSION);
      expect(w * h * s * s).toBeLessThanOrEqual(MAX_POSTER_PIXELS);
    }
    expect(posterScaleFor(5000, 400)).toBeCloseTo(1.63, 2);
    // Over the pixel budget at 1x already: the floor of 1 wins.
    expect(6000 * 6000).toBeGreaterThan(MAX_POSTER_PIXELS);
    expect(posterScaleFor(6000, 6000)).toBe(1);
    expect(posterScaleFor(8192, 8192)).toBe(1);
  });

  test("mimeType and format come from the bytes, whatever format was asked for", async () => {
    const png = await rasterizeHtml({ html: PAGE, width: 10, height: 10, format: "webp", runner: async () => makeFakePng(10, 10) });
    expect([png.format, png.mimeType]).toEqual(["png", "image/png"]);
    const webp = await rasterizeHtml({ html: PAGE, width: 10, height: 10, format: "png", runner: async () => makeFakeWebpVp8x(10, 10) });
    expect([webp.format, webp.mimeType]).toEqual(["webp", "image/webp"]);
  });

  test("at most PLENARY_RASTER_CONCURRENCY Chromium processes run at once (default 2)", async () => {
    for (const [value, peak] of [[undefined, 2], ["1", 1], ["3", 3]]) {
      await withDir(async dir => {
        const binary = makeStub(dir);
        const env = { ...process.env, PLENARY_RASTER_CONCURRENCY: value };
        await Promise.all(Array.from({ length: 5 }, () => rasterizeHtml({ html: PAGE, width: 100, height: 100, binary, env })));
        expect(peakOf(dir)).toBe(peak);
      });
    }
  }, 20_000);

  test("PLENARY_RASTER_CONCURRENCY must be a positive integer", async () => {
    await withDir(async dir => {
      const binary = makeStub(dir);
      for (const value of ["0", "-1", "1.5", "two"]) {
        await expect(rasterizeHtml({ html: PAGE, width: 100, height: 100, binary, env: { PLENARY_RASTER_CONCURRENCY: value } }))
          .rejects.toThrow("PLENARY_RASTER_CONCURRENCY must be a positive integer");
      }
      expect(existsSync(join(dir, "log"))).toBe(false);
    });
  });

  test("a queued render can be aborted, and failed, timed-out and aborted renders give their slot back", async () => {
    await withDir(async dir => {
      const env = { ...process.env, PLENARY_RASTER_CONCURRENCY: "1" };
      const run = opts => rasterizeHtml({ html: PAGE, width: 100, height: 100, env, ...opts });
      const ok = makeStub(dir);
      const slow = makeStub(dir, { body: "exec sleep 30" });

      // Aborted while waiting: it never starts, and the one behind it still runs.
      const ac = new AbortController();
      const first = run({ binary: ok });
      const waiting = run({ binary: ok, signal: ac.signal });
      const behind = run({ binary: ok });
      waiting.catch(() => {});
      ac.abort();
      await expect(waiting).rejects.toMatchObject({ code: "cancelled" });
      await Promise.all([first, behind]);
      expect(readFileSync(join(dir, "log"), "utf8").match(/start/g)?.length).toBe(2);

      await expect(run({ binary: makeStub(dir, { exit: 3, seconds: 0 }) })).rejects.toMatchObject({ code: "rasterizer-error" });
      await expect(run({ binary: join(dir, "missing") })).rejects.toMatchObject({ code: "rasterizer-error" });
      await expect(run({ binary: slow, timeoutMs: 100 })).rejects.toMatchObject({ code: "timeout" });
      const running = new AbortController();
      setTimeout(() => running.abort(), 100);
      await expect(run({ binary: slow, signal: running.signal })).rejects.toMatchObject({ code: "cancelled" });
      expect((await run({ binary: ok })).format).toBe("png");

      // Every temporary folder is gone.
      for (const out of readFileSync(join(dir, "outputs"), "utf8").trim().split("\n")) expect(existsSync(join(out, ".."))).toBe(false);
    });
  }, 20_000);

  test("snap Chromium gets its temporary folder in $HOME/snap/chromium/common, others keep the usual one", async () => {
    await withDir(async dir => {
      const env = { ...process.env, HOME: dir };
      const common = join(dir, "snap/chromium/common");
      const plain = makeStub(dir, { seconds: 0 });
      const commented = makeStub(dir, { seconds: 0, body: "# not /snap/bin/chromium" });
      const wrapper = makeStub(dir, { seconds: 0, body: 'if [ -n "$NEVER_SET" ]; then exec /snap/bin/chromium "$@"; fi' });
      const failing = makeStub(dir, { seconds: 0, exit: 1, body: 'if [ -n "$NEVER_SET" ]; then exec /snap/bin/chromium "$@"; fi' });
      const link = join(dir, "chromium-link");
      symlinkSync("/snap/bin/chromium", link);

      expect(rasterTempRoot({ binary: "/snap/bin/chromium", env })).toBe(common);
      expect(rasterTempRoot({ binary: link, env })).toBe(common);
      expect(rasterTempRoot({ binary: wrapper, env })).toBe(common);
      for (const binary of [plain, commented, "/usr/bin/google-chrome-that-is-not-there"]) {
        expect(rasterTempRoot({ binary, env })).toBe(tmpdir());
      }
      expect(() => rasterTempRoot({ binary: "/snap/bin/chromium", env: {} })).toThrow("HOME must be set");

      // The real runner puts its files there, and cleans up after success and failure.
      await rasterizeHtml({ html: PAGE, width: 100, height: 100, binary: wrapper, env });
      await expect(rasterizeHtml({ html: PAGE, width: 100, height: 100, binary: failing, env })).rejects.toMatchObject({ code: "rasterizer-error" });
      const outputs = readFileSync(join(dir, "outputs"), "utf8").trim().split("\n");
      expect(outputs.length).toBe(2);
      for (const out of outputs) expect(out.startsWith(`${common}/plenary-raster-`)).toBe(true);
      expect(readdirSync(common)).toEqual([]);
    });
  });
});

// =============================================================================
// New tools, AI-run wiring, concurrent writes, and the real MCP and CLI processes
// =============================================================================

describe("artboard concurrency, AI-run changelog, and new tools against a real server", () => {
  const TOKEN = "dev-ada";
  const runner = async ctx => makeFakePng(ctx.width, ctx.height);
  const rasterizerOptions = { runner };
  const posterBase64 = Buffer.from(TINY_PNG).toString("base64");
  /** @type {any} */
  let app;
  let dataDir = "";
  let url = "";
  let board = "";
  let tenant = "";
  /** @type {any[]} */
  const clients = [];

  /** A Chromium stand-in for the spawned processes, and how often they ran it. */
  let chromium = "";
  const renders = () => readFileSync(join(dataDir, "log"), "utf8").match(/end/g)?.length ?? 0;

  const mint = async () => (await app.registry.createApiToken({ tenant, user: "dev:ada", scopes: ["*"] })).token;
  const connect = async (opts = {}) => {
    const client = createPlenaryClient({ url, token: TOKEN, apiToken: await mint(), ...opts });
    clients.push(client);
    return client;
  };
  /** A client that keeps its board session open. The server allows a user two of those on a board. */
  const connectPooled = () => connect({ idleMs: 60_000 });
  const textPatch = (id, text) => ({ addNodes: [{ id, type: "text", parentId: "root", orderKey: "a5", text }] });
  const threadTexts = async (client, thread) =>
    (await client.readBoard({ board })).comments.find(c => c.id === thread).comments.map(c => c.text);
  const errorOf = promise => promise.then(() => { throw new Error("expected a rejection"); }, e => e);

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "plenary-v4-tools-"));
    chromium = makeStub(dataDir, { seconds: 0 });
    app = await start({
      PLENARY_DATA_DIR: dataDir,
      PORT: "0",
      LOG_LEVEL: "error",
      COOKIE_KEY: "k".repeat(40),
      PLENARY_DEV_TOKENS: JSON.stringify({ [TOKEN]: { name: "ada", role: "owner" } }),
    });
    url = app.server.url;
    ({ tenant } = await app.registry.board(app.devBoard));
    await app.registry.addTenantAdmin(tenant, "dev:ada");
  });

  // Uploads are limited per user and board.
  beforeEach(async () => {
    board = (await (await connect()).createBoard({ title: "Artboard tools" })).board.id;
    rmSync(join(dataDir, "log"), { force: true });
  });

  afterAll(async () => {
    for (const c of clients) c.close();
    try { await app?.stop?.(); } catch { /* ignore */ }
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  /** Make both clients' writes leave together, each before it has seen the other's. */
  function meetBeforePublish(a, b) {
    let waiting = [];
    for (const c of [a, b]) {
      const upload = c.uploadBlob;
      c.uploadBlob = async opts => {
        const res = await upload(opts);
        await new Promise(resolve => {
          waiting.push(resolve);
          if (waiting.length === 2) { for (const go of waiting) go(undefined); waiting = []; }
        });
        return res;
      };
    }
  }

  test("two independent clients: a tie has one winner, and the loser gets version-conflict, no AI run and no reply", async () => {
    const [a, b] = [await connectPooled(), await connectPooled()];
    const reader = a;
    await reader.upsertArtboard({ board, id: "race-two", ast: makeSampleAst(), rasterizerOptions });
    const th = await reader.addComment({ board, text: "please change it", x: 0, y: 0 });
    const runsBefore = (await reader.listAiRuns({ board, limit: 1000 })).runs.length;
    meetBeforePublish(a, b);

    const won = [];
    for (let round = 0; round < 4; round++) {
      const ids = [`a${round}`, `b${round}`];
      const results = await Promise.allSettled([a, b].map((c, i) => c.patchArtboardNodes({
        board, artboardId: "race-two", patch: textPatch(ids[i], ids[i]), rasterizerOptions, replyToThreadId: th.thread, summary: ids[i],
      })));
      const ok = results.flatMap((r, i) => (r.status === "fulfilled" ? [ids[i]] : []));
      expect(ok.length).toBe(1);
      for (const r of results) if (r.status === "rejected") expect(r.reason.code).toBe("version-conflict");
      won.push(...ok);
    }

    const { ast, rev } = await reader.readArtboard({ board, artboardId: "race-two" });
    expect(rev).toBe(5);
    const added = Object.keys(ast.nodes).filter(id => /^[ab]\d$/.test(id)).sort();
    expect(added).toEqual([...won].sort());
    // Both clients show what the room kept, the loser included; so does one that connects now.
    expect((await b.readArtboard({ board, artboardId: "race-two" })).ast).toEqual(ast);
    b.close();
    for (const c of [a, await connect()]) expect((await c.readArtboard({ board, artboardId: "race-two" })).ast).toEqual(ast);
    expect((await reader.listAiRuns({ board, limit: 1000 })).runs.length).toBe(runsBefore + 4);
    const texts = (await threadTexts(reader, th.thread)).slice(1);
    expect(texts.map(t => parseChangelog({ text: t }).text)).toEqual(won);
  });

  test("two independent clients: upserts of one artboard that tie have one winner", async () => {
    const [a, b] = [await connectPooled(), await connectPooled()];
    await a.upsertArtboard({ board, id: "race-upsert", ast: makeSampleAst(), rasterizerOptions });
    meetBeforePublish(a, b);
    const results = await Promise.allSettled([a, b].map((c, i) => c.upsertArtboard({
      board, id: "race-upsert", ast: makeSampleAst({ headingText: `from ${i}` }), rasterizerOptions,
    })));
    expect(results.filter(r => r.status === "fulfilled").length).toBe(1);
    const winner = results.findIndex(r => r.status === "fulfilled");
    expect(/** @type {any} */ (results[1 - winner]).reason.code).toBe("version-conflict");
    expect((await a.readArtboard({ board, artboardId: "race-upsert" })).ast.nodes.heading.text).toBe(`from ${winner}`);
  });

  test("two independent clients: transactions that tie on an artboard have one winner, and the error says what else was written", async () => {
    const [a, b] = [await connectPooled(), await connectPooled()];
    await a.upsertArtboard({ board, id: "race-tx", x: 0, y: 0, ast: makeSampleAst(), rasterizerOptions });
    await b.readArtboard({ board, artboardId: "race-tx" });
    const runs = async () => (await a.listAiRuns({ board, limit: 1000 })).runs.length;
    const before = await runs();
    const results = await Promise.allSettled([a, b].map((c, i) => c.applyBoardTransaction({
      board, update: [{ id: "race-tx", x: 100 + i }], add: [{ id: `tx-side-${i}`, type: "rectangle", x: 0, y: 900, width: 5, height: 5 }],
    })));
    const winner = results.findIndex(r => r.status === "fulfilled");
    const loser = /** @type {any} */ (results[1 - winner]);
    expect(loser.status).toBe("rejected");
    expect(loser.reason.code).toBe("version-conflict");
    expect(loser.reason.details).toMatchObject({ writeCommitted: true, committedIds: [`tx-side-${1 - winner}`] });
    expect((await a.readArtboard({ board, artboardId: "race-tx" })).bounds.x).toBe(100 + winner);
    expect(await runs()).toBe(before + 1);
  });

  test("two clients uploading the same bytes at the same moment both succeed", async () => {
    const [a, b] = [await connectPooled(), await connectPooled()];
    for (let i = 0; i < 4; i++) {
      const ast = makeSampleAst({ headingText: `same ${i}` });
      const [one, two] = await Promise.all([a.uploadAstBlob({ board, ast }), b.uploadAstBlob({ board, ast })]);
      expect(two.astSha256).toBe(one.astSha256);
    }
  });

  test("a person's edit that ties with an agent's write wins", async () => {
    const [agent, person] = [await connectPooled(), await connectPooled()];
    await agent.upsertArtboard({ board, id: "race-person", x: 0, y: 0, ast: makeSampleAst(), rasterizerOptions });
    const el = (await person.readBoard({ board })).elements.find(e => e.id === "race-person");
    await person.pool.withSession(board, async s => {
      const live = structuredClone(s.replica.streams.board.get("race-person"));
      const edit = { ...live, x: 777, version: live.version + 1, versionNonce: 5 };
      const agentReplica = agent.pool.getSession(board).replica;
      const local = agentReplica.local;
      /** @type {any} */
      let sent;
      agentReplica.local = function (...args) {
        agentReplica.local = local;
        sent = s.commitOp("board", { elements: [edit] });
        return local.apply(this, args);
      };
      const [outcome] = await Promise.allSettled([agent.patchArtboardNodes({ board, artboardId: "race-person", patch: textPatch("late", "late"), rasterizerOptions })]);
      const personSeq = (await sent).seq;
      if (outcome.status === "rejected") expect(outcome.reason.code).toBe("version-conflict");
      else expect(outcome.value.seq).toBeLessThan(personSeq); // it did land, and the person then replaced it
    });
    agent.close();
    const after = await (await connect()).readArtboard({ board, artboardId: "race-person" });
    expect(after.bounds.x).toBe(777);
    expect(after.rev).toBe(1);
    expect(el.x).toBe(0);
  });

  test("overlapping calls on one pooled session run one at a time and all land", async () => {
    const c = await connectPooled();
    await c.upsertArtboard({ board, id: "race-pool", ast: makeSampleAst(), rasterizerOptions });
    const results = await Promise.all([
      c.patchArtboardNodes({ board, artboardId: "race-pool", patch: textPatch("p1", "one"), rasterizerOptions }),
      c.manageComponents({ board, artboardId: "race-pool", action: "instantiate", componentId: "comp_badge", nodeId: "inst1", rasterizerOptions }),
      c.applyBoardTransaction({ board, update: [{ id: "race-pool", x: 55 }] }),
      c.patchArtboardNodes({ board, artboardId: "race-pool", patch: textPatch("p2", "two"), rasterizerOptions }),
    ]);
    expect(results.every(r => r.aiRunRecorded)).toBe(true);
    const after = await c.readArtboard({ board, artboardId: "race-pool" });
    expect(Object.keys(after.ast.nodes)).toEqual(expect.arrayContaining(["p1", "inst1", "p2"]));
    expect(after.bounds.x).toBe(55);
    expect(after.rev).toBe(4);
  });

  test("overlapping calls on one pooled session: when the first op is rejected, the next builds on the confirmed state", async () => {
    const c = await connectPooled();
    await c.upsertArtboard({ board, id: "race-reject", ast: makeSampleAst(), rasterizerOptions });
    const { replica } = c.pool.getSession(board);
    const local = replica.local;
    replica.local = function (stream, op) {
      replica.local = local;
      const msg = local.call(this, stream, op);
      msg.op.elements[0].fileId = "not-a-blob-id"; // the room refuses this
      return msg;
    };
    const [first, second] = await Promise.allSettled([
      c.patchArtboardNodes({ board, artboardId: "race-reject", patch: textPatch("bad", "refused"), rasterizerOptions }),
      c.patchArtboardNodes({ board, artboardId: "race-reject", patch: textPatch("good", "kept"), rasterizerOptions }),
    ]);
    expect(first.status).toBe("rejected");
    expect(/** @type {any} */ (first).reason.code).toBe("bad-op");
    expect(second.status).toBe("fulfilled");
    const after = await (await connect()).readArtboard({ board, artboardId: "race-reject" });
    expect(after.ast.nodes.good.text).toBe("kept");
    expect(after.ast.nodes.bad).toBeUndefined();
    expect(after.rev).toBe(2);
  });

  test("a held artboard doesn't block another one, and an aborted or failed call gives up its turn", async () => {
    const c = await connectPooled();
    for (const id of ["turn-a", "turn-b"]) await c.upsertArtboard({ board, id, ast: makeSampleAst(), rasterizerOptions });
    const ac = new AbortController();
    let started = () => {};
    const isStarted = new Promise(resolve => { started = () => resolve(undefined); });
    const held = c.patchArtboardNodes({
      board, artboardId: "turn-a", patch: textPatch("h", "held"), signal: ac.signal,
      rasterizerOptions: { runner: ({ signal }) => new Promise((_, reject) => { started(); signal.addEventListener("abort", () => reject(new PlenaryError("stop", { code: "cancelled" }))); }) },
    });
    held.catch(() => {});
    await isStarted;
    const next = c.patchArtboardNodes({ board, artboardId: "turn-a", patch: textPatch("n", "next"), rasterizerOptions });
    await c.patchArtboardNodes({ board, artboardId: "turn-b", patch: textPatch("o", "other"), rasterizerOptions });
    ac.abort();
    await expect(held).rejects.toMatchObject({ code: "cancelled" });
    await next;
    await expect(c.patchArtboardNodes({
      board, artboardId: "turn-a", patch: textPatch("f", "fails"), rasterizerOptions: { runner: async () => { throw new PlenaryError("no", { code: "rasterizer-error" }); } },
    })).rejects.toMatchObject({ code: "rasterizer-error" });
    await c.patchArtboardNodes({ board, artboardId: "turn-a", patch: textPatch("l", "last"), rasterizerOptions });
    const { ast, rev } = await c.readArtboard({ board, artboardId: "turn-a" });
    expect(rev).toBe(3);
    expect([ast.nodes.h, ast.nodes.f]).toEqual([undefined, undefined]);
    expect([ast.nodes.n.text, ast.nodes.l.text]).toEqual(["next", "last"]);
  });

  test("changelog replies end with the run footer, and a rollback restores the elements but keeps the reply", async () => {
    const c = await connect();
    const th = await c.addComment({ board, text: "make it blue", x: 0, y: 0 });
    const made = await c.upsertArtboard({
      board, id: "log-ab", ast: makeSampleAst(), rasterizerOptions, replyToThreadId: th.thread, summary: "Made the artboard",
    });
    expect(made.aiRunRecorded).toBe(true);
    const patched = await c.patchArtboardNodes({
      board, artboardId: "log-ab", patch: { nodes: { cta_btn: { text: "Blue" } } }, rasterizerOptions, replyToThreadId: th.thread, summary: "Made it blue",
    });
    await c.applyBoardTransaction({
      board, add: [{ id: "log-box", type: "rectangle", x: 0, y: 0, width: 10, height: 10 }], replyToThreadId: th.thread, summary: "Added a box",
    });
    const texts = (await threadTexts(c, th.thread)).slice(1);
    expect(texts[0]).toBe(`Made the artboard\n[ai-run:${made.aiRunId}]`);
    expect(texts[1]).toBe(`Made it blue\n[ai-run:${patched.aiRunId}]`);
    expect(parseChangelog({ text: texts[1] })).toEqual({ changelog: true, runId: patched.aiRunId, text: "Made it blue" });
    expect(parseChangelog({ text: texts[2] }).text).toBe("Added a box");

    const { runs } = await c.listAiRuns({ board, limit: 1000 });
    const run = runs.find(r => r.id === patched.aiRunId);
    expect(run.triggerThreadId).toBe(th.thread);

    await c.rollbackAiRun({ board, runId: patched.aiRunId });
    let text = "";
    for (let i = 0; i < 40 && text !== "Pay Now"; i++) {
      ({ ast: { nodes: { cta_btn: { text } } } } = await c.readArtboard({ board, artboardId: "log-ab" }));
      if (text !== "Pay Now") await new Promise(r => setTimeout(r, 50));
    }
    expect(text).toBe("Pay Now");
    expect((await threadTexts(c, th.thread)).slice(1)).toEqual(texts);
  });

  test("recordAiRun: only false opts out; replies alone record nothing and say why; a failed recording still replies, without a footer", async () => {
    const c = await connect();
    const th = await c.addComment({ board, text: "hi", x: 0, y: 0 });
    const off = await c.upsertArtboard({
      board, id: "opt-out", ast: makeSampleAst(), rasterizerOptions, recordAiRun: false, replyToThreadId: th.thread, summary: "quiet",
    });
    expect("aiRunId" in off).toBe(false);

    const replyOnly = await c.applyBoardTransaction({ board, commentReply: [{ thread: th.thread, text: "just talking" }] });
    expect(replyOnly).toMatchObject({ aiRunRecorded: false, aiRunId: null, aiRunError: { code: "nothing-to-revert" } });

    const bad = await connect({ apiToken: "invalid-journal-token" });
    const unrecorded = await bad.patchArtboardNodes({
      board, artboardId: "opt-out", patch: textPatch("u", "u"), rasterizerOptions, replyToThreadId: th.thread, summary: "not recorded",
    });
    expect(unrecorded).toMatchObject({ aiRunRecorded: false, aiRunId: null, aiRunError: { status: 401 }, rev: 2 });
    expect((await threadTexts(c, th.thread)).slice(1)).toEqual(["quiet", "just talking", "not recorded"]);
  });

  test("reply text and thread are checked before any write, and a reply that fails afterwards says what was committed", async () => {
    const c = await connectPooled();
    const th = await c.addComment({ board, text: "hi", x: 0, y: 0 });
    const seq = (await c.readBoard({ board })).seq;
    const long = "x".repeat(9_990); // fits alone, not with the footer
    const box = id => [{ id, type: "rectangle", x: 0, y: 0, width: 5, height: 5 }];
    for (const attempt of [
      () => c.upsertArtboard({ board, id: "never", ast: makeSampleAst(), rasterizerOptions, replyToThreadId: th.thread, summary: long }),
      () => c.applyBoardTransaction({ board, add: box("never"), commentReply: [{ thread: th.thread, text: long }] }),
      () => c.applyBoardTransaction({ board, add: box("never"), replyToThreadId: th.thread, summary: long }),
    ]) expect((await errorOf(attempt())).code).toBe("too-large");
    expect((await errorOf(c.upsertArtboard({ board, id: "never", ast: makeSampleAst(), rasterizerOptions, replyToThreadId: "no-such-thread" }))).code).toBe("not-found");
    expect((await c.readBoard({ board })).seq).toBe(seq);

    const { replica } = c.pool.getSession(board);
    const local = replica.local;
    replica.local = function (stream, op) {
      if (stream === "records") { replica.local = local; throw new Error("reply refused"); }
      return local.call(this, stream, op);
    };
    const err = await errorOf(c.applyBoardTransaction({ board, add: box("landed"), replyToThreadId: th.thread, summary: "landed" }));
    expect(err.message).toContain("committed");
    expect(err.details).toMatchObject({ writeCommitted: true, aiRunRecorded: true, committed: { addedIds: ["landed"] } });
    expect(err.message).toContain(err.details.aiRunId);
    expect((await c.readBoard({ board })).elements.some(e => e.id === "landed")).toBe(true);
  });

  test("invalid UI-AST input returns every error with the allowed types and keys, from the client and over MCP", async () => {
    const c = await connect();
    await c.upsertArtboard({ board, id: "bad-input", ast: makeSampleAst(), rasterizerOptions });
    const broken = makeSampleAst();
    broken.nodes.heading.type = "heading";
    broken.nodes.cta_btn.style.colour = "red";
    const handle = createMcpHandler({ clientFactory: () => c });
    const calls = [
      ["upsert_artboard", { board, ast: broken }],
      ["patch_artboard_nodes", { board, artboardId: "bad-input", patch: { nodes: { heading: { style: { colour: "red" } } } } }],
      ["manage_components", { board, artboardId: "bad-input", action: "upsert_variant", componentId: "comp_badge", variantName: "x", overrides: { nope: {} } }],
    ];
    for (const [name, args] of calls) {
      const res = await handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
      expect(res.result.isError).toBe(true);
      const body = JSON.parse(res.result.content[0].text);
      expect(typeof body.error).toBe("string");
      expect(body.details.errors.length).toBeGreaterThan(0);
      expect(typeof body.details.hint).toBe("string");
      expect(body.details.allowedNodeTypes).toEqual([...NODE_TYPES]);
      expect(body.details.styleKeys).toEqual([...UI_AST_STYLE_KEYS]);
      expect(body.details.layoutKeys).toEqual([...UI_AST_LAYOUT_KEYS]);
    }
    const err = await errorOf(c.upsertArtboard({ board, ast: broken }));
    expect(err.details.errors.length).toBeGreaterThanOrEqual(2);
    expect((await c.readArtboard({ board, artboardId: "bad-input" })).rev).toBe(1);
  });

  test("posters default to 2x, clamp when large, and an explicit scale wins; previews stay 1x", async () => {
    const c = await connect();
    const seen = [];
    const spy = { runner: async ctx => { seen.push(ctx.args.find(a => a.startsWith("--force-device-scale-factor="))?.split("=")[1]); return makeFakePng(ctx.width, ctx.height); } };
    await c.upsertArtboard({ board, id: "scale-ab", ast: makeSampleAst(), rasterizerOptions: spy });
    await c.patchArtboardNodes({ board, artboardId: "scale-ab", patch: textPatch("s", "s"), rasterizerOptions: spy });
    await c.manageComponents({ board, artboardId: "scale-ab", action: "create_from_node", nodeId: "s", name: "S", rasterizerOptions: spy });
    await c.upsertArtboard({ board, id: "scale-big", ast: makeSampleAst({ width: 5000, height: 400 }), rasterizerOptions: spy });
    await c.upsertArtboard({ board, id: "scale-ab", ast: makeSampleAst(), rasterizerOptions: { ...spy, scale: 1 } });
    await c.upsertArtboard({ board, id: "scale-ab", ast: makeSampleAst(), rasterizerOptions: { ...spy, deviceScaleFactor: 3 } });
    await c.renderFramePreview({ board, artboardId: "scale-ab", rasterizerOptions: spy });
    expect(seen).toEqual(["2", "2", "2", "1.63", "1", "3", "1"]);
  });

  test("manageComponents: list writes nothing, actions publish AST and poster together, failures change nothing", async () => {
    const c = await connect();
    const args = { board, artboardId: "comp-ab", rasterizerOptions };
    await c.upsertArtboard({ board, id: "comp-ab", ast: makeSampleAst(), rasterizerOptions });
    const seq = (await c.readBoard({ board })).seq;
    const { components } = await c.manageComponents({ ...args, action: "list" });
    expect(components).toMatchObject([{ id: "comp_badge", name: "StatusBadge", instanceCount: 1, variants: ["default", "success"] }]);
    for (const bad of [
      { action: "instantiate", componentId: "nope" },
      { action: "instantiate", componentId: "comp_badge", rasterizerOptions: { runner: async () => { throw new PlenaryError("x", { code: "rasterizer-error" }); } } },
      { action: "delete_variant", componentId: "comp_badge", variantName: "default" },
      { action: "create_from_node", nodeId: "root", name: "Root" },
      { action: "explode" },
    ]) await errorOf(c.manageComponents({ ...args, ...bad }));
    for (const poster of [{ posterBase64 }, { posterBytes: TINY_PNG }]) {
      const err = await errorOf(c.manageComponents({ ...args, action: "instantiate", componentId: "comp_badge", ...poster }));
      expect([err.code, err.message]).toEqual(["bad-request", expect.stringContaining("always renders the poster")]);
    }
    expect((await c.readBoard({ board })).seq).toBe(seq);

    const made = await c.manageComponents({ ...args, action: "create_from_node", nodeId: "cta_btn", name: "Primary Button" });
    expect(made).toMatchObject({ componentId: "primary-button", instanceId: "cta_btn", rev: 2, aiRunRecorded: true });
    const inst = await c.manageComponents({ ...args, action: "instantiate", componentId: "primary-button" });
    await c.manageComponents({ ...args, action: "upsert_variant", componentId: "primary-button", variantName: "quiet", overrides: { cta_btn: { text: "Later" } } });
    let { ast } = await c.readArtboard({ board, artboardId: "comp-ab" });
    expect(ast.nodes[inst.instanceId]).toMatchObject({ type: "instance", componentId: "primary-button" });
    expect(ast.components["primary-button"].variants.quiet.cta_btn.text).toBe("Later");
    await c.manageComponents({ ...args, action: "delete_variant", componentId: "primary-button", variantName: "quiet" });
    ({ ast } = await c.readArtboard({ board, artboardId: "comp-ab" }));
    expect(ast.components["primary-button"].variants.quiet).toBeUndefined();
  });

  test("readArtboard, getDesignContext and duplicateArtboard", async () => {
    const c = await connect();
    await c.upsertArtboard({ board, id: "read-ab", x: 9000, y: 50, title: "Readable", ast: makeSampleAst(), rasterizerOptions });
    await c.addElements({ board, elements: [
      { id: "read-box", type: "rectangle", x: 9000 + 480 + 40, y: 50, width: 400, height: 300 },
      { id: "read-frame", type: "frame", name: "Flow", x: 20000, y: 0, width: 300, height: 200 },
    ] });
    const read = await c.readArtboard({ board, artboardId: "read-ab" });
    expect(Object.keys(read).sort()).toEqual(["artboardId", "ast", "astSha256", "bounds", "components", "humanEditedNodes", "nodeCount", "rev", "title"]);
    expect(read).toMatchObject({ artboardId: "read-ab", title: "Readable", bounds: { x: 9000, y: 50, width: 480, height: 320 }, rev: 1, nodeCount: 5 });
    expect(read.ast).toEqual(makeSampleAst());
    expect(read.humanEditedNodes.map(n => n.id).sort()).toEqual(["heading", "locked_note"]);
    expect((await errorOf(c.readArtboard({ board, artboardId: "nope" }))).code).toBe("not-found");
    expect((await errorOf(c.readArtboard({ board, artboardId: "read-box" }))).code).toBe("bad-request");

    const copy = await c.duplicateArtboard({ board, artboardId: "read-ab" });
    expect(copy.id).not.toBe("read-ab");
    expect(copy).toMatchObject({ astSha256: read.astSha256, width: 480, height: 320, title: "Readable copy" });
    const els = (await c.readBoard({ board })).elements;
    const { x, y } = copy;
    for (const el of els.filter(e => e.id !== copy.id && e.type !== "frame")) {
      const apart = x >= el.x + el.width || x + 480 <= el.x || y >= el.y + el.height || y + 320 <= el.y;
      expect([el.id, apart]).toEqual([el.id, true]);
    }
    expect(await c.duplicateArtboard({ board, artboardId: "read-ab", x: 1, y: 2, title: "Placed" })).toMatchObject({ x: 1, y: 2, title: "Placed" });
    expect(await c.readArtboard({ board, artboardId: "read-ab" })).toEqual(read);

    // One artboard whose document is missing is listed with its own error.
    const pointer = els.find(e => e.id === "read-ab");
    await c.applyBoardTransaction({ board, add: [{
      id: "ctx-broken", type: "image", x: 30000, y: 0, width: 10, height: 10, fileId: pointer.fileId,
      customData: { artboard: { ...pointer.customData.artboard, astSha256: "f".repeat(64), title: "Broken" } },
    }] });
    await c.manageTokens({ board, action: "set", tokens: { "--brand": "#123456" }, designMd: "# Rules" });
    const ctx = await c.getDesignContext({ board });
    expect(ctx).toMatchObject({ designMd: "# Rules", tokens: { "--brand": "#123456" } });
    expect(ctx.tokens.designMd).toBeUndefined();
    expect(ctx.frames).toContainEqual({ id: "read-frame", name: "Flow", x: 20000, y: 0, width: 300, height: 200 });
    const good = ctx.artboards.find(a => a.id === "read-ab");
    expect(good).toMatchObject({ title: "Readable", width: 480, height: 320, components: ["StatusBadge"] });
    expect(good.nodes.map(n => n.id)).toEqual(["heading", "locked_note", "cta_btn", "status_inst"]);
    expect(good.error).toBeUndefined();
    expect(ctx.artboards.find(a => a.id === "ctx-broken").error.code).toBeDefined();

    // More artboards than the server lets one connection fetch in a second.
    for (let i = 0; i < 12; i++) await c.duplicateArtboard({ board, artboardId: "read-ab", x: i * 600, y: 5000 });
    const many = (await c.getDesignContext({ board })).artboards;
    expect(many.length).toBe(16);
    expect(many.filter(a => a.error).map(a => a.id)).toEqual(["ctx-broken"]);
  });

  test("API tokens and webhooks: secrets are only in create and rotate results, and server errors pass through", async () => {
    const c = await connect();
    const made = await c.manageApiTokens({ action: "create", name: "ci", scopes: ["boards:read"] });
    expect(made.token).toMatch(/^pl_/);
    const list = await c.manageApiTokens({ action: "list" });
    expect(list.tokens.some(t => t.id === made.id)).toBe(true);
    const revoked = await c.manageApiTokens({ action: "revoke", id: made.id });
    expect(JSON.stringify([list, revoked])).not.toContain(made.token);
    const refused = await errorOf(c.manageApiTokens({ action: "create", name: "x", scopes: ["nope:read"] }));
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.status).toBeLessThan(500);
    expect(typeof refused.code).toBe("string");

    const hook = await c.manageWebhooks({ action: "create", url: "https://hooks.example.com/a", events: ["board.changed"] });
    const secret = hook.webhook.secret;
    expect(secret.length).toBeGreaterThanOrEqual(16);
    const { id } = hook.webhook;
    const rotated = await c.manageWebhooks({ action: "update", id, rotateSecret: true });
    expect(rotated.webhook.secret).not.toBe(secret);
    const others = [
      await c.manageWebhooks({ action: "list" }),
      await c.manageWebhooks({ action: "update", id, active: false }),
      await c.manageWebhooks({ action: "deliveries", id, limit: 50 }),
    ];
    for (const s of [secret, rotated.webhook.secret]) expect(JSON.stringify(others)).not.toContain(s);
    expect((await errorOf(c.manageWebhooks({ action: "deliveries", id, limit: 51 }))).code).toBe("bad-request");
    expect(await errorOf(c.manageWebhooks({ action: "create", url: "http://hooks.example.com", events: ["board.changed"] }))).toMatchObject({ status: 400 });
    await c.manageWebhooks({ action: "delete", id });
    expect(await errorOf(c.manageWebhooks({ action: "delete", id }))).toMatchObject({ status: 404 });
  });

  test("an unreachable server's error never holds the API token", async () => {
    const c = await connect({ url: "http://127.0.0.1:1", apiToken: "pl_very-secret-token" });
    const err = await errorOf(c.manageApiTokens({ action: "list" }));
    expect(JSON.stringify([err.message, err.details, err.code])).not.toContain("very-secret");
  });

  test("CLI parsing: artboard subcommands, --record-ai-run=false everywhere, --api-token", async () => {
    /** @type {any[]} */
    const calls = [];
    /** @type {any[]} */
    const made = [];
    const fake = new Proxy({}, { get: (_, method) => (method === "close" ? () => {} : async opts => { calls.push([method, opts]); return {}; }) });
    const run = async (args, env = {}) => {
      const lines = [];
      const code = await runCli(args, { PLENARY_URL: url, PLENARY_TOKEN: TOKEN, ...env }, {
        out: s => lines.push(s), err: s => lines.push(s), clientFactory: o => { made.push(o); return fake; },
      });
      return { code, text: lines.join("\n") };
    };
    for (const sub of ["read", "duplicate"]) {
      const method = `${sub}Artboard`;
      for (const args of [["artboard", sub, "b1", "a1"], ["artboard", "--board", "b1", sub, "a1"], ["artboard", sub, "--board=b1", "--artboard-id", "a1"], ["--board", "b1", "artboard", sub, "a1"]]) {
        expect((await run(args)).code).toBe(0);
        expect(calls.pop()).toEqual([method, { board: "b1", artboardId: "a1" }]);
      }
    }
    for (const args of [["artboard"], ["artboard", "--board", "b1"], ["artboard", "remove", "b1"], ["artboard", "read", "b1"]]) {
      const res = await run(args);
      expect(res.code).toBe(2);
      expect(res.text).toContain("Usage:");
    }

    const commands = [
      ["upsert-artboard", "--board", "b1", "--ast", "{}"],
      ["patch-artboard-nodes", "--board", "b1", "--id", "a1", "--patch", "{}"],
      ["component", "--board", "b1", "--id", "a1", "--action", "instantiate"],
      ["apply-board-transaction", "--board", "b1", "--tx", '{"recordAiRun":true}'],
    ];
    for (const args of commands) {
      await run([...args, "--record-ai-run=false", "--reply-to-thread-id", "t1"]);
      expect(calls.pop()[1]).toMatchObject({ recordAiRun: false, replyToThreadId: "t1" });
      await run([...args, "--record-ai-run"]);
      expect(calls.pop()[1].recordAiRun).toBe(true);
    }
    await run(commands[0]);
    expect("recordAiRun" in calls.pop()[1]).toBe(false);

    await run(["ai-runs", "--board", "b1", "--api-token", "pl_flag"], { PLENARY_API_TOKEN: "pl_env" });
    expect(made.pop().apiToken).toBe("pl_flag");
    await run(["ai-runs", "--board", "b1"], { PLENARY_API_TOKEN: "pl_env" });
    expect(made.pop().apiToken).toBe("pl_env");
    expect((await run(["ai-runs", "--board", "b1", "--api-token="])).code).toBe(2);
    for (const word of ["--api-token <token>", "$PLENARY_API_TOKEN", "pl_..."]) expect(USAGE).toContain(word);
  });

  test("the real plenary-mcp.js process runs every new tool over stdio", async () => {
    const apiKey = await mint();
    const mcp = spawn(process.execPath, [MCP_SCRIPT], {
      env: { ...process.env, PLENARY_URL: url, PLENARY_TOKEN: TOKEN, PLENARY_API_TOKEN: apiKey, PLENARY_CHROMIUM_BIN: chromium },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "", log = "", id = 0;
    /** @type {Map<number, (v: any) => void>} */
    const waiting = new Map();
    mcp.stderr.on("data", c => { log += String(c); });
    mcp.stdout.on("data", chunk => {
      out += String(chunk);
      for (let nl = out.indexOf("\n"); nl >= 0; nl = out.indexOf("\n")) {
        const msg = JSON.parse(out.slice(0, nl));
        out = out.slice(nl + 1);
        waiting.get(msg.id)?.(msg);
      }
    });
    const call = (name, args) => new Promise(resolve => {
      waiting.set(++id, msg => resolve({ isError: msg.result.isError === true, body: JSON.parse(msg.result.content[0].text) }));
      mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })}\n`);
    });
    const ok = async (name, args) => {
      const res = await call(name, args);
      expect([name, res.isError, res.isError && res.body]).toEqual([name, false, false]);
      return res.body;
    };
    try {
      const made = await ok("upsert_artboard", { board, id: "mcp-ab", x: 40000, y: 0, ast: makeSampleAst(), posterBase64 });
      expect(made.aiRunRecorded).toBe(true);
      expect((await ok("read_artboard", { board, artboardId: "mcp-ab" })).ast.nodes.cta_btn.text).toBe("Pay Now");
      expect((await ok("get_design_context", { board })).artboards.some(a => a.id === "mcp-ab")).toBe(true);
      const comp = await ok("manage_components", { board, artboardId: "mcp-ab", action: "create_from_node", nodeId: "cta_btn", name: "Cta" });
      expect(comp.rev).toBe(2);
      expect(renders()).toBe(1);
      const supplied = await call("manage_components", { board, artboardId: "mcp-ab", action: "instantiate", componentId: comp.componentId, posterBase64 });
      expect([supplied.isError, supplied.body.code]).toEqual([true, "bad-request"]);
      expect((await ok("duplicate_artboard", { board, artboardId: "mcp-ab" })).astSha256).toBe(comp.astSha256);
      const { runs } = await ok("list_ai_runs", { board, limit: 1000 });
      expect(runs.map(r => r.id)).toEqual(expect.arrayContaining([made.aiRunId, comp.aiRunId]));
      const token = await ok("manage_api_tokens", { action: "create", name: "mcp", scopes: ["boards:read"] });
      await ok("manage_api_tokens", { action: "revoke", id: token.id });
      const { webhook } = await ok("manage_webhooks", { action: "create", url: "https://hooks.example.com/mcp", events: ["comment.added"] });
      await ok("manage_webhooks", { action: "delete", id: webhook.id });
      const missing = await call("read_artboard", { board, artboardId: "nope" });
      expect([missing.isError, missing.body.code]).toEqual([true, "not-found"]);
      for (const s of [apiKey, token.token, webhook.secret]) expect(log).not.toContain(s);
    } finally {
      mcp.stdin.end();
      await new Promise(r => mcp.on("close", r));
    }
  }, 20_000);

  test("the real plenary-cli.js process runs every new command, with --api-token", async () => {
    const apiKey = await mint();
    const seed = await connect();
    await seed.upsertArtboard({ board, id: "cli-ab", x: 50000, y: 0, ast: makeSampleAst(), rasterizerOptions });
    const cli = (...args) => new Promise(resolve => {
      const proc = spawn(process.execPath, [CLI_SCRIPT, ...args, "--api-token", apiKey], {
        // The flag must win over this variable, or every /api/v1 call fails.
        env: { ...process.env, PLENARY_URL: url, PLENARY_TOKEN: TOKEN, PLENARY_API_TOKEN: "pl_wrong", PLENARY_CHROMIUM_BIN: chromium },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      proc.stdout.on("data", c => { stdout += String(c); });
      proc.stderr.on("data", c => { stderr += String(c); });
      proc.on("close", code => resolve({ code, stdout, stderr }));
    });
    const ok = async (...args) => {
      const res = await cli(...args);
      expect([args[0], res.code, res.stderr]).toEqual([args[0], 0, ""]);
      expect(res.stdout).not.toContain(apiKey);
      return JSON.parse(res.stdout);
    };
    // The server allows a user two agent connections on a board at once.
    const [read, context] = await Promise.all([
      ok("artboard", "read", board, "cli-ab"),
      ok("design-context", "--board", board),
    ]);
    const [listed, runs] = await Promise.all([
      ok("component", "--board", board, "--artboard-id", "cli-ab", "--action", "list"),
      ok("ai-runs", "--board", board, "--limit", "1000"),
    ]);
    expect(read.artboardId).toBe("cli-ab");
    expect(context.artboards.some(a => a.id === "cli-ab")).toBe(true);
    expect(listed.components[0].id).toBe("comp_badge");
    expect(Array.isArray(runs.runs)).toBe(true);

    const component = ["component", "--board", board, "--artboard-id", "cli-ab", "--action", "instantiate", "--component-id", "comp_badge"];
    expect((await ok(...component)).aiRunRecorded).toBe(true);
    expect("aiRunId" in await ok(...component, "--record-ai-run=false")).toBe(false);
    expect(renders()).toBe(2);
    const supplied = await cli(...component, "--poster-base64", posterBase64);
    expect([supplied.code, supplied.stderr]).toEqual([2, expect.stringContaining("always renders the poster")]);

    const [copy, token, hook] = await Promise.all([
      ok("artboard", "duplicate", "--board", board, "cli-ab", "--title", "CLI copy"),
      ok("api-token", "create", "--name", "cli", "--scopes", "boards:read"),
      ok("webhook", "create", "--webhook-url", "https://hooks.example.com/cli", "--events", "board.changed"),
    ]);
    expect(copy.title).toBe("CLI copy");
    await Promise.all([
      ok("api-token", "revoke", token.id),
      ok("webhook", "--action", "delete", "--id", hook.webhook.id),
    ]);
    const [usage, missing] = await Promise.all([cli("artboard", "--board", board), cli("artboard", "read", board, "nope")]);
    expect([usage.code, missing.code]).toEqual([2, 1]);
    expect(usage.stderr + missing.stderr).not.toContain(apiKey);
  }, 40_000);
});

// =============================================================================
// REAL-BROWSER PROOF (real Chromium: SSRF isolation + PNG preview rendering)
// =============================================================================

if (!REAL_CHROMIUM) {
  console.warn("SKIPPED: Real-browser Chromium proof — no local Chrome/Chromium binary detected (set PLENARY_CHROMIUM_BIN to run)");
}

describe.if(Boolean(REAL_CHROMIUM))("Real-browser Chromium proof (air-gap SSRF isolation & PNG previews)", () => {

  /** @type {any} */
  let app;
  let dataDir = "";
  let baseUrl = "";
  let boardId = "";
  const OWNER_TOKEN = "dev-ada";

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "plenary-v4-chrome-"));
    app = await start({
      PLENARY_DATA_DIR: dataDir,
      PORT: "0",
      LOG_LEVEL: "error",
      COOKIE_KEY: "k".repeat(40),
      PLENARY_DEV_TOKENS: JSON.stringify({
        [OWNER_TOKEN]: { name: "ada", role: "owner" },
      }),
    });
    baseUrl = app.server.url;
    boardId = app.devBoard;
  });

  afterAll(async () => {
    try { await app?.stop?.(); } catch { /* ignore */ }
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  test("local HTTP listener receives ZERO requests from 127.0.0.1, localhost, and external hostname — both with CSP and with CSP removed", async () => {
    /** @type {string[]} */
    const hits = [];
    const listener = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        hits.push(req.url);
        return new Response("SHOULD NEVER BE REACHED", { status: 200 });
      },
    });

    try {
      const port = listener.port;
      const bodyHtml = `
        <div style="width:240px;height:120px;background:#1e293b;color:#fff;padding:12px;">
          <p>Air-gap probe</p>
          <img src="http://127.0.0.1:${port}/img-127" width="16" height="16" />
          <img src="http://localhost:${port}/img-localhost" width="16" height="16" />
          <img src="https://example.com/img-external" width="16" height="16" />
          <div style="width:20px;height:20px;background-image:url('http://127.0.0.1:${port}/css-127');"></div>
          <div style="width:20px;height:20px;background-image:url('http://localhost:${port}/css-localhost');"></div>
        </div>
      `;
      const headExtra = `
        <link rel="stylesheet" href="http://127.0.0.1:${port}/style-127.css" />
        <link rel="stylesheet" href="http://localhost:${port}/style-localhost.css" />
        <link rel="stylesheet" href="https://example.com/style-ext.css" />
      `;

      // 1. With default air-gap CSP
      const withCsp = await rasterizeHtml({
        html: buildAirgappedHtml({ headExtra, bodyHtml, width: 240, height: 120 }),
        width: 240,
        height: 120,
      });
      expect(withCsp.format).toBe("png");
      expect(withCsp.width).toBe(240);
      expect(withCsp.height).toBe(120);
      expect(hits).toEqual([]);

      // 2. With CSP removed via test-only seam (proves Chromium launch flags alone block 127.0.0.1, localhost, and external)
      const withoutCsp = await rasterizeHtml({
        html: buildAirgappedHtml({ headExtra, bodyHtml, width: 240, height: 120, _unsafeDisableCspForTest: true }),
        width: 240,
        height: 120,
      });
      expect(withoutCsp.format).toBe("png");
      expect(withoutCsp.width).toBe(240);
      expect(withoutCsp.height).toBe(120);
      expect(hits).toEqual([]);
    } finally {
      listener.stop(true);
    }
  }, 30_000);

  test("render_frame_preview produces decodable, non-blank PNGs for both a native vector frame and a ui-ast-v1 artboard", async () => {
    const client = createPlenaryClient({ url: baseUrl, token: OWNER_TOKEN });
    try {
      // 1. Native vector frame with colored shape + text
      await client.addElements({
        board: boardId,
        elements: [
          { id: "native-frame", type: "frame", name: "Architecture", x: 0, y: 0, width: 360, height: 220 },
          { id: "native-box", type: "rectangle", frameId: "native-frame", x: 30, y: 40, width: 180, height: 90, backgroundColor: "#2563eb", strokeColor: "#1e3a8a" },
          { id: "native-label", type: "text", frameId: "native-frame", x: 50, y: 70, width: 140, height: 30, text: "Gateway" },
        ],
      });

      const framePreview = await client.renderFramePreview({
        board: boardId,
        frameId: "native-frame",
        width: 360,
        height: 220,
      });
      const frameBytes = new Uint8Array(Buffer.from(framePreview.data, "base64"));
      const frameInfo = inspectRasterImage(frameBytes);
      expect(frameInfo).toEqual({ format: "png", mimeType: "image/png", width: 360, height: 220 });
      expect(frameBytes.byteLength).toBeGreaterThan(500);

      // 2. ui-ast-v1 artboard rendered with real Chromium for poster + preview
      const ab = await client.upsertArtboard({
        board: boardId,
        id: "real-artboard",
        x: 500,
        y: 0,
        width: 480,
        height: 320,
        title: "Real Chromium Artboard",
        ast: makeSampleAst({ width: 480, height: 320 }),
      });
      expect(ab.fileId).toMatch(/^[0-9a-f]{40}$/);
      const poster = await client.downloadBlob({ board: boardId, fileId: ab.fileId });
      expect(inspectRasterImage(poster)).toEqual({ format: "png", mimeType: "image/png", width: 960, height: 640 });

      const abPreview = await client.renderFramePreview({
        board: boardId,
        artboardId: "real-artboard",
      });
      const abBytes = new Uint8Array(Buffer.from(abPreview.data, "base64"));
      const abInfo = inspectRasterImage(abBytes);
      expect(abInfo).toEqual({ format: "png", mimeType: "image/png", width: 480, height: 320 });
      expect(abBytes.byteLength).toBeGreaterThan(1000);
      // Confirm frame preview and artboard preview are distinct, non-blank renders
      expect(Buffer.compare(Buffer.from(frameBytes), Buffer.from(abBytes))).not.toBe(0);

      // 2b. Confirm real Chromium WebP poster rasterization produces valid RIFF/WEBP bytes at exact dimensions
      const webpPoster = await rasterizeArtboard({
        ast: makeSampleAst({ width: 320, height: 200 }),
        width: 320,
        height: 200,
        format: "webp",
      });
      expect(inspectRasterImage(webpPoster.bytes)).toEqual({
        format: "webp",
        mimeType: "image/webp",
        width: 320,
        height: 200,
      });

      // 3. Also prove CLI `render-frame-preview --output <path>` writes a valid PNG file
      const outDir = mkdtempSync(join(tmpdir(), "plenary-cli-png-"));
      try {
        const pngOutPath = join(outDir, "preview.png");
        let stdout = "";
        const exitCode = await runCli(
          ["render-frame-preview", "--board", boardId, "--artboard-id", "real-artboard", "--output", pngOutPath],
          { PLENARY_URL: baseUrl, PLENARY_TOKEN: OWNER_TOKEN },
          { out: s => { stdout += s; }, err: () => {} },
        );
        expect(exitCode).toBe(0);
        const cliJson = JSON.parse(stdout);
        expect(cliJson.outputPath).toBe(pngOutPath);
        expect(cliJson.data).toBeUndefined();
        const diskBytes = new Uint8Array(readFileSync(pngOutPath));
        expect(inspectRasterImage(diskBytes)).toEqual({ format: "png", mimeType: "image/png", width: 480, height: 320 });
      } finally {
        rmSync(outDir, { recursive: true, force: true });
      }
    } finally {
      client.close();
    }
  }, 45_000);
});
