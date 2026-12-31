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
  if (proxy != null) {
    try {
      const parsed = new URL(proxy);
      if (!/^https?:\/\/[^/]/i.test(proxy) || !["http:", "https:"].includes(parsed.protocol) ||
          parsed.pathname !== "/" || /[?#\s\\]/.test(proxy) || /%(?![0-9a-f]{2})/i.test(proxy)) throw Error();
    } catch {
      throw Error("Invalid WEBHOOK_EGRESS_PROXY");
    }
  }
  /**
   * Deliver a single signed webhook event to `sub.url`.
   * @param {import("../../../ports/webhook-delivery.js").WebhookSubscription} sub
   * @param {import("../../../ports/webhook-delivery.js").WebhookEvent} event
   * @returns {Promise<import("../../../ports/webhook-delivery.js").WebhookDeliveryResult>}
   */
  async function deliver(sub, event) {
    const urlCheck = validateWebhookUrl(sub?.url);
    if (!urlCheck.ok) {
      return {
        ok: false,
        status: 0,
        attempts: 0,
        deliveredAt: now(),
        error: urlCheck.code,
        message: urlCheck.message,
      };
    }

    if (typeof sub?.secret !== "string" || !sub.secret) {
      return {
        ok: false,
        status: 0,
        attempts: 0,
        deliveredAt: now(),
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

    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
      const tsSec = Math.floor(now() / 1000);
      lastSignature = await signWebhookPayload(sub.secret, tsSec, body);

      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      const abort = signal ? AbortSignal.any([signal, ctl.signal]) : ctl.signal;
      timer?.unref?.();

      try {
        abort.throwIfAborted();
        const target = new URL(urlCheck.url);
        const hostname = target.hostname.replace(/^\[|\]$/g, "");
        const answers = await Promise.race([
          lookup(hostname, { all: true }),
          /** @type {Promise<never>} */ (new Promise((_, reject) => abort.addEventListener("abort", () => reject(Error()), { once: true }))),
        ]);
        if (!answers.length || answers.some(({address}) => !isIP(address) || isForbiddenWebhookHost(address))) {
          return { ok: false, status: 0, attempts: attempt, deliveredAt: now(), error: "forbidden-host",
            message: "webhook host is not allowed" };
        }
        const host = target.host;
        const address = answers[0].address;
        target.hostname = isIP(address) === 6 ? `[${address}]` : address;
        abort.throwIfAborted();
        const res = await fetchImpl(target.href, {
          keepalive: false,
          proxy: proxy ?? "",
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

        lastStatus = res.status;
        if (res.status >= 200 && res.status < 300) {
          return {
            ok: true,
            status: res.status,
            attempts: attempt,
            deliveredAt: now(),
            signature: lastSignature,
          };
        }

        lastError = res.status >= 500 ? "upstream-5xx" : "upstream-4xx";
        lastMessage = `webhook endpoint responded with HTTP ${res.status}`;

        // Do not retry 4xx (or 3xx) responses; only retry 5xx.
        if (res.status < 500 || res.status >= 600) {
          return {
            ok: false,
            status: res.status,
            attempts: attempt,
            deliveredAt: now(),
            signature: lastSignature,
            error: lastError,
            message: lastMessage,
          };
        }
      } catch (err) {
        lastStatus = 0;
        if (ctl.signal.aborted) {
          lastError = "timeout";
          lastMessage = "webhook delivery timed out";
        } else {
          lastError = "network-error";
          lastMessage = !proxy && err instanceof Error ? err.message : "network error";
        }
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
      signature: lastSignature,
      error: lastError,
      message: lastMessage,
    };
  }

  return { deliver };
}
