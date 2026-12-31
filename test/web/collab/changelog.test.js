import { test, expect } from "bun:test";
import { parseChangelog } from "../../../web/core/collab/changelog.js";
import { httpAiRuns } from "../../../web/adapters/ai-runs/http.js";
import { buildNotifications, mentionParticipants, parseMentions } from "../../../web/core/mentions.js";

test("only an exact final line is a run reference", () => {
  const id = "r".repeat(64);
  expect(parseChangelog({ text: "Change\r\n[ai-run:" + id + "]" })).toEqual({ changelog: true, runId: id, text: "Change" });
  for (const text of ["[ai-run:]", "[ai-run:X]", "[ai-run:a_]","[ai-run:" + id + "a]", " [ai-run:a]", "[ai-run:a]\n", "[ai-run:a] more"]) {
    expect(parseChangelog({ text })).toEqual({ changelog: false, runId: null, text });
  }
  expect(parseChangelog({ by: "bot:x", text: "Done" }).changelog).toBe(true);
});

test("qualified and plain handles notify even when the participant list changes", () => {
  const me = { user: "google:123", name: "李" };
  const ada = { user: "google:1", name: "Ada Lovelace" };
  const other = { ...ada, user: "google:2" };
  for (const people of [[me], [ada], [ada, other, ada]]) {
    const [target] = mentionParticipants(people);
    const text = "@" + target.handle;
    expect(parseMentions(text)).toEqual([target.handle]);
    const notify = me => buildNotifications([{ id: "t", comments: [{ by: "author", text }] }], { me }).unreadCount;
    expect(notify(people[0])).toBe(1);
    if (people.length > 1) expect(notify(other)).toBe(0);
  }
});

test("journal HTTP adapter uses bearer only, limits list and resolves failures", async () => {
  const calls = [];
  const port = httpAiRuns({ token: "session", fetch: async (path, init) => {
    calls.push([path, init.method, init.credentials, init.headers.authorization]);
    if (init.method === "GET") return Response.json({ runs: [{ id: "r", inverseOps: [] }], aiAvailable: true });
    return Response.json({ error: { message: "denied" } }, { status: 403 });
  } });
  expect(await port.list("b")).toEqual({ runs: [{ id: "r", revertedAt: null }], aiAvailable: true });
  expect(await port.revert("b", "r")).toEqual({ error: "denied" });
  expect(calls).toEqual([
    ["/api/v1/boards/b/ai-runs?limit=1000", "GET", "omit", "Bearer session"],
    ["/api/v1/boards/b/ai-runs/r/revert", "POST", "omit", "Bearer session"],
  ]);
  for (const fetch of [async () => { throw Error("offline"); }, async () => new Response("oops")]) {
    const broken = httpAiRuns({ token: "session", fetch });
    expect(await broken.list("b")).toHaveProperty("error");
    expect(await broken.revert("b", "r")).toHaveProperty("error");
  }
});

test("a stalled journal request times out even when fetch ignores cancellation", async () => {
  const port = httpAiRuns({ token: "session", timeoutMs: 5, fetch: () => new Promise(() => {}) });
  expect(await port.list("b")).toEqual({ error: "Request timed out" });
});
