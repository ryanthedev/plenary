// @ts-check
// The dock's Components tab: what every artboard of the board defines, insert, and named variants.
import { h } from "./dom.js";
import { icon } from "./icons.js";

/** @typedef {import("./component-actions.js").ComponentActions} ComponentActions */
/**
 * @typedef {object} VariantDraft  the open variant form
 * @property {string} row  the component it belongs to
 * @property {string | null} variant  null: a new one
 * @property {string} name
 * @property {string} target  the layer of the definition it changes
 * @property {{ text?: string, fill?: string, color?: string, visible?: boolean }} fields  only what was touched
 */

/** The override a variant form stands for: only the touched fields. @param {VariantDraft["fields"]} fields @returns {Record<string, any>} */
export function variantOverride({ text, fill, color, visible }) {
  const style = { ...(fill?.trim() ? { fill: fill.trim() } : {}), ...(color?.trim() ? { color: color.trim() } : {}) };
  return {
    ...(text !== undefined ? { text } : {}),
    ...(Object.keys(style).length ? { style } : {}),
    ...(visible !== undefined ? { visible } : {}),
  };
}

const plural = (/** @type {number} */ n, /** @type {string} */ word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const fillText = (/** @type {unknown} */ v) => (typeof v === "string" ? v : "");

/**
 * @param {object} deps
 * @param {ComponentActions | null} deps.actions
 * @param {() => void} [deps.makeComponent]
 * @param {() => boolean} [deps.canMakeComponent]
 * @param {() => void} deps.changed  draw the panel again, now
 */
export function createComponentLibrary({ actions, makeComponent, canMakeComponent = () => false, changed }) {
  /** @type {Set<string>} */
  const open = new Set();
  /** @type {Map<string, string>} the variant each component is inserted as */
  const chosen = new Map();
  /** @type {VariantDraft | null} */
  let draft = null;
  let saving = false;

  /** @param {string} artboardId @param {string} componentId */
  const definition = (artboardId, componentId) => actions?.definition(artboardId, componentId) ?? null;

  /** @param {() => Promise<boolean>} write @returns {Promise<boolean>} */
  async function run(write) {
    if (saving) return false;
    saving = true;
    changed();
    try { return await write(); } finally { saving = false; changed(); }
  }

  /** @param {ComponentActions} api @param {string} artboardId @param {string} componentId @param {string} row */
  function variantForm(api, artboardId, componentId, row) {
    const form = draft, component = definition(artboardId, componentId);
    if (!form || form.row !== row || !component) return null;
    const layers = Object.values(component.nodes).filter(n => !n.isDeleted);
    if (!Object.hasOwn(component.nodes, form.target)) form.target = component.rootId;
    const node = component.nodes[form.target];
    const before = form.variant === null ? undefined : component.variants?.[form.variant]?.[form.target];
    const shown = {
      text: form.fields.text ?? before?.text ?? node.text ?? "",
      fill: form.fields.fill ?? fillText(before?.style?.fill ?? node.style?.fill),
      color: form.fields.color ?? fillText(before?.style?.color ?? node.style?.color),
      visible: form.fields.visible ?? before?.visible ?? node.visible !== false,
    };
    const save = () => {
      const patch = variantOverride(form.fields), creating = form.variant === null;
      void run(() => api.saveVariant(artboardId, componentId, form.name, Object.keys(patch).length ? { [form.target]: patch } : {}, { create: creating }))
        .then(ok => { if (ok && draft === form) { draft = null; changed(); } });
    };
    const field = (/** @type {"text" | "fill" | "color"} */ key, /** @type {string} */ label) => h("label.comp-field", {}, h("span", {}, label),
      h("input.field", {
        type: "text", value: shown[key], "data-variant-field": key, "data-focus-key": `variant:${key}`,
        oninput: e => { form.fields[key] = e.target.value; },
        onkeydown: e => { if (e.key === "Enter") { e.preventDefault(); save(); } },
      }));
    return h("div.comp-form", { "data-variant-form": form.variant ?? "" },
      form.variant === null
        ? h("label.comp-field", {}, h("span", {}, "Name"), h("input.field", {
          type: "text", value: form.name, maxlength: "60", placeholder: "hover", "data-variant-name": "1", "data-focus-key": "variant:name",
          oninput: e => { form.name = e.target.value; },
          onkeydown: e => { if (e.key === "Enter") { e.preventDefault(); save(); } },
        }))
        : h("div.comp-form-title", {}, `Edit ${form.variant}`),
      h("label.comp-field", {}, h("span", {}, "Layer"), h("select.field", {
        value: form.target, "data-variant-target": "1", "data-focus-key": "variant:target",
        onchange: e => { form.target = e.target.value; form.fields = {}; changed(); },
      }, layers.map(n => h("option", { value: n.id, selected: n.id === form.target }, n.name || n.id)))),
      node.text !== undefined || node.type === "text" ? field("text", "Text") : null,
      field("fill", "Fill"),
      field("color", "Color"),
      h("label.comp-check", {}, h("input", {
        type: "checkbox", checked: shown.visible, "data-variant-field": "visible",
        onchange: e => { form.fields.visible = e.target.checked; },
      }), "Visible"),
      h("div.comp-acts", {},
        h("button.btn.primary", { type: "button", disabled: saving, "data-variant-save": "1", onclick: save }, form.variant === null ? "Create variant" : "Save"),
        h("button.btn", { type: "button", "data-variant-cancel": "1", onclick: () => { draft = null; changed(); } }, "Cancel")));
  }

  /**
   * @param {ComponentActions} api @param {import("./component-actions.js").ComponentSource} source
   * @param {import("./component-actions.js").ComponentSource["components"][number]} component @param {boolean} canInsert
   */
  function componentRow(api, source, component, canInsert) {
    const { artboardId } = source, row = `${artboardId}:${component.id}`, isOpen = open.has(row);
    if (!component.variants.includes(chosen.get(row) ?? component.defaultVariant)) chosen.delete(row);   // it was deleted: one made later under its name isn't the one picked
    const variant = chosen.get(row) ?? component.defaultVariant;
    const authored = definition(artboardId, component.id)?.variants ?? {};
    return h("div.comp-row", { "data-component-row": row },
      h("div.comp-head", {},
        h("button.outline-twisty", {
          type: "button", "aria-expanded": String(isOpen), "aria-label": `Variants of ${component.name}`, "data-component-open": row, "data-focus-key": `open:${row}`,
          onclick: () => { if (isOpen) open.delete(row); else open.add(row); changed(); },
        }, icon(isOpen ? "chevronDown" : "chevronRight", { size: 12 })),
        h("span.comp-name", { title: component.name }, component.name),
        h("span.comp-count", { "data-component-variants": String(component.variants.length) }, plural(component.variants.length, "variant"))),
      h("div.comp-acts", {},
        component.variants.length > 1
          ? h("select.field", {
            value: variant, "aria-label": `Variant of ${component.name} to insert`, "data-component-variant": row, "data-focus-key": `pick:${row}`,
            onchange: e => { chosen.set(row, e.target.value); },
          }, component.variants.map(v => h("option", { value: v, selected: v === variant }, v)))
          : null,
        h("button.btn", {
          type: "button", disabled: !canInsert || saving, "data-component-insert": row, "aria-label": `Insert ${component.name}`,
          title: canInsert ? `Insert ${component.name} into the selected artboard` : "Select the artboard to insert into",
          onclick: () => {
            const now = chosen.get(row) ?? component.defaultVariant;   // as the picker shows it: each render drops a choice that is gone
            void run(() => api.insert(artboardId, component.id, now === component.defaultVariant ? undefined : now));
          },
        }, "Insert")),
      isOpen
        ? h("div.comp-variants", { role: "list", "aria-label": `Variants of ${component.name}` },
          component.variants.map(name => h("div.comp-variant", { role: "listitem", "data-variant-row": name },
            h("span.comp-name", {}, name),
            name === component.defaultVariant ? h("span.comp-badge", { title: "Instances without a variant use this one, so it can't be changed or deleted here" }, "Default") : null,
            name !== component.defaultVariant && Object.hasOwn(authored, name)
              ? h("button.tb.outline-act", {
                type: "button", title: `Edit ${name}`, "aria-label": `Edit variant ${name}`, "data-variant-edit": name,
                onclick: () => { draft = { row, variant: name, name, target: definition(artboardId, component.id)?.rootId ?? "", fields: {} }; changed(); },
              }, icon("edit", { size: 12 }))
              : null,
            name !== component.defaultVariant
              ? h("button.tb.outline-act", {
                type: "button", disabled: saving, title: `Delete ${name}`, "aria-label": `Delete variant ${name}`, "data-variant-delete": name,
                onclick: () => {
                  if (draft?.row === row && draft.variant === name) draft = null;
                  void run(async () => {
                    const gone = await api.deleteVariant(artboardId, component.id, name);
                    if (gone && chosen.get(row) === name) chosen.delete(row);
                    return gone;
                  });
                },
              }, icon("trash", { size: 12 }))
              : null)),
          draft?.row === row
            ? variantForm(api, artboardId, component.id, row)
            : h("button.btn", {
              type: "button", "data-variant-new": row,
              onclick: () => { draft = { row, variant: null, name: "", target: definition(artboardId, component.id)?.rootId ?? "", fields: {} }; changed(); },
            }, "New variant"))
        : null);
  }

  function render() {
    const api = actions;
    if (!api) return h("div.dock-empty", { "data-components-panel": "1" }, "Components aren't available here.");
    const sources = api.list(), canInsert = api.activeArtboard() !== null;
    const any = sources.some(s => s.components.length), pending = sources.some(s => s.status !== "ready");
    return h("div.dock-components", { "data-components-panel": "1" },
      makeComponent
        ? h("button.btn", {
          type: "button", disabled: !canMakeComponent(), "data-component-make": "1",
          title: canMakeComponent() ? "Make a component of the selected layer" : "Select a layer inside an artboard first",
          onclick: () => makeComponent(),
        }, icon("component", { size: 13 }), "Make component")
        : null,
      sources.filter(s => s.status !== "ready" || s.components.length).map(source =>
        h("section.comp-source", { "data-component-source": source.artboardId, "data-source-status": source.status, "aria-label": `Components in ${source.title}` },
          h("div.comp-source-title", {}, source.title),
          source.status === "loading" ? h("div.dim", { role: "status" }, "Loading this design…") : null,
          source.status === "failed" ? h("div.tok-err", { role: "alert" }, "This design could not be loaded, so its components aren't listed.") : null,
          source.components.map(c => componentRow(api, source, c, canInsert)))),
      !any && !pending ? h("div.dock-empty", { "data-components-empty": "1" }, "No components yet. Select a layer inside an artboard and make it a component.") : null);
  }

  return { render };
}
