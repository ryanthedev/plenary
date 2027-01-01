// @ts-check
/** @typedef {import("../ports/webhook-delivery.js").WebhookEvent} Event */
/** @typedef {{by:string,seq:number,stream:string,op:{do?:string,id?:string,thread?:string,anchor?:unknown,text?:string}}} Entry */

/**
 * One worker processes one event at a time, including its tenant fanout.
 * @param {{registry:Pick<import("../ports/registry.js").Registry,"listWebhooks"> & Partial<Pick<import("../ports/registry.js").Registry,"recordWebhookDelivery">>,
 * delivery:import("../ports/webhook-delivery.js").WebhookDeliveryPort,
 * secrets:Pick<Awaited<ReturnType<typeof import("./webhooks.js").webhookSecrets>>,"open">,
 * log:{warn(message:string,fields?:object):void}, controller:AbortController,
 * capacity?:number, concurrency?:number, debounceMs?:number}} options
 */
export function webhookDispatcher({
  registry,
  delivery,
  secrets,
  log,
  controller,
  capacity = 1024,
  concurrency = 8,
  debounceMs = 2000,
}) {
  /** @type {{tenant:string,event:Event}[]} */
  const queue = [];
  /** @type {Set<Promise<void>>} */
  const running = new Set();
  /** @type {Map<string,ReturnType<typeof setTimeout>>} */
  const timers = new Map();
  /** @type {Map<string,unknown>} */
  const anchors = new Map();
  let stopped = false,
    dropped = 0;

  /** @param {string} tenant @param {string} webhookId @param {string} eventType @param {import("../ports/webhook-delivery.js").WebhookAttemptRecord} attempt */
  async function recordAttempt(tenant, webhookId, eventType, attempt) {
    if (typeof registry.recordWebhookDelivery !== "function") return;
    try {
      await registry.recordWebhookDelivery({
        tenant,
        webhookId,
        event: eventType,
        status: attempt.status,
        ok: attempt.ok,
        error: attempt.error,
        durationMs: attempt.durationMs,
        createdAt: attempt.createdAt,
      });
    } catch {
      /* never break webhook delivery if log persistence fails */
    }
  }

  /** @param {{tenant:string,event:Event}} job */
  async function deliver({ tenant, event }) {
    for (const hook of await registry.listWebhooks(tenant)) {
      if (stopped) return;
      if (hook.tenant !== tenant || !hook.active || !hook.events.includes(/** @type {any} */ (event.type))) continue;
      let secret;
      try {
        secret = await secrets.open(hook);
      } catch {
        // The caught error can contain secret material.
        log.warn("webhook secret unavailable", { id: hook.id });
        await recordAttempt(tenant, hook.id, event.type, {
          status: null,
          ok: false,
          error: "secret-unavailable",
          durationMs: 0,
          createdAt: Date.now(),
        });
        continue;
      }
      if (stopped) return;
      let recorded = false;
      const started = Date.now();
      try {
        const result = await delivery.deliver(
          { ...hook, secret },
          event,
          {
            onAttempt: async (attempt) => {
              recorded = true;
              await recordAttempt(tenant, hook.id, event.type, attempt);
            },
          },
        );
        if (!recorded) {
          await recordAttempt(tenant, hook.id, event.type, {
            status: result.status || null,
            ok: Boolean(result.ok),
            error: result.ok ? null : (result.error ?? "delivery-failed"),
            durationMs: result.durationMs ?? Math.max(0, Date.now() - started),
            createdAt: result.deliveredAt ?? Date.now(),
          });
        }
        if (!result.ok && !stopped) {
          log.warn("webhook delivery failed", { id: hook.id, status: result.status, error: result.message ?? result.error });
        }
      } catch (err) {
        if (!recorded) {
          await recordAttempt(tenant, hook.id, event.type, {
            status: null,
            ok: false,
            error: "delivery-failed",
            durationMs: Math.max(0, Date.now() - started),
            createdAt: Date.now(),
          });
        }
        log.warn("webhook delivery failed", { id: hook.id, error: err?.message ?? String(err) });
      }
    }
  }
  function pump() {
    while (!stopped && running.size < concurrency && queue.length) {
      const job = queue.shift();
      if (!job) return;
      const task = deliver(job)
        .catch((err) => log.warn("webhook lookup failed", { error: err?.message ?? String(err) }))
        .finally(() => {
          running.delete(task);
          pump();
        });
      running.add(task);
    }
  }
  /** @param {string} tenant @param {Event["type"]} type @param {Record<string,unknown>} data */
  function emit(tenant, type, data) {
    if (stopped) return;
    if (queue.length >= capacity) {
      log.warn("webhook queue full", { dropped: ++dropped });
      return;
    }
    queue.push({ tenant, event: { id: crypto.randomUUID(), type, timestamp: Date.now(), data } });
    pump();
  }
  /** @param {string} tenant @param {string} boardId @param {Entry[]} entries */
  function onCommitted(tenant, boardId, entries) {
    if (stopped) return;
    const key = tenant + "/" + boardId;
    let changed = false;
    for (const { by, stream, seq, op } of entries) {
      if (stream === "records" && (op.do === "thread" || op.do === "move")) {
        if (anchors.size >= 10000) anchors.delete(anchors.keys().next().value);
        anchors.set(key + "/" + op.id, op.anchor);
      }
      if (by.startsWith("bot:")) continue;
      changed = true;
      if (stream !== "records" || (op.do !== "thread" && op.do !== "reply")) continue;
      const threadId = op.do === "thread" ? op.id : op.thread;
      emit(tenant, "comment.added", {
        boardId,
        threadId,
        commentId: op.id,
        text: op.text,
        anchor: anchors.get(key + "/" + threadId) ?? null,
        actorType: "human",
        seq,
      });
    }
    if (!changed) return;
    clearTimeout(timers.get(key));
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        emit(tenant, "board.changed", { boardId });
      }, debounceMs),
    );
  }
  return {
    onCommitted,
    /** @param {string} tenant @param {string} boardId @param {string} [user] */
    onRole: (tenant, boardId, user) => {
      emit(tenant, "role.changed", { boardId, ...(user ? { user } : {}) });
    },
    stats: () => ({ pending: timers.size, queued: queue.length, running: running.size, dropped }),
    async stop() {
      stopped = true;
      controller.abort();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      anchors.clear();
      queue.length = 0;
      let timer;
      try {
        await Promise.race([
          Promise.allSettled(running),
          new Promise((resolve) => {
            timer = setTimeout(resolve, 1000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
