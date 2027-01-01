// @ts-check
// The Design Inspector's fields, and what outlives a redraw of them: a half-typed value, the open color picker, scroll.
import { createColorPicker } from "./color-picker.js";
import { h } from "./dom.js";
import { colorKey, parseLengthField } from "./inspector-values.js";

const VAR_RE = /^var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,.*)?\)$/;

/**
 * @typedef {object} Field
 * @property {string} key  its name in `data-insp-input` and among the errors
 * @property {string} label
 * @property {string} [aria]  when the label alone doesn't say which field it is
 * @property {any} value
 * @property {boolean} [disabled]
 * @property {string} [title]
 * @property {string} [placeholder]
 * @property {Record<string, string>} [attrs]
 */
/** @typedef {{ ok: true, value: any } | { ok: false, error: string }} Parsed */

/**
 * @param {object} deps
 * @param {(raw: string, bounds: { min?: number, max?: number }) => any} deps.parseNumber
 * @param {() => Record<string, string>} deps.boardTokens
 * @param {() => void} deps.changed  ask for a redraw
 * @param {any} deps.prefs @param {HTMLCanvasElement | null} deps.canvas
 */
export function createFields({ parseNumber, boardTokens, changed, prefs, canvas }) {
  /** @type {Record<string, string>} */
  const errors = {};
  /** The value each text field was last drawn with, or last committed. @type {WeakMap<object, string>} */
  const settled = new WeakMap();
  /** @type {Map<string, any>} */
  let drawn = new Map();
  /** @type {string | null} */
  let open = null;
  /** @type {{ id: string, tokens: object, mode: string, key: string, emitted: Set<string>, el: any, pick: (color: string) => void } | null} */
  let picker = null;
  let pickerDraft = null, gesture = false;
  const pickerState = { h: null, mode: "hex", tab: "custom" };

  const errorLine = key => (errors[key] ? h("span.insp-err", { role: "alert", "data-insp-error": key }, errors[key]) : null);

  /** @param {Field & { parse: (raw: string) => Parsed, onCommit: (value: any) => void, numeric?: boolean, multiline?: boolean }} field */
  function input({ key, label, aria = label, value, disabled = false, title, placeholder, attrs, parse, onCommit, numeric = false, multiline = false }) {
    const text = value === null || value === undefined ? "" : String(value);
    const el = h((multiline ? "textarea.field.insp-area" : "input.field") + (numeric ? ".insp-num-input" : "") + (errors[key] ? ".invalid" : ""), {
      ...(!multiline && { type: "text" }), ...(numeric && { inputmode: "decimal" }), ...(multiline && { rows: "2" }),
      value: text, disabled, title, placeholder, "aria-label": aria, "data-insp-input": key, ...attrs,
      onchange: e => {
        const parsed = parse(e.target.value);
        if (parsed.ok === false) {
          errors[key] = parsed.error;
          e.target.value = settled.get(el) ?? text;
          changed();
          return;
        }
        const failed = Object.hasOwn(errors, key);
        delete errors[key];
        settled.set(el, e.target.value);
        onCommit(parsed.value);
        if (failed) changed();
      },
    });
    settled.set(el, text);
    drawn.set(key, el);
    return h((numeric ? "label.insp-num" : "label.insp-sel-wrap"), { "data-insp-field": key }, h("span.insp-num-lab", {}, label), el, errorLine(key));
  }

  /** A plain number. @param {Field & { min?: number, max?: number, onCommit: (value: number) => void }} field */
  const numInput = ({ min, max, ...field }) => input({ ...field, numeric: true, parse: raw => parseNumber(raw, { min, max }) });
  /** A number of pixels or a CSS length. @param {Field & { min?: number, max?: number, words?: readonly string[], onCommit: (value: number | string) => void }} field */
  const lengthInput = ({ min, max, words, ...field }) => input({ ...field, numeric: true, parse: raw => parseLengthField(raw, { min, max, words }) });
  /** @param {Field & { multiline?: boolean, check?: (text: string) => string | null, onCommit: (text: string) => void }} field  check: why the text can't be used */
  const textInput = ({ check = () => null, ...field }) => input({
    ...field, parse: raw => { const error = check(raw); return error === null ? { ok: true, value: raw } : { ok: false, error }; },
  });

  /** @param {{ label: string, aria?: string, attr: string, attrValue?: string, value: string, options: string[][], disabled?: boolean, title?: string, onCommit: (value: string) => void }} o */
  const select = ({ label, aria = label, attr, attrValue = "1", value, options, disabled = false, title, onCommit }) => h("label.insp-sel-wrap", {},
    h("span.insp-num-lab", {}, label),
    h("select.field", { disabled, title, "aria-label": aria, [attr]: attrValue, onchange: e => onCommit(e.target.value) },
      ...options.map(([v, text]) => h("option", { value: v, selected: v === value }, text))));

  /** @param {string} label @param {boolean} on @param {{ attr: string, attrValue?: string, disabled?: boolean, aria?: string, title?: string, onclick: () => void }} o */
  const toggle = (label, on, { attr, attrValue = "1", disabled = false, aria, title, onclick }) => h("button.c" + (on ? ".on" : ""), {
    type: "button", disabled, title, "aria-label": aria, "aria-pressed": String(on), [attr]: attrValue, onclick,
  }, label);

  /** @param {string} id @param {string} title @param {any[]} children */
  function section(id, title, ...children) {
    const body = children.flat().filter(Boolean);
    return body.length ? h("section.insp-sec", { "data-insp-sec": id, "aria-label": title }, h("div.insp-sec-title", {}, title), ...body) : null;
  }

  const endGesture = () => {
    document.removeEventListener("pointerup", endGesture);
    document.removeEventListener("pointercancel", endGesture);
    if (!gesture) return;
    gesture = false;
    changed();
  };

  /** The picker that is open, kept as long as it shows what the design holds. @param {string} id @param {any} value @param {string} mode @param {(color: string) => void} onPick */
  function pickerFor(id, value, mode, onPick) {
    const tokens = boardTokens(), key = colorKey(value);
    if (picker && picker.id === id && picker.tokens === tokens && picker.mode === mode
      && (picker.key === key || (picker.emitted.has(key) && !key.startsWith("var(")))) {
      if (picker.key !== key) { picker.key = key; if ([...picker.emitted].at(-1) === key) picker.emitted.clear(); }
      picker.pick = onPick;
      return picker.el;
    }
    /** @type {NonNullable<typeof picker>} */
    const mine = { id, tokens, mode, key, emitted: new Set(), el: null, pick: onPick };
    mine.el = createColorPicker({
      value: typeof value === "string" ? value : "#3b48e8", prefs, canvas, pickerState, tokens, tokenMode: /** @type {"bind" | "copy"} */ (mode), h,
      onChange: color => {
        const emitted = colorKey(color);
        mine.emitted.delete(emitted);
        mine.emitted.add(emitted);
        if (!emitted.startsWith("var(")) mine.el.querySelector?.(".cp-token-chip.on")?.classList.remove("on");
        mine.pick(color);
      },
      onClose: () => { closePicker(); changed(); },
    });
    mine.el.addEventListener("input", e => { if (e.target?.classList?.contains("cp-input")) pickerDraft = e.target; });
    mine.el.addEventListener("change", () => { pickerDraft = null; });
    mine.el.addEventListener("pointerdown", () => {
      gesture = true;
      document.addEventListener("pointerup", endGesture);
      document.addEventListener("pointercancel", endGesture);
    });
    picker = mine;
    return mine.el;
  }
  function closePicker() { open = null; picker = null; pickerDraft = null; gesture = false; }

  /** @param {{ id: string, label: string, value: any, text?: string, disabled?: boolean, tokenMode?: "bind" | "copy", attrs?: Record<string, string>, onPick: (color: string) => void }} o  text: shown instead of the value */
  function colorTrigger({ id, label, value, text, disabled = false, tokenMode = "bind", attrs, onPick }) {
    const shown = open === id && !disabled, solid = typeof value === "string" ? value : "", token = VAR_RE.exec(solid.trim())?.[1];
    return h("div.insp-color-wrap", {},
      h("button.c.insp-color-btn", {
        type: "button", disabled, "aria-label": label, "aria-expanded": String(shown), "data-insp-color": id, ...attrs,
        onclick: () => { const was = open === id; closePicker(); if (!was) open = id; changed(); },
      },
      h("span.insp-color-dot", { style: { background: token ? boardTokens()[token] ?? "transparent" : solid || "transparent" }, "aria-hidden": "true" }),
      h("span.insp-color-text", {}, text ?? token ?? (typeof value === "string" ? value : "Gradient"))),
      shown ? h("div.insp-color-pop", { "data-insp-color-pop": id }, pickerFor(id, value, tokenMode, onPick)) : null);
  }

  return {
    errors, errorLine, numInput, lengthInput, textInput, select, toggle, section, colorTrigger,
    /** Start a redraw: fields drawn from here on are the current ones. */
    begin() { drawn = new Map(); },
    /** End it: a picker whose trigger is gone is closed. @param {any} host */
    end(host) { if (picker && !host.contains(picker.el)) closePicker(); },
    /** Another target: nothing typed or opened for the last one is kept. */
    reset() {
      for (const key of Object.keys(errors)) delete errors[key];
      closePicker();
    },
    /** Is someone in the middle of typing or dragging in `host`? @param {any} host */
    drafting(host) {
      if (gesture && picker && host.contains(picker.el)) return true;
      const active = document.activeElement;
      if (!active || !host.contains(active)) return false;
      return active === pickerDraft || (settled.has(active) && /** @type {any} */ (active).value !== settled.get(active));
    },
    /** @param {any} el @returns {string | null} the field `el` is, for `fieldAt` after a redraw */
    keyOf(el) { for (const [key, field] of drawn) if (field === el) return key; return null; },
    fieldAt: key => drawn.get(key) ?? null,
  };
}
/** @typedef {ReturnType<typeof createFields>} Fields */
