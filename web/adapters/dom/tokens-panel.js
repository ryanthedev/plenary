// @ts-check
/**
 * @module web/adapters/dom/tokens-panel
 * The dock's Tokens tab: editing the board's design tokens, the color picker, categories, and CSS and W3C DTCG export.
 * It owns the one way into `appState.herdr.tokens` (size guard, refused writes), which the DESIGN.md tab shares.
 */

import { validateToken } from "../../../packages/core/ui-ast-emit.js";
import { TOKEN_CATEGORIES, formatShadow, parseShadow, tokenCategory, tokenEntries, tokensToCss, tokensToDtcg } from "../../core/design-tokens.js";
import { cancelActiveSampler, createColorPicker } from "./color-picker.js";
import { h, replace } from "./dom.js";
import { icon } from "./icons.js";

/** Maximum UTF-8 byte size of the serialized `appState.herdr.tokens` JSON payload. */
export const TOKENS_MAX_BYTES = 16384;

const utf8Encoder = new TextEncoder();

/**
 * Measure the exact UTF-8 byte length of the serialized `tokens` JSON object.
 * @param {Record<string, any> | null | undefined} tokens
 * @returns {number}
 */
export function tokensPayloadBytes(tokens) {
  return utf8Encoder.encode(JSON.stringify(tokens ?? {})).byteLength;
}

/**
 * Validate a CSS design token name & value using `packages/core/ui-ast-emit.js`'s `validateToken`.
 * Returns `null` when valid, or an error string when invalid.
 * @param {string} name
 * @param {string} value
 * @returns {string | null}
 */
