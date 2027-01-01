// API token and webhook panels in User Settings and the Admin Console.
import { describe, test, expect, beforeEach, afterEach, afterAll } from "bun:test";
import { installPage, restoreGlobals } from "./stub-page.js";
import { createSettingsDialog } from "../../web/adapters/dom/settings-dialog.js";
import { adminShell, mountAdminIntegrations } from "../../web/adapters/dom/admin-shell.js";
import { createTokenPanel, createWebhookPanel, TOKEN_SCOPES, WEBHOOK_EVENT_CHOICES } from "../../web/adapters/dom/integrations-panel.js";
import { ALLOWED_API_SCOPES } from "../../server/core/public-api.js";
import { WEBHOOK_EVENTS } from "../../server/core/webhooks.js";
import { loadSettings } from "../../web/core/settings.js";
import { botSignal } from "../../web/core/collab/ai-signal.js";

const EVIL = `<img src=x onerror=alert(1)>`;
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };
const clock = { now: () => 1_000_000 };
const err = (status, code) => Object.assign(new Error(code), { status, code });
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

const tok = (o = {}) => ({ id: "k1", name: "Laptop", user: "dev:ada", tenant: "t1", boardScope: null, scopes: ["boards:read"], createdAt: 1000, lastUsedAt: null, revokedAt: null, ...o });
const hook = (o = {}) => ({ id: "w1", url: "https://x.test/h", events: ["board.changed"], active: true, createdAt: 1000, ...o });

/** A port that records its calls; `over` replaces single methods. */
function port(over = {}) {
  const calls = [];
  const base = {
    listTokens: async () => [], createToken: async o => ({ ...tok({ id: "new", name: o.name, user: o.botId ? `bot:${o.botId}` : "dev:ada", scopes: o.scopes, boardScope: o.boardScope }), token: "pl_SECRET" }), revokeToken: async () => {},
    listWebhooks: async () => [], createWebhook: async o => ({ ...hook({ id: "new", url: o.url, events: o.events, active: o.active }), secret: "whsec_SECRET" }),
    updateWebhook: async o => hook(o), deleteWebhook: async () => {},
    testWebhook: async () => ({ ok: true, status: 200, durationMs: 12, attempts: 1, error: null }), listDeliveries: async () => [],
  };
  const api = Object.fromEntries(Object.entries({ ...base, ...over }).map(([k, fn]) => [k, async o => { calls.push([k, o]); return fn(o); }]));
  return { api: /** @type {any} */ (api), calls, of: k => calls.filter(c => c[0] === k).map(c => c[1]) };
}

const at = (root, attr, val = null) => root.all().find(e => e.hasAttribute(attr) && (val === null || e.getAttribute(attr) === val));
const click = (root, action) => at(root, "data-action", action).click();
const submit = (root) => root.all().find(e => e.tagName === "FORM").fire("submit");
/** Everything a reader could still find: text, attributes and input values. */
const everything = root => root.all().map(e => [e.value, ...Object.values(e.attrs)].join(" ")).join(" ") + root.textContent;

let page;
beforeEach(() => { page = installPage(); });
afterEach(() => { Reflect.deleteProperty(globalThis.navigator, "clipboard"); });
afterAll(restoreGlobals);

function dialog(integrations, { phone = false } = {}) {
  const settings = loadSettings({ get: () => null, set() {} });
  const d = createSettingsDialog({
    host: page.doc.body, doc: page.doc, win: { matchMedia: () => ({ matches: phone }) },
    getSettings: () => settings, onChange: () => {}, onReset: () => settings, integrations,
  });
  return d;
}
const user = (api, over = {}) => ({ api, user: "dev:ada", board: "b9", loadWorkspaces: async () => ({ tenants: [{ id: "t0", name: "Zero" }, { id: "t1", name: "One" }], selected: "t1" }), ...over });

test("the offered scopes and events are the server's", () => {
  expect(TOKEN_SCOPES.map(s => s[0]).sort()).toEqual([...ALLOWED_API_SCOPES].sort());
  expect(WEBHOOK_EVENT_CHOICES.map(s => s[0]).sort()).toEqual([...WEBHOOK_EVENTS].sort());
});

