// @ts-check
// Tests for Agent Tools v4, slice 1 of 4:
//   1. normalizeElement / updateElements fixes (frameId, z, groupIds, 9 allowlisted customData keys, image/video media).
//   2. Media blobs: uploadBlob, downloadBlob, SHA-1 verification, no bearer token, relative URL resolution,
//      SVG/PLAST1/unknown refusal before network, isolated per-sha1 WS error handling.
//   3. Comment lifecycle: listComments (status, frameId, sinceSeq, mention, world coords, spotAt, detached),
//      addComment with spot, resolve, reopen, react (on: true|false), edit, delete, move, forbidden propagation.
//   4. Diff & watch: readDiff, history-compacted, sinceSeq > currentSeq, watchEvents filter/timeout/no-skip-no-repeat,
//      notifications/cancelled ending watchEvents without closing shared session.
//   5. Live sessions & presence: BoardSessionPool reuse, concurrency <= 2, reconnect, idle close,
//      cursor/select/preview + auto-select/cursor after write + <=10s repeat, viewer sends no presence.
//   6. Transactions: applyBoardTransaction atomic validation, single element op, MAX_OP_BYTES rejection,
//      reply failure partial-commit report, unknown key rejection.
//   7. Version restore & snapshot shape fix: manage_versions create writes appState.herdr (verified with
//      parseSnapshotHerdr), restore diffs elements, raises versions, restores layers/views/timeline/grid,
//      accepts both snapshot shapes, leaves notes/comments/moderation untouched, refuses malformed snapshots.
//   8. MCP/CLI/Docs surface & non-stubbed scope invariants.
//   9. Production-path E2E: real server/main.js (SQLite + local disk blobs) + real plenary-mcp.js and plenary-cli.js subprocesses.

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { start as startMainServer } from "../../server/main.js";
import { parseSnapshotHerdr } from "../../web/adapters/dom/version-restore.js";
import { MAX_OP_BYTES } from "../../packages/protocol/envelope.js";
import {
  BoardSessionPool,
  createPlenaryClient,
  normalizeElement,
  parseRestoreSnapshot,
  PlenaryError,
} from "../../scripts/plenary-client.js";
import { parseCliArgs, USAGE } from "../../scripts/plenary-cli.js";
import { MCP_PROTOCOL_VERSION, runStdioServer, SERVER_INFO, TOOLS } from "../../scripts/plenary-mcp.js";

const MCP_SCRIPT = new URL("../../scripts/plenary-mcp.js", import.meta.url).pathname;
const CLI_SCRIPT = new URL("../../scripts/plenary-cli.js", import.meta.url).pathname;
const README_PATH = new URL("../../README.md", import.meta.url).pathname;
const SITE_PATH = new URL("../../site/index.html", import.meta.url).pathname;

// Minimal valid 1x1 transparent PNG (67 bytes)
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const TINY_PNG_SHA1 = createHash("sha1").update(TINY_PNG).digest("hex");

// ── 1. Unit tests: normalizeElement, media, snapshot, MCP/CLI/Docs surface ───

describe("v4 normalizeElement: frameId, z, groupIds, allowlisted customData, image & video", () => {
  test("keeps frameId, z, groupIds, and all 9 allowlisted customData keys while stripping unknown keys & internals", () => {
    const el = normalizeElement({
      id: "card-1",
      type: "rectangle",
      x: 10,
      y: 20,
      width: 200,
      height: 100,
      frameId: "frame-a",
      z: 7,
      groupIds: ["grp-1", "grp-2"],
      layer: "ui",
      customData: {
        style: { borderRadius: 12 },
        frame: { clip: true },
        autoLayout: { direction: "row", gap: 8 },
        layoutChild: { grow: 1 },
        vectorPath: { d: "M0 0L10 10" },
        artboard: { width: 1440 },
        effects: { blendMode: "multiply", clipShape: "rounded", clipRadius: 8 },
        provenance: { source: "agent" },
        meta: { owner: "alice", service: "checkout", runbookUrl: "https://runbooks.example.com/checkout", tags: ["p0"] },
        evil: true,
        unknownKey: { dropMe: 1 },
      },
      version: 99,
      versionNonce: 123,
      isDeleted: true,
      boundElements: [{ id: "lbl", type: "text" }],
    });

    expect(el.frameId).toBe("frame-a");
    expect(el.groupIds).toEqual(["grp-1", "grp-2"]);
    expect(el.isDeleted).toBe(false);
    expect(el.version).toBe(1);
    expect(el.boundElements).toBeNull();
    expect(el.customData).toEqual({
      layer: "ui",
      z: 7,
      style: { borderRadius: 12 },
      frame: { clip: true },
      autoLayout: { direction: "row", gap: 8 },
      layoutChild: { grow: 1 },
      vectorPath: { d: "M0 0L10 10" },
      artboard: { width: 1440 },
      effects: { blendMode: "multiply", clipShape: "rounded", clipRadius: 8 },
      provenance: { source: "agent" },
      meta: { owner: "alice", service: "checkout", runbookUrl: "https://runbooks.example.com/checkout", tags: ["p0"] },
    });
    expect(el.customData.evil).toBeUndefined();
    expect(el.customData.unknownKey).toBeUndefined();

    // frameId: null is preserved
    expect(normalizeElement({ type: "rectangle", frameId: null }).frameId).toBeNull();
  });

  test("rejects wrong types for frameId, z, groupIds, effects, meta, and other allowlisted customData keys", () => {
    const badSpecs = [
      { type: "rectangle", frameId: "" },
      { type: "rectangle", frameId: 123 },
      { type: "rectangle", z: Number.NaN },
      { type: "rectangle", z: "5" },
      { type: "rectangle", groupIds: "grp-1" },
      { type: "rectangle", groupIds: [""] },
      { type: "rectangle", customData: { style: "not-an-object" } },
      { type: "rectangle", customData: { autoLayout: [1, 2] } },
      { type: "rectangle", customData: { effects: "multiply" } },
      { type: "rectangle", customData: { meta: { runbookUrl: "javascript:alert(1)" } } },
      { type: "rectangle", customData: { meta: {} } },
      { type: "rectangle", customData: { provenance: { bad: Number.NaN } } },
    ];
    for (const spec of badSpecs) {
      expect(() => normalizeElement(spec)).toThrow(PlenaryError);
      try { normalizeElement(spec); } catch (e) { expect(e.code).toBe("bad-request"); }
    }
  });

  test("supports image and video types with 40-hex fileId and envelope video rules", () => {
    const sha1 = "a".repeat(40);
    const img = normalizeElement({ id: "img-1", type: "image", fileId: sha1, x: 5, y: 10, width: 400, height: 300 });
    expect(img.type).toBe("image");
    expect(img.fileId).toBe(sha1);
    expect(img.width).toBe(400);

    const poster = `data:image/png;base64,${TINY_PNG.toString("base64")}`;
    const vid = normalizeElement({
      id: "vid-1",
      type: "video",
      fileId: sha1,
      mimeType: "video/webm",
      loop: true,
      muted: false,
      autoplay: true,
      posterDataUrl: poster,
    });
    expect(vid.type).toBe("video");
    expect(vid.fileId).toBe(sha1);
    expect(vid.mimeType).toBe("video/webm");
    expect(vid.loop).toBe(true);
    expect(vid.muted).toBe(false);
    expect(vid.autoplay).toBe(true);
    expect(vid.posterDataUrl).toBe(poster);

    // Invalid media specs rejected with bad-request
    for (const bad of [
      { type: "image" },
      { type: "image", fileId: "not-a-sha1" },
      { type: "image", fileId: "A".repeat(40) },
      { type: "image", fileId: "a".repeat(64) },
      { type: "video" },
      { type: "video", fileId: sha1, mimeType: "video/avi" },
      { type: "video", fileId: sha1, loop: "yes" },
      { type: "video", fileId: sha1, muted: 1 },
      { type: "video", fileId: sha1, autoplay: "true" },
      { type: "video", fileId: sha1, posterDataUrl: "data:image/svg+xml;base64,PHN2Zz4=" },
      { type: "video", fileId: sha1, posterDataUrl: "https://example.com/poster.png" },
    ]) {
      expect(() => normalizeElement(bad)).toThrow(PlenaryError);
      try { normalizeElement(bad); } catch (e) { expect(e.code).toBe("bad-request"); }
    }
  });
});

