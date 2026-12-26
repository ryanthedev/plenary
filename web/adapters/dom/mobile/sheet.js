// @ts-check
// Standardized 2-detent mobile bottom sheets ("half" / "full") + phone comment sheet router.
// Part of the dom adapter group:
// - Grabber drag to resize between "half" and "full" detents or swipe down to dismiss
// - Keyboard-safe sticky footer that tracks visualViewport height/offset
// - Focus capture, Tab/Shift+Tab trapping, Escape/backdrop dismissal, and focus restoration via ../a11y.js
// - Helper to route phone (portrait and landscape) comment thread views & composers into a Full Sheet.

import { h, replace } from "../dom.js";
import { icon } from "../icons.js";
import { createFocusTrap } from "../a11y.js";

export const MOBILE_BREAKPOINT_PX = 640;
export const SHEET_DETENTS = Object.freeze({ half: 0.5, full: 0.94 });
const DRAG_SNAP_PX = 56;
const DRAG_DISMISS_PX = 96;
/** A pointer that moved less than this tapped the grabber; one that moved more dragged it, and the click after it is not a tap. */
const TAP_SLOP_PX = 4;
/** The click a drag ends in comes right behind its pointerup; a later one is the person's own. */
const DRAG_CLICK_MS = 300;
/** A keyboard covers at least this much; less is the browser's own bars. */
const KEYBOARD_MIN_PX = 80;
/** With less than this visible the sheet is only its header, one row to write in, and what is left of the thread. */
const SHORT_VISIBLE_PX = 260;

let sheetSeq = 0;

/**
 * @typedef {"half" | "full"} SheetDetent
 */

/**
 * Return true when the active viewport is narrow mobile (`< 640px`).
 * @param {any} [win]
 * @returns {boolean}
 */
export function isMobileViewport(win = globalThis.window ?? globalThis) {
  if (typeof win?.matchMedia === "function") {
    try {
      const m = win.matchMedia(`(max-width: ${MOBILE_BREAKPOINT_PX - 1}px)`);
      if (m && typeof m.matches === "boolean") return m.matches;
    } catch {
      // fall through to innerWidth check
    }
  }
  if (typeof win?.innerWidth === "number") return win.innerWidth < MOBILE_BREAKPOINT_PX;
  return false;
}

/** A phone on its side: the side-rail layout's own media query (web/style.css, "phone landscape side-rail layout"). */
export const PHONE_LANDSCAPE_QUERY = "(orientation: landscape) and (max-height: 520px) and (max-width: 1023px)";

/**
 * Return true on a phone in either orientation: `<= 640px` wide (style.css's phone breakpoint), or the landscape side-rail layout.
 * @param {any} [win]
 * @returns {boolean}
 */
export function isPhoneViewport(win = globalThis.window ?? globalThis) {
  if (isMobileViewport(win)) return true;
  if (typeof win?.matchMedia !== "function") return false;
  return Boolean(win.matchMedia(`(max-width: ${MOBILE_BREAKPOINT_PX}px)`)?.matches || win.matchMedia(PHONE_LANDSCAPE_QUERY)?.matches);
}

/**
 * Create a standardized 2-detent bottom sheet (`half` / `full`).
 *
 * @param {{
 *   host: HTMLElement,
 *   title: string,
 *   subtitle?: string | null,
 *   kind?: string,
 *   initialDetent?: SheetDetent,
 *   allowDetents?: SheetDetent[],
 *   body?: any,
 *   footer?: any,
 *   onClose?: (info: { reason: string }) => void,
 *   onDetentChange?: (detent: SheetDetent) => void,
 *   returnFocusTo?: any,
 *   doc?: Document | null,
 *   win?: any,
 *   id?: string,
 *   compact?: boolean,
 * }} opts `compact`: as tall as its content, at one height (what is behind it stays in sight); dragging down closes it.
 */
