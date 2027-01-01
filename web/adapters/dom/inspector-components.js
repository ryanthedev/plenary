// @ts-check
// A component instance in the Design Inspector: its variant, what it overrides, and the variants of its component.
import { mergePatchObject } from "../../../packages/core/ui-ast.js";
import { clearInstanceOverride, detachNodeInstance, setInstanceOverride, setInstanceVariant } from "./artboard-author.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";

/** @typedef {import("./design-inspector.js").InspectorContext} Context */
const FILLS = [["style", "fill"], ["style", "background"]];
const TEXTS = new Set(["text", "button", "badge"]);

/** What `overrides` says about a node of the definition: under its slot, then under its id. @param {any} overrides @param {any} node */
const about = (overrides, node) => {
  const parts = [node.slot, node.id].filter(key => key && overrides && Object.hasOwn(overrides, key)).map(key => overrides[key]);
  return parts.reduce((all, part) => mergePatchObject(all, part), {});
};
const fillOf = style => style?.fill ?? style?.background;

/** @param {Context} ctx */
function makeComponentRow(ctx) {
  const { makeComponent, canMakeComponent, disabled } = ctx;
  if (!makeComponent || ctx.isRoot) return null;
  return ctx.section("component", "Component", h("button.c.insp-export-btn", {
    type: "button", disabled: disabled || !canMakeComponent(), title: "Make component (⌘⌥K)", "data-insp-make-component": "1", onclick: () => makeComponent(),
  }, icon("component", { size: 13 }), "Make component", h("span.insp-kbd", {}, "⌘⌥K")));
}

/** @param {Context} ctx @param {any} target @param {any} component */
function variantTools(ctx, target, component) {
  const { components, state, disabled, textInput, changed } = ctx, { node, el } = target;
  if (!components) return null;
  const fallback = component.defaultVariant ?? "default", current = node.variant ?? fallback, isDefault = current === fallback;
  const overridden = Boolean(node.overrides && Object.keys(node.overrides).length), off = disabled || state.savingVariant;
  /** @param {() => Promise<unknown>} work */
  const run = async work => {
    state.savingVariant = true;
    changed();
    try { await work(); } finally { state.savingVariant = false; changed(); }
  };
  /** Save as `name`, then show the instance as that variant: what it overrode is the variant's now. @param {string} name @param {Record<string, any>} patch @param {boolean} create */
  const save = (name, patch, create) => run(async () => {
    if (await components.saveVariant(el.id, node.componentId, name, patch, { create, instance: node.id }) && create) state.variantName = "";
  });
  const create = () => {
    const name = state.variantName.trim();
    if (!name) { ctx.errors["variant-name"] = "Name the variant"; changed(); return; }
    save(name, mergePatchObject(component.variants?.[current] ?? {}, node.overrides ?? {}), true);
  };
  return h("div.insp-sub", {},
    textInput({
      key: "variant-name", label: "New variant", value: state.variantName, disabled: off, placeholder: "Name",
      title: "Starts as this instance looks now", onCommit: name => { state.variantName = name; },
    }),
    h("div.insp-row-wrap", {},
      h("button.c", { type: "button", disabled: off, title: "Save how this instance looks as a new variant", "data-insp-variant-create": "1", onclick: create }, "Create"),
      h("button.c", {
        type: "button", disabled: off || isDefault || !overridden, "data-insp-variant-update": "1",
        title: isDefault ? "The default variant is protected" : overridden ? `Move this instance's overrides into "${current}"` : "This instance overrides nothing",
        onclick: () => save(current, node.overrides, false),
      }, "Update"),
      h("button.c", {
        type: "button", disabled: off || isDefault, "data-insp-variant-delete": "1",
        title: isDefault ? "The default variant is protected" : `Delete "${current}". Its instances go back to the default.`,
        onclick: () => run(() => components.deleteVariant(el.id, node.componentId, current)),
      }, icon("trash", { size: 12 }), "Delete")));
}

