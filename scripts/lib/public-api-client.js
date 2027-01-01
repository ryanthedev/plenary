// @ts-check
// The public API (`/api/v1`): AI runs and their changelog footer, API tokens, and webhooks.

import { CAPS } from "../../packages/protocol/envelope.js";
import { PlenaryError } from "./errors.js";
import {
  assertBoardId,
  assertBoolean,
  assertNonNegInt,
  assertPageLimit,
  assertPathId,
  assertString,
  assertStringList,
  isPlainObject,
} from "./validate.js";

const API_TOKEN_ACTIONS = new Set(["list", "create", "revoke"]);
const WEBHOOK_ACTIONS = new Set(["list", "create", "update", "delete", "test", "deliveries"]);
const MAX_AI_RUN_PAGE = 1000;
const MAX_DELIVERY_PAGE = 50;
/** The longest run id web/core/collab/changelog.js reads back from a footer. */
const MAX_RUN_ID_CHARS = 64;

/** The footer web/core/collab/changelog.js turns into a Revert button. @param {string} runId */
const aiRunFooter = runId => `\n[ai-run:${runId}]`;

/** Append a run's footer as the very last text, unless it is there already. @param {string} text @param {string | null} runId */
export function withAiRunFooter(text, runId) {
  if (!runId || text.endsWith(aiRunFooter(runId)) || text === aiRunFooter(runId).slice(1)) return text;
  return text + aiRunFooter(runId);
}

/**
 * Refuse reply text that could not be posted after the write. When a run will be recorded its id is not known yet,
 * so room is kept for the longest id the footer allows.
 * @param {string} text
 * @param {string} name
 * @param {boolean} footer
 */
export function assertReplyText(text, name, footer) {
  if (!text.length) throw new PlenaryError(`${name} must be non-empty`, { code: "bad-request" });
  const max = CAPS.records.text - (footer ? aiRunFooter("x".repeat(MAX_RUN_ID_CHARS)).length : 0);
  if (text.length > max) {
    throw new PlenaryError(
      `${name} is too long: ${text.length} characters, at most ${max}${footer ? " with room for the AI-run footer" : ""}`,
      { code: "too-large", details: { length: text.length, maxLength: max } },
    );
  }
}