export function createBottomSheet({
  host,
  title,
  subtitle = null,
  kind = "sheet",
  initialDetent = "half",
  allowDetents = ["half", "full"],
  body = null,
  footer = null,
  onClose = null,
  onDetentChange = null,
  returnFocusTo = undefined,
  doc = globalThis.document ?? null,
  win = globalThis.window ?? globalThis,
  id = `mp2-sheet-${++sheetSeq}`,
  compact = false,
}) {
  const allowed = compact ? /** @type {SheetDetent[]} */ (["half"]) : allowDetents.length ? [...new Set(allowDetents)] : /** @type {SheetDetent[]} */ (["half", "full"]);
  /** @type {SheetDetent} */
  let detent = allowed.includes(initialDetent) ? initialDetent : allowed[0];
  let opened = false;
  let destroyed = false;
  /** @type {ReturnType<typeof createFocusTrap> | null} */
  let trap = null;
  /** @type {{ pointerId: number, startY: number, lastY: number, moved: boolean } | null} */
  let drag = null;
  /** @type {{ at: number } | null} when the last drag ended, until its click has come */
  let dragged = null;

  const titleId = `${id}-title`;
  const titleEl = h("h2.mp2-sheet-title", { id: titleId }, title);
  const subtitleEl = h("p.mp2-sheet-subtitle", { hidden: !subtitle }, subtitle ?? "");

  const grabber = h("button.mp2-sheet-grabber", {
    type: "button",
    "aria-label": detent === "full" ? "Collapse sheet to half height" : "Expand sheet to full height",
    "aria-expanded": String(detent === "full"),
    "data-sheet-grabber": "",
    onclick: e => {
      const after = dragged;
      dragged = null;
      if (after && !(e.timeStamp - after.at > DRAG_CLICK_MS)) return;
      if (allowed.length < 2) return;
      setDetent(detent === "full" ? "half" : "full");
    },
    onpointerdown: e => {
      if (e.button && e.button !== 0) return;
      dragged = null;
      drag = {
        moved: false,
        pointerId: typeof e.pointerId === "number" ? e.pointerId : 0,
        startY: typeof e.clientY === "number" ? e.clientY : 0,
        lastY: typeof e.clientY === "number" ? e.clientY : 0,
      };
      grabber.setPointerCapture?.(drag.pointerId);
      el.classList.add("dragging");
    },
    onpointermove: e => {
      if (!drag) return;
      const pid = typeof e.pointerId === "number" ? e.pointerId : 0;
      if (pid !== drag.pointerId) return;
      drag.lastY = typeof e.clientY === "number" ? e.clientY : drag.lastY;
      const dy = drag.lastY - drag.startY;
      if (Math.abs(dy) > TAP_SLOP_PX) drag.moved = true;
      el.style.setProperty("--sheet-drag-y", `${Math.max(-80, dy)}px`);
    },
    onpointerup: e => finishDrag(e),
    onpointercancel: () => cancelDrag(),
  }, h("span.mp2-sheet-grabber-pill", { "aria-hidden": "true" }));
  if (compact) { grabber.setAttribute("aria-hidden", "true"); grabber.setAttribute("tabindex", "-1"); }   // only a drag does anything; the close button is beside it

  const closeBtn = h("button.mp2-sheet-close", {
    type: "button",
    "aria-label": `Close ${title}`,
    "data-sheet-close": "",
    onclick: () => close("close-button"),
  }, icon("close", { size: 18 }));

  const headerEl = h("div.mp2-sheet-header", {},
    h("div.mp2-sheet-heading", {}, titleEl, subtitleEl),
    closeBtn);

  const bodyEl = h("div.mp2-sheet-body", {}, body);
  const footerEl = h("div.mp2-sheet-footer", { hidden: footer == null }, footer);

  const backdrop = h("div.mp2-sheet-backdrop", {
    hidden: true,
    "aria-hidden": "true",
    "data-sheet-backdrop": kind,
    onclick: () => close("backdrop"),
  });

  const el = h("div.mp2-sheet", {
    id,
    hidden: true,
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": titleId,
    "data-sheet-kind": kind,
    "data-detent": detent,
    tabindex: "-1",
  }, grabber, headerEl, bodyEl, footerEl);
  if (compact) { el.classList.add("compact"); backdrop.classList.add("compact"); }

  function cancelDrag() {
    if (!drag) return;
    drag = null;
    el.classList.remove("dragging");
    el.style.setProperty("--sheet-drag-y", "0px");
  }

  function finishDrag(e) {
    if (!drag) return;
    const pid = typeof e?.pointerId === "number" ? e.pointerId : drag.pointerId;
    if (pid !== drag.pointerId) return;
    const endY = typeof e?.clientY === "number" ? e.clientY : drag.lastY;
    const dy = endY - drag.startY;
    if (drag.moved || Math.abs(dy) > TAP_SLOP_PX) dragged = { at: e?.timeStamp };
    cancelDrag();

    if (dy <= -DRAG_SNAP_PX && allowed.includes("full")) {
      setDetent("full");
    } else if (dy >= DRAG_DISMISS_PX && (detent === "half" || !allowed.includes("half"))) {
      close("drag");
    } else if (dy >= DRAG_SNAP_PX && detent === "full" && allowed.includes("half")) {
      setDetent("half");
    }
  }

  function syncKeyboardInset() {
    const vv = win?.visualViewport;
    if (!vv || typeof vv.height !== "number") {
      el.style.setProperty("--kb-inset", "0px");
      return;
    }
    const layoutH = typeof win?.innerHeight === "number" && win.innerHeight > 0 ? win.innerHeight : vv.height;
    const offsetTop = typeof vv.offsetTop === "number" ? vv.offsetTop : 0;
    const inset = Math.max(0, Math.round(layoutH - vv.height - offsetTop));
    el.style.setProperty("--kb-inset", `${inset}px`);
    // What is visible above the keyboard: the sheet never grows past it, so its header stays on screen.
    // The keyboard is open when it covers the page, also while iOS has scrolled the visible part down (then the inset is
    // small or 0). Pinch zoom makes the visible part smaller too, so that is taken out.
    const covered = layoutH - vv.height * (typeof vv.scale === "number" && vv.scale > 0 ? vv.scale : 1);
    el.style.setProperty("--sheet-visible-h", `${Math.round(vv.height)}px`);
    el.classList.toggle("kb-open", covered > KEYBOARD_MIN_PX);
    el.classList.toggle("short", vv.height < SHORT_VISIBLE_PX);
  }

  function attachViewportListener() {
    const vv = win?.visualViewport;
    if (!vv || typeof vv.addEventListener !== "function") return;
    vv.addEventListener("resize", syncKeyboardInset);
    vv.addEventListener("scroll", syncKeyboardInset);
    syncKeyboardInset();
  }

  function detachViewportListener() {
    const vv = win?.visualViewport;
    if (!vv || typeof vv.removeEventListener !== "function") return;
    vv.removeEventListener("resize", syncKeyboardInset);
    vv.removeEventListener("scroll", syncKeyboardInset);
  }

  /** @param {SheetDetent} next */
  function setDetent(next) {
    if (!allowed.includes(next)) return detent;
    if (detent === next) return detent;
    detent = next;
    el.setAttribute("data-detent", detent);
    el.style.setProperty("--sheet-height", `${Math.round(SHEET_DETENTS[detent] * 100)}dvh`);
    grabber.setAttribute("aria-expanded", String(detent === "full"));
    grabber.setAttribute("aria-label", detent === "full" ? "Collapse sheet to half height" : "Expand sheet to full height");
    onDetentChange?.(detent);
    return detent;
  }

  /** @param {{ detent?: SheetDetent, returnFocusTo?: any, initialFocus?: any }} [openOpts] */
  function open(openOpts = {}) {
    if (destroyed) return;
    if (openOpts.detent && allowed.includes(openOpts.detent)) {
      detent = openOpts.detent;
    }
    el.setAttribute("data-detent", detent);
    el.style.setProperty("--sheet-height", `${Math.round(SHEET_DETENTS[detent] * 100)}dvh`);
    grabber.setAttribute("aria-expanded", String(detent === "full"));
    grabber.setAttribute("aria-label", detent === "full" ? "Collapse sheet to half height" : "Expand sheet to full height");

    if (backdrop.parentNode !== host) host.append(backdrop);
    if (el.parentNode !== host) host.append(el);
    backdrop.hidden = false;
    el.hidden = false;
    opened = true;
    attachViewportListener();

    trap?.deactivate({ restoreFocus: false });
    trap = createFocusTrap(el, {
      doc,
      returnFocusTo: openOpts.returnFocusTo !== undefined ? openOpts.returnFocusTo : returnFocusTo,
      initialFocus: openOpts.initialFocus ?? null,
      onEscape: () => close("escape"),
    });
    trap.activate();
  }

  /** @param {string} [reason] */
  function close(reason = "programmatic") {
    if (!opened) return;
    opened = false;
    cancelDrag();
    detachViewportListener();
    backdrop.hidden = true;
    el.hidden = true;
    const activeTrap = trap;
    trap = null;
    activeTrap?.deactivate({ restoreFocus: true });
    onClose?.({ reason });
  }

  function destroy() {
    if (destroyed) return;
    close("destroy");
    destroyed = true;
    backdrop.remove();
    el.remove();
  }

  return {
    open,
    close,
    destroy,
    setDetent,
    getDetent: () => detent,
    isOpen: () => opened,
    setTitle(nextTitle, nextSubtitle = undefined) {
      titleEl.textContent = nextTitle;
      closeBtn.setAttribute("aria-label", `Close ${nextTitle}`);
      if (nextSubtitle !== undefined) {
        subtitleEl.textContent = nextSubtitle ?? "";
        subtitleEl.hidden = !nextSubtitle;
      }
    },
    setBody(...nodes) {
      replace(bodyEl, ...nodes);
    },
    setFooter(...nodes) {
      const flat = nodes.flat(Infinity).filter(n => n != null && n !== false);
      footerEl.hidden = flat.length === 0;
      replace(footerEl, ...flat);
    },
    el,
    backdrop,
    grabber,
    closeBtn,
    bodyEl,
    footerEl,
  };
}

