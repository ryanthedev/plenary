// @ts-check
// The saved sign-ins file (`~/.config/plenary/credentials.json`) and which URL and token a command uses.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { PlenaryError } from "./errors.js";
import { normalizeBaseUrl } from "./urls.js";

/**
 * Resolve the path to the Plenary credentials file (`~/.config/plenary/credentials.json` by default,
 * overridable via `credPath` or `env.PLENARY_CREDENTIALS_PATH`).
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [credPath]
 * @returns {string}
 */
export function getCredentialsPath(env = process.env, credPath) {
  if (typeof credPath === "string" && credPath.trim()) return credPath.trim();
  if (typeof env?.PLENARY_CREDENTIALS_PATH === "string" && env.PLENARY_CREDENTIALS_PATH.trim()) {
    return env.PLENARY_CREDENTIALS_PATH.trim();
  }
  return join(homedir(), ".config", "plenary", "credentials.json");
}

/**
 * Read saved Plenary credentials from disk. Returns `{ defaultUrl: null, servers: {} }` if missing or unreadable.
 * @param {{ env?: Record<string, string | undefined>, credPath?: string }} [opts]
 * @returns {{ defaultUrl: string | null, servers: Record<string, { token: string, expiresAt: number | null, user: { id: string, name: string | null, email: string | null } | null }> }}
 */
export function readCredentials({ env = process.env, credPath } = {}) {
  const path = getCredentialsPath(env, credPath);
  if (!existsSync(path)) return { defaultUrl: null, servers: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { defaultUrl: null, servers: {} };
    }
    let defaultUrl = null;
    if (typeof parsed.defaultUrl === "string" && parsed.defaultUrl.trim()) {
      try { defaultUrl = normalizeBaseUrl(parsed.defaultUrl); } catch { defaultUrl = null; }
    }
    const servers = parsed.servers && typeof parsed.servers === "object" && !Array.isArray(parsed.servers)
      ? parsed.servers
      : {};
    return { defaultUrl, servers };
  } catch {
    return { defaultUrl: null, servers: {} };
  }
}

/**
 * Atomically write Plenary credentials to disk with `0700` directory and `0600` file permissions.
 * @param {{ defaultUrl: string | null, servers: Record<string, any> }} creds
 * @param {{ env?: Record<string, string | undefined>, credPath?: string }} [opts]
 * @returns {string} written file path
 */
export function writeCredentials(creds, { env = process.env, credPath } = {}) {
  const path = getCredentialsPath(env, credPath);
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* best-effort on non-POSIX filesystems */ }
  const tmp = `${path}.tmp.${process.pid}.${randomBytes(8).toString("hex")}`;
  const body = JSON.stringify({
    defaultUrl: creds.defaultUrl ?? null,
    servers: creds.servers ?? {},
  }, null, 2) + "\n";
  try {
    writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600, flag: "wx" });
    try { chmodSync(tmp, 0o600); } catch { /* best-effort */ }
    renameSync(tmp, path);
    try { chmodSync(path, 0o600); } catch { /* best-effort */ }
    return path;
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* best-effort cleanup */ }
    throw e;
  }
}

/**
 * Save a server's CLI session token to `credentials.json` (0600, atomic write).
 * @param {{ url: string, token: string, expiresAt?: number | null, user?: { id: string, name: string | null, email: string | null } | null, setDefault?: boolean }} entry
 * @param {{ env?: Record<string, string | undefined>, credPath?: string }} [opts]
 */
export function saveServerCredentials({ url, token, expiresAt = null, user = null, setDefault = true }, { env = process.env, credPath } = {}) {
  const normalizedUrl = normalizeBaseUrl(url);
  if (typeof token !== "string" || !token.trim()) {
    throw new PlenaryError("token is required", { code: "bad-request" });
  }
  const creds = readCredentials({ env, credPath });
  creds.servers[normalizedUrl] = {
    token: token.trim(),
    expiresAt: typeof expiresAt === "number" && Number.isFinite(expiresAt) ? expiresAt : null,
    user: user && typeof user === "object"
      ? { id: String(user.id ?? ""), name: user.name ?? null, email: user.email ?? null }
      : null,
  };
  if (setDefault || !creds.defaultUrl) {
    creds.defaultUrl = normalizedUrl;
  }
  const path = writeCredentials(creds, { env, credPath });
  return { path, url: normalizedUrl, creds };
}

