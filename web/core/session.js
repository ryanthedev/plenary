// @ts-check
// One person's canvas: two core Editors (the `board` and `notes` streams of one board), one shared view,
// input routed by tool and role, and one write chokepoint. No DOM: app.js feeds it events, and the tests
// drive it headless.
//
// Design choice (brief's "known design question"): two Editors, one per stream. Core's Editor edits one
// Doc, and each stream has its own settings (layers live in appState per stream), so merging both into one
// Doc would need sync.js to split ops by element and keep two appStates apart.
// One link per tab (p8-one-link, C-3): both Editors bind to streams of ONE sync.js link (one transport, one
// Replica, one hello, one snapshot), since the Replica holds every stream. `binds.board` and `binds.notes` are the
// two binds' handles; the link's own members (status, role, pending, presence, records) are the same on both, and
// `connection` is the link alone (the collab port reads it).
//
// Write gating has two layers: (1) input never reaches an Editor's write paths when the role or the
// connection forbids it (tools, keys, panel actions all pass `act`/`may`); (2) a backstop around each
// Editor's onOp drops anything that still slips through (counted in `blocked`, then the stream reloads
// from the Replica so the Editor never shows an edit the room will refuse).

import { appendLinkIndicators } from "../../packages/core/render.js";
import { Editor, TOOLS } from "../../packages/core/editor.js";
import { makeElement, isLabel } from "../../packages/core/model.js";
import { hitTest, shapeAt } from "../../packages/core/geometry.js";
import { openLink, BLOB_PENDING_MS } from "./sync.js";
import { commentProblem, moderationOf, MODERATION_TEXT } from "./collab/gate.js";
import { uiRole, mayUseTool, streamFor, canEdit, viewKey, clipboardKey, settingsKey, EXTRAS } from "./roles.js";

export const NOTE = { width: 190, height: 96, fill: "#ffec99" };
export const HIGHLIGHT = { strokeColor: "#fab005", strokeWidth: 16, opacity: 40, roughness: 0, strokeStyle: "solid" };
const LOCKED = "That note is someone else's: locked";
const ORDER = { viewer: 0, annotator: 1, presenter: 2 };

/**
 * The transport as sync.js gets it: every member of the port (web/ports/transport.js) the adapter has, wrapped
 * explicitly, so a class-based adapter (members on its prototype, or getters) keeps them all (p7-audit C-5: `{ ...t }`
 * copied only own enumerable members). A member the adapter lacks stays absent (p8-one-linkv L3), so sync.js's own
 * checks (a transport without reopen() is refused) still fire through createSession. `fail` is the dev hook's
 * unasked drop, kept where the adapter has one.
 * @param {import("../ports/transport.js").Transport} t
 * @returns {import("../ports/transport.js").Transport}
 */
export function wrapTransport(t) {
  const w = {};
  for (const k of ["send", "onMessage", "reopen", "close", "congested", "backlogBytes", "onDrop", "fail"]) {
    if (typeof t?.[k] === "function") w[k] = (...a) => t[k](...a);
  }
  return /** @type {import("../ports/transport.js").Transport} */ (w);
}

/**
 * A browser tab's id (sent as hello.tab): 16 base-36 characters from the clock port's random. Minted once per page load
 * and kept in memory only: sessionStorage would be copied by the browser's "Duplicate tab", and two tabs sharing an id
 * would trip the gateway's 2-connections-per-tab cap.
 */
export function mintTab(random) {
  let id = "";
  while (id.length < 16) id += Math.floor(random() * 36 ** 4).toString(36).padStart(4, "0");
  return id.slice(0, 16);
}

/**
 * @param {{ join?: () => import("../ports/transport.js").Transport,
 *           fetchSnapshot?: import("../ports/net.js").FetchSnapshot | null,
 *           uploadBlob?: import("../ports/net.js").UploadBlob | null,
 *           fetchBlob?: import("../ports/net.js").FetchBlob | null,
 *           token?: string, board?: string, client?: string, tab?: string, mine?: Iterable<string>,
 *           noteAuthor?: (id: string) => string | null, user?: string, onChange?: () => void,
 *           clock?: import("../ports/clock.js").Clock, timers?: any, now?: () => number, random?: () => number }} [o]
 *   join: the tab's one transport (sync.js's transport port), called once. mine: note ids this person made (kept by
 *   the page across reloads). noteAuthor: optional fallback author lookup when the connection has no author for a note id (defaults to () => null).
 *   tab: this browser tab's id; minted once from `random` (or the clock's) when not given. Kept in s.tab and handed
 *   to sync.js, which sends it in every hello of the link (reconnects and resyncs keep it). No random: no tab.
 *   clock: the clock port (the root passes browserClock()); the Editors' clock is its now(). timers / now / random:
 *   handed to sync.js over the clock's (tests). No global fallback: sync.js throws without a clock.
 */
