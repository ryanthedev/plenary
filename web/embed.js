// @ts-check
// Composition root of the EMBED page (GET /embed/:board, rendered by server/adapters/driving/embed-http.js; this file and
// its import graph are served by static.js). A board, read-only and live, inside somebody else's page: no chrome, no
// tools, no sign-in. PROTOCOL.md § Embeds.
//
// The page carries `{ board, token }` in a JSON block (never executed). The embed token travels only in the first message
// on the socket (`hello`), like every token; it is dropped from the address bar before anything connects. An embed
// connection is sent the board stream only (no notes, comments, presence or names), so this page binds one Editor to
// `board`, fits the drawing to the frame and repaints when the room sends more.

import { browserClock } from "./adapters/clock/browser.js";
import { wsNet, sameOriginWsUrl, browserInflate } from "./adapters/transport/ws.js";
import { paint, THEMES, imageCache, cappedDpr } from "./adapters/dom/paint.js";
import { bindEditor } from "./core/sync.js";
import { Editor } from "../packages/core/editor.js";

/** What the badge says for each link status (web/core/sync.js: connecting → catching-up → live; refused; stopped). */
export const BADGE = Object.freeze({ connecting: "Connecting…", "catching-up": "Connecting…", live: "Live", refused: "This embed is no longer available", stopped: "Reload to update" });

/** Read the page's config block: `{ board, token }`, or null when it is missing or malformed. */
export function readConfig(doc) {
  try {
    const cfg = JSON.parse(doc.getElementById("plenary-embed-config")?.textContent ?? "");
    return cfg && typeof cfg.board === "string" && typeof cfg.token === "string" ? { board: cfg.board, token: cfg.token } : null;
  } catch { return null; }
}

/** Drop `?token=` from the address bar (history, a later Referer, a copied URL). */
export function dropToken(win) {
  try {
    const clean = new URL(win.location.href);
    if (!clean.searchParams.has("token")) return;
    clean.searchParams.delete("token");
    win.history.replaceState(null, "", clean.pathname + clean.search + clean.hash);
  } catch { /* an address bar that can't be rewritten: the response is no-store and no-referrer anyway */ }
}

/**
 * Start the embed in `win`. Returns the handle (tests), or null when the page has no config.
 * @param {Window & typeof globalThis} win
 */
export function startEmbed(win) {
  const doc = win.document, cfg = readConfig(doc);
  const badge = doc.getElementById("plenary-embed-badge");
  const canvas = /** @type {HTMLCanvasElement | null} */ (doc.getElementById("plenary-embed-canvas"));
  dropToken(win);
  if (!cfg || !canvas) { if (badge) badge.textContent = BADGE.refused; return null; }
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const theme = THEMES[new URLSearchParams(win.location.search).get("theme") === "dark" ? "dark" : "light"];
  doc.body.style.background = theme.bg;
  const clock = browserClock();
  const fetchNow = /** @type {typeof globalThis.fetch} */ ((input, init) => win.fetch(input, init));
  const net = wsNet({ url: sameOriginWsUrl(win.location), WebSocket: win.WebSocket, fetch: fetchNow, clock, inflate: browserInflate() });
  const editor = new Editor({ readOnly: true, clock: clock.now });
  let dirty = true, fitted = -1;
  const image = imageCache(() => editor.doc.files, () => { dirty = true; });
  net.onFile(file => { editor.doc.apply({ files: { [file.id]: file } }); dirty = true; });
  const link = bindEditor(editor, {
    stream: "board", transport: net.join(), token: cfg.token, board: cfg.board, client: "embed", clock,
    onStatus: s => { if (badge) { badge.textContent = BADGE[s] ?? BADGE.connecting; badge.dataset.status = s; } dirty = true; },
  });

  function draw() {
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
    const dpr = cappedDpr(w, h, win.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); fitted = -1; }
    editor.setSize(w, h);
    const rev = editor.doc.rev ?? 0;
    if (fitted !== rev) { editor.fit(undefined, 24, { animate: false }); fitted = rev; }   // no pan or zoom here: the whole drawing, always
    // A picture whose bytes haven't arrived is a dashed box until the gateway hands out its URL (only this board's pictures).
    for (const el of editor.doc.byId.values())
      if ((el.type === "image" || el.type === "video") && !el.isDeleted && typeof el.fileId === "string" && !editor.doc.files?.[el.fileId]) net.want?.(el.fileId, `${el.id}:${el.version ?? 0};`);
    paint(ctx, editor.displayList(theme), { width: w, height: h, dpr, background: theme.bg, image });
  }
  let seen = -1;
  const tick = () => {
    const rev = editor.doc.rev ?? 0;
    if (dirty || rev !== seen) { dirty = false; seen = rev; draw(); }
    win.requestAnimationFrame(tick);
  };
  win.addEventListener("resize", () => { dirty = true; });
  win.requestAnimationFrame(tick);
  return { editor, link, draw };
}

if (typeof window !== "undefined" && typeof document !== "undefined") startEmbed(window);