/**
 * Remove saved credentials for a single server URL (or all servers when `all: true`).
 * @param {{ url?: string | null, all?: boolean }} [target]
 * @param {{ env?: Record<string, string | undefined>, credPath?: string }} [opts]
 */
export function removeServerCredentials({ url = null, all = false } = {}, { env = process.env, credPath } = {}) {
  const creds = readCredentials({ env, credPath });
  if (all) {
    const hadAny = Object.keys(creds.servers).length > 0 || creds.defaultUrl !== null;
    writeCredentials({ defaultUrl: null, servers: {} }, { env, credPath });
    return { removed: hadAny, url: null, all: true };
  }
  const rawUrl = (typeof url === "string" && url.trim())
    ? url.trim()
    : (typeof env?.PLENARY_URL === "string" && env.PLENARY_URL.trim())
      ? env.PLENARY_URL.trim()
      : creds.defaultUrl;
  if (!rawUrl) return { removed: false, url: null, all: false };
  const normalizedUrl = normalizeBaseUrl(rawUrl);
  const existed = Object.prototype.hasOwnProperty.call(creds.servers, normalizedUrl);
  if (existed) delete creds.servers[normalizedUrl];
  if (creds.defaultUrl === normalizedUrl) {
    creds.defaultUrl = Object.keys(creds.servers)[0] ?? null;
  }
  if (existed || existsSync(getCredentialsPath(env, credPath))) {
    writeCredentials(creds, { env, credPath });
  }
  return { removed: existed, url: normalizedUrl, all: false };
}

/**
 * Resolve `{ url, token, source, user, expiresAt, expired }` using precedence:
 *   1. Explicit `token` or `env.PLENARY_TOKEN` wins (source: `"env"`).
 *   2. Otherwise reads `credentials.json`: resolves `url` from explicit `url` -> `env.PLENARY_URL` -> `creds.defaultUrl`,
 *      and `token` from `creds.servers[normalizedUrl]` (source: `"credentials"`). If `expiresAt <= now()`, returns
 *      `token: null, expired: true`.
 *   3. Otherwise returns `token: null, source: "none", expired: false`.
 * @param {{ url?: string | null, token?: string | null, env?: Record<string, string | undefined>, credPath?: string, now?: () => number }} [opts]
 * @returns {{ url: string | null, token: string | null, source: "env" | "credentials" | "none", user: { id: string, name: string | null, email: string | null } | null, expiresAt: number | null, expired: boolean }}
 */
export function resolveCredentials({ url = null, token = null, env = process.env, credPath, now = Date.now } = {}) {
  const explicitToken = typeof token === "string" && token.trim() ? token.trim() : null;
  const envToken = typeof env?.PLENARY_TOKEN === "string" && env.PLENARY_TOKEN.trim() ? env.PLENARY_TOKEN.trim() : null;
  const creds = readCredentials({ env, credPath });
  const rawUrl = (typeof url === "string" && url.trim())
    ? url.trim()
    : (typeof env?.PLENARY_URL === "string" && env.PLENARY_URL.trim())
      ? env.PLENARY_URL.trim()
      : creds.defaultUrl;
  const normalizedUrl = rawUrl ? normalizeBaseUrl(rawUrl) : null;
  const saved = normalizedUrl && Object.prototype.hasOwnProperty.call(creds.servers, normalizedUrl)
    ? creds.servers[normalizedUrl]
    : null;

  if (explicitToken || envToken) {
    return {
      url: normalizedUrl,
      token: explicitToken ?? envToken,
      source: "env",
      user: null,
      expiresAt: null,
      expired: false,
    };
  }
  if (saved && typeof saved.token === "string" && saved.token.trim()) {
    const expiresAt = typeof saved.expiresAt === "number" && Number.isFinite(saved.expiresAt) ? saved.expiresAt : null;
    if (expiresAt !== null && expiresAt <= now()) {
      return {
        url: normalizedUrl,
        token: null,
        source: "credentials",
        user: saved.user ?? null,
        expiresAt,
        expired: true,
      };
    }
    return {
      url: normalizedUrl,
      token: saved.token.trim(),
      source: "credentials",
      user: saved.user ?? null,
      expiresAt,
      expired: false,
    };
  }
  return {
    url: normalizedUrl,
    token: null,
    source: "none",
    user: null,
    expiresAt: null,
    expired: false,
  };
}
