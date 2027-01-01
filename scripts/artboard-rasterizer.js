// @ts-check
// Air-gapped headless Chromium rasterizer for Plenary native vector frames and ui-ast-v1 artboards.
// Zero npm dependencies: uses packages/core (exportSvg, emitHtmlCss, assertValidUiAst, isValidTokenName)
// and a local Chrome/Chromium binary launched with strict network isolation and CSP.

import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readlinkSync, readSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { exportSvg } from "../packages/core/svg-export.js";
import {
  assertValidUiAst,
  isValidCssShadow,
  isValidCssColor,
  isValidCssFill,
  isValidCssLength,
  isValidTokenName,
} from "../packages/core/ui-ast.js";
import { emitHtmlCss } from "../packages/core/ui-ast-emit.js";
import { PlenaryError } from "./plenary-client.js";

export const AIRGAP_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'";

export const DEFAULT_RASTER_TIMEOUT_MS = 30_000;
export const MAX_RASTER_DIMENSION = 8192;
/** Artboard posters are drawn at this many pixels per board unit, so they stay sharp when zoomed in. */
export const DEFAULT_POSTER_SCALE = 2;
/**
 * The pixel budget for scaling a poster up (4096 x 4096): `posterScaleFor` lowers the scale to fit, but not below 1.
 * An artboard with more pixels than this at 1x is drawn at 1x; `MAX_RASTER_DIMENSION` is the hard limit.
 */
export const MAX_POSTER_PIXELS = 16_777_216;
/** Chromium processes running at once in this process, unless `PLENARY_RASTER_CONCURRENCY` says otherwise. */
export const DEFAULT_RASTER_CONCURRENCY = 2;

export const STANDARD_CHROMIUM_PATHS = Object.freeze([
  // macOS
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  // Linux
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
  "/usr/local/bin/chromium",
  "/usr/local/bin/google-chrome",
]);

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Inspect image bytes and extract `{ format, mimeType, width, height }` for PNG or WebP, or `null` if invalid.
 * @param {Uint8Array} bytes
 * @returns {{ format: "png" | "webp", mimeType: "image/png" | "image/webp", width: number, height: number } | null}
 */
export function inspectRasterImage(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 24) return null;

  // PNG: 8-byte signature + IHDR chunk (length 13, type "IHDR", 4-byte BE width, 4-byte BE height)
  let isPng = true;
  for (let i = 0; i < PNG_SIG.length; i++) {
    if (bytes[i] !== PNG_SIG[i]) { isPng = false; break; }
  }
  if (isPng && bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width > 0 && height > 0) {
      return { format: "png", mimeType: "image/png", width, height };
    }
    return null;
  }

  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50 &&
    bytes.byteLength >= 30
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (chunk === "VP8X") {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { format: "webp", mimeType: "image/webp", width, height };
    }
    if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return { format: "webp", mimeType: "image/webp", width, height };
    }
    if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = view.getUint16(26, true) & 0x3fff;
      const height = view.getUint16(28, true) & 0x3fff;
      if (width > 0 && height > 0) {
        return { format: "webp", mimeType: "image/webp", width, height };
      }
    }
  }
  return null;
}

/**
 * Discover a local Chrome/Chromium executable.
 * Uses `env.PLENARY_CHROMIUM_BIN` when set; otherwise checks standard macOS and Linux paths.
 * Throws a `PlenaryError` (`code: "chromium-not-found"`) if missing or invalid.
 * @param {{ env?: Record<string, string | undefined>, exists?: (p: string) => boolean, paths?: readonly string[] }} [opts]
 * @returns {string}
 */
