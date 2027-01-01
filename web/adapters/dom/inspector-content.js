// @ts-check
// What an artboard node holds, in the Design Inspector: an icon, a picture, an avatar, an input, a divider or a table.
import { ICONS } from "../../../packages/core/icon-registry.js";
import { isValidImageSrc } from "../../../packages/core/ui-ast.js";
import { encodeAst } from "./artboard-blob.js";
import { patchNodeProps, updateNodeLayout } from "./artboard-author.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";

/** @typedef {import("./design-inspector.js").InspectorContext} Context */
/** The server takes no bigger design (MAX_AST_BLOB_BYTES). */
const MAX_DESIGN_BYTES = 1024 * 1024;
const MAX_ROWS = 100, MAX_COLUMNS = 24;
const SVG_NS = "http://www.w3.org/2000/svg";
const INPUT_TYPES = ["text", "email", "password", "search", "number"];
const title = s => s[0].toUpperCase() + s.slice(1);

/** @param {string} d */
function glyph(d) {
  const make = tag => (typeof document.createElementNS === "function" ? document.createElementNS(SVG_NS, tag) : document.createElement(tag));
  const svg = make("svg"), path = make("path");
  for (const [k, v] of Object.entries({
    viewBox: "0 0 24 24", width: "16", height: "16", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true",
  })) svg.setAttribute(k, v);
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

/** The searchable icon list. One element for the inspector's life: a redraw keeps its search, its scroll and the focus. */
export function createIconPicker() {
  /** @type {(name: string) => void} */
  let pick = () => {};
  const none = h("div.insp-icon-none", { role: "status" }, "No icon has that name");
  const buttons = Object.entries(ICONS).map(([name, d]) => h("button.insp-icon", {
    type: "button", title: name, "aria-label": name, "data-insp-icon": name, onclick: () => pick(name),
  }, glyph(d)));
  const grid = h("div.insp-icon-grid", { role: "group", "aria-label": "Icons" }, ...buttons);
  const filter = () => {
    const words = search.value.toLowerCase().split(/[\s-]+/).filter(Boolean);
    let found = 0;
    for (const b of buttons) {
      const hit = words.every(word => b.getAttribute("data-insp-icon").includes(word));
      b.hidden = !hit;
      if (hit) found++;
    }
    none.hidden = found > 0;
  };
  const search = h("input.field", { type: "search", placeholder: "Search icons", "aria-label": "Search icons", "data-insp-icon-search": "1", oninput: filter });
  const el = h("div.insp-sub", {}, search, grid, none);
  filter();
  return {
    el, grid, search,
    clear() { search.value = ""; grid.scrollTop = 0; filter(); },
    /** @param {{ name: unknown, disabled: boolean, onPick: (name: string) => void }} o */
    update({ name, disabled, onPick }) {
      pick = onPick;
      for (const b of buttons) {
        const on = b.getAttribute("data-insp-icon") === name;
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", String(on));
        b.disabled = disabled;
      }
    },
  };
}

/** @param {Context} ctx @param {any} target */
function iconFields(ctx, target) {
  const { node } = target, { disabled, numInput, colorTrigger, iconPicker, write } = ctx, props = node.props ?? {};
  iconPicker.update({ name: props.name, disabled, onPick: name => write({ name, path: undefined, paths: undefined, viewBox: undefined }) });
  const own = typeof props.stroke === "string" && props.stroke !== "none" && props.stroke !== "currentColor";
  return [
    h("div.insp-sub-lab", { "data-insp-icon-name": "1" }, props.name ?? "Custom drawing"),
    iconPicker.el,
    h("div.insp-grid-2", {},
      numInput({ key: "icon-size", label: "Size", aria: "Icon size", value: props.size ?? 20, disabled, min: 1, max: 1024, onCommit: size => write({ size }) }),
      numInput({ key: "icon-stroke", label: "Stroke", aria: "Icon stroke width", value: props.strokeWidth ?? 2, disabled, min: 0, max: 24, onCommit: strokeWidth => write({ strokeWidth }) })),
    colorTrigger({
      id: "icon-color", label: "Icon color", value: own ? props.stroke : node.style?.color ?? "#18181B", disabled,
      onPick: color => (own ? write({ stroke: color }) : ctx.writeStyle({ color })),
    }),
  ];
}

/** Where a picture comes from: an address that is copied into the design, or a file. @param {Context} ctx @param {any} target @param {string} what */
function sourceFields(ctx, target, what) {
  const { node } = target, { disabled, textInput, state, errors, changed, importImage, commitArtboard, isCurrent, toast, write } = ctx;
  const src = node.props?.src, stored = typeof src === "string" && isValidImageSrc(src), off = disabled || state.importing;
  /** @param {File | string} source */
  const bring = async source => {
    const fail = error => {
      const text = error instanceof Error ? error.message : String(error);
      if (isCurrent(target)) errors.src = text; else toast(text, 6000);
    };
    state.importing = true;
    delete errors.src;
    changed();
    try {
      const made = await importImage(source);
      if (!isValidImageSrc(made)) throw new Error("That picture can't be stored in a design");
      await commitArtboard(target, (b, p) => {
        const next = patchNodeProps(b, node.id, { src: made }, p);
        if (encodeAst(next).byteLength > MAX_DESIGN_BYTES) throw new Error("This design has no room for that picture: a design holds 1 MB. Use a smaller one.");
        return next;
      }, { key: "src" });
      if (!errors.src) state.address = "";
    } catch (error) { fail(error); } finally { state.importing = false; changed(); }
  };
  const file = h("input", {
    type: "file", accept: "image/*", hidden: true, disabled: off, "aria-label": `Upload ${what}`, "data-insp-image-file": "1",
    onchange: e => { const chosen = e.target.files?.[0]; e.target.value = ""; if (chosen) bring(chosen); },
  });
  return [
    stored ? h("img.insp-image", { src, alt: "" }) : null,
    textInput({
      key: "src", label: "Image address", value: state.address, disabled: off, placeholder: "https://…",
      title: "The picture is copied into the design",
      onCommit: address => { state.address = address.trim(); if (state.address) bring(state.address); },
    }),
    h("div.insp-row-wrap", {},
      h("button.c", { type: "button", disabled: off, "data-insp-image-upload": "1", onclick: () => file.click() }, icon("image", { size: 12 }), state.importing ? "Importing…" : "Upload"),
      stored ? h("button.c", { type: "button", disabled: off, "aria-label": `Remove ${what}`, "data-insp-image-remove": "1", onclick: () => write({ src: undefined }) }, icon("trash", { size: 12 }), "Remove") : null,
      file),
  ];
}

/** @param {Context} ctx @param {any} target */
function imageFields(ctx, target) {
  const { disabled, textInput, select, write } = ctx, props = target.node.props ?? {}, fit = props.objectFit ?? "cover";
  return [
    ...sourceFields(ctx, target, "picture"),
    textInput({ key: "alt", label: "Alt text", value: props.alt, disabled, placeholder: "What the picture shows", onCommit: alt => write({ alt }) }),
    select({
      label: "Fit", aria: "Image fit", attr: "data-insp-fit", value: fit, disabled,
      options: [...new Set(["cover", "contain", "fill", fit])].map(v => [v, title(v)]), onCommit: objectFit => write({ objectFit }),
    }),
  ];
}

/** @param {Context} ctx @param {any} target */
function avatarFields(ctx, target) {
  const { disabled, textInput, numInput, write } = ctx, props = target.node.props ?? {};
  return [
    ...sourceFields(ctx, target, "avatar picture"),
    h("div.insp-grid-2", {},
      textInput({ key: "initials", label: "Initials", value: props.initials, disabled, check: s => ([...s.trim()].length > 4 ? "Up to 4 letters" : null), onCommit: s => write({ initials: s.trim() || undefined }) }),
      numInput({ key: "avatar-size", label: "Size", aria: "Avatar size", value: props.size ?? 40, disabled, min: 1, max: 1024, onCommit: size => write({ size }) })),
    textInput({ key: "alt", label: "Alt text", value: props.alt, disabled, onCommit: alt => write({ alt: alt || undefined }) }),
  ];
}

/** @param {Context} ctx @param {any} target */
function inputFields(ctx, target) {
  const { disabled, textInput, select, toggle, write } = ctx, props = target.node.props ?? {}, type = props.inputType ?? "text";
  return [
    textInput({ key: "input-label", label: "Label", value: props.label, disabled, onCommit: label => write({ label: label || undefined }) }),
    textInput({ key: "input-placeholder", label: "Placeholder", value: props.placeholder, disabled, onCommit: placeholder => write({ placeholder: placeholder || undefined }) }),
    textInput({ key: "input-value", label: "Value", value: props.value, disabled, onCommit: value => write({ value: value || undefined }) }),
    select({
      label: "Type", aria: "Input type", attr: "data-insp-input-type", value: type, disabled,
      options: [...new Set([...INPUT_TYPES, type])].map(v => [v, title(v)]), onCommit: inputType => write({ inputType }),
    }),
    h("div.insp-row-wrap", {}, toggle("Disabled", props.disabled === true, { attr: "data-insp-input-disabled", disabled, onclick: () => write(now => ({ disabled: now.disabled !== true })) })),
  ];
}

/** @param {Context} ctx @param {any} target */
function dividerFields(ctx, target) {
  const { commitArtboard, disabled, toggle } = ctx, { node } = target, now = node.props?.orientation ?? "horizontal";
  return h("div.insp-row-wrap", {}, ...["horizontal", "vertical"].map(orientation => toggle(title(orientation), now === orientation, {
    attr: "data-insp-orientation", attrValue: orientation, disabled,
    onclick: () => commitArtboard(target, (b, p) => {
      const d = b.nodes[node.id];
      if ((d.props?.orientation ?? "horizontal") === orientation) return b;
      // Its length and its thickness change places, or the line would be one pixel long.
      const { width, height } = d.layout ?? {};
      return updateNodeLayout(patchNodeProps(b, node.id, { orientation }, p), node.id, { width: height, height: width }, p);
    }),
  })));
}

/** @param {Context} ctx @param {any} target */
function tableFields(ctx, target) {
  const { disabled, textInput, toggle, write } = ctx, props = target.node.props ?? {};
  /** @param {any} p @returns {{ columns: string[], rows: string[][] }} every row as wide as the table */
  const read = p => {
    const columns = [...(p.columns ?? [])], rows = (p.rows ?? []).map(r => [...r]), width = Math.max(columns.length, ...rows.map(r => r.length), 0);
    const pad = row => [...row, ...Array(width - row.length).fill("")];
    return { columns: columns.length || !rows.length ? pad(columns) : columns, rows: rows.map(pad) };
  };
  const { columns, rows } = read(props), width = Math.max(columns.length, rows[0]?.length ?? 0);
  /** @param {(table: { columns: string[], rows: string[][] }) => void} change */
  const edit = change => write(now => { const t = read(now); change(t); return t; });
  const cell = (key, aria, value, onCommit) => textInput({ key, label: "", aria, value, disabled, onCommit });
  const remove = (attr, i, label, onclick, off = false) => h("button.c", { type: "button", disabled: disabled || off, title: label, "aria-label": label, [attr]: String(i), onclick }, icon("close", { size: 10 }));
  const grid = { gridTemplateColumns: `repeat(${Math.max(1, width)}, minmax(64px, 1fr)) 24px` };
  return [
    textInput({ key: "table-caption", label: "Caption", value: props.caption, disabled, onCommit: caption => write({ caption: caption || undefined }) }),
    h("div.insp-table", { role: "group", "aria-label": "Table cells" },
      h("div.insp-table-row", { style: grid },
        ...Array.from({ length: width }, (_, c) => remove("data-insp-column-remove", c, `Remove column ${c + 1}`, () => edit(t => { t.columns.splice(c, 1); for (const r of t.rows) r.splice(c, 1); }), width <= 1))),
      columns.length ? h("div.insp-table-row.insp-table-head", { style: grid },
        ...columns.map((text, c) => cell(`col-${c}`, `Column ${c + 1} title`, text, v => edit(t => { t.columns[c] = v; })))) : null,
      ...rows.map((row, r) => h("div.insp-table-row", { style: grid },
        ...row.map((text, c) => cell(`cell-${r}-${c}`, `Row ${r + 1}, column ${c + 1}`, text, v => edit(t => { if (t.rows[r]) t.rows[r][c] = v; }))),
        remove("data-insp-row-remove", r, `Remove row ${r + 1}`, () => edit(t => { t.rows.splice(r, 1); }))))),
    h("div.insp-row-wrap", {},
      h("button.c", { type: "button", disabled: disabled || rows.length >= MAX_ROWS, "data-insp-row-add": "1", onclick: () => edit(t => { t.rows.push(Array(Math.max(1, width)).fill("")); }) }, "+ Row"),
      h("button.c", {
        type: "button", disabled: disabled || width >= MAX_COLUMNS, "data-insp-column-add": "1",
        onclick: () => edit(t => { if (t.columns.length || !t.rows.length) t.columns.push(`Column ${t.columns.length + 1}`); for (const r of t.rows) r.push(""); }),
      }, "+ Column"),
      toggle("Striped", props.striped === true, { attr: "data-insp-striped", disabled, onclick: () => write(now => ({ striped: now.striped !== true })) })),
  ];
}

/** @param {Context} ctx @param {any} target */
function progressFields(ctx, target) {
  const { disabled, numInput, colorTrigger, write } = ctx, props = target.node.props ?? {};
  return [
    h("div.insp-grid-2", {},
      numInput({ key: "prog-val", label: "Value", value: props.value ?? 50, disabled, min: 0, max: 1e6, onCommit: value => write({ value }) }),
      numInput({ key: "prog-max", label: "Max", value: props.max ?? 100, disabled, min: 1, max: 1e6, onCommit: max => write({ max }) })),
    numInput({ key: "prog-h", label: "Height", value: props.height ?? 8, disabled, min: 2, max: 64, onCommit: height => write({ height }) }),
    colorTrigger({ id: "prog-bar", label: "Bar color", value: props.barColor ?? "#3B82F6", disabled, onPick: barColor => write({ barColor }) }),
    colorTrigger({ id: "prog-track", label: "Track color", value: props.trackColor ?? "rgba(127,127,127,0.2)", disabled, onPick: trackColor => write({ trackColor }) }),
  ];
}

/** @param {Context} ctx @param {any} target */
function sliderFields(ctx, target) {
  const { disabled, numInput, colorTrigger, write } = ctx, props = target.node.props ?? {};
  return [
    h("div.insp-grid-3", {},
      numInput({ key: "sl-val", label: "Value", value: props.value ?? 50, disabled, min: -1e6, max: 1e6, onCommit: value => write({ value }) }),
      numInput({ key: "sl-min", label: "Min", value: props.min ?? 0, disabled, min: -1e6, max: 1e6, onCommit: min => write({ min }) }),
      numInput({ key: "sl-max", label: "Max", value: props.max ?? 100, disabled, min: -1e6, max: 1e6, onCommit: max => write({ max }) })),
    colorTrigger({ id: "sl-fill", label: "Fill color", value: props.fillColor ?? "#C45D35", disabled, onPick: fillColor => write({ fillColor }) }),
    colorTrigger({ id: "sl-track", label: "Track color", value: props.trackColor ?? "rgba(127,127,127,0.22)", disabled, onPick: trackColor => write({ trackColor }) }),
  ];
}

/** @param {Context} ctx @param {any} target */
function switchFields(ctx, target) {
  const { disabled, toggle, colorTrigger, write } = ctx, props = target.node.props ?? {};
  return [
    h("div.insp-row-wrap", {}, toggle("Checked", props.checked === true, { attr: "data-insp-switch-checked", disabled, onclick: () => write(now => ({ checked: now.checked !== true })) })),
    colorTrigger({ id: "sw-on", label: "Active color", value: props.activeColor ?? "#34C759", disabled, onPick: activeColor => write({ activeColor }) }),
    colorTrigger({ id: "sw-off", label: "Inactive color", value: props.inactiveColor ?? "rgba(127,127,127,0.32)", disabled, onPick: inactiveColor => write({ inactiveColor }) }),
  ];
}

/** @param {Context} ctx @param {any} target */
function selectFields(ctx, target) {
  const { disabled, textInput, write } = ctx, props = target.node.props ?? {};
  return [
    textInput({ key: "sel-val", label: "Selected", value: props.value ?? "", disabled, onCommit: value => write({ value: value || undefined }) }),
    textInput({ key: "sel-ph", label: "Placeholder", value: props.placeholder ?? "", disabled, onCommit: placeholder => write({ placeholder: placeholder || undefined }) }),
    textInput({
      key: "sel-opts", label: "Options (comma)", value: Array.isArray(props.options) ? props.options.join(", ") : "", disabled,
      onCommit: raw => write({ options: raw.split(",").map(s => s.trim()).filter(Boolean) }),
    }),
  ];
}

const EDITORS = {
  icon: ["Icon", iconFields], image: ["Image", imageFields], avatar: ["Avatar", avatarFields],
  input: ["Input", inputFields], divider: ["Divider", dividerFields], table: ["Table", tableFields],
  progress: ["Progress", progressFields], slider: ["Slider", sliderFields], switch: ["Switch", switchFields], select: ["Select", selectFields],
};

/** @param {Context} ctx @param {any} target */
export function renderContent(ctx, target) {
  const editor = target.kind === "artboard-node" && Object.hasOwn(EDITORS, target.node.type) ? EDITORS[target.node.type] : null;
  return editor ? ctx.section("content", /** @type {string} */ (editor[0]), /** @type {any} */ (editor[1])(ctx, target)) : null;
}
