// server/registry/sqlite.js: several processes opening one brand-new registry file at the same moment all start.
// Before the fix, `PRAGMA journal_mode=WAL` on a new file failed with "database is locked" (sqlite.js:38) when another
// process held a write lock on it: SQLite returns BUSY for that switch without calling the busy handler. The multi-process
// race hits that only sometimes (machine and timing dependent), so the first test forces it: a child holds a write
// lock on the new, still rollback-mode file while this process opens the registry; the old code failed it every time. Real processes (Bun.spawn) because
// that is how nodes and bootstrap scripts meet, and because the fix's retry sleeps synchronously.
import { spawnTracked } from "./helpers.js";
import { test, expect, afterAll } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";

const MOD = new URL("../../server/adapters/driven/registry/sqlite.js", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "pl-reg-open-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("open while another process holds the new file's write lock: waits for it instead of failing", async () => {
  const db = join(dir, "held.db");
  const holder = spawnTracked(["bun", "-e", `
const { Database } = require("bun:sqlite");
const d = new Database(process.env.DB);
d.run("BEGIN IMMEDIATE");                                   // a write lock on the still rollback-mode file (a concurrent opener)
console.log("held");
await Bun.sleep(300);
d.run("COMMIT"); d.close();`], { env: { ...process.env, DB: db }, stdout: "pipe", stderr: "inherit" });
  const reader = holder.stdout.getReader();
  await reader.read();                                       // "held": the lock is taken
  reader.releaseLock();
  const { sqliteRegistry } = await import(MOD);
  const r = sqliteRegistry({ path: db, fullfsync: false });
  try {
    // The retries spent ~300 ms of the 5 s budget, and each attempt ran with what was left (the hard cap). The
    // runtime must get the whole busy_timeout back, not the remainder (p5-pgpriv2v L3).
    expect(r.pragmas().busy_timeout).toBe(5000);
    expect((await r.createTenant({ domain: null })).id).toBeString();
  } finally { await r.close(); }
  expect(await holder.exited).toBe(0);
  const check = new Database(db, { readonly: true });
  try { expect(check.query("PRAGMA journal_mode").get().journal_mode).toBe("wal"); } finally { check.close(); }
}, 20_000);

// The budget is a hard cap (p5-pgprivv LOW 1). Before the cap, the start-up transaction's first attempt got a full
// busy_timeout of its own however much the WAL phase had used, and the open threw after about 2x busyTimeoutMs (measured
// 1945-2014 ms at 1000). Now every attempt waits at most what is left. The budget is read on a clock the test moves
// (`busy`), and the busy_timeout each attempt was given is reported, so this counts milliseconds of budget and measures
// no time at all.
test("busyTimeoutMs caps the whole open: the schema transaction gets what the WAL switch left, not a budget of its own", async () => {
  let t = 5_000_000; const budgets = [];
  const { sqliteRegistry } = await import(MOD);
  const r = sqliteRegistry({ path: join(dir, "budget.db"), fullfsync: false, busyTimeoutMs: 1000, busy: { clock: () => t, onAttempt: b => { budgets.push(b); t += 900; } } });
  await r.close();
  expect(budgets).toEqual([1000, 100]);                      // the WAL switch spent 900 of 1000: 100 is left (the old code: 1000)
});

test("busyTimeoutMs caps the whole open: a held lock is retried with a shrinking budget, then SQLite's own BUSY", async () => {
  const db = join(dir, "capped.db");
  const holder = spawnTracked(["bun", "-e", `
const { Database } = require("bun:sqlite");
const d = new Database(process.env.DB);
d.run("BEGIN IMMEDIATE");                                   // the still rollback-mode file is write-locked (a WAL switch gets BUSY at once)
console.log("held");
await Bun.sleep(60000);`], { env: { ...process.env, DB: db }, stdout: "pipe", stderr: "inherit" });
  try {
    const reader = holder.stdout.getReader();
    await reader.read();
    reader.releaseLock();
    const { sqliteRegistry } = await import(MOD);
    let t = 9_000_000; const budgets = [];
    let err = null;
    try { (sqliteRegistry({ path: db, fullfsync: false, busyTimeoutMs: 1000, busy: { clock: () => t, onAttempt: b => { budgets.push(b); t += 300; } } })).close(); } catch (e) { err = e; }
    expect(err?.code).toMatch(/^SQLITE_BUSY/);
    expect(budgets).toEqual([1000, 700, 400, 100]);          // each retry asks for what is left, and none after it is gone
  } finally { holder.kill(); await holder.exited; }
}, 20_000);

