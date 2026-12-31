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
