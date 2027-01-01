// @ts-check
// Air-gapped pixel-level visual comparator for Plenary UIArtboards vs reference screenshots.
// Zero npm dependencies: uses local Chrome/Chromium Canvas2D with strict network isolation.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { findChromiumBinary, rasterTempRoot } from "./artboard-rasterizer.js";
import { PlenaryError } from "./lib/errors.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_THRESHOLD = 18;
const MAX_DIFF_DIMENSION = 2400;

/**
 * Detect PNG/JPEG/GIF/WebP MIME type from magic bytes.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function detectImageMime(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 12) return "application/octet-stream";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return "image/webp";
  return "application/octet-stream";
}

/**
 * Build an air-gapped HTML harness that loads both images, computes pixel-level metrics,
 * quadrant error hotspots, top quantized color palettes, and a 3-panel composite diff PNG.
 * @param {{ artboardDataUrl: string, referenceDataUrl: string, threshold: number, maxDim: number }} opts
 */
function buildDiffHtml({ artboardDataUrl, referenceDataUrl, threshold, maxDim }) {
  const payload = JSON.stringify({ threshold, maxDim }).replace(/</g, "\\u003c");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'">
</head>
<body>
<img id="ref-img" src="${referenceDataUrl}" alt="">
<img id="art-img" src="${artboardDataUrl}" alt="">
<script id="diff-payload" type="application/json">${payload}</script>
<pre id="diff-result"></pre>
<script>
window.addEventListener("load", () => {
  const outEl = document.getElementById("diff-result");
  try {
    const cfg = JSON.parse(document.getElementById("diff-payload").textContent);
    const refImg = document.getElementById("ref-img");
    const artImg = document.getElementById("art-img");
    if (!refImg.complete || !refImg.naturalWidth || !artImg.complete || !artImg.naturalWidth) {
      throw new Error("failed to decode image");
    }
    const rawW = artImg.naturalWidth || 1;
    const rawH = artImg.naturalHeight || 1;
    const scale = Math.min(1, cfg.maxDim / Math.max(rawW, rawH));
    const w = Math.max(1, Math.round(rawW * scale));
    const h = Math.max(1, Math.round(rawH * scale));

    const drawTo = img => {
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, w, h);
      return { c, data: ctx.getImageData(0, 0, w, h).data };
    };
    const refBuf = drawTo(refImg);
    const artBuf = drawTo(artImg);

    const diffCanvas = document.createElement("canvas");
    diffCanvas.width = w; diffCanvas.height = h;
    const diffCtx = diffCanvas.getContext("2d");
    const diffImg = diffCtx.createImageData(w, h);
    const dd = diffImg.data;

    const total = w * h;
    const midX = w >> 1, midY = h >> 1;
    const quads = [
      { name: "topLeft", count: 0, diff: 0, absSum: 0 },
      { name: "topRight", count: 0, diff: 0, absSum: 0 },
      { name: "bottomLeft", count: 0, diff: 0, absSum: 0 },
      { name: "bottomRight", count: 0, diff: 0, absSum: 0 },
    ];
    let sqSum = 0, absSum = 0, diffPixels = 0;
    const refBuckets = new Map(), artBuckets = new Map();
    const bucket = (map, r, g, b) => {
      const k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      let bkt = map.get(k);
      if (!bkt) { bkt = { c: 0, r: 0, g: 0, b: 0 }; map.set(k, bkt); }
      bkt.c++; bkt.r += r; bkt.g += g; bkt.b += b;
    };

    const rd = refBuf.data, ad = artBuf.data;
    const thr = cfg.threshold;
    for (let y = 0; y < h; y++) {
      const qRow = y < midY ? 0 : 2;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const dr = Math.abs(rd[i] - ad[i]);
        const dg = Math.abs(rd[i + 1] - ad[i + 1]);
        const db = Math.abs(rd[i + 2] - ad[i + 2]);
        const meanCh = (dr + dg + db) / 3;
        const maxCh = Math.max(dr, dg, db);
        absSum += meanCh;
        sqSum += (dr * dr + dg * dg + db * db) / 3;
        const q = quads[qRow + (x < midX ? 0 : 1)];
        q.count++;
        q.absSum += meanCh;

        if (((x + y) & 3) === 0) {
          bucket(refBuckets, rd[i], rd[i + 1], rd[i + 2]);
          bucket(artBuckets, ad[i], ad[i + 1], ad[i + 2]);
        }

        if (maxCh > thr) {
          diffPixels++;
          q.diff++;
          const intensity = Math.min(1, maxCh / 160);
          dd[i] = Math.round(180 + 75 * intensity);
          dd[i + 1] = Math.round(35 * (1 - intensity));
          dd[i + 2] = Math.round(60 * (1 - intensity));
          dd[i + 3] = 255;
        } else {
          // Subtle darkened ghost of the artboard where pixels match
          dd[i] = Math.round(ad[i] * 0.25);
          dd[i + 1] = Math.round(ad[i + 1] * 0.25);
          dd[i + 2] = Math.round(ad[i + 2] * 0.25);
          dd[i + 3] = 255;
        }
      }
    }
    diffCtx.putImageData(diffImg, 0, 0);

    const topColors = map => {
      const sum = Array.from(map.values()).reduce((s, b) => s + b.c, 0) || 1;
      return Array.from(map.values())
        .sort((a, b) => b.c - a.c)
        .slice(0, 6)
        .map(b => {
          const hex = "#" + [b.r, b.g, b.b]
            .map(v => Math.round(v / b.c).toString(16).padStart(2, "0"))
            .join("").toUpperCase();
          return { hex, pct: Math.round((b.c / sum) * 1000) / 10 };
        });
    };

    const mae = Math.round((absSum / total) * 100) / 100;
    const rmse = Math.round(Math.sqrt(sqSum / total) * 100) / 100;
    const diffPixelPct = Math.round((diffPixels / total) * 10000) / 100;
    const matchScore = Math.max(0, Math.round((1 - rmse / 255) * 10000) / 100);

    // 3-panel composite image: Reference | Artboard | Diff Heatmap
    const headerH = 28;
    const gap = 8;
    const comp = document.createElement("canvas");
    comp.width = w * 3 + gap * 2;
    comp.height = h + headerH;
    const cctx = comp.getContext("2d");
    cctx.fillStyle = "#0F1117";
    cctx.fillRect(0, 0, comp.width, comp.height);
    const labels = [
      "Reference (" + refImg.naturalWidth + "x" + refImg.naturalHeight + ")",
      "Artboard (" + artImg.naturalWidth + "x" + artImg.naturalHeight + ")",
      "Diff Heatmap (match " + matchScore + "%, diff " + diffPixelPct + "%)",
    ];
    cctx.font = "600 13px -apple-system, BlinkMacSystemFont, sans-serif";
    cctx.fillStyle = "#F4F6FA";
    for (let i = 0; i < 3; i++) {
      cctx.fillText(labels[i], i * (w + gap) + 10, 19);
    }
    cctx.drawImage(refBuf.c, 0, headerH);
    cctx.drawImage(artBuf.c, w + gap, headerH);
    cctx.drawImage(diffCanvas, (w + gap) * 2, headerH);

    const quadrants = {};
    for (const q of quads) {
      quadrants[q.name] = {
        diffPixelPct: q.count ? Math.round((q.diff / q.count) * 10000) / 100 : 0,
        mae: q.count ? Math.round((q.absSum / q.count) * 100) / 100 : 0,
      };
    }

    outEl.textContent = JSON.stringify({
      ok: true,
      matchScore,
      mae,
      rmse,
      diffPixelPct,
      threshold: thr,
      dimensions: {
        width: w,
        height: h,
        referenceWidth: refImg.naturalWidth,
        referenceHeight: refImg.naturalHeight,
        artboardWidth: artImg.naturalWidth,
        artboardHeight: artImg.naturalHeight,
      },
      quadrants,
      palette: {
        referenceTop: topColors(refBuckets),
        artboardTop: topColors(artBuckets),
      },
      compositeWidth: comp.width,
      compositeHeight: comp.height,
      compositePngBase64: comp.toDataURL("image/png").slice("data:image/png;base64,".length),
    });
  } catch (err) {
    outEl.textContent = JSON.stringify({ ok: false, error: String(err?.message || err) });
  }
});
</script>
</body>
</html>`;
}

/**
 * Compare an artboard PNG against a reference screenshot (PNG/JPEG/WebP/GIF) inside air-gapped Chromium.
 * @param {{ artboardPngBytes: Uint8Array, referenceBytes: Uint8Array, threshold?: number, maxDimension?: number, timeoutMs?: number, env?: Record<string, string | undefined>, signal?: AbortSignal }} opts
 */
export async function compareRasterImages({
  artboardPngBytes,
  referenceBytes,
  threshold = DEFAULT_THRESHOLD,
  maxDimension = MAX_DIFF_DIMENSION,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  env = process.env,
  signal,
}) {
  if (!(artboardPngBytes instanceof Uint8Array) || artboardPngBytes.byteLength < 12) {
    throw new PlenaryError("artboardPngBytes must be valid image bytes", { code: "bad-request" });
  }
  if (!(referenceBytes instanceof Uint8Array) || referenceBytes.byteLength < 12) {
    throw new PlenaryError("referenceBytes must be valid image bytes", { code: "bad-request" });
  }
  const refMime = detectImageMime(referenceBytes);
  const artMime = detectImageMime(artboardPngBytes);
  if (refMime === "application/octet-stream") {
    throw new PlenaryError("reference image must be PNG, JPEG, GIF, or WebP", { code: "bad-request" });
  }
  if (artMime === "application/octet-stream") {
    throw new PlenaryError("artboard render must be PNG, JPEG, GIF, or WebP", { code: "bad-request" });
  }

  const binary = findChromiumBinary({ env });
  const tempRoot = rasterTempRoot({ binary, env });
  mkdirSync(tempRoot, { recursive: true });
  const dir = mkdtempSync(join(tempRoot, "plenary-diff-"));
  const htmlPath = join(dir, "diff.html");
  const userDataDir = join(dir, "profile");
  try {
    const html = buildDiffHtml({
      artboardDataUrl: `data:${artMime};base64,${Buffer.from(artboardPngBytes).toString("base64")}`,
      referenceDataUrl: `data:${refMime};base64,${Buffer.from(referenceBytes).toString("base64")}`,
      threshold,
      maxDim: maxDimension,
    });
    writeFileSync(htmlPath, html, "utf8");
    const args = [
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
      "--proxy-server=http://127.0.0.1:0",
      "--proxy-bypass-list=<-loopback>",
      "--host-resolver-rules=MAP * ~NOTFOUND",
      `--user-data-dir=${userDataDir}`,
      "--virtual-time-budget=5000",
      "--dump-dom",
      pathToFileURL(htmlPath).href,
    ];

    const dom = await new Promise((resolve, reject) => {
      const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
      /** @type {Buffer[]} */
      const out = [];
      /** @type {Buffer[]} */
      const err = [];
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill("SIGKILL");
        reject(new PlenaryError(`artboard diff timed out after ${timeoutMs}ms`, { code: "timeout" }));
      }, timeoutMs);
      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill("SIGKILL");
        reject(new PlenaryError("artboard diff cancelled", { code: "cancelled" }));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout.on("data", chunk => out.push(Buffer.from(chunk)));
      child.stderr.on("data", chunk => err.push(Buffer.from(chunk)));
      child.on("error", e => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        reject(new PlenaryError(`failed to launch Chromium for diff: ${e.message}`, { code: "raster-failed" }));
      });
      child.on("close", code => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        const stdoutText = Buffer.concat(out).toString("utf8");
        if (code !== 0 && !stdoutText.includes('id="diff-result"')) {
          const stderrText = Buffer.concat(err).toString("utf8").slice(0, 600);
          reject(new PlenaryError(`Chromium diff exited with code ${code}: ${stderrText}`, { code: "raster-failed" }));
          return;
        }
        resolve(stdoutText);
      });
    });

    const match = /<pre id="diff-result">([\s\S]*?)<\/pre>/.exec(/** @type {string} */ (dom));
    if (!match || !match[1].trim()) {
      throw new PlenaryError(`Chromium diff produced no result payload (dom=${String(dom).slice(0, 300)})`, { code: "raster-failed" });
    }
    const rawJson = match[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    const parsed = JSON.parse(rawJson);
    if (!parsed.ok) {
      throw new PlenaryError(`artboard diff failed: ${parsed.error || "unknown error"}`, { code: "raster-failed" });
    }
    const compositePngBytes = new Uint8Array(Buffer.from(parsed.compositePngBase64, "base64"));
    const { ok: _ok, compositePngBase64: _b64, ...metrics } = parsed;
    return {
      ...metrics,
      compositePngBytes,
      compositePngBase64: parsed.compositePngBase64,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