// Each child signals readiness after loading the registry, waits for the shared release file, opens the registry,
// creates a tenant (a real write), and prints its id.
const CHILD = `
const { existsSync, writeFileSync } = require("node:fs");
const { sqliteRegistry } = await import(process.env.MOD);
writeFileSync(process.env.READY, "ready");
while (!existsSync(process.env.GO)) await Bun.sleep(5);
try {
  const r = sqliteRegistry({ path: process.env.DB, fullfsync: false });
  const t = await r.createTenant({ domain: null });
  await r.close();
  console.log("ok " + t.id);
} catch (e) { console.log("ERR " + e.message); }`;

test("4 processes released together open the same new registry.db, three rounds: every one starts and writes", async () => {
  const N = 4;
  for (let round = 0; round < 3; round++) {
    const db = join(dir, `registry-${round}.db`);
    const go = join(dir, `registry-${round}.go`);
    const ps = Array.from({ length: N }, (_, i) =>
      spawnTracked(["bun", "-e", CHILD], { env: { ...process.env, MOD, DB: db, GO: go, READY: join(dir, `registry-${round}-${i}.ready`) }, stdout: "pipe", stderr: "pipe" }));
    const deadline = Date.now() + 10_000;
    while (ps.some((_, i) => !existsSync(join(dir, `registry-${round}-${i}.ready`)))) {
      if (Date.now() >= deadline) throw new Error("timed out waiting for registry open children to be ready");
      await Bun.sleep(5);
    }
    writeFileSync(go, "go");
    const outs = await Promise.all(ps.map(async p => {
      const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
      await p.exited;
      return (out + err).trim();
    }));
    expect(outs.filter(o => !o.startsWith("ok "))).toEqual([]);
    const check = new Database(db, { readonly: true });
    try {
      expect(check.query("PRAGMA journal_mode").get().journal_mode).toBe("wal");
      expect(check.query("SELECT count(*) AS c FROM reg_tenants").get().c).toBe(N);
    } finally { check.close(); }
  }
}, 60_000);

test("additive migration upgrades existing SQLite DB with reg_api_tokens.last_used_at and reg_webhook_deliveries while preserving rows", async () => {
  const dbPath = join(dir, "legacy-migrate.db");
  const { sqliteRegistry } = await import(MOD);
  // Seed a current DB, then downgrade reg_api_tokens (drop last_used_at) and drop reg_webhook_deliveries to simulate pre-migration state.
  let r = sqliteRegistry({ path: dbPath, fullfsync: false });
  const t = await r.createTenant({ name: "Legacy", domain: "legacy.test" });
  const minted = await r.createApiToken({ tenant: t.id, user: "dev:ada", name: "Existing", scopes: ["boards:read"] });
  const hook = await r.createWebhook({ tenant: t.id, url: "https://example.test/h", events: ["board.changed"], active: true, secretEnc: "enc", createdBy: "dev:ada" });
  await r.close();

  const raw = new Database(dbPath);
  try {
    raw.run("DROP TABLE reg_webhook_deliveries");
    raw.run("ALTER TABLE reg_api_tokens DROP COLUMN last_used_at");
  } finally { raw.close(); }

  // Reopen: additive migration must succeed before assertShapes and preserve existing rows.
  r = sqliteRegistry({ path: dbPath, fullfsync: false });
  try {
    const listed = await r.listApiTokens(t.id);
    expect(listed.length).toBe(1);
    expect(listed[0].id).toBe(minted.id);
    expect(listed[0].name).toBe("Existing");
    expect(listed[0].lastUsedAt).toBeNull();
    const verified = await r.verifyApiToken(minted.token);
    expect(verified?.tokenId).toBe(minted.id);
    expect((await r.listApiTokens(t.id))[0].lastUsedAt).toBeNumber();

    const hooks = await r.listWebhooks(t.id);
    expect(hooks.length).toBe(1);
    expect(hooks[0].id).toBe(hook.id);
    const del = await r.recordWebhookDelivery({ tenant: t.id, webhookId: hook.id, event: "webhook.test", status: 200, ok: true, error: null, durationMs: 12 });
    expect((await r.listWebhookDeliveries(t.id, hook.id)).map(d => d.id)).toEqual([del.id]);
  } finally { await r.close(); }
});