export function createSession({ join, fetchSnapshot = null, uploadBlob = null, fetchBlob = null, token, board, client = "web", tab = null, mine = [], noteAuthor = () => null, user = null, onChange = () => {}, clock, timers, now, random } = {}) {
  const wall = now ?? clock?.now;
  const edClock = typeof wall === "function" ? () => wall() : undefined;
  const eds = { board: new Editor({ clock: edClock }), notes: new Editor({ clock: edClock }) };
  const stamp = () => edClock?.() ?? 0;   // the clock port's now (no clock: 0, so a picture is offered once)
  const binds = {};
  const draw = random ?? clock?.random;
  const s = {
    eds, binds, active: "board", tool: "hand", roleSeen: null, canShare: false, canMove: false, welcomes: 0, chrome: null, blocked: 0, sent: 0,
    markup: false, markupVisible: true, penStyle: null, online: true, gesture: null, flash: null,
    tab: tab ?? (typeof draw === "function" ? mintTab(draw) : null),
  };

  // The tab's one transport, as sync.js holds it (kept in s.link for the dev hook dropConnection()).
  const link = wrapTransport(join());
  const clocked = Object.fromEntries(Object.entries({ clock, timers, now, random }).filter(([, v]) => v != null));

  // Room events of the link (sync.js's onRoom: presence, here, emotes, records, refused, role, settings, limit) for
  // the collab port (web/core/collab/port.js) and the chrome. A listener gets (stream, event): `stream` is the
  // settings event's stream, and "board" for the link's other events (the name they had when the board link carried
  // them). Each event comes once.
  const roomFns = new Set();
  s.onRoom = fn => { roomFns.add(fn); return () => roomFns.delete(fn); };
  const heardFns = new Set();
  /** fn() on every message from the room on the link (never a local action): the page's "is the link alive" signal. */
  s.onHeard = fn => { heardFns.add(fn); return () => heardFns.delete(fn); };
  const statusFns = new Set();
  /** fn(status) on every status change of the link. */
  s.onStatus = fn => { statusFns.add(fn); return () => statusFns.delete(fn); };

  const SHA1_RE = /^[0-9a-f]{40}$/;
  const MAX_CONCURRENT_BLOBS = 4;
  const MAX_BLOB_RETRIES = 3;
  const blobTimerApi = timers ?? (clock ? { set: clock.set, clear: clock.clear } : null);
  const inFlightBlobs = new Set();
  const queuedBlobs = new Set();
  /** @type {{ fileId: string, attempt: number }[]} */
  const blobQueue = [];
  const blobRetryTimers = new Set();
  let activeBlobs = 0;
  let blobsClosed = false;

  function stopBlobs() {
    blobsClosed = true;
    blobQueue.length = 0;
    queuedBlobs.clear();
    if (blobTimerApi?.clear) {
      for (const h of blobRetryTimers) { try { blobTimerApi.clear(h); } catch {} }
    }
    blobRetryTimers.clear();
  }

  function drainBlobQueue() {
    if (blobsClosed || typeof fetchBlob !== "function") return;
    while (activeBlobs < MAX_CONCURRENT_BLOBS && blobQueue.length) {
      const item = blobQueue.shift();
      queuedBlobs.delete(item.fileId);
      if (eds.board.doc.files[item.fileId] || eds.notes.doc.files[item.fileId]) continue;
      if (inFlightBlobs.has(item.fileId)) continue;
      inFlightBlobs.add(item.fileId);
      activeBlobs++;
      Promise.resolve()
        .then(() => C.requestBlobUrl(item.fileId, { put: false }))
        .then(url => fetchBlob(url))
        .then(({ mimeType, dataURL, bytes }) => {
          if (blobsClosed) return;
          const entry = { id: item.fileId, mimeType, created: typeof wall === "function" ? wall() : 0 };
          if (dataURL != null) entry.dataURL = dataURL;
          if (bytes instanceof Uint8Array) entry.bytes = bytes;
          s.receiveFiles({ [item.fileId]: entry });
          onChange();
        })
        .catch(err => {
          if (blobsClosed) return;
          const code = err?.code;
          const permanent = code === "bad-op" || code === "forbidden" || code === "unavailable";
          if (!permanent && item.attempt < MAX_BLOB_RETRIES && typeof blobTimerApi?.set === "function") {
            const delayMs = 250 * (2 ** item.attempt);
            const h = blobTimerApi.set(() => {
              blobRetryTimers.delete(h);
              if (blobsClosed) return;
              if (eds.board.doc.files[item.fileId] || eds.notes.doc.files[item.fileId]) return;
              if (inFlightBlobs.has(item.fileId) || queuedBlobs.has(item.fileId)) return;
              queuedBlobs.add(item.fileId);
              blobQueue.push({ fileId: item.fileId, attempt: item.attempt + 1 });
              drainBlobQueue();
            }, delayMs);
            blobRetryTimers.add(h);
          }
        })
        .finally(() => {
          inFlightBlobs.delete(item.fileId);
          activeBlobs--;
          drainBlobQueue();
        });
    }
  }

  function ensureBlob(fileId) {
    if (blobsClosed || typeof fetchBlob !== "function" || !SHA1_RE.test(fileId)) return;
    if (eds.board.doc.files[fileId] || eds.notes.doc.files[fileId]) return;
    if (inFlightBlobs.has(fileId) || queuedBlobs.has(fileId)) return;
    queuedBlobs.add(fileId);
    blobQueue.push({ fileId, attempt: 0 });
    drainBlobQueue();
  }
  function scanMissingBlobs() {
    if (blobsClosed || typeof fetchBlob !== "function") return;
    for (const ed of Object.values(eds)) {
      for (const el of ed.doc.live()) {
        if ((el.type === "image" || el.type === "video") && el.fileId) ensureBlob(el.fileId);
      }
    }
  }

  const wire = openLink({ transport: link, ...(typeof fetchSnapshot === "function" ? { fetchSnapshot } : {}), token, board, client, tab: s.tab,
    onStatus: st => { s.refreshRole(); if (st === "live") scanMissingBlobs(); for (const fn of [...statusFns]) fn(st); onChange(); },
    onHeard: () => { for (const fn of [...heardFns]) fn(); },
    onImages: ids => { for (const id of ids) ensureBlob(id); },
    onRoom: ev => { if (ev.type === "settings" || ev.type === "limit") onChange(); for (const fn of [...roomFns]) fn(ev.type === "settings" ? ev.stream : "board", ev); },
    ...clocked });
  /** The link alone (sync.js's link members: status, role, user, client, presence, records, notes reads). */
  s.connection = wire.api;
  const C = wire.api;
  const rawClose = C.close;
  C.close = () => { stopBlobs(); rawClose(); };
  // Note ids the room has sequenced (so a write to one is a change, not a create), and who the room says this
  // connection is (welcome.user, checked by the gateway): the note lock uses it, never the sign-in identity, which is
  // display-only (p6-landv L5). `user` (the root's) is only a fallback before welcome.
  const known = id => C.sequenced("notes", id);
  const roomUser = () => C.lastUser;
  // The notes this person made (s.mine) belong to one room user: when the room says this tab is now someone else
  // (rule 13: the same tab signed in again as another user), forget them, so the reset window's fallback to s.mine
  // can't hand the old user's notes to the new one (p8-one-linkv L1).
  // Every read of s.mine goes through this (a getter), so no reader sees the old user's set after a switch (L8).
  const mineSet = new Set(mine);
  let mineUser = null;
  const mineNow = () => {
    const u = C.lastUser;
    if (u != null) { if (mineUser != null && u !== mineUser) mineSet.clear(); mineUser = u; }
    return mineSet;
  };
  Object.defineProperty(s, "mine", { get: mineNow, enumerable: true });

  for (const stream of ["board", "notes"]) {
    const ed = eds[stream];
    binds[stream] = wire.bind(ed, stream, checkMarkupAccess);
    const inner = ed.onOp;
    ed.onOp = op => {
      if (!allowed(stream, op)) {
        s.blocked++;
        // p6-uiv L2: say so; a draft or drag dropped silently looks like a bug.
        s.flash = s.readOnly || s.effective === "viewer" ? "Not sent: the room now gives you view-only access" : "Not sent: your role can't make that change";
        binds[stream].reconnect(); onChange(); return;
      }
      if (stream === "notes") for (const el of op.elements ?? []) if (!known(el.id)) mineNow().add(el.id);
      if (op.elements?.length || op.appState) s.sent++;
      if (!op.transient) offerPlaced(stream, ed, op);
      inner(op);
    };
  }
  wire.start();

  // ── role ──
  // Replica.reset() clears its role, so the last one seen is kept. The chrome is set by the first role seen;
  // a lower role later (a downgrade on reconnect) keeps that chrome, greyed (readOnly).
  s.refreshRole = () => {
    const r = C.lastRole;
    if (!r) return;
    s.roleSeen = r; s.canShare = C.canShare === true; s.canMove = C.canMove === true; s.welcomes = C.welcomes ?? 0;
    checkMarkupAccess();
    const ui = uiRole(r);
    if (!s.chrome) { s.chrome = ui; s.tool = ui === "viewer" ? "hand" : "select"; applyTool(); }
  };
  Object.defineProperties(s, {
    role: { get: () => s.chrome ?? "viewer" },
    effective: { get: () => uiRole(s.roleSeen) },
    readOnly: { get: () => !!s.chrome && ORDER[uiRole(s.roleSeen)] < ORDER[s.chrome] },
    // The link's (p8-one-link: both binds share it, so a merge of the two compared the link with itself, L2).
    status: { get: () => C.status },
    // The link's outbound backlog over CONGESTED_BYTES (web/ports/transport.js): the pill says "slow link".
    congested: { get: () => C.congested() },
    /** The writer cap's message (8 tabs per board, 2 connections per tab) while the link is stopped by it, else null. */
    limited: { get: () => C.limited ?? null },
    /** While limited: when the link's backoff tries again (the clock's now() ms), or null. */
    limitedNextTry: { get: () => C.nextTryAt ?? null },
    /** Refused settings changes of both streams: [{ stream, i, code, keys, values, ready }] (i: the bind's index). */
    settingsRefused: { get: () => ["board", "notes"].flatMap(st => binds[st].settingsRefused.map((e, i) => ({ ...e, stream: st, i }))) },
    // The link's: one Replica's pending ops, every stream.
    pending: { get: () => C.pending },
    ed: { get: () => eds[s.active] },
  });

  // Two questions (p6-uiv M1). `may`: can a NEW gesture, tool or command start (needs the role and the browser
  // online). The backstop asks only the role: a text box or drag already open when the connection drops
  // still commits, and sync.js holds the op until the room is back (an acked op is never lost; an unsent
  // one waits). Going offline never drops a draft.
  const roleMay = () => canEdit(s.effective, s.readOnly) && canEdit(s.role);
  const may = () => s.online !== false && roleMay();
  const streamOk = stream => (stream === "notes" ? s.effective !== "viewer" : s.effective === "presenter");
  s.may = may;
  /** The board's audience lock and mutes. */
  s.moderation = () => moderationOf(eds.board.doc.appState);
  /** Why this person can't write comments now (a sentence and a code), or null when they can. From the room's role, not `may`. */
  s.commentProblem = () => commentProblem({ role: s.roleSeen, user: s.roomUser(), moderation: s.moderation() });
  s.canWriteStream = stream => !s.markup && may() && streamOk(stream);

  // Is this note element one the user may change? Presenters moderate every note.
  s.isMine = id => {
    if (s.effective === "presenter") return true;
    const a = C.noteAuthor(id) ?? noteAuthor(id);
    if (a != null) return a === (roomUser() ?? user);
    return mineNow().has(id);
  };

  function allowed(stream, op) {
    if (!op.elements?.length && !op.appState) return true;          // files only: never sent (sync.js strips them)
    if (s.markup && (stream !== "notes" || op.appState || s.markupProblem() ||
      op.elements?.some(el => el.customData?.markup !== true))) return false;
    if (!roleMay() || !streamOk(stream)) return false;
    if (stream === "notes" && s.effective !== "presenter") {
      if (op.appState) return false;                                 // a stream's settings are the moderators'
      for (const el of op.elements ?? []) if (known(el.id) && !s.isMine(el.id)) return false;
    }
    return true;
  }

  // Annotators: drop others' notes from the selection, the eraser and the text box, so no command can
  // touch them (each attempt would be a refused op and a resync).
  function prune() {
    if (s.effective === "presenter") return;
    const n = eds.notes;
    for (const id of [...n.sel]) if (!s.isMine(id)) n.sel.delete(id);
    for (const id of [...n.erasing]) if (!s.isMine(id)) { n.erasing.delete(id); s.flash = LOCKED; }
    if (n.text && !n.text.isNew && !s.isMine(n.text.id)) n.cancelText();
  }

  // ── view: one view for both Editors ──
  s.syncView = (from = s.active) => {
    const a = eds[from], b = eds[from === "board" ? "notes" : "board"];
    if (b.view.x !== a.view.x || b.view.y !== a.view.y || b.view.scale !== a.view.scale) { b.view = { ...a.view }; b.changed(); }
  };
  // Tab-local navigation. Capture the intended destination before pointerDown cancels an in-flight fit.
  const prototypeHistory = [];
  s.navigationState = localView => ({
    camera: { ...(eds.board.camAnim?.to ?? eds.board.view) },
    localView: { ...localView }, frame: eds.board.frameAt,
  });
  s.navigatePrototype = (target, previous, { jumpToFrame, activateView, restoreFilter }) => {
    if (target.kind === "back") {
      const state = prototypeHistory.pop();
      if (!state) return false;
      restoreFilter(state.localView);
      eds.board.frameAt = state.frame;
      eds.notes.cancelCamera();
      eds.board.animateViewTo(state.camera);
      onChange();
      return true;
    }
    const jump = target.kind === "frame" ? jumpToFrame : activateView;
    if (!jump(target.id, { animate: true })) return false;
    prototypeHistory.push(previous);
    if (prototypeHistory.length > 100) prototypeHistory.shift();
    return true;
  };
  /** Move the one view both Editors share, without a gesture in either. */
  s.setView = view => {
    eds.board.cancelCamera(); eds.notes.cancelCamera();
    eds.board.view = { ...eds.board.view, ...view }; eds.board.changed(); s.syncView("board");
  };
  s.setSize = (w, h) => { for (const e of Object.values(eds)) { e.setSize(w, h); e.changed(); } };

  // ── tools ──
  const markupKeys = { p: "freedraw", m: "highlighter", a: "arrow", t: "text", e: "eraser" };
  const n = eds.notes;
  // Core's two- and three-finger taps use these stacks directly. Give the review its own
  // pair so a tap, a key and a toolbar press all stop at the same boundary.
  const saveTools = tool => ({ tool, active: s.active, colour: null, style: { ...n.style }, undo: n.undoStack, redo: n.redoStack });
  /** @type {ReturnType<typeof saveTools> | null} */
  let previous = null;
  s.markupProblem = () => {
    if (!roleMay()) return "Your role cannot mark up this board.";
    const problem = s.commentProblem();
    return problem ? `You can't mark up now because ${MODERATION_TEXT[problem.code]}.` : "";
  };
  function checkMarkupAccess() {
    if (!s.markup) return;
    const problem = s.markupProblem();
    if (!problem) return;
    s.setMarkup(false);
    s.flash = `Markup is off. ${problem}`;
  }
  s.setMarkupVisible = show => {
    if (s.markupVisible === show) return;
    if (!show) {
      n.cancelGesture();
      n.hover = null; n.clearSnapPreview();
      if (n.text) n.commitText();
    }
    s.markupVisible = show;
    n.doc.setMarkupVisible(show);
    n.restoreSel(n.sel);
    onChange();
  };
  s.setMarkup = on => {
    if (on === s.markup) return true;
    if (on && (!may() || s.markupProblem())) return false;
    const restoreStream = previous?.active;
    if (on) eds.board.stopPlay();
    for (const ed of Object.values(eds)) {
      ed.cancelGesture();
      ed.pointers.clear(); ed.mt = null;
      if (ed.text) {
        if (!on && s.markupProblem()) ed.cancelText();
        else ed.commitText();
      }
      ed.select([]);
    }
    press = null; s.gesture = null;
    if (on) {
      s.setMarkupVisible(true);
      const tool = s.tool;
      holdTool("freedraw"); // Restore the ordinary pen if Highlighter was active.
      previous = saveTools(tool);
      n.undoStack = []; n.redoStack = [];
    } else if (previous) {
      holdTool("freedraw");
      n.style = previous.style;
      n.undoStack = previous.undo; n.redoStack = previous.redo;
      s.tool = previous.tool;
      previous = null;
    }
    s.markup = n.markup = on;
    applyTool();
    if (!on && restoreStream) s.active = restoreStream;
    onChange();
    return true;
  };
  s.markupColour = colour => {
    if (!previous) return;
    s.setMarkupVisible(true);
    previous.colour = colour;
    if (s.penStyle) s.penStyle.style.strokeColor = colour;
    n.setStyle({ strokeColor: colour }); onChange();
  };
  s.markupHistory = redo => {
    if (!s.markup || !may() || s.markupProblem()) return;
    if (n.text) n.commitText();
    if (redo) n.redo(); else n.undo();
    onChange();
  };
  const toolStream = () => s.markup ? "notes" : streamFor(s.role, s.tool);
  function applyTool() {
    const stream = toolStream();
    const other = eds[stream === "board" ? "notes" : "board"];
    if (s.active !== stream) { other.select([]); if (other.text) other.commitText(); }
    s.active = stream;
    if (s.penStyle && s.tool !== "highlighter") s.penStyle.ed.select([]);
    holdTool(s.tool);
    // The highlighter is the pen with a wide, translucent style; leaving it (holdTool) restores the pen's style.
    if (s.tool === "highlighter") {
      const ed = eds[stream];
      if (!s.penStyle) s.penStyle = { ed, style: { ...ed.style } };
      ed.setStyle({ ...HIGHLIGHT, strokeColor: previous?.colour ?? HIGHLIGHT.strokeColor });
    }
  }
  const coreTool = id => (id === "highlighter" ? "freedraw" : id === "note" || id === "image" ? "select" : id);
  // Every change of the tool ends here: both Editors hold the session's tool, so a press does what the toolbar says
  // whichever stream it goes to. It leaves the stream in use, the selections and an open text alone.
  function holdTool(id) {
    s.tool = id;
    if (s.penStyle && id !== "highlighter") {
      const { ed, style } = s.penStyle, sel = ed.sel;
      s.penStyle = null; ed.sel = new Set(); ed.setStyle({ ...style }); ed.sel = sel;   // the pen's style, not the selection's
    }
    for (const ed of Object.values(eds)) ed.setTool(coreTool(id));
  }
  // An Editor goes back to Select by itself (a shape is drawn, a text begins): then the session does, and the other Editor.
  // Any other tool an Editor took on its own is taken back.
  function followTool() {
    const core = coreTool(s.tool), all = Object.values(eds);
    if (all.every(ed => ed.tool === core)) return;
    holdTool(s.tool !== "hand" && !s.toolLock() && all.some(ed => ed.tool === "select") ? "select" : s.tool);
    onChange();
  }
  s.setTool = id => {
    if (s.markup && (!Object.values(markupKeys).includes(id) || s.markupProblem())) return false;
    if (s.markup && n.text) n.commitText();
    if (!mayUseTool(s.role, id)) return false;
    if (id !== "hand" && !may()) return false;
    if (s.markup) s.setMarkupVisible(true);
    s.tool = id; applyTool(); onChange(); return true;
  };
  s.toolLock = () => eds.board.toolLock;
  s.toggleLock = () => { if (s.markup || !may()) return; const v = !eds.board.toolLock; eds.board.toolLock = eds.notes.toolLock = v; eds.board.changed(); };

  /** Run a write command on an Editor, if this session may write to that stream. Returns false if refused. */
  s.act = (stream, fn, { settings = false } = {}) => {
    if (!s.canWriteStream(stream)) return false;
    if (settings && s.effective !== "presenter") return false;     // layers, grid: the moderators' (the room refuses others)
    if (stream === "notes" && s.effective !== "presenter") prune();
    mayCancel(() => fn(eds[stream]));                              // an undo drops a box or loop being drawn
    followTool(); prune(); s.syncView(stream);
    return true;
  };

  // ── pointer ──
  const world = p => eds.board.toWorld(p);
  // The kind of pointer is the press's own: the other stream's Editor may not have seen a finger yet.
  function noteHit(p, m) {
    const w = world(p), n = eds.notes;
    return hitTest(n.doc, w, n.tol(m.pointerType ?? "mouse")) ?? shapeAt(n.doc, w);
  }
  // What a press with Select set aside until its release: the selection from before it (for a cancel), and what a tap
  // does that a drag from the same spot does not: select the note around it, or say that it is someone else's.
  /** @type {{ active: string, sel: Record<string, Set<string>>, tapNote: string | null, locked: boolean } | null} */
  let press = null;
  const selecting = () => !!s.gesture && eds[s.gesture].selecting();
  /** Is a selection box or loop being drawn? */
  s.selecting = selecting;
  // A cancelled box or loop leaves both streams' selections as they were before the press.
  function restoreSelection() {
    if (!press) return;
    for (const st of ["board", "notes"]) eds[st].restoreSel(press.sel[st]);
    s.active = press.active; press = null;
    prune();
  }
  /** Runs an Editor call that may cancel the box or loop being drawn; returns whether it did. */
  function mayCancel(fn) {
    const was = selecting();
    fn();
    const cancelled = was && !selecting();
    if (cancelled) restoreSelection();
    return cancelled;
  }
  /** Escape while a selection box or loop is being drawn: drop it, keep the earlier selection. False if there is none. */
  s.cancelSelect = () => mayCancel(() => { if (selecting()) eds[s.gesture].cancelGesture(); });

  // Which stream a presenter's press with Select goes to. Notes paint on top, so a note there wins; the empty middle
  // of an unfilled one is only a tap's (see tapNote), as within one stream.
  function routeSelect(p, m) {
    const b = eds.board, n = eds.notes, w = world(p), type = m.pointerType ?? "mouse";
    if (n.sel.size && n.handleAt(p, type)) return "notes";
    if (n.grabsAt(w, type)) return "notes";
    if (b.grabsAt(w, type)) return "board";
    if (m.clickCount >= 2) return noteHit(p, m) ? "notes" : "board";
    return n.sel.size && (m.shift || n.inSelBox(w, type)) ? "notes" : "board";   // move the selected notes, or add to them
  }
  // A presenter's box or loop starts on the board; where it takes nothing there, it takes notes.
  function selectNotes() {
    const b = eds.board, n = eds.notes;
    if (s.role !== "presenter" || s.gesture !== "board" || !b.selecting() || !b.g.dragged) return;
    const ids = b.sel.size || !s.paintedEditors().includes(n) ? [] : n.pickIn(b.g);
    n.sel = new Set(ids); n.changed();
  }

  s.pointerDown = (p, m = {}) => {
    if (s.markup && (s.markupProblem() || m.button === "right" || m.button === 2)) return;
    const ro = !may();
    eds.board.readOnly = ro; eds.notes.readOnly = ro;
    // Multi-touch: a non-primary second/third pointer id routes to the editor already owning the gesture.
    if (s.gesture && m.pointerId != null && !eds[s.gesture].pointers.has(m.pointerId) && m.isPrimary !== true && (m.pointerType ?? "mouse") !== "mouse") {
      const ed = eds[s.gesture];
      eds.board.cancelCamera(); eds.notes.cancelCamera();
      if (s.gesture === "notes" && s.tool === "arrow" && s.effective !== "presenter") m = { ...m, cmd: true };
      mayCancel(() => ed.pointerDown(p, m)); prune(); s.syncView(s.gesture);
      return;
    }
    press = null;
    eds.board.cancelCamera(); eds.notes.cancelCamera();
    const pan = m.button === "middle" || m.space || s.tool === "hand" || ro;
    if (pan) { s.gesture = s.active; const ed = eds[s.active]; const t = ed.tool; ed.tool = "hand"; ed.pointerDown(p, m); ed.tool = t; return; }
    // A drawing tool has one stream; a menu or a note placed with the tool locked may have left the other one in use.
    if (s.tool !== "select" && s.active !== toolStream()) applyTool();
    if (s.markup && m.pointerType !== "touch") s.setMarkupVisible(true);
    if (s.tool === "note") { s.gesture = null; s.placeNote(world(p)); return; }
    if (s.tool === "image") { s.gesture = null; return; }
    // Presenters' Select reaches notes too (notes paint on top, so they win the hit).
    if (s.tool === "select") press = { active: s.active, sel: { board: new Set(eds.board.sel), notes: new Set(eds.notes.sel) }, tapNote: null, locked: false };
    if (s.role === "presenter" && s.tool === "select" && !eds.notes.text && !eds.board.text) {
      const into = routeSelect(p, m);
      if (into === "board" && !eds.board.grabsAt(world(p), m.pointerType ?? "mouse")) press.tapNote = noteHit(p, m)?.id ?? null;
      if (into !== s.active) { eds[s.active].select([]); s.active = into; }
    }
    const ed = eds[s.active];
    if (!s.markup && s.active === "notes" && s.effective !== "presenter") {
      const hit = noteHit(p, m);
      if (hit && (s.tool === "select" || s.tool === "text") && !s.isMine(isLabel(hit) && hit.containerId ? hit.containerId : hit.id) && !s.isMine(hit.id)) {
        // In the empty middle of someone else's shape a drag selects as from any empty spot; only a tap is refused.
        if (press && !(m.clickCount >= 2) && !eds.notes.grabsAt(world(p), m.pointerType ?? "mouse")) press.locked = true;
        else { s.flash = LOCKED; s.gesture = null; press = null; onChange(); return; }
      }
      if (s.tool === "arrow") m = { ...m, cmd: true };             // never bind: binding writes the target's boundElements
    }
    s.gesture = s.active;
    ed.pointerDown(p, m);
    prune(); s.syncView();
  };
  // The first contact might still be a pinch. Reveal on a single finger's drag
  // or tap, including the eraser hit that was hidden at pointerdown.
  function revealMark(p, m, released) {
    if (!s.markup || s.markupVisible || s.gesture !== "notes" || n.mt || n.g?.kind === "pan") return;
    const pt = n.pointers.get(m.pointerId ?? 0);
    if (!pt || pt.type !== "touch" || (!released && Math.hypot(p.x - pt.x0, p.y - pt.y0) < n.dragSlop("touch"))) return;
    s.setMarkupVisible(true);
    if (n.g?.kind === "erase") {
      const start = n.toWorld({ x: pt.x0, y: pt.y0 });
      n.eraseAt(start, n.toWorld(p));
    }
  }
  s.pointerMove = (p, m = {}) => {
    revealMark(p, m, false);
    const ed = eds[s.gesture ?? s.active];
    if (s.gesture === "notes" && s.tool === "arrow" && s.effective !== "presenter") m = { ...m, cmd: true };
    ed.pointerMove(p, m); selectNotes(); prune(); s.syncView(s.gesture ?? s.active);
  };
  s.pointerUp = (p, m = {}) => {
    revealMark(p, m, true);
    const ed = eds[s.gesture ?? s.active];
    if (s.gesture === "notes" && s.tool === "arrow" && s.effective !== "presenter") m = { ...m, cmd: true };
    const tap = !!press && !!s.gesture && ed.pointers.has(m.pointerId ?? 0) && ed.isTap(p), fromBoard = s.gesture === "board" && selecting();
    prune(); ed.pointerUp(p, m); prune(); s.syncView(s.gesture ?? s.active);
    if (tap && press.locked) { restoreSelection(); s.flash = LOCKED; onChange(); }
    else if (tap && press.tapNote) {
      const n = eds.notes, note = n.doc.get(press.tapNote);
      if (note) { eds.board.select([]); s.active = "notes"; n.pick(note); }
    } else if (fromBoard && eds.notes.sel.size && !eds.board.sel.size) s.active = "notes";   // the box or loop took notes
    if (!ed.g) press = null;
    if (ed.pointers.size === 0) s.gesture = null;
    followTool();
  };
  s.pointerCancel = (p, m = {}) => {
    const ed = eds[s.gesture ?? s.active];
    mayCancel(() => ed.pointerCancel(p, m)); prune(); s.syncView(s.gesture ?? s.active);
    if (ed.pointers.size === 0) s.gesture = null;
    followTool();
  };
  s.wheel = (d, p, m = {}) => { eds.board.cancelCamera(); eds.notes.cancelCamera(); eds[s.active].wheel(d, p, m); s.syncView(); };
  s.zoomAt = (scale, p) => { eds.board.cancelCamera(); eds.notes.cancelCamera(); eds.board.zoomAt(scale, p); s.syncView("board"); };
  s.fit = opts => { const els = [...eds.board.doc.visible(), ...eds.notes.doc.visible()].filter(e => !isLabel(e)); eds.notes.cancelCamera(); eds.board.fit(els, 40, opts); s.syncView("board"); };
  s.goToFrame = (id, opts) => { eds.notes.cancelCamera(); eds.board.goToFrame(id, opts); s.syncView("board"); };
  s.stepFrame = (n, opts) => { eds.notes.cancelCamera(); eds.board.stepFrame(n, opts); s.syncView("board"); };

  /** A sticky note at a world point: a filled rectangle, then type its label. */
  s.placeNote = (at, text) => s.act("notes", n => {
    const el = makeElement("rectangle", { x: at.x - NOTE.width / 2, y: at.y - NOTE.height / 2, width: NOTE.width, height: NOTE.height, backgroundColor: NOTE.fill, fillStyle: "solid", strokeWidth: 1, roughness: 0, strokeColor: n.style.strokeColor });
    const ids = n.insertElements([el], null, at);
    const host = n.doc.get(ids[0]);
    if (!host) return;
    n.beginText(host, at);
    if (text != null) { n.setText(text); n.commitText(); }
    if (!n.toolLock) holdTool("select");
    s.active = "notes";
  });

  /** A picture: on the board for presenters, in notes for annotators. `file` as core's addImage takes it. */
  s.addPicture = (file, at) => {
    if (s.markup) return null;
    const stream = s.role === "presenter" ? "board" : "notes";
    let id = null;
    stored.set(file.id, stamp());                                     // the caller uploads it (not offered a second time)
    s.act(stream, ed => { id = ed.addImage(file, at); });
    return id;
  };
  /** A video: on the board for presenters, in notes for annotators. `file` as core's addVideo takes it. */
  s.addVideo = (file, at) => {
    if (s.markup) return null;
    const stream = s.role === "presenter" ? "board" : "notes";
    let id = null;
    stored.set(file.id, stamp());
    s.act(stream, ed => { id = ed.addVideo(file, at); });
    return id;
  };
  /** Fetch AST bytes separately from the media queue and Doc.files. @param {string} hash */
  s.fetchAstBytes = async (hash) => {
    if (typeof fetchBlob !== "function" || typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) throw new Error("AST blob unavailable");
    return (await fetchBlob(await C.requestBlobUrl(hash, { put: false }))).bytes;
  };
  /** Upload media or AST bytes through the existing signed PUT path. */
  s.uploadBlob = async (sha1, bytes, mimeType) => {
    if (typeof uploadBlob !== "function") return false;
    const url = await C.requestBlobUrl(sha1, { put: true });
    await uploadBlob(url, bytes, mimeType);
    return true;
  };
  /** fileId → ms of this client's last put or fetch of that picture. */
  const stored = new Map();
  /** Pictures waiting for the app to upload them (see `unsavedFiles`): fileId → file. */
  const offers = new Map();
  /** Image elements this client placed whose op may not be acknowledged yet: elementId → { stream, fileId } (see `unsavedFiles`). */
  const awaiting = new Map();
  /** Offers `fileId`'s bytes for upload unless this client put or fetched it within BLOB_PENDING_MS. */
  const offerFile = (ed, fileId, t) => {
    const file = ed.doc.files?.[fileId];
    if (!file || t - (stored.get(fileId) ?? -Infinity) < BLOB_PENDING_MS) return;
    stored.set(fileId, t); offers.set(fileId, file);
  };
  /**
   * A committed op of this client that PLACES an image (a new element, or one whose fileId changed; never a move, resize or restyle of a picture that
   * is already there): offer its picture for upload unless this client put or fetched it within BLOB_PENDING_MS. The server may have deleted a picture
   * no board used for a while (PROTOCOL.md § Blobs, "References and purge"), and the bytes of a pasted selection or a library item never travel in
   * ops, so the client that places them puts them again. The element is remembered until the room sequences it: an op sent offline is resent on
   * reconnect without passing here, so its acknowledgement offers the picture again (same age rule; see `unsavedFiles`).
   */
  const offerPlaced = (stream, ed, op) => {
    const t = stamp();
    for (const el of op.elements ?? []) {
      if ((el.type !== "image" && el.type !== "video") || el.isDeleted || typeof el.fileId !== "string") continue;
      if (C.element(stream, el.id)?.fileId === el.fileId) continue;   // already placed with this picture: a move, resize or restyle
      awaiting.set(el.id, { stream, fileId: el.fileId });
      offerFile(ed, el.fileId, t);
    }
    if (awaiting.size > 500) for (const [id, w] of awaiting) if (!stillAwaited(id, w)) awaiting.delete(id);
  };
  /** Is this placed picture still waiting for its op to be sequenced? No when the room did, when it refused the op (the link's copy of the element is gone), or when the Editor no longer shows the element. */
  const stillAwaited = (id, w) => {
    if (C.sequenced(w.stream, id)) return false;
    const mine = eds[w.stream].doc.get(id);
    return !!mine && !mine.isDeleted && mine.fileId === w.fileId && C.element(w.stream, id)?.fileId === w.fileId;
  };
  /**
   * Pictures the app should put now: each placed by this client's own op (a pasted selection, a library item, a duplicate), bytes held, not put
   * or fetched by this client for BLOB_PENDING_MS. Asked every frame; empty when nothing was placed (nothing walks the documents).
   * @returns {object[]} files as `net.put` takes them
   */
  s.unsavedFiles = () => {
    // The pictures this client placed wait for their ops to be sequenced (acknowledged, also after a reconnect that resent them without passing the Editor):
    // then the same age rule applies. A refused op is never sequenced and its element leaves the link's copy: dropped, never offered.
    if (awaiting.size) {
      const t = stamp();
      for (const [id, w] of awaiting) {
        if (C.sequenced(w.stream, id)) { awaiting.delete(id); offerFile(eds[w.stream], w.fileId, t); }
        else if (!stillAwaited(id, w)) awaiting.delete(id);
      }
    }
    if (!offers.size) return [];
    const out = [...offers.values()]; offers.clear(); return out;
  };
  /**
   * Live image elements, in either Editor, whose bytes neither Editor holds: Map fileId → stamp. The stamp names what the
   * documents say about that file (its elements and their versions), so a net can tell "a change touched this picture"
   * from "nothing new". Memoised on the two documents' revisions: a frame that changed nothing costs two comparisons,
   * not a scan of every element.
   * @returns {Map<string, string>}
   */
  let missingKey = null, missingMap = new Map();
  s.missing = () => {
    const key = Object.values(eds).map(ed => ed.doc.rev ?? 0).join("|");
    if (key === missingKey) return missingMap;
    const have = id => Object.values(eds).some(ed => ed.doc.files?.[id]), out = new Map();
    for (const ed of Object.values(eds)) for (const el of ed.doc.byId.values())
      if ((el.type === "image" || el.type === "video") && !el.isDeleted && typeof el.fileId === "string" && SHA1_RE.test(el.fileId) && !have(el.fileId)) out.set(el.fileId, `${out.get(el.fileId) ?? ""}${el.id}:${el.version ?? 0};`);
    missingKey = key; missingMap = out;
    return out;
  };
  /** The `fileId`s of s.missing(). */
  s.missingFiles = () => [...s.missing().keys()];
  /** Picture bytes fetched for a placeholder (net.want → onFile; PROTOCOL.md § Blobs): shown in both Editors, never sent as an op. */
  s.receiveFiles = files => { for (const id of Object.keys(files)) stored.set(id, stamp()); for (const ed of Object.values(eds)) { ed.doc.apply({ files }); ed.changed(); } };

  // ── keys ──
  s.key = (key, m = {}) => {
    const ed = eds[s.active];
    if (ed.text) return ed.key(key, m);
    if (s.markup) {
      const k = String(key).toLowerCase();
      if (m.ctrl || m.cmd) {
        if (k !== "z" && k !== "y") return false;
        s.markupHistory(k === "y" || m.shift);
      } else if (!m.alt && !m.shift && Object.hasOwn(markupKeys, k)) s.setTool(markupKeys[k]);
      else if (k === "enter" && n.g?.kind === "poly") n.finishPoly();
      else return false;
      return true;
    }
    if (clipboardKey(key, m)) return false;
    const k = String(key).toLowerCase();
    if (k === "escape" && s.cancelSelect()) return true;
    if (!may()) {
      if (!viewKey(k, m)) return k === "escape";                     // swallowed: nothing a viewer presses writes
      if (k === "h") return s.setTool("hand");
    }
    if (m.shift && k === "1") { s.fit(); return true; }
    if (k === "pagedown" || k === "pageup") { s.stepFrame(k === "pagedown" ? 1 : -1); return true; }
    if ((m.cmd || m.ctrl) && ["=", "-", "0"].includes(k)) { const r = eds.board.key(k, m); s.syncView("board"); return r; }
    if (!may()) return false;
    if (settingsKey(key, m) && s.effective !== "presenter") return true;
    if (k === "q" && !m.cmd && !m.ctrl) { s.toggleLock(); return true; }
    if (m.shift && k === "space" && s.role === "presenter") { eds.board.playToggle(); return true; }
    // Tool keys go through setTool so they route to the right stream and stay inside the role.
    if (!m.cmd && !m.ctrl && !m.alt && !m.shift) {
      const id = toolKey(k);
      if (id) { s.setTool(id); return true; }
      if (s.role !== "presenter" && /^[0-9a-z]$/.test(k) && !["c", "b", "s", "w", "g"].includes(k)) return true;   // others' tool keys: nothing
    }
    if (s.active === "notes" && s.effective !== "presenter") prune();
    if ((m.cmd || m.ctrl) && (k === "z" || k === "y")) s.cancelSelect();   // as Escape does, then undo in the stream that is back in use
    const r = eds[s.active].key(key, m);
    prune(); s.syncView();
    if (k === "escape" && s.tool !== "hand") { s.tool = "select"; applyTool(); onChange(); }
    else followTool();
    return r;
  };
  function toolKey(k) {
    for (const t of [...EXTRA_KEYS, ...CORE_KEYS]) if (t.keys.includes(k)) return t.id;
    return null;
  }

  // ── clipboard (the page's copy/cut/paste events) ──
  s.copy = () => eds[s.active].copy();
  s.cut = (stream = s.active) => {
    let text = null;
    s.act(stream, ed => { text = ed.cut(); });
    return text;
  };
  s.paste = (text, at) => s.act(s.role === "presenter" ? s.active : "notes", ed => ed.paste(text, at));

  // ── painting ──
  /** Board items, then notes on top (hidden while the timeline plays). */
  s.displayList = theme => {
    s.tick();
    const editors = s.paintedEditors(), items = eds.board.displayList(theme);
    // Ids are unique within a stream only. Keep the boundary for DOM replacements.
    s.boardPaintCount = items.length;
    if (editors.includes(eds.notes)) for (const item of eds.notes.displayList(theme)) items.push(item);
    appendLinkIndicators(items, editors);
    return items;
  };
  /** The Editors being painted, bottom first: notes are hidden while the timeline plays. */
  s.paintedEditors = () => (eds.board.time() == null ? [eds.board, eds.notes] : [eds.board]);
  /** The linked text or linked shape a person sees at screen point `p`: `{ el, url }`, or null. What a note on top paints covers the board's links there. */
  s.textLinkAt = p => s.linkAt(p)?.text ?? null;
  // Resolve every kind of link in paint order so a covered card cannot steal a note's click: `{ el, card, cardKey }` for a
  // rich card, `{ text }` for the plain link of a text or of a shape (the same record: see Editor.elementLinkAt).
  s.linkAt = (p, badgeOnly = true) => {
    const down = s.paintedEditors().reverse();
    for (const [i, ed] of down.entries()) {
      const top = ed.paintAt(p, 0, true);
      const hit = !top || top.ink ? null : ed.linkCardAt(p, { badgeOnly, top });
      if (hit) return hit;
      // An unfilled shape paints nothing in its middle and opens from there all the same (as it is selected from there).
      const link = ed.elementLinkAt(p, top);
      // A text's link needs its underline to show; a shape's needs nothing over the pointer, which this loop has seen to.
      const { underline, radius } = link ?? {};
      if (link) return underline && down.slice(0, i).some(above => above.paintAt(underline, radius)) ? null : { text: link };
      if (top) return null;
    }
    return null;
  };
  s.tick = () => { if (eds.board.needsTick()) eds.board.tick(); if (eds.notes.needsTick()) eds.notes.tick(); };
  s.version = () => eds.board.version * 1e6 + eds.notes.version;
  s.textEditor = () => (eds.board.text ? eds.board : eds.notes.text ? eds.notes : null);
  s.takeFlash = () => { const f = s.flash ?? eds.board.flash ?? eds.notes.flash; s.flash = eds.board.flash = eds.notes.flash = null; return f; };

  /** Apply a refused settings change again (only when it is `ready`), or forget it. */
  s.retrySetting = (stream, i) => { if (s.markup) return false; const r = binds[stream]?.retrySetting(i) ?? false; onChange(); return r; };
  s.dismissSetting = (stream, i) => { binds[stream]?.dismissSetting(i); onChange(); };
  /** Who the room says this person is (welcome.user), else the root's display-only user. */
  s.roomUser = () => roomUser() ?? user;

  /** Reconnect the link now (one reopen, one hello); `token` signs in again after `refused`. */
  s.reconnect = token => C.reconnect(token);
  /** Dev/test hook: the link drops without asking (the transport's fail(), where it has one). */
  s.dropConnection = () => { link.fail?.(); };
  /** Test hook: the tab's one transport as sync.js holds it. */
  s.link = link;
  return s;
}

const CORE_KEYS = TOOLS, EXTRA_KEYS = EXTRAS;
