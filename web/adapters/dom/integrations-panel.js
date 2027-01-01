// @ts-check
// Token and webhook panels (web/ports/integrations.js), shared by User Settings and the Admin Console.
// Each panel is bound to one tenant for its whole life; a caller that changes tenant destroys it and makes another.
// Names, URLs and errors are untrusted: they reach the page only through h() text. An issued token or secret lives in
// its one box on the page and nowhere else: dismissing it, issuing another, or destroying the panel clears it.
import { h, replace } from "./dom.js";
import { act, setOff } from "./access.js";
import { announce } from "./focus.js";
import { whenText } from "../../core/home.js";

/**
 * @typedef {import("../../ports/integrations.js").IntegrationsPort} IntegrationsPort
 * @typedef {import("../../ports/integrations.js").ApiTokenInfo} ApiTokenInfo
 * @typedef {import("../../ports/integrations.js").WebhookInfo} WebhookInfo
 * @typedef {{ now(): number }} Clock
 */

/** The scopes the server accepts (server/core/public-api.js, ALLOWED_API_SCOPES), with what each allows. */
export const TOKEN_SCOPES = Object.freeze([
  ["boards:read", "Read boards"],
  ["boards:write", "Change boards"],
  ["ai-runs:read", "Read AI runs"],
  ["ai-runs:write", "Record AI runs"],
  ["webhooks:read", "Read webhooks"],
  ["webhooks:write", "Manage webhooks"],
  ["tokens:read", "Read API tokens"],
  ["tokens:write", "Manage API tokens"],
  ["*", "Full access"],
]);

/** The events a webhook can subscribe to (server/core/webhooks.js, WEBHOOK_EVENTS). */
export const WEBHOOK_EVENT_CHOICES = Object.freeze([
  ["board.changed", "Board changed"],
  ["comment.added", "Comment added"],
  ["role.changed", "Role changed"],
]);

const ERROR_TEXT = {
  "network": "Could not reach the server. Check your connection and try again.",
  "unauthorized": "Your sign-in has expired. Sign in again.",
  "forbidden": "You don't have permission to do that in this Workspace.",
  "bad-name": "Enter a name of 1 to 100 characters.",
  "bad-scopes": "Choose at least one scope.",
  "bad-board-scope": "That is not a valid board ID.",
  "bad-bot-id": "A bot ID is 1 to 64 letters, digits, dots, dashes or underscores, and starts with a letter or digit.",
  "bad-url": "Enter a valid webhook URL.",
  "https-required": "The webhook URL must start with https://.",
  "forbidden-credentials": "The webhook URL must not contain a user name or password.",
  "forbidden-host": "That host is not allowed: private, loopback and metadata addresses are blocked.",
  "bad-events": "Choose at least one event.",
  "webhook-key-unset": "Webhooks are not set up on this server. Ask its operator to configure the webhook key.",
  "unavailable": "Webhook delivery is not available on this server.",
  "malformed": "The server sent an answer this page does not understand.",
};

/** What to tell a person about a failed call. @param {any} err @param {string} [notFound] */
export function integrationErrorText(err, notFound = "That item no longer exists. Refresh the list.") {
  if (err?.code === "not-found") return notFound;
  if (err?.code === "rate-limited") return err.retryAfterSec ? `Too many requests. Try again in ${err.retryAfterSec} s.` : "Too many requests. Wait a moment and try again.";
  return ERROR_TEXT[err?.code] ?? `The request failed: ${err?.message || "unknown error"}`;
}

const field = (label, control, hint = null) => h("label.integ-field", {}, h("span.integ-label", {}, label), control, hint ? h("span.hint", {}, hint) : null);

/** A labelled group of checkboxes. @param {string} legend @param {ReadonlyArray<readonly string[]>} choices @param {readonly string[]} on @param {string} attr */
function checks(legend, choices, on, attr) {
  const inputs = choices.map(([value]) => {
    const input = h("input", { type: "checkbox", [attr]: value });
    input.checked = on.includes(value);
    return { value, input };
  });
  return {
    el: h("fieldset.integ-checks", {}, h("legend.integ-label", {}, legend),
      choices.map(([value, label], i) => h("label.integ-check", {}, inputs[i].input, h("span", {}, label), h("code", {}, value)))),
    values: () => inputs.filter(c => c.input.checked).map(c => c.value),
    set: next => { for (const c of inputs) c.input.checked = next.includes(c.value); },
  };
}

