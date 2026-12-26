// @ts-check
// One browser-history entry for whichever bottom sheet is open (the page's #sheet or the comment sheet), so Back
// closes the sheet and stays on the board. Part of the dom adapter group.
//
//   open(name)     a sheet opened. An entry that is already there is taken over.
//   close()        it closed, by anything but Back. history.back() is called before this returns, never later: a
//                  back() that comes after location.assign() cancels that navigation, so whatever closes a sheet and
//                  then leaves the page (Sign out, a link) must find the call already made.
//   handover(fn)   run fn, in which one sheet closes and another may open: that one takes over the entry. If none
//                  did, the entry is removed as fn ends. fn must not leave the page.
//   popped()       call on popstate. True when it was the person's Back and a sheet has to close.
//
// back() lands later. A sheet that opens before it has (without a handover) gets its entry from popped().

/** @param {() => any} [getHistory] */
export function createSheetHistory(getHistory = () => globalThis.history) {
  /** @type {string | null} the open sheet */
  let current = null;
  let pushed = false;    // our entry is on the stack
  let handing = 0;       // handovers under way
  let leaving = false;   // our own back() is on its way; its popstate has not come yet

  /** The browser's history, or null where there is none. */
  const hist = () => {
    const x = getHistory();
    return x && typeof x.pushState === "function" ? x : null;
  };
  const onOurEntry = () => Boolean(hist()?.state?.plenarySheet);

  function put() {
    const x = hist();
    if (!x || current === null) return;
    const state = { plenarySheet: current };
    try {
      if (pushed) x.replaceState?.(state, "");
      else { x.pushState(state, ""); pushed = true; }
    } catch { /* refused (a sandboxed frame, or too many calls): the sheet still works, only Back does not close it */ }
  }

  function settle() {
    if (handing || current !== null || !pushed) return;
    pushed = false;
    if (!onOurEntry()) return;
    leaving = true;
    try { hist().back(); } catch { leaving = false; }
  }

  return {
    /** @param {string} name */
    open(name) {
      current = name;
      if (leaving && onOurEntry()) return;   // popped() puts it there once the old one is gone
      leaving = false;
      put();
    },
    close() {
      if (current === null) return;
      current = null;
      settle();
    },
    /** @template T @param {() => T} fn @returns {T} */
    handover(fn) {
      handing++;
      try { return fn(); } finally { handing--; settle(); }
    },
    popped() {
      if (leaving) { leaving = false; put(); return false; }
      if (!pushed) return false;
      pushed = false;
      const had = current !== null;
      current = null;
      return had;
    },
  };
}