describe("v4 surface, CLI aliases, docs counts, and slice-1 exclusion invariants", () => {
  test("MCP v0.4.0 exposes 43 tools in exact order", () => {
    expect(SERVER_INFO.version).toBe("0.4.0");
    expect(TOOLS.length).toBe(43);
    const names = TOOLS.map(t => t.name);
    expect(names.slice(-20)).toEqual([
      "apply_board_transaction",
      "manage_comments",
      "read_diff",
      "watch_events",
      "upload_blob",
      "upsert_artboard",
      "patch_artboard_nodes",
      "render_frame_preview",
      "manage_tokens",
      "lint_design",
      "rollback_ai_run",
      "export_artboard_code",
      "read_artboard",
      "get_design_context",
      "manage_components",
      "duplicate_artboard",
      "list_ai_runs",
      "manage_api_tokens",
      "manage_webhooks",
      "compare_artboard_to_reference",
    ]);

    // create-share-link does not offer commenter
    const shareTool = TOOLS.find(t => t.name === "create_share_link");
    expect(shareTool?.inputSchema.properties.role.enum).toEqual(["editor", "annotator", "viewer"]);
    const shareLine = USAGE.split("\n").find(l => l.includes("create-share-link"));
    expect(shareLine).toBeDefined();
    expect(shareLine).not.toContain("commenter");
  });

  test("CLI parses all 5 new commands (kebab & snake), check_layout alias, and manage-versions --action restore", () => {
    const pairs = [
      ["apply-board-transaction", "apply_board_transaction"],
      ["manage-comments", "manage_comments"],
      ["read-diff", "read_diff"],
      ["watch-events", "watch_events"],
      ["upload-blob", "upload_blob"],
      ["check-layout", "check_layout"],
    ];
    for (const [kebab, snake] of pairs) {
      expect(parseCliArgs([kebab, "--board", "b1"]).command).toBe(snake);
      expect(parseCliArgs([snake, "--board", "b1"]).command).toBe(snake);
    }
    expect(parseCliArgs(["manage-versions", "--board", "b1", "--action", "restore", "--version-id", "v1"])).toMatchObject({
      command: "manage_versions",
      flags: { board: "b1", action: "restore", "version-id": "v1" },
    });
  });

  test("README.md and site/index.html tool and command counts match TOOLS.length and USAGE", () => {
    const cmdSection = USAGE.split("Commands:\n")[1]?.split("\n\n")[0] ?? "";
    const usageCmdCount = cmdSection.split("\n")
      .filter(l => /^  [a-z][a-z0-9-]+(?:\s|$)/.test(l))
      .length;
    expect(TOOLS.length).toBe(43);
    expect(usageCmdCount).toBe(46);

    const readme = readFileSync(README_PATH, "utf8");
    expect(readme).toContain(`${usageCmdCount}-command Agent CLI`);
    expect(readme).toContain(`${TOOLS.length}-tool JSON-RPC 2.0 stdio MCP server`);
    for (const name of ["apply_board_transaction", "manage_comments", "read_diff", "watch_events", "upload_blob"]) {
      expect(readme).toContain(name);
    }

    const site = readFileSync(SITE_PATH, "utf8");
    expect(site).toContain(`${usageCmdCount}-command CLI`);
    expect(site).toContain(`${TOOLS.length}-tool MCP server`);
    expect(site).toContain(`all ${TOOLS.length} tools`);
    expect(site).toContain(`${TOOLS.length} tools with 1-click browser SSO`);
  });

  test("uploadBlob refuses SVG, PLAST1, and unknown types before any network call", async () => {
    const client = createPlenaryClient({ url: "http://127.0.0.1:1", token: "tok" });
    const svgB64 = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>").toString("base64");
    const plastB64 = Buffer.concat([Buffer.from("PLAST1\0"), Buffer.from('{"v":1}')]).toString("base64");
    const txtB64 = Buffer.from("hello plain text world").toString("base64");

    for (const data of [svgB64, plastB64, txtB64]) {
      await expect(client.uploadBlob({ board: "b1", data })).rejects.toMatchObject({ code: "bad-request" });
    }
    client.close();
  });

  test("parseRestoreSnapshot accepts both appState.herdr and legacy flat appState, and refuses malformed snapshots", () => {
    const canonical = parseRestoreSnapshot({
      elements: [{ id: "r1", type: "rectangle", x: 0, y: 0 }],
      appState: { herdr: { layers: [{ id: "base", name: "L1", visible: true, locked: false, opacity: 100 }], grid: 16 } },
    });
    expect(canonical.elementsById.has("r1")).toBe(true);
    expect(canonical.settings.grid).toBe(16);

    const legacy = parseRestoreSnapshot({
      elements: [{ id: "r1", type: "rectangle", x: 0, y: 0 }],
      appState: { layers: [{ id: "base", name: "L1", visible: true, locked: false, opacity: 100 }], grid: 8 },
    });
    expect(legacy.settings.grid).toBe(8);

    for (const bad of [
      null,
      {},
      { elements: "not-array" },
      { elements: [{ id: "", type: "rectangle" }] },
      { elements: [], appState: { herdr: { layers: [] } } },
      { elements: [], appState: { herdr: { grid: -5 } } },
    ]) {
      expect(() => parseRestoreSnapshot(bad)).toThrow(PlenaryError);
    }
  });
});