export function findChromiumBinary({
  env = process.env,
  exists = existsSync,
  paths = STANDARD_CHROMIUM_PATHS,
} = {}) {
  const override = typeof env?.PLENARY_CHROMIUM_BIN === "string" ? env.PLENARY_CHROMIUM_BIN.trim() : "";
  if (override) {
    if (!exists(override)) {
      throw new PlenaryError(
        `PLENARY_CHROMIUM_BIN points to a missing executable (${override}). Install Google Chrome or Chromium and set PLENARY_CHROMIUM_BIN to a valid binary path.`,
        { code: "chromium-not-found", details: { path: override } },
      );
    }
    return override;
  }
  for (const candidate of paths) {
    if (exists(candidate)) return candidate;
  }
  throw new PlenaryError(
    "No Chrome/Chromium binary found for artboard rasterization. Install Google Chrome or Chromium (e.g. `brew install --cask google-chrome` on macOS or `apt-get install chromium` on Linux) or set PLENARY_CHROMIUM_BIN=/path/to/chrome.",
    { code: "chromium-not-found" },
  );
}

/**
 * The scale for a poster of a `width` x `height` artboard: `DEFAULT_POSTER_SCALE`, lowered to keep each side within
 * `MAX_RASTER_DIMENSION` and the image within `MAX_POSTER_PIXELS`, and never below 1. Below 1 the poster would be
 * blurrier than the artboard, so one that is over the pixel budget at 1x stays at 1x.
 * @param {number} width
 * @param {number} height
 */
export function posterScaleFor(width, height) {
  const fit = Math.min(
    DEFAULT_POSTER_SCALE,
    MAX_RASTER_DIMENSION / Math.max(width, height),
    Math.sqrt(MAX_POSTER_PIXELS / (width * height)),
  );
  return Math.max(1, Math.floor(fit * 100) / 100);
}

/**
 * Does this path run the snap build of Chromium: a path under `/snap/`, a link to one, or a wrapper script
 * (Ubuntu's `/usr/bin/chromium-browser`) that starts `/snap/bin/chromium`?
 * @param {string} binary
 */
function isSnapChromium(binary) {
  let path = resolvePath(binary);
  for (let hops = 0; hops < 16; hops++) {
    if (path.startsWith("/snap/")) return true;
    let target;
    try { target = readlinkSync(path); } catch { break; } // not a link
    path = resolvePath(dirname(path), target);
  }
  let head;
  try {
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(8192);
      head = buf.toString("utf8", 0, readSync(fd, buf, 0, buf.length, 0));
    } finally {
      closeSync(fd);
    }
  } catch {
    return false; // unreadable: launching it reports the problem
  }
  return head.startsWith("#!")
    && head.split("\n").some(line => !line.trimStart().startsWith("#") && /\/snap\/bin\/chromium\b/.test(line));
}

/**
 * Where to make the temporary folder for a Chromium binary. Snap Chromium has its own `/tmp` and can't read hidden
 * folders in the home folder, so its files go in the folder it shares with the system.
 * @param {{ binary: string, env?: Record<string, string | undefined> }} opts
 * @returns {string}
 */
export function rasterTempRoot({ binary, env = process.env }) {
  if (!isSnapChromium(binary)) return tmpdir();
  const home = env.HOME?.trim();
  if (!home) {
    throw new PlenaryError(
      `HOME must be set to use snap Chromium (${binary}): it can only read files under $HOME/snap/chromium/common. Set HOME, or set PLENARY_CHROMIUM_BIN to a Chrome or Chromium that is not a snap.`,
      { code: "config-error", details: { path: binary } },
    );
  }
  return join(home, "snap", "chromium", "common");
}

/** @param {Record<string, string | undefined>} env */
function rasterConcurrency(env) {
  const raw = env.PLENARY_RASTER_CONCURRENCY?.trim();
  if (!raw) return DEFAULT_RASTER_CONCURRENCY;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < 1) {
    throw new PlenaryError(`PLENARY_RASTER_CONCURRENCY must be a positive integer (got ${JSON.stringify(raw)})`, { code: "config-error" });
  }
  return n;
}

const cancelled = () => new PlenaryError("rasterization cancelled", { code: "cancelled" });

let chromiumRunning = 0;
/** Renders waiting for a slot, oldest first. @type {Array<{ limit: number, start: () => void }>} */
const chromiumQueue = [];

function startQueued() {
  while (chromiumQueue.length > 0 && chromiumRunning < chromiumQueue[0].limit) {
    chromiumRunning++;
    chromiumQueue.shift()?.start();
  }
}

