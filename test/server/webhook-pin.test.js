import { expect, test } from "bun:test";
import { createServer } from "node:https";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { httpWebhookDelivery } from "../../server/adapters/driven/webhooks/http.js";
import { isForbiddenWebhookHost } from "../../server/core/webhooks.js";

const sub = { url: "https://hooks.example.org/a", secret: "secret", id: "h", events: ["board.changed"] };
const event = { id: "evt", type: "board.changed", timestamp: 1, data: {} };
const publicAnswer = { address: "93.184.216.34" };

test("rejects reserved ranges, mixed answers and rebinding on retry", async () => {
  for (const address of [
    "10.0.0.1",
    "fd00::1",
    "0:0:0:0:0:ffff:10.0.0.1",
    "64:ff9b::abcd",
    "64:ff9b:1::1",
    "2002::1",
    "2001:0000::1",
    "2001:db8::1",
    "198.51.100.1",
  ]) {
    expect(isForbiddenWebhookHost(address)).toBe(true);
    for (const answers of [[{ address }], [publicAnswer, { address }]]) {
      let calls = 0;
      const adapter = httpWebhookDelivery({
        lookup: async () => answers,
        fetchImpl: async () => {
          calls++;
          return new Response();
        },
      });
      expect((await adapter.deliver(sub, event)).error).toBe("forbidden-host");
      expect(calls).toBe(0);
    }
  }
  expect(isForbiddenWebhookHost("[2606:4700:4700::1111]")).toBe(false);
  let count = 0;
  const adapter = httpWebhookDelivery({
    baseBackoffMs: 0,
    lookup: async () => [count++ ? { address: "::1" } : publicAnswer],
    fetchImpl: async () => new Response(null, { status: 503 }),
  });
  expect((await adapter.deliver(sub, event)).error).toBe("forbidden-host");
  expect(count).toBe(2);
  expect(() => httpWebhookDelivery({ proxy: "invalid" })).toThrow();
});

test("pinned TLS keeps SNI, Host and hostname verification", async () => {
  const cwd = mkdtempSync(tmpdir() + "/pin-");
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        "key",
        "-out",
        "cert",
        "-days",
        "1",
        "-subj",
        "/CN=hooks.example.org",
        "-addext",
        "subjectAltName=DNS:hooks.example.org",
      ],
      { cwd, stdio: "ignore" },
    );
    const cert = readFileSync(cwd + "/cert", "utf8");
    const seen = [];
    const server = createServer({ cert, key: readFileSync(cwd + "/key") }, (req, res) => {
      seen.push([req.socket.servername, req.headers.host]);
      res.end("ok");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const port = server.address().port;
      const dials = [];
      const adapter = httpWebhookDelivery({
        maxRetries: 0,
        lookup: async () => [publicAnswer],
        fetchImpl: (url, init) => {
          const dest = new URL(url);
          dials.push(dest.hostname);
          dest.hostname = "127.0.0.1";
          return fetch(dest, { ...init, tls: { ...init.tls, ca: cert } });
        },
      });
      const send = (name) => adapter.deliver({ ...sub, url: `https://${name}:${port}/a` }, event);
      expect(await send("hooks.example.org")).toMatchObject({ ok: true });
      expect(await send("wrong.example.org")).toMatchObject({ ok: false, error: "network-error" });
      expect(dials).toEqual([publicAnswer.address, publicAnswer.address]);
      expect(seen).toEqual([["hooks.example.org", `hooks.example.org:${port}`]]);
    } finally {
      server.close();
    }
  } finally {
    rmSync(cwd, { recursive: true });
  }
});

test("proxy preserves destination hostname for CONNECT without local DNS lookup or direct fallback", async () => {
  const { createServer } = await import("node:net");
  const attempts = [];
  const proxy = createServer((socket) => {
    socket.once("data", (data) => {
      attempts.push(data.toString().split("\r\n")[0]);
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
    });
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  try {
    let lookups = 0;
    const adapter = httpWebhookDelivery({
      lookup: async () => { lookups++; return [publicAnswer]; },
      maxRetries: 0,
      proxy: `http://test:private-password@127.0.0.1:${proxy.address().port}`,
    });
    // Forbidden schemes, hosts and private literals are still rejected before dispatch.
    for (const badUrl of ["http://hooks.example.org/a", "https://localhost/a", "https://127.0.0.1/a", "https://10.0.0.1/a", "https://[::1]/a"]) {
      const denied = await adapter.deliver({ ...sub, url: badUrl }, event);
      expect(denied.ok).toBe(false);
      expect(["https-required", "forbidden-host"]).toContain(denied.error);
    }
    expect(attempts).toEqual([]);
    expect(lookups).toBe(0);

    const result = await adapter.deliver(sub, event);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("private-password");
    expect(lookups).toBe(0);
    expect(attempts).toEqual(["CONNECT hooks.example.org:443 HTTP/1.1"]);
  } finally {
    proxy.close();
  }
});

test("DNS time is charged to the attempt timeout", async () => {
  let dialed = false;
  const adapter = httpWebhookDelivery({
    timeoutMs: 10,
    maxRetries: 0,
    lookup: () => new Promise(() => {}),
    fetchImpl: async () => {
      dialed = true;
      return new Response();
    },
  });
  expect((await adapter.deliver(sub, event)).error).toBe("timeout");
  expect(dialed).toBe(false);
});

for (const outcome of ["success", "rejection", "abort"]) {
  test(`DNS abort listener is removed on ${outcome} before fetching or returning`, async () => {
    const proto = AbortSignal.prototype;
    const added = [], removed = [];
    const controller = new AbortController();
    let atFetch;
    const restore = [];
    try {
      for (const [method, calls] of [["addEventListener", added], ["removeEventListener", removed]]) {
        const descriptor = Object.getOwnPropertyDescriptor(proto, method);
        const original = proto[method];
        restore.push(() => descriptor ? Object.defineProperty(proto, method, descriptor) : delete proto[method]);
        proto[method] = function (type, listener, options) {
          if (type === "abort") calls.push([this, listener]);
          return original.call(this, type, listener, options);
        };
      }
      const adapter = httpWebhookDelivery({
        proxy: "", maxRetries: 0, signal: controller.signal,
        lookup: async () => {
          if (outcome === "rejection") throw Error("DNS failed");
          if (outcome === "abort") {
            queueMicrotask(() => controller.abort());
            return new Promise(() => {});
          }
          return [publicAnswer];
        },
        fetchImpl: async () => {
          atFetch = removed.length;
          return new Response();
        },
      });
      expect((await adapter.deliver(sub, event)).ok).toBe(outcome === "success");
      expect(added.length).toBeGreaterThan(0);
      expect(removed).toEqual(added);
      expect(atFetch).toBe(outcome === "success" ? added.length : undefined);
    } finally {
      for (const reset of restore) reset();
    }
  });
}