describe("User Settings: API Tokens", () => {
  test("callers without the adapter keep two tabs, and none on a phone", () => {
    const d = dialog(null);
    d.open({ tab: "api-tokens" });
    expect(page.doc.body.all().filter(e => e.hasAttribute("data-settings-tab")).length).toBe(2);
    expect(at(page.doc.body, "id", "settings-panel-preferences")).toBeTruthy();
    d.close();
    const p = dialog(null, { phone: true });
    p.open();
    expect(at(page.doc.body, "data-settings-tab")).toBeUndefined();
    p.close();
  });

  test("arrow keys walk all three tabs; a phone offers Preferences and API Tokens", async () => {
    const { api } = port();
    const d = dialog(user(api));
    d.open();
    const selected = () => page.doc.body.all().find(e => e.getAttribute("aria-selected") === "true");
    const seen = [];
    for (const key of ["ArrowRight", "ArrowRight", "ArrowRight", "ArrowLeft"]) { selected().fire("keydown", { key }); seen.push(selected().getAttribute("data-settings-tab")); }
    expect(seen).toEqual(["keybindings", "api-tokens", "preferences", "api-tokens"]);
    expect(at(page.doc.body, "data-action", "reset-settings").hidden).toBe(true);
    d.close();
    const p = dialog(user(api), { phone: true });
    p.open();
    expect(page.doc.body.all().filter(e => e.hasAttribute("data-settings-tab")).map(e => e.getAttribute("data-settings-tab"))).toEqual(["preferences", "api-tokens"]);
    p.close();
  });

  test("lists only the person's own tokens that aren't revoked in the board's Workspace; another Workspace re-scopes every call", async () => {
    const { api, of } = port({ listTokens: async () => [tok(), tok({ id: "k2", name: "Old", revokedAt: 5 }), tok({ id: "k3", name: "Bot", user: "bot:x" })] });
    const d = dialog(user(api));
    d.open({ tab: "api-tokens" });
    await settle();
    const body = page.doc.body;
    expect(of("listTokens")).toEqual([{ tenant: "t1", user: "dev:ada" }]);
    expect(body.all().filter(e => e.hasAttribute("data-token-id")).map(e => e.getAttribute("data-token-id"))).toEqual(["k1"]);
    expect(body.textContent).toContain("Never used");
    expect(body.textContent).not.toContain("ctive tokens");              // the server doesn't say which have expired
    expect(at(body, "data-token-expiry-note").textContent).toContain("expired");
    at(body, "data-tenant-select").fire("change", { target: { value: "t0" } });
    await settle();
    expect(of("listTokens")[1]).toEqual({ tenant: "t0", user: "dev:ada" });
    d.close();
  });

  test("create: sends name, scopes and board scope, shows the token once with Copy, and forgets it on dismissal", async () => {
    const { api, of } = port();
    const copied = [];
    Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { writeText: async t => { copied.push(t); } } });
    const logs = [], log = console.log; console.log = (...a) => logs.push(a);
    try {
      const d = dialog(user(api));
      d.open({ tab: "api-tokens" });
      await settle();
      const body = page.doc.body;
      submit(body);
      expect(of("createToken")).toEqual([]);
      at(body, "data-token-name").value = " CI ";
      at(body, "data-scope", "boards:write").checked = true;
      click(body, "scope-this-board");
      d.refresh();   // a settings redraw must not drop what was typed
      expect(at(body, "data-token-name").value).toBe(" CI ");
      submit(body); submit(body);
      await settle();
      expect(of("createToken")).toEqual([{ tenant: "t1", name: "CI", scopes: ["boards:read", "boards:write"], boardScope: "b9" }]);
      expect(everything(body)).toContain("pl_SECRET");
      expect(body.textContent).toContain("You won't be able to see it again");
      expect(at(body, "data-token-id", "new").textContent).toContain("Board b9 only");
      click(body, "copy-secret");
      await settle();
      expect(copied).toEqual(["pl_SECRET"]);
      click(body, "dismiss-secret");
      expect(everything(body)).not.toContain("pl_SECRET");
      d.refresh();
      expect(everything(body)).not.toContain("pl_SECRET");
      expect(JSON.stringify(logs)).not.toContain("pl_SECRET");
      d.close();
    } finally { console.log = log; }
  });

  test("leaving the tab or closing the dialog forgets the token, even one still on its way", async () => {
    const late = deferred();
    let n = 0;
    const { api } = port({ createToken: async () => (++n === 1 ? { ...tok({ id: "a" }), token: "pl_FIRST" } : late.promise) });
    const d = dialog(user(api));
    const mint = async () => { at(page.doc.body, "data-token-name").value = "x"; submit(page.doc.body); await settle(); };
    d.open({ tab: "api-tokens" }); await settle(); await mint();
    const box = at(page.doc.body, "aria-label", "New token: Laptop");
    expect(box.value).toBe("pl_FIRST");
    at(page.doc.body, "data-settings-tab", "preferences").click();
    expect(box.value).toBe("");
    at(page.doc.body, "data-settings-tab", "api-tokens").click(); await settle();
    expect(everything(page.doc.body)).not.toContain("pl_FIRST");
    await mint();
    d.close();
    late.resolve({ ...tok({ id: "b" }), token: "pl_LATE" });
    await settle();
    d.open({ tab: "api-tokens" }); await settle();
    expect(everything(page.doc.body)).not.toContain("pl_LATE");
    d.close();
  });

  test("revoke asks once more, then removes the row; a failure keeps it and says why", async () => {
    let fail = true;
    const { api, of } = port({ listTokens: async () => [tok()], revokeToken: async () => { if (fail) throw err(0, "network"); } });
    const d = dialog(user(api));
    d.open({ tab: "api-tokens" }); await settle();
    const body = page.doc.body;
    click(body, "revoke-token");
    expect(of("revokeToken")).toEqual([]);
    click(body, "revoke-token-confirm"); await settle();
    expect(body.textContent).toContain("Could not reach the server");
    expect(at(body, "data-token-id", "k1")).toBeTruthy();
    fail = false;
    click(body, "revoke-token"); click(body, "revoke-token-confirm"); await settle();
    expect(of("revokeToken").at(-1)).toEqual({ tenant: "t1", id: "k1" });
    expect(at(body, "data-token-id", "k1")).toBeUndefined();
    expect(body.textContent).toContain("You have no tokens.");
    d.close();
  });

  test("loading, error with retry, no Workspace, and a clipboard that refuses", async () => {
    let down = true;
    const { api } = port();
    const d = dialog(user(api, { loadWorkspaces: async () => { if (down) throw err(0, "network"); return { tenants: [], selected: null }; } }));
    d.open({ tab: "api-tokens" });
    expect(at(page.doc.body, "data-state", "loading")).toBeTruthy();
    await settle();
    expect(at(page.doc.body, "data-state", "error").textContent).toContain("Could not load your Workspaces");
    down = false; click(page.doc.body, "retry"); await settle();
    expect(page.doc.body.textContent).toContain("you are not a member of one");
    d.close();

    const p = createTokenPanel({ api, tenant: "t1", kind: "user", user: "dev:ada", clock });
    await settle();
    at(p.el, "data-token-name").value = "x"; submit(p.el); await settle();
    click(p.el, "copy-secret"); await settle();   // the stub page has no clipboard
    expect(p.el.textContent).toContain("Could not copy automatically");
    p.destroy();
  });
});

