// @ts-check
// HTTP driven adapter for the WebhookDelivery port (#27):
// - Signs every delivery with `X-Plenary-Signature: t=...,v1=...`
// - Enforces HTTPS-only + SSRF host guard and `redirect: "error"`
// - Enforces per-attempt request timeout
// - Retries on 5xx responses and transient network/timeout errors with backoff

import { lookup as resolve } from "node:dns/promises";
import { isIP } from "node:net";
import {
  isForbiddenWebhookHost,
  signWebhookPayload,
  validateWebhookUrl,
} from "../../../ports/webhook-delivery.js";

export const DEFAULT_WEBHOOK_TIMEOUT_MS = 5_000;
export const DEFAULT_WEBHOOK_MAX_RETRIES = 2;
export const DEFAULT_WEBHOOK_BACKOFF_MS = 200;

/**
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
function defaultSleep(ms, signal) {
  return new Promise(resolve => {
    function finish() {
      clearTimeout(t);
      signal?.removeEventListener("abort",finish);
      resolve();
    }
    const t = setTimeout(finish, ms);
    signal?.addEventListener("abort",finish,{once:true});
    t?.unref?.();
  });
}

/**
 * Create an HTTP webhook delivery adapter implementing `WebhookDeliveryPort`.
 *
 * @param {{
 *   fetchImpl?: (url: string, init: RequestInit & { proxy:string, tls:{serverName:string,rejectUnauthorized:boolean} }) => Promise<Response>,
 *   lookup?: (hostname: string, options: {all:true}) => Promise<readonly {address:string, family?:number}[]>,
 *   proxy?: string|null,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 *   maxRetries?: number,
 *   baseBackoffMs?: number,
 *   sleep?: (ms: number) => Promise<void>,
 *   now?: () => number,
 * }} [opts]
 * @returns {import("../../../ports/webhook-delivery.js").WebhookDeliveryPort}
 */
