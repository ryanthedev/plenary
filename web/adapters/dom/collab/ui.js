// @ts-check
// mountCollab: the collaboration UI over a collab port (port.js). p7-wire mounts it in app.js; dev.html mounts
// it over the fake port. DOM is built with dom.js (text only, never HTML); canvas overlays come from draw.js.
//
//   const collab = mountCollab({ root, canvasOverlay, port, view, theme, clock, frame })
//   root           the board's container (positioned): pins, the thread popover, floating emotes and the
//                  emote picker go in a layer appended to it; screen coords = view.toScreen(world) inside it
//   prefs, board   optional browser preferences and board id for per-user notification read times
//   aiRuns         optional AiRunsPort, loaded only on a mention query or opening a changelog
//   canvasOverlay  optional <canvas> over the board, sized like it; others' cursors, selections, previews and
//                  lasers are painted there. Without it, call collab.draw(ctx) from your own paint.
//   view           { toScreen, toWorld, scale | view.scale }: the board Editor works as is
//   clock          the clock port (web/ports/clock.js: { now, mono, set, clear, random }); the root passes its own.
//                  mono: presence expiry, floats and outbox pacing; now: "3 min ago" stamps; random: record ids.
//                  Without one, frame.js's domClock() (the browser's). The old test shape { now, setTimer,
//                  clearTimer, raf } is still read (mono = now) until test/web/collab moves to the port shape.
//   frame          frame scheduler fn(cb): the overlay repaints on it (default: frame.js's domFrame)
//   pinCap         at most this many pins in the DOM; past it, threads in view cluster into counted bubbles
//   view.maxScale  optional: the page's zoom limit (app.js: 8); a cluster click zooms up to it (default 4)
//   onList         optional fn("comments"): a cluster click that can't zoom apart (members on one point, or the
//                  view at maxScale) lists them in the comments drawer; the host shows its drawer then
//   isMobile       fn(): whether comments open in a bottom sheet instead of the popover, read when one opens
//                  (default: mobile/sheet.js's isPhoneViewport, a phone in either orientation)
//   sheetHost      where that sheet goes (default: the layer); the page passes <body>, above its own chrome
//   beforeSheet    optional fn({ popover }), called just before the sheet (or, popover: true, the popover) opens: the
//                  page puts its own sheet away and returns what gets focus when the comment closes ({ focus() };
//                  default: for the sheet what had it; the popover then takes no focus and gives none back)
//   onSheet        optional fn(open): the comment sheet opened or closed, however it closed (the page's history entry)
//   swapSheets     optional fn(run): calls run() and returns its result; in it one sheet closes and the next may open
//                  (the page hands its history entry from one to the other)
//   isTouch        fn(): whether the primary pointer is a finger, read at each key: Return is then a new line in the
//                  popover too (default: the media query `pointer: coarse`)
//   whyNotComment  fn(): why this person can't write comments now, "" when they can (the page's one rule, session.js's
//                  commentProblem; default: the role alone). Send, startComment and the Add comment button ask it
//   stay           fn(): sending a new comment goes straight back to the board and doesn't open its thread (the page's
//                  comment mode), read when it is sent
//   onAdd          optional fn(): the Comments list's Add comment button was pressed. Without it there is no button
//   onCompose      optional fn(c | null, sheetEl): a new comment is being written at c = { x, y } (world), in that sheet
//                  (undefined: in the popover), or no longer
//   onField        optional fn(on): a comment field is in use (a new comment is open, or a reply is being typed), or no longer
//   onPinPress     optional fn(event): a pointer went down on a pin or a cluster (its click still opens it)
//   collab.parts   { avatars, emotes, emoteButton, drawer }: elements for the top bar, the bottom bar (desktop),
//                  the bottom-right corner (phones: one 👏 that opens the picker) and the drawer
//   collab.pointer(world) · collab.selection(stream, ids) · collab.laser(world)   → presence out (paced)
//   collab.statusRev  bumps on every port status/role change (collabFrame retries a refused selection then)
//   collab.startComment(world, on?) · collab.openThread(id) · collab.showDrawer("notes" | "comments")
//   collab.dismiss()     close the new comment (its text is kept) or the open thread; false when neither is open
//   collab.closeSheet()  Back: close the comment sheet as its backdrop does; false when none is open
//   collab.layout({ board }?)  the view moved (and, with board: true or no argument, the board changed too): pins
//                  follow with one transform on their layer while the view stays inside the placed region at the
//                  same zoom; otherwise only the pins in the viewport plus a margin are re-placed (p7-perf C-1)
//   collab.setTheme(theme) · collab.destroy()
//   collab.setBottomInset(px)  reserve the visible bottom-sheet / dock area when positioning comment popovers

import { parseChangelog } from "../../../core/collab/changelog.js";
import { createMentionPicker, createNotificationCenter, renderThreadFilterPills } from "../mentions.js";
import { mentionParticipants, mentionSegments, buildNotifications, filterCommentThreads, markAllThreadsRead } from "../../../core/mentions.js";
import { captureFocus, restoreFocus } from "../focus.js";
import { h, replace } from "./dom.js";
import { EMOTES, PRESENCE, canWrite } from "../../../core/collab/limits.js";
import { FLAGS } from "../../../core/collab/flags.js";
import { createOutbox, recordProblem, mayPresence, MODERATION_TEXT } from "../../../core/collab/gate.js";
import { createPresence, colorOf, initials, FLOAT_MS } from "../../../core/collab/presence-model.js";
import { nodeBounds, nodeSpotOf, pinOn, recordsView, newRecordId, ago, reanchor, nameIndex, layoutPins, spreadPins, zoomToFit } from "../../../core/collab/records-model.js";
import { notesView, notesCount, safeColor } from "../../../core/collab/notes-model.js";
import { drawPresence, scaleOf } from "./draw.js";
import { domClock, domFrame } from "./frame.js";
import { cappedDpr } from "../paint.js";
import { createMobileCommentSheetRouter, isPhoneViewport } from "../mobile/sheet.js";
import { missingFromPort } from "../../../ports/collab.js";

const BAR = EMOTES.slice(0, 6);
/** Avatars a phone shows (collab.css hides the rest). */
export const PHONE_AVATARS = 2;
const fmt = n => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(n));
const watching = n => n.toLocaleString("en-US");
/** Pins in the DOM at most; the margin (a fraction of the viewport, each side) placed beyond the view; cluster grid. */
export const PIN_CAP = 300, PIN_MARGIN = 0.5, CLUSTER_PX = 56, MAX_CLUSTERS = 200;
/** What a pin takes for a finger (collab.css's .pin::after); two pins nearer than this are set apart. */
export const PIN_HIT_PX = 44;
/** A reply box that lost focus is still in use this long: iOS blurs it before the tap on Send arrives. */
const FIELD_REST_MS = 300;

/** The clock port, from a port-shaped clock, the old test shape, or nothing (the browser's, via frame.js). */
function clockPort(clock) {
  if (clock && typeof clock.set === "function" && typeof clock.mono === "function") return clock;
  const dom = domClock();
  if (!clock) return dom;
  return { now: clock.now, mono: clock.mono ?? clock.now, set: clock.set ?? clock.setTimer, clear: clock.clear ?? clock.clearTimer, random: clock.random ?? dom.random };
}

