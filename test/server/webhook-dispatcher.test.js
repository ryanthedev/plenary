import { test, expect } from "bun:test";
import { webhookDispatcher } from "../../server/core/webhook-dispatcher.js";
import { until } from "./helpers.js";

test("dispatcher filters subscriptions, bounds backlog and cancels timers", async () => {
  const controller = new AbortController(),
    sent = [],
    warnings = [];
  const hook = { tenant: "t", active: true, id: "good", events: ["comment.added", "role.changed"] };
  const d = webhookDispatcher({
    controller,
    capacity: 1,
    concurrency: 1,
    registry: {
      listWebhooks: async () => [
        { ...hook, tenant: "other" },
        { ...hook, active: false },
        { ...hook, events: [] },
        { ...hook, id: "bad" },
        hook,
      ],
    },
    secrets: {
      open: async (h) => {
        if (h.id === "bad") throw Error("private");
        return "secret";
      },
    },
    log: { warn: (...args) => warnings.push(args) },
    delivery: {
      deliver: async (h, e) => {
        sent.push(e);
        return { ok: true };
      },
    },
  });
  d.onCommitted("t", "b", [
    { by: "bot:x", stream: "records", op: { do: "thread", id: "a", anchor: { x: 1 } } },
    { by: "human", stream: "records", seq: 2, op: { do: "reply", id: "r", thread: "a", text: "hello" } },
    { by: "human", stream: "records", seq: 3, op: { do: "resolve", id: "a" } },
  ]);
  d.onRole("t", "b", "u");
  d.onRole("t", "b");
  await until(() => sent.length === 2, "dispatch");
  expect(sent[0].data).toEqual({
    boardId: "b",
    threadId: "a",
    commentId: "r",
    text: "hello",
    anchor: { x: 1 },
    actorType: "human",
    seq: 2,
  });
  expect(sent[1].data).toEqual({ boardId: "b", user: "u" });
  expect(d.stats()).toMatchObject({ pending: 1, dropped: 1 });
  expect(JSON.stringify(warnings)).not.toContain("private");
  await d.stop();
  expect(d.stats()).toMatchObject({ pending: 0, queued: 0, running: 0 });
});

for (const [failure, error] of [
  ["lookup", "registry offline"], ["exception", "connection closed"], ["non-Error", "42"],
  ["response", "service unavailable"], ["code", "timeout"],
]) {
  test(`dispatcher logs ${failure} and delivers the next event`, async () => {
    const warnings = [], sent = [], rows = [];
    let lookups = 0;
    const d = webhookDispatcher({
      controller: new AbortController(), concurrency: 1,
      registry: {
        listWebhooks: async () => {
          if (++lookups === 1 && failure === "lookup") throw Error("registry offline");
          return [{ tenant: "t", active: true, id: "h", events: ["role.changed"] }];
        },
        recordWebhookDelivery: async row => rows.push(row),
      },
      secrets: { open: async () => "secret" },
      log: { warn: (...args) => warnings.push(args) },
      delivery: {
        deliver: async (_, event) => {
          if (event.data.boardId === "next") {
            sent.push(event.data.boardId);
            return { ok: true, status: 200 };
          }
          if (failure === "exception") throw Error("connection closed");
          if (failure === "non-Error") throw 42;
          if (failure === "code") return { ok: false, status: 0, error: "timeout" };
          return { ok: false, status: 503, message: "service unavailable", error: "http" };
        },
      },
    });
    try {
      d.onRole("t", "first");
      d.onRole("t", "next");
      await until(() => sent.length === 1, "dispatch after failure");
      expect(sent).toEqual(["next"]);
      if (failure === "lookup") {
        expect(warnings).toEqual([["webhook lookup failed", { error }]]);
      } else {
        const status = failure === "response" ? { status: 503 } : failure === "code" ? { status: 0 } : {};
        expect(warnings).toEqual([["webhook delivery failed", { id: "h", ...status, error }]]);
        expect(rows[0].error).toBe(failure === "response" ? "http" : failure === "code" ? "timeout" : "delivery-failed");
      }
    } finally {
      await d.stop();
    }
  });
}