/** A line that reports the last action; errors are announced as alerts. */
function statusLine() {
  const el = h("p.integ-status", { hidden: true });
  return {
    el,
    say(text, bad = false) {
      el.setAttribute("role", bad ? "alert" : "status");
      el.setAttribute("data-tone", bad ? "bad" : "ok");
      el.textContent = text;
      el.hidden = !text;
    },
  };
}

/** The one place an issued plaintext is shown. */
function secretBox() {
  const el = h("div.integ-secret", { role: "group", "aria-label": "New credential", hidden: true });
  let input = null;
  function clear() {
    if (input) input.value = "";
    input = null;
    replace(el);
    el.hidden = true;
  }
  /** @param {{ title: string, value: string, copyLabel: string, onDismiss: () => void }} o */
  function show({ title, value, copyLabel, onDismiss }) {
    clear();
    const box = h("input.field.integ-secret-value", { type: "text", readonly: true, autocomplete: "off", spellcheck: "false", "aria-label": title, value });
    input = box;
    const note = statusLine();
    const copy = async () => {
      try {
        await globalThis.navigator.clipboard.writeText(box.value);
        if (input === box) note.say("Copied.");
      } catch {
        if (input !== box) return;
        box.focus();
        box.select();
        note.say("Could not copy automatically. The value is selected: copy it with your keyboard.", true);
      }
    };
    replace(el,
      h("strong", {}, title),
      h("p.integ-warning", { role: "alert" }, "Copy it now and keep it somewhere safe. You won't be able to see it again."),
      h("div.integ-secret-row", {}, box,
        h("button.btn.primary", { type: "button", "data-action": "copy-secret", onclick: copy }, copyLabel),
        h("button.btn", { type: "button", "data-action": "dismiss-secret", onclick: () => { clear(); onDismiss(); } }, "Done, I saved it")),
      note.el);
    el.hidden = false;
    box.focus();
    box.select?.();
  }
  return { el, show, clear };
}

/**
 * A button that asks once more before it acts.
 * @param {{ label: string, confirm: string, action: string, name: string, run: () => Promise<boolean> }} o   `name`: what it acts on, for screen readers; `run` resolves to whether it was done
 */
function confirmButton({ label, confirm, action, name, run }) {
  const el = h("span.integ-confirm");
  let busy = false;
  const rest = () => h("button.btn.btn-danger-ghost", { type: "button", "data-action": action, "aria-label": `${label} ${name}`, onclick: ask }, label);
  function ask() {
    const yes = act({ class: "btn-danger", "data-action": `${action}-confirm`, "aria-label": `${confirm} ${name}` }, confirm, async () => {
      busy = true;
      setOff(yes, true); setOff(no, true);
      const done = await run();
      busy = false;
      const b = rest();
      replace(el, b);
      if (!done) b.focus();
    }, () => busy);
    const no = act({ "data-action": `${action}-cancel` }, "Cancel", () => { const b = rest(); replace(el, b); b.focus(); }, () => busy);
    replace(el, yes, no);
    yes.focus();
  }
  replace(el, rest());
  return el;
}

/**
 * The list half both panels share: loading, forbidden, error with a retry, empty, or rows.
 * @template T
 * @param {{ label: string, load: () => Promise<T[]>, row: (item: T) => HTMLElement, empty: string, forbidden: string, failed: string, alive: () => boolean }} o
 */
function listView({ label, load, row, empty, forbidden, failed, alive }) {
  const heading = h("h3.integ-list-head", { tabindex: "-1" }, label);
  const body = h("div.integ-list-body");
  /** @type {{ item: T, el: HTMLElement }[]} */
  let rows = [];
  let seq = 0;
  const draw = () => replace(body, rows.length ? h("ul.integ-list", { "aria-label": label }, rows.map(r => r.el)) : h("p.integ-empty", {}, empty));
  async function refresh() {
    const mine = ++seq;
    replace(body, h("p.muted", { role: "status", "data-state": "loading" }, "Loading…"));
    try {
      const items = await load();
      if (!alive() || mine !== seq) return;
      rows = items.map(item => ({ item, el: row(item) }));
      draw();
    } catch (err) {
      if (!alive() || mine !== seq) return;
      rows = [];
      if (err?.status === 403) { replace(body, h("p.integ-empty", { role: "alert", "data-state": "forbidden" }, forbidden)); return; }
      replace(body, h("div.integ-failed", { role: "alert", "data-state": "error" },
        h("p", {}, `${failed} ${integrationErrorText(err)}`),
        h("button.btn", { type: "button", "data-action": "retry", onclick: () => { heading.focus(); refresh(); } }, "Try again")));
    }
  }
  return {
    el: h("section.integ-section", {}, heading, body),
    refresh,
    /** Put a new item first. A list still loading is asked again instead, so neither answer hides the other. @param {T} item @param {boolean} ready */
    add(item, ready) { if (!ready) { refresh(); return; } rows = [{ item, el: row(item) }, ...rows]; draw(); },
    /** @param {T} item */
    remove(item) { rows = rows.filter(r => r.item !== item); draw(); heading.focus(); },
    ready: () => !body.children[0]?.getAttribute?.("data-state"),
    focus: () => heading.focus(),
  };
}

