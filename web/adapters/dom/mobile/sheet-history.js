// @ts-check
// One browser-history entry for whichever bottom sheet is open (the page's #sheet or the comment sheet), so Back
// closes the sheet and stays on the board. Part of the dom adapter group.
//
//   open(name)   a sheet opened. An entry that is already there is taken over (one sheet giving way to another).
//   close()      it closed, by anything but Back. The entry is removed at the end of the task, or by `settle()`: a
//                sheet that opens in the same task keeps it. (history.back() is asynchronous: removing it at once and
//                pushing another would take the new one away.)
//   settle()     remove the entry now if no sheet is open.
//   popped()     call on popstate. True when it was the person's Back and a sheet has to close.

/** @param {() => any} [getHistory] */
export function createSheetHistory(getHistory = () => globalThis.history) {
  /** @type {string | null} the open sheet */
  let current = null;
  let pushed = false;    // our entry is on the stack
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
    if (current !== null || !pushed) return;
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
      queueMicrotask(settle);
    },
    settle,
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
