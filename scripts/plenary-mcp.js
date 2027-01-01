#!/usr/bin/env bun
// @ts-check
// Plenary MCP Server v4 (JSON-RPC 2.0 over stdio).
// Exposes Plenary HTTP Admin API & Protocol v1.1 board operations as 42 MCP tools.
// Never writes non-JSON-RPC output to stdout; diagnostics go to stderr only.

import { TOOL_METHODS, TOOLS } from "./lib/mcp-tools.js";
import { BoardSessionPool, createPlenaryClient, PlenaryError, resolveCredentials } from "./plenary-client.js";

export const MCP_PROTOCOL_VERSION = "2024-11-05";
export const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2024-11-05", "2025-03-26", "2025-06-18"]);
export const SERVER_INFO = { name: "plenary-mcp", version: "0.4.0" };
export const MAX_LINE_BYTES = 16 * 1024 * 1024; // 16 MiB cap on a single JSON-RPC line

export { TOOLS };

const TOOL_NAMES = new Set(TOOLS.map(t => t.name));

/**
 * Dispatch one MCP tool call against a Plenary client instance.
 * @param {any} client
 * @param {string} name
 * @param {Record<string, any>} [args]
 * @param {{ signal?: AbortSignal }} [opts]
 */
export async function executeTool(client, name, args = {}, { signal } = {}) {
  const withSig = { ...(args ?? {}), ...(signal ? { signal } : {}) };
  const method = TOOL_METHODS.get(name);
  if (method === undefined) throw new PlenaryError(`Unknown tool: ${name}`, { code: "unknown-tool" });
  return client[method](withSig);
}

const okResp = (id, result) => ({ jsonrpc: "2.0", id, result });
const errResp = (id, code, message, data) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message, ...(data !== undefined ? { data } : {}) },
});

/**
 * Create a JSON-RPC 2.0 request handler for the Plenary MCP server.
 * Supports concurrent dispatch and `notifications/cancelled` via per-request AbortControllers.
 * Returns `null` for notifications, client responses, and cancelled requests.
 * @param {{ env?: Record<string, string | undefined>, clientFactory?: () => any }} [opts]
 */
export function createMcpHandler({ env = process.env, clientFactory } = {}) {
  /** @type {Map<string|number, AbortController>} */
  const active = new Map();
  /** @type {Set<AbortController>} */
  const activeWatches = new Set();
  /** @type {{ url: string, token: string, pool: BoardSessionPool, client: any } | null} */
  let cached = null;

  const closePool = () => {
    if (cached) {
      try { cached.pool.close(); } catch { /* ignore */ }
      cached = null;
    }
  };

  const getClient = () => {
    if (clientFactory) return clientFactory();
    const creds = resolveCredentials({ env });
    if (creds.expired) {
      closePool();
      throw new PlenaryError("Credentials expired — run 'plenary login' to re-authenticate.", { code: "auth-expired" });
    }
    if (!creds.token) {
      closePool();
      throw new PlenaryError("Not authenticated — run 'plenary login' (or set PLENARY_URL and PLENARY_TOKEN).", { code: "config-error" });
    }
    const resolvedUrl = creds.url ?? "";
    const resolvedToken = creds.token;
    if (cached && cached.url === resolvedUrl && cached.token === resolvedToken && !cached.pool.closed) {
      return cached.client;
    }
    closePool();
    const pool = new BoardSessionPool({
      url: creds.url ?? undefined,
      token: resolvedToken,
      clientName: "plenary-mcp",
    });
    const client = createPlenaryClient({
      url: creds.url ?? undefined,
      token: resolvedToken,
      apiToken: env?.PLENARY_API_TOKEN,
      clientName: "plenary-mcp",
      pool,
    });
    cached = { url: resolvedUrl, token: resolvedToken, pool, client };
    return client;
  };

  async function handleMessage(msg) {
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
      return errResp(null, -32600, "Invalid Request");
    }

    // L13: Ignore JSON-RPC responses sent by the client (result/error without method).
    if (msg.jsonrpc === "2.0" && !Object.prototype.hasOwnProperty.call(msg, "method")
      && (Object.prototype.hasOwnProperty.call(msg, "result") || Object.prototype.hasOwnProperty.call(msg, "error"))) {
      return null;
    }

    const isNotification = !Object.prototype.hasOwnProperty.call(msg, "id");
    const id = isNotification ? null : msg.id;

    if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return isNotification ? null : errResp(id, -32600, "Invalid Request");
    }

    const { method, params } = msg;

    if (method === "notifications/initialized") {
      return null;
    }

    if (method === "notifications/cancelled") {
      const reqId = params?.requestId;
      if (reqId !== undefined && active.has(reqId)) {
        const ac = active.get(reqId);
        active.delete(reqId);
        ac.abort(params?.reason ?? "cancelled");
      }
      return null;
    }

    if (method === "initialize") {
      const requested = typeof params?.protocolVersion === "string" ? params.protocolVersion : null;
      const protocolVersion = requested && SUPPORTED_PROTOCOL_VERSIONS.has(requested)
        ? requested
        : MCP_PROTOCOL_VERSION;
      return isNotification ? null : okResp(id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
    }

    if (method === "ping") {
      return isNotification ? null : okResp(id, {});
    }

    if (method === "tools/list") {
      return isNotification ? null : okResp(id, { tools: TOOLS });
    }

    if (method === "tools/call") {
      if (!params || typeof params !== "object" || typeof params.name !== "string") {
        return isNotification ? null : errResp(id, -32602, "Invalid params: expected { name, arguments? }");
      }
      const { name, arguments: toolArgs = {} } = params;
      if (!TOOL_NAMES.has(name)) {
        return isNotification ? null : errResp(id, -32602, `Unknown tool: ${name}`);
      }
      if (toolArgs !== null && (typeof toolArgs !== "object" || Array.isArray(toolArgs))) {
        return isNotification ? null : errResp(id, -32602, "Invalid params: arguments must be an object");
      }
      const ac = new AbortController();
      if (!isNotification) active.set(id, ac);
      if (name === "watch_events") activeWatches.add(ac);
      try {
        const client = getClient();
        const result = await executeTool(client, name, toolArgs ?? {}, { signal: ac.signal });
        if (isNotification || ac.signal.aborted) return null;
        if ((name === "render_frame_preview" || name === "compare_artboard_to_reference") && result && typeof result.data === "string") {
          const { data, mimeType, ...meta } = result;
          return okResp(id, {
            content: [
              { type: "image", data, mimeType: mimeType ?? "image/png" },
              { type: "text", text: JSON.stringify({ ...meta, mimeType: mimeType ?? "image/png" }, null, 2) },
            ],
          });
        }
        return okResp(id, {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        });
      } catch (err) {
        if (isNotification || ac.signal.aborted) return null;
        const payload = {
          error: err?.message ?? String(err),
          code: err?.code ?? "tool-error",
          ...(err?.status !== undefined ? { status: err.status } : {}),
          ...(err?.details !== undefined ? { details: err.details } : {}),
        };
        return okResp(id, {
          content: [{ type: "text", text: JSON.stringify(payload) }],
          isError: true,
        });
      } finally {
        if (name === "watch_events") activeWatches.delete(ac);
        if (!isNotification && active.get(id) === ac) active.delete(id);
      }
    }

    return isNotification ? null : errResp(id, -32601, `Method not found: ${method}`);
  }

  handleMessage.cancelWatches = () => {
    for (const ac of [...activeWatches]) ac.abort();
  };
  handleMessage.close = closePool;
  return handleMessage;
}