/**
 * API tokens of one tenant: the signed-in person's own (`kind: "user"`), or its `bot:` service tokens (`kind: "service"`, admins).
 * @param {{ api: IntegrationsPort, tenant: string, kind: "user" | "service", user?: string | null, board?: string | null, clock?: Clock }} o
 */
export function createTokenPanel({ api, tenant, kind, user = null, board = null, clock = { now: () => Date.now() } }) {
  const service = kind === "service";
  if (!service && !user) throw new TypeError("createTokenPanel: a user panel needs the signed-in user");
  let destroyed = false, busy = false;
  const status = statusLine(), secret = secretBox();
  const name = h("input.field", { type: "text", maxlength: "100", autocomplete: "off", placeholder: service ? "e.g. Release bot" : "e.g. My laptop", "data-token-name": "1" });
  const botId = h("input.field", { type: "text", maxlength: "64", autocomplete: "off", placeholder: "e.g. release-bot", "data-token-bot": "1" });
  const boardScope = h("input.field", { type: "text", maxlength: "64", autocomplete: "off", placeholder: "All boards it can open", "data-token-board": "1" });
  const scopes = checks("Scopes", TOKEN_SCOPES, ["boards:read"], "data-scope");

  /** @param {ApiTokenInfo} t */
  const row = t => h("li.integ-row", { "data-token-id": t.id },
    h("div.integ-row-main", {},
      h("strong.integ-name", {}, t.name),
      service ? h("code.integ-who", {}, t.user) : null,
      h("span.integ-meta", {}, t.scopes.join(", ")),
      h("span.integ-meta", {}, t.boardScope ? `Board ${t.boardScope} only` : "All boards", " · ",
        t.lastUsedAt == null ? "Never used" : `Last used ${whenText(t.lastUsedAt, clock.now())}`, " · ", `Created ${whenText(t.createdAt, clock.now())}`)),
    confirmButton({ label: "Revoke", confirm: "Revoke now", action: "revoke-token", name: t.name, run: () => revoke(t) }));

  const list = listView({
    label: service ? "Service tokens" : "Your tokens",
    load: async () => (await api.listTokens(service ? { tenant } : { tenant, user }))
      .filter(t => t.revokedAt == null && (service ? t.user.startsWith("bot:") : t.user === user)),
    row,
    empty: service ? "No service tokens." : "You have no tokens.",
    forbidden: service ? "Only Workspace Admins can manage service tokens." : "You can't use API tokens in this Workspace.",
    failed: "Could not load the tokens.",
    alive: () => !destroyed,
  });

  async function revoke(t) {
    try {
      await api.revokeToken({ tenant, id: t.id });
    } catch (err) {
      if (!destroyed) status.say(integrationErrorText(err, "That token is already revoked. Refresh the list."), true);
      return false;
    }
    if (destroyed) return true;
    list.remove(t);
    status.say(`Revoked “${t.name}”.`);
    return true;
  }

  const create = h("button.btn.primary", { type: "submit", "data-action": "create-token" }, "Create token");
  async function submit() {
    if (busy || destroyed) return;
    const wanted = {
      tenant, name: String(name.value).trim(), scopes: scopes.values(),
      boardScope: String(boardScope.value).trim() || null,
      ...(service ? { botId: String(botId.value).trim() } : {}),
    };
    if (!wanted.name) { status.say(ERROR_TEXT["bad-name"], true); name.focus(); return; }
    // Without a bot ID the server would issue the admin's own token instead.
    if (service && !wanted.botId) { status.say(ERROR_TEXT["bad-bot-id"], true); botId.focus(); return; }
    if (!wanted.scopes.length) { status.say(ERROR_TEXT["bad-scopes"], true); return; }
    busy = true; setOff(create, true); status.say("Creating…");
    try {
      const { token, ...info } = await api.createToken(wanted);
      if (destroyed) return;
      name.value = ""; botId.value = ""; boardScope.value = ""; scopes.set(["boards:read"]);
      status.say("");
      list.add(info, list.ready());
      secret.show({ title: `New token: ${info.name}`, value: token, copyLabel: "Copy token", onDismiss: list.focus });
      announce("Token created. Copy it now.");
    } catch (err) {
      if (!destroyed) status.say(integrationErrorText(err, "No such board in this Workspace, or you can't open it."), true);
    } finally {
      busy = false; setOff(create, false);
    }
  }

  const el = h("div.integ-panel", { "data-token-panel": kind },
    secret.el,
    h("form.integ-form", { onsubmit: e => { e.preventDefault?.(); submit(); } },
      field("Name", name),
      service ? field("Bot ID", botId, "The token acts as bot:<ID>, not as you.") : null,
      scopes.el,
      field("Board ID (optional)", boardScope, "Limits the token to one board."),
      h("div.integ-acts", {},
        board ? h("button.btn", { type: "button", "data-action": "scope-this-board", onclick: () => { boardScope.value = board; boardScope.focus(); } }, "Use this board") : null,
        create)),
    status.el,
    list.el,
    h("p.muted", { "data-token-expiry-note": "1" }, "Revoked tokens aren't listed. An expired one still is: the server doesn't report when a token expires."));
  list.refresh();
  return { el, destroy() { destroyed = true; secret.clear(); } };
}