/**
 * Run `fn` when fewer than `limit` Chromium processes are running. Aborting while it waits leaves the queue.
 * @template T
 * @param {number} limit
 * @param {AbortSignal | undefined} signal
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function withChromiumSlot(limit, signal, fn) {
  if (signal?.aborted) throw cancelled();
  await new Promise((resolve, reject) => {
    const entry = { limit, start: () => { signal?.removeEventListener("abort", onAbort); resolve(undefined); } };
    const onAbort = () => {
      chromiumQueue.splice(chromiumQueue.indexOf(entry), 1);
      reject(cancelled());
      startQueued(); // the next in line may allow more at once
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    chromiumQueue.push(entry);
    startQueued();
  });
  try {
    return await fn();
  } finally {
    chromiumRunning--;
    startQueued();
  }
}

/**
 * Validate and normalize rasterizer pixel dimensions.
 * @param {unknown} value
 * @param {string} name
 * @returns {number}
 */
function assertDimension(value, name) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1 || value > MAX_RASTER_DIMENSION) {
    throw new PlenaryError(
      `${name} must be a finite number between 1 and ${MAX_RASTER_DIMENSION}`,
      { code: "bad-request" },
    );
  }
  return Math.round(value);
}

const UNSAFE_CSS_TOKEN_RE = /@import|url\(|expression\(|javascript:|vbscript:|behavior:|-moz-binding|\/\*|\*\/|[<>;{}\\]/i;

/**
 * Mirror `packages/core/ui-ast-emit.js:resolveTokens` value validation so board tokens that hold
 * non-CSS metadata or unsupported CSS values are skipped rather than causing
 * every artboard render and code export to throw.
 * @param {string} val
 * @returns {boolean}
 */
function isSafeEmitCssTokenValue(val) {
  const trimmed = val.trim();
  if (!trimmed) return false;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  if (UNSAFE_CSS_TOKEN_RE.test(trimmed)) return false;
  return (
    isValidCssShadow(val) ||
    isValidCssColor(trimmed) ||
    isValidCssLength(trimmed) ||
    isValidCssFill(trimmed) ||
    /^-?\d+(?:\.\d+)?$/.test(trimmed) ||
    /^[A-Za-z0-9\s,'"-]+$/.test(trimmed)
  );
}

/**
 * Extract flat CSS custom properties (`--name: value`) from board tokens (`appState.herdr.tokens`),
 * skipping `designMd` and any values `emitHtmlCss` / `emitReactTailwind` would reject.
 * @param {unknown} boardTokens
 * @returns {Record<string, string> | undefined}
 */
export function extractCssTokens(boardTokens) {
  if (!boardTokens || typeof boardTokens !== "object" || Array.isArray(boardTokens)) return undefined;
  /** @type {Record<string, string>} */
  const out = {};

  /**
   * @param {Record<string, unknown>} obj
   * @param {string[]} prefix
   */
  const walk = (obj, prefix) => {
    for (const k of Object.keys(obj)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      if (prefix.length === 0 && k === "designMd") continue;
      const v = obj[k];
      if (typeof v === "string" && isSafeEmitCssTokenValue(v)) {
        const trimmed = v.trim();
        if (prefix.length === 0 && isValidTokenName(k)) {
          out[k] = trimmed;
        } else {
          const slug = [...prefix, k]
            .join("-")
            .replace(/[^A-Za-z0-9_-]+/g, "-")
            .replace(/^-+|-+$/g, "");
          const name = `--${slug}`;
          if (isValidTokenName(name)) out[name] = trimmed;
        }
      } else if (v && typeof v === "object" && !Array.isArray(v)) {
        walk(/** @type {Record<string, unknown>} */ (v), [...prefix, k]);
      }
    }
  };
  walk(/** @type {Record<string, unknown>} */ (boardTokens), []);
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Build the air-gapped Chromium CLI argument vector.
 * Loopback is explicitly routed through the dead proxy via `--proxy-bypass-list=<-loopback>`
 * because Chromium exempts loopback from proxies by default.
 * @param {{ width: number, height: number, outputPath: string, userDataDir: string, htmlUrl: string, scale?: number }} opts
 * @returns {string[]}
 */
export function buildChromiumArgs({ width, height, outputPath, userDataDir, htmlUrl, scale = 1 }) {
  return [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--disable-background-networking",
    "--disable-sync",
    "--disable-extensions",
    "--disable-component-update",
    "--disable-default-apps",
    "--metrics-recording-only",
    "--no-first-run",
    "--no-default-browser-check",
    "--hide-scrollbars",
    `--force-device-scale-factor=${scale}`,
    "--proxy-server=http://127.0.0.1:0",
    "--proxy-bypass-list=<-loopback>",
    "--host-resolver-rules=MAP * ~NOTFOUND",
    `--user-data-dir=${userDataDir}`,
    `--window-size=${width},${height}`,
    `--screenshot=${outputPath}`,
    htmlUrl,
  ];
}

/**
 * Build a self-contained HTML document with the air-gap CSP meta tag placed ahead of all board content.
 * `_unsafeDisableCspForTest` is strictly for tests that verify the Chromium launch flags block network access alone.
 * @param {{ headExtra?: string, bodyHtml: string, width: number, height: number, background?: string, _unsafeDisableCspForTest?: boolean }} opts
 * @returns {string}
 */
export function buildAirgappedHtml({
  headExtra = "",
  bodyHtml,
  width,
  height,
  background = "transparent",
  _unsafeDisableCspForTest = false,
}) {
  const cspMeta = _unsafeDisableCspForTest
    ? ""
    : `  <meta http-equiv="Content-Security-Policy" content="${AIRGAP_CSP}">\n`;
  return (
    "<!DOCTYPE html>\n" +
    '<html lang="en">\n' +
    "<head>\n" +
    '  <meta charset="utf-8">\n' +
    cspMeta +
    `  <style>html, body { margin: 0; padding: 0; width: ${width}px; height: ${height}px; overflow: hidden; background: ${background}; }</style>\n` +
    (headExtra ? `${headExtra}\n` : "") +
    "</head>\n" +
    "<body>\n" +
    `${bodyHtml}\n` +
    "</body>\n" +
    "</html>\n"
  );
}

/**
 * Detect image MIME type from magic bytes (PNG, JPEG, GIF, WebP) so `exportSvg` accepts all
 * board media formats as `data:image/<type>;base64,...` URIs.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function detectImageMime(bytes) {
  if (bytes instanceof Uint8Array && bytes.byteLength >= 12) {
    if (
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
    ) {
      return "image/png";
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return "image/jpeg";
    }
    if (
      bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
      (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
    ) {
      return "image/gif";
    }
    if (
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
      return "image/webp";
    }
  }
  return "application/octet-stream";
}

/**
 * Normalize a media map (`fileId -> Uint8Array | string | { dataURL }`) into `{ [fileId]: { dataURL } }`
 * so `exportSvg` inlines every image as a `data:` URI before rendering.
 * @param {Record<string, any> | undefined} files
 * @returns {Record<string, { dataURL: string }>}
 */
function inlineMediaFiles(files) {
  /** @type {Record<string, { dataURL: string }>} */
  const out = {};
  if (!files || typeof files !== "object") return out;
  for (const [id, entry] of Object.entries(files)) {
    if (!entry) continue;
    if (typeof entry === "string" && entry.startsWith("data:")) {
      out[id] = { dataURL: entry };
    } else if (typeof entry === "object" && typeof entry.dataURL === "string" && entry.dataURL.startsWith("data:")) {
      out[id] = { dataURL: entry.dataURL };
    } else if (entry instanceof Uint8Array) {
      const mime = detectImageMime(entry);
      out[id] = { dataURL: `data:${mime};base64,${Buffer.from(entry).toString("base64")}` };
    } else if (entry && typeof entry === "object" && entry.bytes instanceof Uint8Array) {
      const mime = typeof entry.mimeType === "string" ? entry.mimeType : detectImageMime(entry.bytes);
      out[id] = { dataURL: `data:${mime};base64,${Buffer.from(entry.bytes).toString("base64")}` };
    }
  }
  return out;
}

/**
 * Default Chromium subprocess runner: waits for a slot (`PLENARY_RASTER_CONCURRENCY`), then runs one process.
 * `timeoutMs` counts from the launch, not from the wait.
 * @param {ChromiumRun & { env?: Record<string, string | undefined> }} ctx
 * @returns {Promise<Uint8Array>}
 */
async function defaultChromiumRunner({ env = process.env, ...run }) {
  return withChromiumSlot(rasterConcurrency(env), run.signal, () => runChromium(run));
}

/**
 * @typedef {{ binary: string, args: string[], html: string, htmlPath: string, outputPath: string, userDataDir: string, width: number, height: number, format: "png" | "webp", timeoutMs: number, signal?: AbortSignal }} ChromiumRun
 */

/**
 * One Chromium process with strict timeout, AbortSignal cancellation, and process cleanup.
 * @param {ChromiumRun} ctx
 * @returns {Promise<Uint8Array>}
 */
async function runChromium({ binary, args, outputPath, timeoutMs, signal }) {
  if (signal?.aborted) throw cancelled();

  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderr = "";
    let settled = false;
    /** @type {Error | null} */
    let pendingErr = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let killTimer = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let exitFallbackTimer = null;

    const cleanupListeners = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (killTimer) { clearTimeout(killTimer); killTimer = null; }
      if (exitFallbackTimer) { clearTimeout(exitFallbackTimer); exitFallbackTimer = null; }
      if (signal) signal.removeEventListener("abort", onAbort);
    };

    const settleReject = (err) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      reject(err);
    };

    const terminateChild = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try { child.kill("SIGKILL"); } catch { /* ignore */ }
        }
      }, 500);
      killTimer.unref?.();
    };

    const fail = (err) => {
      if (settled || pendingErr) return;
      if (timer) { clearTimeout(timer); timer = null; }
      if (signal) signal.removeEventListener("abort", onAbort);
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) {
        settleReject(err);
        return;
      }
      pendingErr = err;
      terminateChild();
      // Wait for the child to exit before rejecting so tempDir cleanup never races a live process.
      exitFallbackTimer = setTimeout(() => {
        settleReject(err);
      }, 2000);
      exitFallbackTimer.unref?.();
    };

    const onAbort = () => {
      fail(cancelled());
    };

    if (signal) signal.addEventListener("abort", onAbort, { once: true });

    timer = setTimeout(() => {
      fail(new PlenaryError(`Chromium rasterization timed out after ${timeoutMs}ms`, { code: "timeout" }));
    }, timeoutMs);
    timer.unref?.();

    child.stderr?.on("data", chunk => {
      if (stderr.length < 8192) stderr += String(chunk);
    });

    child.on("error", err => {
      settleReject(new PlenaryError(`failed to launch Chromium (${binary}): ${err?.message ?? err}`, { code: "rasterizer-error" }));
    });

    child.on("close", (code, sig) => {
      if (pendingErr) {
        settleReject(pendingErr);
        return;
      }
      if (settled) return;
      settled = true;
      cleanupListeners();
      if (code !== 0) {
        reject(new PlenaryError(
          `Chromium exited with ${code !== null ? `code ${code}` : `signal ${sig}`}${stderr ? `: ${stderr.trim().slice(0, 400)}` : ""}`,
          { code: "rasterizer-error", details: { exitCode: code, signal: sig } },
        ));
        return;
      }
      if (!existsSync(outputPath)) {
        reject(new PlenaryError(
          `Chromium exited cleanly but did not write screenshot to ${outputPath}`,
          { code: "rasterizer-error" },
        ));
        return;
      }
      try {
        resolve(new Uint8Array(readFileSync(outputPath)));
      } catch (err) {
        reject(new PlenaryError(`failed to read rasterized output: ${err?.message ?? err}`, { code: "rasterizer-error" }));
      }
    });
  });
}