/**
 * What a renderer hands the router. `initialFocus`: the control that takes focus when the sheet opens (default: its
 * first one); `closeLabel`: the close button's name when "Close <title>" is not what it does; `compact`: a sheet only as
 * tall as its content.
 * @typedef {{ title?: string, subtitle?: string | null, body: any, footer?: any, initialFocus?: any, closeLabel?: string, compact?: boolean }} CommentSheetView
 */

/**
 * Route phone comment thread views & composers into a standardized Full Sheet (`data-detent="full"`),
 * with the reply/new-comment composer pinned in the keyboard-safe footer.
 * On larger viewports, delegates directly to the desktop handlers. Opening either closes the sheet already open.
 * `onClose` fires when the person closed the sheet (button, backdrop, Escape, drag), never for the caller's `close()`.
 *
 * @param {{
 *   host: HTMLElement,
 *   isMobile?: () => boolean,
 *   openDesktopThread?: (thread: any, opts?: any) => any,
 *   openDesktopComposer?: (anchor: any, opts?: any) => any,
 *   renderThread?: (thread: any, ctx: { close: () => void }) => CommentSheetView,
 *   renderComposer?: (anchor: any, ctx: { close: () => void }) => CommentSheetView,
 *   onClose?: (info: { reason: string, kind: "comment-thread" | "comment-composer" }) => void,
 *   doc?: Document | null,
 *   win?: any,
 * }} opts
 */