/**
 * Outgoing webhooks of one tenant (admins).
 * @param {{ api: IntegrationsPort, tenant: string, clock?: Clock }} o
 */
export function createWebhookPanel({ api, tenant, clock = { now: () => Date.now() } }) {
  let destroyed = false, busy = false;
  const status = statusLine(), secret = secretBox();
  const urlInput = value => h("input.field", { type: "url", maxlength: "2048", autocomplete: "off", placeholder: "https://example.com/hooks/plenary", "data-webhook-url": "1", value });

  const url = urlInput(""), events = checks("Events", WEBHOOK_EVENT_CHOICES, ["board.changed"], "data-event");
  const active = h("input", { type: "checkbox", "data-webhook-active": "1" });
  active.checked = true;

  const list = listView({
    label: "Webhooks",
    load: () => api.listWebhooks({ tenant }),
    row: webhookRow,
    empty: "No webhooks yet.",
    forbidden: "Only Workspace Admins can manage webhooks.",
    failed: "Could not load the webhooks.",
    alive: () => !destroyed,
  });

  /** One webhook: its own state, so an open log or a half-typed edit survives what happens to other rows. @param {WebhookInfo} initial */
  function webhookRow(initial) {
    let hook = initial, working = false, logSeq = 0;
    const el = h("li.integ-row.integ-hook", { "data-webhook-id": hook.id });
    const head = h("div.integ-row-main"), editor = h("div.integ-editor", { hidden: true }), note = statusLine();
    const log = h("div.integ-log", { hidden: true, role: "region", "aria-label": "Recent Deliveries", "aria-live": "polite" });
    const isOff = () => working;
    const toggle = act({ role: "switch", "data-action": "toggle-webhook" }, "", () => patch({ active: !hook.active }, hook.active ? "Webhook paused." : "Webhook active."), isOff);
    const edit = act({ "data-action": "edit-webhook", "aria-expanded": "false" }, "Edit", () => (editor.hidden ? openEditor() : closeEditor()), isOff);
    const ping = act({ "data-action": "test-webhook" }, "Send Test Ping", sendTest, isOff);
    const logBtn = h("button.btn", { type: "button", "data-action": "toggle-deliveries", "aria-expanded": "false", onclick: () => setLog(log.hidden) }, "Recent Deliveries");

    function draw() {
      replace(head, h("strong.integ-name.integ-url", {}, hook.url), h("span.integ-meta", {}, hook.events.join(", ")));
      toggle.textContent = hook.active ? "Active" : "Paused";
      toggle.setAttribute("aria-checked", String(hook.active));
      for (const [b, label] of /** @type {const} */ ([[toggle, "Deliver events to"], [edit, "Edit"], [ping, "Send Test Ping to"], [logBtn, "Recent Deliveries of"]])) b.setAttribute("aria-label", `${label} ${hook.url}`);
    }
    const setWorking = on => { working = on; for (const b of [toggle, edit, ping]) setOff(b, on); };

    /** @returns {Promise<boolean>} saved */
    async function patch(change, done) {
      if (working || destroyed) return false;
      setWorking(true);
      try {
        const next = await api.updateWebhook({ tenant, id: hook.id, ...change });
        if (destroyed) return false;
        hook = next;
        draw();
        note.say(done);
        return true;
      } catch (err) {
        if (!destroyed) note.say(integrationErrorText(err), true);
        return false;
      } finally { setWorking(false); }
    }
    function closeEditor() { editor.hidden = true; replace(editor); edit.setAttribute("aria-expanded", "false"); edit.focus(); }
    function openEditor() {
      const u = urlInput(hook.url), ev = checks("Events", WEBHOOK_EVENT_CHOICES, hook.events, "data-event");
      const save = async () => {
        const change = { url: String(u.value).trim(), events: ev.values() };
        if (!change.events.length) { note.say(ERROR_TEXT["bad-events"], true); return; }
        if (await patch(change, "Webhook saved.")) closeEditor();
      };
      replace(editor, h("form.integ-form", { novalidate: true, onsubmit: e => { e.preventDefault?.(); save(); } }, field("URL", u), ev.el,
        h("div.integ-acts", {}, h("button.btn", { type: "button", "data-action": "cancel-edit", onclick: closeEditor }, "Cancel"), h("button.btn.primary", { type: "submit", "data-action": "save-webhook" }, "Save"))));
      editor.hidden = false;
      edit.setAttribute("aria-expanded", "true");
      u.focus();
    }
    async function sendTest() {
      setWorking(true);
      note.say("Sending a test ping…");
      try {
        const r = await api.testWebhook({ tenant, id: hook.id });
        if (destroyed) return;
        const facts = [r.status == null ? "no response" : `HTTP ${r.status}`, `${r.durationMs} ms`, ...(r.attempts > 1 ? [`${r.attempts} attempts`] : []), ...(r.error ? [r.error] : [])].join(" · ");
        note.say(`${r.ok ? "Test ping delivered" : "Test ping failed"}: ${facts}`, !r.ok);
        if (!log.hidden) loadLog();
      } catch (err) {
        if (!destroyed) note.say(integrationErrorText(err), true);
      } finally { setWorking(false); }
    }
    function setLog(open) {
      log.hidden = !open;
      logBtn.setAttribute("aria-expanded", String(open));
      if (open) loadLog(); else { logSeq++; replace(log); }
    }
    async function loadLog() {
      const mine = ++logSeq;
      replace(log, h("p.muted", {}, "Loading…"));
      const again = label => h("button.btn", { type: "button", "data-action": "refresh-deliveries", onclick: () => { logBtn.focus(); loadLog(); } }, label);
      try {
        const rows = await api.listDeliveries({ tenant, id: hook.id, limit: 20 });
        if (destroyed || mine !== logSeq) return;
        replace(log, rows.length
          ? h("div.integ-table-wrap", {}, h("table.integ-table", {},
            h("thead", {}, h("tr", {}, ["Event", "Status", "Duration", "Error", "When"].map(t => h("th", { scope: "col" }, t)))),
            h("tbody", {}, rows.map(d => h("tr", { "data-delivery-id": d.id },
              h("td", {}, d.event),
              h("td", {}, h("span", { class: `badge ${d.ok ? "badge-ok" : "badge-danger"}` }, `${d.ok ? "OK" : "Failed"}${d.status == null ? "" : ` ${d.status}`}`)),
              h("td", {}, `${d.durationMs} ms`),
              h("td.integ-err", {}, d.error ?? "—"),
              h("td", {}, whenText(d.createdAt, clock.now())))))))
          : h("p.integ-empty", {}, "No deliveries yet."), again("Refresh"));
      } catch (err) {
        if (destroyed || mine !== logSeq) return;
        replace(log, h("p", { role: "alert" }, `Could not load the deliveries. ${integrationErrorText(err)}`), again("Try again"));
      }
    }
    async function remove() {
      try {
        await api.deleteWebhook({ tenant, id: hook.id });
      } catch (err) {
        if (!destroyed) note.say(integrationErrorText(err), true);
        return false;
      }
      if (destroyed) return true;
      list.remove(initial);
      status.say("Webhook deleted.");
      return true;
    }

    draw();
    el.append(head, h("div.integ-acts", {}, toggle, edit, ping, logBtn,
      confirmButton({ label: "Delete", confirm: "Delete now", action: "delete-webhook", name: hook.url, run: remove })), editor, note.el, log);
    return el;
  }

  const create = h("button.btn.primary", { type: "submit", "data-action": "create-webhook" }, "Add webhook");
  async function submit() {
    if (busy || destroyed) return;
    const wanted = { tenant, url: String(url.value).trim(), events: events.values(), active: Boolean(active.checked) };
    if (!wanted.url) { status.say(ERROR_TEXT["bad-url"], true); url.focus(); return; }
    if (!wanted.events.length) { status.say(ERROR_TEXT["bad-events"], true); return; }
    busy = true; setOff(create, true); status.say("Adding…");
    try {
      const { secret: plain, ...info } = await api.createWebhook(wanted);
      if (destroyed) return;
      url.value = ""; events.set(["board.changed"]); active.checked = true;
      status.say("");
      list.add(info, list.ready());
      secret.show({ title: "Signing secret for the new webhook", value: plain, copyLabel: "Copy secret", onDismiss: list.focus });
      announce("Webhook added. Copy its signing secret now.");
    } catch (err) {
      if (!destroyed) status.say(integrationErrorText(err), true);
    } finally {
      busy = false; setOff(create, false);
    }
  }

  const el = h("div.integ-panel", { "data-webhook-panel": "1" },
    secret.el,
    h("form.integ-form", { novalidate: true, onsubmit: e => { e.preventDefault?.(); submit(); } },
      field("URL", url, "Must be a public https:// address."),
      events.el,
      h("label.integ-check", {}, active, h("span", {}, "Active")),
      h("div.integ-acts", {}, create)),
    status.el,
    list.el);
  list.refresh();
  return { el, destroy() { destroyed = true; secret.clear(); } };
}

