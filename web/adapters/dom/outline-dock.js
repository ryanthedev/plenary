// @ts-check
/**
 * @module web/adapters/dom/outline-dock
 * Collapsible Left Dock: hosts four tabs, Outline (`outline-tree.js`), Components (`component-library.js`), Tokens
 * (`tokens-panel.js`) and DESIGN.md (`design-md-panel.js`), and holds what they share: rendering, focus and scrolling.
 */

import { createComponentLibrary } from "./component-library.js";
import { createDesignMdPanel } from "./design-md-panel.js";
import { tokenRevision } from "./design-revision.js";
import { h, replace } from "./dom.js";
import { icon } from "./icons.js";
import { createOutlineTree } from "./outline-tree.js";
import { createTokensPanel } from "./tokens-panel.js";

export { tokenCategory } from "../../core/design-tokens.js";
export { TOKENS_MAX_BYTES, mergeTokensObject, tokensPayloadBytes, validateTokenDraft } from "./tokens-panel.js";
export {
  astChildIndex,
  buildOutlineModel,
  canDropArtboardNode,
  filterOutline,
  flattenVisibleOutline,
  planNativeReorder,
  resolveArtboardDrop,
} from "./outline-tree.js";

/** @typedef {import("./component-actions.js").AstState} AstState */
/** @typedef {import("./outline-tree.js").ArtboardPreset} ArtboardPreset */
/** @typedef {"outline" | "components" | "tokens" | "design-md"} DockTab */

/** @type {readonly { id: DockTab, label: string }[]} */
const TABS = [
  { id: "outline", label: "Outline" },
  { id: "components", label: "Components" },
  { id: "tokens", label: "Tokens" },
  { id: "design-md", label: "DESIGN.md" },
];
/** What names a control across renders, so focus can go back to it. */
const FOCUS_KEYS = ["data-focus-key", "data-outline-key", "data-token-input", "data-dock-tab"];

/** @param {any} root @param {(el: any) => boolean} test @returns {any} */
function findWithin(root, test) {
  for (const child of root.children ?? []) {
    const hit = test(child) ? child : findWithin(child, test);
    if (hit) return hit;
  }
  return null;
}

/**
 * Create the Left Outline / Components / Tokens / DESIGN.md Dock controller.
 * @param {{
 *   session: any,
 *   getAst: (artboardId: string) => any,
 *   getAstHash: (artboardId: string) => string | null,
 *   getNodeSelection: () => any,
 *   selectElement: (elementId: string) => void,
 *   selectArtboardNode: (artboardId: string, nodeId: string) => void,
 *   writeAst: (source: any, transform: (base: any, peer: string) => any) => Promise<void>,
 *   onHide?: () => void,
 *   onChange?: () => void,
 *   toast?: (msg: string, ms?: number) => void,
 *   getAstState?: (artboardId: string) => AstState,
 *   components?: import("./component-actions.js").ComponentActions | null,
 *   makeComponent?: () => void,
 *   canMakeComponent?: () => boolean,
 *   newArtboard?: (preset: ArtboardPreset) => void,
 *   artboardPresets?: readonly ArtboardPreset[],
 *   prefs?: { get(k: string): string | null, set(k: string, v: string): void } | null,
 *   canvas?: HTMLCanvasElement | null,
 *   saveFile?: (name: string, text: string, type: string) => void,
 * }} deps
 */