/**
 * Run the line-delimited JSON-RPC 2.0 stdio transport loop with concurrent dispatch and line-size cap.
 * @param {{ env?: Record<string, string | undefined>, stdin?: any, stdout?: any, stderr?: any, clientFactory?: () => any, maxLineBytes?: number }} [opts]
 */
export async function runStdioServer({
  env = process.env,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  clientFactory,
  maxLineBytes = MAX_LINE_BYTES,
} = {}) {
  const handle = createMcpHandler({ env, clientFactory });
  const writeLine = obj => {
    if (obj === null || obj === undefined) return;
    stdout.write(JSON.stringify(obj) + "\n");
  };

  let buffer = "";
  let droppingOversized = false;
  /** @type {Set<Promise<void>>} */
  const inFlight = new Set();

  const dispatchLine = rawLine => {
    const line = rawLine.trim();
    if (!line) return;
    const task = (async () => {
      let parsed;
      try { parsed = JSON.parse(line); }
      catch {
        writeLine(errResp(null, -32700, "Parse error"));
        return;
      }
      try {
        const resp = await handle(parsed);
        writeLine(resp);
      } catch (err) {
        stderr.write(`[plenary-mcp] internal error: ${err?.message ?? err}\n`);
        const id = parsed && typeof parsed === "object" && Object.prototype.hasOwnProperty.call(parsed, "id") ? parsed.id : null;
        if (id !== null) writeLine(errResp(id, -32603, "Internal error"));
      }
    })();
    inFlight.add(task);
    task.finally(() => inFlight.delete(task));
  };

  try {
    await new Promise((resolve, reject) => {
      stdin.setEncoding?.("utf8");
      stdin.on("data", chunk => {
        const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        buffer += text;
        for (;;) {
          const nl = buffer.indexOf("\n");
          if (nl < 0) {
            if (Buffer.byteLength(buffer, "utf8") > maxLineBytes) {
              if (!droppingOversized) {
                droppingOversized = true;
                stderr.write(`[plenary-mcp] line exceeded ${maxLineBytes} bytes; dropping\n`);
                writeLine(errResp(null, -32700, "Parse error: message exceeds maximum line size"));
              }
              buffer = "";
            }
            break;
          }
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (droppingOversized) {
            droppingOversized = false;
            continue;
          }
          if (Buffer.byteLength(line, "utf8") > maxLineBytes) {
            stderr.write(`[plenary-mcp] line exceeded ${maxLineBytes} bytes; dropping\n`);
            writeLine(errResp(null, -32700, "Parse error: message exceeds maximum line size"));
            continue;
          }
          dispatchLine(line);
        }
      });
      stdin.on("end", () => {
        if (!droppingOversized && buffer.trim()) {
          if (Buffer.byteLength(buffer, "utf8") > maxLineBytes) {
            writeLine(errResp(null, -32700, "Parse error: message exceeds maximum line size"));
          } else {
            dispatchLine(buffer);
          }
        }
        buffer = "";
        handle.cancelWatches?.();
        Promise.allSettled([...inFlight]).then(() => resolve(undefined), reject);
      });
      stdin.on("error", reject);
    });
  } finally {
    handle.close?.();
  }
}

if (import.meta.main) {
  runStdioServer().catch(err => {
    process.stderr.write(`[plenary-mcp] fatal: ${err?.message ?? err}\n`);
    process.exit(1);
  });
}