export function mountCollab({ root, prefs = null, board = "", aiRuns = null, botConfigured = null, canvasOverlay = null, port, view, theme = "light", clock = null, frame = null, flags = FLAGS, idGen = null, maxAvatars = 5, pinCap = PIN_CAP, onList = null, isMobile = () => isPhoneViewport(), sheetHost = null, beforeSheet = null, onSheet = null, swapSheets = run => run(), isTouch = () => Boolean(globalThis.matchMedia?.("(pointer: coarse)")?.matches), whyNotComment = null, stay = () => false, onAdd = null, onCompose = null, onField = null, onPinPress = null, hiddenMarkup = () => null }) {
  const missing = missingFromPort(port);
  if (missing.length) throw new Error(`collab port lacks ${missing.join(", ")}`);
  const C = clockPort(clock);
  const raf = frame ?? clock?.raf ?? domFrame(C);
  const newId = idGen ?? (() => newRecordId(C.random));
  // Deadlines and ages run on mono (a wall jump neither expires peers nor keeps them): presence, floats, pacing.
  const presence = createPresence({ now: C.mono, me: port.me, role: port.role, flags });
  const outbox = createOutbox(port, { now: C.mono, setTimer: C.set, clearTimer: C.clear });
  const S = { drawer: "comments", list: "open", only: null, open: null, compose: null, picker: false, reactFor: null, drafts: new Map(), draft: "", fresh: null, toast: null, toastTimer: null, theme };
  const live = () => port.status === "live";
  // recordsView once per records change (port.records() identity, an onRecords call, role or me), not per frame.
  // A board change only re-resolves element anchors (reanchor). `rvRev` bumps whenever what it shows changed.
  let rvc = null, rvRev = 0, recEvents = 0, statusRev = 0;
  function records({ reanchor: board = false } = {}) {
    const r = port.records(), role = port.role, me = port.me;
    if (!rvc || rvc.r !== r || rvc.ev !== recEvents || rvc.role !== role || rvc.user !== me.user || rvc.name !== me.name) {
      rvc = { r, ev: recEvents, role, user: me.user, name: me.name, rv: recordsView(r, { me, role, element: port.element, spotAt: port.spotAt, nodeRectOf: port.nodeRectOf, anchorLabel: port.anchorLabel }), names: null };
      rvRev++;
    } else if (board && reanchor(rvc.rv, port)) rvRev++;
    return rvc.rv;
  }
  // A user's name: who's here, else what their comments were signed with (an index built once per records change).
  const nameOf = user => {
    const n = presence.nameOf(user);
    if (n) return n;
    records();
    return (rvc.names ??= nameIndex(rvc.r)).get(user) ?? null;
  };
  const av = (user, name, cls = "") => h(`span.av${cls}`, { style: { background: colorOf(user) }, title: name }, initials(name));

  // ── elements ──
  // Live controls are built once and updated in place: a rebuild on every event (here 1/s, emotes 2/s, every
  // records entry) would wipe a draft, blur a textarea, swallow a click and reset a list's scroll.
  const parts = { avatars: h("div.avatars.collab-avatars"), emotes: h("div.grp.reactions.collab-emotes"), emoteButton: h("div.grp.phone-only.collab-emotebtn"), drawer: h("div.collab-drawer") };
  const pins = h("div.collab-pins"), floats = h("div.collab-floats"), popHost = h("div.collab-pophost"), pickHost = h("div.collab-pickhost"), toast = h("div.collab-toast", { hidden: true, role: "status" });
  const draftPin = h("div.pin.draft", { "aria-hidden": "true" }, "+");   // in the page only while a comment is being written
  const layer = h("div.collab-layer", {}, pins, floats, popHost, pickHost, toast);
  root.append(layer);
  const sigs = {};
  /** Run `build` only when `sig` differs from last time under `key`. */
  const changed = (key, sig) => (sigs[key] === sig ? false : ((sigs[key] = sig), true));

  // ── avatar row (here) ──
  function renderAvatars() {
    const { writers, writerCount, viewers } = presence.view().here;
    parts.avatars.classList.toggle("stale", !live());
    // Phones show the first PHONE_AVATARS (collab.css), desktops maxAvatars: each gets its own +N (p7-collabv M3).
    const shown = writers.slice(0, maxAvatars), more = writerCount - shown.length, phoneMore = writerCount - Math.min(shown.length, PHONE_AVATARS);
    if (!changed("avatars", JSON.stringify([shown, more, phoneMore, viewers]))) return;
    const badge = (cls, n) => (n > 0 ? h(`span.av.more.${cls}`, { title: `${watching(writerCount)} people can write` }, `+${fmt(n)}`) : null);
    replace(parts.avatars,
      h("span.stack", {}, shown.map(w => av(w.user, w.name ?? "Someone", ".live")), badge("desk-more", more), badge("phone-more", phoneMore)),
      // A count of VIEWERS only (view-only tabs, PROTOCOL.md `here.viewers`); people who can draw are the avatars beside it.
      h("span.watching", { title: `${watching(viewers)} view-only ${viewers === 1 ? "tab" : "tabs"} watching (people who can draw show as avatars)` },
        h("b", {}, watching(viewers)), h("span.wtxt", {}, viewers === 1 ? " viewer" : " viewers")));
  }

  // ── emote bar and picker ──
  // Emotes go out at most PRESENCE.emote.rate a second (PROTOCOL.md § Pacing; the outbox drops the rest). A click is
  // never lost silently (p7-wirev LOW-3): after each send the whole control shows it is cooling down (class
  // `cooling`, aria-disabled, the title says why) until the gap has passed, so a click in that window lands on a
  // control that visibly isn't taking emotes. Not coalesced: a held emote would arrive late and mean nothing.
  const EMOTE_GAP_MS = 1000 / PRESENCE.emote.rate;
  let emoteAt = -Infinity, coolTimer = null;
  const cooling = () => C.mono() - emoteAt < EMOTE_GAP_MS;
  function sendEmote(e) {
    if (!outbox.emote(e)) return false;
    emoteAt = C.mono();
    if (coolTimer != null) C.clear(coolTimer);
    coolTimer = C.set(() => { coolTimer = null; renderEmotes(); }, EMOTE_GAP_MS);
    renderEmotes();
    // Writers' emotes float for everyone (presence); a viewer's is only ever counted (`emotes`).
    if (port.role !== "viewer") { presence.float(e, port.me.user); renderFloats(); paint(); }
    return true;
  }
  const reactionLabels = ["React with thumbs up", "React with heart", "React with laughing", "React with party popper", "React with clapping hands", "React with surprised face"];
  const bar = BAR.map((e, i) => { const n = h("b"); return { e, n, btn: h("button.tb", { "aria-label": reactionLabels[i], onclick: () => sendEmote(e) }, e, n) }; });
  const more = h("button.tb", { title: "More emotes", "aria-label": "More emotes", onclick: togglePicker }, "✨");
  const one = h("button.tb", { title: "Emotes", "aria-label": "Emotes", onclick: togglePicker }, "👏");   // phones: one button opens the picker
  parts.emotes.append(...bar.map(b => b.btn), h("span.sep"), more);
  parts.emoteButton.append(one);
  const pickerLabels = ["React with thumbs up", "React with heart", "React with laughing", "React with party popper", "React with clapping hands", "React with surprised face", "React with folded hands", "React with fire"];
  const pickerEl = h("div.emote-picker.collab-picker", { role: "menu", hidden: true }, EMOTES.map((e, i) => h("button", { title: e, "aria-label": pickerLabels[i], onclick: () => sendEmote(e) }, e)));
  pickHost.append(pickerEl);
  function renderEmotes() {
    const counts = presence.view().counts, on = live() && mayPresence(port.role, "emote"), cool = on && cooling();
    if (!on) S.picker = false;
    const coolTitle = `Cooling down: emotes go out at most ${PRESENCE.emote.rate} a second`;
    for (const el of [parts.emotes, parts.emoteButton, pickerEl]) el.classList.toggle("cooling", cool);
    for (const b of [...bar.map(x => x.btn), ...pickerEl.childNodes]) b.setAttribute("aria-disabled", String(cool));
    for (const b of pickerEl.childNodes) b.setAttribute("title", cool ? coolTitle : b.textContent);
    for (const b of bar) {
      b.btn.disabled = !on;
      b.btn.setAttribute("title", cool ? coolTitle : on ? `Send ${b.e}: never saved. Writers' emotes float up live; viewers' are counted every 500 ms.` : "Emotes need a live connection");
      const text = counts[b.e] ? fmt(counts[b.e]) : "";
      if (b.n.textContent !== text) replace(b.n, text);
    }
    for (const b of [more, one]) { b.disabled = !on; b.classList.toggle("on", S.picker); }
    one.setAttribute("title", on ? "Emotes" : "Emotes need a live connection");
    pickerEl.hidden = !S.picker;
  }
  function togglePicker() { S.picker = !S.picker; renderEmotes(); }

  const floatEls = new Map();   // floater id → element, so a running animation is never restarted
  function renderFloats() {
    const now = C.mono(), keep = new Set();
    for (const f of presence.view().floaters) {
      if (now - f.at >= FLOAT_MS) continue;
      keep.add(f.id);
      if (!floatEls.has(f.id)) { const el = h("span.emote.collab-float", { style: { left: `calc(50% + ${(f.lane - 2) * 44}px)` } }, f.e); floatEls.set(f.id, el); floats.append(el); }
    }
    for (const [id, el] of floatEls) if (!keep.has(id)) { el.remove(); floatEls.delete(id); }
  }

  // ── pins and the popover ──
  const screen = p => view.toScreen(p);
  // Pins sit in one layer. While the zoom is unchanged and the viewport stays inside the region placed last time
  // (viewport + PIN_MARGIN), a pan moves only that layer's transform: O(1) DOM writes. Otherwise the threads in the
  // region are re-placed, at most pinCap as pins, the rest clustered (layoutPins). Each pin writes only what changed.
  const pinEls = new Map();     // thread id → { el, at: { left, top, cls, bg, title, label } }
  const clusterEls = new Map(); // cluster key → { el, at }
  let placed = null;            // { ox, oy, scale, box, rev, open, cap }: what the pins were placed for
  let shift = "";
  const setShift = v => { if (v !== shift) { shift = v; pins.style.setProperty("transform", v); } };
  const viewBox = () => {
    const w = root.clientWidth || 1200, hh = root.clientHeight || 800, a = view.toWorld({ x: 0, y: 0 }), b = view.toWorld({ x: w, y: hh });
    return { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) };
  };
  const within = (v, box) => v.x0 >= box.x0 && v.y0 >= box.y0 && v.x1 <= box.x1 && v.y1 <= box.y1;
  /** Write a style/attr/class only when it differs from what this element was last given. */
  function put(rec, key, value, write) { if (rec.at[key] !== value) { rec.at[key] = value; write(value); } }
  /** A pin or cluster that made way for another is round, with a line back to its spot. */
  function putApart(rec, dx, dy) {
    if (dx || dy || rec.at.apart) put(rec, "apart", dx || dy ? `${-dx}px,${-dy}px` : "", v => {
      rec.el.classList.toggle("apart", v !== "");
      if (v) { const [x, y] = v.split(","); rec.el.style.setProperty("--spot-x", x); rec.el.style.setProperty("--spot-y", y); }
    });
  }
  function renderPins(rv = records()) {
    const o = screen({ x: 0, y: 0 }), sc = scaleOf(view), vb = viewBox();
    const hidden = hiddenMarkup();
    if (placed && placed.hiddenRev === hidden?.rev && placed.rev === rvRev && placed.scale === sc && placed.open === S.open && placed.fresh === S.fresh && placed.cap === pinCap && within(vb, placed.box)) {
      setShift(o.x === placed.ox && o.y === placed.oy ? "" : `translate(${o.x - placed.ox}px, ${o.y - placed.oy}px)`);
      return;
    }
    const mx = (vb.x1 - vb.x0) * PIN_MARGIN, my = (vb.y1 - vb.y0) * PIN_MARGIN;
    const box = { x0: vb.x0 - mx, y0: vb.y0 - my, x1: vb.x1 + mx, y1: vb.y1 + my };
    const threads = hidden ? rv.threads.filter(t => t.on?.stream !== "notes" || hidden.shows(hidden.getAny(t.on.element))) : rv.threads;
    const lay = layoutPins(threads, { box, cap: pinCap, cell: CLUSTER_PX / (sc || 1), keep: S.open ?? S.fresh, maxClusters: MAX_CLUSTERS });
    const apart = spreadPins(/** @type {any[]} */ (lay.pins), { scale: sc || 1, gap: PIN_HIT_PX, keep: [S.open, S.fresh], clusters: lay.clusters });
    placed = { hiddenRev: hidden?.rev, ox: o.x, oy: o.y, scale: sc, box, rev: rvRev, open: S.open, fresh: S.fresh, cap: pinCap };
    setShift("");
    const keep = new Set();
    for (const { t, dx, dy } of apart.pins) {
      keep.add(t.id);
      let rec = pinEls.get(t.id);
      if (!rec) { rec = { el: h("button.pin", { "data-thread": t.id, onpointerdown: onPinPress, onclick: ev => { ev.stopPropagation?.(); openThread(S.open === t.id ? null : t.id); } }), at: { cls: "0000" } }; pinEls.set(t.id, rec); pins.append(rec.el); }
      const el = rec.el, p = screen(t), first = t.comments.find(c => !c.deleted);
      const cls = `${+!!t.resolved}${+(S.open === t.id)}${+t.pending}${+t.detached}`;
      put(rec, "cls", cls, () => { for (const [c, on] of [["resolved", !!t.resolved], ["active", S.open === t.id], ["pending", t.pending], ["detached", t.detached]]) el.classList.toggle(c, on); });
      put(rec, "bg", colorOf(t.by), v => el.style.setProperty("background", v));
      put(rec, "left", `${p.x + dx}px`, v => el.style.setProperty("left", v));
      put(rec, "top", `${p.y + dy - 28}px`, v => el.style.setProperty("top", v));
      putApart(rec, dx, dy);
      const preview = parseChangelog(first ?? {}).text;
      put(rec, "title", `${t.name ?? "Someone"}: ${preview}`, v => el.setAttribute("title", v));
      put(rec, "name", `Comment by ${t.name ?? "Someone"}${t.resolved ? ", resolved" : ""}: ${preview}`, v => el.setAttribute("aria-label", v));
      put(rec, "label", t.resolved ? "✓" : String(t.count), v => replace(el, v));
    }
    for (const [id, rec] of pinEls) if (!keep.has(id)) { rec.el.remove(); pinEls.delete(id); }
    const keepC = new Set();
    for (const c of apart.clusters) {
      keepC.add(c.key);
      let rec = clusterEls.get(c.key);
      if (!rec) {
        // A click zooms to fit the cluster's members (port.jumpTo's optional scale), so it opens into its pins. When
        // zooming can't split it (members on one point, or the view at its max scale), it lists them instead.
        rec = { el: h("button.pin.cluster", { "data-cluster": c.key, onpointerdown: onPinPress, onclick: ev => { ev.stopPropagation?.(); if (rec.where.list) listThreads(rec.ids); else port.jumpTo?.(rec.where); } }), at: {}, where: null, ids: [] };
        clusterEls.set(c.key, rec); pins.append(rec.el);
      }
      rec.ids = c.ids;
      rec.where = zoomToFit(c.bounds, { w: root.clientWidth || 1200, h: root.clientHeight || 800, scale: sc, ...(Number.isFinite(view.maxScale) ? { maxScale: view.maxScale } : {}) });
      const p = screen(c);
      put(rec, "left", `${p.x + c.dx}px`, v => rec.el.style.setProperty("left", v));
      put(rec, "top", `${p.y + c.dy - 28}px`, v => rec.el.style.setProperty("top", v));
      putApart(rec, c.dx, c.dy);
      put(rec, "title", `${c.n} comment threads here: click to ${rec.where.list ? "list them" : "zoom in"}`, v => rec.el.setAttribute("title", v));
      put(rec, "label", fmt(c.n), v => replace(rec.el, v));
    }
    for (const [key, rec] of clusterEls) if (!keepC.has(key)) { rec.el.remove(); clusterEls.delete(key); }
  }
  /** The spot being written about, marked until the comment is sent or cancelled. */
  function renderDraftPin() {
    const c = S.compose;
    if (!c) { if (draftPin.parentNode) draftPin.remove(); return; }
    if (!draftPin.parentNode) layer.append(draftPin);
    const p = screen(composeSpot(c));
    draftPin.style.setProperty("background", colorOf(port.me.user));
    draftPin.style.setProperty("left", `${p.x}px`); draftPin.style.setProperty("top", `${p.y - 28}px`);
  }
  /** A new comment's place: on the element's (or its layer's) spot nearest the point. A layer whose place isn't known here can't carry a spot, so that one goes on the element. */
  function anchorAt(world, on) {
    const r = nodeBounds(on, port), host = on && !r ? { stream: on.stream, element: on.element } : on;
    const spot = r ? nodeSpotOf(r, world) : host && port.spotOf(host.stream, host.element, world);
    const at = spot ? pinOn({ ...host, spot }, port) ?? world : world;
    return { x: at.x, y: at.y, on: spot ? host : null, spot };
  }
  /** Where the new comment's spot is now: it follows its element. */
  const composeSpot = c => (c.on && pinOn({ ...c.on, spot: c.spot }, port)) || c;
  let bottomInset = 0;
  /** `clear`: keep off the pin (30 px, right of and above its spot): on its right, else its left, else under or over it. */
  function place(pop, world, { clear = false } = {}) {
    const p = screen(world), w = root.clientWidth || 1200, hgt = Math.max(0, (root.clientHeight || 800) - bottomInset);
    const width = Math.max(0, Math.min(300, w - 16));
    let left = Math.max(8, Math.min(p.x + 20, w - width - 8)), top = p.y - 30;
    pop.style.setProperty("width", `${width}px`);
    const height = Math.min(pop.offsetHeight || 340, Math.max(0, hgt - 16));
    if (clear) {
      const right = p.x + 30 + 12, before = p.x - width - 12;
      if (right + width + 8 <= w) left = right;
      else if (before >= 8) left = before;
      else top = p.y + 12 + height + 8 <= hgt ? p.y + 12 : p.y - 28 - 12 - height;
    }
    top = Math.max(8, Math.min(top, hgt - height - 8));
    pop.style.setProperty("left", `${left}px`); pop.style.setProperty("top", `${top}px`);
  }
  // Placed by its real size, so only once it is in the page; and again when that size or the canvas's changes.
  let sizes = null;                                        // the ResizeObserver, while a popover is up
  function mount(el) {
    if (el.parentNode === popHost) return;
    replace(popHost, el);
    sizes?.disconnect?.(); sizes = null;
    if (typeof globalThis.ResizeObserver !== "function") return;
    sizes = new globalThis.ResizeObserver(() => { if (S.compose?.el) place(S.compose.el, composeSpot(S.compose), { clear: true }); else if (pop?.el) place(pop.el, pop.at); });
    sizes.observe(root); sizes.observe(el);
  }
  /** Take the popover down. `refocus`: focus that was in it (or is nowhere) goes back to where it was opened from. */
  function unmount({ refocus = true } = {}) {
    if (!popHost.childNodes.length) return;
    const doc = globalThis.document, had = doc.activeElement, to = popBack;
    const lost = !had || had === doc.body || popHost.contains(had);
    popBack = null; sizes?.disconnect?.(); sizes = null;
    replace(popHost);
    if (refocus && lost) to?.focus();
  }
  let popBack = null;                                      // what gets focus when the popover closes, when the page named it
  const anchorText = t => (t.point ? "On a spot on the board" : t.detached ? "Detached: its element was deleted" : t.label ?? (t.on.stream === "notes" ? "On a note" : "On an element of the board"));
  /** A comment's text with its mentions as chips. They read as the text they are. */
  const withMentions = text => mentionSegments(text).map(s => (s.mention ? h("span.mention-chip", { "data-mention": s.mention }, s.text) : s.text));

  const canRevert = () => port.role === "owner" || port.role === "editor";
  const reverting = new Set();
  /** @type {Map<string, import("../../../ports/ai-runs.js").AiRun> | null} */
  let journal = null;
  let loading = false, aiAvailable = false, journalRev = 0;
  async function loadRuns(refresh = false) {
    if (!aiRuns || loading || (journal && !refresh) || !canWrite(port.role, "records")) return;
    loading = true;
    /** @type {Awaited<ReturnType<import("../../../ports/ai-runs.js").AiRunsPort["list"]>>} */
    const result = await aiRuns.list(board);
    loading = false;
    if (destroyed) return;
    if ("error" in result) {                               // refused or out of reach: nothing says an AI answers here
      if (aiAvailable) { aiAvailable = false; picker?.refreshCandidates(); }
      return;
    }
    const next = new Map();
    for (const run of result.runs) {
      const previous = journal?.get(run.id);
      next.set(run.id, previous?.revertedAt != null || reverting.has(run.id) ? previous : { ...run });
    }
    journal = next;
    aiAvailable = result.aiAvailable;
    journalRev++;
    picker?.refreshCandidates();
    renderPopover();
  }
  let botReady = false, askingBot = false;
  /** Is a bot set up for this board, as far as this person may know? Asked whenever a comment is begun: it can be revoked. */
  async function askBot() {
    if (!botConfigured || askingBot || !canWrite(port.role, "records")) return;
    askingBot = true;
    const ready = await botConfigured().catch(() => false);
    askingBot = false;
    if (destroyed || ready === botReady) return;
    botReady = ready;
    picker?.refreshCandidates();
  }
  /** @param {import("../../../ports/ai-runs.js").AiRun} run */
  async function revert(run) {
    if (!canRevert() || run.revertedAt != null || reverting.has(run.id)) return;
    reverting.add(run.id);
    journalRev++; renderPopover();
    /** @type {Awaited<ReturnType<import("../../../ports/ai-runs.js").AiRunsPort["revert"]>>} */
    const result = await aiRuns.revert(board, run.id);
    reverting.delete(run.id);
    if (destroyed) return;
    if ("error" in result) say("Revert failed: " + result.error);
    else {
      run.revertedAt = result.revertedAt;
      say("AI changes reverted", true);
    }
    journalRev++; renderPopover();
  }
  function changelogRow(t, c, runId) {
    const run = canRevert() && journal?.get(runId);
    return h("div.changelog", {},
      h("span.changelog-badge", {}, "AI changelog"),
      run ? h("button.revert", { "data-fk": `msg:${c.id}:revert`, disabled: reverting.has(run.id) || run.revertedAt != null,
        onclick: () => revert(run) }, run.revertedAt != null ? "Reverted" : "Revert") : null,
      t.canResolve && !t.resolved ? h("button.resolve", { "data-fk": `msg:${c.id}:resolve`, disabled: t.statePending,
        onclick: () => recordOp("resolve", { do: "resolve", id: t.id }) }, "✓ Resolve") : null);
  }

  function message(t, c) {
    const display = parseChangelog(c);
    const rv = c.reactions, canReact = c.canReact;
    const chips = (rv.length || canReact) && !c.deleted ? h("div.react-chips.collab-chips", {},
      rv.map(r => h(`button.chip-r${r.mine ? ".mine" : ""}${r.pending ? ".pending" : ""}`, {
        "data-fk": `msg:${c.id}:react:${r.emoji}`, disabled: !c.canReact, title: c.canReact ? (r.mine ? `Remove your ${r.emoji}` : `React ${r.emoji}`) : `${r.n} reacted ${r.emoji}`,
        onclick: () => recordOp(r.mine ? "unreact" : "react", { do: "react", id: c.id, emoji: r.emoji, on: !r.mine }) }, `${r.emoji} `, h("b", {}, String(r.n)))),
      c.canReact ? h("button.chip-r.add", { "data-fk": `msg:${c.id}:react-add`, title: "React", onclick: () => { S.reactFor = S.reactFor === c.id ? null : c.id; renderPopover(); } }, "＋") : null) : null;
    const reactRow = S.reactFor === c.id && c.canReact ? h("div.collab-reactrow", {}, EMOTES.map(e => h("button", { "data-fk": `msg:${c.id}:pick:${e}`, title: e, onclick: () => { S.reactFor = null; const has = rv.find(r => r.emoji === e)?.mine; recordOp(has ? "unreact" : "react", { do: "react", id: c.id, emoji: e, on: !has }); } }, e))) : null;
    return h(`div.msg${c.pending ? ".pending" : ""}`, {}, av(c.by, c.name),
      h("div.mbody", {},
        h("div.who", {}, c.name, h("span", {}, ago(c.at, C.now())), c.edited ? h("span", {}, "edited") : null, c.pending ? h("span.sending", {}, "sending…") : null,
          c.canDelete ? h("button.del", { "data-fk": `msg:${c.id}:delete`, title: "Delete this comment", onclick: () => recordOp("deleteComment", { do: "delete", id: c.id }) }, "delete") : null),
        c.deleted ? h("p.deleted", {}, "Comment deleted") : h("p", {}, withMentions(display.text)),
        !c.deleted && display.changelog ? changelogRow(t, c, display.runId) : null, chips, reactRow));
  }

  // On a phone the composer and the thread open in a bottom sheet, elsewhere in the popover. Which one is decided when
  // it opens and kept until it closes: a keyboard that resizes the page must not swap the box being typed in.
  const router = createMobileCommentSheetRouter({
    host: sheetHost ?? layer, isMobile,
    renderThread: t => {
      pop.foot = h("div.mp2-comment-composer", {}, pop.field, pop.send);
      fillThread(t);                                       // before the sheet opens: focus starts on the heading, which must say something
      return { title: "Comment thread", body: h("div.collab-sheet-thread", {}, pop.head, pop.body), footer: [pop.mentions, pop.foot, pop.readFoot], initialFocus: pop.head };
    },
    openDesktopThread: () => {
      pop.foot = h("div.reply", {}, pop.mentions, pop.field, pop.send);
      pop.el = h("div.pop.collab-pop", { role: "dialog", "aria-label": "Comment thread", onkeydown: escapeKey(() => openThread(null)) }, pop.head, pop.body, pop.foot, pop.readFoot);
    },
    renderComposer: c => ({ title: "New comment", subtitle: c.on ? "On this element" : "On this spot", closeLabel: "Cancel", compact: true, body: null, footer: [c.mentions, h("div.mp2-comment-composer", {}, c.field, c.send), c.why], initialFocus: c.field }),
    openDesktopComposer: c => {
      c.el = h("div.pop.collab-pop.compose", { role: "dialog", "aria-label": "New comment", onkeydown: escapeKey(() => closeCompose()) },
        h("header", {}, h("span.anchor", {}, c.on ? "New comment on this element" : "New comment here"), h("span.spacer"), h("button.tb", { title: "Cancel", "aria-label": "Cancel", onclick: () => closeCompose({ discard: true }) }, "✕")),
        h("div.reply", {}, c.mentions, c.field, c.send, c.why));
    },
    // Closed by its button, the backdrop, Escape, a drag or Back: the state follows. Only the composer's button is a Cancel.
    onClose: ({ kind, reason }) => {
      onSheet?.(false);
      if (kind === "comment-composer") closeCompose({ discard: reason === "close-button" }); else openThread(null);
    },
  });
  /** Close the sheet because the state did (onClose is for the person's own close). */
  function dropSheet() { if (router.isOpen()) { router.close(); onSheet?.(false); } }
  /** Open through the router: a sheet already open goes first, so focus is back on the page before the next one takes it. */
  function present(open, what) {
    return swapSheets(() => {
      dropSheet();
      const mobile = isMobile();
      if (mobile) unmount({ refocus: false });
      const back = mobile ? beforeSheet?.({ popover: false }) : undefined;
      if (!mobile) uncover();
      const opened = open(what, { returnFocusTo: back });
      if (router.isOpen()) onSheet?.(true);
      return opened;
    });
  }
  /** The page's own sheet would cover the popover: put it away. True when there was one, so focus has to move on. */
  function uncover() {
    const back = beforeSheet?.({ popover: true });
    if (back) popBack = back;
    return Boolean(back);
  }
  /** Messages show over whichever is on top: inside the open sheet (it covers the layer), else in the layer. */
  function placeToast() {
    const home = router.currentSheet()?.el ?? layer;
    if (toast.parentNode !== home) home.append(toast);
  }
  let picker = null;
  function attachPicker(field, save, send, escape) {
    const container = h("div.mention-host");
    let asked = false;
    picker = createMentionPicker({ textarea: field, container, onSelect: (_, result) => save(result.text),
      getParticipants() {
        if (!asked) { asked = true; void loadRuns(); void askBot(); }
        const { writers } = presence.view().here;
        // Use signed names, not the viewer-dependent "Someone" placeholder from recordsView.
        const authors = port.records().threads.flatMap(t => t.comments[0]?.deleted === undefined
          ? t.comments.map(c => ({ user: c.by, name: c.name })) : []);
        const people = mentionParticipants([...writers, ...authors]);
        if (aiAvailable || botReady || writers.some(w => w.user.startsWith("bot:"))) people.push({ user: "bot:ai", name: "AI", handle: "ai" });
        return people;
      },
    });
    field.addEventListener("keydown", fieldKeys(send, escape));
    return container;
  }
  /**
   * Keys in a text field. The page never sees them, but the sheet gets its own (Escape closes, Tab stays inside). In the
   * popover Enter sends and Shift+Enter is a new line; in the sheet, and in the popover on a touch device, Return is a
   * new line and Send or Cmd/Ctrl+Enter sends. A key an input method is using (picking a candidate; 229 is Safari's) is neither.
   */
  const fieldKeys = (send, escape = null) => e => {
    if (picker?.handled(e)) return;
    const sheet = router.isOpen(), composing = e.isComposing || e.keyCode === 229;
    if (sheet && !composing && (e.key === "Escape" || e.key === "Tab")) return;
    e.stopPropagation?.();
    if (composing) return;
    if (e.key === "Enter" && (sheet || isTouch() ? e.metaKey || e.ctrlKey : !e.shiftKey)) { e.preventDefault(); send(); }
    if (e.key === "Escape") escape?.();
  };

  /** Escape on a popover's buttons closes it; its field handles its own keys. */
  const escapeKey = close => e => { if (e.key !== "Escape" || e.defaultPrevented) return; e.preventDefault(); e.stopPropagation?.(); close(); };

  // Is a comment field in use? The page puts its bars away then.
  let replying = false, restTimer = null, fieldTold = false, composeTold = null;
  function replyFocus(on) {
    if (restTimer != null) { C.clear(restTimer); restTimer = null; }
    if (on) { replying = true; tellPage(); return; }
    restTimer = C.set(() => {
      restTimer = null;
      if (pop?.foot?.contains(globalThis.document.activeElement)) return;
      replying = false; tellPage();
    }, FIELD_REST_MS);
  }
  /** Tell the page what it lays itself out by, when that changed. */
  function tellPage() {
    if (composeTold !== S.compose) { composeTold = S.compose; onCompose?.(S.compose, S.compose ? router.currentSheet()?.el : undefined); }
    const inUse = Boolean(S.compose || (replying && pop));
    if (inUse !== fieldTold) { fieldTold = inUse; onField?.(inUse); }
  }

  let pop = null;   // the open thread: { id, at, el, sheet, head, body, foot, readFoot, field, send }, kept while it stays open; `el` is the popover, `sheet` the phone's sheet
  function renderPopover(rv = records()) { renderComments(rv); renderDraftPin(); placeToast(); tellPage(); }
  function renderComments(rv) {
    if (S.compose) return renderCompose();
    const t = S.open && rv.threads.find(x => x.id === S.open);
    if (!t || pop?.id !== t.id) { picker?.destroy(); picker = null; }
    if (!t) { S.open = null; pop = null; replying = false; dropSheet(); unmount(); return; }
    let opened = false;
    if (!pop || pop.id !== t.id) {
      const field = h("textarea.field", { rows: 2, placeholder: "Reply…", "aria-label": "Reply",
        oninput: e => S.drafts.set(t.id, e.currentTarget.value), onfocus: () => replyFocus(true), onblur: () => replyFocus(false) });
      field.value = S.drafts.get(t.id) ?? "";
      const send = () => {
        const text = field.value.trim(), id = newId();
        if (recordOp("reply", { do: "reply", id, thread: t.id, text })) { picker?.close(); field.value = ""; S.drafts.delete(t.id); }
      };
      pop = { id: t.id, at: t, head: h("header", { "data-fk": "heading", tabindex: "-1", role: "group" }), body: h("div.body"), foot: null, field, send: h("button.btn.primary.mp2-comment-send", { onclick: send }, "Send"), readFoot: h("div.reply.hint"), el: null, sheet: null };
      pop.mentions = attachPicker(field, value => S.drafts.set(t.id, value), send, () => openThread(null));
      delete sigs.pop;
      pop.sheet = present(router.openThread, t) ?? null;
      opened = true;
    }
    pop.at = t;
    fillThread(t);
    if (!pop.el) return;                                   // in the sheet, which places itself
    mount(pop.el); place(pop.el, t);
    if (opened && popBack) pop.head.focus?.();             // the list it was chosen from has closed: go on from here
  }
  /** What the open thread shows: its head, its messages, and a reply box or why there is none. */
  function fillThread(t) {
    // Rebuild the head and messages only when what they show changed (a click mid-rebuild is lost).
    if (changed("pop", JSON.stringify([t, S.reactFor, journalRev, port.role, Math.floor(C.now() / 30_000)]))) {
      const changes = t.comments.filter(c => !c.deleted).map(parseChangelog).filter(c => c.changelog);
      if (canRevert() && changes.length) {
        // The @ lookup can predate a new run. Check missing references once per opened thread.
        const refs = JSON.stringify(changes.map(c => c.runId));
        if (pop.checked !== refs) {
          pop.checked = refs;
          void loadRuns(changes.some(c => c.runId && !journal?.has(c.runId)));
        }
      }
      const held = captureFocus([pop.el ?? pop.sheet?.el]);       // a Resolve or reaction button that was just used keeps focus
      pop.head.setAttribute("aria-label", `Comment thread: ${t.resolved ? `resolved by ${t.resolved.name ?? "someone"}` : anchorText(t)}`);
      replace(pop.head,
        t.resolved ? [h("span", {}, "✓"), h("b", {}, `Resolved by ${t.resolved.name ?? "someone"}`)] : h("span.anchor", {}, anchorText(t)),
        h("span.spacer"),
        t.canResolve && (t.resolved || !changes.length) ? h("button.btn", { "data-fk": `thread:${t.id}:resolve`, "aria-disabled": t.statePending ? "true" : null, onclick: () => !t.statePending && recordOp(t.resolved ? "reopen" : "resolve", { do: t.resolved ? "reopen" : "resolve", id: t.id }) }, t.resolved ? "Reopen" : "✓ Resolve") : null,
        pop.el ? h("button.tb", { title: "Close", onclick: () => openThread(null) }, "✕") : null);
      replace(pop.body, t.resolved || t.detached ? h("div.anchor.muted", {}, anchorText(t)) : null, t.comments.map(c => message(t, c)));
      restoreFocus(held);
      pop.foot.hidden = !t.canReply;
      if (!t.canReply) picker?.close();
      pop.readFoot.hidden = t.canReply;
      replace(pop.readFoot, port.role === "viewer" ? "Viewers read comments; they can't reply or react." : "Read-only: you can't reply or react.");
    }
  }

  // The compose box lives from startComment until it is sent or closed; renders only place it. Its text is a draft
  // (S.draft) that the next one opens with, until it is sent or cancelled.
  function openCompose(c) {
    const field = h("textarea.field", { rows: 3, placeholder: "Add a comment…", "aria-label": "Comment",
      oninput: e => { S.draft = e.currentTarget.value; } });
    field.value = S.draft;
    const go = () => {
      if (c.layer) {
        if (c.waiting) return;
        c.waiting = true;
        c.layer.then(() => { c.waiting = false; if (S.compose === c && !destroyed) go(); });
        renderAll();
        return;
      }
      const id = newId(), anchor = c.on ? { stream: c.on.stream, element: c.on.element, ...(c.on.nodeId !== undefined ? { nodeId: c.on.nodeId } : {}), x: c.x, y: c.y, spot: c.spot } : { point: { x: c.x, y: c.y } };
      if (!recordOp("thread", { do: "thread", id, anchor, text: field.value.trim() })) return;
      S.compose = null; S.draft = ""; S.fresh = id;
      if (!stay()) S.open = id;
      renderAll();
    };
    c.field = field;
    c.send = h("button.btn.primary.mp2-comment-send", { onclick: go }, "Comment");
    c.why = h("div.collab-why", { role: "status" });
    picker?.destroy();
    c.mentions = attachPicker(field, value => { S.draft = value; }, go, () => closeCompose());
    S.compose = c; S.open = null; pop = null;
  }
  function closeCompose({ discard = false } = {}) { S.compose = null; if (discard) S.draft = ""; renderAll(); }
  const whyNot = () => whyNotComment?.() ?? (canWrite(port.role, "records") ? "" : port.role === "viewer" ? "Viewers read comments; they can't write them." : "You can't comment here.");
  const mayComment = () => whyNot() === "";
  const withText = (old, text) => (old?.trim() ? `${old}\n${text}` : text);
  const handedBack = new Set();                            // ids of the refused comments and replies whose text is back
  const lost = new Map();                                  // refused comment (thread) id → its anchor: no such thread will ever be
  /** Put text in the new comment's box, for all to see and copy: the open composer, else one at `anchor`, also while sending is off. */
  function backToComposer(text, anchor) {
    S.draft = withText(S.compose ? S.compose.field.value : S.draft, text);
    if (S.compose) { S.compose.field.value = S.draft; return; }
    const { point, stream, element, nodeId, x, y, spot = null } = anchor;
    openCompose(point ? { ...point, on: null, spot: null } : { x, y, on: { stream, element, ...(nodeId ? { nodeId } : {}) }, spot });
    renderAll();
  }
  /**
   * The room refused one of my actions. What was written is never lost: a reply goes back to its thread's box, a new
   * comment to the composer, which opens again at the same spot. The replies to a refused comment go there with it.
   */
  function refused({ op, code, message }) {
    say(`Not saved: ${message || MODERATION_TEXT[code] || code}`);
    if ((op?.do !== "reply" && op?.do !== "thread") || handedBack.has(op.id)) return;
    handedBack.add(op.id);
    if (op.do === "thread") {
      const reply = pop?.id === op.id ? pop.field.value : S.drafts.get(op.id);   // one begun and not sent
      S.drafts.delete(op.id); lost.set(op.id, op.anchor);
      backToComposer(reply?.trim() ? `${op.text}\n${reply}` : op.text, op.anchor);
    } else if (lost.has(op.thread)) backToComposer(op.text, lost.get(op.thread));
    else {
      const text = withText(pop?.id === op.thread ? pop.field.value : S.drafts.get(op.thread), op.text);
      S.drafts.set(op.thread, text);
      if (pop?.id === op.thread) pop.field.value = text;
    }
  }
  function renderCompose() {
    const c = S.compose;
    if (!c.shown) { c.shown = true; present(router.openComposer, c); }
    // The role may change while it is open: Send says why it can't, and the text stays.
    const no = whyNot();
    const says = no || (c.waiting ? "Finding the layer…" : "");
    c.send.disabled = no !== "" || Boolean(c.waiting);
    c.send.setAttribute("title", no);
    if (c.why.textContent !== says) replace(c.why, says);
    if (!c.el) return;                                   // in the sheet, which places itself
    const fresh = c.el.parentNode !== popHost;
    mount(c.el); place(c.el, composeSpot(c), { clear: true });
    if (fresh) c.field.focus?.();
  }

  /** Check, then send one records action through the port. False (and a message) when it would be refused. */
  function recordOp(method, op) {
    const p = recordProblem(port.role, port.me.user, op, port.records().threads)?.message || whyNot();
    if (p) { say(p); return false; }
    const { do: _, on: __, ...fields } = op;
    port[method](method === "thread" || method === "reply" ? fields : { id: op.id, ...(op.emoji ? { emoji: op.emoji } : {}) });
    return true;
  }
  function say(text, success = false) {
    toast.classList.toggle("success", success);
    S.toast = text; toast.hidden = false; replace(toast, text); placeToast();
    if (S.toastTimer) C.clear(S.toastTimer);
    S.toastTimer = C.set(() => { toast.hidden = true; S.toast = null; S.toastTimer = null; }, 4000);
  }

  // ── drawer: header, tabs and the scroller are kept; only the rows are rebuilt, and only when they changed ──
  let readKey = "", readAt = {}, readRev = 0;
  /** @type {import("../../../core/mentions.js").ThreadFilter} */
  let filter = "all";
  // A picker may have seen an earlier signature, a presence name or only the user id.
  const aliases = new Set();
  let indexedRecords = null;
  function syncReader() {
    const key = "plenary.read." + JSON.stringify([port.me.user, board]);
    if (key !== readKey) { aliases.clear(); indexedRecords = null; }
    const size = aliases.size;
    const writerName = presence.nameOf(port.me.user);
    if (writerName) aliases.add(writerName);
    if (indexedRecords !== rvc && rvc) {
      indexedRecords = rvc;
      for (const t of rvc.rv.threads) {
        for (const c of t.comments) if (c.by === port.me.user && c.name) aliases.add(c.name);
      }
    }
    if (aliases.size !== size) readRev++;
    if (key === readKey) return;
    readKey = key; readAt = {}; readRev++;
    try {
      const stored = JSON.parse(prefs?.get(key) ?? "{}");
      if (stored && typeof stored === "object" && !Array.isArray(stored)) readAt = stored;
    } catch {}
  }
  function markRead(threads) {
    syncReader();
    readAt = markAllThreadsRead(readAt, threads, 0);
    readRev++;
    try { prefs?.set(readKey, JSON.stringify(readAt)); } catch {}
  }
  const options = () => ({ me: { ...port.me, aliases }, readAtByThread: readAt });
  syncReader();
  const notifications = createNotificationCenter({
    getNotifications() {
      const result = buildNotifications(records().threads, options());
      for (const item of result.items) item.text = parseChangelog(item).text;
      return result;
    },
    onOpenThread(id) {
      const t = records().threads.find(t => t.id === id);
      if (t) { openThread(id); port.jumpTo?.({ x: t.x, y: t.y }); }
    },
    onMarkAllRead() { markRead(records().threads); renderDrawer(); },
  });
  const pills = h("div.filters"), tools = h("div.comment-tools", {}, pills, notifications.el);
  const toolSlot = h("div.comment-header");
  function changeFilter(next) {
    if (next === "resolved" || next === "all") {
      S.list = next === "resolved" ? "resolved" : "open";
      S.only = null;
      filter = "all";
    } else filter = next;
    renderDrawer();
  }
  const tabNotes = h("button", { onclick: () => showDrawer("notes") }), tabComments = h("button", { onclick: () => showDrawer("comments") });
  const tabOpen = h("button", { onclick: () => { S.list = "open"; S.only = null; renderDrawer(); } }), tabResolved = h("button", { onclick: () => { S.list = "resolved"; S.only = null; renderDrawer(); } });
  const addButton = h("button.btn.primary.collab-add", { type: "button", onclick: () => onAdd?.() }, "Add comment");
  const listTabs = h("div.collab-listtabs", {}, h("span.seg", {}, tabOpen, tabResolved), onAdd ? addButton : null);
  // A cluster's own list (listThreads): only its threads, until "Show all" or a list tab.
  const onlyText = h("span"), onlyBar = h("div.collab-only", { hidden: true }, onlyText, " ", h("button", { onclick: () => { S.only = null; renderDrawer(); } }, "Show all"));
  const scroller = h("div.notes-list");
  /** Rebuild the drawer rows, keeping focus on the control that had it (a row, a jump / edit / delete button). */
  const swapRows = (...kids) => { const held = captureFocus([scroller]); replace(scroller, ...kids); restoreFocus(held); };
  parts.drawer.append(h("header", {}, h("h3", {}, "Annotations"), h("span.seg", {}, tabNotes, tabComments)), toolSlot, listTabs, onlyBar, scroller);
  const label = (el, text, on) => { if (el.textContent !== text) replace(el, text); el.classList.toggle("on", on); };
  // The notes rows are built only while the notes tab shows (C-7); the comments tab's "Notes N" label is a count
  // refreshed on the 1 s tick (the port has no notes-changed signal to key it on).
  let notesTotal = null;
  const countNotes = () => { notesTotal = notesCount(port.notes()); };
  /** @param {ReturnType<typeof recordsView>} [rv] */
  function renderDrawer(rv = records()) {
    syncReader();
    const nv = S.drawer === "notes" ? notesView(port.notes(), { me: port.me, role: port.role, noteAuthor: port.noteAuthor, nameOf, canEdit: typeof port.editNote === "function", canDelete: typeof port.deleteNote === "function" }) : null;
    if (nv) notesTotal = nv.total; else if (notesTotal === null) countNotes();
    label(tabNotes, `Notes ${fmt(notesTotal)}`, S.drawer === "notes"); label(tabComments, `Comments ${fmt(rv.open.length)}`, S.drawer === "comments");
    label(tabOpen, `Open ${rv.open.length}`, S.list === "open"); label(tabResolved, `Resolved ${rv.resolved.length}`, S.list === "resolved");
    if (S.drawer !== "comments") { notifications.close(); tools.remove(); }
    else if (!tools.parentNode) toolSlot.append(tools);
    listTabs.hidden = S.drawer !== "comments";
    const no = whyNot();
    addButton.hidden = !canWrite(port.role, "records"); addButton.disabled = no !== "";
    if (addButton.getAttribute("title") !== no) addButton.setAttribute("title", no);
    const only = S.drawer === "comments" && S.only ? rv.threads.filter(t => S.only.has(t.id)) : null;
    onlyBar.hidden = !only;
    if (only) { const text = `${only.length} ${only.length === 1 ? "thread" : "threads"} here`; if (onlyText.textContent !== text) replace(onlyText, text); }
    if (S.drawer === "notes") {
      sigs.drawerRev = null;     // the comments rows must be rebuilt on the way back
      scroller.setAttribute("role", "list"); scroller.setAttribute("aria-label", "Notes");
      if (!changed("drawer", JSON.stringify(["notes", nv]))) return;
      swapRows(nv.rows.length ? nv.rows.map(n => h("div.note-row", { "data-note": n.id, role: "listitem", "aria-label": `Note: ${n.text}, by ${n.author}`, "data-fk": `note:${n.id}:row`, tabindex: "-1" },
        h("span.sw", { style: { background: safeColor(n.color), width: "10px", height: "10px" } }),
        h("div.txt", {}, h("div", {}, n.text),
          h("div.meta", {}, h("span.author", { style: { color: n.by ? colorOf(n.by) : "var(--muted)" } }, n.author), n.kind === "highlight" ? h("span", {}, "highlight") : null),
          h("div.acts", {},
            port.jumpTo ? h("button", { "data-fk": `note:${n.id}:jump`, onclick: () => port.jumpTo(n.at) }, "jump to") : null,
            n.canEdit ? h("button", { "data-fk": `note:${n.id}:edit`, onclick: () => port.editNote(n.id) }, "edit") : null,
            n.canDelete ? h("button", { "data-fk": `note:${n.id}:delete`, onclick: () => port.deleteNote(n.id) }, "delete") : null,
            n.locked ? h("span.lock", {}, `🔒 ${n.author}'s`) : null)))) : h("div.hint", {}, "No notes yet."),
        nv.more ? h("div.hint", {}, `${fmt(nv.more)} more`) : null);
    } else {
      const base = only ?? (S.list === "open" ? rv.open : rv.resolved);
      const which = filter + ":" + (only ? `only:${[...S.only].join(",")}` : S.list);
      // Keyed on what the rows show, so a reaction or a here doesn't rebuild every row; built only when the
      // records view changed (rvRev), else the last key stands.
      scroller.setAttribute("role", "group"); scroller.setAttribute("aria-label", "Comments");
      if (sigs.drawerRev === `${which}|${S.open}|${rvRev}|${readRev}`) return;
      sigs.drawerRev = `${which}|${S.open}|${rvRev}|${readRev}`;
      if (changed("notifications", rvRev + ":" + readRev)) notifications.refresh();
      const active = !only && filter === "all" && S.list === "resolved" ? "resolved" : filter;
      if (changed("filters", active)) {
        const held = captureFocus([pills]);
        replace(pills, renderThreadFilterPills({ active, onChange: changeFilter }));
        restoreFocus(held);
      }
      const list = filterCommentThreads(base, { ...options(), filter });
      if (!changed("drawer", JSON.stringify(["comments", which, S.open, list.map(t => [t.id, t.name, t.count, t.pending, t.detached, t.point, t.label, t.comments.find(c => !c.deleted)?.text])]))) return;
      swapRows(list.length ? list.map(t => {
        const first = t.comments.find(c => !c.deleted);
        // Where it is now: a thread that only moved doesn't rebuild its row.
        const go = () => { openThread(t.id); const { x, y } = records().threads.find(n => n.id === t.id) ?? t; port.jumpTo?.({ x, y }); };
        return h(`div.note-row.thread-row${t.resolved ? ".done" : ""}${S.open === t.id ? ".on" : ""}`, { "data-thread": t.id, "data-fk": `thread:${t.id}`, role: "button", tabindex: "0",
          onclick: go, onkeydown: e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } } },
          av(t.by, t.name), h("div.txt", {}, h("div", {}, withMentions(parseChangelog(first ?? {}).text)),
            h("div.meta", {}, h("span", {}, t.name ?? "Someone"), h("span.on-what", { title: anchorText(t) }, anchorText(t))),
            h("div.acts", {}, h("span", {}, `${t.count} ${t.count === 1 ? "message" : "messages"}`), t.resolved ? h("span", {}, "✓ resolved") : null, t.pending ? h("span.sending", {}, "sending…") : null)));
      }) : h("div.hint", {}, S.list === "open" ? (rv.canWrite ? "No open comments. Pick the comment tool, or right-click the board." : "No open comments.") : "Nothing resolved yet."));
    }
  }

  // ── overlay paint ──
  let painting = false, destroyed = false;
  function syncPreviews() {
    const raw = [];
    if (live()) {
      for (const stream of ["board", "notes"]) {
        for (const p of port.previews(stream)) {
          if (stream === "notes" && hiddenMarkup() && p.el.customData?.markup === true) continue;
          if (presence.shows(p.user)) raw.push({ ...p, stream, name: nameOf(p.user) ?? "Someone" });
        }
      }
    }
    return presence.setPreviews(raw);
  }
  function draw(ctx) {
    syncPreviews();
    presence.step(undefined, { scale: scaleOf(view) });
    const pv = presence.view();
    const hidden = hiddenMarkup();
    const element = (stream, id) => stream === "notes" && hidden && !hidden.shows(hidden.getAny(id)) ? null : port.element(stream, id);
    return drawPresence(ctx, pv, view, { element, previews: pv.previews, colorFor: colorOf, theme: S.theme });
  }
  function paint() {
    if (destroyed || !canvasOverlay || painting) return;
    painting = true;
    raf(() => {
      painting = false;
      if (destroyed) return;
      const w = canvasOverlay.clientWidth, hh = canvasOverlay.clientHeight;
      const dpr = cappedDpr(w, hh, globalThis.devicePixelRatio || 1);
      if (canvasOverlay.width !== Math.round(w * dpr) || canvasOverlay.height !== Math.round(hh * dpr)) { canvasOverlay.width = Math.round(w * dpr); canvasOverlay.height = Math.round(hh * dpr); }
      const ctx = canvasOverlay.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, hh);
      const active = draw(ctx);
      if (floatEls.size > 0 || active) renderFloats();
      if (active) paint();
    });
  }

  function renderAll() {
    const rv = records();
    renderAvatars(); renderEmotes(); renderPins(rv); renderPopover(rv); renderDrawer(rv); renderFloats(); paint();
  }
  function openThread(id) {
    const chosenAgain = Boolean(id && pop?.el && pop.id === id) && uncover();   // its popover is up: present() won't run
    if (id) markRead(records().threads.filter(t => t.id === id));
    S.open = id; S.compose = null; S.reactFor = null; renderAll();
    if (chosenAgain) pop?.head.focus?.();
  }
  function showDrawer(which) { if (which === "notes" || which === "comments") S.drawer = which; renderDrawer(); }
  /** List these threads (a cluster zoom can't split) in the comments drawer, and ask the host to show it. */
  function listThreads(ids) { filter = "all"; S.only = new Set(ids); S.drawer = "comments"; renderDrawer(); onList?.("comments"); }

  // ── port events ──
  const offs = [
    // Presence is live only: anything arriving while not live is stale (rule 11 drops it server-side too).
    port.onPresence(batch => { if (!live()) return; presence.ingest(batch); if (batch.some?.(m => m.k === "emote")) renderFloats(); paint(); }),
    port.onLeave((u, c) => { presence.leave(u, c); paint(); }),
    port.onHere(msg => { presence.here(msg); picker?.refreshCandidates(); renderAvatars(); renderDrawer(); paint(); }),
    port.onEmotes(msg => { presence.emotes(msg); renderEmotes(); }),
    port.onRecords(() => { recEvents++; const rv = records(); renderPins(rv); renderPopover(rv); renderDrawer(rv); }),
    port.onRefused(refused),
    port.onStatus((status, role) => {
      statusRev++;
      presence.setRole(role ?? port.role);
      if (status !== "live") { presence.clear(); outbox.reset(); S.picker = false; } else outbox.resume();
      renderAll();
    }),
  ];
  // A slow tick: counts and floaters age out, silent peers expire.
  let tickTimer = null;
  const tick = () => {
    tickTimer = C.set(tick, 1000);
    const pruned = presence.prune();
    const previewsChanged = syncPreviews();
    renderEmotes(); renderFloats();
    if (pruned || previewsChanged || presence.needsFrame) paint();
    if (S.drawer !== "notes") { const before = notesTotal; countNotes(); if (before !== notesTotal) label(tabNotes, `Notes ${fmt(notesTotal)}`, false); }
  };
  tick();
  renderAll();

  return {
    parts, layer, presence, outbox,
    setPinsInert(value) { pins.inert = value; },
    records,
    pointer: w => outbox.cursor(w.x, w.y),
    selection: (stream, ids) => outbox.select(stream, ids),
    laser: w => outbox.laser(w.x, w.y),
    emote: sendEmote,
    /** Start a comment at a world point, or on an element (`on` = { stream, element, nodeId? }): opens the compose box.
     *  On an element the pin takes the spot under the point, and keeps it as the element moves, resizes and turns.
     *  `layer`: which layer of that element is under the point, when that isn't known yet. The box opens at once, and a
     *  comment sent before the answer waits for it. */
    startComment(world, on = null, { layer = null } = {}) {
      if (!mayComment()) { say(whyNot()); return false; }
      const c = anchorAt(world, on);
      openCompose(c);
      if (layer) {
        c.layer = layer.then(
          found => { if (found) Object.assign(c, anchorAt(found.world, { ...on, nodeId: found.nodeId })); },
          () => { if (S.compose === c) say("Couldn't read this artboard's layers. The comment goes on the artboard."); },
        ).then(() => { c.layer = null; if (S.compose === c && !destroyed) renderAll(); });
      }
      renderAll(); return true;
    },
    openThread, showDrawer,
    dismiss() {
      if (S.compose) closeCompose(); else if (S.open) openThread(null); else return false;
      return true;
    },
    closeSheet() { if (!router.isOpen()) return false; router.currentSheet().close("back"); return true; },
    setBottomInset(value) {
      const inset = Number.isFinite(value) ? Math.max(0, value) : 0;
      if (inset === bottomInset) return;
      bottomInset = inset;
      popHost.style.setProperty("bottom", `${inset}px`);
      renderPopover();
    },
    layout({ board = true } = {}) {
      const rv = records({ reanchor: board }); renderPins(rv); renderPopover(rv);
      if (changed("renamed", rv.renamed)) renderDrawer(rv);   // a move alone leaves the list as it was
      paint();
    },
    draw,
    setTheme(t) { S.theme = t === "dark" ? "dark" : "light"; paint(); },
    /** Bumps on every onStatus: collabFrame retries a refused selection when it moves. */
    get statusRev() { return statusRev; },
    get state() { return { open: S.open, compose: S.compose && { x: S.compose.x, y: S.compose.y, on: S.compose.on }, drawer: S.drawer, list: S.list, picker: S.picker, toast: S.toast }; },
    /** Unmount: unsubscribe, stop timers, remove the layer, and release the port (port.destroy, when it has one). */
    destroy() { destroyed = true; picker?.destroy(); notifications.destroy(); if (restTimer != null) C.clear(restTimer); dropSheet(); sizes?.disconnect?.(); for (const off of offs) off?.(); outbox.close(); if (tickTimer) C.clear(tickTimer); if (S.toastTimer) C.clear(S.toastTimer); if (coolTimer != null) C.clear(coolTimer); layer.remove(); port.destroy?.(); },
  };
}
