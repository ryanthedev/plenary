// @ts-check
// The Design Sheet: what the desktop keeps in the dock and the inspector, as tabs of the phone's bottom sheet.
import { h, replace } from "./dom.js";

/** @typedef {"inspector" | "outline" | "components" | "tokens" | "design-md"} SheetTab */
/** @type {readonly { id: SheetTab, label: string }[]} */
const TABS = Object.freeze([
  { id: "inspector", label: "Inspector" },
  { id: "outline", label: "Outline" },
  { id: "components", label: "Components" },
  { id: "tokens", label: "Tokens" },
  { id: "design-md", label: "DESIGN.md" },
]);

/**
 * @param {object} deps
 * @param {ReturnType<typeof import("./design-inspector.js").createDesignInspector>} deps.inspector
 * @param {ReturnType<typeof import("./outline-dock.js").createOutlineDock>} deps.dock
 * @param {(target: any) => HTMLElement} deps.quickControls  the large controls above the full inspector
 * @param {() => void} deps.onChange
 */
export function createDesignSheet({ inspector, dock, quickControls, onChange }) {
  /** @type {SheetTab} */
  let tab = "inspector";
  // These stay in the page from one render to the next, so scrolling, a draft and an open picker stay with them.
  const quick = h("div.design-sheet-quick"), full = h("div.design-sheet-inspector", { role: "group", "aria-label": "All properties" });
  const inspectorPane = h("div.scroll.design-sheet-pane", { role: "tabpanel", "aria-label": "Inspector" }, quick, full);
  const dockPane = h("div.design-sheet-pane", { role: "tabpanel" });
  const buttons = TABS.map(t => h("button.design-sheet-tab", { type: "button", role: "tab", "data-design-sheet-tab": t.id, onclick: () => show(t.id) }, t.label));
  const el = h("div.design-sheet", { "data-design-sheet": "1" },
    h("div.design-sheet-tabs", { role: "tablist", "aria-label": "Design" }, buttons), inspectorPane, dockPane);

  /** @param {SheetTab} next */
  function show(next) {
    if (next === tab) return;
    tab = next;
    if (next !== "inspector") dock.setTab(next);
    onChange();
  }

  return {
    el,
    show,
    getTab: () => tab,
    key: () => `${tab}|${tab === "inspector" ? inspector.key() : dock.key()}`,
    /** @returns {boolean} false when a field in use held the render back */
    render() {
      TABS.forEach((t, i) => {
        buttons[i].setAttribute("aria-selected", String(t.id === tab));
        buttons[i].classList.toggle("on", t.id === tab);
      });
      inspectorPane.hidden = tab !== "inspector";
      dockPane.hidden = tab === "inspector";
      if (tab !== "inspector") {
        dockPane.setAttribute("aria-label", TABS.find(t => t.id === tab)?.label ?? "");
        if (dock.getTab() !== tab) dock.setTab(tab);
        return dock.render(dockPane, { embedded: true });
      }
      const active = document.activeElement, typing = Boolean(active && quick.contains(active) && /^(INPUT|SELECT)$/.test(active.tagName));
      if (!typing) {
        const target = inspector.resolveTarget();
        replace(quick, target ? quickControls(target) : null);
      }
      return inspector.render(full, { embedded: true }) && !typing;
    },
  };
}