export function createOutlineDock({
  session,
  getAst,
  getAstHash,
  getNodeSelection,
  selectElement,
  selectArtboardNode,
  writeAst,
  onHide = () => {},
  onChange = () => {},
  toast = () => {},
  getAstState = id => {
    const ast = getAst(id), hash = getAstHash(id);
    return ast && hash ? { status: "ready", ast, hash } : { status: "loading", ast: null, hash };
  },
  components = null,
  makeComponent,
  canMakeComponent,
  newArtboard,
  artboardPresets = [],
  prefs = null,
  canvas = null,
  saveFile,
}) {
  /** @type {DockTab} */
  let activeTab = "outline";
  /** What is on the page: where, in which form, and the parts that outlive a render. @type {{ host: any, embedded: boolean, tab: DockTab, body: any, tree: any } | null} */
  let shown = null;
  /** @type {Partial<Record<DockTab, number>>} */
  const scrolls = {};
  /** @type {string | null} the control to focus after the next render */
  let focusNext = null;
  let rendering = false, again = false;

  /** A change made in the dock: show it now, even beside a focused field, then tell the page. */
  function changed() {
    if (shown) render(shown.host, { embedded: shown.embedded, force: true });
    onChange();
  }
  const library = createComponentLibrary({ actions: components, makeComponent, canMakeComponent, changed });
  const focusAfter = (/** @type {string} */ key) => { focusNext = key; };

  const outline = createOutlineTree({
    session, getAst, getAstHash, getAstState, getNodeSelection, selectElement, selectArtboardNode, writeAst,
    onChange, changed, focusAfter, toast, newArtboard, artboardPresets,
  });
  const tokens = createTokensPanel({ session, onChange, changed, focusAfter, onKeepTheirs: () => designMd.discardDraft(), prefs, canvas, saveFile });
  const designMd = createDesignMdPanel({ session, changed, tokens });

  /** Changes when what the dock shows may have: cheap enough for every frame. */
  function key() {
    const { board } = session.eds;
    const parts = [activeTab, tokenRevision(board.doc.appState?.herdr?.tokens), (session.settingsRefused ?? []).map((/** @type {any} */ r) => `${r.code}${r.ready ? 1 : 0}`).join(","), session.canWriteStream("board")];
    if (activeTab === "outline" || activeTab === "components") {
      if (activeTab === "components") parts.push(components?.revision ?? 0);
      parts.push(outline.key());
    }
    return parts.join("|");
  }

  /** @param {any} host @param {{ embedded?: boolean, force?: boolean }} [o] @returns {boolean} false when a field in use held the render back */
  function render(host, { embedded = false, force = false } = {}) {
    const active = document.activeElement, focused = active && host.contains(active) ? active : null;
    const typing = focused !== null && /^(INPUT|TEXTAREA)$/.test(focused.tagName);
    if (!force && shown?.host === host && shown.embedded === embedded && shown.tab === activeTab && (typing || tokens.isPickerDragging() || outline.isDragging())) {
      if (activeTab !== "outline" || !shown.tree || focused?.getAttribute("data-outline-filter") !== "1") return false;
      replace(shown.tree, outline.renderTree());
      return true;
    }
    if (rendering) { again = true; return true; }   // a field that leaves the page blurs, and that may end a rename
    rendering = true;
    if (shown && shown.body.isConnected !== false) scrolls[shown.tab] = shown.body.scrollTop;
    const wanted = focusNext ?? (focused ? FOCUS_KEYS.map(k => focused.getAttribute(k)).find(Boolean) ?? null : null);
    focusNext = null;

    const tabBar = embedded ? null : h("div.design-dock-tabs", { role: "tablist", "aria-label": "Outline dock tabs" },
      TABS.map(t => h("button.design-dock-tab" + (activeTab === t.id ? ".on" : ""), {
        type: "button",
        role: "tab",
        "aria-selected": String(activeTab === t.id),
        "data-dock-tab": t.id,
        onclick: () => setTab(t.id),
      }, t.label)),
      h("button.tb.design-close-btn", {
        type: "button",
        title: "Hide design panels (⌘\\)",
        "aria-label": "Hide design panels",
        onclick: () => onHide(),
      }, icon("close", { size: 14 })));

    const tree = activeTab === "outline" ? outline.render() : null;
    const tab = activeTab;
    const body = h("div.design-dock-body", { onscroll: () => { if (shown?.body === body) scrolls[tab] = body.scrollTop; } }, tree?.el
      ?? (activeTab === "components" ? library.render() : activeTab === "tokens" ? tokens.render() : designMd.render()));
    shown = { host, embedded, tab: activeTab, body, tree: tree?.tree ?? null };
    replace(host, tabBar, body);
    body.scrollTop = scrolls[activeTab] ?? 0;
    // A kept picker came along, its slider still the one in use; any other control is found again by name.
    const next = focused && host.contains(focused) ? focused
      : wanted === null ? null : findWithin(host, el => FOCUS_KEYS.some(k => el.getAttribute?.(k) === wanted));
    if (next) {
      next.focus({ preventScroll: true });
      if (wanted?.startsWith("rename:")) next.select?.();
      else if (focused && next !== focused && "selectionStart" in focused && "selectionEnd" in focused && typeof focused.selectionStart === "number") next.setSelectionRange?.(focused.selectionStart, focused.selectionEnd);
    }
    rendering = false;
    if (again) { again = false; render(host, { embedded, force: true }); }
    return true;
  }

  /** @param {DockTab} tab */
  function setTab(tab) {
    if (!TABS.some(t => t.id === tab)) return;
    if (tab !== activeTab) { tokens.closePicker(); outline.cancelRename(); }
    activeTab = tab;
    changed();
  }

  return {
    render,
    key,
    getTab: () => activeTab,
    setTab,
    getDesignMdDraft: designMd.getDraft,
  };
}
