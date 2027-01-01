// The agent tools are split into scripts/lib modules behind two facades, plenary-client.js and plenary-mcp.js.
// These tests pin what the facades expose, and the rules that keep the modules independent of them.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import * as clientFacade from "../../scripts/plenary-client.js";
import * as mcpFacade from "../../scripts/plenary-mcp.js";
import { extractCssTokens, rasterizeHtml } from "../../scripts/artboard-rasterizer.js";
import { decodeAstBlob } from "../../scripts/lib/artboard-client.js";
import { resolveCredentials } from "../../scripts/lib/credentials.js";
import { normalizeElement } from "../../scripts/lib/elements.js";
import { PlenaryError as LibPlenaryError } from "../../scripts/lib/errors.js";
import { TOOL_METHODS } from "../../scripts/lib/mcp-tools.js";
import { createPublicApiClient } from "../../scripts/lib/public-api-client.js";
import { BoardSessionPool } from "../../scripts/lib/session-pool.js";
import { normalizeBaseUrl } from "../../scripts/lib/urls.js";
import { assertBoardId } from "../../scripts/lib/validate.js";
import { changelogReply } from "../../scripts/lib/write-changelog.js";

const { createPlenaryClient, PlenaryError } = clientFacade;
const { executeTool, TOOLS } = mcpFacade;

const SCRIPTS = resolve(import.meta.dir, "../../scripts");
const LIB_FILES = readdirSync(join(SCRIPTS, "lib")).filter(f => f.endsWith(".js")).sort();
const FACADES = [join(SCRIPTS, "plenary-client.js"), join(SCRIPTS, "plenary-mcp.js")];

const CLIENT_EXPORTS = [
  "BoardSessionPool", "DEFAULT_IDLE_MS", "DEFAULT_PLENARY_URL", "DEFAULT_PRESENCE_REPEAT_MS", "DEFAULT_TIMEOUT_MS",
  "MAX_CHUNK_BYTES", "PlenaryError", "UI_AST_LAYOUT_KEYS", "UI_AST_STYLE_KEYS", "assertBoardId",
  "chunkElementsForOps", "createPlenaryClient", "decodeAstBlob", "deepMergePatchObject", "encodeAstBlob",
  "getCredentialsPath", "normalizeBaseUrl", "normalizeElement", "parseRestoreSnapshot", "readCredentials",
  "reconcileAddedContainers", "redactUrl", "removeServerCredentials", "resolveCommentCoords", "resolveCredentials",
  "saveServerCredentials", "toWsUrl", "validateAnim", "validateBinding", "validateCrop", "writeCredentials",
];

const MCP_EXPORTS = [
  "MAX_LINE_BYTES", "MCP_PROTOCOL_VERSION", "SERVER_INFO", "SUPPORTED_PROTOCOL_VERSIONS", "TOOLS", "createMcpHandler",
  "executeTool", "runStdioServer",
];

const CLIENT_KEYS = [
  "addComment", "addElements", "addLinkCard", "addMermaid", "addNote", "applyBoardTransaction", "baseUrl",
  "checkLayout", "close", "createBoard", "createShareLink", "deleteComment", "deleteElements", "downloadAstBlob",
  "downloadBlob", "duplicateArtboard", "editComment", "exportArtboardCode", "exportComplianceData", "gdprEraseUser",
  "getAudit", "getDesignContext", "lintDesign", "listAiRuns", "listBoards", "listComments", "listFrames",
  "manageApiTokens", "manageComments", "manageComponents", "manageLayers", "manageOrg", "manageSpaces",
  "manageTokens", "manageVersions", "manageViews", "manageWebhooks", "moveComment", "patchArtboardNodes", "pool",
  "reactComment", "readArtboard", "readBoard", "readDiff", "renderFramePreview", "reopenComment", "resolveComment",
  "rollbackAiRun", "setAnimation", "setModeration", "updateElements", "uploadAstBlob", "uploadBlob", "upsertArtboard",
  "watchEvents", "wsUrl",
];

const TOOL_NAMES = [
  "list_boards", "create_board", "create_share_link", "get_audit", "read_board", "check_layout", "add_elements",
  "add_mermaid", "add_note", "add_comment", "update_elements", "delete_elements", "set_animation", "manage_layers",
  "add_link_card", "list_frames", "manage_views", "set_moderation", "manage_versions", "manage_spaces", "manage_org",
  "export_compliance_data", "gdpr_erase_user", "apply_board_transaction", "manage_comments", "read_diff",
  "watch_events", "upload_blob", "upsert_artboard", "patch_artboard_nodes", "render_frame_preview", "manage_tokens",
  "lint_design", "rollback_ai_run", "export_artboard_code", "read_artboard", "get_design_context",
  "manage_components", "duplicate_artboard", "list_ai_runs", "manage_api_tokens", "manage_webhooks",
];

/** What `fn` throws or rejects with. @param {() => unknown} fn */
async function thrownBy(fn) {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  throw new Error("expected a throw");
}

const makeClient = () => createPlenaryClient({ url: "http://127.0.0.1:1", token: "t" });