describe("Admin Console: Integrations", () => {
  const T = [{ id: "t1", name: "One", isAdmin: true }, { id: "t2", name: "Two", isAdmin: false }, { id: "t3", name: "Three", isAdmin: true }];
  const mount = (integrations, tenants) => {
    const root = page.doc.createElement("div");
    const chrome = adminShell({ root, section: "integrations", hrefs: { home: "/" } });
    return { root, chrome, view: mountAdminIntegrations({ chrome, integrations, tenants, clock }) };
  };

  test("someone who administers nothing sees no controls, and nothing is asked", async () => {
    const { api, calls } = port();
    for (const [tenants, text] of [[[T[1]], "Workspace Admin access required"], [[], "Workspace Admin access required"], [null, "Could not load your Workspaces"]]) {
      const { root } = mount(api, tenants);
      await settle();
      expect(root.textContent).toContain(text);
      expect(at(root, "data-action", "create-token")).toBeUndefined();
    }
    expect(calls).toEqual([]);
  });

  test("a server refusal shows as no permission", async () => {
    const { root } = mount(port({ listTokens: async () => { throw err(403, "forbidden"); }, listWebhooks: async () => { throw err(403, "forbidden"); } }).api, T);
    await settle();
    expect(root.textContent).toContain("Only Workspace Admins can manage service tokens.");
    expect(root.textContent).toContain("Only Workspace Admins can manage webhooks.");
  });

  test("a service token made with the form's default scopes counts as a configured bot, until it is revoked", async () => {
    let rows = [];
    const { api, of } = port({
      listTokens: async () => rows, revokeToken: async () => { rows = rows.map(t => ({ ...t, revokedAt: 5 })); },
      createToken: async o => { const t = tok({ id: "s1", name: o.name, user: `bot:${o.botId}`, scopes: o.scopes, boardScope: o.boardScope }); rows = [t]; return { ...t, token: "pl_SECRET" }; },
    });
    const configured = botSignal({ board: "b9", loadWorkspaces: async () => ({ tenants: T, selected: "t1" }), listTokens: o => api.listTokens(o) });
    const { root, view } = mount(api, T);
    await settle();
    expect(await configured()).toBe(false);
    at(root, "data-token-name").value = "Bot"; at(root, "data-token-bot").value = "release";
    submit(root); await settle();
    expect(of("createToken")[0].scopes).toEqual(["boards:read"]);
    expect(await configured()).toBe(true);
    await api.revokeToken({ tenant: "t1", id: "s1" });
    expect(await configured()).toBe(false);
    view.destroy();
  });

  test("service tokens need a bot ID; switching Workspace re-scopes calls, drops late answers and clears a shown token", async () => {
    const slow = deferred();
    const { api, of } = port({ listTokens: async ({ tenant }) => (tenant === "t1" ? [tok({ id: "s1", user: "bot:ci" }), tok({ id: "u1" })] : []), listWebhooks: ({ tenant }) => (tenant === "t1" ? slow.promise : []) });
    const { root, view } = mount(api, T);
    await settle();
    expect(at(root, "data-token-id", "s1")).toBeTruthy();
    expect(at(root, "data-token-id", "u1")).toBeUndefined();
    at(root, "data-token-name").value = "Bot";
    submit(root); await settle();
    expect(of("createToken")).toEqual([]);
    at(root, "data-token-bot").value = "release";
    submit(root); await settle();
    expect(of("createToken")).toEqual([{ tenant: "t1", name: "Bot", scopes: ["boards:read"], boardScope: null, botId: "release" }]);
    expect(everything(root)).toContain("pl_SECRET");
    const picker = at(root, "data-tenant-select");
    expect(picker.children.length).toBe(2);   // only the Workspaces they administer
    picker.fire("change", { target: { value: "t3" } });
    slow.resolve([hook({ url: "https://late.test/" })]);
    await settle();
    expect(everything(root)).not.toContain("pl_SECRET");
    expect(root.textContent).not.toContain("late.test");
    expect(of("listTokens").at(-1)).toEqual({ tenant: "t3" });
    expect(of("listWebhooks").at(-1)).toEqual({ tenant: "t3" });
    view.destroy();
  });

  test("webhook life: add with a one-time secret, pause, edit, test ping, deliveries, delete", async () => {
    const { api, of } = port({
      testWebhook: async () => ({ ok: false, status: 500, durationMs: 34, attempts: 3, error: EVIL }),
      listDeliveries: async () => [{ id: "d1", webhookId: "new", event: "webhook.test", status: 500, ok: false, error: EVIL, durationMs: 34, createdAt: 1000 }, { id: "d2", webhookId: "new", event: "webhook.test", status: null, ok: false, error: "timeout", durationMs: 5000, createdAt: 900 }],
    });
    const p = createWebhookPanel({ api, tenant: "t1", clock });
    await settle();
    expect(p.el.textContent).toContain("No webhooks yet.");
    at(p.el, "data-webhook-url").value = "https://x.test/h";
    submit(p.el); await settle();
    expect(of("createWebhook")).toEqual([{ tenant: "t1", url: "https://x.test/h", events: ["board.changed"], active: true }]);
    expect(everything(p.el)).toContain("whsec_SECRET");
    click(p.el, "dismiss-secret");
    expect(everything(p.el)).not.toContain("whsec_SECRET");

    click(p.el, "toggle-webhook"); await settle();
    expect(of("updateWebhook")[0]).toEqual({ tenant: "t1", id: "new", active: false });
    expect(at(p.el, "data-action", "toggle-webhook").getAttribute("aria-checked")).toBe("false");
    click(p.el, "edit-webhook");
    const row = at(p.el, "data-webhook-id");
    at(row, "data-webhook-url").value = "https://y.test/";
    at(row, "data-event", "comment.added").checked = true;
    submit(row); await settle();
    expect(of("updateWebhook")[1]).toEqual({ tenant: "t1", id: "new", url: "https://y.test/", events: ["board.changed", "comment.added"] });
    expect(row.textContent).toContain("https://y.test/");

    expect(at(row, "data-action", "test-webhook").textContent).toBe("Send Test Ping");
    click(row, "test-webhook"); await settle();
    expect(row.textContent).toContain(`Test ping failed: HTTP 500 · 34 ms · 3 attempts · ${EVIL}`);
    const logBtn = at(row, "data-action", "toggle-deliveries");
    expect(logBtn.textContent).toBe("Recent Deliveries");
    logBtn.click(); await settle();
    expect(logBtn.getAttribute("aria-expanded")).toBe("true");
    expect(of("listDeliveries")).toEqual([{ tenant: "t1", id: "new", limit: 20 }]);
    expect(at(row, "data-delivery-id", "d1").textContent).toContain(`Failed 50034 ms${EVIL}`);
    expect(at(row, "data-delivery-id", "d2").textContent).toContain("timeout");
    logBtn.click();
    expect(at(row, "data-delivery-id")).toBeUndefined();

    click(row, "delete-webhook"); click(row, "delete-webhook-confirm"); await settle();
    expect(of("deleteWebhook")).toEqual([{ tenant: "t1", id: "new" }]);
    expect(at(p.el, "data-webhook-id")).toBeUndefined();
    p.destroy();
  });

  test("API errors keep what was typed and read as sentences; a failed load can be retried", async () => {
    let down = true;
    const { api } = port({ createWebhook: async () => { throw err(400, "forbidden-host"); }, listWebhooks: async () => { if (down) throw err(503, "unavailable"); return [hook()]; } });
    const p = createWebhookPanel({ api, tenant: "t1", clock });
    await settle();
    expect(at(p.el, "data-state", "error")).toBeTruthy();
    down = false; click(p.el, "retry"); await settle();
    expect(at(p.el, "data-webhook-id", "w1")).toBeTruthy();
    at(p.el, "data-webhook-url").value = "https://10.0.0.1/";
    submit(p.el); await settle();
    expect(p.el.textContent).toContain("private, loopback and metadata addresses are blocked");
    expect(at(p.el, "data-webhook-url").value).toBe("https://10.0.0.1/");
    p.destroy();
  });

  test("hostile names, users, URLs and Workspace names stay text", async () => {
    const { api } = port({ listTokens: async () => [tok({ name: EVIL, user: `bot:${EVIL}`, scopes: [EVIL], boardScope: EVIL })], listWebhooks: async () => [hook({ url: EVIL, events: [EVIL] })] });
    const { root, view } = mount(api, [{ id: "t1", name: EVIL, isAdmin: true }, { id: "t3", name: EVIL, isAdmin: true }]);
    await settle();
    expect(at(root, "data-token-id", "k1").textContent).toContain(EVIL);
    expect(at(root, "data-webhook-id", "w1").textContent).toContain(EVIL);
    expect(root.all().some(e => e.tagName === "IMG")).toBe(false);
    view.destroy();
  });
});
