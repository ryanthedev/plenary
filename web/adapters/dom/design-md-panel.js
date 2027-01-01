// @ts-check
/**
 * @module web/adapters/dom/design-md-panel
 * The dock's DESIGN.md tab: a markdown editor whose text is saved with the board's tokens, under their shared
 * 16,384-byte limit.
 */

import { h } from "./dom.js";
import { TOKENS_MAX_BYTES, mergeTokensObject, tokensPayloadBytes } from "./tokens-panel.js";

/**
 * Create the DESIGN.md tab. Its reads, writes and conflicts go through the Tokens tab's (`tokens-panel.js`).
 * @param {{
 *   session: any,
 *   changed: () => void,
 *   tokens: Pick<ReturnType<typeof import("./tokens-panel.js").createTokensPanel>, "currentTokens" | "commitTokens" | "hasConflict" | "renderConflictBanner">,
 * }} deps
 */
export function createDesignMdPanel({ session, changed, tokens: { currentTokens, commitTokens, hasConflict, renderConflictBanner } }) {
  /** @type {string | null} */
  let designMdDraft = null;
  let lastCommittedDesignMd = null;
  let designMdError = "";

  function render() {
    const existing = currentTokens();
    const committed = typeof existing.designMd === "string" ? existing.designMd : "";
    const conflict = hasConflict();
    if (designMdDraft === null || (!conflict && committed !== lastCommittedDesignMd && designMdDraft === lastCommittedDesignMd)) {
      designMdDraft = committed;
    }
    lastCommittedDesignMd = committed;

    const merged = mergeTokensObject(existing, { designMd: designMdDraft });
    const bytes = tokensPayloadBytes(merged);
    const over = bytes > TOKENS_MAX_BYTES;
    const overBy = Math.max(0, bytes - TOKENS_MAX_BYTES);
    const dirty = designMdDraft !== committed;

    const save = () => {
      const latestMerged = mergeTokensObject(currentTokens(), { designMd: designMdDraft ?? "" });
      const latestBytes = tokensPayloadBytes(latestMerged);
      if (latestBytes > TOKENS_MAX_BYTES) {
        designMdError = `Over 16,384-byte limit by ${latestBytes - TOKENS_MAX_BYTES} bytes`;
        changed();
        return;
      }
      const err = commitTokens(latestMerged);
      if (err) {
        designMdError = err;
        changed();
        return;
      }
      designMdError = "";
      changed();
    };

    const counterEl = h("span.design-md-counter" + (over ? ".over" : ""), {
      "data-design-md-bytes": String(bytes),
      "aria-live": "polite",
    }, over ? `${bytes} / ${TOKENS_MAX_BYTES} bytes (over by ${overBy})` : `${bytes} / ${TOKENS_MAX_BYTES} bytes`);

    const saveBtn = h("button.btn.primary.design-md-save", {
      type: "button",
      disabled: over || !dirty || !session.canWriteStream("board"),
      "data-design-md-save": "1",
      onclick: save,
    }, "Save");

    return h("div.dock-design-md", { "data-design-md-panel": "1" },
      renderConflictBanner(),
      h("textarea.field.design-md-editor", {
        value: designMdDraft,
        placeholder: "# DESIGN.md\nDocument design tokens, spacing rules, and component guidelines for agents & collaborators…",
        "aria-label": "DESIGN.md markdown editor",
        "data-design-md-input": "1",
        "data-focus-key": "design-md",
        oninput: e => {
          designMdDraft = e.target.value;
          const nextBytes = tokensPayloadBytes(mergeTokensObject(currentTokens(), { designMd: designMdDraft }));
          const nextOver = nextBytes > TOKENS_MAX_BYTES;
          const nextOverBy = Math.max(0, nextBytes - TOKENS_MAX_BYTES);
          counterEl.setAttribute("data-design-md-bytes", String(nextBytes));
          counterEl.classList.toggle("over", nextOver);
          counterEl.textContent = nextOver
            ? `${nextBytes} / ${TOKENS_MAX_BYTES} bytes (over by ${nextOverBy})`
            : `${nextBytes} / ${TOKENS_MAX_BYTES} bytes`;
          saveBtn.disabled = nextOver || designMdDraft === committed || !session.canWriteStream("board");
        },
      }),
      designMdError ? h("div.tok-err", { role: "alert", "data-design-md-error": "1" }, designMdError) : null,
      h("div.design-md-foot", {}, counterEl, saveBtn));
  }

  return {
    render,
    getDraft: () => designMdDraft,
    discardDraft: () => { designMdDraft = null; },
  };
}