export function createMobileCommentSheetRouter({
  host,
  isMobile = () => isPhoneViewport(win),
  openDesktopThread = () => null,
  openDesktopComposer = () => null,
  renderThread = null,
  renderComposer = null,
  onClose = null,
  doc = globalThis.document ?? null,
  win = globalThis.window ?? globalThis,
}) {
  /** @type {ReturnType<typeof createBottomSheet> | null} */
  let activeSheet = null;
  /** @type {"comment-thread" | "comment-composer" | null} */
  let activeKind = null;

  function close() {
    if (!activeSheet) return;
    const s = activeSheet;
    activeSheet = null;
    activeKind = null;
    s.destroy();
  }

  function defaultThreadView(thread) {
    const msgs = Array.isArray(thread?.messages) ? thread.messages : [];
    const list = h("div.mp2-comment-messages", { role: "list", "aria-label": "Comment messages" },
      msgs.map(m => h("article.mp2-comment-msg", { role: "listitem" },
        h("div.mp2-comment-meta", {}, h("strong", {}, m.author ?? m.user ?? "Someone")),
        h("p.mp2-comment-text", {}, m.text ?? m.body ?? ""))));
    const input = h("textarea.mp2-comment-input", {
      rows: 2,
      "aria-label": "Reply to comment thread",
      placeholder: "Write a reply…",
      style: { fontSize: "16px" },
    });
    const sendBtn = h("button.btn.primary.mp2-comment-send", {
      type: "button",
      "aria-label": "Send reply",
    }, "Reply");
    return {
      title: thread?.title ?? "Comment thread",
      subtitle: `${msgs.length} ${msgs.length === 1 ? "message" : "messages"}`,
      body: list,
      footer: h("div.mp2-comment-composer", {}, input, sendBtn),
    };
  }

  function defaultComposerView(anchor) {
    const input = h("textarea.mp2-comment-input", {
      rows: 3,
      "aria-label": "New comment",
      placeholder: "Add a comment…",
      style: { fontSize: "16px" },
    });
    const postBtn = h("button.btn.primary.mp2-comment-send", {
      type: "button",
      "aria-label": "Post comment",
    }, "Post");
    return {
      title: "New comment",
      subtitle: anchor?.label ?? null,
      body: h("div.mp2-comment-anchor-note", {}, anchor?.label ? `Anchored to ${anchor.label}` : "Anchored on board"),
      footer: h("div.mp2-comment-composer", {}, input, postBtn),
    };
  }

  /**
   * @param {"comment-thread" | "comment-composer"} kind
   * @param {CommentSheetView} view
   * @param {{ returnFocusTo?: any }} opts
   */
  function present(kind, view, opts) {
    const sheet = createBottomSheet({
      host,
      title: view.title ?? (kind === "comment-thread" ? "Comment thread" : "New comment"),
      subtitle: view.subtitle ?? null,
      kind,
      initialDetent: "full",
      allowDetents: ["half", "full"],
      body: view.body,
      footer: view.footer ?? null,
      compact: view.compact === true,
      doc,
      win,
      onClose: info => {
        if (activeSheet === sheet) {
          activeSheet = null;
          activeKind = null;
        }
        if (info.reason !== "destroy") {
          sheet.destroy();
          onClose?.({ reason: info.reason, kind });
        }
      },
    });
    if (view.closeLabel) sheet.closeBtn.setAttribute("aria-label", view.closeLabel);
    activeSheet = sheet;
    activeKind = kind;
    sheet.open({ detent: view.compact ? "half" : "full", returnFocusTo: opts.returnFocusTo, initialFocus: view.initialFocus ?? null });
    return sheet;
  }

  /**
   * @param {any} thread
   * @param {{ returnFocusTo?: any }} [opts]
   */
  function openThread(thread, opts = {}) {
    close();
    if (!isMobile()) return openDesktopThread(thread, opts);
    return present("comment-thread", renderThread ? renderThread(thread, { close }) : defaultThreadView(thread), opts);
  }

  /**
   * @param {any} anchor
   * @param {{ returnFocusTo?: any }} [opts]
   */
  function openComposer(anchor, opts = {}) {
    close();
    if (!isMobile()) return openDesktopComposer(anchor, opts);
    return present("comment-composer", renderComposer ? renderComposer(anchor, { close }) : defaultComposerView(anchor), opts);
  }

  return {
    openThread,
    openComposer,
    close,
    isOpen: () => Boolean(activeSheet?.isOpen()),
    currentSheet: () => activeSheet,
    currentKind: () => activeKind,
  };
}
