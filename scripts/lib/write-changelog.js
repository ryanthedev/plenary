// @ts-check
// What follows a committed board write: its AI run, then the comment replies that carry the run's footer.

import { newId } from "../../packages/core/model.js";
import { PlenaryError } from "./errors.js";
import { assertId } from "./validate.js";
import { assertReplyText, explicitSummary, unrecordedRun, withAiRunFooter } from "./public-api-client.js";

/** Refuse a reply to a thread that is not there, before anything is written. @param {any} replica @param {string} thread */
export function assertReplyThread(replica, thread) {
  const found = (replica.recordsState().threads ?? []).find(t => t.id === thread);
  if (!found || found.comments?.[0]?.deleted !== undefined) {
    throw new PlenaryError(`comment thread not found: ${thread}`, { code: "not-found", details: { thread } });
  }
}

/**
 * The changelog reply a write was asked to post, checked before the write. Its text is the caller's summary, or
 * (when null) the run's default summary.
 * @param {{ replyToThreadId?: string, recordAiRun?: any, summary?: string, footer: boolean }} opts
 * @returns {{ thread: string, text: string | null, label: string } | null}
 */
export function changelogReply({ replyToThreadId, recordAiRun, summary, footer }) {
  if (replyToThreadId === undefined) return null;
  const thread = assertId(replyToThreadId, "replyToThreadId");
  const text = explicitSummary(recordAiRun, summary);
  if (text !== null) assertReplyText(text, "summary", footer);
  return { thread, text, label: "changelog reply" };
}

/**
 * @param {{
 *   withBoardSession: (board: string, fn: (session: any) => Promise<any>, opts?: { signal?: AbortSignal }) => Promise<any>,
 *   recordAiRunEntry: ReturnType<typeof import("./public-api-client.js").createPublicApiClient>["recordAiRunEntry"],
 * }} deps
 */
export function createFinishWrite({ withBoardSession, recordAiRunEntry }) {
  /**
   * The steps after a committed write, in order: record the AI run, then post the replies with its footer.
   * A run that can't be recorded is reported in `run` and never stops the replies. The inverse ops leave the replies
   * alone: they don't exist yet, and the server refuses to delete a comment that doesn't exist.
   * @param {{
   *   boardId: string, recordAiRun: any, summary?: string, triggerThreadId?: string, defaultSummary: string,
   *   inverseOps: Array<{ stream: string, op: Record<string, any> }>,
   *   replies: Array<{ thread: string, text: string | null, label: string }>,
   *   committed: Record<string, any>, signal?: AbortSignal,
   * }} opts
   */
  async function finishWrite({ boardId, recordAiRun, summary, triggerThreadId, defaultSummary, inverseOps, replies, committed, signal }) {
    /** @type {Record<string, any>} */
    let run = {};
    if (recordAiRun !== false) {
      run = inverseOps.length > 0
        ? await recordAiRunEntry({ boardId, recordAiRun, summary, triggerThreadId, defaultSummary, inverseOps, signal })
        : unrecordedRun("no AI run was recorded: this transaction changed no elements, so there is nothing to revert", "nothing-to-revert");
    }
    /** @type {Array<{ id: string, thread: string, opId: string, seq: number }>} */
    const posted = [];
    for (const reply of replies) {
      const id = newId();
      const text = withAiRunFooter(reply.text ?? defaultSummary, run.aiRunId ?? null);
      try {
        const res = await withBoardSession(boardId, ({ commitOp }) =>
          commitOp("records", { do: "reply", id, thread: reply.thread, text }, { signal }), { signal });
        posted.push({ id, thread: reply.thread, opId: res.opId, seq: res.seq });
      } catch (err) {
        const wrote = committed.elementsOpId !== null;
        throw new PlenaryError(
          `${reply.label} failed${wrote ? ` after the board write was committed${run.aiRunId ? ` (AI run ${run.aiRunId})` : ""}; do not repeat the write` : ""}: ${err?.message ?? err}`,
          {
            code: err?.code ?? "partial-write",
            status: err?.status,
            details: {
              writeCommitted: wrote,
              thread: reply.thread,
              ...run,
              committed: { ...committed, replies: posted },
            },
          },
        );
      }
    }
    return { run, posted };
  }
  return finishWrite;
}