export function httpWebhookDelivery({
  fetchImpl = fetch,
  lookup = resolve,
  proxy = process.env.WEBHOOK_EGRESS_PROXY,
  signal,
  timeoutMs = DEFAULT_WEBHOOK_TIMEOUT_MS,
  maxRetries = DEFAULT_WEBHOOK_MAX_RETRIES,
  baseBackoffMs = DEFAULT_WEBHOOK_BACKOFF_MS,
  sleep,
  now = () => Date.now(),
} = {}) {
  const normalizedProxy = proxy === "" ? null : (proxy ?? null);
  if (normalizedProxy != null) {
    try {
      const parsed = new URL(normalizedProxy);
      if (!/^https?:\/\/[^/]/i.test(normalizedProxy) || !["http:", "https:"].includes(parsed.protocol) ||
          parsed.pathname !== "/" || /[?#\s\\]/.test(normalizedProxy) || /%(?![0-9a-f]{2})/i.test(normalizedProxy)) throw Error();
    } catch {
      throw Error("Invalid WEBHOOK_EGRESS_PROXY");
    }
  }
  /**
   * Deliver a single signed webhook event to `sub.url`.
   * @param {import("../../../ports/webhook-delivery.js").WebhookSubscription} sub
   * @param {import("../../../ports/webhook-delivery.js").WebhookEvent} event
   * @param {import("../../../ports/webhook-delivery.js").WebhookDeliverOptions} [opts]
   * @returns {Promise<import("../../../ports/webhook-delivery.js").WebhookDeliveryResult>}
   */
  async function deliver(sub, event, opts) {
    /** @type {import("../../../ports/webhook-delivery.js").WebhookAttemptRecord[]} */
    const attemptLog = [];
    /** @param {import("../../../ports/webhook-delivery.js").WebhookAttemptRecord} rec */
    const recordAttempt = async rec => {
      attemptLog.push(rec);
      if (opts?.onAttempt) {
        try { await opts.onAttempt(rec); } catch { /* delivery logging must never break delivery */ }
      }
    };

    const urlCheck = validateWebhookUrl(sub?.url);
    if (!urlCheck.ok) {
      const at = now();
      await recordAttempt({ status: null, ok: false, error: urlCheck.code ?? "bad-url", durationMs: 0, createdAt: at });
      return {
        ok: false,
        status: 0,
        attempts: 0,
        deliveredAt: at,
        durationMs: 0,
        attemptLog,
        error: urlCheck.code,
        message: urlCheck.message,
      };
    }

    if (typeof sub?.secret !== "string" || !sub.secret) {
      const at = now();
      await recordAttempt({ status: null, ok: false, error: "missing-secret", durationMs: 0, createdAt: at });
      return {
        ok: false,
        status: 0,
        attempts: 0,
        deliveredAt: at,
        durationMs: 0,
        attemptLog,
        error: "missing-secret",
        message: "webhook subscription has no signing secret",
      };
    }

    const body = JSON.stringify({
      id: event.id,
      type: event.type,
      timestamp: event.timestamp,
      data: event.data ?? {},
    });

    const totalAttempts = Math.max(1, 1 + Math.max(0, Math.floor(maxRetries)));
    let lastStatus = 0;
    let lastError = "delivery-failed";
    let lastMessage = "webhook delivery failed";
    let lastSignature = "";
    let lastDurationMs = 0;

    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
      const attemptStart = now();
      const tsSec = Math.floor(attemptStart / 1000);
      lastSignature = await signWebhookPayload(sub.secret, tsSec, body);

      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      const abort = signal ? AbortSignal.any([signal, ctl.signal]) : ctl.signal;
      timer?.unref?.();

      try {
        abort.throwIfAborted();
        const target = new URL(urlCheck.url);
        const hostname = target.hostname.replace(/^\[|\]$/g, "");
        const host = target.host;
        if (!normalizedProxy) {
          /** @type {() => void} */
          let onAbort;
          /** @type {Promise<never>} */
          const aborted = new Promise((_, reject) => {
            onAbort = () => reject(Error());
            abort.addEventListener("abort", onAbort, { once: true });
          });
          let answers;
          try {
            answers = await Promise.race([lookup(hostname, { all: true }), aborted]);
          } finally {
            abort.removeEventListener("abort", onAbort);
          }
          if (!answers.length || answers.some(({address}) => !isIP(address) || isForbiddenWebhookHost(address))) {
            const at = now();
            lastDurationMs = Math.max(0, at - attemptStart);
            await recordAttempt({ status: null, ok: false, error: "forbidden-host", durationMs: lastDurationMs, createdAt: at });
            return { ok: false, status: 0, attempts: attempt, deliveredAt: at, durationMs: lastDurationMs, attemptLog, error: "forbidden-host",
              message: "webhook host is not allowed" };
          }
          const address = answers[0].address;
          target.hostname = isIP(address) === 6 ? `[${address}]` : address;
        }
        abort.throwIfAborted();
        const res = await fetchImpl(target.href, {
          keepalive: false,
          proxy: normalizedProxy ?? "",
          tls: { serverName: hostname, rejectUnauthorized: true },
          method: "POST",
          headers: {
            host,
            "content-type": "application/json",
            "user-agent": "Plenary-Webhooks/1.0",
            "x-plenary-signature": lastSignature,
            "x-plenary-event": event.type,
            "x-plenary-delivery": event.id,
          },
          body,
          redirect: "error",
          signal: abort,
        });
        if (res.body) res.body.cancel().catch(() => {});

        const at = now();
        lastDurationMs = Math.max(0, at - attemptStart);
        lastStatus = res.status;
        if (res.status >= 200 && res.status < 300) {
          await recordAttempt({ status: res.status, ok: true, error: null, durationMs: lastDurationMs, createdAt: at });
          return {
            ok: true,
            status: res.status,
            attempts: attempt,
            deliveredAt: at,
            durationMs: lastDurationMs,
            attemptLog,
            signature: lastSignature,
          };
        }

        lastError = res.status >= 500 ? "upstream-5xx" : "upstream-4xx";
        lastMessage = `webhook endpoint responded with HTTP ${res.status}`;
        await recordAttempt({ status: res.status, ok: false, error: lastError, durationMs: lastDurationMs, createdAt: at });

        // Do not retry 4xx (or 3xx) responses; only retry 5xx.
        if (res.status < 500 || res.status >= 600) {
          return {
            ok: false,
            status: res.status,
            attempts: attempt,
            deliveredAt: at,
            durationMs: lastDurationMs,
            attemptLog,
            signature: lastSignature,
            error: lastError,
            message: lastMessage,
          };
        }
      } catch (err) {
        const at = now();
        lastDurationMs = Math.max(0, at - attemptStart);
        lastStatus = 0;
        if (ctl.signal.aborted) {
          lastError = "timeout";
          lastMessage = "webhook delivery timed out";
        } else {
          lastError = "network-error";
          lastMessage = !normalizedProxy && err instanceof Error ? err.message : "network error";
        }
        await recordAttempt({ status: null, ok: false, error: lastError, durationMs: lastDurationMs, createdAt: at });
      } finally {
        clearTimeout(timer);
      }

      if (signal?.aborted) break;
      if (attempt < totalAttempts && baseBackoffMs > 0) {
        const delay = baseBackoffMs * 2 ** (attempt - 1);
        await (sleep ? sleep(delay) : defaultSleep(delay,signal));
      }
    }

    return {
      ok: false,
      status: lastStatus,
      attempts: totalAttempts,
      deliveredAt: now(),
      durationMs: lastDurationMs,
      attemptLog,
      signature: lastSignature,
      error: lastError,
      message: lastMessage,
    };
  }

  return { deliver };
}