// ── 2. Protocol-edge unit tests with lightweight local WS/HTTP stubs ─────────

describe("v4 blob safety, error isolation, and history-compacted handling", () => {
  test("blob HTTP requests never carry Authorization header, resolve relative URLs, verify SHA-1, and isolate per-sha1 WS errors", async () => {
    let sawAuthHeader = false;
    let serveCorrupt = false;
    let uploadedBytes = null;
    const badSha1 = "b".repeat(40);
    const goodSha1 = TINY_PNG_SHA1;

    const stubServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req, srv) {
        if (new URL(req.url).pathname === "/ws") {
          if (srv.upgrade(req)) return;
        }
        const url = new URL(req.url);
        if (url.pathname.startsWith("/blobs/")) {
          if (req.headers.has("authorization")) sawAuthHeader = true;
          if (req.method === "PUT") {
            uploadedBytes = new Uint8Array(await req.arrayBuffer());
            return new Response(JSON.stringify({ ok: true }), { status: 201, headers: { "content-type": "application/json" } });
          }
          if (req.method === "GET") {
            const body = serveCorrupt ? new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 4, 5, 6, 7]) : uploadedBytes;
            return new Response(body, { status: 200, headers: { "content-type": "image/png" } });
          }
        }
        return new Response("not found", { status: 404 });
      },
      websocket: {
        message(ws, raw) {
          const msg = JSON.parse(String(raw));
          if (msg.t === "hello") {
            ws.send(JSON.stringify({
              t: "welcome", v: 1, rv: 1, seq: 0, horizon: 0, high: 0, hb: 10_000,
              user: "dev:ada", role: "owner", room: { board: msg.board, epoch: 1 },
            }));
          } else if (msg.t === "blob") {
            if (msg.sha1 === badSha1) {
              ws.send(JSON.stringify({ t: "error", sha1: badSha1, code: "forbidden", message: "bad blob" }));
            } else {
              // Relative blob URL resolved against server baseUrl
              ws.send(JSON.stringify({ t: "blob", sha1: msg.sha1, url: `/blobs/tok-${msg.sha1}` }));
            }
          }
        },
      },
    });

    const baseUrl = `http://127.0.0.1:${stubServer.port}`;
    const client = createPlenaryClient({ url: baseUrl, token: "super-secret-bearer" });
    try {
      // Concurrent good upload + bad sha1 download: bad sha1 rejects ONLY itself; good upload succeeds on same session!
      const [badRes, goodRes] = await Promise.allSettled([
        client.downloadBlob({ board: "b-blob", fileId: badSha1 }),
        client.uploadBlob({ board: "b-blob", data: TINY_PNG.toString("base64") }),
      ]);
      expect(badRes.status).toBe("rejected");
      expect(/** @type {any} */ (badRes).reason?.code).toBe("forbidden");
      expect(goodRes.status).toBe("fulfilled");
      expect(/** @type {any} */ (goodRes).value).toEqual({
        fileId: goodSha1,
        mimeType: "image/png",
        bytes: TINY_PNG.byteLength,
        created: true,
      });

      // Download succeeds and matches bytes
      const got = await client.downloadBlob({ board: "b-blob", fileId: goodSha1 });
      expect(Buffer.from(got).equals(TINY_PNG)).toBe(true);
      expect(sawAuthHeader).toBe(false);

      // Corrupt bytes rejected with hash-mismatch
      serveCorrupt = true;
      await expect(client.downloadBlob({ board: "b-blob", fileId: goodSha1 })).rejects.toMatchObject({ code: "hash-mismatch" });
      expect(sawAuthHeader).toBe(false);
    } finally {
      client.close();
      stubServer.stop(true);
    }
  });

  test("readDiff returns history-compacted when server sends snapshot, and listComments(sinceSeq) throws history-compacted", async () => {
    const stubServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, srv) {
        if (srv.upgrade(req)) return;
        return new Response("ok");
      },
      websocket: {
        message(ws, raw) {
          const msg = JSON.parse(String(raw));
          if (msg.t === "hello") {
            ws.send(JSON.stringify({
              t: "welcome", v: 1, rv: 1, seq: 50, horizon: 40, high: 0, hb: 10_000,
              user: "dev:ada", role: "owner", room: { board: msg.board, epoch: 1 },
            }));
            if (msg.since < 40) {
              ws.send(JSON.stringify({
                t: "snapshot", seq: 50,
                streams: {
                  board: { elements: [], appState: { viewBackgroundColor: "#ffffff", herdr: {} } },
                  notes: { elements: [], appState: { viewBackgroundColor: "#ffffff", herdr: {} } },
                },
                records: { threads: [] },
              }));
            }
          }
        },
      },
    });

    const client = createPlenaryClient({ url: `http://127.0.0.1:${stubServer.port}`, token: "tok" });
    try {
      const diff = await client.readDiff({ board: "b-comp", sinceSeq: 5 });
      expect(diff).toEqual({
        board: "b-comp",
        fromSeq: 5,
        seq: 50,
        complete: false,
        reason: "history-compacted",
      });
      expect(diff.elements).toBeUndefined();

      await expect(client.listComments({ board: "b-comp", sinceSeq: 5 })).rejects.toMatchObject({ code: "history-compacted" });
      await expect(client.readDiff({ board: "b-comp", sinceSeq: 99 })).rejects.toMatchObject({ code: "bad-request" });
    } finally {
      client.close();
      stubServer.stop(true);
    }
  });
});