/** A Workspace picker; nothing when there is no choice to make. @param {Array<{ id: string, name?: string | null }>} tenants @param {string} selected @param {(id: string) => void} onPick */
export function tenantPicker(tenants, selected, onPick) {
  if (tenants.length < 2) return null;
  const sel = h("select.field", { "data-tenant-select": "1", onchange: e => onPick(e.target.value) }, tenants.map(t => h("option", { value: t.id }, t.name || t.id)));
  sel.value = selected;
  return field("Workspace", sel);
}

/**
 * The API Tokens tab of User Settings: finds the person's Workspaces, then shows their own tokens in the chosen one.
 * @param {import("../../ports/integrations.js").UserIntegrations & { clock?: Clock }} o
 */
export function createUserTokens({ api, user, board = null, loadWorkspaces, clock }) {
  const el = h("div.integ-user");
  let destroyed = false;
  /** @type {ReturnType<typeof createTokenPanel> | null} */
  let panel = null;
  async function load() {
    replace(el, h("p.muted", { role: "status", "data-state": "loading" }, "Loading…"));
    let found;
    try { found = await loadWorkspaces(); } catch (err) {
      if (destroyed) return;
      replace(el, h("div.integ-failed", { role: "alert", "data-state": "error" }, h("p", {}, `Could not load your Workspaces. ${integrationErrorText(err)}`),
        h("button.btn", { type: "button", "data-action": "retry", onclick: load }, "Try again")));
      return;
    }
    if (destroyed) return;
    const { tenants, selected } = found;
    if (!tenants.length) { replace(el, h("p.integ-empty", {}, "API tokens belong to a Workspace, and you are not a member of one.")); return; }
    const host = h("div");
    const show = tenant => {
      panel?.destroy();
      panel = createTokenPanel({ api, tenant, kind: "user", user, board, clock });
      replace(host, panel.el);
    };
    const first = tenants.find(t => t.id === selected)?.id ?? tenants[0].id;
    replace(el, h("p.settings-row-desc", {}, "Use a token to call the Plenary API as yourself. Treat it like a password."), tenantPicker(tenants, first, show), host);
    show(first);
  }
  load();
  return { el, destroy() { destroyed = true; panel?.destroy(); panel = null; replace(el); } };
}
