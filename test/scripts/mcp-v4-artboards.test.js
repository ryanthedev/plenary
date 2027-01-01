// Comprehensive tests for Plenary MCP v4 & CLI: Artboard/Design Tools & Air-Gapped Rasterizer.
// Covers Slice A (rasterizer), Slice B (client methods), Slice C (MCP/CLI/docs),
// real-server integration, spawned stdio MCP & CLI subprocesses, and real-Chromium SSRF + PNG proof.

import { emitHtmlCss } from "../../packages/core/ui-ast-emit.js";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  rasterizeArtboard,
  rasterizeFrame,
  rasterizeHtml,
} from "../../scripts/artboard-rasterizer.js";
import {
  createPlenaryClient,
  decodeAstBlob,
  encodeAstBlob,
  PlenaryError,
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

  test("README.md and site/index.html match TOOLS.length (35) and USAGE (38) and document new tools & Chromium", () => {
    expect(SERVER_INFO.version).toBe("0.4.0");
    expect(TOOLS.length).toBe(35);

    const cmdSection = USAGE.split("Commands:\n")[1]?.split("\n\n")[0] ?? "";
    const usageCmdCount = cmdSection.split("\n")
      .filter(l => /^  [a-z][a-z0-9-]+(?:\s|$)/.test(l))
      .length;
    expect(usageCmdCount).toBe(38);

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
      expect(list.result.tools.length).toBe(35);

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