describe("facades", () => {
  test("plenary-client.js exports exactly its 31 names", () => {
    expect(CLIENT_EXPORTS).toHaveLength(31);
    expect(Object.keys(clientFacade).sort()).toEqual([...CLIENT_EXPORTS].sort());
  });

  test("plenary-mcp.js exports exactly its 8 names", () => {
    expect(MCP_EXPORTS).toHaveLength(8);
    expect(Object.keys(mcpFacade).sort()).toEqual([...MCP_EXPORTS].sort());
  });

  test("createPlenaryClient returns exactly its 56 keys", () => {
    const client = makeClient();
    try {
      expect(CLIENT_KEYS).toHaveLength(56);
      expect(Object.keys(client).sort()).toEqual([...CLIENT_KEYS].sort());
      expect("recordAiRunEntry" in client).toBe(false);
    } finally {
      client.close();
    }
  });
});

describe("MCP tools", () => {
  test("the 42 tools keep their names and order", () => {
    expect(TOOL_NAMES).toHaveLength(42);
    expect(TOOLS.map(t => t.name)).toEqual(TOOL_NAMES);
  });

  test("every tool dispatches to its own client method", async () => {
    expect([...TOOL_METHODS.keys()].sort()).toEqual([...TOOL_NAMES].sort());
    expect(new Set(TOOL_METHODS.values()).size).toBe(TOOL_NAMES.length);
    const client = makeClient();
    client.close();
    const signal = new AbortController().signal;
    for (const name of TOOL_NAMES) {
      const method = name.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
      expect(typeof client[method]).toBe("function");
      const calls = [];
      await executeTool({ [method]: async args => { calls.push(args); } }, name, { board: "b" }, { signal });
      expect(calls).toEqual([{ board: "b", signal }]);
    }
  });

  test("an unknown tool, or the name of an inherited property, throws unknown-tool", async () => {
    for (const name of ["nope", "constructor", "toString", "__proto__", "listBoards"]) {
      const err = await thrownBy(() => executeTool({}, name));
      expect(err).toBeInstanceOf(PlenaryError);
      expect(err.code).toBe("unknown-tool");
    }
  });
});

describe("PlenaryError", () => {
  test("is one class, wherever it is thrown", async () => {
    expect(PlenaryError).toBe(LibPlenaryError);
    const publicApi = createPublicApiClient({ requestJson: async () => ({}), publicApiToken: "t" });
    /** @type {Record<string, () => unknown>} */
    const throwers = {
      urls: () => normalizeBaseUrl(""),
      validate: () => assertBoardId("not a board id"),
      elements: () => normalizeElement({ type: "nope" }),
      credentials: () => resolveCredentials({ url: "ftp://example.com", token: "t" }),
      sessionPool: () => new BoardSessionPool({ url: "", token: "t" }),
      artboardClient: () => decodeAstBlob(new Uint8Array(), "0".repeat(64)),
      publicApiClient: () => publicApi.methods.manageWebhooks({ action: "nope" }),
      writeChangelog: () => changelogReply({ replyToThreadId: "", footer: false }),
      rasterizer: () => rasterizeHtml({ html: "", width: 10, height: 10 }),
    };
    for (const [from, fn] of Object.entries(throwers)) {
      const err = await thrownBy(fn);
      expect([from, err instanceof PlenaryError, err.name]).toEqual([from, true, "PlenaryError"]);
    }
  });
});

describe("scripts/lib modules", () => {
  test("each one imports on its own in a fresh process", async () => {
    expect(LIB_FILES.length).toBeGreaterThan(0);
    const results = await Promise.all(LIB_FILES.map(async file => {
      const proc = Bun.spawn(
        [process.execPath, "--no-env-file", "-e", `await import(${JSON.stringify(join(SCRIPTS, "lib", file))});`],
        { stdout: "pipe", stderr: "pipe" },
      );
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
      ]);
      return { file, code, stdout, stderr };
    }));
    expect(results).toEqual(LIB_FILES.map(file => ({ file, code: 0, stdout: "", stderr: "" })));
  }, 30_000);

  test("neither they nor the rasterizer import a facade", () => {
    const transpiler = new Bun.Transpiler({ loader: "js" });
    const files = [...LIB_FILES.map(f => join(SCRIPTS, "lib", f)), join(SCRIPTS, "artboard-rasterizer.js")];
    for (const file of files) {
      const targets = transpiler.scanImports(readFileSync(file, "utf8"))
        .filter(i => i.path.startsWith("."))
        .map(i => resolve(dirname(file), i.path));
      expect([file, targets.filter(t => FACADES.includes(t))]).toEqual([file, []]);
    }
  });
});

describe("extractCssTokens", () => {
  test("keeps a box-shadow padded with a tab or newline, trimmed", () => {
    const shadow = "0 1px 2px rgba(0, 0, 0, 0.5)";
    expect(extractCssTokens({ "--a": `\t${shadow}`, "--b": `${shadow}\n`, shadow: { card: `\n${shadow}\t` } }))
      .toEqual({ "--a": shadow, "--b": shadow, "--shadow-card": shadow });
  });

  test("keeps a color padded with a newline, trimmed", () => {
    expect(extractCssTokens({ "--brand": "\n#ff0000\n" })).toEqual({ "--brand": "#ff0000" });
  });

  test("skips url(...) values, other rejected values, designMd and prototype keys", () => {
    const tokens = JSON.parse(`{
      "--bg": "url(https://example.com/x.png)", "--pad": "\\turl(x)\\n", "--inner": "red\\nblue", "--empty": "  ",
      "designMd": "red", "__proto__": { "x": "red" }, "constructor": "red", "prototype": "red",
      "nested": { "designMd": "red", "constructor": "red", "ok": "blue" }
    }`);
    expect(extractCssTokens(tokens)).toEqual({ "--nested-designMd": "red", "--nested-ok": "blue" });
  });
});