/**
 * Rasterize a pre-built HTML document using air-gapped headless Chromium (or an injectable runner).
 * Always creates and cleans up an isolated temporary directory and profile.
 * @param {{
 *   html: string,
 *   width: number,
 *   height: number,
 *   format?: "png" | "webp",
 *   scale?: number,
 *   deviceScaleFactor?: number,
 *   timeoutMs?: number,
 *   signal?: AbortSignal,
 *   env?: Record<string, string | undefined>,
 *   binary?: string,
 *   runner?: (ctx: {
 *     binary: string,
 *     args: string[],
 *     html: string,
 *     htmlPath: string,
 *     outputPath: string,
 *     userDataDir: string,
 *     width: number,
 *     height: number,
 *     format: "png" | "webp",
 *     timeoutMs: number,
 *     signal?: AbortSignal,
 *     env?: Record<string, string | undefined>,
 *   }) => Promise<Uint8Array>,
 * }} opts
 * @returns {Promise<{ bytes: Uint8Array, mimeType: "image/png" | "image/webp", format: "png" | "webp", width: number, height: number }>}
 */
export async function rasterizeHtml({
  html,
  width,
  height,
  format = "png",
  scale = 1,
  deviceScaleFactor = scale,
  timeoutMs = DEFAULT_RASTER_TIMEOUT_MS,
  signal,
  env = process.env,
  binary,
  runner = defaultChromiumRunner,
}) {
  if (typeof html !== "string" || !html.length) {
    throw new PlenaryError("html must be a non-empty string", { code: "bad-request" });
  }
  if (format !== "png" && format !== "webp") {
    throw new PlenaryError(`unsupported raster format: ${format} (expected "png" or "webp")`, { code: "bad-request" });
  }
  const w = assertDimension(width, "width");
  const h = assertDimension(height, "height");
  const factor = deviceScaleFactor;
  const s = typeof factor === "number" && Number.isFinite(factor) && factor > 0 && factor <= 4 ? factor : 1;
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new PlenaryError("timeoutMs must be a positive number", { code: "bad-request" });
  }
  if (signal?.aborted) throw cancelled();

  const resolvedBinary = binary ?? (runner === defaultChromiumRunner ? findChromiumBinary({ env }) : (env?.PLENARY_CHROMIUM_BIN || "/usr/bin/chromium"));

  const tempRoot = rasterTempRoot({ binary: resolvedBinary, env });
  mkdirSync(tempRoot, { recursive: true });
  const tmpDir = mkdtempSync(join(tempRoot, "plenary-raster-"));
  const htmlPath = join(tmpDir, "document.html");
  const outputPath = join(tmpDir, format === "webp" ? "output.webp" : "output.png");
  const userDataDir = join(tmpDir, "profile");

  try {
    writeFileSync(htmlPath, html, "utf8");
    const htmlUrl = pathToFileURL(htmlPath).href;
    const args = buildChromiumArgs({ width: w, height: h, outputPath, userDataDir, htmlUrl, scale: s });
    const bytes = await runner({
      binary: resolvedBinary,
      args,
      html,
      htmlPath,
      outputPath,
      userDataDir,
      width: w,
      height: h,
      format,
      timeoutMs,
      signal,
      env,
    });
    const info = inspectRasterImage(bytes);
    if (!info) {
      throw new PlenaryError("rasterizer produced invalid or unreadable image bytes", { code: "rasterizer-error" });
    }
    return {
      bytes,
      mimeType: info.mimeType,
      format: info.format,
      width: info.width,
      height: info.height,
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

/**
 * Rasterize a `ui-ast-v1` artboard document using `emitHtmlCss` + optional board tokens.
 * @param {{
 *   ast: any,
 *   boardTokens?: Record<string, any> | null,
 *   width?: number,
 *   height?: number,
 *   format?: "png" | "webp",
 *   scale?: number,
 *   deviceScaleFactor?: number,
 *   timeoutMs?: number,
 *   signal?: AbortSignal,
 *   env?: Record<string, string | undefined>,
 *   binary?: string,
 *   runner?: any,
 *   _unsafeDisableCspForTest?: boolean,
 * }} opts
 */
export async function rasterizeArtboard({
  ast,
  boardTokens,
  width,
  height,
  format = "png",
  scale = 1,
  deviceScaleFactor = scale,
  timeoutMs = DEFAULT_RASTER_TIMEOUT_MS,
  signal,
  env = process.env,
  binary,
  runner = defaultChromiumRunner,
  _unsafeDisableCspForTest = false,
}) {
  try {
    assertValidUiAst(ast);
  } catch (err) {
    throw new PlenaryError(`invalid UI-AST: ${err?.message ?? err}`, { code: "bad-request" });
  }
  const w = assertDimension(width ?? ast.width, "width");
  const h = assertDimension(height ?? ast.height, "height");
  const cssTokens = extractCssTokens(boardTokens);
  const emitted = emitHtmlCss(ast, cssTokens ? { tokens: cssTokens } : {});
  const html = buildAirgappedHtml({
    headExtra: `  <style>\n${emitted.css}\n  </style>`,
    bodyHtml: emitted.html,
    width: w,
    height: h,
    background: "#ffffff",
    _unsafeDisableCspForTest,
  });
  return rasterizeHtml({
    html,
    width: w,
    height: h,
    format,
    deviceScaleFactor,
    timeoutMs,
    signal,
    env,
    binary,
    runner,
  });
}

/**
 * Rasterize a native Plenary vector frame (or full board scene) via `exportSvg`.
 * Any board media in `files` or `doc.files` is inlined as `data:` URIs before rendering.
 * @param {{
 *   doc: any,
 *   frameId?: string,
 *   files?: Record<string, any>,
 *   width?: number,
 *   height?: number,
 *   theme?: "light" | "dark",
 *   page?: "board" | "white",
 *   padding?: number,
 *   format?: "png" | "webp",
 *   scale?: number,
 *   deviceScaleFactor?: number,
 *   timeoutMs?: number,
 *   signal?: AbortSignal,
 *   env?: Record<string, string | undefined>,
 *   binary?: string,
 *   runner?: any,
 *   _unsafeDisableCspForTest?: boolean,
 * }} opts
 */
export async function rasterizeFrame({
  doc,
  frameId,
  files,
  width,
  height,
  theme = "light",
  page = "board",
  padding,
  format = "png",
  scale = 1,
  deviceScaleFactor = scale,
  timeoutMs = DEFAULT_RASTER_TIMEOUT_MS,
  signal,
  env = process.env,
  binary,
  runner = defaultChromiumRunner,
  _unsafeDisableCspForTest = false,
}) {
  if (!doc || typeof doc !== "object") {
    throw new PlenaryError("doc is required to rasterize a frame", { code: "bad-request" });
  }
  const mergedFiles = {
    ...inlineMediaFiles(doc.files),
    ...inlineMediaFiles(files),
  };
  const docWithFiles = Object.create(Object.getPrototypeOf(doc));
  Object.assign(docWithFiles, doc, { files: mergedFiles });

  const svg = exportSvg(docWithFiles, {
    frameId,
    theme,
    page,
    scale: 1,
    ...(padding !== undefined ? { padding } : {}),
  });

  // Derive natural dimensions from the SVG viewBox/width/height when not explicitly overridden.
  const vbMatch = /viewBox="[^"]*?\s+([\d.]+)\s+([\d.]+)"/.exec(svg);
  const wMatch = /\bwidth="([\d.]+)"/.exec(svg);
  const hMatch = /\bheight="([\d.]+)"/.exec(svg);
  const naturalW = vbMatch ? Number(vbMatch[1]) : (wMatch ? Number(wMatch[1]) : 800);
  const naturalH = vbMatch ? Number(vbMatch[2]) : (hMatch ? Number(hMatch[1]) : 600);

  const w = assertDimension(width ?? Math.max(1, Math.ceil(naturalW)), "width");
  const h = assertDimension(height ?? Math.max(1, Math.ceil(naturalH)), "height");

  const html = buildAirgappedHtml({
    headExtra: `  <style>svg { display: block; width: ${w}px; height: ${h}px; }</style>`,
    bodyHtml: svg,
    width: w,
    height: h,
    background: page === "white" ? "#ffffff" : "transparent",
    _unsafeDisableCspForTest,
  });

  return rasterizeHtml({
    html,
    width: w,
    height: h,
    format,
    deviceScaleFactor,
    timeoutMs,
    signal,
    env,
    binary,
    runner,
  });
}