/** @param {Context} ctx @param {any} target */
export function renderComponent(ctx, target) {
  if (target.kind !== "artboard-node") return null;
  if (target.node.type !== "instance") return makeComponentRow(ctx);
  const { commitArtboard, disabled, select, textInput, colorTrigger, section } = ctx;
  const { node, ast } = target, component = ast.components?.[node.componentId] ?? null;
  const fallback = component?.defaultVariant ?? "default", names = Object.keys(component?.variants ?? {}).filter(name => name !== fallback);
  const variant = component?.variants?.[node.variant ?? fallback];
  const nodes = Object.values(component?.nodes ?? {}).filter(n => n && !n.isDeleted), root = component?.nodes?.[component.rootId] ?? null;
  const clear = (n, paths) => commitArtboard(target, (b, p) =>
    [n.id, n.slot].filter(Boolean).reduce((next, key) => clearInstanceOverride(next, node.id, key, paths, p), b));
  /** @param {any} n @param {string} what @param {string[][]} paths @param {string} attr */
  const clearButton = (n, what, paths, attr) => h("button.c", {
    type: "button", disabled, title: `Clear the ${what} override`, "aria-label": `Clear ${what} override for ${n.name || n.id}`, [attr]: n.id, onclick: () => clear(n, paths),
  }, icon("close", { size: 10 }));

  return section("component", "Component",
    h("div.insp-comp-head", { "data-insp-component": node.componentId },
      h("span.insp-comp-badge", { "data-insp-component-badge": "1" }, icon("component", { size: 13 }), h("span", {}, component?.name || node.componentId)),
      h("button.c.insp-detach-btn", {
        type: "button", disabled, title: "Detach instance into editable nodes", "aria-label": "Detach Instance", "data-insp-detach": "1",
        onclick: () => commitArtboard(target, (b, p) => detachNodeInstance(b, node.id, p)),
      }, icon("detach", { size: 12 }), "Detach")),
    component ? select({
      label: "Variant", aria: "Component variant", attr: "data-insp-variant", disabled, value: node.variant === fallback ? "" : node.variant ?? "",
      options: [["", "Default"], ...names.map(name => [name, name])],
      onCommit: name => commitArtboard(target, (b, p) => setInstanceVariant(b, node.id, name || undefined, p)),
    }) : null,
    component ? variantTools(ctx, target, component) : null,
    nodes.filter(n => TEXTS.has(n.type)).map(n => {
      const own = about(node.overrides, n).text;
      return h("div.insp-override", {},
        textInput({
          key: `override-${n.id}`, label: `Override: ${n.name || n.id}`, aria: `Override text for ${n.name || n.id}`, disabled,
          value: own ?? about(variant, n).text ?? n.text ?? "", attrs: { "data-insp-override-text": n.id },
          onCommit: text => commitArtboard(target, (b, p) => setInstanceOverride(b, node.id, n.id, { text }, p)),
        }),
        own === undefined ? null : clearButton(n, "text", [["text"]], "data-insp-override-text-clear"));
    }),
    root ? [root, ...nodes.filter(n => n !== root && fillOf(n.style) !== undefined)].map(n => {
      const own = fillOf(about(node.overrides, n).style);
      return h("div.insp-override", {},
        h("div.insp-sel-wrap", {},
          h("span.insp-num-lab", {}, `Fill: ${n.name || (n === root ? "Component" : n.id)}`),
          colorTrigger({
            id: `override-fill-${n.id}`, label: `Override fill for ${n.name || n.id}`, disabled, attrs: { "data-insp-override-fill": n.id },
            value: own ?? fillOf(about(variant, n).style) ?? fillOf(n.style) ?? "transparent",
            onPick: fill => commitArtboard(target, (b, p) => setInstanceOverride(b, node.id, n.id, { style: { fill } }, p)),
          })),
        own === undefined ? null : clearButton(n, "fill", FILLS, "data-insp-override-fill-clear"));
    }) : null);
}