// ── 3. Real Production-Path E2E against server/main.js (SQLite + disk blobs) ─

describe("production-path E2E: real server/main.js + plenary-mcp.js + plenary-cli.js subprocesses", () => {
  const OWNER_TOKEN = "v4-e2e-owner-token";
  const EDITOR_TOKEN = "v4-e2e-editor-token";
  const VIEWER_TOKEN = "v4-e2e-viewer-token";
  let dataDir;
  let app;
  let baseUrl;
  let boardId;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "plenary-v4-e2e-"));
    app = await startMainServer({
      PORT: "0",
      HOST: "127.0.0.1",
      PLENARY_DATA_DIR: dataDir,
      LOG_LEVEL: "error",
      PLENARY_DEV_TOKENS: JSON.stringify({
        [OWNER_TOKEN]: { name: "ada", role: "owner", email: "ada@acme.test", domain: "acme.test", admin: true },
        [EDITOR_TOKEN]: { name: "bo", role: "editor", email: "bo@acme.test", domain: "acme.test" },
        [VIEWER_TOKEN]: { name: "vi", role: "viewer", email: "vi@guest.test", domain: "guest.test" },
      }),
    });
    baseUrl = app.server.url;

    const owner = createPlenaryClient({ url: baseUrl, token: OWNER_TOKEN });
    try {
      const created = await owner.createBoard({ title: "V4 E2E Board", memberRole: "editor" });
      boardId = created.board.id;
      // Grant vi viewer role via share link
      const link = await owner.createShareLink({ board: boardId, role: "viewer" });
      const redeem = await fetch(`${baseUrl}/links/${encodeURIComponent(link.link.id)}`, {
        method: "POST",
        headers: { authorization: `Bearer ${VIEWER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(redeem.status).toBe(200);
    } finally {
      owner.close();
    }
  }, 20_000);

  afterAll(async () => {
    if (app) await app.stop();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  test("updateElements merges customData per key, removes with null, preserves linkCard/layer/anim, and rejects bad types atomically", async () => {
    const client = createPlenaryClient({ url: baseUrl, token: OWNER_TOKEN });
    try {
      const card = await client.addLinkCard({
        board: boardId,
        url: "https://github.com/acme/plenary/issues/99",
        x: 10,
        y: 10,
        id: "card-keep",
        layer: "base",
      });
      await client.setAnimation({ board: boardId, ids: [card.id], anim: { preset: "fade", start: 0, duration: 400 } });

      // Patch groupIds + effects + meta + style
      await client.updateElements({
        board: boardId,
        updates: [{
          id: card.id,
          groupIds: ["g1"],
          customData: {
            style: { shadow: true },
            effects: { blendMode: "screen", clipShape: "ellipse" },
            meta: { owner: "ada", service: "api" },
          },
        }],
      });

      const after1 = await client.readBoard({ board: boardId });
      const el1 = after1.elements.find(e => e.id === card.id);
      expect(el1.groupIds).toEqual(["g1"]);
      expect(el1.customData.linkCard).toBeDefined();
      expect(el1.customData.layer).toBe("base");
      expect(el1.customData.anim).toEqual({ preset: "fade", start: 0, duration: 400 });
      expect(el1.customData.style).toEqual({ shadow: true });
      expect(el1.customData.effects).toEqual({ blendMode: "screen", clipShape: "ellipse" });
      expect(el1.customData.meta).toEqual({ owner: "ada", service: "api" });

      // Null removes a single customData key without touching others
      await client.updateElements({
        board: boardId,
        updates: [{ id: card.id, customData: { style: null } }],
      });
      const after2 = await client.readBoard({ board: boardId });
      const el2 = after2.elements.find(e => e.id === card.id);
      expect(el2.customData.style).toBeUndefined();
      expect(el2.customData.meta).toEqual({ owner: "ada", service: "api" });
      expect(el2.customData.linkCard).toBeDefined();

      // Wrong type returns bad-request and writes nothing
      const seqBefore = after2.seq;
      await expect(client.updateElements({
        board: boardId,
        updates: [{ id: card.id, x: 999, customData: { effects: "not-an-object" } }],
      })).rejects.toMatchObject({ code: "bad-request" });
      const afterBad = await client.readBoard({ board: boardId });
      expect(afterBad.seq).toBe(seqBefore);
      expect(afterBad.elements.find(e => e.id === card.id).x).toBe(10);
    } finally {
      client.close();
    }
  });

  test("BoardSessionPool shares one socket across concurrent calls, reconnects on drop, closes on idle, and emits live presence", async () => {
    const pool = new BoardSessionPool({
      url: baseUrl,
      token: OWNER_TOKEN,
      idleMs: 450,
      presenceRepeatMs: 100,
    });
    const client = createPlenaryClient({ url: baseUrl, token: OWNER_TOKEN, pool });

    // Open a second raw WS client to observe presence frames relayed by the server
    const receivedPresence = [];
    const observerWs = new WebSocket(client.wsUrl);
    await new Promise((resolve, reject) => {
      observerWs.onopen = () => {
        observerWs.send(JSON.stringify({
          t: "hello", v: 1, token: EDITOR_TOKEN, board: boardId, since: 0, client: "observer-1",
        }));
      };
      observerWs.onmessage = e => {
        const msg = JSON.parse(String(e.data));
        if (msg.t === "welcome") resolve(undefined);
        if (msg.t === "presence") {
          for (const item of msg.batch ?? []) receivedPresence.push(item);
        }
      };
      observerWs.onerror = reject;
    });

    try {
      // 4 concurrent calls on the same board share ONE socket (never hitting MAX_TAB_CONNS = 2)
      const results = await Promise.all([
        client.readBoard({ board: boardId }),
        client.readBoard({ board: boardId }),
        client.listFrames({ board: boardId }),
        client.addElements({
          board: boardId,
          elements: [{ id: "pres-box", type: "rectangle", x: 100, y: 200, width: 120, height: 80 }],
        }),
      ]);
      expect(results[3].ids).toEqual(["pres-box"]);
      expect(pool.size).toBe(1);

      // Presence was sent on write and repeated while open, without creating any log entries
      const seqAfterWrite = results[3].seq;
      await new Promise(r => setTimeout(r, 280));
      const cursors = receivedPresence.filter(p => p.k === "cursor");
      const selects = receivedPresence.filter(p => p.k === "select");
      expect(cursors.length).toBeGreaterThanOrEqual(2); // initial + at least one repeat
      expect(selects.length).toBeGreaterThanOrEqual(2);
      expect(selects.some(s => Array.isArray(s.ids) && s.ids.includes("pres-box"))).toBe(true);
      expect(cursors[0].x).toBe(160); // 100 + 120/2
      expect(cursors[0].y).toBe(240); // 200 + 80/2

      // Confirm presence created no log entries
      const checkSeq = await client.readBoard({ board: boardId });
      expect(checkSeq.seq).toBe(seqAfterWrite);

      // Drop the underlying socket and verify the pool reconnects cleanly on next call
      const sess = pool.getSession(boardId);
      sess.ws?.close(4000, "simulated drop");
      await new Promise(r => setTimeout(r, 50));
      const afterDrop = await client.readBoard({ board: boardId });
      expect(afterDrop.elements.some(e => e.id === "pres-box")).toBe(true);

      // Idle close after idleMs (450ms)
      await new Promise(r => setTimeout(r, 550));
      expect(pool.size).toBe(0);

      // Viewer-role session sends NO presence
      const viewerPool = new BoardSessionPool({ url: baseUrl, token: VIEWER_TOKEN, idleMs: 500 });
      try {
        await viewerPool.withSession(boardId, async s => {
          expect(s.replica.role).toBe("viewer");
          expect(s.sendCursor(10, 20)).toBe(false);
          expect(s.sendSelect("board", ["pres-box"])).toBe(false);
          expect(s.sendPreview("board", [{ id: "pres-box" }])).toBe(false);
        });
      } finally {
        viewerPool.close();
      }
    } finally {
      observerWs.close();
      pool.close();
    }
  });

  test("full comment lifecycle: add with spot, list filters & world coords & detached, edit, react, move, resolve, reopen, delete, forbidden", async () => {
    const owner = createPlenaryClient({ url: baseUrl, token: OWNER_TOKEN });
    const editor = createPlenaryClient({ url: baseUrl, token: EDITOR_TOKEN });
    try {
      await owner.addElements({
        board: boardId,
        elements: [
          { id: "c-frame", type: "frame", name: "Review Frame", x: 0, y: 0, width: 500, height: 400 },
          { id: "c-box-spot", type: "rectangle", frameId: "c-frame", x: 100, y: 100, width: 200, height: 100 },
          { id: "c-box-plain", type: "rectangle", frameId: "c-frame", x: 350, y: 100, width: 100, height: 80 },
          { id: "c-box-del", type: "rectangle", x: 700, y: 100, width: 80, height: 80 },
        ],
      });

      const seqBeforeComments = (await owner.readBoard({ board: boardId })).seq;

      // 1. Thread with spot on element
      const tSpot = await owner.addComment({
        board: boardId,
        text: "Check alignment @Bo",
        element: "c-box-spot",
        x: 100,
        y: 100,
        spot: { x: 0.5, y: 0.25 },
      });
      // 2. Thread without spot on element -> top-right of bounds (350+100=450, 100)
      const tPlain = await owner.addComment({
        board: boardId,
        text: "Plain anchor comment",
        element: "c-box-plain",
        x: 350,
        y: 100,
      });
      // 3. Thread on element that will be deleted -> detached: true with stored x, y
      const tDetached = await owner.addComment({
        board: boardId,
        text: "Will detach @alice",
        element: "c-box-del",
        x: 740,
        y: 140,
      });
      await owner.deleteElements({ board: boardId, ids: ["c-box-del"] });

      // Reply + edit + react (on: true then false) + move + resolve + reopen
      const reply = await owner.addComment({ board: boardId, thread: tSpot.thread, text: "Follow-up note" });
      await owner.editComment({ board: boardId, comment: reply.id, text: "Edited follow-up" });
      await owner.reactComment({ board: boardId, comment: tSpot.id, emoji: "👍", on: true });
      await owner.reactComment({ board: boardId, comment: tSpot.id, emoji: "🔥", on: true });
      await owner.reactComment({ board: boardId, comment: tSpot.id, emoji: "🔥", on: false });
      await owner.resolveComment({ board: boardId, thread: tPlain.thread });

      // Editor trying to edit owner's comment -> server refuses with forbidden
      await expect(editor.editComment({ board: boardId, comment: tSpot.id, text: "hijack" }))
        .rejects.toMatchObject({ code: "forbidden" });

      // List all: check world coords and detached flag
      const all = await owner.listComments({ board: boardId, status: "all", sinceSeq: seqBeforeComments });
      const spotItem = all.threads.find(t => t.id === tSpot.thread);
      expect(spotItem.x).toBe(200); // 100 + 0.5 * 200
      expect(spotItem.y).toBe(125); // 100 + 0.25 * 100
      expect(spotItem.detached).toBe(false);
      expect(spotItem.comments[0].reactions).toEqual({ "👍": ["dev:ada"] });
      expect(spotItem.comments[1].text).toBe("Edited follow-up");

      const plainItem = all.threads.find(t => t.id === tPlain.thread);
      expect(plainItem.x).toBe(450); // top-right: 350 + 100
      expect(plainItem.y).toBe(100);
      expect(plainItem.detached).toBe(false);

      const detItem = all.threads.find(t => t.id === tDetached.thread);
      expect(detItem.x).toBe(740);
      expect(detItem.y).toBe(140);
      expect(detItem.detached).toBe(true);

      // Filter by status, frameId, and case-insensitive mention
      const resolvedOnly = await owner.listComments({ board: boardId, status: "resolved" });
      expect(resolvedOnly.threads.map(t => t.id)).toEqual([tPlain.thread]);

      const frameOnly = await owner.listComments({ board: boardId, frameId: "c-frame" });
      expect(frameOnly.threads.map(t => t.id).sort()).toEqual([tPlain.thread, tSpot.thread].sort());

      const mentionBo = await owner.listComments({ board: boardId, mention: "bo" });
      expect(mentionBo.threads.map(t => t.id)).toEqual([tSpot.thread]);

      // Reopen, move, delete reply
      await owner.reopenComment({ board: boardId, thread: tPlain.thread });
      await owner.moveComment({ board: boardId, thread: tPlain.thread, x: 55, y: 66 });
      await owner.deleteComment({ board: boardId, comment: reply.id });

      const afterOps = await owner.listComments({ board: boardId, status: "open" });
      const movedPlain = afterOps.threads.find(t => t.id === tPlain.thread);
      expect(movedPlain.x).toBe(55);
      expect(movedPlain.y).toBe(66);
      expect(movedPlain.resolved).toBeUndefined();
    } finally {
      owner.close();
      editor.close();
    }
  });

  test("applyBoardTransaction validates atomically, enforces MAX_OP_BYTES, rejects unknown keys, and commits cleanly", async () => {
    const client = createPlenaryClient({ url: baseUrl, token: OWNER_TOKEN });
    try {
      // Reject unknown key
      const badTxParams = {
        board: boardId,
        add: [{ id: "tx-bad", type: "rectangle" }],
        unknownTxOption: true,
      };
      await expect(client.applyBoardTransaction(badTxParams)).rejects.toMatchObject({ code: "bad-request" });

      // Setup base element + thread
      await client.addElements({
        board: boardId,
        elements: [
          { id: "tx-up", type: "rectangle", x: 0, y: 0, width: 80, height: 40 },
          { id: "tx-del", type: "rectangle", x: 100, y: 0, width: 80, height: 40 },
        ],
      });
      const th = await client.addComment({ board: boardId, text: "Tx thread", x: 10, y: 10 });

      // Reject missing thread before writing any elements
      const seqBeforeFail = (await client.readBoard({ board: boardId })).seq;
      await expect(client.applyBoardTransaction({
        board: boardId,
        add: [{ id: "tx-never-written", type: "rectangle" }],
        commentReply: [{ thread: "no-such-thread", text: "nope" }],
      })).rejects.toMatchObject({ code: "not-found" });
      expect((await client.readBoard({ board: boardId })).seq).toBe(seqBeforeFail);

      // Reject batch > MAX_OP_BYTES with too-large and write nothing
      const hugeText = "X".repeat(MAX_OP_BYTES);
      await expect(client.applyBoardTransaction({
        board: boardId,
        add: [{ id: "tx-huge", type: "text", text: hugeText }],
      })).rejects.toMatchObject({ code: "too-large" });
      expect((await client.readBoard({ board: boardId })).seq).toBe(seqBeforeFail);

      // Valid atomic transaction: add + update (with baseVersion) + delete + commentReply
      const tx = await client.applyBoardTransaction({
        board: boardId,
        add: [{ id: "tx-new", type: "ellipse", x: 200, y: 200, width: 60, height: 60 }],
        update: [{ id: "tx-up", baseVersion: 1, x: 42 }],
        delete: [{ id: "tx-del", baseVersion: 1 }],
        commentReply: [{ thread: th.thread, text: "Applied in tx!" }],
      });
      expect(tx.addedIds).toEqual(["tx-new"]);
      expect(tx.updatedIds).toEqual(["tx-up"]);
      expect(tx.deletedIds).toEqual(["tx-del"]);
      expect(tx.replies.length).toBe(1);

      const synced = await client.readBoard({ board: boardId });
      expect(synced.elements.find(e => e.id === "tx-new")).toBeTruthy();
      expect(synced.elements.find(e => e.id === "tx-up")?.x).toBe(42);
      expect(synced.elements.find(e => e.id === "tx-del")).toBeUndefined();
      const syncedTh = synced.comments.find(c => c.id === th.thread);
      // Transactions are recorded as AI runs by default, and their replies carry the run's footer.
      expect(tx.aiRunRecorded).toBe(true);
      expect(syncedTh.comments.some(c => c.text === `Applied in tx!\n[ai-run:${tx.aiRunId}]`)).toBe(true);
    } finally {
      client.close();
    }
  });

  test("manage_versions create writes appState.herdr (parseSnapshotHerdr compatible) and restore diffs elements & settings while preserving notes/comments/moderation", async () => {
    const client = createPlenaryClient({ url: baseUrl, token: OWNER_TOKEN });
    try {
      const b = (await client.createBoard({ title: "Restore Test Board", memberRole: "editor" })).board.id;
      await client.manageLayers({ board: b, action: "create", id: "layer-ui", name: "UI Layer" });
      await client.addElements({
        board: b,
        elements: [
          { id: "keep-same", type: "rectangle", x: 10, y: 10, width: 50, height: 50 },
          { id: "will-change", type: "rectangle", x: 100, y: 10, width: 50, height: 50 },
        ],
      });
      const v1 = await client.manageVersions({ board: b, action: "create", label: "Checkpoint 1" });
      const fetched = await client.manageVersions({ board: b, action: "get", versionId: v1.version.id });

      // Agent-made snapshot passes web's parseSnapshotHerdr and returns the board's real layers!
      const parsedHerdr = parseSnapshotHerdr(fetched.version.snapshot);
      expect(parsedHerdr).not.toBeNull();
      expect(parsedHerdr?.layers.map(l => l.id)).toEqual(["base", "layer-ui"]);

      // Mutate board, add note, add comment, set moderation, and add views/grid/timeline that did not exist in Checkpoint 1
      await client.updateElements({ board: b, updates: [{ id: "will-change", x: 999 }] });
      await client.addElements({ board: b, elements: [{ id: "extra-el", type: "ellipse", x: 300, y: 300 }] });
      await client.manageLayers({ board: b, action: "create", id: "layer-temp", name: "Temp" });
      await client.manageViews({ board: b, action: "create", id: "view-temp", name: "Temp View" });
      await client.pool.withSession(b, s => s.commitOp("board", {
        appState: {
          grid: 24,
          timeline: { duration: 8000, cues: [{ id: "c1", at: 1000, label: "Beat" }] },
        },
      }));
      const note = await client.addNote({ board: b, text: "Keep this note", x: 10, y: 400 });
      const comm = await client.addComment({ board: b, text: "Keep this comment", x: 20, y: 20 });
      await client.setModeration({ board: b, locked: true, mutedUsers: ["dev:bo"] });

      // Malformed snapshot (bad timeline.cues entry) is refused before any write
      const badCueVer = await client.manageVersions({
        board: b,
        action: "create",
        label: "Bad Cues",
        snapshot: {
          elements: [],
          appState: { herdr: { timeline: { duration: 1000, cues: [{ id: "", at: -5, label: 123 }] } } },
        },
      });
      const seqBeforeBadRestore = (await client.readBoard({ board: b })).seq;
      await expect(client.manageVersions({ board: b, action: "restore", versionId: badCueVer.version.id }))
        .rejects.toMatchObject({ code: "bad-request" });
      expect((await client.readBoard({ board: b })).seq).toBe(seqBeforeBadRestore);

      // Restore Checkpoint 1 (which predates views, grid, and timeline)
      const restored = await client.manageVersions({ board: b, action: "restore", versionId: v1.version.id });
      expect(restored.ok).toBe(true);
      expect(restored.restoredIds).toEqual(["will-change"]); // keep-same was untouched!
      expect(restored.deletedIds).toEqual(["extra-el"]);
      expect(restored.restoredSettings).toEqual(expect.arrayContaining(["layers", "views", "timeline", "grid"]));

      const after = await client.readBoard({ board: b });
      expect(after.elements.find(e => e.id === "will-change")?.x).toBe(100);
      expect(after.elements.find(e => e.id === "will-change")?.version).toBeGreaterThan(2);
      expect(after.elements.find(e => e.id === "extra-el")).toBeUndefined();
      expect(after.appState.layers.map(l => l.id)).toEqual(["base", "layer-ui"]);
      expect(after.appState.views).toEqual([]);
      expect(after.appState.grid).toBe(0);
      expect(after.appState.timeline).toEqual({ duration: 4000 });
      // Notes, comments, and moderation are untouched
      expect(after.notes.some(n => n.id === note.id)).toBe(true);
      expect(after.comments.some(c => c.id === comm.thread)).toBe(true);
      expect(after.appState.moderation).toEqual({ locked: true, mutedUsers: ["dev:bo"] });
    } finally {
      client.close();
    }
  });

  test("watchEvents cancellation via MCP notifications/cancelled ends wait without closing shared session", async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const responses = [];
    stdout.on("data", chunk => {
      for (const line of chunk.toString("utf8").split("\n").filter(Boolean)) {
        responses.push(JSON.parse(line));
      }
    });

    const serverDone = runStdioServer({
      stdin,
      stdout,
      stderr,
      env: { PLENARY_URL: baseUrl, PLENARY_TOKEN: OWNER_TOKEN },
    });

    // 1. Start a long watch_events (id 1)
    stdin.write(JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "watch_events", arguments: { board: boardId, timeoutMs: 30_000, filter: "comments" } },
    }) + "\n");

    await new Promise(r => setTimeout(r, 120));

    // 2. Cancel id 1 via notifications/cancelled
    stdin.write(JSON.stringify({
      jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1, reason: "stop watching" },
    }) + "\n");

    // 3. Immediately call read_board (id 2) on the same shared session
    stdin.write(JSON.stringify({
      jsonrpc: "2.0", id: 2, method: "tools/call",
      params: { name: "read_board", arguments: { board: boardId } },
    }) + "\n");

    stdin.end();
    await serverDone;

    expect(responses.some(r => r.id === 1)).toBe(false); // cancelled suppressed
    const r2 = responses.find(r => r.id === 2);
    expect(r2).toBeDefined();
    expect(r2.result.isError).toBeUndefined();
    expect(JSON.parse(r2.result.content[0].text).board).toBe(boardId);
  });

  test("runStdioServer exits promptly on stdin end even with an active long watch_events", async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();

    const serverDone = runStdioServer({
      stdin,
      stdout,
      stderr,
      env: { PLENARY_URL: baseUrl, PLENARY_TOKEN: OWNER_TOKEN },
    });

    stdin.write(JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "watch_events", arguments: { board: boardId, timeoutMs: 30_000, filter: "comments" } },
    }) + "\n");

    await new Promise(r => setTimeout(r, 120));
    const t0 = Date.now();
    stdin.end();
    await serverDone;
    expect(Date.now() - t0).toBeLessThan(3_000);
  });

  test("real subprocesses (plenary-mcp.js & plenary-cli.js): PNG upload, place, download identical bytes, comments, diff, tx, restore, and watch_events from second client", async () => {
    const tmpFile = join(dataDir, "sample.png");
    writeFileSync(tmpFile, TINY_PNG);

    // 1. Run plenary-cli.js subprocess to upload PNG, check_layout alias, and read-diff
    const cliEnv = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      PLENARY_URL: baseUrl,
      PLENARY_TOKEN: OWNER_TOKEN,
    };

    const runCliSub = async args => {
      const p = Bun.spawn([process.execPath, CLI_SCRIPT, ...args], {
        env: cliEnv,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [out, err, code] = await Promise.all([
        new Response(p.stdout).text(),
        new Response(p.stderr).text(),
        p.exited,
      ]);
      return { out, err, code };
    };

    const upCli = await runCliSub(["upload-blob", "--board", boardId, "--file", tmpFile]);
    expect(upCli.code).toBe(0);
    expect(upCli.err).toBe("");
    const upJson = JSON.parse(upCli.out);
    expect(upJson).toEqual({
      fileId: TINY_PNG_SHA1,
      mimeType: "image/png",
      bytes: TINY_PNG.byteLength,
      created: true,
    });

    // Place the uploaded PNG via CLI add-elements, then download identical bytes via client.downloadBlob
    const placeCli = await runCliSub([
      "add-elements", "--board", boardId, "--elements",
      JSON.stringify([{ id: "placed-png", type: "image", fileId: TINY_PNG_SHA1, x: 50, y: 50, width: 100, height: 100 }]),
    ]);
    expect(placeCli.code).toBe(0);

    const downloader = createPlenaryClient({ url: baseUrl, token: OWNER_TOKEN });
    try {
      const downloaded = await downloader.downloadBlob({ board: boardId, fileId: TINY_PNG_SHA1 });
      expect(Buffer.from(downloaded).equals(TINY_PNG)).toBe(true);
    } finally {
      downloader.close();
    }

    // Verify check_layout snake_case alias works as subprocess
    const layoutCli = await runCliSub(["check_layout", "--board", boardId]);
    expect(layoutCli.code).toBe(0);

    // 2. Spawn real plenary-mcp.js subprocess for live watch_events + read_diff + manage_comments + transaction + version restore
    const mcp = Bun.spawn([process.execPath, MCP_SCRIPT], {
      env: cliEnv,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    const reader = mcp.stdout.getReader();
    const decoder = new TextDecoder();
    let stdoutBuf = "";
    const pendingLines = [];
    const readNextJson = async () => {
      while (pendingLines.length === 0) {
        const { done, value } = await reader.read();
        if (done) throw new Error("MCP stdout closed unexpectedly");
        stdoutBuf += decoder.decode(value, { stream: true });
        for (;;) {
          const nl = stdoutBuf.indexOf("\n");
          if (nl < 0) break;
          const line = stdoutBuf.slice(0, nl).trim();
          stdoutBuf = stdoutBuf.slice(nl + 1);
          if (line) pendingLines.push(JSON.parse(line));
        }
      }
      return pendingLines.shift();
    };
    const sendMcp = obj => mcp.stdin.write(JSON.stringify(obj) + "\n");

    // Initialize + tools/list
    sendMcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MCP_PROTOCOL_VERSION, clientInfo: { name: "v4-test", version: "1.0" }, capabilities: {} } });
    const initResp = await readNextJson();
    expect(initResp.result.serverInfo.version).toBe("0.4.0");

    sendMcp({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const listResp = await readNextJson();
    expect(listResp.result.tools.length).toBe(43);

    // Read current seq before watching
    sendMcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "read_board", arguments: { board: boardId } } });
    const rbResp = await readNextJson();
    const startSeq = JSON.parse(rbResp.result.content[0].text).seq;

    // Start watch_events on MCP subprocess, then have a SECOND client (editor) post a comment
    sendMcp({
      jsonrpc: "2.0", id: 4, method: "tools/call",
      params: { name: "watch_events", arguments: { board: boardId, sinceSeq: startSeq, timeoutMs: 10_000, filter: "comments" } },
    });

    const secondClient = createPlenaryClient({ url: baseUrl, token: EDITOR_TOKEN });
    let commentFromSecond;
    try {
      await new Promise(r => setTimeout(r, 100));
      commentFromSecond = await secondClient.addComment({ board: boardId, text: "Hey @ada from second client!", x: 12, y: 34 });
    } finally {
      secondClient.close();
    }

    const watchResp = await readNextJson();
    expect(watchResp.id).toBe(4);
    expect(watchResp.result.isError).toBeUndefined();
    const watchData = JSON.parse(watchResp.result.content[0].text);
    expect(watchData.timedOut).toBe(false);
    expect(watchData.events.length).toBeGreaterThanOrEqual(1);
    expect(watchData.events[0].kind).toBe("comments");
    expect(watchData.events[0].op.text).toBe("Hey @ada from second client!");

    // Consecutive watch_events with returned seq neither skips nor repeats
    sendMcp({
      jsonrpc: "2.0", id: 5, method: "tools/call",
      params: { name: "watch_events", arguments: { board: boardId, sinceSeq: watchData.seq, timeoutMs: 50, filter: "comments" } },
    });
    const watch2 = JSON.parse((await readNextJson()).result.content[0].text);
    expect(watch2.timedOut).toBe(true);
    expect(watch2.events).toEqual([]);

    // read_diff via MCP
    sendMcp({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "read_diff", arguments: { board: boardId, sinceSeq: startSeq } } });
    const diffData = JSON.parse((await readNextJson()).result.content[0].text);
    expect(diffData.complete).toBe(true);
    expect(diffData.records.some(r => r.op.id === commentFromSecond.id)).toBe(true);

    // apply_board_transaction + manage_comments + manage_versions (create + restore) via MCP
    sendMcp({
      jsonrpc: "2.0", id: 7, method: "tools/call",
      params: {
        name: "apply_board_transaction",
        arguments: {
          board: boardId,
          add: [{ id: "mcp-tx-rect", type: "rectangle", x: 10, y: 10, width: 80, height: 40 }],
          commentReply: [{ thread: commentFromSecond.thread, text: "MCP reply" }],
        },
      },
    });
    const txData = JSON.parse((await readNextJson()).result.content[0].text);
    expect(txData.addedIds).toEqual(["mcp-tx-rect"]);
    expect(txData.replies.length).toBe(1);

    sendMcp({
      jsonrpc: "2.0", id: 8, method: "tools/call",
      params: { name: "manage_comments", arguments: { board: boardId, action: "resolve", thread: commentFromSecond.thread } },
    });
    const resData = JSON.parse((await readNextJson()).result.content[0].text);
    expect(resData.action).toBe("resolve");

    sendMcp({
      jsonrpc: "2.0", id: 9, method: "tools/call",
      params: { name: "manage_versions", arguments: { board: boardId, action: "create", label: "MCP V1" } },
    });
    const verData = JSON.parse((await readNextJson()).result.content[0].text);
    sendMcp({
      jsonrpc: "2.0", id: 10, method: "tools/call",
      params: { name: "manage_versions", arguments: { board: boardId, action: "restore", versionId: verData.version.id } },
    });
    const restoreData = JSON.parse((await readNextJson()).result.content[0].text);
    expect(restoreData.ok).toBe(true);

    // End stdin -> MCP server closes its session pool and exits cleanly with 0
    mcp.stdin.end();
    const [stderrText, exitCode] = await Promise.all([
      new Response(mcp.stderr).text(),
      mcp.exited,
    ]);
    expect(exitCode).toBe(0);
    expect(stderrText).toBe("");
  }, 25_000);
});