export function validateTokenDraft(name, value) {
  if (typeof name !== "string" || !name.trim()) return "Token name must start with --";
  if (typeof value !== "string" || !value.trim()) return "Token value is required";
  try {
    validateToken(name.trim(), value.trim());
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * Merge a patch into the existing `appState.herdr.tokens` object, preserving unknown keys,
 * nested objects, and `designMd`. Keys set to `undefined` are removed.
 * @param {Record<string, any> | null | undefined} existing
 * @param {Record<string, any>} patch
 * @returns {Record<string, any>}
 */
export function mergeTokensObject(existing, patch) {
  const base = existing && typeof existing === "object" && !Array.isArray(existing) ? { ...existing } : {};
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (v === undefined) delete base[k];
    else base[k] = v;
  }
  return base;
}

/** @param {string} value @returns {string | undefined} the token a `var()` names */
const tokenReference = value => /^var\(\s*(--[A-Za-z0-9_-]+)/.exec(value.trim())?.[1];
/** How long typing rests before a token is written. */
const TOKEN_INPUT_MS = 300;

/** @param {string} name @param {string} text @param {string} type */
function downloadFile(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Create the Tokens tab. The host draws it and keeps focus: `changed` renders the dock again, `focusAfter` names the
 * control to focus once it has. `onKeepTheirs` runs when someone else's tokens replace a refused draft.
 * @param {{
 *   session: any,
 *   onChange: () => void,
 *   changed: () => void,
 *   focusAfter: (key: string) => void,
 *   onKeepTheirs: () => void,
 *   prefs: { get(k: string): string | null, set(k: string, v: string): void } | null,
 *   canvas: HTMLCanvasElement | null,
 *   saveFile?: (name: string, text: string, type: string) => void,
 * }} deps
 */
export function createTokensPanel({ session, onChange, changed, focusAfter, onKeepTheirs, prefs, canvas, saveFile = downloadFile }) {
  /** @type {import("../../core/design-tokens.js").TokenCategory} */
  let newTokenCategory = "color";
  /** @type {Map<string, { value: string, timer: ReturnType<typeof setTimeout> }>} typed values that wait for the typing to rest */
  const pendingTokens = new Map();
  /** @type {Record<string, string>} what a field holds that could not be saved */
  const rowDrafts = {};
  /** The open color picker; its element is kept while it is open, so a slider in use stays the same slider. @type {{ key: string, value: string, el: any, dragging: boolean } | null} */
  let picker = null;
  /** @type {{ name: string, value: string, layers: import("../../core/design-tokens.js").ShadowLayer[] } | null} */
  let shadowEdit = null;
  let exportError = "";
  let exportNote = "";
  let newTokenName = "--color-";
  let newTokenValue = "#3B48E8";
  let tokenError = "";
  /** @type {Record<string, string>} */
  const rowErrors = {};
  /** @type {Record<string, any> | null} */
  let lastCommittedTokensDraft = null;

  const currentTokens = () => {
    const raw = session.eds.board.doc.appState?.herdr?.tokens;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  };

  const tokenRefusals = () =>
    (session.settingsRefused ?? []).filter(r => r.stream === "board" && Array.isArray(r.keys) && r.keys.includes("tokens"));

  function commitTokens(nextTokens) {
    const bytes = tokensPayloadBytes(nextTokens);
    if (bytes > TOKENS_MAX_BYTES) {
      return `Tokens payload is ${bytes} bytes (over ${TOKENS_MAX_BYTES}-byte limit by ${bytes - TOKENS_MAX_BYTES} bytes)`;
    }
    lastCommittedTokensDraft = { ...nextTokens };
    const ok = session.act("board", ed => {
      ed.setAppState({ tokens: nextTokens });
    }, { settings: true });
    if (!ok) return "Board write access required";
    onChange();
    return null;
  }

  function renderConflictBanner() {
    const refusals = tokenRefusals();
    if (!refusals.length) return null;
    return h("div.dock-conflict", { role: "alert", "data-tokens-conflict": "1" },
      refusals.map(r =>
        h("div.dock-conflict-row", {},
          h("span.dock-conflict-msg", {},
            r.code === "stale-setting"
              ? "Someone else updated tokens first. Your draft is preserved."
              : `Token update refused (${r.code}).`),
          h("div.dock-conflict-acts", {},
            r.ready
              ? h("button.c.primary", {
                type: "button",
                "data-conflict-retry": "1",
                onclick: () => { session.retrySetting(r.stream, r.i); changed(); },
              }, "Apply mine again")
              : h("span.dim", {}, "Waiting…"),
            h("button.c", {
              type: "button",
              "data-conflict-dismiss": "1",
              onclick: () => {
                session.dismissSetting(r.stream, r.i);
                lastCommittedTokensDraft = null;
                onKeepTheirs();
                changed();
              },
            }, "Keep theirs")))));
  }

  /** @param {string} id */
  const categoryOf = id => TOKEN_CATEGORIES.find(c => c.id === id) ?? TOKEN_CATEGORIES[0];

  /** Write one token now. Returns why it can't be, or null. @param {string} name @param {string} value @returns {string | null} */
  function writeToken(name, value) {
    cancelPending(name);
    const err = validateTokenDraft(name, value);
    if (err) return err;
    if (currentTokens()[name] === value) return null;
    return commitTokens(mergeTokensObject(currentTokens(), { [name]: value }));
  }

  /** @param {string} name */
  function cancelPending(name) {
    const pending = pendingTokens.get(name);
    if (pending) clearTimeout(pending.timer);
    pendingTokens.delete(name);
  }

  /** Write a token once the typing rests. What isn't valid yet waits for the field's `change`, which reports it. @param {string} name @param {string} value @param {(error: string) => void} failed */
  function writeTokenSoon(name, value, failed) {
    cancelPending(name);
    if (validateTokenDraft(name, value)) return;
    pendingTokens.set(name, { value, timer: setTimeout(() => {
      const err = writeToken(name, value);
      if (err) failed(err); else delete rowDrafts[name];
    }, TOKEN_INPUT_MS) });
  }

  /** @param {"css" | "dtcg"} format */
  function exportTokens(format) {
    exportError = exportNote = "";
    try {
      for (const [name, { value }] of pendingTokens) {
        const err = writeToken(name, value);
        if (err) throw new Error(err);
      }
      if (format === "css") saveFile("tokens.css", tokensToCss(currentTokens()), "text/css");
      else {
        const { document: json, skipped } = tokensToDtcg(currentTokens());
        saveFile("tokens.json", JSON.stringify(json, null, 2) + "\n", "application/json");
        if (skipped.length) exportNote = `Not in the file: ${skipped.map(s => `${s.name} (${s.reason})`).join("; ")}`;
      }
    } catch (error) { exportError = `Export failed: ${error instanceof Error ? error.message : String(error)}`; }
    changed();
  }

  function closePicker() {
    if (picker) cancelActiveSampler();
    picker = null;
  }

  /** The picker under a swatch: the same element for as long as it is open on a color nobody else changed. @param {string} key @param {string} value @param {(hex: string) => void} pick */
  function pickerFor(key, value, pick) {
    if (picker?.key !== key) return null;
    if (!picker.el || (picker.value !== value && !picker.dragging)) {
      const mine = picker;
      cancelActiveSampler();
      mine.value = value;
      mine.el = h("div.tok-picker", {
        "data-token-picker": key,
        onpointerdown: () => { mine.dragging = true; },
        onpointerup: () => { mine.dragging = false; },
        onpointercancel: () => { mine.dragging = false; },
      }, createColorPicker({
        value: paint(value), prefs, canvas,
        onChange: next => { mine.value = next; pick(next); },
        onClose: () => { closePicker(); changed(); },
      }));
    }
    return picker.el;
  }

  /** @param {string} key @param {string} color @param {string} label */
  const swatch = (key, color, label) => h("button.tok-swatch", {
    type: "button", style: { background: paint(color) }, title: label, "aria-label": label, "aria-expanded": String(picker?.key === key),
    "data-token-swatch": key, "data-focus-key": `swatch:${key}`,
    onclick: () => {
      const open = picker?.key === key;
      closePicker();
      if (!open) picker = { key, value: color, el: null, dragging: false };
      changed();
    },
  });

  /** The color a token stands for, through the tokens it refers to. @param {string} value @returns {string} */
  function paint(value) {
    const seen = new Set();
    for (let name = tokenReference(value); name && !seen.has(name); name = tokenReference(value)) {
      seen.add(name);
      const next = currentTokens()[name];
      if (typeof next !== "string") break;
      value = next;
    }
    return value;
  }

  /** @param {string} name @param {string} value @param {string} category @param {boolean} isDraft */
  function tokenRow(name, value, category, isDraft) {
    const errors = h("div.tok-errs", {});
    const showError = (/** @type {string | null} */ err) => {
      if (err) rowErrors[name] = err; else delete rowErrors[name];
      replace(errors, err ? h("div.tok-err", { role: "alert", "data-token-error": name }, err) : null);
    };
    showError(rowErrors[name] ?? null);
    /** From the picker and the shadow fields. @param {string} next */
    const save = next => {
      const err = writeToken(name, next);
      if (!err) { delete rowDrafts[name]; input.value = next; }
      showWritten(next, err);
    };
    const colorButton = category === "color" ? swatch(name, value, `Pick a color for ${name}`) : null;
    /** The row may be held back from a render by its own field, so it shows what was written itself. @param {string} next @param {string | null} err */
    const showWritten = (next, err) => {
      if (!err && colorButton) colorButton.style.background = paint(next);
      showError(err);
    };
    const input = h("input.field.tok-val", {
      type: "text",
      value: rowDrafts[name] ?? value,
      "aria-label": `Value for ${name}`,
      "data-token-input": name,
      oninput: e => { rowDrafts[name] = e.target.value; writeTokenSoon(name, e.target.value.trim(), showError); },
      onblur: () => { if (!rowErrors[name] && !pendingTokens.has(name)) delete rowDrafts[name]; },
      onchange: e => {
        const next = e.target.value.trim(), err = writeToken(name, next);
        if (err) rowDrafts[name] = next; else delete rowDrafts[name];
        showWritten(next, err);
        onChange();
      },
    });
    const layers = category === "shadow" ? parseShadow(value) : null;
    return h("div.tok-row" + (isDraft ? ".is-draft" : ""), {
      "data-token-row": name,
      ...(isDraft ? { "data-token-draft": "1" } : {}),
    },
    h("span.tok-name", { title: name }, name),
    colorButton,
    layers ? h("button.tb.outline-act", {
      type: "button", title: `Edit the layers of ${name}`, "aria-label": `Edit the layers of ${name}`, "aria-expanded": String(shadowEdit?.name === name),
      "data-shadow-edit": name, "data-focus-key": `shadow:${name}`,
      onclick: () => {
        closePicker();
        shadowEdit = shadowEdit?.name === name ? null : { name, value, layers };
        changed();
      },
    }, icon("sliders", { size: 12 })) : null,
    input,
    h("button.tb.tok-del", {
      type: "button",
      title: `Remove ${name}`,
      "aria-label": `Remove token ${name}`,
      "data-token-delete": name,
      onclick: () => {
        cancelPending(name);
        delete rowDrafts[name];
        delete rowErrors[name];
        if (picker?.key === name || picker?.key.startsWith(`${name}#`)) closePicker();
        const merged = mergeTokensObject(currentTokens(), { [name]: undefined });
        const commitErr = commitTokens(merged);
        if (commitErr) tokenError = commitErr;
        changed();
      },
    }, icon("close", { size: 12 })),
    category === "color" ? pickerFor(name, value, save) : null,
    layers && shadowEdit?.name === name ? shadowFields(name, value, layers, save, showError) : null,
    errors);
  }

  /** @param {string} name @param {string} value @param {import("../../core/design-tokens.js").ShadowLayer[]} saved @param {(value: string) => void} save @param {(error: string | null) => void} showError */
  function shadowFields(name, value, saved, save, showError) {
    // Someone else's value replaces the fields, except while this one is being written.
    if (!shadowEdit || (shadowEdit.value !== value && !pendingTokens.has(name))) shadowEdit = { name, value, layers: saved };
    const edit = shadowEdit;
    const put = (/** @type {boolean} */ now) => {
      const next = formatShadow(edit.layers);
      if (!now) { writeTokenSoon(name, next, showError); return; }
      if (parseShadow(next)) { edit.value = next; save(next); } else showError("Lengths need a unit (4px), blur can't be negative, and the color must be a CSS color");
    };
    const field = (/** @type {number} */ i, /** @type {"x" | "y" | "blur" | "spread" | "color"} */ key, /** @type {string} */ label) => h("label.shadow-field", {}, h("span", {}, label),
      h("input.field", {
        type: "text", value: edit.layers[i][key], "aria-label": `${label} of layer ${i + 1} of ${name}`,
        "data-shadow-field": `${i}:${key}`, "data-focus-key": `shadow:${name}:${i}:${key}`,
        oninput: e => { edit.layers[i] = { ...edit.layers[i], [key]: e.target.value.trim() }; put(false); },
        onchange: () => put(true),
      }));
    return h("div.shadow-editor", { "data-shadow-editor": name },
      edit.layers.map((layer, i) => h("div.shadow-layer", { "data-shadow-layer": String(i) },
        field(i, "x", "X"), field(i, "y", "Y"), field(i, "blur", "Blur"), field(i, "spread", "Spread"),
        h("div.shadow-color", {}, swatch(`${name}#${i}`, layer.color, `Pick the color of layer ${i + 1} of ${name}`), field(i, "color", "Color")),
        h("label.comp-check", {}, h("input", {
          type: "checkbox", checked: layer.inset, "data-shadow-field": `${i}:inset`,
          onchange: e => { edit.layers[i] = { ...edit.layers[i], inset: e.target.checked }; put(true); },
        }), "Inset"),
        edit.layers.length > 1 ? h("button.tb.outline-act", {
          type: "button", title: "Remove this layer", "aria-label": `Remove layer ${i + 1} of ${name}`, "data-shadow-remove": String(i),
          onclick: () => { closePicker(); edit.layers = edit.layers.filter((_, j) => j !== i); put(true); changed(); },
        }, icon("trash", { size: 12 })) : null,
        pickerFor(`${name}#${i}`, layer.color, color => { edit.layers[i] = { ...edit.layers[i], color }; put(true); }))),
      h("button.btn", {
        type: "button", "data-shadow-add": name,
        onclick: () => { edit.layers = [...edit.layers, { inset: false, x: "0", y: "2px", blur: "8px", spread: "0", color: "rgba(0, 0, 0, 0.2)" }]; put(true); changed(); },
      }, "Add layer"));
  }

  function renderTokensTab() {
    const existing = currentTokens();
    const refusals = tokenRefusals();
    const hasConflict = refusals.length > 0;
    const latestRefusal = hasConflict ? refusals[refusals.length - 1] : null;
    const refusedTokens = latestRefusal?.values?.tokens && typeof latestRefusal.values.tokens === "object"
      ? latestRefusal.values.tokens
      : (hasConflict ? lastCommittedTokensDraft : null);
    const displayTokens = refusedTokens ? { ...existing, ...refusedTokens } : existing;
    const entries = tokenEntries(displayTokens);
    const groups = TOKEN_CATEGORIES.map(c => ({ ...c, items: /** @type {[string, string][]} */ ([]) }));
    const byId = Object.fromEntries(groups.map(g => [g.id, g]));
    for (const [name, value] of entries) {
      byId[tokenCategory(name, value)].items.push([name, value]);
    }

    const addToken = () => {
      const name = newTokenName.trim();
      const val = newTokenValue.trim();
      const err = validateTokenDraft(name, val);
      if (err) { tokenError = err; changed(); return; }
      const merged = mergeTokensObject(currentTokens(), { [name]: val });
      const commitErr = commitTokens(merged);
      if (commitErr) { tokenError = commitErr; changed(); return; }
      tokenError = "";
      newTokenName = categoryOf(newTokenCategory).prefix;
      newTokenValue = "";
      focusAfter("token-name");
      changed();
    };

    const sections = groups
      .filter(g => g.items.length > 0)
      .map(g =>
        h("div.tok-group", { "data-token-group": g.id },
          h("div.tok-group-title", {}, g.title),
          g.items.map(([name, value]) => {
            const isDraft = Boolean(refusedTokens && refusedTokens[name] !== existing[name]);
            return tokenRow(name, value, g.id, isDraft);
          })));

    return h("div.dock-tokens", { "data-tokens-panel": "1" },
      renderConflictBanner(),
      h("div.tok-export", {},
        h("button.btn", { type: "button", "data-token-export": "css", onclick: () => exportTokens("css") }, "Export CSS"),
        h("button.btn", { type: "button", "data-token-export": "dtcg", onclick: () => exportTokens("dtcg") }, "Export W3C DTCG JSON")),
      exportError ? h("div.tok-err", { role: "alert", "data-token-export-error": "1" }, exportError) : null,
      exportNote ? h("div.dock-conflict", { role: "status", "data-token-export-note": "1" }, exportNote) : null,
      h("div.tok-add-form", {},
        h("select.field.tok-add-category", {
          value: newTokenCategory,
          "aria-label": "New token category",
          "data-token-new-category": "1",
          "data-focus-key": "token-category",
          onchange: e => {
            const before = categoryOf(newTokenCategory), next = categoryOf(e.target.value);
            if (newTokenName === before.prefix || !newTokenName) newTokenName = next.prefix;
            if (newTokenValue === before.sample || !newTokenValue) newTokenValue = next.sample;
            newTokenCategory = next.id;
            changed();
          },
        }, TOKEN_CATEGORIES.map(c => h("option", { value: c.id, selected: c.id === newTokenCategory }, c.title))),
        h("input.field.tok-add-name", {
          type: "text",
          value: newTokenName,
          placeholder: "--color-brand",
          "aria-label": "New token name",
          "data-token-new-name": "1",
          "data-focus-key": "token-name",
          oninput: e => { newTokenName = e.target.value; },
        }),
        h("input.field.tok-add-val", {
          type: "text",
          value: newTokenValue,
          placeholder: "#3B48E8 or 12px",
          "aria-label": "New token value",
          "data-token-new-value": "1",
          "data-focus-key": "token-value",
          oninput: e => { newTokenValue = e.target.value; },
          onkeydown: e => { if (e.key === "Enter") { e.preventDefault?.(); addToken(); } },
        }),
        h("button.btn.primary.tok-add-btn", {
          type: "button",
          "data-token-add": "1",
          onclick: addToken,
        }, "Add")),
      tokenError ? h("div.tok-err", { role: "alert", "data-token-form-error": "1" }, tokenError) : null,
      sections.length ? sections : h("div.dock-empty", {}, "No design tokens defined yet. Add a --token above."));
  }

  return {
    render: renderTokensTab,
    renderConflictBanner,
    currentTokens,
    commitTokens,
    hasConflict: () => tokenRefusals().length > 0,
    closePicker,
    isPickerDragging: () => picker?.dragging === true,
  };
}