/** The caller's summary for a run, or null. @param {any} recordAiRun @param {unknown} summary */
export function explicitSummary(recordAiRun, summary) {
  const raw = summary ?? (isPlainObject(recordAiRun) ? recordAiRun.summary : undefined);
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

/** @param {string} message @param {string} code @param {number} [status] */
export function unrecordedRun(message, code, status) {
  return {
    aiRunRecorded: false,
    aiRunId: null,
    aiRunError: { message, code, ...(status !== undefined ? { status } : {}) },
  };
}

/**
 * @param {{
 *   requestJson: ReturnType<typeof import("./http.js").createRequestJson>,
 *   publicApiToken: string,
 * }} deps `publicApiToken` is the bearer token of every `/api/v1` request
 */
export function createPublicApiClient({ requestJson, publicApiToken }) {
  /**
   * A `/api/v1` request, which always carries the API token.
   * @param {string} method
   * @param {string} path
   * @param {{ query?: Record<string, any>, body?: any, signal?: AbortSignal }} [opts]
   */
  function publicApi(method, path, opts = {}) {
    return requestJson(method, `/api/v1${path}`, { ...opts, bearerToken: publicApiToken });
  }

  /**
   * Record an AI run journal entry via `POST /api/v1/boards/:id/ai-runs`.
   * Never throws on failure: returns explicit `aiRunRecorded: false` + `aiRunError` so committed board writes are preserved.
   * @param {{
   *   boardId: string,
   *   recordAiRun?: any,
   *   summary?: string,
   *   triggerThreadId?: string,
   *   defaultSummary: string,
   *   inverseOps: Array<{ stream: string, op: Record<string, any> }>,
   *   signal?: AbortSignal,
   * }} opts
   */
  async function recordAiRunEntry({ boardId, recordAiRun, summary, triggerThreadId, defaultSummary, inverseOps, signal }) {
    const resolvedThread = triggerThreadId ?? (isPlainObject(recordAiRun) ? recordAiRun.triggerThreadId : null);
    /** @type {Record<string, any>} */
    const body = {
      summary: explicitSummary(recordAiRun, summary) ?? defaultSummary,
      inverseOps,
      ...(typeof resolvedThread === "string" && resolvedThread.trim() ? { triggerThreadId: resolvedThread.trim() } : {}),
    };
    try {
      const res = await publicApi("POST", `/boards/${encodeURIComponent(boardId)}/ai-runs`, { body, signal });
      const run = res?.run;
      if (typeof run?.id !== "string" || !run.id) {
        throw new PlenaryError("the server answered without a run id", { code: "ai-run-error" });
      }
      return {
        aiRunRecorded: true,
        aiRunId: run.id,
        aiRun: run,
      };
    } catch (err) {
      return unrecordedRun(err?.message ?? String(err), err?.code ?? "ai-run-error", err?.status);
    }
  }

  const methods = {
    /**
     * Revert an AI run journal entry via `POST /api/v1/boards/:id/ai-runs/:runId/revert`.
     * @param {{ board?: string, runId?: string, signal?: AbortSignal }} [opts]
     */
    async rollbackAiRun({ board, runId, signal } = {}) {
      const boardId = assertBoardId(board);
      const cleanRunId = assertPathId(runId, "runId");
      const res = await publicApi(
        "POST",
        `/boards/${encodeURIComponent(boardId)}/ai-runs/${encodeURIComponent(cleanRunId)}/revert`,
        { signal },
      );
      return {
        board: boardId,
        runId: cleanRunId,
        reverted: true,
        revertedAt: res?.revertedAt ?? null,
      };
    },

    /**
     * GET /api/v1/boards/:board/ai-runs: the recorded AI runs, as the server returns them.
     * @param {{ board?: string, limit?: number, offset?: number, signal?: AbortSignal }} [opts]
     */
    async listAiRuns({ board, limit, offset, signal } = {}) {
      const boardId = assertBoardId(board);
      if (limit !== undefined) assertPageLimit(limit, MAX_AI_RUN_PAGE);
      if (offset !== undefined) assertNonNegInt(offset, "offset");
      const res = await publicApi("GET", `/boards/${encodeURIComponent(boardId)}/ai-runs`, { query: { limit, offset }, signal });
      return { runs: res?.runs ?? [] };
    },

    /**
     * Public API tokens (`/api/v1/tokens`): list, create, revoke. The plaintext token is in the `create` result only.
     * @param {{ action?: string, id?: string, name?: string, scopes?: string[], boardScope?: string, botId?: string, signal?: AbortSignal }} [opts]
     */
    async manageApiTokens({ action, id, name, scopes, boardScope, botId, signal } = {}) {
      if (typeof action !== "string" || !API_TOKEN_ACTIONS.has(action)) {
        throw new PlenaryError(`action must be one of: ${[...API_TOKEN_ACTIONS].join(", ")}`, { code: "bad-request" });
      }
      if (action === "list") return publicApi("GET", "/tokens", { signal });
      if (action === "revoke") return publicApi("DELETE", `/tokens/${encodeURIComponent(assertPathId(id, "id"))}`, { signal });
      assertString(name, "name");
      assertStringList(scopes, "scopes");
      return publicApi("POST", "/tokens", {
        body: {
          name,
          scopes,
          ...(boardScope !== undefined ? { boardScope: assertBoardId(boardScope) } : {}),
          ...(botId !== undefined ? { botId: assertString(botId, "botId") } : {}),
        },
        signal,
      });
    },

    /**
     * Webhooks (`/api/v1/webhooks`): list, create, update, delete, test, deliveries.
     * The signing secret is in the `create` result and in an `update` with `rotateSecret: true` only.
     * @param {{ action?: string, id?: string, url?: string, events?: string[], secret?: string, active?: boolean, rotateSecret?: boolean, limit?: number, signal?: AbortSignal }} [opts]
     */
    async manageWebhooks({ action, id, url: targetUrl, events, secret, active, rotateSecret, limit, signal } = {}) {
      if (typeof action !== "string" || !WEBHOOK_ACTIONS.has(action)) {
        throw new PlenaryError(`action must be one of: ${[...WEBHOOK_ACTIONS].join(", ")}`, { code: "bad-request" });
      }
      if (action === "list") return publicApi("GET", "/webhooks", { signal });

      /** @type {Record<string, any>} */
      const body = {};
      if (action === "create" || action === "update") {
        if (targetUrl !== undefined) body.url = assertString(targetUrl, "url");
        if (events !== undefined) body.events = assertStringList(events, "events");
        if (active !== undefined) body.active = assertBoolean(active, "active");
      }
      if (action === "create") {
        for (const key of ["url", "events"]) {
          if (body[key] === undefined) throw new PlenaryError(`create requires ${key}`, { code: "bad-request" });
        }
        if (secret !== undefined) body.secret = assertString(secret, "secret");
        return publicApi("POST", "/webhooks", { body, signal });
      }

      const path = `/webhooks/${encodeURIComponent(assertPathId(id, "id"))}`;
      if (action === "delete") return publicApi("DELETE", path, { signal });
      if (action === "test") return publicApi("POST", `${path}/test`, { signal });
      if (action === "deliveries") {
        if (limit !== undefined) assertPageLimit(limit, MAX_DELIVERY_PAGE);
        return publicApi("GET", `${path}/deliveries`, { query: { limit }, signal });
      }
      // action === "update"
      if (secret !== undefined) {
        throw new PlenaryError("update cannot set a secret; use rotateSecret: true to get a new one", { code: "bad-request" });
      }
      if (rotateSecret !== undefined) body.rotateSecret = assertBoolean(rotateSecret, "rotateSecret");
      if (Object.keys(body).length === 0) {
        throw new PlenaryError("update requires at least one of url, events, active, rotateSecret", { code: "bad-request" });
      }
      return publicApi("PATCH", path, { body, signal });
    },
  };

  return { methods, recordAiRunEntry };
}
