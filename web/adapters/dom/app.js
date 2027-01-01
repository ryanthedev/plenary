// @ts-check
/**
 * @module web/adapters/dom/app
 * Canvas board DOM adapter: wires the core `Session` (`web/core/session.js`), Canvas2D renderer
 * (`./paint.js`), collaboration overlay (`./collab/ui.js`), inspector ribbon (`./panel.js`),
 * importers (`./importers.js`), board dialogs (`./board-dialogs.js`), and responsive mobile dock/sheets.
 *
 * Every mutation goes through `session.act` / `setTool` / `key`; nothing here touches the
 * wire protocol, transport, or authentication (`web/main.js`, the composition root, wires those).
 */

import { captureFocus, restoreFocus } from "./focus.js";
import { trapFocus, hasActiveOverlay } from "./a11y.js";
import { parsePanel, serializePanel, applyPanel, panelLayout, dragWidth, panelSections } from "../../../packages/core/panel.js";
import { isLabel, layerOf, makeElement } from "../../../packages/core/model.js";
import { findPrototypeTarget, listNamedFrames, viewsOf, addView, deleteView, resolveLocalLayers, captureCurrentView, stepViewIndex } from "../../../packages/core/views.js";
import { cardSurfaceKey } from "../../../packages/core/render.js";
import { parseLinkCardUrl, parseLinkCardFromElement, elementLinkTarget, parsePrototypeLink, safeHttpUrl } from "../../../packages/core/link-card.js";
import { parseEmbedFromElement, embedPlayButtonRect } from "../../../packages/core/embed.js";
import { buildTemplateScene, getTemplate } from "../../../packages/core/templates.js";
import { buildTableElements } from "../../../packages/core/metadata.js";
import { paint, imageCache, THEMES, FACES, color as safeColor, cappedDpr } from "./paint.js";
import { ink as resolveInk } from "../../../packages/core/render.js";
import { applyThemeToDom, prefersDarkScheme } from "./theme.js";
import { RASTER, VIDEO_MIME, createImporters } from "./importers.js";
import { createBoardDialogs } from "./board-dialogs.js";
import { restoreVersionSnapshot } from "./version-restore.js";
import { createFocusRestorer } from "./focus-restore.js";
import { toolsFor, viewKey, pillFor, pillTitleFor, connectionBanner, expiryNotice, shouldProbe, RESUME_PROBE_MS } from "../../core/roles.js";

/**
 * Resume-probe jitter windows (ms) keyed by role class (`presenter` reconnects fast; `other` spreads waves).
 * @type {Readonly<{ presenter: number, other: number }>}
 */
export const PROBE_JITTER_MS = Object.freeze({ presenter: 2000, other: 15_000 });
/**
 * Return the resume-probe jitter window (ms) for `role` (`"presenter"` | `"annotator"` | `"viewer"` | null).
 * @param {string | null | undefined} role
 * @returns {number}
 */
export const probeJitterMs = role => (role === "presenter" ? PROBE_JITTER_MS.presenter : PROBE_JITTER_MS.other);
import { renderPanel, availableFor, loadLibrary, saveLibrary, propsModel } from "./panel.js";
import { shouldExpandRibbon, FRAME_PRESETS, UI_ARTBOARD_PRESETS, designSelectionKind, designChromeVisibility } from "../../core/ribbon.js";
import { createTapPan } from "../../core/tap-pan.js";
import { canWrite as roleWrites } from "../../core/collab/limits.js";
import { h, $, replace } from "./dom.js";
import { mountShareDialog } from "./admin.js";
import { icon } from "./icons.js";
import { buildTimeline, updateTimelineInPlace, prefersReducedMotion } from "./timeline.js";
import { timelineSpans, timelineTracks, cuesOf } from "../../../packages/core/anim.js";
import { cancelActiveSampler } from "./color-picker.js";
import { pillPopover } from "./explain.js";
import { openShare } from "./share.js";
import { createShareModel } from "../../core/share.js";
import { startMove } from "./move.js";
import { probeMove } from "../../core/move.js";
import { mountCollab } from "./collab/ui.js";
import { collabFrame } from "./collab/frame.js";
import { createArtboardLayouts, nodeBoundsOf, withNode } from "./collab/node-bounds.js";
import { bottomOverlap } from "./collab/inset.js";
import { createVideoOverlay } from "./video-overlay.js";
import { drill, handleAt, handleCursor, handlePoint, handlesFor, parentNodeId, previewDrag, redlines, paintGuides, toggleFlex } from "./artboard-direct.js";
import {
  AST_MIME, copyNodes, createAstWriter, createUiArtboard, deleteNodes, duplicateNodes, editText, fitArtboard, nudgeNodes, parseClip, pasteNodes, pasteTarget,
  blankAst, defaultStarterAst, detachNodeInstance, makeComponent, renameNode, setInstanceVariant, shiftNodes, updateNodeProps, updateNodeStyle, wrapNodes,
} from "./artboard-edit.js";
import { createAstStore } from "./artboard-store.js";
import { componentNameOf, nodeCode, nodeCssText } from "./artboard-code.js";
import { openDialog as openModal } from "./dialogs.js";
import { createComponentActions } from "./component-actions.js";
import { createDesignSheet } from "./design-sheet.js";
import { createOutlineDock } from "./outline-dock.js";
import { createDesignInspector, exportArtboardCode, isArtboardNodeLocked } from "./design-inspector.js";
import { artboardOf } from "../../../packages/core/artboard.js";
import { createArtboardOverlay, foregroundDpr, projection } from "./artboard-overlay.js";
import { createInspectPanel } from "./artboard-inspect.js";
import { createPosterRefresher } from "./artboard-poster.js";
import { createEmbedOverlay } from "./embed-overlay.js";
import { consumePendingTemplate } from "./home.js";
import { createContextMenu, buildCanvasMenuItems } from "./context-menu.js";
import { createLongPressTracker, buildMobileSelectionActions, renderSelectionActionSheet, renderRenameBoardSheet, renderMobileDesignSheet } from "./mobile-sheets.js";
import { createSheetHistory } from "./mobile/sheet-history.js";
import { createViewsMenu } from "./views-menu.js";
import { createSettingsDialog } from "./settings-dialog.js";
import { createVersionsDialog } from "./versions-dialog.js";
import { openHelpDialog, closeHelpDialog, isHelpDialogOpen } from "./help-dialog.js";
import {
  loadSettings,
  saveSettings,
  resetSettings,
  resolveKeybind,
  resolveTheme,
  effectiveKeybinds,
  formatCombo,
  parseDeepLink,
  buildDeepLink,
} from "../../core/settings.js";
import { bounds, hitTest, toLocal } from "../../../packages/core/geometry.js";
import { HANDLE_GESTURES } from "../../../packages/core/editor.js";

const RAW_BOARD_ID_RE = /^(?:b-[a-z0-9]{8,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const CONTROL_BIDI_RE = /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/gu;

/**
 * Return true if `id` looks like a raw generated board identifier (e.g. `b-z7r15i5cc4rk28d9`).
 * @param {unknown} id
 * @returns {boolean}
 */
export function isRawBoardId(id) {
  return typeof id === "string" && RAW_BOARD_ID_RE.test(id.trim());
}

/**
 * Resolve the user-facing board title, never showing a raw generated ID when untitled.
 * @param {string | null | undefined} boardId
 * @param {string | null} [customTitle]
 * @returns {string}
 */
export function formatBoardTitle(boardId, customTitle = null) {
  const cleaned = typeof customTitle === "string" ? customTitle.replace(CONTROL_BIDI_RE, "").trim() : "";
  if (cleaned) return cleaned.slice(0, 200);
  if (!boardId || isRawBoardId(boardId)) return "Untitled board";
  return String(boardId);
}

/**
 * Format `document.title` for the active board.
 * @param {string} displayTitle
 * @returns {string}
 */
export function formatDocumentTitle(displayTitle) {
  return `${displayTitle || "Untitled board"} — Plenary`;
}

/** What a new UI artboard holds. @type {readonly (readonly ["starter" | "blank", string])[]} */
const artboardContents = [["starter", "Starter Template"], ["blank", "Blank"]];

/**
 * Mount the page on index.html's DOM.
 * @param {{ startSession: (o: { mine: string[], onChange: () => void }) => ReturnType<typeof import("../../core/session.js").createSession>,
 *           net: import("../../ports/net.js").Net, board: string, me: { user: string, name: string, role: string | null },
 *           prefs: import("../../ports/storage.js").Storage, theme?: string | null, notice?: string | null,
 *           collab?: ((S: any, o: { jumpTo(p: { x: number, y: number, scale?: number }): void } & Pick<Parameters<typeof import("../../core/collab/port.js").collabPort>[1], "nodeRectOf" | "artboardAst">) => any) | null,
 *           clock: import("../../ports/clock.js").Clock, expAt?: number | null,
 *           relogin?: { href: string, go(): void } | null, onLogout?: (() => void) | null, admin?: any, homeHref?: string | null,
 *           access?: any, newKey?: (() => string) | null, share?: any, move?: any,
 *           aiRuns?: import("../../ports/ai-runs.js").AiRunsPort | null,
 *           botConfigured?: (() => Promise<boolean>) | null,
 *           integrations?: import("../../ports/integrations.js").UserIntegrations | null,
 *           versions?: import("../../ports/versions.js").VersionsPort | null, trashShown?: () => boolean,
 *           boardTitle?: string | null, getBoardTitle?: (() => Promise<any>) | null,
 *           renameBoard?: ((title: string) => Promise<any>) | null }} o
 *   collab: the root's collab port factory (web/ports/collab.js; production and dev: web/adapters/collab/sync.js over
 *   the session). The collaboration UI (./collab/ui.js) mounts over it: avatars, emotes, cursors, selections, laser,
 *   previews, comment threads. Without it the page has none of that.
 *   trashShown: true while the Trash notice stands over the page (the board is in Trash): the refused-sign-in banner is then hidden, since signing in again cannot help.
 *   startSession: the root's createSession with everything but the page's own bits. prefs: the per-browser store
 *   (local storage; a failing store reads as empty). notice: shown once (sign-in, share link).
 *   clock: the root's clock port (banner countdowns, the hidden-tab timer, the collab UI). expAt: when the sign-in
 *   ends (ms on the clock's now() scale), null when unknown: the page warns EXPIRY_WARN_MS before it. relogin: where
 *   a refused or expiring page signs in again (href shown, go() remembers the board and leaves); null = no link (dev).
 *   homeHref: where the top bar's Home link goes (the Home screen); null = no link (dev rooms).
 * @returns {{ S: any, ui: any, net: any, collab: any, port: any, setTheme(t: string): void, openDialog(d: string): void, openShare(): any, setPanel(op: any): void, startComment(p: { x: number, y: number }): void }}
 */
export function mountApp({ startSession, net, board, me, prefs, theme: theme0 = null, notice = null, collab: collabPort = null, clock, expAt = null, relogin = null, onLogout = null, admin = null, homeHref = null, access = null, newKey = null, share = null, move = null, aiRuns = null, botConfigured = null, versions = null, integrations = null, trashShown = () => false, boardTitle = null, getBoardTitle = null, renameBoard = null }) {
  if (!clock || typeof clock.now !== "function" || typeof clock.mono !== "function") throw new Error("mountApp: the clock port is required");
  const get = k => { try { return prefs.get(k); } catch { return null; } };
  const put = (k, v) => { try { prefs.set(k, v); } catch {} };
  let userSettings = loadSettings(prefs);
  const initialTheme = theme0 === "dark" || theme0 === "light"
    ? theme0
    : resolveTheme(userSettings.defaultTheme, prefersDarkScheme());
  const ui = {
    theme: initialTheme,
    settings: userSettings,
    workspaceMode: /** @type {"draw" | "animate" | "present"} */ ("draw"),
    review: /** @type {"comment" | "markup" | null} */ (null),   // a review state inside Draw (setReview): its own input path, one at a time
    modeMenuOpen: false,
    statusOpen: false,
    timelineExpanded: false,
    panel: parsePanel(get("plenary.panel")), drawer: null, sheet: null, dialog: null, colorPicker: null, colorPickerState: { h: null, mode: "hex" }, library: loadLibrary(prefs),
    ribbon: { pinnedOpen: false, manualCollapsed: false, showAll: false, lastSelSig: "" },
    designChromeHidden: false,
    localView: { soloLayerId: null, activeViewId: null },
    // Inspect: a person who can't edit looks inside one artboard at a time. `id` is the one in focus, the only live one.
    inspect: { on: false, id: /** @type {string | null} */ (null) },
    renamingBoard: false,
    artboardContent: /** @type {"starter" | "blank"} */ ("starter"),
    mermaid: { src: "flowchart LR\n  A[Idea] --> B[Spec]\n  B --> C{Review?}\n  C -->|yes| D[Build]\n  C -->|no| B\n  D --> E[Ship]", elbow: true },
    embed: { url: "", error: "" },
    export: { format: "svg", scale: 2, page: "board", frameId: null },
  };
  const syncWorkspaceModeAttr = mode => {
    document.body?.setAttribute?.("data-workspace-mode", mode);
    document.documentElement?.setAttribute?.("data-workspace-mode", mode);
  };
  syncWorkspaceModeAttr(ui.workspaceMode);
  let currentBoardTitle = typeof boardTitle === "string" ? boardTitle.replace(CONTROL_BIDI_RE, "").trim() : null;
  let serverCanRename = null;
  const displayBoardTitle = () => formatBoardTitle(board, currentBoardTitle);
  const syncDocumentTitle = () => {
    try {
      if (document && typeof document === "object") document.title = formatDocumentTitle(displayBoardTitle());
    } catch {}
  };
  syncDocumentTitle();
  const resolveTitle = typeof getBoardTitle === "function"
    ? () => getBoardTitle()
    : (typeof admin?.getBoard === "function" ? () => admin.getBoard(board) : null);
  const doRenameBoard = typeof renameBoard === "function"
    ? t => renameBoard(t)
    : (typeof admin?.renameBoard === "function"
      ? t => admin.renameBoard(board, t)
      : (typeof admin?.updateBoard === "function" ? t => admin.updateBoard(board, { title: t }) : null));
  // The notes this person made on this board, kept per user (p8-one-linkv L8): the key follows the user the room says
  // this tab is (welcome.user), so after a same-tab switch to another user the emptied set never overwrites the old
  // user's stored one. Before the first welcome it is the sign-in's user.
  const mineKeyOf = user => `plenary.mine.${board}.${user}`;
  const mineKey = mineKeyOf(me.user);
  // designDirty: the design panels changed by themselves and only they redraw. designStale: a design loaded or was laid
  // out again, so whatever shows one redraws if its key says so.
  let chromeDirty = true, designDirty = false, designStale = false, syncMove = () => {};
  if (move && (typeof move.port?.options !== "function" || typeof move.clock?.mono !== "function")) throw new TypeError("mountApp: move must be { port: MovePort, clock, newKey? }");
  const isNarrowPhone = () => matchMedia("(max-width: 640px)").matches;
  const isPhone = () => isNarrowPhone() || matchMedia("(max-width: 1023px)").matches;
  const isCompactPhone = () => isNarrowPhone() || (isPhone() && matchMedia("(orientation: landscape) and (max-height: 520px)").matches);
  let mobileDefaultToolApplied = false;
  const S = startSession({
    mine: (() => { try { const v = JSON.parse(get(mineKey) ?? "[]"); return Array.isArray(v) ? v : []; } catch { return []; } })(),
    onChange: () => {
      if (!mobileDefaultToolApplied && S.chrome && isPhone()) {
        mobileDefaultToolApplied = true;
        if (S.tool !== "hand") S.setTool("hand");
      }
      chromeDirty = true;
      syncMove();
    },
  });
  S.eds.board.style.roughness = userSettings.roughDefault;
  S.eds.notes.style.roughness = userSettings.roughDefault;
  if (!ui.drawer && me.role === "annotator") ui.drawer = "notes";
  net.onFile(file => { S.receiveFiles({ [file.id]: file }); });
  // A picture that could not be saved for everyone (PROTOCOL.md § Blobs): it shows here, but nobody else will see it.
  const WHY = { quota: "the storage quota is full", forbidden: "you can't upload here", "too-large": "it is over 10 MB", "not-image": "it is not a PNG, JPEG, GIF or WebP", "gave-up": "the server could not be reached (still trying)", busy: "the server is busy (still trying)", limit: "too many uploads at once (still trying)" };
  net.onFail?.(({ code, retrying }) => toast(`The picture ${retrying ? "is not saved for others yet" : "was not saved for others"}: ${WHY[code] ?? code}`, 6000));

  const isCoarse = () => matchMedia("(pointer: coarse)").matches;
  const INK_KEYBOARD_PAD_PX = 24;
  let lastPointerTouch = false;
  let onViewportChange = () => {};
  // Sync Chrome-on-iOS / WKWebView visual viewport (dynamic toolbar & software keyboard) to CSS custom properties.
  const vv = globalThis.visualViewport;
  const syncVisualViewport = () => {
    const root = document.documentElement?.style;
    if (root) {
      if (vv && Number.isFinite(vv.height) && vv.height > 0) {
        root.setProperty("--vv-height", `${Math.round(vv.height)}px`);
        root.setProperty("--vv-top", `${Math.max(0, Math.round(vv.offsetTop || 0))}px`);
      } else {
        root.setProperty("--vv-height", "100dvh");
        root.setProperty("--vv-top", "0px");
      }
    }
    onViewportChange();
  };
  syncVisualViewport();
  if (vv && typeof vv.addEventListener === "function") {
    vv.addEventListener("resize", syncVisualViewport);
    vv.addEventListener("scroll", syncVisualViewport);
  }
  let closeMoreMenu = null;
  let closeMoreMenuNow = () => {};
  let closeModeMenu = null;
  /** @type {(focusTrigger?: boolean) => void} */
  let closeModeMenuNow = () => {};
  let closeStatusPanel = null;
  /** @type {(focusTrigger?: boolean) => void} */
  let closeStatusPanelNow = () => {};
  document.addEventListener("click", e => {
    closeMoreMenu?.(e);
    closeModeMenu?.(e);
    closeStatusPanel?.(e);
    if (ui.colorPicker && !isPhone()) {
      const inside = matchUp(e.target, x => hasClass(x, "color-popover") || Boolean(attrOf(x, "data-color-popover")));
      if (!inside) { cancelActiveSampler(); ui.colorPicker = null; chromeDirty = true; }
    }
  });
  const canvas = $("#board"), ink = $("#ink"), ctx = canvas.getContext("2d");
  const { captureOpener, restoreOpener, visibleControl } = createFocusRestorer({ isPhone, defaultFallback: canvas });
  const allFiles = () => ({ ...S.eds.notes.doc.files, ...S.eds.board.doc.files });

  // The open sheet's history entry (Back closes it): the page's own #sheet's, or the comment sheet's.
  const sheetHistory = createSheetHistory();

  // ── collaboration (p7-wire): the collab UI over the root's port, presence painted on its own canvas ──
  const videoOverlay = createVideoOverlay({ root: $("#canvas") });
  const embedOverlay = createEmbedOverlay({ root: $("#canvas") });
  // Verified designs, shared by everything on the page that reads or writes one.
  /** @type {{ rev: number, hashes: Set<string> }} */
  let designsInUse = { rev: -1, hashes: new Set() };
  const astStore = createAstStore(S, {
    inUse: () => {
      const { doc } = S.eds.board;
      if (designsInUse.rev !== doc.rev) designsInUse = { rev: doc.rev, hashes: new Set(doc.live().flatMap(el => artboardOf(el)?.astSha256 ?? [])) };
      return designsInUse.hashes;
    },
    onChange: () => { dirty = true; designStale = true; },
    onError: (hash, error) => {
      console.error("Cannot load artboard design", hash, error);
      toast("Could not load an artboard design. " + (error?.message ?? error), 5000);
    },
  });
  let artboardLayout = 0;   // bumps when what an artboard shows was laid out again: its comment pins follow
  const artboards = createArtboardOverlay($("#canvas"), S, () => { artboardLayout++; dirty = true; designStale = true; }, document, { store: astStore });
  const getArtboardAst = id => {
    const hash = getArtboardHash(id);
    if (!hash) return null;
    const ast = astStore.get(hash);
    // The Outline asks for every artboard. Past the store's limit only the one being worked on still loads, so a board of
    // any size settles instead of loading and dropping designs in turn.
    const wanted = nodeSelection?.el.id === id || (S.eds.board.sel.size === 1 && S.eds.board.sel.has(id)) || ui.inspect.id === id;
    if (!ast && !astStore.failed.has(hash) && (wanted || astStore.admits())) astStore.load(hash).catch(() => {});   // the store reports the failure and remembers it
    return ast;
  };
  const getArtboardHash = id => artboardOf(S.eds.board.doc.get(id))?.astSha256 ?? null;
  /** An artboard's design, or why there is none to show yet; asks for it. @param {string} id @returns {import("./component-actions.js").AstState} */
  const getAstState = id => {
    const ast = getArtboardAst(id), hash = getArtboardHash(id);
    if (ast && hash) return { status: "ready", ast, hash };
    return { status: hash && astStore.failed.has(hash) ? "failed" : "loading", ast: null, hash };
  };
  const selectCanvasElement = elId => {
    nodeSelection = null;
    const B = S.eds.board;
    const el = B.doc.get(elId);
    if (!el || el.isDeleted) return;
    // Sync scopeStack to ancestor frames + groups of the selected element
    const stack = [];
    let cur = el;
    const frames = [];
    while (cur?.frameId) {
      frames.unshift({ kind: "frame", id: cur.frameId });
      cur = B.doc.get(cur.frameId);
    }
    stack.push(...frames);
    if (Array.isArray(el.groupIds)) {
      for (let i = el.groupIds.length - 1; i >= 0; i--) {
        stack.push({ kind: "group", id: el.groupIds[i] });
      }
    }
    B.scopeStack = stack;
    S.active = "board";
    B.select([elId]);
    chromeDirty = true;
    dirty = true;
  };
  const selectCanvasArtboardNode = (artboardId, nodeId) => {
    const B = S.eds.board;
    const el = B.doc.get(artboardId);
    if (!el || el.isDeleted) return;
    S.active = "board";
    nodeExtras = null;
    B.select([artboardId]);
    const looked = artboards.lookup(artboardId, nodeId);
    if (looked) {
      nodeSelection = looked;
    } else {
      nodeSelection = unmeasured(el, nodeId) ?? nodeSelection;
    }
    chromeDirty = true;
    dirty = true;
  };
  let nodeSelection = null, nodeHover = null, nodePress = null, draft = null, saving = false;
  let altHeld=false, hoverPoint=null;
  const writeAst=createAstWriter(S,(source,error)=>{
    if (source.refused) source.refused(error);
    else if (source.text!==undefined) recoverDraft(source,error);
    else toast("Could not save artboard change. "+error.message,6000);
  },{store:astStore,onCommit:id=>posters.schedule(id)});
  const posters=createPosterRefresher(S,{store:astStore,clock,onError:error=>{
    console.error("Cannot refresh an artboard poster",error);
    toast("Could not refresh an artboard's poster. The previous one stays. "+error.message,5000);
  }});
  const canEditNode=()=>!ui.review && !S.markup && ui.workspaceMode!=="present" && S.canWriteStream("board") && !S.readOnly;
  // The artboard node everything reads is nodeSelection (the primary). Shift+click adds siblings to it; they belong to
  // that primary and go with it, whoever replaces it (a click, the outline, a remote delete).
  /** @type {{ el: string, primary: string, ids: string[] } | null} */
  let nodeExtras = null;
  const extraNodeIds = () => nodeSelection && nodeExtras?.el===nodeSelection.el.id && nodeExtras.primary===nodeSelection.row.nodeId
    ? nodeExtras.ids.filter(id=>nodeSelection.ast.nodes[id] && !nodeSelection.ast.nodes[id].isDeleted) : [];
  const selectedNodeIds = () => nodeSelection ? [nodeSelection.row.nodeId,...extraNodeIds()] : [];
  const nodeRects = elId => ({ get: id => artboards.nodeRectOf("board",elId,id) });
  /** Is the selection one or more nodes inside an artboard? Its root stands for the artboard itself, whose own commands apply. */
  const innerSelected = () => Boolean(nodeSelection) && nodeSelection.row.nodeId!==nodeSelection.ast.rootId;
  /** A design's node as a selection before (or without) a layout: what the design holds now, and no measured rows. */
  function unmeasured(el,nodeId) {
    const hash=getArtboardHash(el.id), ast=getArtboardAst(el.id), node=ast?.nodes[nodeId];
    return node ? { el, ast, hash, rows:[], row:{ nodeId, parentId:node.parentId ?? null, type:node.type, rect:{x:0,y:0,width:el.width,height:el.height}, isText:node.type==="text" } } : null;
  }
  function toggleNode(hit) {
    const primary=nodeSelection.row.nodeId, id=drill(hit.ast,hit.row.nodeId,primary,false,false);
    if (!id) return;                                           // not a sibling: nothing it could join
    const extras=extraNodeIds();
    if (id===primary) {
      if (!extras.length) return;
      nodeSelection=artboards.lookup(hit.el.id,extras[0]) ?? unmeasured(hit.el,extras[0]);
      nodeExtras=nodeSelection && { el:hit.el.id, primary:extras[0], ids:extras.slice(1) };
    } else nodeExtras={ el:hit.el.id, primary, ids:extras.includes(id)?extras.filter(x=>x!==id):[...extras,id] };
    dirty=chromeDirty=true;
  }
  /**
   * Save one edit of artboard nodes. `select`: afterwards select the nodes it added.
   * @param {(base: any, peer: string) => any} transform
   * @param {{ hit?: any, ids?: string[], select?: boolean }} [o]
   */
  function applyNodes(transform,{hit=nodeSelection,ids=selectedNodeIds(),select=false}={}) {
    if (!canEditNode()) return Promise.resolve();
    const {el,ast,hash,row}=hit;
    let added=[];
    return writeAst({id:el.id,base:ast,hash,nodeId:row.nodeId,nodeIds:ids},(base,peer)=>{
      const next=transform(base,peer), fresh=id=>!Object.hasOwn(base.nodes,id);
      if (select) added=Object.values(next.nodes).filter(n=>fresh(n.id) && !fresh(n.parentId)).map(n=>n.id);
      return next;
    }).then(()=>{
      const same=nodeSelection?.el.id===el.id ? nodeSelection.row.nodeId===row.nodeId : !nodeSelection && S.eds.board.sel.has(el.id);
      if (added.length && same) {
        nodeSelection=unmeasured(el,added[0]);
        nodeExtras={ el:el.id, primary:added[0], ids:added.slice(1) };
      }
      dirty=chromeDirty=true;
    },error=>{ S.eds.board.flash=error.message; dirty=true; });   // the writer's recover has said why
  }
  const wrapSelected=auto=>{
    const rects=nodeRects(nodeSelection.el.id), ids=selectedNodeIds();
    return applyNodes((d,p)=>wrapNodes(d,ids,{auto,rects},p),{select:true});
  };
  const duplicateSelected=()=>{ const ids=selectedNodeIds(); return applyNodes((d,p)=>duplicateNodes(d,ids,p),{select:true}); };
  const deleteSelected=()=>{ const ids=selectedNodeIds(); return applyNodes((d,p)=>deleteNodes(d,ids,p)); };
  const shiftSelected=step=>{ const ids=selectedNodeIds(); return applyNodes((d,p)=>shiftNodes(d,ids,step,p)); };
  const canMakeComponent=()=>canEditNode() && innerSelected() && !extraNodeIds().length && nodeSelection.ast.nodes[nodeSelection.row.nodeId]?.type!=="instance"
    && S.eds.board.doc.editable(nodeSelection.el) && !isArtboardNodeLocked(nodeSelection.ast,nodeSelection.row.nodeId);
  function makeComponentSelected() {
    if (!nodeSelection) { toast("Select a layer inside an artboard first"); return; }
    const {ast,row}=nodeSelection, node=ast.nodes[row.nodeId];
    if (extraNodeIds().length) { toast("Select one layer to make a component"); return; }
    if (node.type==="instance") { toast("This is already a component instance"); return; }
    return applyNodes((d,p)=>makeComponent(d,node.id,node.name || node.type,p));
  }
  const detachSelected=()=>{ const id=nodeSelection.row.nodeId; return applyNodes((d,p)=>detachNodeInstance(d,id,p)); };
  /** Copy one node's code; the artboard's own when `nodeId` is its root. @param {any} target @param {"css" | "react" | "html"} format */
  function copyNodeCode({el,ast,row:{nodeId,rect}},format) {
    const label={css:"CSS",react:"React + Tailwind",html:"HTML + CSS"}[format];
    try { copyText(format==="css"?nodeCssText(ast,nodeId,boardTokens()):nodeCode(ast,nodeId,rect,boardTokens(),format),label); }
    catch (error) { toast(`Could not copy ${label}. ${error.message}`,4000); }
  }
  async function copyArtboardCode(el,format) {
    try {
      const ast=await astStore.load(getArtboardHash(el.id),{retry:true}), title=artboardOf(el)?.title || ast.nodes[ast.rootId].name || "Artboard";
      await copyText(exportArtboardCode(ast,boardTokens(),format,{title,componentName:componentNameOf(title)}),format==="react"?"React + Tailwind":"HTML + CSS");
    } catch (error) { toast("Could not copy this artboard's code. "+error.message,4000); }
  }
  async function refreshPoster(id) {
    try {
      const result=await posters.refresh(id);
      toast({updated:"Poster refreshed",unchanged:"The poster is already up to date",stale:"The artboard changed meanwhile. Its poster will follow.",unavailable:"This browser can't render posters"}[result],2400);
    } catch (error) { toast("Could not refresh the poster. The previous one stays. "+error.message,5000); }
  }
  function renameArtboard(el) {
    const input=h("input.field",{type:"text",maxlength:"120",autocomplete:"off","aria-label":"Artboard name",value:artboardOf(el)?.title ?? ""});
    input.value=artboardOf(el)?.title ?? "";
    const dialog=openModal({host:document.body,title:"Rename artboard",opener:canvas,
      body:[input],
      footer:[h("button.btn",{type:"button",onclick:()=>dialog.close()},"Cancel"),h("button.btn.primary",{type:"submit"},"Rename")],
      onSubmit:async()=>{
        const name=input.value.trim();
        dialog.close();
        if (!name || name===artboardOf(S.eds.board.doc.get(el.id))?.title || !canEditNode()) return;
        try {
          const hash=getArtboardHash(el.id), ast=await astStore.load(hash,{retry:true});
          await writeAst({id:el.id,base:ast,hash,nodeId:ast.rootId},(d,p)=>renameNode(d,d.rootId,name,p));
        } catch (error) { S.eds.board.flash=error.message; }
        dirty=chromeDirty=true;
      }});
    input.focus?.(); input.select?.();
  }
  // Arrow keys repeat faster than a save: presses made while one waits join it, as one edit and one undo step.
  let nudging=null;
  function nudgeSelected(dx,dy) {
    const ids=selectedNodeIds(), key=nodeSelection.el.id+"|"+ids.join("|"), step=Math.sign(dx+dy);
    if (nudging?.key===key) { nudging.dx+=dx; nudging.dy+=dy; nudging.steps+=step; return; }
    const move=nudging={key,dx,dy,steps:step}, rects=nodeRects(nodeSelection.el.id);
    const done=()=>{ if (nudging===move) nudging=null; };
    applyNodes((d,p)=>{
      done();
      const flow=ids.filter(id=>d.nodes[id]?.layout?.position!=="absolute");
      let next=nudgeNodes(d,ids,move.dx,move.dy,rects,p);
      for (let i=Math.abs(move.steps); flow.length && i>0; i--) next=shiftNodes(next,flow,Math.sign(move.steps),p,{flow:true});
      return next;
    }).finally(done);
  }
  /** Does the selected node show resize handles? One node, laid out, that this person may change. */
  function canGripNode() {
    if (!innerSelected() || !nodeSelection.rows.length || extraNodeIds().length || !canEditNode() || S.tool!=="select") return false;
    return S.eds.board.doc.editable(S.eds.board.doc.get(nodeSelection.el.id)) && !isArtboardNodeLocked(nodeSelection.ast,nodeSelection.row.nodeId);
  }
  /** The resize handle of the selected node under a canvas point, or null. */
  const nodeGrip=p=>canGripNode()
    ? handleAt(nodeSelection.row.rect,projection(S.eds.board.doc.get(nodeSelection.el.id),S.eds.board.view).design(p),S.eds.board.view.scale) : null;
  // Resizing an artboard resizes its design: whenever this person's own op (a drag, a field, undo) changes the element's
  // size, the AST and the pointer follow. It isn't a history step; undoing the resize sends the old size through here again.
  // When the design can't be saved at the new size, the element goes back to the size its design has.
  /** @type {Map<string, { was: any, made: any, undone: boolean }[]>} */
  const refusedSizes=new Map();
  let reverting=false;
  function revertSizes(id) {
    const board=S.eds.board, steps=refusedSizes.get(id);
    if (!steps) return;
    if (S.gesture || board.g) { clock.set(()=>revertSizes(id),250); return; }
    reverting=true;
    // Newest first. One that no longer matches was followed by another resize, which settles the size itself.
    try { while (steps.length && board.revertSize(id,steps.at(-1).was,steps.at(-1).made,steps.at(-1).undone)) steps.pop(); }
    finally { reverting=false; }
    if (!steps.length) refusedSizes.delete(id);
    dirty=chromeDirty=true;
  }
  const sendBoardOp=S.eds.board.onOp;
  S.eds.board.onOp=op=>{
    const resized=[], appeared=[], undone=S.eds.board.replaying==="undo";
    for (const el of op.transient || reverting?[]:op.elements ?? []) {
      const pointer=el.isDeleted?null:artboardOf(el), before=pointer && S.connection.element("board",el.id);
      // New, or back after an undo or redo: a poster timed before it went was dropped, so time another.
      if (pointer && (!before || before.isDeleted)) appeared.push(el.id);
      if (before && (before.width!==el.width || before.height!==el.height)
        && (pointer.width!==Math.abs(el.width) || pointer.height!==Math.abs(el.height))) resized.push({ was:structuredClone(before), made:structuredClone(el), undone });
    }
    sendBoardOp(op);
    for (const id of appeared) posters.schedule(id);
    for (const step of resized) {
      const {id}=step.made;
      writeAst({id,base:null,history:false,refused:error=>{
        refusedSizes.set(id,[...(refusedSizes.get(id) ?? []),step]);
        revertSizes(id);
        toast("Could not resize the artboard's design. "+error.message,6000);
      }},(ast,peer)=>fitArtboard(ast,S.connection.element("board",id),peer))
        .then(()=>{ refusedSizes.delete(id); },error=>{ S.eds.board.flash=error.message; dirty=true; });
    }
  };
  function parentSelection() {
    const {ast,row,el}=nodeSelection;
    const parent=parentNodeId(ast,row.nodeId);
    nodeSelection=parent?artboards.lookup(el.id,parent) ?? null:null;
    dirty=chromeDirty=true;
  }
  const foregroundCanvas = document.createElement("canvas");
  foregroundCanvas.id = "board-fg";
  foregroundCanvas.width = foregroundCanvas.height = 0;
  foregroundCanvas.setAttribute("aria-hidden", "true");
  canvas.after(foregroundCanvas);
  const overlay = h("canvas.collab-overlay", { "aria-hidden": "true" });
  canvas.after(overlay);
  // Centre the board on a world point; `scale` (optional: a cluster click zooms in) is clamped to the page's zoom
  // limits, and the centre is worked out at the new scale.
  const ZOOM_MIN = 0.1, ZOOM_MAX = 8;
  const jumpTo = (p, { animate = true } = {}) => {
    const B = S.eds.board, { w, h: hh } = B.size;
    const sc = Number.isFinite(p.scale) && p.scale > 0 ? Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, p.scale)) : B.view.scale;
    const target = { scale: sc, x: w / 2 / sc - p.x, y: hh / 2 / sc - p.y };
    S.eds.notes.cancelCamera();
    if (animate && p.animate !== false) B.animateViewTo(target);
    else { B.cancelCamera(); B.view = { ...B.view, ...target }; B.changed(); S.syncView("board"); }
    chromeDirty = true;
  };
  // Comments on layers, for everyone who reads them: a commenter has no live artboard to ask.
  const layouts = createArtboardLayouts({ overlay: artboards, read: astStore.read, doc: () => S.eds.board.doc, changed: () => { artboardLayout++; dirty = true; } });
  S.onStatus?.(status => { if (status === "live") layouts.retry(); });
  const port = collabPort ? collabPort(S, { jumpTo, nodeRectOf: nodeBoundsOf(artboards, () => S.eds.board.doc, layouts), artboardAst: getArtboardAst }) : null;
  // The clock port (C-6) and the frame scheduler.
  const collab = port ? mountCollab({ aiRuns, botConfigured, prefs, board, root: $("#canvas"), canvasOverlay: overlay, port, theme: ui.theme, clock, frame: fn => requestAnimationFrame(fn),
    view: { toScreen: p => S.eds.board.toScreen(p), toWorld: p => S.eds.board.toWorld(p), get scale() { return S.eds.board.view.scale; }, maxScale: ZOOM_MAX },
    // A cluster that can't zoom apart lists its threads in the comments drawer (the phone's sheet): show it.
    onList: which => { if (isPhone()) setSheet(which); else { ui.drawer = which; chromeDirty = true; } },
    // A phone's comment sheet sits over the page's chrome, and is the only sheet open: ours closes first. So it does for
    // the popover (a tablet's Comments list), which would open under it. The chrome may be rebuilt meanwhile, so focus
    // goes back through the restorer (to the control's twin), not to the old element.
    isMobile: isCompactPhone, sheetHost: document.body,
    onSheet: open => { if (open) sheetHistory.open("comment"); else sheetHistory.close(); },
    swapSheets: fn => sheetHistory.handover(fn), isTouch: isCoarse,
    hiddenMarkup: () => S.markupVisible ? null : S.eds.notes.doc,
    whyNotComment: () => S.commentProblem()?.message ?? "",
    stay: () => ui.review === "comment",
    onPinPress: e => pressPin(e),
    onAdd: () => {
      if (ui.sheet) setSheet(null, { restore: false });
      ui.drawer = null; chromeDirty = true;
      if (setReview("comment")) canvas.focus();
    },
    onCompose: (c, sheetEl) => keepSpotVisible(c, sheetEl),
    onField: on => { document.body.classList.toggle("comment-field", on); chromeDirty = true; },
    beforeSheet: ({ popover = false } = {}) => {
      if (popover && !(ui.sheet && isPhone())) return null;
      if (ui.sheet) setSheet(null);
      const opener = captureOpener();
      return { focus: () => restoreOpener(opener, canvas) };
    } }) : null;
  if (collab) collab.showDrawer("comments");
  const worldAt = p => S.eds.board.toWorld(p);
  // Selection presence and pin layout, once per frame (./collab/frame.js).
  const collabTick = collab ? collabFrame(/** @type {any} */ (S), collab, { layoutRev: () => `${artboardLayout}|${astStore.revision}` }) : () => {};
  // A comment on the element under the point, else on that spot. A pen or highlighter stroke in the notes marks what it
  // is drawn on, so the comment goes on the element under the stroke; on the stroke itself only where there is none.
  /** @param {{ x: number, y: number }} p @param {string} [pointerType] */
  function startComment(p, pointerType) {
    if (!collab) return;
    const w = worldAt(p), n = S.eds.notes, b = S.eds.board;
    const note = hitTest(n.doc, w, n.tol(pointerType), { skip: el => el.type === "freedraw" });
    const hitB = note ? null : hitTest(b.doc, w, b.tol(pointerType)), hitN = note ?? (hitB ? null : hitTest(n.doc, w, n.tol(pointerType)));
    const el = hitN ?? hitB, on = el ? { stream: hitN ? "notes" : "board", element: isLabel(el) && el.containerId ? el.containerId : el.id } : null;
    const hit = hitB ? artboards.hit(p) : null;
    if (!on || on.stream !== "board" || hit?.el.id === on.element || !artboardOf(b.doc.get(on.element))) { collab.startComment(w, withNode(on, hit)); return; }
    // No live artboard under the point (a commenter, zoomed out, or ink over it): its saved design says which layer it is.
    const named = found => (found && "nodeId" in (withNode(on, { el: { id: on.element }, row: found }) ?? {}) ? found : null), found = layouts.nodeAt(on.element, w);
    if (found instanceof Promise) collab.startComment(w, on, { layer: found.then(named) });
    else collab.startComment(w, withNode(on, found && { el: { id: on.element }, row: found }));
  }
  /** Why this person can't comment now, "" when they can: the one rule for every way in (session.js commentProblem). */
  const whyNotComment = () => (collab ? S.commentProblem()?.message ?? "" : "This board has no comments.");
  const canComment = () => whyNotComment() === "";
  /** Does the role comment at all? Then its controls are there, also while a lock or a mute turns them off. */
  const commenter = () => Boolean(collab) && roleWrites(S.roleSeen, "records");

  // While a comment is written its spot stays in sight above the sheet (or the keyboard), and the view goes back after.
  let endComposeView = () => {};
  function keepSpotVisible(c, sheetEl) {
    endComposeView(); endComposeView = () => {};
    if (!c) return;
    const B = S.eds.board, base = { ...B.view }, viewport = globalThis.visualViewport, PIN = 36, GAP = 12;
    let shown = base;
    const same = () => B.view.x === shown.x && B.view.y === shown.y && B.view.scale === shown.scale;   // else the person moved it: theirs now
    const fit = () => {
      if (!same()) return;
      const box = canvas.getBoundingClientRect(), top = Math.max(box.top, viewport?.offsetTop ?? 0) - box.top;
      const end = Math.min(box.bottom, sheetEl ? sheetEl.getBoundingClientRect().top : Infinity) - box.top;
      const y = (c.y + base.y) * base.scale, want = Math.min(Math.max(y, top + PIN), end - GAP);
      shown = { ...base, y: base.y + (want - y) / base.scale };
      if (!same()) { S.setView(shown); dirty = true; }
    };
    const watch = sheetEl ? new ResizeObserver(fit) : null;
    watch?.observe(sheetEl);
    for (const t of ["resize", "scroll"]) viewport?.addEventListener?.(t, fit);
    fit();
    endComposeView = () => {
      watch?.disconnect?.();
      for (const t of ["resize", "scroll"]) viewport?.removeEventListener?.(t, fit);
      if (same() && shown !== base) { S.setView(base); dirty = true; }
    };
  }

  // Comment mode (ui.review): a tap leaves a comment, a drag or two fingers move the view, and nothing else happens. The
  // session keeps its tool, so leaving the mode has it back; the Editors never hear of the mode.
  const tapPan = createTapPan({
    getView: () => S.eds.board.view, setView: v => { S.setView(v); dirty = true; },
    slop: type => S.eds.board.dragSlop(type), minScale: ZOOM_MIN, maxScale: ZOOM_MAX,
    onTap: (p, type) => { if (!collab?.dismiss()) startComment(p, type); },   // with something open, the tap only closes it
  });
  /**
   * Turn a review state on (it goes to Draw, and stops the timeline: notes aren't painted while it shows a time) or off (null).
   * @param {"comment" | "markup" | null} next @returns {boolean} false when this person may not
   */
  function setReview(next) {
    if (next === ui.review) return true;
    if (next) {
      const no = next === "markup" ? S.markupProblem() || (!S.online && "Reconnect to mark up.") : whyNotComment();
      if (no) { toast(no, 4000); return false; }
      if (S.role === "presenter") setWorkspaceMode("draw");
      S.eds.board.stopPlay();
      S.textEditor()?.commitText();
      if (S.gesture) for (const id of [...S.eds[S.gesture].pointers.keys()]) S.pointerCancel({ x: 0, y: 0 }, { pointerId: id });
      for (const ed of Object.values(S.eds)) if (ed.sel.size) ed.select([]);
      longPress.cancel(); linkPress = null; pointLinkHint(null);
    }
    if (!S.setMarkup(next === "markup")) return false;
    if (next === "markup") collab?.dismiss();
    collab?.setPinsInert(next === "markup");
    tapPan.reset();
    ui.review = next;
    if (next) document.body.setAttribute("data-review", next); else document.body.removeAttribute("data-review");
    linkHintDirty = chromeDirty = dirty = true;
    return true;
  }
  /** A press on a pin: the pin's own, but a finger there is one of two when another is on the board. */
  const pressPin = e => { if (ui.review === "comment") tapPan.down(e.pointerId ?? 0, at(e), { type: e.pointerType || "mouse", still: true, primary: e.isPrimary === true }); };
  const toggleComment = () => { if (setReview(ui.review === "comment" ? null : "comment")) canvas.focus(); };
  /** Choose a tool; that leaves comment mode. */
  function pickTool(id) {
    if (S.markup || !S.setTool(id)) return false;
    setReview(null); chromeDirty = true;
    return true;
  }
  const toolOn = id => !ui.review && S.tool === id;
  /** May this page change the board or the notes now? In comment mode it writes comments only, whichever control is pressed. */
  const mayEdit = () => S.may() && !ui.review;
  /** Say why nothing is `done` ("pasted", "added"); true when that stops it. */
  function editStopped(done) {
    if (mayEdit()) return false;
    toast(`${S.markup ? "Markup" : S.may() ? "Comment mode" : "View only"}: nothing is ${done}`);
    return true;
  }
  /** The session as the panel, the timeline and the dialogs get it: they write through it, so comment mode holds there too. */
  const editSession = Object.create(S, {
    may: { value: mayEdit },
    act: { value: (...args) => (ui.review ? false : S.act(...args)) },
  });
  /** The mode ends when its right does (a lock, a mute, another role), and when the timeline takes the board. */
  function checkReview() {
    if (!ui.review) return;
    const label = ui.review === "markup" ? "Markup" : "Comment mode";
    const no = ui.review === "markup" ? S.markupProblem() : whyNotComment();
    if (!no && S.eds.board.time() == null) return;
    setReview(null);
    toast(no ? `${label} is off. ${no}` : `${label} is off while the timeline shows.`, 5000);
  }
  const contextMenu = createContextMenu({ host: document.body, doc: document });

  // ── Named Jump-to-Frame, Local Solo Layer & Named Presentation Views (#115) ──
  // Local layer visibility (Solo Layer / active View filter) is strictly viewer-local:
  // it applies via Doc.setLocalLayerFilter without EVER mutating shared appState.herdr.layers.
  const resolvedLocalView = () => resolveLocalLayers(S.eds.board.doc.layers, ui.localView, viewsOf(S.eds.board.doc));
  let lastLocalDocRev = -1, lastLocalSolo = null, lastLocalViewId = null, lastLocalActive = false, preLocalActiveLayer = null;
  function syncLocalLayerFilter({ force = false } = {}) {
    const B = S.eds.board;
    if (!force && B.doc.rev === lastLocalDocRev && ui.localView.soloLayerId === lastLocalSolo && ui.localView.activeViewId === lastLocalViewId) return;
    const hadLocal = lastLocalActive || Boolean(lastLocalSolo) || Boolean(lastLocalViewId);
    const hasLocalReq = Boolean(ui.localView.soloLayerId) || Boolean(ui.localView.activeViewId);
    if (!force && !hadLocal && !hasLocalReq) {
      lastLocalDocRev = B.doc.rev;
      return;
    }
    const views = viewsOf(B.doc);
    const resolved = resolveLocalLayers(B.doc.layers, ui.localView, views);
    if (ui.localView.soloLayerId && !resolved.soloLayerId) ui.localView.soloLayerId = null;
    if (ui.localView.activeViewId && !resolved.activeViewId) ui.localView.activeViewId = null;
    B.doc.setLocalLayerFilter(resolved.filter);
    lastLocalDocRev = B.doc.rev;
    lastLocalSolo = ui.localView.soloLayerId;
    lastLocalViewId = ui.localView.activeViewId;
    lastLocalActive = resolved.active;
    if (resolved.filter) {
      // Why: if the local solo/view filter hides the active drawing layer, remember `preLocalActiveLayer`
      // and switch locally so new shapes don't land invisibly, and prune hidden `B.sel` items without
      // ever mutating shared `appState.herdr.layers`.
      if (!resolved.filter(B.activeLayer)) {
        if (preLocalActiveLayer == null) preLocalActiveLayer = B.activeLayer;
        const fallback = resolved.soloLayerId ?? resolved.layers.find(l => l.effectiveVisible)?.id ?? null;
        if (fallback) B.activeLayer = fallback;
      }
      for (const id of [...B.sel]) {
        const el = B.doc.get(id);
        if (el && !resolved.filter(layerOf(el))) B.sel.delete(id);
      }
    } else if (preLocalActiveLayer != null) {
      if (B.doc.layers.some(l => l.id === preLocalActiveLayer)) B.activeLayer = preLocalActiveLayer;
      preLocalActiveLayer = null;
    }
    B.changed();
    dirty = true;
    chromeDirty = true;
    viewsMenu.refresh();
  }
  function toggleSoloLayer(layerId) {
    if (typeof layerId !== "string" || !layerId) return;
    const nextSolo = ui.localView.soloLayerId === layerId ? null : layerId;
    if (nextSolo && !ui.localView.soloLayerId && !ui.localView.activeViewId) preLocalActiveLayer = S.eds.board.activeLayer;
    ui.localView = { soloLayerId: nextSolo, activeViewId: null };
    syncLocalLayerFilter({ force: true });
  }
  function resetLocalView() {
    if (!ui.localView.soloLayerId && !ui.localView.activeViewId) return;
    ui.localView = { soloLayerId: null, activeViewId: null };
    syncLocalLayerFilter({ force: true });
  }
  /** "Does this document hold any such element", looked up once per revision. @param {(el: any) => boolean} test */
  function holds(test) {
    /** @type {WeakMap<object, { rev: number, has: boolean }>} */
    const known = new WeakMap();
    return doc => {
      let entry = known.get(doc);
      if (entry?.rev !== doc.rev) known.set(doc, entry = { rev: doc.rev, has: doc.live().some(test) });
      return entry.has;
    };
  }
  const hasMedia = holds(el => el.type === "video" || (el.type === "rectangle" && Boolean(el.customData?.embed)));
  const hasArtboards = holds(el => artboardOf(el) !== null);

  // ── Inspect ──
  /** The inspected node, as artboards.lookup gives it. @type {any} */
  let inspectSel = null;
  const canInspect = () => !(S.canWriteStream("board") && !S.readOnly) && ui.workspaceMode === "draw" && !ui.review && !S.markup && hasArtboards(S.eds.board.doc);
  /** Put one artboard in focus (its iframe goes live), or none. */
  function inspectArtboard(id) {
    if (ui.inspect.id !== id) inspectSel = null;
    ui.inspect.id = id;
    dirty = chromeDirty = true;
  }
  function setInspect(on) {
    if (on === ui.inspect.on) return;
    if (on && !canInspect()) return;
    ui.inspect.on = on;
    inspectArtboard(null);
    if (!on) return;
    for (const ed of Object.values(S.eds)) if (ed.sel.size) ed.select([]);
    if (S.may() && S.tool !== "hand") S.setTool("hand");
    // Start with what the person is looking at: the artboard in the middle of the view.
    const B = S.eds.board, middle = B.paintAt({ x: B.size.w / 2, y: B.size.h / 2 })?.el;
    if (artboardOf(middle)) focusInspected(middle);
  }
  function focusInspected(el) {
    inspectArtboard(el.id);
    if (S.eds.board.view.scale >= INSPECT_MIN_SCALE) return;
    S.eds.notes.cancelCamera();
    S.eds.board.fit([el], 24);
    S.syncView("board");
  }
  /** It ends with what it stands on: a new role, another tool, a review. */
  function checkInspect() {
    if (!ui.inspect.on) return;
    if (!canInspect() || (S.may() && S.tool !== "hand")) setInspect(false);
    else if (ui.inspect.id && !artboardOf(S.eds.board.doc.get(ui.inspect.id))) inspectArtboard(null);
  }
  function inspectTap(p) {
    const inner = artboards.hit(p);
    if (inner) { inspectSel = artboards.lookup(inner.el.id, inner.row.nodeId) ?? inner; dirty = chromeDirty = true; return; }
    const el = S.eds.board.paintAt(p)?.el;
    if (!artboardOf(el)) inspectArtboard(null);
    else if (el.id !== ui.inspect.id) focusInspected(el);
  }
  const INSPECT_MIN_SCALE = 0.35;
  const navigationState = () => S.navigationState({ ...ui.localView, inspect: ui.inspect.id });

  function jumpToFrame(frameId, opts) {
    const B = S.eds.board;
    const target = findPrototypeTarget(B.doc, frameId);
    const frame = target ? B.doc.get(target.id) : null;
    if (!frame) return false;
    const fs = listNamedFrames(B.doc);
    const idx = fs.findIndex(f => f.id === frame.id);
    B.frameAt = frame.id;
    if (ui.inspect.on) inspectArtboard(target.kind === "artboard" ? frame.id : null);
    S.eds.notes.cancelCamera();
    B.fit([frame], 24, opts);
    S.syncView("board");
    B.flash = idx < 0 ? target.name : `${fs[idx].rawName || "Frame"} · ${idx + 1} of ${fs.length}`;
    dirty = true;
    chromeDirty = true;
    return true;
  }
  function stepBoardFrame(step, opts) {
    const B = S.eds.board;
    const fs = listNamedFrames(B.doc);
    if (!fs.length) { S.stepFrame(step, opts); return false; }
    const i = fs.findIndex(f => f.id === B.frameAt);
    const next = i < 0 ? (step > 0 ? 0 : fs.length - 1) : (i + step + fs.length) % fs.length;
    return jumpToFrame(fs[next].id, opts);
  }
  function activateView(viewId, opts) {
    const views = viewsOf(S.eds.board.doc);
    const view = views.find(v => v.id === viewId);
    if (!view) return false;
    ui.localView = { soloLayerId: null, activeViewId: view.id };
    syncLocalLayerFilter({ force: true });
    if (view.frameId) jumpToFrame(view.frameId, opts);
    toast(`View: ${view.name}`, 1400);
    return true;
  }
  function stepView(delta, opts) {
    const views = viewsOf(S.eds.board.doc);
    if (!views.length) {
      toast("No saved views yet — press ⌘J to save one");
      return false;
    }
    const next = stepViewIndex(views, ui.localView.activeViewId, delta);
    if (!next) return false;
    return activateView(next.id, opts);
  }
  function saveCurrentView(name = "") {
    if (S.role !== "presenter" || !mayEdit()) return null;
    const B = S.eds.board;
    const selFrames = B.selected().filter(e => e.type === "frame");
    const frameId = selFrames.length === 1 ? selFrames[0].id : (B.frameAt ?? null);
    const view = captureCurrentView(B.doc, ui.localView, { name, frameId });
    const ok = S.act("board", e => e.setAppState({ views: addView(e.doc, view) }), { settings: true });
    if (!ok) return null;
    ui.localView = { soloLayerId: null, activeViewId: view.id };
    syncLocalLayerFilter({ force: true });
    toast(`Saved view: ${view.name}`, 1600);
    return view;
  }
  function deleteSavedView(viewId) {
    if (S.role !== "presenter" || !mayEdit()) return false;
    const ok = S.act("board", e => e.setAppState({ views: deleteView(e.doc, viewId) }), { settings: true });
    if (!ok) return false;
    if (ui.localView.activeViewId === viewId) ui.localView = { ...ui.localView, activeViewId: null };
    syncLocalLayerFilter({ force: true });
    return true;
  }
  const viewsMenu = createViewsMenu({
    host: document.body,
    doc: document,
    getState: () => ({
      frames: listNamedFrames(S.eds.board.doc),
      views: viewsOf(S.eds.board.doc),
      activeFrameId: S.eds.board.frameAt ?? null,
      localView: resolvedLocalView(),
      canSave: S.role === "presenter" && mayEdit(),
    }),
    onJumpFrame: id => { jumpToFrame(id); },
    onSelectView: id => { activateView(id); },
    onStepView: delta => { stepView(delta); },
    onSaveView: name => saveCurrentView(name),
    onDeleteView: id => { deleteSavedView(id); },
    onResetLocalView: () => { resetLocalView(); },
    onSoloLayer: id => { toggleSoloLayer(id); },
    onRestoreFocus: saved => restoreOpener(saved, visibleControl(["[data-views-open]"]) ?? canvas),
    onClose: () => {
      const btn = document.querySelector?.("[data-views-open]");
      btn?.setAttribute?.("aria-expanded", "false");
    },
  });
  function openViewsMenu(opener = null) {
    if (viewsMenu.isOpen()) { viewsMenu.close({ restoreFocus: true }); return; }
    dismissOverlays();
    const savedOpener = captureOpener(opener);
    const btn = document.querySelector?.("[data-views-open]");
    btn?.setAttribute?.("aria-expanded", "true");
    viewsMenu.open({ opener: savedOpener });
  }

  // ── Customizable User Settings & Keybindings (#116) ──
  function applyUserSettings(next, { fromDialog = false } = {}) {
    const prev = userSettings;
    userSettings = saveSettings(prefs, next);
    ui.settings = userSettings;
    if (userSettings.roughDefault !== prev.roughDefault) {
      S.eds.board.style.roughness = userSettings.roughDefault;
      if (!S.penStyle) S.eds.notes.style.roughness = userSettings.roughDefault;
    }
    if (fromDialog && userSettings.defaultTheme !== prev.defaultTheme) {
      setTheme(resolveTheme(userSettings.defaultTheme, prefersDarkScheme()));
    }
    chromeDirty = true;
  }
  const settingsDialog = createSettingsDialog({
    integrations,
    host: document.body,
    doc: document,
    getSettings: () => userSettings,
    getTargets: () => ({
      frames: listNamedFrames(S.eds.board.doc),
      views: viewsOf(S.eds.board.doc),
    }),
    onChange: next => applyUserSettings(next, { fromDialog: true }),
    onReset: () => {
      const prev = userSettings;
      userSettings = resetSettings(prefs);
      ui.settings = userSettings;
      S.eds.board.style.roughness = userSettings.roughDefault;
      if (!S.penStyle) S.eds.notes.style.roughness = userSettings.roughDefault;
      if (userSettings.defaultTheme !== prev.defaultTheme) {
        setTheme(resolveTheme(userSettings.defaultTheme, prefersDarkScheme()));
      }
      chromeDirty = true;
      toast("Settings reset to defaults");
      return userSettings;
    },
    onRestoreFocus: saved => restoreOpener(saved, visibleControl([".header-more", "[data-dock-more]"]) ?? canvas),
  });
  /**
   * @param {any} [opener]
   * @param {"preferences" | "keybindings"} [tab]
   */
  function openSettingsDialog(opener = null, tab = "preferences") {
    if (settingsDialog.isOpen()) { settingsDialog.close({ restoreFocus: true }); return; }
    dismissOverlays();
    const savedOpener = captureOpener(opener);
    settingsDialog.open({ opener: savedOpener, tab });
  }

  // ── Board Version History & Named Snapshots (#19) ──
  const versionsDialog = versions
    ? createVersionsDialog({
      host: document.body,
      doc: document,
      board,
      versions,
      clock,
      canWrite: () => S.role === "presenter" && S.may(),
      getSnapshot: () => S.eds.board.doc.toScene(),
      onRestore: version => restoreVersionSnapshot(version, { S, toast, onDirty: () => { dirty = true; chromeDirty = true; } }),
      onToast: (msg, ms) => toast(msg, ms),
      onRestoreFocus: saved => restoreOpener(saved, visibleControl([".header-more", "[data-dock-more]"]) ?? canvas),
    })
    : null;
  function openVersionsDialog(opener = null) {
    if (!versionsDialog) return;
    if (versionsDialog.isOpen()) { versionsDialog.close({ restoreFocus: true }); return; }
    dismissOverlays();
    const savedOpener = captureOpener(opener);
    versionsDialog.open({ opener: savedOpener });
  }
  function openHelp(opener = null) {
    if (isHelpDialogOpen(document)) {
      closeHelpDialog({ doc: document, restoreFocus: true });
      return;
    }
    dismissOverlays();
    const savedOpener = captureOpener(opener);
    openHelpDialog({
      opener: savedOpener,
      doc: document,
      userSettings,
      onRestoreFocus: saved => restoreOpener(saved, visibleControl([".header-more", "[data-dock-more]"]) ?? canvas),
    });
  }

  // ── Deep Links to Frame / Element / View (#22) ──
  let pendingDeepLink = parseDeepLink(globalThis.location);
  function applyDeepLink(target, { animate = true } = {}) {
    if (!target) return false;
    if (target.kind === "frame") return jumpToFrame(target.id, { animate });
    if (target.kind === "view") return activateView(target.id, { animate });
    if (target.kind === "el") {
      const bEl = S.eds.board.doc.get(target.id);
      const nEl = !bEl || bEl.isDeleted ? S.eds.notes.doc.get(target.id) : null;
      const hit = (bEl && !bEl.isDeleted)
        ? { stream: /** @type {const} */ ("board"), el: bEl }
        : (nEl && !nEl.isDeleted && S.eds.notes.doc.shows(nEl))
          ? { stream: /** @type {const} */ ("notes"), el: nEl }
          : null;
      if (!hit) return false;
      S.eds.notes.cancelCamera();
      S.eds.board.fit([hit.el], 64, { animate });
      S.syncView("board");
      const canSelect = hit.stream === "board"
        ? S.role === "presenter"
        : (S.effective === "presenter" || (S.effective !== "viewer" && S.isMine(hit.el.id)));
      if (canSelect && !ui.review) {
        const ed = S.eds[hit.stream];
        const other = S.eds[hit.stream === "board" ? "notes" : "board"];
        other.select([]);
        if (S.role === "presenter") S.active = hit.stream;
        ed.select(ed.withGroup(hit.el));
      }
      dirty = true;
      chromeDirty = true;
      return true;
    }
    return false;
  }
  function activateFrameBindTarget(target) {
    if (typeof target !== "string" || !target) return false;
    const ok = target.startsWith("view:")
      ? activateView(target.slice(5))
      : target.startsWith("frame:")
        ? jumpToFrame(target.slice(6))
        : (jumpToFrame(target) || activateView(target));
    if (!ok) toast("Bound frame or view not found on this board");
    return ok;
  }
  function pasteAtPoint(worldPoint) {
    if (editStopped("pasted")) return;
    const clip = globalThis.navigator?.clipboard;
    if (typeof clip?.readText === "function") {
      clip.readText().then(text => {
        if (editStopped("pasted")) return;
        if (text) pasteText(text, worldPoint);
        else { S.paste(undefined, worldPoint); chromeDirty = true; }
      }).catch(() => {
        if (editStopped("pasted")) return;
        S.paste(undefined, worldPoint);
        chromeDirty = true;
      });
      return;
    }
    S.paste(undefined, worldPoint);
    chromeDirty = true;
  }
  function copyElementDeepLink(selectedList, fallbackEl = null) {
    const els = (selectedList ?? []).filter(el => el && !isLabel(el));
    const primary = els[0] ?? fallbackEl;
    if (!primary) return;
    const isFrame = els.length <= 1 && primary.type === "frame";
    const loc = globalThis.location;
    const url = buildDeepLink({
      origin: loc?.origin ?? "",
      pathname: loc?.pathname ?? "/",
      search: loc?.search ?? "",
      kind: isFrame ? "frame" : "el",
      id: primary.id,
    });
    if (!url) return;
    const clip = globalThis.navigator?.clipboard;
    const label = isFrame ? "Copied link to frame" : "Copied link to selection";
    if (typeof clip?.writeText === "function") {
      Promise.resolve(clip.writeText(url))
        .then(() => toast(label))
        .catch(() => toast("Couldn't copy link"));
    } else {
      toast("Clipboard unavailable");
    }
  }
  function canWriteSelection(stream, els) {
    if (!S.may() || !S.canWriteStream(stream)) return false;
    if (stream === "board") return true;
    if (S.effective === "presenter") return true;
    return els.length > 0 && els.every(el => S.isMine(el.id));
  }
  let actionSheetCtx = null;
  function resolveActionSheetSelection() {
    const stream = actionSheetCtx?.stream ?? (activeStream() === "notes" ? "notes" : "board");
    const ed = S.eds[stream];
    if (actionSheetCtx?.empty) return { stream, ed, selected: [], hitEl: null };
    const selected = actionSheetCtx?.selectedIds?.length
      ? actionSheetCtx.selectedIds.map(id => ed.doc.get(id)).filter(e => e && !e.isDeleted && !isLabel(e))
      : (ed ? ed.selected().filter(e => e && !isLabel(e)) : []);
    const hitEl = actionSheetCtx?.hitId ? (ed.doc.get(actionSheetCtx.hitId) ?? selected[0] ?? null) : (selected[0] ?? null);
    return { stream, ed, selected, hitEl };
  }
  function openSelectionActionSheet({ stream = null, selected = null, hitEl = null, point = null, opener = null, empty = false } = {}) {
    const targetStream = stream ?? (activeStream() === "notes" ? "notes" : "board");
    const ed = S.eds[targetStream];
    const rawList = selected ?? (ed ? ed.selected() : []);
    const els = rawList.filter(el => el && !isLabel(el));
    if (!els.length && !empty) return false;
    const canWrite = canWriteSelection(targetStream, els);
    const items = buildMobileSelectionActions({
      canWrite,
      canComment: canComment(),
      onBoard: empty,
      selected: els,
      actions: {
        duplicate: () => {}, del: () => {}, copyLink: () => {}, group: () => {}, ungroup: () => {},
        reorder: () => {}, toggleLock: () => {}, tidy: () => {}, spliceImage: () => {}, addComment: () => {},
      },
    });
    if (!items.length) return false;
    actionSheetCtx = {
      stream: targetStream,
      selectedIds: els.map(e => e.id),
      hitId: (hitEl ?? els[0])?.id ?? null,
      empty,
      point: point ?? null,
    };
    setSheet("actions", { opener });
    return true;
  }
  function hitElementAt(p) {
    const w = worldAt(p);
    const n = S.eds.notes, b = S.eds.board;
    const hitN = hitTest(n.doc, w, n.tol()), hitB = hitN ? null : hitTest(b.doc, w, b.tol());
    const rawHit = hitN ?? hitB;
    const hitStream = hitN ? /** @type {const} */ ("notes") : hitB ? /** @type {const} */ ("board") : null;
    if (!rawHit || !hitStream) return null;
    const ed = S.eds[hitStream];
    const hitEl = isLabel(rawHit) && rawHit.containerId ? (ed.doc.get(rawHit.containerId) ?? rawHit) : rawHit;
    return { hitEl, hitStream, ed };
  }
  const longPress = createLongPressTracker({
    clock,
    onLongPress: ({ point, pointerId }) => {
      if (!isPhone()) return;
      const hit = hitElementAt(point);
      if (!hit) {
        // Empty board: a comment there. Not under a drawing tool, whose finger may rest before it moves.
        if (ui.workspaceMode !== "draw" || (S.tool !== "hand" && S.tool !== "select") || !canComment()) return;
        S.pointerCancel(point, { pointerId, pointerType: "touch", button: "left" });
        openSelectionActionSheet({ selected: [], empty: true, point, opener: canvas });
        chromeDirty = true;
        return;
      }
      const { hitEl, hitStream, ed } = hit;
      linkPress = null;
      pointLinkHint(null);
      S.pointerCancel(point, { pointerId, pointerType: "touch", button: "left" });
      const canSelectHit = hitStream === "board"
        ? S.role === "presenter"
        : (S.effective === "presenter" || (S.effective !== "viewer" && S.isMine(hitEl.id)));
      if (canSelectHit && !ed.sel.has(hitEl.id)) {
        const other = S.eds[hitStream === "board" ? "notes" : "board"];
        other.select([]);
        if (S.role === "presenter") S.active = hitStream;
        ed.select(ed.withGroup(hitEl));
      }
      const selectedList = ed.sel.has(hitEl.id) ? ed.selected() : [hitEl];
      openSelectionActionSheet({ stream: hitStream, selected: selectedList, hitEl, point, opener: canvas });
      chromeDirty = true;
    },
  });
  /**
   * The artboard node a right-click is about, selected for the menu's actions: one of those already selected if the
   * pointer is on it, else the innermost one there. Null on the artboard's own surface, which is the artboard's menu.
   */
  function menuNode(p) {
    const inner = artboards.hit(p);
    if (!inner) return null;
    const chosen = nodeSelection?.el.id === inner.el.id ? selectedNodeIds() : [];
    for (let id = inner.row.nodeId; id; id = inner.ast.nodes[id]?.parentId) if (innerSelected() && chosen.includes(id)) return nodeSelection;
    const found = inner.row.nodeId === inner.ast.rootId ? null : artboards.lookup(inner.el.id, inner.row.nodeId) ?? inner;
    if (ui.inspect.on) { if (found) inspectSel = found; }
    else { nodeExtras = null; nodeSelection = found; }
    dirty = chromeDirty = true;
    return found;
  }
  canvas.addEventListener("contextmenu", e => {
    e.preventDefault();
    // Chrome on macOS sends this between Ctrl+left down and up.
    if (e.ctrlKey && (nodePress?.deep || (e.button === 0 && (parsePrototypeLink(linkPress?.url) || S.tool==="select")))) return;
    linkPress = null;
    pointLinkHint(null);
    if (ui.review) return;
    dismissOverlays();
    const p = at(e);
    const w = worldAt(p);
    const n = S.eds.notes, b = S.eds.board;
    const hitN = hitTest(n.doc, w, n.tol()), hitB = hitN ? null : hitTest(b.doc, w, b.tol());
    const rawHit = hitN ?? hitB;
    const hitStream = hitN ? "notes" : hitB ? "board" : null;
    let hitEl = null;
    let canWriteHit = false;
    if (rawHit && hitStream) {
      const ed = S.eds[hitStream];
      hitEl = isLabel(rawHit) && rawHit.containerId ? (ed.doc.get(rawHit.containerId) ?? rawHit) : rawHit;
      const canEditTarget = hitStream === "board"
        ? S.canWriteStream("board")
        : (S.canWriteStream("notes") && (S.effective === "presenter" || S.isMine(hitEl.id)));
      canWriteHit = canEditTarget;
      const canSelectHit = hitStream === "board"
        ? S.role === "presenter"
        : (S.effective === "presenter" || (S.effective !== "viewer" && S.isMine(hitEl.id)));
      if (canSelectHit && !ed.sel.has(hitEl.id)) {
        const other = S.eds[hitStream === "board" ? "notes" : "board"];
        other.select([]);
        if (S.role === "presenter") S.active = hitStream;
        ed.select(ed.withGroup(hitEl));
        chromeDirty = true;
      }
    }
    const stream = hitStream ?? (activeStream() === "notes" ? "notes" : "board");
    const ed = S.eds[stream];
    const node = hitStream === "board" && artboardOf(hitEl) ? menuNode(p) : null;
    const mode = node ? "node" : hitEl ? "element" : "canvas";
    const canWrite = mode === "element" ? canWriteHit : S.canWriteStream(stream);
    const copyToSystemClipboard = text => {
      if (!text) return;
      try { globalThis.navigator?.clipboard?.writeText?.(text)?.catch?.(() => {}); } catch {}
    };
    const items = buildCanvasMenuItems({
      mode,
      may: S.may(),
      canWrite,
      canPaste: S.may(),
      canComment: canComment(),
      canAnnotate: S.effective !== "viewer",
      stream,
      selected: hitEl ? (ed.sel.has(hitEl.id) ? ed.selected() : [hitEl]) : [],
      layers: S.eds.board.doc.layers,
      activeLayer: S.eds.board.activeLayer,
      node: node && {
        isInstance: node.ast.nodes[node.row.nodeId]?.type === "instance",
        locked: !S.eds.board.doc.editable(hitEl) || !canEditNode() || selectedNodeIds().some(id => isArtboardNodeLocked(node.ast, id)),
        count: Math.max(1, selectedNodeIds().length),
      },
      actions: {
        node: node && {
          copyCss: () => copyNodeCode(node, "css"),
          copyReact: () => copyNodeCode(node, "react"),
          copyHtml: () => copyNodeCode(node, "html"),
          wrap: () => wrapSelected(true),
          makeComponent: makeComponentSelected,
          detach: detachSelected,
          duplicate: duplicateSelected,
          forward: () => shiftSelected(1),
          backward: () => shiftSelected(-1),
          del: deleteSelected,
        },
        artboard: artboardOf(hitEl) && {
          copyReact: () => { copyArtboardCode(hitEl, "react"); },
          copyHtml: () => { copyArtboardCode(hitEl, "html"); },
          refreshPoster: () => { refreshPoster(hitEl.id); },
          rename: () => renameArtboard(hitEl),
        },
        cut: () => {
          if (!canWrite) return;
          copyToSystemClipboard(S.cut(stream));
          chromeDirty = true;
        },
        copy: () => {
          const t = S.eds[stream].copy();
          copyToSystemClipboard(t);
        },
        pasteHere: () => pasteAtPoint(w),
        duplicate: () => { S.act(stream, x => x.cloneSelection(20, 20)); chromeDirty = true; },
        del: () => { S.act(stream, x => x.deleteIds([...x.sel])); chromeDirty = true; },
        group: () => { S.act(stream, x => x.group()); chromeDirty = true; },
        ungroup: () => { S.act(stream, x => x.ungroup()); chromeDirty = true; },
        tidy: () => { S.act(stream, x => x.tidySelection()); chromeDirty = true; },
        reorder: how => { S.act(stream, x => x.reorder(how)); chromeDirty = true; },
        moveToLayer: layerId => { S.act("board", x => x.moveToLayer(layerId)); chromeDirty = true; },
        toggleLock: () => { S.act(stream, x => x.toggleLock()); chromeDirty = true; },
        fitToChildren: () => {
          const selectedList = hitEl ? (ed.sel.has(hitEl.id) ? ed.selected() : [hitEl]) : [];
          const frames = selectedList.filter(el => el && !isLabel(el) && el.type === "frame" && ed.doc.editable(el));
          if (frames.length !== 1) return;
          const frameId = frames[0].id;
          let editable = false;
          let fitted = false;
          let hasChildren = false;
          const acted = S.act(stream, x => {
            const liveFrame = x.doc.get(frameId);
            if (!liveFrame || !x.doc.editable(liveFrame)) return;
            editable = true;
            hasChildren = x.doc.live().some(c => !isLabel(c) && c.frameId === frameId);
            fitted = Boolean(x.fitContainerToChildren(frameId));
          });
          if (!acted || !editable) return;
          if (fitted) toast("Fitted frame to children", 1600);
          else if (!hasChildren) toast("Frame has no children to fit", 1800);
          else toast("Frame already fits children", 1600);
          chromeDirty = true;
        },
        spliceImage: (cols, rows) => {
          const selectedList = hitEl ? (ed.sel.has(hitEl.id) ? ed.selected() : [hitEl]) : [];
          const imgs = selectedList.filter(el => el && !isLabel(el) && el.type === "image");
          if (imgs.length !== 1) return;
          S.act(stream, x => x.spliceImage(imgs[0].id, { cols, rows }));
          chromeDirty = true;
        },
        copyLink: () => {
          const selectedList = hitEl ? (ed.sel.has(hitEl.id) ? ed.selected() : [hitEl]) : [];
          copyElementDeepLink(selectedList, hitEl);
        },
        addComment: () => startComment(p),
        selectAll: () => { S.key("a", { cmd: true }); chromeDirty = true; },
        addStickyNote: () => { S.placeNote(w); chromeDirty = true; },
        zoomToFit: () => { S.fit(); chromeDirty = true; },
        resetZoom: () => { S.zoomAt(1); chromeDirty = true; },
      },
    });
    const x = typeof e.clientX === "number" ? e.clientX : p.x;
    const y = typeof e.clientY === "number" ? e.clientY : p.y;
    contextMenu.open({ x, y, items, opener: canvas });
  });
  const image = imageCache(allFiles, () => { dirty = true; });
  let dirty = true, seen = -1;

  // ── painting ──
  const paintedLinks = new Set();
  let hoveredIndicator = "";
  let hoverKey = "", hoverDirty = false;
  /** Point `nodeHover` at what is under the pointer now. @returns {any} the plain element there when it is over no artboard node */
  function findHover() {
    nodeHover = hoverPoint && artboards.hasLive() ? artboards.hit(hoverPoint) : null;
    const B = S.eds.board;
    const native = hoverPoint && !nodeHover && !ui.inspect.on ? hitTest(B.doc, B.toWorld(hoverPoint), B.tol()) : null;
    hoverKey = `${nodeHover?.el.id ?? ""}|${nodeHover?.row.nodeId ?? ""}|${native?.id ?? ""}|${altHeld}`;
    return native;
  }
  // A move of the pointer repaints only when it changes what the hover outline or the redlines are drawn for.
  function hoverMoved() {
    hoverDirty = false;
    const before = hoverKey;
    findHover();
    return hoverKey !== before;
  }
  /** The last poster each artboard has shown, decoded. @type {Map<string, string>} */
  const shownPosters = new Map();
  /**
   * A new poster is fetched and decoded before it can be painted. Until then the artboard shows its previous one, never
   * the dashed box of a missing picture. Once it is replaced, the previous one's bytes are let go.
   * @param {any[]} items
   */
  function keepPosters(items) {
    const B = S.eds.board;
    return items.map(item => {
      if (!item.id || (item.t !== "image" && !item.dash)) return item;
      const el = B.doc.get(item.id);
      if (!artboardOf(el)) return item;
      const before = shownPosters.get(el.id);
      if (item.t === "image" && image(el.fileId)) {
        if (before === el.fileId) return item;
        shownPosters.set(el.id, el.fileId);
        if (before) releasePoster(before);
        return item;
      }
      if (!before || before === el.fileId || !image(before)) return item;
      if (item.t === "image") return { ...item, fileId: before };
      const b = bounds({ ...el, angle: 0 }, B.doc), at = B.toScreen({ x: b.x, y: b.y }), { scale } = B.view;
      return { t: "image", id: el.id, fileId: before, mimeType: "image/png", x: at.x, y: at.y, w: b.w * scale, h: b.h * scale,
        angle: el.angle ?? 0, cx: at.x + b.w * scale / 2, cy: at.y + b.h * scale / 2, opacity: item.opacity };
    });
  }
  function releasePoster(fileId) {
    for (const ed of Object.values(S.eds)) if (ed.doc.live().some(el => el.fileId === fileId)) return;
    for (const ed of Object.values(S.eds)) delete ed.doc.files[fileId];   // an undo that needs it again fetches it again
    image.forget(fileId);
    for (const id of shownPosters.keys()) if (!S.eds.board.doc.get(id)) shownPosters.delete(id);
  }
  function draw() {
    syncLocalLayerFilter();
    checkInspect();
    const theme = THEMES[ui.theme];
    const items = keepPosters(S.displayList(theme));
    // A picture whose bytes haven't arrived is drawn by core as a dashed box (render.js); its bytes are asked for here
    // (the net dedupes, paces and rests; a picture the server doesn't have stays a dashed box).
    for (const [id, stamp] of S.missing()) net.want?.(id, stamp);
    // Pictures that came in with pasted elements or a library item hold their bytes here only (files never travel in ops): put them on the server too.
    for (const f of S.unsavedFiles()) net.put?.(f);
    const { w, h: hh } = S.eds.board.size;
    paintedLinks.clear();
    for (const item of items) {
      if (item.indicatorKey && item.indicatorKey === hoveredIndicator) {
        item.stroke = "#2563eb";
        item.width = Math.max(2.5, item.width);
      }
    }
    const coarse = isCoarse();
    const selectedNode = nodeSelection?.row.nodeId;
    if (nodeSelection && !S.eds.board.sel.has(nodeSelection.el.id)) nodeSelection = null;
    const { background, foreground:liveForeground } = artboards.sync(items, coarse, draft?.id ?? nodeSelection?.el.id, ui.inspect.on ? ui.inspect.id : null);
    const board=S.eds.board;
    if (nodeSelection) {
      const updated=artboards.lookup(nodeSelection.el.id,nodeSelection.row.nodeId);
      if (updated!==undefined && (updated?.hash!==nodeSelection.hash || updated?.row!==nodeSelection.row)) nodeSelection=updated;
    }
    if (nodeSelection?.row.nodeId!==selectedNode) chromeDirty=true;
    if (inspectSel) {
      const updated=artboards.lookup(inspectSel.el.id,inspectSel.row.nodeId);
      if (updated!==undefined && updated?.row!==inspectSel.row) { inspectSel=updated; chromeDirty=true; }
    }
    const shownNode=nodeSelection ?? inspectSel;
    const native=findHover();
    const foreground=liveForeground ?? (native?[]:null);
    const preview=nodePress?.preview;
    if (foreground) {
      if (native) {
        const {screen}=projection(native,board.view);
        const cmds=[[0,0],[1,0],[1,1],[0,1],[0,0]].map(([x,y],i)=>{
          const point=screen({x:x*Math.abs(native.width),y:y*Math.abs(native.height)});
          return [i?"L":"M",point.x,point.y];
        });
        foreground.push({t:"path",cmds,stroke:theme.accent,width:1});
      }
      const hover = artboards.outline(nodeHover, theme.accent, 1);
      const selected = artboards.outline(shownNode, theme.accent, 2,preview?.rect);
      if (hover) foreground.push(hover);
      for (const nodeId of extraNodeIds()) {
        const extra = artboards.outline({ el: nodeSelection.el, row: { nodeId } }, theme.accent, 2);
        if (extra) foreground.push(extra);
      }
      if (selected) foreground.push(selected);
    }
    paint(ctx, background, { width: w, height: hh, dpr: canvas.width / Math.max(1, w), background: theme.bg, image });
    const dpr = foreground ? foregroundDpr(w, hh, devicePixelRatio || 1, coarse) : 0;
    const fw = Math.round(w*dpr), fh = Math.round(hh*dpr);
    if (foregroundCanvas.width !== fw) foregroundCanvas.width = fw;
    if (foregroundCanvas.height !== fh) foregroundCanvas.height = fh;
    if (foreground) paint(foregroundCanvas.getContext("2d"), foreground, { width: w, height: hh, dpr, image });
    if (foreground) {
      const fg=foregroundCanvas.getContext("2d");
      if (shownNode) {
        const {row,el}=shownNode, project=projection(board.doc.get(el.id),board.view).screen;
        if (preview?.line) paintGuides(fg,project,[preview.line],false);
        if (canGripNode() && !preview?.line) {
          const r=preview?.rect??row.rect;
          fg.lineWidth=1.5; fg.strokeStyle=theme.accent; fg.fillStyle="#ffffff";
          for (const dir of handlesFor(r,board.view.scale)) {
            const p=project(handlePoint(r,dir));
            fg.fillRect(p.x-3.5,p.y-3.5,7,7); fg.strokeRect(p.x-3.5,p.y-3.5,7,7);
          }
        }
        if (altHeld && nodeHover?.el.id===el.id && nodeHover.row.nodeId!==row.nodeId)
          paintGuides(fg,project,redlines(row.rect,nodeHover.row.rect));
      } else if (altHeld && native && board.sel.size && !board.sel.has(native.id)) {
        const rect=b=>({x:b.x,y:b.y,width:b.w,height:b.h});
        paintGuides(fg,p=>board.toScreen(p),redlines(rect(board.selBox()),rect(bounds(native,board.doc))));
      }
    }
    for (const item of items) {
      const key = item.indicatorKey ?? cardSurfaceKey(item, S.eds.board.size);
      if (key) paintedLinks.add(key);
    }
    const docs = S.paintedEditors().map(ed => ed.doc);
    // The overlays still hear of an empty board: that is how the last player goes away.
    const visibleElements = docs.some(hasMedia) ? docs.flatMap(doc => doc.visible()) : [];
    const selectedIds = new Set([...S.eds.board.sel, ...S.eds.notes.sel]);
    videoOverlay.sync({
      displayItems: items,
      elements: visibleElements,
      docs,
      files: allFiles(),
      view: S.eds.board.view,
      viewport: { w, h: hh },
      selectedIds,
      dragging: !!S.gesture,
    });
    embedOverlay.sync({
      elements: visibleElements,
      docs,
      view: S.eds.board.view,
      viewport: { w, h: hh },
      selectedIds,
      dragging: !!S.gesture,
    });
    syncLinkHint();
    syncText();
  }

  function ensureInkVisible({ forceFocused = false } = {}) {
    const curVv = globalThis.visualViewport;
    if (!curVv || !Number.isFinite(curVv.height) || curVv.height <= 0) return;
    if (!isCoarse() && !lastPointerTouch) return;
    const ed = S.textEditor();
    if (!ed || !ed.textBox()) return;
    if (ink.style.display === "none") return;
    if (!forceFocused && document.activeElement !== ink) return;
    const rect = ink.getBoundingClientRect();
    const vvTop = Math.max(0, curVv.offsetTop || 0);
    const visibleBottom = vvTop + curVv.height - INK_KEYBOARD_PAD_PX;
    if (rect.bottom <= visibleBottom) return;
    const overflowPx = rect.bottom - visibleBottom;
    const maxUpPx = Math.max(0, rect.top - (vvTop + 16));
    const shiftPx = Math.min(overflowPx, maxUpPx);
    if (shiftPx <= 1) return;
    const B = S.eds.board;
    const scale = B.view.scale || 1;
    S.eds.notes.cancelCamera();
    B.animateViewTo({ ...B.view, y: B.view.y - shiftPx / scale });
    dirty = true;
  }
  onViewportChange = () => ensureInkVisible();

  function recoverDraft(failed, error) {
    draft = failed;
    ink.value = draft.text;
    ink.readOnly = false;
    saving = false;
    syncText();
    ink.focus();
    toast("Could not save artboard text. " + error.message, 6000);
  }
  async function saveDraft() {
    if (!draft || saving) return;
    const pending = draft;
    saving = ink.readOnly = true;
    try {
      if (pending.text !== (pending.base.nodes[pending.nodeId].text ?? "")) await writeAst(pending,(base,peer)=>editText({...pending,base},peer));
      draft = null;
      ink.style.transform = ink.style.transformOrigin = ink.style.background = "";
      dirty = true;
    } catch (error) {
      S.eds.board.flash=error.message;
    } finally {
      saving = ink.readOnly = false;
    }
    syncText();
  }
  function startDraft(hit) {
    const nodeId = hit.row.nodeId, node = hit.ast.nodes[nodeId];
    if (node?.type !== "text") { toast("Text inside a component instance cannot be edited here"); return; }
    if (!canEditNode() || node.provenance?.lockedByUser || !S.eds.board.doc.editable(hit.el)) { toast("This artboard is locked"); return; }
    draft = { id:hit.el.id, nodeId, hash:hit.hash, base:hit.ast, text:node.text ?? "", rect:hit.row.rect };
    ink.value = draft.text;
    syncText();
    ink.focus();
    ink.select();
  }
  function resetInkTypography() {
    Object.assign(ink.style, {
      fontFamily: "",
      fontWeight: "",
      fontStyle: "",
      textDecoration: "",
      lineHeight: "",
      letterSpacing: "",
      color: "",
    });
  }
  function syncText() {
    if (draft) {
      resetInkTypography();
      const ed = S.eds.board, el = ed.doc.get(draft.id);
      if (el) {
        const r = artboards.nodeRectOf("board", draft.id, draft.nodeId) ?? draft.rect;
        const p = projection(el, ed.view).screen(r);
        const size = parseFloat(draft.base.nodes[draft.nodeId].style?.typography?.size) || Math.min(32, r.height/1.25);
        Object.assign(ink.style, { display:"block", background:"var(--surface)", left:p.x+"px", top:p.y+"px", width:r.width+"px",
          height:Math.max(r.height,size*1.25+14)+"px", fontSize:size+"px", textAlign:"left", transformOrigin:"0 0",
          transform:`rotate(${el.angle || 0}rad) scale(${ed.view.scale})` });
      }
      document.body.classList.add("ink-field");
      return;
    }
    const ed = S.textEditor(), box = ed?.textBox();
    if (!box) {
      if (ink.style.display !== "none") {
        document.body.classList.remove("ink-field");
        ink.style.display = "none"; ink.value = "";
        resetInkTypography();
      }
      return;
    }
    // Safari needs the first focus in the finger's release event, not an intervening frame.
    if (lastPointerTouch && ed.pointers.size) return;
    const oldHeight = ink.style.height;
    const wasHidden = ink.style.display === "none" || !ink.style.display;
    const fontSize = isCoarse() ? Math.max(16, box.size) : box.size;
    const decs = [box.underline ? "underline" : "", box.strikethrough ? "line-through" : ""].filter(Boolean).join(" ") || "none";
    const theme = THEMES[ui.theme] ?? THEMES.light;
    const inkColor = box.color ? safeColor(resolveInk(box.color, theme) ?? theme.fg) : "";
    const fontFace = box.font && Object.prototype.hasOwnProperty.call(FACES, box.font) ? FACES[box.font] : "";
    Object.assign(ink.style, {
      display: "block",
      left: `${box.x}px`,
      top: `${box.y}px`,
      width: `${box.w}px`,
      height: `${box.h}px`,
      fontSize: `${fontSize}px`,
      textAlign: box.align,
      fontFamily: fontFace,
      fontWeight: box.weight ? String(box.weight) : "",
      fontStyle: box.italic ? "italic" : "normal",
      textDecoration: decs,
      lineHeight: box.lineHeight ? String(box.lineHeight) : "",
      letterSpacing: box.letterSpacing ? `${box.letterSpacing}px` : "",
      color: inkColor,
    });
    if (ink.value !== ed.text.value) ink.value = ed.text.value;
    // Soft wrapping can add lines beyond the explicit newlines in textBox().
    if ((isCoarse() || lastPointerTouch) && ink.scrollHeight > box.h) ink.style.height = `${ink.scrollHeight + 4}px`;
    if (document.activeElement !== ink) { ink.focus(); ink.setSelectionRange(ink.value.length, ink.value.length); }
    document.body.classList.toggle("ink-field", document.activeElement === ink);
    if (wasHidden || oldHeight !== ink.style.height) ensureInkVisible({ forceFocused: true });
  }
  ink.addEventListener("input", () => { if (draft) draft.text = ink.value; else S.textEditor()?.setText(ink.value); syncText(); });
  ink.addEventListener("keydown", e => {
    e.stopPropagation();
    if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) { e.preventDefault(); if (draft) void saveDraft(); else S.textEditor()?.commitText(); canvas.focus(); return; }
    if (draft || !S.may()) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey) {
      const k = String(e.key).toLowerCase();
      const flag = !e.shiftKey && k === "b" ? "bold"
        : !e.shiftKey && k === "i" ? "italic"
        : !e.shiftKey && k === "u" ? "underline"
        : e.shiftKey && k === "x" ? "strikethrough"
        : null;
      if (flag) {
        const ed = S.textEditor();
        if (!ed || ed.text?.frame) return;
        e.preventDefault();
        const start = ink.selectionStart, end = ink.selectionEnd;
        ed.toggleTextFormat(flag);
        dirty = true;
        chromeDirty = true;
        syncText();
        if (typeof start === "number" && typeof end === "number" && typeof ink.setSelectionRange === "function") {
          ink.setSelectionRange(start, end);
        }
      }
    }
  });
  ink.addEventListener("blur", () => {
    if (draft) { void saveDraft(); return; }
    document.body.classList.remove("ink-field");
    const ed = S.textEditor();
    if (ed?.text) ed.commitText();
  });

  new ResizeObserver(() => {
    const r = $("#canvas").getBoundingClientRect(), dpr = cappedDpr(r.width, r.height, devicePixelRatio || 1);
    paintedLinks.clear();   // assigning width clears the canvas, even if the dimensions are unchanged
    canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
    S.setSize(r.width, r.height); dirty = true; chromeDirty = true;
  }).observe($("#canvas"));

  // ── input ──
  const KEYS = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down", Backspace: "backspace", Delete: "delete", Escape: "escape", Enter: "enter", " ": "space", PageUp: "pageup", PageDown: "pagedown", Tab: "tab" };
  const keyName = e => e.altKey && e.code === "KeyG" ? "g" : e.altKey && (e.metaKey || e.ctrlKey) && e.code === "KeyK" ? "k" : KEYS[e.key] ?? (/^Digit\d$/.test(e.code) ? e.code.slice(5) : e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase());
  const mods = e => ({ shift: e.shiftKey, alt: e.altKey, cmd: e.metaKey, ctrl: e.ctrlKey });
  const BUTTONS = ["left", "middle", "right"];
  const at = e => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  let last = { t: 0, x: 0, y: 0, n: 0 }, clicks = 1, space = false;
  const countClick = e => { const p = at(e), now = clock.mono(); const n = now - last.t < 400 && Math.hypot(p.x - last.x, p.y - last.y) < 6 ? last.n + 1 : 1; last = { t: now, ...p, n }; return n; };
  const pmods = (e, base = e) => ({
    ...mods(base),
    lasso: isPhone() || base.altKey,   // how Select drags from an empty spot: a loop on phones, a box elsewhere
    button: BUTTONS[e.button ?? base.button] ?? "left",
    clickCount: clicks,
    space,
    pointerId: e.pointerId ?? base.pointerId ?? 0,
    pointerType: e.pointerType || base.pointerType || "mouse",
    isPrimary: typeof e.isPrimary === "boolean" ? e.isPrimary : (typeof base.isPrimary === "boolean" ? base.isPrimary : undefined),
    pressure: typeof e.pressure === "number" && Number.isFinite(e.pressure) ? e.pressure : undefined,
  });

  // The browser also applies its own IDNA tables to ASCII Punycode labels.
  function browserUrl(url) {
    try { return new URL(url); } catch { return null; }
  }
  // Strict https:// re-validation right before opening an external link card URL.
  function openSafeLink(rawUrl) {
    const parsed = parseLinkCardUrl(rawUrl);
    if (!parsed || !browserUrl(parsed.url)) return false;
    const opener = globalThis.window?.open ?? globalThis.open;
    if (typeof opener === "function") opener.call(globalThis.window ?? globalThis, parsed.url, "_blank", "noopener,noreferrer");
    return true;
  }
  // The plain `link` of a text or a shape: any strict http(s):// URL, parsed again right before opening, by core and by
  // the browser, which must both read its scheme as http or https.
  function openSafeTextLink(rawUrl, previous = navigationState()) {
    const target = parsePrototypeLink(rawUrl);
    if (target) {
      const ok = S.navigatePrototype(target, previous, {
        jumpToFrame, activateView,
        restoreFilter({ inspect, soloLayerId, activeViewId }) {
          ui.localView = { soloLayerId, activeViewId };
          if (ui.inspect.on) inspectArtboard(inspect ?? null);
          syncLocalLayerFilter({ force: true });
          chromeDirty = dirty = true;
        },
      });
      if (!ok && target.kind !== "back") toast(`Linked ${target.kind} not found`);
      return ok;
    }
    const url = safeHttpUrl(rawUrl), parsed = url ? browserUrl(url) : null;
    if (!url || !parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) return false;
    const opener = globalThis.window?.open ?? globalThis.open;
    if (typeof opener === "function") opener.call(globalThis.window ?? globalThis, url, "_blank", "noopener,noreferrer");
    return true;
  }
  // A press on a link, opened by its release if it stayed a click or tap: movement, a second pointer, a cancelled
  // pointer, a context menu, a long press and Escape all drop it. The press still reaches the session (a drag pans).
  /** @type {{ pointerId: number, x: number, y: number, slop: number, id: string, url: string, card: boolean, previous: ReturnType<typeof S.navigationState> } | null} */
  let linkPress = null;
  const isLinkTap = (e, p) => !!linkPress && (e.pointerId ?? 0) === linkPress.pointerId && Math.hypot(p.x - linkPress.x, p.y - linkPress.y) < linkPress.slop;
  const navigation = () => !S.may() || S.tool === "hand" || (ui.workspaceMode === "present" && S.tool !== "laser");
  const canOpenLinks = () => !ui.review && !space && (navigation() || S.tool === "select");
  // The destination of the linked text or shape under the pointer, shown above everything on the page: whatever the board paints
  // (white ink on white, something over the rest of the underline), a link never opens without having said so.
  const linkHint = h("div.link-hint", { role: "tooltip", hidden: true });
  document.body.append(linkHint);
  /** @type {{ x: number, y: number, clientX: number, clientY: number, modified: boolean } | null} */
  let linkPointer = null;
  let linkHintDirty = false;
  function pointLinkHint(e) {
    linkPointer = e ? { ...at(e), clientX: e.clientX, clientY: e.clientY, modified: e.metaKey || e.ctrlKey } : null;
    linkHintDirty = true;   // looked up once a frame, however many moves arrive
  }
  // DOM media paint above both streams even when pointer-events:none makes hit testing skip them.
  // A link inside an artboard opens on a click in Present and Inspect, and on a Cmd/Ctrl+click (`modified`) while drawing.
  function visibleLink(p, badgeOnly = false, modified = false) {
    const inner = artboards.hit(p);
    if (inner) return (ui.workspaceMode==="present" || ui.inspect.on || modified) && parsePrototypeLink(inner.link) ? { el:inner.el, url:inner.link } : null;
    const hit = S.linkAt(p, badgeOnly);
    const link = hit?.card ? { el: hit.el, url: hit.card.url, card: true, cardKey: hit.cardKey } : hit?.text;
    if (!link || !paintedLinks.has(link.cardKey ?? link.indicatorKey)) return null;
    const { left, top } = canvas.getBoundingClientRect();
    const { underline, radius } = link;
    for (const node of document.querySelectorAll?.("#canvas .video-el, #canvas .embed-el") ?? []) {
      const b = node.getBoundingClientRect();
      if (!b.width || !b.height) continue;
      const overlaps = (q, r) => left + q.x + r >= b.left && left + q.x - r <= b.right
        && top + q.y + r >= b.top && top + q.y - r <= b.bottom;
      if (overlaps(p, 0) || (underline && overlaps(underline, radius))) return null;
    }
    return link;
  }
  function syncLinkHint() {
    linkHintDirty = false;
    const link = linkPointer && canOpenLinks() && (!S.gesture || linkPress) ? visibleLink(linkPointer, false, linkPointer.modified) : null;
    const prototype = link && parsePrototypeLink(link.url);
    const url = link && (prototype ? { host: link.url, pathname: "/", search: "", hash: "" } : browserUrl(link.url));
    linkHint.hidden = !url;
    const indicator = url ? link.indicatorKey ?? "" : "";
    if (hoveredIndicator !== indicator) { hoveredIndicator = indicator; dirty = true; }
    const grip = ui.review || draft ? null : nodePress?.resize || (linkPointer && !S.gesture && !nodePress ? nodeGrip(linkPointer) : null);
    canvas.style.cursor = grip ? handleCursor(grip, nodeSelection?.el.angle) : ui.review ? "crosshair" : url ? "pointer" : S.may() || S.tool === "hand" ? S.ed.cursor() ?? "default" : "grab";
    if (!url || !linkPointer) return;
    // The host always in full, it says who gets the click; only the rest is cut.
    const rest = url.pathname === "/" && !url.search && !url.hash ? "" : url.pathname + url.search + url.hash;
    linkHint.classList.toggle("viewer-link", !S.may());
    const direct = prototype ? ui.workspaceMode === "present" || ui.inspect.on : navigation() || link.action;
    const gesture = !S.may() ? "Open" : direct ? "Click or tap to open" : "Cmd/Ctrl+click to open";
    const text = `${gesture} ${url.host}${rest.length > 60 ? `${rest.slice(0, 59)}…` : rest} ↗`;
    if (linkHint.textContent !== text) linkHint.textContent = text;
    const { w, h: hh } = S.eds.board.size, { x, y, clientX, clientY } = linkPointer;
    const flipX = x > w / 2, flipY = y > hh / 2;
    linkHint.style.left = `${clientX + (flipX ? -12 : 12)}px`;
    linkHint.style.top = `${clientY + (flipY ? -12 : 20)}px`;
    linkHint.style.transform = `translate(${flipX ? "-100%" : "0"}, ${flipY ? "-100%" : "0"})`;
  }
  function armLinkPress(e, p, hit, previous) {
    const ed = S.gesture ? S.eds[S.gesture] : null, pointerId = e.pointerId ?? 0;
    // No gesture: a press the session refused (someone else's note). Otherwise it must be the only pointer, off the handles, not a palm.
    if (ed && (!ed.g || ed.pointers.size !== 1 || !ed.pointers.has(pointerId) || HANDLE_GESTURES.has(ed.g.kind))) return;
    if (!ed) S.flash = null;   // the "someone else's note" notice is about editing it, not opening its link
    linkPress = { previous, pointerId, x: p.x, y: p.y, slop: S.eds.board.dragSlop(e.pointerType || "mouse"), id: hit.el.id, url: hit.url, card: !!hit.card };
  }
  function findEmbedHit(p, { playOnly = true } = {}) {
    for (const ed of S.paintedEditors().reverse()) {
      const w = ed.toWorld(p);
      const hit = hitTest(ed.doc, w, ed.tol());
      if (!hit) continue;
      const embed = parseEmbedFromElement(hit);
      if (!embed) continue;
      if (playOnly) {
        const btn = embedPlayButtonRect(hit);
        if (!btn) continue;
        const loc = hit.angle ? toLocal(hit, w) : w;
        if (loc.x < btn.x || loc.x > btn.x + btn.w || loc.y < btn.y || loc.y > btn.y + btn.h) continue;
      }
      return { el: hit, embed };
    }
    return null;
  }

  /** A press in Inspect: released where it began it picks what is under it; moved, it pans. @type {{ x: number, y: number, pointer: number, slop: number } | null} */
  let inspectPress = null;
  // Pointer input: core Editor owns multi-touch (pinch-zoom/pan, 2/3-finger tap undo/redo, palm rejection).
  canvas.addEventListener("pointerdown", e => {
    hoverPoint=null; hoverDirty=true;
    lastPointerTouch = e.pointerType === "touch";
    linkPress = null;
    canvas.focus(); canvas.setPointerCapture?.(e.pointerId); e.preventDefault();
    if (ui.sheet) setSheet(null, { restore: false });
    if (ui.colorPicker && !isPhone()) { cancelActiveSampler(); ui.colorPicker = null; chromeDirty = true; }
    clicks = Math.max(e.detail || 0, countClick(e));
    const p = at(e);
    if (ui.review === "markup" && e.button === 2) return;
    if (ui.review === "comment") {
      const button = e.button ?? 0;
      if (button === 0 || button === 1) tapPan.down(e.pointerId ?? 0, p, { type: e.pointerType || "mouse", tap: button === 0 && !space, primary: e.isPrimary === true });
      return;
    }
    let pending = null;
    pointLinkHint(e);
    if (e.button === 0 && canOpenLinks()) {
      const modified = e.metaKey || e.ctrlKey;
      const link = ui.inspect.on && e.altKey ? null : visibleLink(p, !navigation() && !modified && clicks < 2, modified);
      // Preserve Draw card badge, double-click and modifier actions.
      if (link?.card && !navigation()) {
        openSafeLink(link.url);
        chromeDirty = true;
        return;
      }
      if (link && parsePrototypeLink(link.url)) {
        if (!S.may() || ui.workspaceMode === "present" || ui.inspect.on || modified) pending = link;
      } else if (link && (navigation() || link.action || (modified && clicks < 2)) && browserUrl(link.url)) pending = link;
      const embedHit = pending ? null : findEmbedHit(p, { playOnly: clicks < 2 });
      if (embedHit) {
        embedOverlay.activate(embedHit.el.id);
        chromeDirty = true;
        return;
      }
    }
    if (S.tool === "image" && !pending) { openPicker(); return; }
    // Present may still have a drawing tool selected. Dragging from a link must pan.
    const input = pmods(e);
    nodePress = null;
    inspectPress = ui.inspect.on && !pending && e.button === 0 && !S.ed.pointers.size ? { ...p, pointer: e.pointerId, slop: S.eds.board.dragSlop(e.pointerType || "mouse") } : null;
    if (!pending && !draft && !space && !ui.review && ui.workspaceMode!=="present" && S.tool === "select" && e.button === 0 && !S.ed.pointers.size) {
      // A handle on the artboard's edge reaches a little outside it, where nothing inside is hit.
      const resize = nodeGrip(p), inner = artboards.hit(p) ?? (resize ? nodeSelection : null);
      if (inner) {
        const selection=nodeSelection?.el.id===inner.el.id?nodeSelection:null;
        const deep=e.metaKey||e.ctrlKey;
        nodePress = { ...p, pointer:e.pointerId, inner, clicks, deep, selection };
        if (selection && selection.hash===inner.hash && !e.altKey && (resize || !e.shiftKey || !deep)) {
          const start=projection(inner.el,S.eds.board.view).design(p);
          Object.assign(nodePress,{owned:true,start,resize,toggle:e.shiftKey && !resize});
          return;
        }
        const board=S.eds.board, path=board.scopePath(inner.el);
        // Native ancestors come before the artboard's own node hierarchy.
        if (!deep && (!board.inScope(path) || board.scopeStack.length<path.length)) nodePress=null;
        else input.clickCount = 1;
      } else nodeSelection = null;
    }
    if (pending && (pending.action || parsePrototypeLink(pending.url) || ui.workspaceMode === "present")) input.space = true;
    const previous = pending && navigationState();
    S.pointerDown(p, input);
    if (pending) armLinkPress(e, p, pending, previous);
    if (!ui.review) longPress.onPointerDown(e, p);
    if (collab && S.tool === "laser" && e.button === 0 && S.ed.pointers.size <= 1) collab.laser(worldAt(p));
  });
  // A finger on a pin never reaches the canvas, and it counts in comment mode all the same (pressPin): from there it is
  // followed on the document, as a zoom may take the pin away under it.
  for (const [type, next] of /** @type {const} */ ([["pointermove", "move"], ["pointerup", "up"], ["pointercancel", "cancel"]]))
    document.addEventListener(type, e => { if (ui.review === "comment" && e.target !== canvas) tapPan[next](e.pointerId ?? 0, at(e)); });
  canvas.addEventListener("pointerleave", () => { pointLinkHint(null); hoverPoint=null; hoverDirty=true; });
  addEventListener("blur",()=>{ nodePress=null; hoverPoint=null; altHeld=false; dirty=true; });
  canvas.addEventListener("pointercancel", () => { nodePress = inspectPress = null; dirty=true; });
  function moveNode(p,locked) {
    const press=nodePress;
    if (!press.dragging && Math.hypot(p.x-press.x,p.y-press.y)<S.eds.board.dragSlop()) return;
    last.t=-Infinity;
    press.dragging=true;
    if (press.toggle) return;
    const {selection,start,resize}=press;
    const point=projection(selection.el,S.eds.board.view).design(p);
    const r=selection.row.rect;
    if (resize || (start.x>=r.x && start.y>=r.y && start.x<=r.x+r.width && start.y<=r.y+r.height))
      press.preview=previewDrag(selection,start,point,resize,locked);
    dirty=true;
  }
  /** @param {any} hit @param {NonNullable<ReturnType<typeof previewDrag>>} preview */
  async function commitDrag(hit,preview) {
    try {
      // Where the parent's layout puts the resized node decides the offset that keeps its opposite edge: measure it first.
      const rects="unplaced" in preview && preview.unplaced ? await artboards.measure(preview.unplaced(hit.ast,S.connection.client)) : undefined;
      await applyNodes((d,p)=>preview.transform(d,p,rects),{hit,ids:[hit.row.nodeId]});
    } catch (error) { toast("Could not resize. "+error.message,4000); }
  }
  canvas.addEventListener("pointermove", e => {
    if (nodePress?.owned && nodePress.pointer===e.pointerId) { moveNode(at(e),e.shiftKey); return; }
    if (ui.review === "comment") { const p = at(e); tapPan.move(e.pointerId ?? 0, p); collab?.pointer(worldAt(p)); return; }
    if (linkPress && (e.pointerId ?? 0) === linkPress.pointerId && !isLinkTap(e, at(e))) linkPress = null;
    pointLinkHint(e.pointerType === "touch" && !linkPress ? null : e);
    const highRate = S.gesture && (S.tool === "freedraw" || S.tool === "highlighter" || S.tool === "laser");
    const coalesced = highRate && typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : null;
    if (coalesced && coalesced.length > 0) {
      for (const ce of coalesced) {
        const cp = at(ce);
        longPress.onPointerMove(ce, cp);
        S.pointerMove(cp, pmods(ce, e));
        if (collab && S.tool === "laser" && S.gesture && (ce.buttons & 1) && S.ed.pointers.size <= 1) collab.laser(worldAt(cp));
      }
      if (collab && S.ed.pointers.size <= 1) collab.pointer(worldAt(at(e)));
      return;
    }
    const p = at(e);
    if (nodePress && Math.hypot(p.x-nodePress.x,p.y-nodePress.y) >= S.eds.board.dragSlop(e.pointerType)) nodePress = null;
    hoverPoint=!ui.review && !e.buttons && (S.tool==="select" || ui.inspect.on)?p:null;
    altHeld=e.altKey;
    hoverDirty=true;
    longPress.onPointerMove(e, p);
    // Preserve the painted view until the press becomes a drag. Pan uses total displacement from down.
    if (!linkPress || S.ed.g?.kind !== "pan") S.pointerMove(p, pmods(e));
    if (collab && S.ed.pointers.size <= 1) {
      const w = worldAt(p);
      collab.pointer(w);
      if (S.tool === "laser" && S.gesture && (e.buttons & 1)) collab.laser(w);
    }
  });
  canvas.addEventListener("pointerup", e => {
    if (ui.review === "comment") { tapPan.up(e.pointerId ?? 0, at(e)); collabTick(); return; }
    longPress.onPointerUp(e);
    const p = at(e), tapped = isLinkTap(e, p) ? linkPress : null;
    linkPress = null;
    pointLinkHint(e.pointerType === "touch" ? null : e);   // a lifted finger points at nothing
    const press = nodePress;
    if (press?.owned && press.pointer===e.pointerId) {
      moveNode(p,e.shiftKey);
      if (press.preview && canEditNode()) void commitDrag(press.selection,press.preview);
    } else S.pointerUp(p, pmods(e));
    chromeDirty = dirty = true;
    nodePress = null;
    if (press && !press.dragging && press.pointer === e.pointerId && !S.ed.pointers.size && Math.hypot(p.x-press.x,p.y-press.y) < S.eds.board.dragSlop(e.pointerType)) {
      const inner = artboards.hit(p);
      if (press.toggle) { if (inner && nodeSelection?.el.id===inner.el.id) toggleNode(inner); }
      else if (inner && inner.el.id === press.inner.el.id && inner.row.nodeId === press.inner.row.nodeId) {
        const current=press.selection?.row.nodeId;
        const double=press.clicks%2===0 && !press.deep && !e.shiftKey;
        const id=drill(inner.ast,inner.row.nodeId,current,double,press.deep);
        nodeExtras=null;
        nodeSelection=id?artboards.lookup(inner.el.id,id) ?? null:null;
        if (double && id===inner.row.nodeId && inner.row.isText && canEditNode()) startDraft(inner);
      }
    }
    if (e.pointerType === "touch" && S.textEditor()) syncText();
    const link = tapped && canOpenLinks() && visibleLink(p, false, true);   // the board may have changed under the press: open only what is still there
    if (inspectPress?.pointer === e.pointerId && Math.hypot(p.x - inspectPress.x, p.y - inspectPress.y) < inspectPress.slop) inspectTap(p);
    inspectPress = null;
    if (link && link.el.id === tapped.id && link.url === tapped.url && !!link.card === tapped.card) {
      if (tapped.card) openSafeLink(link.url);
      else openSafeTextLink(link.url, tapped.previous);
    }
    collabTick();
  });
  // A finger's tap is followed by a click at the same place, which would land on the sheet the tap has just opened there
  // (its backdrop: the composer would close again). Preventing touchend stops that click.
  canvas.addEventListener("touchend", e => {
    const editing = S.textEditor();
    if (editing) syncText();
    if ((ui.review || editing) && e.cancelable !== false) e.preventDefault();
  }, { passive: false });
  canvas.addEventListener("pointercancel", e => {
    tapPan.cancel(e.pointerId ?? 0);
    longPress.onPointerCancel(e);
    linkPress = null;
    pointLinkHint(null);
    S.pointerCancel(at(e), pmods(e)); chromeDirty = true;
    collabTick();
  });
  canvas.addEventListener("wheel", e => {
    linkPress = null;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) { const s = S.eds.board.view.scale * Math.exp(-e.deltaY * 0.01); S.zoomAt(Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, s)), at(e)); }
    else S.wheel({ x: e.deltaX, y: e.deltaY }, at(e), mods(e));
    // No chromeDirty (C-2): the zoom % is updated in place; nothing else the chrome shows moves with the view.
  }, { passive: false });
  canvas.addEventListener("dblclick", e => e.preventDefault());
  // Prevent WebKit page-zoom gestures on the board canvas (Chrome/Safari on iOS).
  const stopGesture = e => { linkPress = null; e.preventDefault(); };
  for (const t of ["gesturestart", "gesturechange", "gestureend"]) {
    canvas.addEventListener(t, stopGesture, { passive: false });
    $("#canvas").addEventListener(t, stopGesture, { passive: false });
  }

  const tagOf = el => (typeof el?.tagName === "string" ? el.tagName.toUpperCase() : "");
  const attrOf = (el, name) => (typeof el?.getAttribute === "function" ? el.getAttribute(name) : el?.attrs?.[name] ?? null);
  const hasClass = (el, cls) => (typeof el?.classList?.contains === "function" ? el.classList.contains(cls) : false);
  const matchUp = (el, pred) => {
    for (let x = el; x; x = x.parentNode ?? null) if (pred(x)) return true;
    return false;
  };
  const isContentEditableAttr = el => {
    const v = attrOf(el, "contenteditable");
    return v != null && v.toLowerCase() !== "false";
  };
  // A colour input takes no typing and keeps the focus after its picker closes, so the board keeps its keys.
  const isEditable = el => matchUp(el, x =>
    (/^(INPUT|TEXTAREA|SELECT)$/.test(tagOf(x)) && attrOf(x, "type") !== "color") || x.isContentEditable === true || isContentEditableAttr(x)
  );
  const inDialog = el => matchUp(el, x =>
    hasClass(x, "dialog") || hasClass(x, "dialog-veil") || attrOf(x, "role") === "dialog" || tagOf(x) === "DIALOG"
  );
  const isInteractive = el => matchUp(el, x =>
    /^(BUTTON|A|SUMMARY)$/.test(tagOf(x)) || attrOf(x, "role") === "button" || attrOf(x, "role") === "slider"
  );
  const isSlider = el => matchUp(el, x => attrOf(x, "role") === "slider");

  // Coexist `#dialogs` (mermaid/embed/export/share) with `document.body`-mounted modals
  // (`help-dialog.js`, `views-menu.js`, `settings-dialog.js`, `versions-dialog.js`, `move.js`) via `a11y.js`.
  const hasOpenDialog = () => Boolean($("#dialogs")?.childNodes?.length) || hasActiveOverlay();

  /** A key for the selected artboard nodes. @returns {boolean} false: it isn't one of theirs */
  function nodeKey(k,m) {
    const mod=m.cmd||m.ctrl, plain=!mod && !m.alt;
    const arrow={left:[-1,0],right:[1,0],up:[0,-1],down:[0,1]}[k];
    const run=arrow && plain ? ()=>nudgeSelected(arrow[0]*(m.shift?10:1),arrow[1]*(m.shift?10:1))
      : mod && !m.alt && !m.shift && k==="d" ? duplicateSelected
      : mod && !m.alt && !m.shift && k==="g" ? ()=>wrapSelected(false)
      : plain && (k==="delete"||k==="backspace") ? deleteSelected
      : plain && m.shift && k==="a" ? autoLayoutSelected
      : mod && m.alt && k==="k" ? makeComponentSelected
      : mod && m.alt && k==="g" ? ()=>{}                        // "Wrap in frame" is the board's; it has nothing to do in here
      : null;
    if (run && canEditNode() && !S.gesture) run();
    return Boolean(run);
  }
  // Shift+A on one layout container turns its layout on and off; anything else gets wrapped in one.
  function autoLayoutSelected() {
    const id=nodeSelection.row.nodeId;
    if (!extraNodeIds().length && ["box","grid","button","badge","table"].includes(nodeSelection.ast.nodes[id].type)) return applyNodes((d,p)=>toggleFlex(d,id,p));
    return wrapSelected(true);
  }

  document.addEventListener("keydown", e => {
    if (e.defaultPrevented) return;
    const t = e.target;
    const k0 = keyName(e), m0 = mods(e);
    if (e.key === "Escape") linkPress = null;
    const resolved = resolveKeybind(userSettings, e);
    if (resolved?.kind === "action" && resolved.action === "action.views" && viewsMenu.isOpen()) {
      e.preventDefault(); e.stopPropagation?.();
      viewsMenu.close({ restoreFocus: true });
      return;
    }
    if (resolved?.kind === "action" && resolved.action === "action.settings" && settingsDialog.isOpen()) {
      e.preventDefault(); e.stopPropagation?.();
      settingsDialog.close({ restoreFocus: true });
      return;
    }
    // Why: `?` close-toggle runs before `hasOpenDialog()` so an open Help modal can toggle itself
    // closed even though its own `trapFocus` overlay makes `hasOpenDialog()` return `true`.
    if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey && !isEditable(t) && isHelpDialogOpen(document)) {
      e.preventDefault(); e.stopPropagation?.();
      closeHelpDialog({ doc: document, restoreFocus: true });
      return;
    }
    if (hasOpenDialog() || isEditable(t) || inDialog(t) || isSlider(t)) return;   // inputs, dialogs, sliders keep their keys
    if (e.key==="Alt") { altHeld=true; dirty=true; }
    if (e.key==="Escape" && nodePress?.owned) {
      nodePress=null; dirty=true; e.preventDefault(); return;
    }
    if (nodeSelection && !draft && !S.textEditor()) {
      if (innerSelected() && nodeKey(k0,m0)) { e.preventDefault(); return; }
      if (!S.gesture && !ui.review && (k0==="escape" || (m0.shift && k0==="enter"))) {
        e.preventDefault(); parentSelection(); return;
      }
    }
    if (e.key === "Escape" && ui.inspect.on && !ui.sheet && !ui.moreOpen) {
      e.preventDefault(); e.stopPropagation?.();
      if (inspectSel) { inspectSel = null; dirty = chromeDirty = true; } else setInspect(false);
      return;
    }
    if (e.key === "Escape" && S.cancelSelect()) { e.preventDefault(); e.stopPropagation?.(); chromeDirty = true; return; }
    if (e.key === "Escape" && ui.colorPicker && !isPhone()) {
      e.preventDefault(); e.stopPropagation?.();
      cancelActiveSampler();
      ui.colorPicker = null;
      chromeDirty = true;
      return;
    }
    if (e.key === "Escape" && ui.modeMenuOpen) {
      e.preventDefault(); e.stopPropagation?.();
      closeModeMenuNow(true);
      return;
    }
    if (e.key === "Escape" && ui.workspaceMode === "present" && !ui.sheet && !ui.moreOpen && !viewsMenu.isOpen() && !settingsDialog.isOpen() && !versionsDialog?.isOpen() && !isHelpDialogOpen(document)) {
      e.preventDefault(); e.stopPropagation?.();
      setWorkspaceMode("draw");
      return;
    }
    if (e.key === "Escape" && ui.review && !ui.sheet) {
      e.preventDefault(); e.stopPropagation?.();
      if (ui.moreOpen) closeMoreMenuNow();
      else if (ui.statusOpen) closeStatusPanelNow(true);
      else if (S.textEditor()) S.textEditor().commitText();
      else if (!collab?.dismiss()) setReview(null);
      return;
    }
    if (isInteractive(t) && (e.key === "Enter" || e.key === " " || e.code === "Space")) return;   // let focused buttons/links activate
    if (e.key === " " || e.code === "Space") { space = true; linkHintDirty = true; linkPress = null; }
    const k = k0, m = m0;

    if (S.markup && S.key(k, m)) { e.preventDefault(); e.stopPropagation?.(); chromeDirty = true; return; }
    if (resolved?.kind === "frameBind") {
      e.preventDefault(); e.stopPropagation?.();
      activateFrameBindTarget(resolved.target);
      return;
    }
    if (resolved?.kind === "action") {
      const act = resolved.action;
      if (act === "action.markup") { e.preventDefault(); e.stopPropagation?.(); toggleMarkup(); return; }
      if (act.startsWith("tool.")) {
        if (S.markup) { e.preventDefault(); return; }
        const toolId = act.slice(5);
        if (pickTool(toolId)) { e.preventDefault(); e.stopPropagation?.(); chromeDirty = true; }
        else if (!S.may() && toolId !== "hand") { e.preventDefault(); e.stopPropagation?.(); }
        return;
      }
      if (act === "action.comment") { e.preventDefault(); e.stopPropagation?.(); toggleComment(); return; }
      if (ui.review && (act === "action.grid" || act === "action.toolLock")) { e.preventDefault(); e.stopPropagation?.(); return; }
      if (act === "action.newUiArtboard") { e.preventDefault(); e.stopPropagation?.(); if (S.role === "presenter") insertNewUiArtboard(); return; }
      if (act === "action.views") { e.preventDefault(); e.stopPropagation?.(); openViewsMenu(); return; }
      if (act === "action.settings") { e.preventDefault(); e.stopPropagation?.(); openSettingsDialog(); return; }
      if (act === "action.export") { e.preventDefault(); e.stopPropagation?.(); if (S.role === "presenter") openDialog("export"); return; }
      if (act === "action.panel") {
        const dc = designChromeState();
        const isModBackslash = resolved.combo === "Mod+\\" && userSettings.keybinds?.["action.panel"] !== "Mod+\\";
        if (isModBackslash && dc.eligible && !isPhone()) {
          e.preventDefault(); e.stopPropagation?.();
          ui.designChromeHidden = !ui.designChromeHidden;
          chromeDirty = true;
          return;
        }
        if (S.role === "presenter") { e.preventDefault(); e.stopPropagation?.(); setPanel({ type: "open" }); }
        return;
      }
      if (act === "action.grid") {
        if (S.role === "presenter" && S.may()) {
          e.preventDefault(); e.stopPropagation?.();
          S.act("board", ed => ed.setAppState({ grid: ed.grid ? 0 : 20 }), { settings: true });
          chromeDirty = true;
        }
        return;
      }
      if (act === "action.toolLock") { if (S.may()) { e.preventDefault(); e.stopPropagation?.(); S.toggleLock(); chromeDirty = true; } return; }
      if (act === "action.fit") { e.preventDefault(); e.stopPropagation?.(); S.fit(); chromeDirty = true; return; }
      if (act === "action.zoomReset") { e.preventDefault(); e.stopPropagation?.(); S.zoomAt(1); chromeDirty = true; return; }
      if (act === "action.zoomIn") { e.preventDefault(); e.stopPropagation?.(); S.zoomAt(Math.min(ZOOM_MAX, S.eds.board.view.scale * 1.25)); chromeDirty = true; return; }
      if (act === "action.zoomOut") { e.preventDefault(); e.stopPropagation?.(); S.zoomAt(Math.max(ZOOM_MIN, S.eds.board.view.scale / 1.25)); chromeDirty = true; return; }
      if (act === "action.nextFrame") { e.preventDefault(); e.stopPropagation?.(); stepBoardFrame(1); return; }
      if (act === "action.prevFrame") { e.preventDefault(); e.stopPropagation?.(); stepBoardFrame(-1); return; }
    }
    if (resolved?.kind === "unbound") {
      return;
    }
    if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault(); e.stopPropagation?.();
      openHelp();
      return;
    }

    if (!m.cmd && !m.ctrl && !m.alt && !m.shift && (e.key === "[" || e.key === "]")) {
      const hasSel = (activeEditor()?.sel?.size ?? 0) > 0;
      if ((!S.may() || !hasSel) && viewsOf(S.eds.board.doc).length > 0) {
        e.preventDefault(); e.stopPropagation?.();
        stepView(e.key === "]" ? 1 : -1);
        return;
      }
    }
    if (ui.review && (!viewKey(k, m) || k === "h")) return;   // Only navigation remains in review.
    if (S.key(k, m)) { e.preventDefault(); e.stopPropagation?.(); chromeDirty = true; }
  });
  document.addEventListener("keyup", e => { if(e.key==="Alt") {altHeld=false; dirty=true;} if (e.key === " " || e.code === "Space") { space = false; linkHintDirty = true; } });

  // Clipboard: the browser's own events (so paste runs once), images included.
  const hasSelection = () => Boolean(globalThis.getSelection?.()?.toString());
  const onCanvas = (e, { checkSelection = false } = {}) => {
    const t = e?.target ?? document.activeElement;
    if (hasOpenDialog() || isEditable(t) || inDialog(t)) return false;
    if (document.activeElement && (isEditable(document.activeElement) || inDialog(document.activeElement))) return false;
    // Why: only let a non-empty browser text selection block copy/cut when focus is outside `#board`
    // (preserving native text copying in the Notes/Comments drawer without blocking canvas copy).
    if (checkSelection && document.activeElement !== canvas && hasSelection()) return false;
    return true;
  };
  /** Put the selected artboard nodes on the clipboard. @returns {boolean} false: none is selected */
  function copySelectedNodes(e) {
    if (!innerSelected() || draft || S.textEditor()) return false;
    const { json, text } = copyNodes(nodeSelection.ast, selectedNodeIds(), nodeSelection.el.id);
    e.clipboardData.setData(AST_MIME, json);
    e.clipboardData.setData("text/plain", text);
    e.preventDefault();
    return true;
  }
  /** Paste artboard nodes into the selected node or artboard. @returns {boolean} false: the clipboard has none, or there is no artboard to take them */
  function pasteClipNodes(e) {
    const json = e.clipboardData?.getData(AST_MIME), B = S.eds.board;
    const only = B.sel.size === 1 ? B.selected()[0] : null;
    const el = nodeSelection?.el ?? (artboardOf(only) ? only : null);
    if (!json || !el || !canEditNode()) return false;
    const hit = nodeSelection ?? unmeasured(el, getArtboardAst(el.id)?.rootId);
    if (!hit) { toast("This artboard is still loading. Try again."); return true; }
    try {
      const clip = parseClip(json), selected = hit.row.nodeId, roots = clip.source === el.id ? clip.roots : [];
      applyNodes((d, p) => { const { parent, index } = pasteTarget(d, selected, roots); return pasteNodes(d, clip, parent, index, p); }, { hit, ids: [selected], select: true });
    } catch (error) { toast("Could not paste. " + error.message); }
    return true;
  }
  document.addEventListener("copy", e => { if (!onCanvas(e, { checkSelection: true }) || copySelectedNodes(e)) return; const t = S.copy(); if (t) { e.clipboardData.setData("text/plain", t); e.preventDefault(); } });
  document.addEventListener("cut", e => {
    if (!onCanvas(e, { checkSelection: true }) || !S.may() || ui.review) return;
    if (innerSelected() && !canEditNode()) return;
    if (copySelectedNodes(e)) { deleteSelected(); return; }
    const t = S.cut(); if (t) { e.clipboardData.setData("text/plain", t); e.preventDefault(); }
  });
  document.addEventListener("paste", e => {
    if (!onCanvas(e)) return;
    e.preventDefault();
    if (editStopped("pasted")) return;
    if (pasteClipNodes(e)) return;
    const files = [...(e.clipboardData?.files ?? [])].filter(f => f.type.startsWith("image/") || f.type.startsWith("video/"));
    if (files.length) return files.forEach(f => (f.type.startsWith("video/") ? addVideoFile(f) : addPicture(f)));
    const text = e.clipboardData?.getData("text/plain");
    if (text) { pasteText(text); }
  });

  // Explicit clipboard read for mobile (Chrome on iOS / WKWebView): must be invoked directly from a tap gesture
  // so iOS displays its native Paste confirmation pill and returns ClipboardItem[].
  let pasting = false;
  async function pasteFromClipboard() {
    if (pasting) return false;
    if (editStopped("pasted")) return false;
    const clip = globalThis.navigator?.clipboard;
    pasting = true;
    try {
      if (typeof clip?.read === "function") {
        let items;
        try {
          items = await clip.read();
        } catch (err) {
          if (err?.name === "NotAllowedError" || err?.name === "SecurityError") toast("Clipboard paste was cancelled");
          else if (err?.name === "NotFoundError" || err?.name === "DataError") toast("Nothing to paste from clipboard");
          else toast("Couldn't read clipboard — try Photo / Video");
          return false;
        }
        if (editStopped("pasted")) return false;
        const list = Array.isArray(items) ? items : [...(items ?? [])];
        if (!list.length) { toast("Nothing to paste from clipboard"); return false; }
        try {
          let pastedMedia = false;
          for (const item of list) {
            const types = Array.isArray(item?.types) ? item.types : [...(item?.types ?? [])];
            const imgType = types.find(t => RASTER.test(t));
            if (imgType) {
              const blob = await item.getType(imgType);
              if (!blob) continue;
              const pic = RASTER.test(blob.type) ? blob : new Blob([blob], { type: imgType });
              await addPicture(pic);
              pastedMedia = true;
              continue;
            }
            const vidType = types.find(t => VIDEO_MIME.test(t));
            if (vidType) {
              const blob = await item.getType(vidType);
              if (!blob) continue;
              const vid = VIDEO_MIME.test(blob.type) ? blob : new Blob([blob], { type: vidType });
              await addVideoFile(vid);
              pastedMedia = true;
            }
          }
          if (pastedMedia) return true;
          for (const item of list) {
            const types = Array.isArray(item?.types) ? item.types : [...(item?.types ?? [])];
            if (!types.includes("text/plain")) continue;
            const blob = await item.getType("text/plain");
            const text = blob ? await blob.text() : "";
            if (text) {
              if (editStopped("pasted")) return false;
              await pasteText(text);
              return true;
            }
          }
        } catch (err) {
          if (err?.name === "NotAllowedError" || err?.name === "SecurityError") toast("Clipboard paste was cancelled");
          else toast("Couldn't read clipboard — try Photo / Video");
          return false;
        }
        toast("Nothing to paste from clipboard");
        return false;
      }
      if (typeof clip?.readText === "function") {
        try {
          const text = await clip.readText();
          if (text) {
            if (editStopped("pasted")) return false;
            await pasteText(text);
            return true;
          }
          toast("Nothing to paste — use Photo / Video for images");
          return false;
        } catch (err) {
          if (err?.name === "NotAllowedError" || err?.name === "SecurityError") toast("Clipboard paste was cancelled");
          else toast("Clipboard unavailable — use Photo / Video for images");
          return false;
        }
      }
      toast("Clipboard unavailable — use Photo / Video for images");
      return false;
    } finally {
      pasting = false;
    }
  }

  // Pictures, videos, diagrams and libraries: drop, paste, the Image tool's picker.
  const { addPicture, addVideoFile, pasteText, takeFiles } = createImporters({
    S,
    net,
    clock,
    toast,
    getLibrary: () => ui.library,
    setLibrary,
    onDirty: () => { chromeDirty = true; },
  });
  const picker = $("#picker");
  function openPicker() { if (!editStopped("added")) picker.click(); }
  picker.addEventListener("change", () => { if (!editStopped("added")) takeFiles([...picker.files]); picker.value = ""; if (S.tool === "image") S.setTool("select"); });
  $("#canvas").addEventListener("dragover", e => { e.preventDefault(); });
  $("#canvas").addEventListener("drop", e => {
    e.preventDefault();
    if (editStopped("added")) return;
    takeFiles([...(e.dataTransfer?.files ?? [])], S.eds.board.toWorld(at(e)));
  });

  // ── chrome ──
  // What the chrome shows from the boards, computed once per Doc revision (Doc.rev bumps on every applied change,
  // local or the room's; never on a pan or zoom), so a frame never scans every element (C-2, C-8).
  const perRev = fn => { let d = null, r = -1, v; return doc => (doc === d && doc.rev === r ? v : ((d = doc), (r = doc.rev), (v = fn(doc)))); };
  const notesInfo = perRev(doc => {
    const labels = new Map(), notes = [];
    for (const e of doc.live()) { if (e.customData?.markup === true) continue; if (!isLabel(e)) notes.push(e); else if (e.containerId && !labels.has(e.containerId)) labels.set(e.containerId, e); }
    notes.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
    return { notes, labels };
  });
  const boardInfo = perRev(() => {
    const B = S.eds.board, live = B.doc.live();
    const counts = {};
    for (const e of live) if (!isLabel(e)) { const l = e.customData?.layer ?? ""; counts[l] = (counts[l] ?? 0) + 1; }
    const frames = listNamedFrames(B.doc);
    const marks = [...new Set(live.map(e => e.customData?.anim?.start).filter(Number.isFinite))];
    const spans = timelineSpans(live);
    const tracks = timelineTracks(B.doc);
    const cues = cuesOf(B.doc);
    const spansSig = JSON.stringify(spans.map(s => [s.id, s.preset, s.start, s.duration, s.easing, s.loop]));
    const tracksSig = JSON.stringify(tracks.map(t => [t.id, t.label, t.preset, t.start, t.duration, t.easing, t.loop, t.order]));
    const cuesSig = JSON.stringify(cues.map(c => [c.id, c.at, c.label]));
    const maxCueAt = cues.length ? cues[cues.length - 1].at : 0;
    return { frames, framesSig: JSON.stringify(frames.map(f => [f.id, f.name ?? ""])), marks, spans, spansSig, tracks, tracksSig, cues, cuesSig, dur: Math.max(B.duration(), maxCueAt), counts: JSON.stringify(counts) };
  });
  const notesCount = () => notesInfo(S.eds.notes.doc).notes.length;
  // Updated in place every frame (cheap compares), never by a rebuild: the zoom % and the connection pill.
  const zoomPct = h("span.pct");
  const tl = { fill: null, head: null, needle: null, text: null, track: null, sig: "" };
  function timelineInPlace() {
    if ((!tl.fill && !tl.needle) || S.role !== "presenter") return;
    const B = S.eds.board, { dur } = boardInfo(B.doc);
    updateTimelineInPlace(tl, B, dur);
  }
  // The pill: a click while not live reconnects now (the user's own click skips the resume jitter, C-4 / p8-tidy).
  // A view-only pill is a button: it opens the explanation of the role (PROTOCOL.md § Access explanation and requests): focusable, Enter and Space, Escape closes and returns focus.
  const pillEl = h("span.pill", { onclick: () => { if (explainable()) { why.toggle(); return; } if (S.status !== "live" && shouldProbe({ status: S.status, gesture: S.gesture })) reconnectNow(); },
    onkeydown: e => { if (explainable() && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); why.toggle(); } } });
  const explainable = () => !!access && pillEl.classList.contains("readonly");
  const why = pillPopover({ pill: pillEl, board, access, newKey, explain: access ? async () => { const r = await access.explainBoard(board); return r.why ? { why: r.why } : { error: r.error }; } : null });
  let statusPanelEl = null;
  function setStatusPanel(open, focusTrigger = false) {
    const next = Boolean(open);
    if (next) {
      contextMenu.close({ restoreFocus: false });
      if (ui.moreOpen) closeMoreMenuNow();
      if (ui.modeMenuOpen) closeModeMenuNow();
    }
    ui.statusOpen = next;
    statusTrigger.setAttribute("aria-expanded", String(next));
    if (statusPanelEl) statusPanelEl.hidden = !next;
    if (!next && why.isOpen()) why.close(false);
    if (!next && focusTrigger) statusTrigger.focus?.();
  }
  closeStatusPanelNow = (focusTrigger = false) => { if (ui.statusOpen) setStatusPanel(false, focusTrigger); };
  const statusTrigger = h("button.status-trigger.connected", {
    type: "button",
    "data-status-toggle": "1",
    "data-fk": "status-trigger",
    "aria-haspopup": "dialog",
    "aria-expanded": "false",
    "aria-label": "Board status: Live",
    title: "Board status: Live",
    onclick: () => setStatusPanel(!ui.statusOpen),
    onkeydown: e => {
      if (e.key === "Escape" && ui.statusOpen) { e.preventDefault(); setStatusPanel(false, true); }
    },
  }, h("span.dot"));
  const statusDescEl = h("p.status-desc");
  const statusReconnectBtn = h("button.btn.status-reconnect", {
    type: "button",
    hidden: true,
    onclick: () => { if (shouldProbe({ status: S.status, gesture: S.gesture })) reconnectNow(); },
  }, "Reconnect");
  const statusWhyBtn = h("button.btn.ghost.status-why-btn", {
    type: "button",
    hidden: true,
    "aria-haspopup": "dialog",
    onclick: () => { if (explainable()) why.toggle(); },
  }, "Why view-only?");
  let pillSig = "";
  function inPlace() {
    timelineInPlace();
    const z = `${Math.round(S.eds.board.view.scale * 100)}%`;
    if (zoomPct.textContent !== z) zoomPct.textContent = z;
    const pill = pillFor({ status: S.status, online: S.online, pending: S.pending, role: S.effective, readOnly: S.readOnly, congested: S.congested });
    const can = !!access && pill.cls === "readonly";
    const baseTitle = pillTitle(pill.cls);
    const title = baseTitle + (can ? " Press to see why." : "");
    const slowLink = S.status === "live" && S.congested && pill.cls === "reconnecting";
    const healthy = pill.cls === "connected";
    const statusWord = healthy ? ""
      : slowLink ? "Slow link"
      : pill.cls === "reconnecting" ? "Reconnecting"
      : pill.cls === "offline" ? "Offline"
      : "Read-only";
    const showReconnect = S.status !== "live" || !S.online;
    const canReconnect = showReconnect && shouldProbe({ status: S.status, gesture: S.gesture });
    const sig = JSON.stringify([pill, title, statusWord, showReconnect, canReconnect, can]);
    if (sig === pillSig) return;
    pillSig = sig;
    pillEl.className = `pill ${pill.cls}`; pillEl.title = title;
    if (can) { pillEl.setAttribute?.("role", "button"); pillEl.setAttribute?.("tabindex", "0"); pillEl.setAttribute?.("aria-haspopup", "dialog"); if (!pillEl.hasAttribute?.("aria-expanded")) pillEl.setAttribute?.("aria-expanded", "false"); }
    else { for (const a of ["role", "tabindex", "aria-haspopup", "aria-expanded"]) pillEl.removeAttribute?.(a); if (why.isOpen()) why.close(false); }
    replace(pillEl, h("span.dot"), pill.text, pill.sub ? h("span.sub", {}, ` · ${pill.sub}`) : null);
    statusTrigger.className = `status-trigger ${pill.cls}${healthy ? "" : " expanded"}`;
    statusTrigger.setAttribute("aria-label", healthy ? "Board status: Live" : `Board status: ${statusWord}`);
    statusTrigger.title = healthy ? "Board status: Live" : `${statusWord} — ${baseTitle}`;
    replace(statusTrigger, h("span.dot"), healthy ? null : h("span.status-word", {}, statusWord));
    statusDescEl.textContent = baseTitle;
    statusReconnectBtn.hidden = !showReconnect;
    statusReconnectBtn.disabled = !canReconnect;
    statusWhyBtn.hidden = !can;
  }
  let toastTimer = null;
  function toast(text, ms = 1800) {
    const el = $("#toast");
    el.setAttribute?.("role", "status");
    el.setAttribute?.("aria-live", "polite");
    el.setAttribute?.("aria-atomic", "true");
    el.textContent = text; el.hidden = false;
    if (toastTimer != null) clock.clear(toastTimer);
    toastTimer = clock.set(() => { toastTimer = null; el.hidden = true; }, ms);
  }
  const setPanel = op => { const n = applyPanel(ui.panel, op); if (n !== ui.panel) { ui.panel = n; put("plenary.panel", serializePanel(n)); if (!n.open) cancelActiveSampler(); } chromeDirty = true; };
  function setLibrary(items) { ui.library = items; saveLibrary(prefs, items); chromeDirty = true; }
  const setTheme = t => {
    ui.theme = applyThemeToDom(t);
    dirty = true;
    chromeDirty = true;
    collab?.setTheme(ui.theme);
  };
  let activeShare = null, dialogOpener = null, sheetTrap = null, sheetTrapKind = null, sheetOpener = null, sheetBackdropEl = null;
  function ensureSheetBackdrop() {
    if (sheetBackdropEl && sheetBackdropEl.parentNode) return sheetBackdropEl;
    const existing = $("#sheetBackdrop");
    if (existing) {
      sheetBackdropEl = existing;
      if (!existing._plenaryBound) {
        existing._plenaryBound = true;
        existing.addEventListener("click", () => setSheet(null));
      }
      return existing;
    }
    const sheetEl = $("#sheet");
    if (!sheetEl?.parentNode) return null;
    const bd = h("div.sheet-backdrop", { id: "sheetBackdrop", "aria-hidden": "true", hidden: true, onclick: () => setSheet(null) });
    sheetEl.parentNode.append(bd);
    sheetBackdropEl = bd;
    return bd;
  }
  function dismissOverlays({ keepSheet = false, keepDialog = false } = {}) {
    contextMenu.close({ restoreFocus: false });
    viewsMenu.close({ restoreFocus: false });
    settingsDialog.close({ restoreFocus: false });
    versionsDialog?.close({ restoreFocus: false });
    closeHelpDialog({ doc: document, restoreFocus: false });
    if (ui.moreOpen) closeMoreMenuNow();
    if (ui.statusOpen) closeStatusPanelNow();
    if (ui.modeMenuOpen) closeModeMenuNow();
    if (why.isOpen()) why.close(false);
    if (!keepSheet && !isPhone() && ui.colorPicker) {
      cancelActiveSampler();
      ui.colorPicker = null;
    }
    if (!keepSheet && ui.sheet) {
      ui.sheet = null;
      actionSheetCtx = null;
      sheetHistory.close();
      sheetTrap?.deactivate({ restoreFocus: false });
      sheetTrap = null;
      sheetTrapKind = null;
      sheetOpener = null;
      const bd = ensureSheetBackdrop();
      if (bd) bd.hidden = true;
    }
    if (!keepDialog) {
      if (activeShare) { activeShare.destroy(); activeShare = null; }
      if (ui.dialog || $("#dialogs")?.childNodes?.length) {
        ui.dialog = null;
        // Why: clear `#dialogs` synchronously and mark `chromeDirty` so an external dismissal
        // never leaves orphaned modal DOM wedging `hasOpenDialog()` when `chrome()` short-circuits.
        boardDialogs.deactivate();
        dialogOpener = null;
        chromeDirty = true;
      }
    }
  }
  function setSheet(next, { opener = null, restore = true } = {}) {
    if (next) {
      dismissOverlays({ keepSheet: true });
      if (!ui.sheet) sheetOpener = captureOpener(opener);
      if (next !== "actions") actionSheetCtx = null;
      ui.sheet = next;
      sheetHistory.open(next);
    } else {
      ui.sheet = null;
      actionSheetCtx = null;
      sheetHistory.close();
      const prevOpener = sheetOpener;
      sheetOpener = null;
      if (sheetTrap) { sheetTrap.deactivate({ restoreFocus: false }); sheetTrap = null; sheetTrapKind = null; }
      const bd = ensureSheetBackdrop();
      if (bd) bd.hidden = true;
      if (restore) restoreOpener(prevOpener, visibleControl(["[data-dock-more]", ".overflow-btn"]) ?? canvas);
    }
    chromeDirty = true;
  }
  function openDialog(d, opener = null) {
    cancelActiveSampler();
    dismissOverlays({ keepDialog: false });
    if (d === "embed") ui.embed.error = "";
    dialogOpener = captureOpener(opener);
    ui.dialog = d;
    chromeDirty = true;
  }
  const activeStream = () => (S.role === "annotator" ? "notes" : S.active);
  const activeEditor = () => S.eds[activeStream()];
  const undoRedoState = () => {
    const may = S.markup ? S.may() : mayEdit(), ed = activeEditor();
    return { canUndo: may && (ed?.undoStack?.length ?? 0) > 0, canRedo: may && (ed?.redoStack?.length ?? 0) > 0 };
  };

  const toolKeyDisp = t => {
    const eff = effectiveKeybinds(userSettings)[`tool.${t.id}`];
    if (eff !== undefined) return eff ? formatCombo(eff) : "";
    return t.keys?.[0] ? t.keys[0].toUpperCase() : "";
  };
  function toolButton(t, extra = "") {
    const disabled = t.id !== "hand" && !S.may();
    const kd = toolKeyDisp(t);
    return h(`button.tb${toolOn(t.id) ? ".on" : ""}${extra}`, { title: `${t.name}${kd ? " — " + kd : ""}${t.id === "select" ? " (Alt+drag: lasso)" : ""}`, "aria-label": t.name, "aria-pressed": String(toolOn(t.id)), disabled, "data-tool": t.id,
      onclick: () => { pickTool(t.id); if (t.id === "image") openPicker(); canvas.focus(); chromeDirty = true; } },
    h("span.ic", {}, icon(t.id, { size: 18 })), kd ? h("span.k", {}, kd) : null);
  }

  function toggleMarkup() {
    if (setReview(S.markup ? null : "markup")) canvas.focus();
  }
  function markupButton(phone) {
    const key = effectiveKeybinds(userSettings)["action.markup"];
    const no = S.markupProblem();
    return h("button.tb", { "aria-label": "Markup", "data-review-toggle": "markup", "aria-disabled": no ? "true" : null,
      title: phone ? "Markup" : no || `Markup${key ? " — " + formatCombo(key) : ""}`, onclick: toggleMarkup },
      h("span.ic", {}, icon("edit", { size: 20 })), phone ? "Markup" : h("span.k", {}, formatCombo(key)));
  }
  function markupBar() {
    const button = (name, glyph, onclick, active = null) => h("button.tb" + (active ? ".on" : ""),
      { "aria-label": name, "aria-pressed": active == null ? null : String(active), onclick },
      h("span.ic", {}, icon(glyph, { size: 20 })), name);
    const pick = e => S.markupColour(e.target.value);
    const colour = h("input", { type: "color", value: S.eds.notes.style.strokeColor, "aria-label": "Colour",
      onclick: () => S.setMarkupVisible(true), oninput: pick, onchange: pick });
    return [
      ...[["freedraw", "Pen"], ["highlighter", "Highlighter"], ["arrow", "Arrow"], ["text", "Text"], ["eraser", "Eraser"]]
        .map(([id, name]) => button(name, id, () => S.setTool(id), S.tool === id)),
      h("label.tb.markup-colour", {}, h("span.ic.markup-swatch", { style: { backgroundColor: colour.value } }), "Colour", colour),
      button("Done", "check", toggleMarkup),
    ];
  }
  // Never detach the native colour input (or its rail) during a chrome refresh.
  // Safari would close the picker before it delivers the selected colour.
  function refreshAround(parent, nodes, className, update) {
    const keep = [...parent.children].find(el => el.classList.contains(className));
    if (!keep) return replace(parent, nodes);
    const index = nodes.findIndex(el => el.classList.contains(className));
    update(keep, nodes[index]);
    for (const el of [...parent.children]) if (el !== keep) el.remove();
    parent.prepend(...nodes.slice(0, index));
    parent.append(...nodes.slice(index + 1));
  }
  function refreshMarkupBar(bar, controls) {
    refreshAround(bar, controls, "markup-colour", label => {
      const [swatch, input] = label.children;
      const colour = S.eds.notes.style.strokeColor;
      swatch.style.backgroundColor = colour;
      if (input.value !== colour) input.value = colour;
    });
  }
  function markupVisibility() {
    const show = !S.markupVisible;
    return h("button.tb.markup-visibility", { "aria-label": show ? "Markup hidden, Show" : "Hide markup",
      onclick: () => S.setMarkupVisible(show) },
      icon(show ? "eyeOff" : "eye", { size: 18 }), show ? h("span", {}, isPhone() ? "Show" : "Markup hidden, Show") : null);
  }

  /** Comment mode's button, in the toolbar and the dock. While a lock or a mute turns it off, a press says why. */
  function commentButton(content, attrs = {}) {
    const on = ui.review === "comment", no = whyNotComment();
    const key = effectiveKeybinds(userSettings)["action.comment"];
    return h("button.tb" + (on ? ".on" : ""), { "aria-label": "Comment", title: no || `Comment${key ? " — " + formatCombo(key) : ""}`, "aria-pressed": String(on), "aria-disabled": no ? "true" : null, "data-review-toggle": "comment", ...attrs, onclick: toggleComment }, content);
  }

  // Share (PROTOCOL.md § Share dialog): offered only when the welcome said `can.share` (members.manage on the board); if that changed mid-session the server answers 403 and the dialog says so.
  // The chrome is rebuilt while the dialog is open, so focus goes back to whichever of the Share button and the More button is shown now, not to the element that opened it.
  const shareOpener = { focus() { const c = /** @type {(HTMLElement | null)[]} */ ([document.querySelector("[data-share-open]"), document.querySelector(".header-more"), document.querySelector("[data-dock-more]")]); (c.find(e => e && e.offsetParent !== null) ?? c.find(Boolean))?.focus?.(); } };
  function openShareDialog() {
    dismissOverlays();
    if (!share) return openAdminShare();
    const loc = globalThis.location, origin = loc?.origin ?? "", boardUrl = `${origin}${loc?.pathname ?? "/"}?board=${encodeURIComponent(board)}`;
    const model = createShareModel({ share, access, board, newKey, now: () => clock.now(), urls: { board: boardUrl, link: id => `${origin}/links/${encodeURIComponent(id)}` } });
    return openShare({ host: document.body, model, opener: shareOpener, accessHref: `${loc?.pathname ?? "/"}?access=board:${encodeURIComponent(board)}`, now: () => clock.now() });
  }

  // Move to… (PROTOCOL.md § Move board, "Where it appears"): offered only when the welcome said `can.move` (no request to find out), unless the move route has since refused this person
  // (`denied`: a 403 or 404 after a move or an Undo; a new welcome that says `can.move` clears it). The Space shown beside the board name is read from that route's `from`, only by a person
  // the welcome let move, once the welcome has come and again after a move or an Undo. A failed read leaves the item in place and the name unshown. `moveGen` drops an outdated answer.
  const moveInfo = { space: null, denied: false };
  let moveGen = 0, moveWelcomed = false, booted = false, moveSeenWelcome = -1;
  const canMove = () => !!move && S.canMove === true && !moveInfo.denied;
  const refreshMove = () => {
    if (!move || S.canMove !== true) return Promise.resolve();
    const mine = ++moveGen;
    return probeMove(move.port, board).then(r => {
      if (mine !== moveGen) return;
      if (r.can === false) moveInfo.denied = true;
      else if (r.can === true) moveInfo.space = r.space;
      chromeDirty = true;
    });
  };
  /** After every session change: a welcome that newly says can.move clears a refusal and reads the Space once. */
  syncMove = () => {
    if (!booted || !move) return;
    // Every welcome that says can.move clears an earlier refusal (a reconnect after a 403 offers Move again) and reads the Space.
    if (S.canMove === true && (!moveWelcomed || S.welcomes !== moveSeenWelcome)) { moveWelcomed = true; moveSeenWelcome = S.welcomes; moveInfo.denied = false; chromeDirty = true; refreshMove(); }
    else if (S.canMove !== true && moveWelcomed) { moveWelcomed = false; moveInfo.space = null; chromeDirty = true; }
  };
  // Escape and Cancel return focus to a control that is on screen at this width (the chrome is rebuilt meanwhile): the Move or Share button, else the More button.
  const moveOpener = { focus() { (visibleControl(["[data-move-open]", ".header-more", "[data-dock-more]"]) ?? canvas)?.focus?.(); } };
  const openMoveDialog = (opener = moveOpener) => { dismissOverlays(); chromeDirty = true; startMove({ host: document.body, move, board, opener, reload: refreshMove, restoreFocus: () => canvas.focus?.() }); };
  booted = true; syncMove();

  let userRenamed = false, renameGen = 0, focusBoardTitleAfterRename = false;
  if (resolveTitle) {
    Promise.resolve().then(resolveTitle).then(res => {
      if (!res || userRenamed) return;
      const t = typeof res === "string"
        ? res
        : (typeof res.title === "string" ? res.title : (typeof res.board?.title === "string" ? res.board.title : null));
      if (typeof res === "object" && typeof res.canRename === "boolean") serverCanRename = res.canRename;
      if (t !== null && !ui.renamingBoard) {
        const cleaned = t.replace(CONTROL_BIDI_RE, "").trim();
        if (cleaned || currentBoardTitle == null) {
          currentBoardTitle = cleaned;
          syncDocumentTitle();
          chromeDirty = true;
        }
      } else if (typeof res === "object" && typeof res.canRename === "boolean") {
        chromeDirty = true;
      }
    }).catch(() => {});
  }

  const canRenameBoard = () => Boolean(doRenameBoard) && S.role === "presenter" && S.may() && serverCanRename !== false;
  function startBoardRename(opener = null) {
    if (!canRenameBoard()) return false;
    if (isNarrowPhone()) {
      setSheet("rename", { opener });
      return true;
    }
    dismissOverlays();
    ui.renamingBoard = true;
    chromeDirty = true;
    return true;
  }
  function commitBoardRename(raw) {
    const cleaned = typeof raw === "string" ? raw.replace(CONTROL_BIDI_RE, "").trim().slice(0, 200) : "";
    ui.renamingBoard = false;
    if (!cleaned || cleaned === (currentBoardTitle ?? "")) {
      chromeDirty = true;
      return;
    }
    const prev = currentBoardTitle;
    const gen = ++renameGen;
    userRenamed = true;
    currentBoardTitle = cleaned;
    syncDocumentTitle();
    chromeDirty = true;
    Promise.resolve().then(() => doRenameBoard?.(cleaned)).then(res => {
      if (gen !== renameGen) return;
      if (res && typeof res === "object" && res.error) {
        currentBoardTitle = prev;
        syncDocumentTitle();
        chromeDirty = true;
        toast("Couldn't rename board");
        return;
      }
      const canonical = typeof res?.board?.title === "string" ? res.board.title.trim()
        : (typeof res?.title === "string" ? res.title.trim() : null);
      if (canonical !== null && canonical !== currentBoardTitle) {
        currentBoardTitle = canonical;
        syncDocumentTitle();
        chromeDirty = true;
      }
    }).catch(() => {
      if (gen !== renameGen) return;
      currentBoardTitle = prev;
      syncDocumentTitle();
      chromeDirty = true;
      toast("Couldn't rename board");
    });
  }
  function openExcalidrawImport() {
    openPicker();
  }
  function insertSwimlane() {
    if (S.role !== "presenter" || editStopped("added")) return;
    /** @type {string[]} */
    let ids = [];
    const acted = S.act("board", ed => {
      ids = ed.addSwimlane({
        title: "Swimlane",
        lanes: ["Lane 1", "Lane 2", "Lane 3"],
      });
    });
    if (acted && ids.length) {
      toast("Inserted swimlane", 1600);
      chromeDirty = true;
    }
  }
  function insertTable() {
    if (S.role !== "presenter" || editStopped("added")) return;
    /** @type {string[]} */
    let ids = [];
    const acted = S.act("board", ed => {
      const elements = buildTableElements({
        rows: 3,
        cols: 3,
        layer: ed.activeLayer,
      });
      const center = ed.toWorld({ x: ed.size.w / 2, y: ed.size.h / 2 });
      ids = ed.insertElements(elements, undefined, center);
    });
    if (acted && ids.length) {
      toast("Inserted table", 1600);
      chromeDirty = true;
    }
  }
  function insertFramePreset(preset) {
    if (S.role !== "presenter" || editStopped("added")) return;
    if (!preset || !Number.isFinite(preset.width) || !Number.isFinite(preset.height)) return;
    let createdId = null;
    const acted = S.act("board", ed => {
      const center = ed.toWorld({ x: ed.size.w / 2, y: ed.size.h / 2 });
      const el = makeElement("frame", {
        name: preset.name,
        x: Math.round(center.x - preset.width / 2),
        y: Math.round(center.y - preset.height / 2),
        width: preset.width,
        height: preset.height,
        backgroundColor: "transparent",
        strokeWidth: 1,
        customData: {
          layer: ed.activeLayer,
          z: ed.doc.minZ(ed.activeLayer) - 1,
          frame: { clipsContent: true },
        },
      });
      ed.transact(tx => {
        tx.add(el);
      });
      ed.select([el.id]);
      createdId = el.id;
    });
    if (acted && createdId) {
      if (!S.toolLock()) S.setTool("select");
      toast(`Inserted ${preset.label}`, 1600);
      chromeDirty = true;
      dirty = true;
    }
  }
  /**
   * @param {typeof UI_ARTBOARD_PRESETS[number]} [preset]
   * @param {"starter" | "blank"} [content]
   */
  function insertNewUiArtboard(preset = UI_ARTBOARD_PRESETS[0], content = "starter") {
    if (S.role !== "presenter" || editStopped("added")) return;
    const size = { title: preset.name, width: preset.width, height: preset.height };
    createUiArtboard(S, { ...size, ast: content === "blank" ? blankAst(size) : defaultStarterAst(size), store: astStore, onCommit: id => posters.schedule(id) }).then(() => {
      if (!S.toolLock()) S.setTool("select");
      toast(`Created ${preset.name} UI artboard`, 1600);
      chromeDirty = true;
      dirty = true;
    }, err => {
      toast("Could not create UI Artboard: " + (err?.message ?? err), 5000);
    });
  }

  const boardModeration = () => S.moderation();
  const toggleAudienceLock = () => {
    if (S.role !== "presenter" || !S.may()) return;
    const { locked, mutedUsers } = boardModeration();
    const next = !locked;
    const ok = S.act("board", e => e.setAppState({ moderation: { locked: next, mutedUsers } }), { settings: true });
    if (!ok) return;
    chromeDirty = true;
    toast(next ? "Audience edits locked" : "Audience edits unlocked", 2000);
  };

  /**
   * Switch presenter workspace mode: Draw (default), Animate (movie timeline), or Present (distraction-free).
   * @param {"draw" | "animate" | "present"} mode
   */
  function setWorkspaceMode(mode) {
    if (S.role !== "presenter" || S.effective !== "presenter") return false;
    if (mode !== "draw" && mode !== "animate" && mode !== "present") return false;
    ui.modeMenuOpen = false;
    if (mode !== "draw") setReview(null);
    if (ui.workspaceMode === mode) { closeModeMenuNow(); return true; }
    ui.workspaceMode = mode;
    syncWorkspaceModeAttr(mode);
    if (mode === "animate") {
      ui.timelineExpanded = !isCompactPhone();
    } else if (mode === "draw") {
      ui.timelineExpanded = false;
    } else if (mode === "present") {
      dismissOverlays();
      ui.drawer = null;
      cancelActiveSampler();
    }
    chromeDirty = true;
    dirty = true;
    return true;
  }

  function topbar() {
    const role = S.role, tools = toolsFor(role), may = S.may();
    const { locked: audienceLocked } = boardModeration();
    const core = tools.filter(t => !["image", "note", "highlighter"].includes(t.id)), extras = tools.filter(t => ["image", "note", "highlighter"].includes(t.id));
    const toggleDrawer = type => { ui.drawer = ui.drawer === type ? null : type; chromeDirty = true; };
    const toggleNotes = () => { ui.drawer = ui.drawer ? null : "notes"; chromeDirty = true; };
    const toggleTheme = () => {
      const next = ui.theme === "dark" ? "light" : "dark";
      setTheme(next);
      applyUserSettings({ ...userSettings, defaultTheme: next });
    };
    const toggleGrid = () => { editSession.act("board", e => e.setAppState({ grid: e.grid ? 0 : 20 }), { settings: true }); chromeDirty = true; };
    const togglePanel = () => {
      if (S.role === "annotator" && !isPhone()) {
        if (!ui.panel.open) {
          setPanel({ type: "open" });
          ui.ribbon.pinnedOpen = true;
          ui.ribbon.manualCollapsed = false;
          chromeDirty = true;
          return;
        }
        onToggleRibbon();
        return;
      }
      setPanel({ type: "open" });
    };
    const gridOn = Boolean(S.eds.board.grid);
    const boardMenuItem = (icName, ariaLabel, visibleLabel, action, { disabled = false, kbd = "", badge = "", on = false, attrs = {} } = {}) =>
      h("button.header-extra.btn.ghost.board-menu-item" + (on ? ".on" : ""), {
        type: "button", role: "menuitem", "aria-label": ariaLabel, title: visibleLabel, disabled,
        ...attrs,
        onclick: () => { setMore(false); action(); },
      },
      h("span.bm-ic", {}, icon(icName, { size: 15 })),
      h("span.bm-lab", {}, visibleLabel),
      badge ? h("span.bm-badge", {}, badge) : null,
      kbd ? h("kbd.bm-kbd", {}, kbd) : null);
    // One size, both contents: each is a menu item of its own, so the arrow keys reach it.
    const artboardPresetRow = p => h("div.bm-artboard", {},
      h("span.bm-ic", {}, icon(p.icon, { size: 15 })),
      h("span.bm-lab", {}, p.label),
      ...artboardContents.map(([content, label]) => h("button.c.bm-content", {
        type: "button", role: "menuitem", disabled: !mayEdit(), "data-ui-artboard-preset": p.id, "data-content": content,
        "aria-label": `New UI artboard, ${p.label}, ${label}`,
        onclick: () => { setMore(false); insertNewUiArtboard(p, content); },
      }, label)));
    const menuSection = (title, items) => {
      const live = items.filter(Boolean);
      if (!live.length) return null;
      return h("div.bm-section", { role: "group", "aria-label": title },
        h("div.bm-section-head", { "aria-hidden": "true" }, title),
        live);
    };
    const moreOpen = !!ui.moreOpen;
    let menu;
    const menuItems = () => {
      const items = [];
      const visit = node => { for (const child of node?.children ?? []) { if (child.getAttribute("role") === "menuitem" && !child.disabled) items.push(child); else visit(child); } };
      visit(menu);
      return items;
    };
    const setMore = (open, focus = false) => {
      if (open) {
        contextMenu.close({ restoreFocus: false });
        closeStatusPanelNow();
        closeModeMenuNow();
      }
      ui.moreOpen = open; more.setAttribute("aria-expanded", String(open)); menu.hidden = !open;
      if (focus) more.focus?.();
      else if (open) menuItems()[0]?.focus?.();
    };
    const more = h("button.tb.header-more.icon-only", { type: "button", title: "Board menu", "aria-label": "More", "aria-haspopup": "menu", "aria-expanded": String(moreOpen), onclick: () => {
      setMore(!ui.moreOpen);
    }, onkeydown: e => {
      if (e.key === "ArrowDown" && !ui.moreOpen) { e.preventDefault(); setMore(true); }
      else if (e.key === "Escape" && ui.moreOpen) { e.preventDefault(); setMore(false, true); }
    } }, h("span.ic", {}, icon("menu", { size: 17 })));
    const toggleExport = () => openDialog("export", more);
    const boardSection = menuSection("Board", [
      canRenameBoard() ? boardMenuItem("edit", "Rename board", "Rename board", () => startBoardRename()) : null,
      role === "presenter" ? boardMenuItem("export", "Export", "Export SVG / PNG / PDF", toggleExport, { kbd: "⌘⇧E" }) : null,
      role === "presenter" ? boardMenuItem("importFile", "Import .excalidraw", "Import .excalidraw", openExcalidrawImport, { disabled: !mayEdit() }) : null,
      role === "presenter" ? boardMenuItem("mermaid", "Mermaid", "Insert Mermaid", () => openDialog("mermaid", more), { disabled: !mayEdit() }) : null,
      role === "presenter" ? boardMenuItem("artboard", "New UI Artboard", "+ New UI Artboard", () => insertNewUiArtboard(), { kbd: formatCombo(effectiveKeybinds(userSettings)["action.newUiArtboard"]), disabled: !mayEdit(), attrs: { "data-action": "new-ui-artboard" } }) : null,
      ...(role === "presenter" ? UI_ARTBOARD_PRESETS.map(artboardPresetRow) : []),
      ...(role === "presenter"
        ? FRAME_PRESETS.map(p => boardMenuItem(p.icon, `Insert ${p.label} frame`, p.label, () => insertFramePreset(p), { disabled: !mayEdit(), attrs: { "data-frame-preset": p.id } }))
        : []),
      role === "presenter" ? boardMenuItem("frame", "Insert swimlane", "Insert swimlane", insertSwimlane, { disabled: !mayEdit() }) : null,
      role === "presenter" ? boardMenuItem("grid", "Insert table", "Insert table", insertTable, { disabled: !mayEdit() }) : null,
      role === "presenter" ? boardMenuItem("play", "Embed URL", "Embed URL…", () => openDialog("embed", more), { disabled: !mayEdit() }) : null,
      versions ? boardMenuItem("history", "Version history", "Version history…", () => openVersionsDialog()) : null,
    ]);
    const effKeys = effectiveKeybinds(userSettings);
    const viewSection = menuSection("View", [
      boardMenuItem("frame", "Jump to frame or view", "Jump to frame / view", () => openViewsMenu(), { kbd: formatCombo(effKeys["action.views"]), badge: viewsOf(S.eds.board.doc).length ? String(viewsOf(S.eds.board.doc).length) : "" }),
      boardMenuItem(ui.theme === "dark" ? "sun" : "moon", "Light / dark", ui.theme === "dark" ? "Light theme" : "Dark theme", toggleTheme),
      role === "presenter" ? boardMenuItem("grid", "Toggle grid", "Snap to grid", toggleGrid, { disabled: !mayEdit(), kbd: formatCombo(effKeys["action.grid"]), badge: gridOn ? "On" : "", on: gridOn }) : null,
      role !== "viewer" ? boardMenuItem("panel", "Side panel", "Side panel", togglePanel, { kbd: formatCombo(effKeys["action.panel"]), badge: ui.panel.open ? "On" : "", on: ui.panel.open }) : null,
      boardMenuItem("settings", "Settings & keybindings", "Settings & keybindings…", () => openSettingsDialog(), { kbd: formatCombo(effKeys["action.settings"]) }),
      boardMenuItem("help", "Help & shortcuts", "Help & shortcuts…", () => openHelp(), { kbd: "?" }),
    ]);
    const collabSection = menuSection("Collaborate", [
      boardMenuItem("note", "Notes", "Notes", toggleNotes, { badge: String(notesCount()), on: ui.drawer === "notes" }),
      collab ? boardMenuItem("comments", "Comments", "Comments", () => toggleDrawer("comments"), { on: ui.drawer === "comments" }) : null,
      role === "presenter" && may
        ? boardMenuItem(
          audienceLocked ? "unlock" : "lock",
          audienceLocked ? "Unlock audience edits" : "Lock audience edits",
          audienceLocked ? "Unlock audience edits" : "Lock audience edits",
          toggleAudienceLock,
          { badge: audienceLocked ? "On" : "", on: audienceLocked },
        )
        : null,
      share && S.canShare ? boardMenuItem("share", "Share", "Share board", () => openShareDialog()) : (admin ? boardMenuItem("share", "Share", "Share board", () => openAdminShare()) : null),
      canMove() ? boardMenuItem("moveToLayer", "Move to…", "Move to…", () => openMoveDialog(), { attrs: { "data-move-open": "1", "aria-haspopup": "dialog" } }) : null,
    ]);
    const accountSection = onLogout
      ? menuSection("Account", [
        boardMenuItem("logout", "Sign out", "Sign out", () => onLogout()),
      ])
      : null;
    menu = h("div.header-more-menu.board-menu", { role: "menu", "aria-label": "Board menu", hidden: !moreOpen, onkeydown: e => {
      if (e.key === "Escape") { e.preventDefault(); setMore(false, true); }
      else if (e.key === "Tab") setMore(false);
      else {
        const items = menuItems(), i = items.indexOf(document.activeElement);
        let next = null;
        if (e.key === "ArrowDown") next = items[(i + 1) % items.length];
        else if (e.key === "ArrowUp") next = items[(i - 1 + items.length) % items.length];
        else if (e.key === "Home") next = items[0];
        else if (e.key === "End") next = items.at(-1);
        if (next) { e.preventDefault(); next.focus?.(); }
      }
    } }, [boardSection, viewSection, collabSection, accountSection]);
    const statusPanel = h("div.status-panel.island", {
      role: "dialog",
      "aria-label": "Board status",
      "data-status-panel": "1",
      hidden: !ui.statusOpen,
      onkeydown: e => {
        if (e.key === "Escape") { e.preventDefault(); setStatusPanel(false, true); }
      },
    },
      h("div.status-section.status-connection", {},
        h("div.status-section-head", {}, "Connection"),
        h("div.status-conn-row", {}, pillEl, statusReconnectBtn),
        statusDescEl,
        statusWhyBtn),
      h("div.status-section.status-presence", {},
        h("div.status-section-head", {}, "Who's here"),
        collab ? collab.parts.avatars : h("div.avatars", {},
          h("span.stack", {}, h("span.av.live", { style: { background: "var(--u-me)" }, title: `${me.name} (you)` }, me.name.slice(0, 2).toUpperCase())))),
      moveInfo.space ? h("div.status-section.status-space", {},
        h("div.status-section-head", {}, "Space"),
        h("div.status-space-row", {},
          h("span.board-space", { title: "The Space this board is in" }, "in ", moveInfo.space.name),
          canMove() ? h("button.btn.ghost.status-move-btn", {
            type: "button",
            "aria-haspopup": "dialog",
            "aria-label": "Move board to another Space",
            title: "Move this board to another Space",
            onclick: () => openMoveDialog({ focus() { statusTrigger.focus?.(); } }),
          }, icon("moveToLayer", { size: 14 }), "Move…") : null)) : null);
    statusPanelEl = statusPanel;
    statusTrigger.setAttribute("aria-expanded", String(!!ui.statusOpen));
    closeStatusPanel = e => {
      if (ui.statusOpen && !statusTrigger.contains(e.target) && !statusPanel.contains(e.target)) setStatusPanel(false);
    };
    const nc = notesCount();
    const actions = h("div.island.top-right.header-actions", {},
      h("button.btn.ghost.desk-only.header-extra.notes-btn.icon-btn" + (ui.drawer === "notes" ? ".on" : ""), {
        type: "button",
        "aria-label": "Notes",
        "aria-expanded": String(ui.drawer === "notes"),
        title: "Notes (N)",
        onclick: toggleNotes,
      }, icon("note", { size: 16 }), nc > 0 ? h("span.count-badge", {}, String(nc)) : null),
      collab ? h("button.btn.ghost.desk-only.header-extra.icon-btn" + (ui.drawer === "comments" ? ".on" : ""), {
        type: "button",
        "aria-label": "Comments",
        "aria-expanded": String(ui.drawer === "comments"),
        title: "Comments (or right-click the board)",
        onclick: () => toggleDrawer("comments"),
      }, icon("comments", { size: 16 })) : null,
      statusTrigger,
      share && S.canShare
        ? h("button.btn.primary.desk-only.header-extra", { "aria-haspopup": "dialog", "data-share-open": "1", title: "Share this board", "aria-label": "Share board", onclick: () => openShareDialog() }, icon("share", { size: 15 }), "Share")
        : (admin ? h("button.btn.primary.desk-only.header-extra", { "aria-haspopup": "dialog", title: "Share board", "aria-label": "Share board", onclick: () => openAdminShare() }, icon("share", { size: 15 }), "Share") : null),
      role === "annotator" ? h("button.tb.desk-only.header-extra" + (ui.panel.open && isRibbonExpanded() ? ".on" : ""), { title: "Side panel (I)", "aria-label": "Inspector panel", "aria-expanded": String(ui.panel.open && isRibbonExpanded()), onclick: togglePanel }, h("span.ic", {}, icon("panel", { size: 17 })), h("span.k", {}, "I")) : null,
      role === "viewer" ? h("button.tb.header-extra", { title: "Light / dark", "aria-label": "Toggle color theme", "aria-pressed": String(ui.theme === "dark"), onclick: toggleTheme }, h("span.ic", {}, icon(ui.theme === "dark" ? "sun" : "moon", { size: 17 }))) : null,
      role !== "viewer" ? h("button.tb.phone-only.paste-btn", { title: "Paste from clipboard", "aria-label": "Paste from clipboard", "data-action": "paste", disabled: !mayEdit(), onclick: () => { pasteFromClipboard(); } }, h("span.ic", {}, icon("paste", { size: 18 }))) : null,
      h("button.tb.phone-only.overflow-btn", { title: "Board menu", "aria-label": "More options", "aria-haspopup": "dialog", "aria-expanded": String(ui.sheet === "tools"), onclick: e => { setSheet(ui.sheet === "tools" ? null : "tools", { opener: e?.currentTarget }); } }, h("span.ic", {}, icon("menu", { size: 18 }))),
      more, statusPanel, menu);
    closeMoreMenu = e => { if (ui.moreOpen && !actions.contains(e.target)) setMore(false); };
    closeMoreMenuNow = () => { if (ui.moreOpen) setMore(false); };
    const brandHref = homeHref || (admin ? "/" : null);
    const titleText = displayBoardTitle();
    let titleNode;
    if (ui.renamingBoard && canRenameBoard()) {
      let cancelled = false;
      const input = h("input.board-name-input", {
        type: "text",
        "aria-label": "Board title",
        maxLength: 200,
        placeholder: "Untitled board",
        value: currentBoardTitle || (isRawBoardId(board) ? "" : board),
        onkeydown: e => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            focusBoardTitleAfterRename = true;
            commitBoardRename(input.value);
          } else if (e.key === "Escape") {
            e.preventDefault();
            cancelled = true;
            focusBoardTitleAfterRename = true;
            ui.renamingBoard = false;
            chromeDirty = true;
          }
        },
        onblur: () => {
          if (cancelled || !ui.renamingBoard) return;
          commitBoardRename(input.value);
        },
      });
      titleNode = input;
    } else if (canRenameBoard()) {
      titleNode = h("button.board-name.board-name-btn", {
        type: "button",
        title: `${titleText} — click to rename`,
        "aria-label": `Rename board: ${titleText}`,
        onclick: e => startBoardRename(e?.currentTarget ?? null),
      }, titleText, net.kind === "ws" ? null : [" ", h("small", {}, "· dev room")]);
    } else {
      titleNode = h("span.board-name", { title: titleText }, titleText, net.kind === "ws" ? null : [" ", h("small", {}, "· dev room")]);
    }
    const local = resolvedLocalView();
    const viewsPillLabel = local.activeViewName || (local.mode === "solo" ? "Solo" : "");
    const viewsPill = h("button.btn.ghost.desk-only.views-pill" + (local.active ? ".on" : ".icon-only"), {
      type: "button",
      "data-views-open": "1",
      "aria-haspopup": "dialog",
      "aria-expanded": String(viewsMenu.isOpen()),
      "aria-label": "Jump to frame or view",
      title: "Jump to frame or view (⌘J)",
      onclick: e => openViewsMenu(e?.currentTarget ?? null),
    }, icon("frame", { size: 15 }), local.active ? h("span.views-pill-lab", {}, viewsPillLabel) : null);
    const inspectPill = ui.inspect.on || canInspect() ? h("button.btn.ghost.inspect-pill" + (ui.inspect.on ? ".on" : ""), {
      type: "button",
      "data-inspect-toggle": "1",
      "aria-pressed": String(ui.inspect.on),
      "aria-label": "Inspect artboards",
      title: ui.inspect.on ? "Leave Inspect (Esc)" : "Inspect artboards: measurements, tokens and code",
      onclick: () => setInspect(!ui.inspect.on),
    }, icon("code", { size: 15 }), h("span.inspect-pill-lab", {}, "Inspect")) : null;
    const modeMeta = [
      ["draw", "Draw", "edit", "Draw mode — sketch and edit shapes"],
      ["animate", "Animate", "play", "Animate mode — multi-swimlane movie timeline"],
      ["present", "Present", "fit", "Present mode — distraction-free live walkthrough"],
    ];
    const activeModeMeta = modeMeta.find(([id]) => id === ui.workspaceMode) ?? modeMeta[0];
    let modeSwitcher = null;
    let modeTrigger = null;
    const setModeMenu = (open, focusTrigger = false) => {
      const next = Boolean(open);
      if (next) {
        contextMenu.close({ restoreFocus: false });
        closeMoreMenuNow();
        closeStatusPanelNow();
      }
      ui.modeMenuOpen = next;
      modeSwitcher?.setAttribute?.("data-mode-menu-open", String(ui.modeMenuOpen));
      modeTrigger?.setAttribute?.("aria-expanded", String(ui.modeMenuOpen));
      if (!ui.modeMenuOpen && focusTrigger) modeTrigger?.focus?.();
    };
    if (role === "presenter") {
      modeTrigger = h("button.mode-trigger", {
        type: "button",
        "data-mode-trigger": "1",
        "aria-haspopup": "menu",
        "aria-expanded": String(!!ui.modeMenuOpen),
        "aria-label": `Workspace mode: ${activeModeMeta[1]}`,
        title: `Switch mode (${activeModeMeta[1]})`,
        onclick: () => setModeMenu(!ui.modeMenuOpen),
        onkeydown: e => {
          if (e.key === "Escape" && ui.modeMenuOpen) { e.preventDefault(); setModeMenu(false, true); }
        },
      }, icon(activeModeMeta[2], { size: 13 }), h("span.mode-trigger-lab", {}, activeModeMeta[1]), h("span", { "aria-hidden": "true" }, "▾"));
      const modeTabsEl = h("div.mode-tabs", {},
        modeMeta.map(([id, label, ic, tip]) => {
          const active = ui.workspaceMode === id;
          return h("button.mode-tab" + (active ? ".on" : ".icon-only"), {
            type: "button",
            role: "tab",
            "aria-selected": String(active),
            "aria-label": label,
            "data-mode": id,
            title: tip,
            onclick: () => { setModeMenu(false); setWorkspaceMode(/** @type {"draw" | "animate" | "present"} */ (id)); },
          }, icon(ic, { size: 13 }), h("span.mode-tab-lab", {}, label));
        }));
      modeSwitcher = h("div.island.mode-switcher", {
        role: "tablist",
        "aria-label": "Workspace mode",
        "data-workspace-mode": ui.workspaceMode,
        "data-mode-menu-open": String(!!ui.modeMenuOpen),
      }, modeTrigger, modeTabsEl);
      closeModeMenu = e => { if (ui.modeMenuOpen && !modeSwitcher.contains(e.target)) setModeMenu(false); };
      closeModeMenuNow = (focusTrigger = false) => { if (ui.modeMenuOpen) setModeMenu(false, focusTrigger); };
    } else {
      closeModeMenu = null;
      closeModeMenuNow = () => {};
    }
    const showToolRail = role !== "presenter" || ui.workspaceMode === "draw";
    const showRibbonTabs = role !== "viewer" && role !== "annotator" && ui.workspaceMode !== "present" && ui.panel.open;
    const ribbonTabs = (() => {
      if (!showRibbonTabs) return null;
      const secs = panelSections(ui.panel, availableFor(S, ui.workspaceMode));
      const activeTabId = currentActiveTab();
      const expanded = isRibbonExpanded();
      const tabIcon = { properties: "palette", arrange: "group", frames: "frame", animate: "play", layers: "layers", library: "stack" };
      const tabBtns = secs.map(s => {
        const isSel = s.id === activeTabId;
        const isOnTab = isSel && expanded;
        return h("button.ribbon-tab" + (isOnTab ? ".on" : ""), {
          type: "button",
          role: "tab",
          "aria-selected": String(isSel),
          "aria-label": s.title,
          "data-tab": s.id,
          "data-fk": `panel-tab:${s.id}`,
          onclick: () => onRibbonTab(s.id, activeTabId),
        }, icon(tabIcon[s.id] ?? "panel", { size: 13 }), h("span.ribbon-tab-lab", {}, s.title));
      });
      const toggleBtn = h("button.tb.ribbon-toggle", {
        type: "button",
        title: expanded ? "Collapse ribbon" : "Expand ribbon",
        "aria-label": expanded ? "Collapse ribbon" : "Expand ribbon",
        "aria-expanded": String(expanded),
        "data-ribbon-toggle": "1",
        "data-fk": "ribbon:toggle",
        onclick: () => onToggleRibbon(),
      }, icon(expanded ? "chevronUp" : "chevronDown", { size: 14 }), h("span.sr-only", {}, expanded ? "⌃" : "⌄"));
      return h("div.ribbon-tabs.desk-only", {
        role: "tablist",
        "aria-label": "Inspector sections",
        onkeydown: e => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
          const idx = tabBtns.indexOf(document.activeElement);
          if (idx < 0) return;
          e.preventDefault();
          const next = e.key === "ArrowRight" ? tabBtns[(idx + 1) % tabBtns.length]
            : e.key === "ArrowLeft" ? tabBtns[(idx - 1 + tabBtns.length) % tabBtns.length]
            : e.key === "Home" ? tabBtns[0]
            : tabBtns[tabBtns.length - 1];
          next?.focus?.();
        },
      }, tabBtns, toggleBtn);
    })();
    const framePresetsBar = (role === "presenter" && ui.workspaceMode === "draw" && !S.markup && !ui.review && S.tool === "frame" && mayEdit())
      ? h("div.frame-presets-bar.desk-only.island", { role: "toolbar", "aria-label": "Frame presets", "data-frame-presets": "1" },
          h("div.preset-row", {}, ...FRAME_PRESETS.map(p => h("button.c.frame-preset-btn", {
            type: "button",
            title: `Insert ${p.label}`,
            "aria-label": `Insert ${p.label}`,
            "data-frame-preset": p.id,
            onclick: () => insertFramePreset(p),
          }, icon(p.icon, { size: 14 }), h("span", {}, p.label)))),
          h("div.preset-row", {}, h("button.c.frame-preset-btn.accent-btn", {
            type: "button",
            title: "Create a new live UI Artboard",
            "aria-label": "New UI Artboard",
            "data-action": "new-ui-artboard",
            onclick: () => insertNewUiArtboard(UI_ARTBOARD_PRESETS[0], ui.artboardContent),
          }, icon("artboard", { size: 14 }), h("span", {}, "+ New UI Artboard")),
          ...UI_ARTBOARD_PRESETS.map(p => h("button.c.frame-preset-btn", {
            type: "button",
            title: `New UI artboard, ${p.label}`,
            "aria-label": `New UI artboard, ${p.label}`,
            "data-ui-artboard-preset": p.id,
            onclick: () => insertNewUiArtboard(p, ui.artboardContent),
          }, icon(p.icon, { size: 14 }), h("span", {}, p.label))),
          h("span.seg", { role: "group", "aria-label": "New UI artboard content" }, ...artboardContents.map(([content, label]) => h("button" + (ui.artboardContent === content ? ".on" : ""), {
            type: "button",
            "aria-pressed": String(ui.artboardContent === content),
            "data-artboard-content": content,
            onclick: () => { ui.artboardContent = content; chromeDirty = true; },
          }, label)))))
      : null;
    return [
      h("div.island.top-left", {},
        brandHref
          ? h("a.brand-mark", { href: brandHref, title: homeHref ? "Home" : "All boards", "aria-label": homeHref ? "Home" : "All boards", style: { textDecoration: "none" } }, icon("brand", { size: 15 }))
          : h("span.brand-mark", { "aria-hidden": "true" }, icon("brand", { size: 15 })),
        titleNode,
        audienceLocked ? h("span.board-locked-badge", { role: "status", "data-audience-locked": "1", title: "Audience edits are locked by presenter" }, icon("lock", { size: 12 }), " Locked") : null,
        viewsPill,
        inspectPill),
      modeSwitcher,
      ribbonTabs,
      S.markup ? h("div.tools.desk-only.island.tool-rail.markup-bar", { "aria-label": "Markup tools" }, markupBar()) :
      showToolRail
        ? h("div.tools.desk-only.island.tool-rail", { "aria-label": "Drawing tools" }, core.map(t => toolButton(t)), extras.length ? h("span.sep") : null, extras.map(t => toolButton(t, ".new")),
            commenter() ? commentButton([h("span.ic", {}, icon("comments", { size: 18 })), h("span.k", {}, formatCombo(effKeys["action.comment"]))]) : null,
            role !== "viewer" ? markupButton(false) : null,
            role !== "viewer" ? [h("span.sep"),
              h("button.tb" + (S.toolLock() ? ".on" : ""), { title: "Keep the tool after drawing (Q)", "aria-label": "Lock tool", "aria-pressed": String(S.toolLock()), disabled: !mayEdit(), onclick: () => { S.toggleLock(); chromeDirty = true; } }, h("span.ic", {}, icon(S.toolLock() ? "lock" : "unlock", { size: 17 })), h("span.k", {}, "Q")),
              h("button.tb", { title: "Undo (⌘Z)", "aria-label": "Undo", disabled: !mayEdit(), onclick: () => { S.act(activeStream(), e => e.undo()); } }, h("span.ic", {}, icon("undo", { size: 17 }))),
              h("button.tb", { title: "Redo (⌘⇧Z)", "aria-label": "Redo", disabled: !mayEdit(), onclick: () => { S.act(activeStream(), e => e.redo()); } }, h("span.ic", {}, icon("redo", { size: 17 })))] : null)
        : null,
      framePresetsBar,
      h("span.spacer"),
      actions,
    ];
  }
  const pillTitle = cls => pillTitleFor({ cls, status: S.status, viewer: S.effective === "viewer", readOnly: S.readOnly });

  // Smooth mouse-wheel horizontal scrolling on the top horizontal control ribbon.
  const panelEl = $("#panel");
  if (panelEl && typeof panelEl.addEventListener === "function") {
    panelEl.addEventListener("wheel", e => {
      if (panelEl.getAttribute?.("data-ribbon-layout") === "vertical") return;
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const scroller = panelEl.querySelector?.('.sec:not([data-ribbon-hidden="true"])') ?? panelEl.querySelector?.(".sec") ?? panelEl;
      if (!scroller || typeof scroller.scrollBy !== "function") return;
      e.preventDefault?.();
      scroller.scrollBy({ left: e.deltaY, behavior: "smooth" });
    }, { passive: false });
  }

  function hud() {
    const B = S.eds.board, bi = boardInfo(B.doc), fs = bi.frames, i = fs.findIndex(f => f.id === B.frameAt), may = S.may();
    if (S.role === "presenter" && ui.workspaceMode === "present") {
      const hasAnimOrCues = bi.tracks.length > 0 || bi.cues.length > 0;
      const savedViews = viewsOf(B.doc);
      const laserOn = S.tool === "laser";
      const { locked: audienceLocked } = boardModeration();
      const stepPrev = () => {
        if (hasAnimOrCues && (B.time() ?? 0) > 0) {
          B.stepToPrevCue({ explicit: true });
          dirty = true;
          chromeDirty = true;
          return;
        }
        if (fs.length > 0) stepBoardFrame(-1);
        else if (savedViews.length > 0) stepView(-1);
        else if (hasAnimOrCues) { B.stepToPrevCue({ explicit: true }); dirty = true; chromeDirty = true; }
      };
      const stepNext = () => {
        if (hasAnimOrCues) {
          B.playToNextCue({ explicit: true });
          dirty = true;
          chromeDirty = true;
          return;
        }
        if (fs.length > 0) stepBoardFrame(1);
        else if (savedViews.length > 0) stepView(1);
      };
      const presenterBar = h("div.island.presenter-bar", { role: "toolbar", "aria-label": "Presenter controls", "data-presenter-bar": "1" },
        h("button.btn.ghost", {
          type: "button",
          "data-present-action": "prev",
          "aria-label": "Previous cue or frame",
          title: hasAnimOrCues ? "Previous cue" : "Previous frame",
          onclick: stepPrev,
        }, icon("chevronLeft", { size: 15 }), h("span.present-lab", {}, "Prev")),
        h("button.btn.primary", {
          type: "button",
          "data-present-action": "next",
          "aria-label": hasAnimOrCues ? "Next cue" : "Next frame",
          title: hasAnimOrCues ? "Play to next cue" : "Next frame or view",
          onclick: stepNext,
        }, h("span.present-lab-long", {}, hasAnimOrCues ? "Next Cue" : "Next Frame"), h("span.present-lab-short", {}, "Next"), icon("chevronRight", { size: 15 })),
        h("span.sep"),
        h("button.btn.ghost", {
          type: "button",
          "data-present-action": "views",
          "data-views-open": "1",
          "aria-haspopup": "dialog",
          "aria-expanded": String(viewsMenu.isOpen()),
          "aria-label": "Views",
          title: "Jump to frame or view (⌘J)",
          onclick: e => openViewsMenu(e?.currentTarget ?? null),
        }, icon("frame", { size: 15 }), h("span.present-lab", {}, "Views")),
        h("button.btn.ghost" + (laserOn ? ".on" : ""), {
          type: "button",
          "data-present-action": "laser",
          "aria-label": "Laser pointer",
          "aria-pressed": String(laserOn),
          title: "Toggle laser pointer",
          onclick: () => { pickTool(laserOn ? "select" : "laser"); chromeDirty = true; },
        }, icon("laser", { size: 15 }), h("span.present-lab", {}, "Laser")),
        h("button.btn.ghost" + (audienceLocked ? ".on" : ""), {
          type: "button",
          "data-present-action": "lock-audience",
          "aria-label": audienceLocked ? "Unlock audience edits" : "Lock audience edits",
          "aria-pressed": String(audienceLocked),
          disabled: !may,
          title: audienceLocked ? "Unlock audience edits" : "Lock audience edits",
          onclick: toggleAudienceLock,
        }, icon(audienceLocked ? "lock" : "unlock", { size: 15 }), h("span.present-lab", {}, audienceLocked ? "Locked" : "Lock Audience")),
        h("span.sep"),
        h("button.btn.ghost.present-exit", {
          type: "button",
          "data-present-action": "exit",
          "aria-label": "Exit Present",
          title: "Exit Present mode (Esc)",
          onclick: () => setWorkspaceMode("draw"),
        }, icon("close", { size: 14 }), h("span.present-lab", {}, "Exit Present")));
      replace($("#hudBL"), h("div.grp", {}, markupVisibility()));
      replace($("#hudBC"), presenterBar);
      replace($("#hudBR"), []);
      return;
    }
    const { canUndo, canRedo } = undoRedoState();
    const ed = activeEditor();
    const sel = ed ? ed.selected().filter(e => !isLabel(e)) : [];
    const selCard = sel.length === 1 ? parseLinkCardFromElement(sel[0]) : null;
    const selColor = sel[0]?.strokeColor ?? "#3B48E8";
    const selectedUrl = sel.length === 1 && elementLinkTarget(sel[0]);
    const openLinkPill = selectedUrl && (parsePrototypeLink(selectedUrl) || browserUrl(selectedUrl))
      ? h("div.grp.link-card-pill", { "aria-label": selCard ? "Link card action" : sel[0].type === "text" ? "Text link action" : "Link action" },
          h("button.btn.ghost", {
            "data-action": "open-link",
            title: `Open ${selectedUrl}`,
            "aria-label": selCard ? `Open ${selCard.providerName} ${selCard.kind} ${selCard.key}` : `Open ${selectedUrl}`,
            onclick: () => {
              const current = activeEditor().selected().filter(e => !isLabel(e));
              if (current.length !== 1 || elementLinkTarget(current[0]) !== selectedUrl) return;
              if (selCard) openSafeLink(selectedUrl);
              else openSafeTextLink(selectedUrl);
            },
          }, selCard ? `${selCard.providerName} ${selCard.kind === "File" ? `${selCard.kind} ${selCard.shortKey}`.trim() : selCard.shortKey} ↗` : "Open ↗"))
      : null;
    // Not while a loop is being drawn: it would cover what the loop goes round.
    const dcMobile = designChromeState().mobileSheet;
    const selPill = isPhone() && S.role !== "viewer" && may && sel.length > 0 && !S.selecting()
      ? h("div.grp.phone-only.phone-sel-pill", {
          "aria-label": "Selected shape actions",
          onclick: e => { if (e.target === e.currentTarget) openSelectionActionSheet({ opener: e.currentTarget }); },
        },
          dcMobile ? h("button.tb", { title: "Design", "aria-label": "Design", "aria-haspopup": "dialog", "data-action": "design", onclick: e => { openDesignSheet("inspector", e?.currentTarget); } },
            h("span.ic", {}, icon("sliders", { size: 18 }))) : null,
          h("button.tb", { title: "Color & Style", "aria-label": "Color", "aria-haspopup": "dialog", "data-action": "color", onclick: e => { ui.colorPicker = "strokeColor"; setSheet("panel", { opener: e?.currentTarget }); } },
            h("span.sel-swatch-dot", { style: { background: safeColor(selColor) } })),
          h("button.tb", { title: "Duplicate", "aria-label": "Duplicate", "data-action": "duplicate", onclick: () => { S.act(activeStream(), e => e.cloneSelection(20, 20)); chromeDirty = true; } },
            h("span.ic", {}, icon("duplicate", { size: 18 }))),
          h("button.tb.danger", { title: "Delete", "aria-label": "Delete", "data-action": "delete", onclick: () => { S.act(activeStream(), e => e.deleteIds([...e.sel])); chromeDirty = true; } },
            h("span.ic", {}, icon("trash", { size: 18 }))),
          h("button.tb", { title: "More actions", "aria-label": "More actions", "aria-haspopup": "dialog", "aria-expanded": String(ui.sheet === "actions"), "data-action": "actions", onclick: e => { openSelectionActionSheet({ opener: e?.currentTarget }); } },
            h("span.ic", {}, icon("more", { size: 18 }))))
      : null;
    const local = resolvedLocalView();
    const savedViews = viewsOf(B.doc);
    const soloLayer = local.soloLayerId ? B.doc.layers.find(l => l.id === local.soloLayerId) : null;
    const localFilterPill = !isPhone() && local.active
      ? h("div.grp.local-filter-pill", { role: "status", "aria-label": "Local layer filter active" },
        h("span.local-filter-text", {}, local.mode === "solo" ? `Solo: ${soloLayer?.name || "Layer"}` : `View: ${local.activeViewName || "Filtered"}`),
        h("button.btn.ghost", {
          type: "button",
          "data-action": "reset-local-layers",
          title: "Clear local layer filter and show all board layers",
          onclick: () => resetLocalView(),
        }, "Show all layers"))
      : null;
    const viewsStepPill = savedViews.length
      ? h("div.grp.desk-only.views-step-pill", { "aria-label": "Presentation views" },
        h("button.tb", { type: "button", title: "Previous view ([)", "aria-label": "Previous view", "data-step-view": "-1", onclick: () => stepView(-1) }, icon("chevronLeft", { size: 15 })),
        h("button.btn.ghost.views-step-label", { type: "button", title: "Jump to frame or view (⌘J)", "aria-label": "Open views navigator", onclick: e => openViewsMenu(e?.currentTarget ?? null) }, local.activeViewName || `Views (${savedViews.length})`),
        h("button.tb", { type: "button", title: "Next view (])", "aria-label": "Next view", "data-step-view": "1", onclick: () => stepView(1) }, icon("chevronRight", { size: 15 })))
      : null;
    const stepViewsMode = Boolean(local.activeViewId) || (fs.length === 0 && savedViews.length > 0);
    const viewIdx = stepViewsMode ? savedViews.findIndex(v => v.id === local.activeViewId) : -1;
    const phoneStepperLabel = stepViewsMode
      ? (viewIdx >= 0 ? `${viewIdx + 1} / ${savedViews.length} · ${local.activeViewName || savedViews[viewIdx].name}` : `Views (${savedViews.length})`)
      : (fs.length ? `${i < 0 ? "–" : i + 1} / ${fs.length}${fs[i]?.name ? ` · ${fs[i].name}` : ""}` : "");
    const phoneStepperPill = isPhone() && (fs.length > 0 || savedViews.length > 0)
      ? h("div.grp.phone-only.phone-stepper-pill", { "aria-label": stepViewsMode ? "Views stepper" : "Frames stepper" },
        h("button.tb", {
          type: "button",
          title: stepViewsMode ? "Previous view" : "Previous frame",
          "aria-label": stepViewsMode ? "Previous view" : "Previous frame",
          "data-stepper": "prev",
          onclick: () => { if (stepViewsMode) stepView(-1); else stepBoardFrame(-1); },
        }, icon("chevronLeft", { size: 16 })),
        h("button.btn.ghost.phone-stepper-label", {
          type: "button",
          "data-action": "open-views",
          "aria-haspopup": "dialog",
          "aria-label": "Open frames and views",
          title: "Open frames and views",
          onclick: e => openViewsMenu(e?.currentTarget ?? null),
        }, phoneStepperLabel),
        h("button.tb", {
          type: "button",
          title: stepViewsMode ? "Next view" : "Next frame",
          "aria-label": stepViewsMode ? "Next view" : "Next frame",
          "data-stepper": "next",
          onclick: () => { if (stepViewsMode) stepView(1); else stepBoardFrame(1); },
        }, icon("chevronRight", { size: 16 })))
      : null;
    const phoneShowAllPill = isPhone() && local.active
      ? h("div.grp.phone-only.phone-show-all-pill", { role: "status", "aria-label": "Local layer filter active" },
        h("button.btn.ghost.phone-show-all", {
          type: "button",
          "data-action": "reset-local-layers",
          "aria-label": "Show all layers",
          title: "Clear local layer filter and show all board layers",
          onclick: () => resetLocalView(),
        }, "Show all"))
      : null;
    const bl = [
      h("div.grp", {}, markupVisibility()),
      localFilterPill,
      openLinkPill,
      selPill,
      viewsStepPill,
      phoneStepperPill,
      phoneShowAllPill,
      h("div.grp.desk-only", {}, h("button.tb", { title: "Previous frame (PgUp)", "aria-label": "Previous frame", onclick: () => stepBoardFrame(-1) }, icon("chevronLeft", { size: 16 })), h("span.pct", {}, fs.length ? `${i < 0 ? "–" : i + 1} / ${fs.length}` : "0 / 0"), h("button.tb", { title: "Next frame (PgDn)", "aria-label": "Next frame", onclick: () => stepBoardFrame(1) }, icon("chevronRight", { size: 16 }))),
      h("div.grp.desk-only", {},
        S.role !== "viewer" ? [
          h("button.tb", { title: "Undo", "aria-label": "Undo", disabled: !canUndo, onclick: () => S.act(activeStream(), e => e.undo()) }, icon("undo", { size: 16 })),
          h("button.tb", { title: "Redo", "aria-label": "Redo", disabled: !canRedo, onclick: () => S.act(activeStream(), e => e.redo()) }, icon("redo", { size: 16 })),
          h("span.sep"),
        ] : null,
        h("button.tb", { title: "Zoom out (⌘-)", "aria-label": "Zoom out", onclick: () => S.zoomAt(B.view.scale / 1.2) }, icon("minus", { size: 16 })), zoomPct,
        h("button.tb", { title: "Zoom in (⌘=)", "aria-label": "Zoom in", onclick: () => S.zoomAt(B.view.scale * 1.2) }, icon("plus", { size: 16 })), h("button.tb", { title: "Fit everything (⇧1)", "aria-label": "Fit everything", onclick: () => S.fit() }, icon("fit", { size: 16 }))),
      S.role !== "viewer" ? h("div.grp.phone-only.phone-undo-pill", { "aria-label": "Undo and Redo" },
        h("button.tb", { disabled: !canUndo, title: "Undo", "aria-label": "Undo", "data-action": "undo", onclick: () => S.act(activeStream(), e => e.undo()) }, h("span.ic", {}, icon("undo", { size: 18 }))),
        h("button.tb", { disabled: !canRedo, title: "Redo", "aria-label": "Redo", "data-action": "redo", onclick: () => S.act(activeStream(), e => e.redo()) }, h("span.ic", {}, icon("redo", { size: 18 })))) : null,
      S.role !== "viewer" ? h("div.grp.phone-only", {}, h("button.tb", { title: "Fit everything", "aria-label": "Fit everything", onclick: () => S.fit() }, h("span.ic", {}, icon("fit", { size: 18 })))) : null,
    ];
    // The emote bar and the phones' one emote button: the collab UI's live nodes (moved in once, then kept).
    replace($("#hudBL"), S.markup ? h("div.grp.markup-actions", {},
      h("button.tb", { "aria-label": "Undo", disabled: !canUndo, onclick: () => S.markupHistory(false) }, icon("undo", { size: 18 })),
      h("button.tb", { "aria-label": "Redo", disabled: !canRedo, onclick: () => S.markupHistory(true) }, icon("redo", { size: 18 })),
      markupVisibility(), commenter() ? commentButton(icon("comments", { size: 19 })) : null) : bl);
    if (collab) {
      if (collab.parts.emotes.parentNode !== $("#hudBC")) replace($("#hudBC"), collab.parts.emotes);
      if (collab.parts.emoteButton.parentNode !== $("#hudBR")) replace($("#hudBR"), collab.parts.emoteButton);
    } else {
      replace($("#hudBC"), []);
      replace($("#hudBR"), []);
    }
  }

  function timeline() {
    const el = $("#timeline"), B = S.eds.board;
    const { dur, marks, spans, tracks, cues } = boardInfo(B.doc);
    const hasAnimOrCues = tracks.length > 0 || cues.length > 0;
    const showTimeline = S.role === "presenter" && (ui.workspaceMode === "animate" || (ui.workspaceMode === "draw" && hasAnimOrCues));
    el.hidden = !showTimeline;
    if (el.hidden) {
      tl.fill = null;
      tl.head = null;
      tl.needle = null;
      return;
    }
    const reduced = prefersReducedMotion();
    B.setReducedMotion(reduced);
    const expanded = ui.workspaceMode === "animate" ? ui.timelineExpanded : false;
    buildTimeline(el, {
      board: B,
      dur,
      marks,
      spans,
      tracks,
      cues,
      tl,
      h,
      replace,
      reducedMotion: reduced,
      expanded,
      compactOnly: false,
      phoneDrawer: isCompactPhone(),
      showAuthoring: ui.workspaceMode === "animate" && !isNarrowPhone(),
      canEdit: mayEdit(),
      act: fn => editSession.act("board", fn),
      actSettings: fn => editSession.act("board", fn, { settings: true }),
      onToggleExpand: next => {
        if (ui.workspaceMode === "draw" && next) {
          setWorkspaceMode("animate");
          return;
        }
        ui.timelineExpanded = Boolean(next);
        chromeDirty = true;
      },
      onFocusElement: id => {
        const target = B.doc.get(id);
        if (target) {
          S.eds.notes.cancelCamera();
          B.fit([target], 80);
          S.syncView("board");
          dirty = true;
        }
      },
      onChange: () => { chromeDirty = true; },
      onSeek: () => { timelineInPlace(); dirty = true; },
    });
  }

  // The notes stream as a list: text, author (you, or "—" for others), jump / edit / delete.
  // The notes drawer's list element (kept so rows can be refreshed while the compose box is being typed in).
  const notesRefs = { list: null };
  function notesList(rowsOnly = false) {
    const N = S.eds.notes, may = mayEdit();
    const { notes, labels } = notesInfo(N.doc);
    const label = e => (e.type === "text" ? e.text : labels.get(e.id)?.text) || { freedraw: "Highlight / drawing", image: "Picture", arrow: "Arrow", line: "Line" }[e.type] || "Note";
    const rows = notes.slice(0, 200).map(e => {
      const mine = S.isMine(e.id), canChange = may && mine;
      const jump = () => { S.eds.board.cancelCamera(); N.fit([e]); S.syncView("notes"); chromeDirty = true; };
      return h("div.note-row", { role: "listitem", "aria-label": `Note: ${label(e)}, by ${S.mine.has(e.id) ? "you" : "someone else"}`, "data-fk": `note:${e.id}:row`, tabindex: "-1" }, h("span.sw", { style: { background: safeColor(e.backgroundColor !== "transparent" ? e.backgroundColor : e.strokeColor), width: "10px", height: "10px" } }),
        h("div.txt", {}, h("div", {}, label(e)),
          h("div.meta", {}, h("span", { style: { fontWeight: 600 } }, S.mine.has(e.id) ? "You" : "—"), e.type === "freedraw" ? h("span", {}, "highlight") : null),
          h("div.acts", {}, h("button", { "data-fk": `note:${e.id}:jump`, onclick: jump }, "jump to"),
            may && S.effective !== "viewer" ? (canChange ? [
              h("button", { "data-fk": `note:${e.id}:edit`, onclick: () => { jump(); S.act("notes", n => { n.select([e.id]); n.beginText(e, { x: e.x, y: e.y }); }); } }, "edit"),
              h("button", { "data-fk": `note:${e.id}:delete`, onclick: () => S.act("notes", n => n.deleteIds([e.id])) }, "delete")] : h("span.lock", {}, icon("lock", { size: 12 }), " someone else's")) : null)));
    });
    const list = h("div.notes-list", { role: "list", "aria-label": "Notes" }, rows.length ? rows : h("div.hint", { style: { padding: "6px 8px" } }, "No notes yet."), notes.length > 200 ? h("div.hint", {}, `${notes.length - 200} more`) : null);
    if (rowsOnly) return list;
    notesRefs.list = list;
    const compose = !may || S.effective === "viewer"
      ? h("div.hint.compose", {}, S.role === "viewer" ? "Viewers read notes; only annotators and presenters add them." : ui.review ? "Leave review to add or change notes." : "Read-only: you can't add or change notes.")
      : h("div.compose", {}, h("textarea.field", { placeholder: "Write a note… it lands at the center of your view", rows: 2, onkeydown: e => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); const v = e.currentTarget.value.trim(); if (!v || editStopped("added")) return; const b = S.eds.board; S.placeNote(b.toWorld({ x: b.size.w / 2, y: b.size.h / 2 }), v); e.currentTarget.value = ""; chromeDirty = true; }
      } }));
    return [list, compose];
  }
  function drawerBody(which) {
    // Comment threads: the collab UI's drawer (its own Notes/Comments header is hidden here; ours switches).
    if (which === "comments") { if (!collab) return [h("div.notes-list", {}, h("div.hint", { style: { padding: "8px" } }, "No comments here."))]; collab.showDrawer("comments"); return [collab.parts.drawer]; }
    return notesList();
  }
  function drawerTabs(key) {
    const which = ui[key] || "notes";
    return h("span.seg", {}, h("button" + (which === "notes" ? ".on" : ""), { "data-fk": `drawer-tab:${key}:notes`, onclick: () => { ui[key] = "notes"; chromeDirty = true; } }, "Notes"),
      h("button" + (which === "comments" ? ".on" : ""), { "data-fk": `drawer-tab:${key}:comments`, onclick: () => { ui[key] = "comments"; chromeDirty = true; } }, "Comments"));
  }

  const T = id => toolsFor("presenter").find(t => t.id === id);
  // What a screen reader calls a tool in the phone's dock and sheet, where Select drags a loop.
  const phoneToolName = t => (t.id === "select" ? "Select, drag to lasso" : t.name);
  // The tools that gave the dock's places to Comment come first in More.
  /** @type {Record<string, string[]>} */
  const TOP_OF_MORE = { presenter: ["arrow", "rectangle"], annotator: ["highlighter", "arrow"] };
  function dock() {
    const dockEl = $("#dock");
    const may = S.may(), role = S.role;
    dockEl.hidden = role === "presenter" && ui.workspaceMode !== "draw";
    if (dockEl.hidden) { replace(dockEl, []); return; }
    if (S.markup) { refreshMarkupBar(dockEl, markupBar()); return; }
    const btn = (icName, label, on, onclick, disabled = false, ariaLabel = label, extra = {}) => h("button.tb" + (on ? ".on" : ""), { onclick, disabled, "aria-label": ariaLabel, title: ariaLabel, ...(label === "More" ? { "data-dock-more": "1" } : {}), ...extra }, h("span.ic", {}, icon(icName, { size: 20 })), label);
    const sheetBtn = (icName, label, id) => btn(icName, label, ui.sheet === id, e => setSheet(ui.sheet === id ? null : id, { opener: e?.currentTarget }), false, label, { "aria-haspopup": "dialog", "aria-expanded": String(ui.sheet === id) });
    const tool = id => btn(id, T(id).name, toolOn(id), () => { pickTool(id); if (id === "image") openPicker(); }, id !== "hand" && !may, phoneToolName(T(id)), { "aria-pressed": String(toolOn(id)) });
    // Both review states stay one tap away, with at most seven buttons.
    const comment = () => (commenter() ? commentButton([h("span.ic", {}, icon("comments", { size: 20 })), "Comment"], { "data-dock-comment": "1", title: "Comment" }) : null);
    const talking = ui.sheet === "notes" || ui.sheet === "comments";
    const discuss = () => btn("note", "Discuss", talking, e => setSheet(talking ? null : "notes", { opener: e?.currentTarget }), false, "Notes and comments", { "aria-haspopup": "dialog", "aria-expanded": String(talking), "data-dock-discuss": "1" });
    const more = () => sheetBtn("more", "More", "tools");
    let items;
    if (role === "presenter") items = [tool("hand"), tool("select"), comment(), markupButton(true), more(), sheetBtn("panel", "Style", "panel"), discuss()];
    else if (role === "annotator") items = [tool("hand"), tool("select"), tool("note"), comment(), markupButton(true), more(), discuss()];
    else items = [btn("chevronLeft", "Prev", false, () => stepBoardFrame(-1)), btn("fit", "Fit", false, () => S.fit()), btn("chevronRight", "Next", false, () => stepBoardFrame(1)), comment(), sheetBtn("note", "Notes", "notes"), sheetBtn("comments", "Comments", "comments")];
    replace(dockEl, items);
  }
  const SHEET_DISMISS_PX = 72, SHEET_FLICK_VY = 0.55;
  const SHEET_LABELS = { tools: "More tools", panel: "Style and properties", notes: "Notes", comments: "Comments", actions: "Selection actions", rename: "Rename board", design: "Design" };
  function sheetHandle(el) {
    let drag = null, suppressClick = false;
    const reset = () => { drag = null; el.classList.remove("dragging"); el.style.transform = ""; };
    const handle = h("div.sheet-handle", {
      role: "button",
      tabindex: "0",
      "aria-label": "Dismiss sheet",
      title: "Drag down or tap to close",
      onkeydown: e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault?.(); setSheet(null); } },
    }, h("div.grab"));
    handle.addEventListener("pointerdown", e => {
      if (e.button && e.button !== 0) return;
      handle.setPointerCapture?.(e.pointerId);
      drag = { id: e.pointerId ?? 0, startY: e.clientY ?? 0, lastY: e.clientY ?? 0, lastT: clock.mono(), dy: 0, vy: 0, moved: false };
      suppressClick = false;
      el.classList.add("dragging");
      el.style.transform = "translateY(0px)";
    });
    handle.addEventListener("pointermove", e => {
      if (!drag || (e.pointerId != null && e.pointerId !== drag.id)) return;
      const y = e.clientY ?? drag.lastY;
      const dy = Math.max(0, y - drag.startY);
      const now = clock.mono(), dt = Math.max(1, now - drag.lastT);
      drag.vy = (y - drag.lastY) / dt;
      drag.lastY = y; drag.lastT = now; drag.dy = dy;
      if (dy > 4) drag.moved = true;
      el.style.transform = `translateY(${Math.round(dy)}px)`;
    });
    handle.addEventListener("pointerup", e => {
      if (!drag || (e.pointerId != null && e.pointerId !== drag.id)) return;
      const { dy, vy, moved } = drag;
      reset();
      if (moved) suppressClick = true;
      if (dy > SHEET_DISMISS_PX || (dy > 24 && vy > SHEET_FLICK_VY)) setSheet(null);
    });
    handle.addEventListener("pointercancel", e => {
      if (!drag || (e.pointerId != null && e.pointerId !== drag.id)) return;
      if (drag.moved) suppressClick = true;
      reset();
    });
    handle.addEventListener("click", () => {
      if (suppressClick) { suppressClick = false; return; }
      setSheet(null);
    });
    const closeBtn = h("button.tb.sheet-close", { type: "button", title: "Close", "aria-label": "Close sheet", onclick: () => setSheet(null) }, icon("close", { size: 16 }));
    return h("div.sheet-head", {}, handle, closeBtn);
  }
  function sheetView() {
    const el = $("#sheet");
    const bd = ensureSheetBackdrop();
    el.classList.remove("dragging");
    el.style.transform = "";
    if (!ui.sheet || !isPhone()) {
      if (isPhone()) cancelActiveSampler();
      if (ui.sheet) sheetHistory.close();                   // the page is too wide for it now; a comment sheet keeps its own entry
      if (sheetTrap) { sheetTrap.deactivate({ restoreFocus: false }); sheetTrap = null; sheetTrapKind = null; }
      if (bd) bd.hidden = true;
      el.hidden = true;
      el.replaceChildren();
      return;
    }
    if ((ui.sheet === "rename" || ui.sheet === "panel") && busy(el)) return false;
    if (ui.sheet !== "panel") cancelActiveSampler();
    if (bd) bd.hidden = false;
    el.setAttribute?.("role", "dialog");
    el.setAttribute?.("aria-modal", "true");
    el.setAttribute?.("aria-label", SHEET_LABELS[ui.sheet] ?? "Sheet");
    if (el.getAttribute?.("tabindex") === null) el.setAttribute?.("tabindex", "-1");
    el.hidden = false;
    let body;
    let initialFocus = null;
    if (ui.sheet === "tools") {
      // Every write here passes S.setTool / S.may: read-only greys and refuses it (p6-mockv round 2, MEDIUM).
      const may = S.may(), edits = mayEdit();
      const quickActions = S.role !== "viewer"
        ? h("div.sheet-actions", {},
            h("button.btn.sheet-action", { disabled: !edits, "data-action": "paste", "aria-label": "Paste from clipboard", onclick: () => { pasteFromClipboard().then(ok => { if (ok && ui.sheet === "tools") setSheet(null, { restore: false }); }); } }, icon("paste", { size: 18 }), "Paste"),
            h("button.btn.sheet-action", { disabled: !edits, "data-action": "media", "aria-label": "Insert photo or video", onclick: () => { openPicker(); setSheet(null, { restore: false }); } }, icon("image", { size: 18 }), "Photo / Video"))
        : null;
      const gridOn = Boolean(S.eds.board.grid);
      const newArtboards = S.role === "presenter"
        ? h("div.sheet-presets", { role: "group", "aria-label": "New UI Artboard" },
            h("div.sheet-presets-lab", {}, "+ New UI Artboard"),
            UI_ARTBOARD_PRESETS.map(p => h("button.btn.sheet-action", { type: "button", disabled: !edits, "data-artboard-preset": p.id, "aria-label": `New UI Artboard: ${p.label}`, onclick: () => { insertNewUiArtboard(p); setSheet(null, { restore: false }); } }, icon(p.icon, { size: 18 }), p.label)))
        : null;
      body = h("div.scroll", {}, quickActions, newArtboards, h("div.tool-grid", {}, [...TOP_OF_MORE[S.role] ?? [], ...toolsFor(S.role).map(t => t.id)].filter((id, i, all) => all.indexOf(id) === i).map(T).map(t => h("button.tb" + (toolOn(t.id) ? ".on" : ""), { disabled: t.id !== "hand" && !may, "data-tool": t.id, "aria-label": phoneToolName(t), "aria-pressed": String(toolOn(t.id)), onclick: () => { pickTool(t.id); if (t.id === "image") openPicker(); setSheet(null, { restore: false }); } }, h("span.ic", {}, icon(t.id, { size: 20 })), t.name)),
        S.role === "annotator" ? h("button.tb", { "aria-haspopup": "dialog", "aria-label": "Style and properties", onclick: () => setSheet("panel") }, h("span.ic", {}, icon("panel", { size: 20 })), "Style") : null,
        canRenameBoard() ? h("button.tb", { "aria-label": "Rename board", onclick: e => { startBoardRename(e?.currentTarget ?? null); } }, h("span.ic", {}, icon("edit", { size: 20 })), "Rename") : null,
        canDesignSheet() ? h("button.tb", { type: "button", "aria-haspopup": "dialog", "aria-label": "Design", title: "Outline, components, tokens and DESIGN.md", "data-action": "design-sheet", onclick: () => openDesignSheet(designInspector.resolveTarget() ? "inspector" : "outline") }, h("span.ic", {}, icon("sliders", { size: 20 })), "Design") : null,
        S.role === "presenter" ? [
          h("button.tb", { disabled: !edits, "aria-haspopup": "dialog", onclick: () => openDialog("mermaid") }, h("span.ic", {}, icon("mermaid", { size: 20 })), "Mermaid"),
          h("button.tb", { disabled: !edits, "aria-label": "Insert swimlane", title: "Insert swimlane", onclick: () => { insertSwimlane(); setSheet(null, { restore: false }); } }, h("span.ic", {}, icon("frame", { size: 20 })), "Swimlane"),
          h("button.tb", { disabled: !edits, "aria-label": "Insert table", title: "Insert table", onclick: () => { insertTable(); setSheet(null, { restore: false }); } }, h("span.ic", {}, icon("grid", { size: 20 })), "Table"),
          h("button.tb", { disabled: !edits, "aria-haspopup": "dialog", "aria-label": "Embed URL", title: "Embed / Link URL…", onclick: () => openDialog("embed") }, h("span.ic", {}, icon("play", { size: 20 })), "Embed / URL"),
          h("button.tb", { "aria-haspopup": "dialog", onclick: () => openDialog("export") }, h("span.ic", {}, icon("export", { size: 20 })), "Export"),
          h("button.tb", { disabled: !edits, "aria-label": "Import .excalidraw", title: "Import .excalidraw / .drawio", onclick: () => { openExcalidrawImport(); setSheet(null, { restore: false }); } }, h("span.ic", {}, icon("importFile", { size: 20 })), "Import"),
          h("button.tb" + (gridOn ? ".on" : ""), { disabled: !edits, "aria-label": "Toggle grid", "aria-pressed": String(gridOn), onclick: () => { editSession.act("board", e => e.setAppState({ grid: e.grid ? 0 : 20 }), { settings: true }); chromeDirty = true; } }, h("span.ic", {}, icon("grid", { size: 20 })), "Grid"),
        ] : null,
        share && S.canShare
          ? h("button.tb", { "aria-haspopup": "dialog", onclick: () => { setSheet(null, { restore: false }); openShareDialog(); } }, h("span.ic", {}, icon("share", { size: 20 })), "Share")
          : (admin ? h("button.tb", { "aria-haspopup": "dialog", onclick: () => { setSheet(null, { restore: false }); openAdminShare(); } }, h("span.ic", {}, icon("share", { size: 20 })), "Share") : null),
        canMove() ? h("button.tb", { "aria-haspopup": "dialog", onclick: () => openMoveDialog() }, h("span.ic", {}, icon("moveToLayer", { size: 20 })), "Move to…") : null,
        versions ? h("button.tb", { "aria-haspopup": "dialog", "aria-label": "Version history", onclick: () => { setSheet(null, { restore: false }); openVersionsDialog(); } }, h("span.ic", {}, icon("history", { size: 20 })), "Versions") : null,
        h("button.tb", { "aria-haspopup": "dialog", "aria-label": "Jump to frame or view", onclick: () => { setSheet(null, { restore: false }); openViewsMenu(); } }, h("span.ic", {}, icon("frame", { size: 20 })), "Views"),
        h("button.tb", { "aria-haspopup": "dialog", "aria-label": "Settings & keybindings", onclick: () => { setSheet(null, { restore: false }); openSettingsDialog(); } }, h("span.ic", {}, icon("settings", { size: 20 })), "Settings"),
        h("button.tb", { "aria-haspopup": "dialog", "aria-label": "Help & shortcuts", onclick: () => { setSheet(null, { restore: false }); openHelp(); } }, h("span.ic", {}, icon("help", { size: 20 })), "Help"),
        S.role !== "viewer" ? h("button.tb" + (S.toolLock() ? ".on" : ""), { disabled: !edits, "aria-pressed": String(S.toolLock()), onclick: () => { S.toggleLock(); chromeDirty = true; } }, h("span.ic", {}, icon(S.toolLock() ? "lock" : "unlock", { size: 20 })), "Lock tool") : null,
        h("button.tb", { "aria-label": "Toggle color theme", title: "Light / dark", "aria-pressed": String(ui.theme === "dark"), onclick: () => { const next = ui.theme === "dark" ? "light" : "dark"; setTheme(next); applyUserSettings({ ...userSettings, defaultTheme: next }); } }, h("span.ic", {}, icon(ui.theme === "dark" ? "sun" : "moon", { size: 20 })), ui.theme === "dark" ? "Light" : "Dark"),
        onLogout ? h("button.tb", { "aria-label": "Sign out", title: "Sign out", "data-action": "logout", onclick: () => { setSheet(null, { restore: false }); onLogout(); } }, h("span.ic", {}, icon("logout", { size: 20 })), "Sign out") : null));
    } else if (ui.sheet === "actions") {
      const { stream: targetStream, selected, hitEl } = resolveActionSheetSelection();
      const canWrite = canWriteSelection(targetStream, selected);
      const commentPoint = actionSheetCtx?.point
        ?? (hitEl ? S.eds.board.toScreen({ x: hitEl.x + (hitEl.width ?? 0) / 2, y: hitEl.y + (hitEl.height ?? 0) / 2 }) : { x: S.eds.board.size.w / 2, y: S.eds.board.size.h / 2 });
      const dcActions = designChromeState();
      // An artboard's picture is a poster of its design: cutting it up would only cut up the poster.
      const artboardSelected = selected.some(el => artboardOf(el));
      const items = buildMobileSelectionActions({
        canWrite,
        canComment: canComment(),
        canDesign: dcActions.mobileSheet,
        onBoard: actionSheetCtx?.empty === true,
        selected,
        actions: {
          openDesign: () => openDesignSheet("inspector"),
          duplicate: () => { S.act(targetStream, x => x.cloneSelection(20, 20)); chromeDirty = true; },
          del: () => { S.act(targetStream, x => x.deleteIds([...x.sel])); chromeDirty = true; },
          copyLink: () => copyElementDeepLink(selected, hitEl),
          group: () => { S.act(targetStream, x => x.group()); chromeDirty = true; },
          ungroup: () => { S.act(targetStream, x => x.ungroup()); chromeDirty = true; },
          reorder: how => { S.act(targetStream, x => x.reorder(how)); chromeDirty = true; },
          toggleLock: () => { S.act(targetStream, x => x.toggleLock()); chromeDirty = true; },
          tidy: () => { S.act(targetStream, x => x.tidySelection()); chromeDirty = true; },
          spliceImage: (cols, rows) => {
            const imgs = selected.filter(el => el && !isLabel(el) && el.type === "image" && !el.locked);
            if (imgs.length !== 1) return;
            S.act(targetStream, x => x.spliceImage(imgs[0].id, { cols, rows }));
            chromeDirty = true;
          },
          addComment: () => startComment(commentPoint),
        },
      }).filter(item => !artboardSelected || !item.id.startsWith("splice-"));
      if (!items.length) {
        setSheet(null, { restore: false });
        return;
      }
      body = renderSelectionActionSheet({
        items,
        count: selected.length,
        ...(actionSheetCtx?.empty ? { title: "Board" } : {}),
        onRun: item => {
          const run = () => { setSheet(null, { restore: false }); item.action?.(); };
          if (item.id === "comment") sheetHistory.handover(run); else run();   // the comment's sheet takes this one's place
        },
      });
    } else if (ui.sheet === "rename") {
      if (!canRenameBoard()) {
        setSheet(null, { restore: false });
        return;
      }
      const renameSheet = renderRenameBoardSheet({
        initialValue: currentBoardTitle || (isRawBoardId(board) ? "" : board),
        onSave: value => {
          commitBoardRename(value);
          setSheet(null);
        },
        onCancel: () => setSheet(null),
      });
      body = renameSheet.root;
      initialFocus = renameSheet.input;
    } else if (ui.sheet === "design") {
      if (!canDesignSheet()) {
        setSheet(null, { restore: false });
        return;
      }
      if (el.contains(designSheet.el)) return designSheet.render();   // in place: its scrolling, drafts and pickers stay
      designSheet.render();
      body = designSheet.el;
    } else if (ui.sheet === "panel") body = h("div.scroll", {}, panelNodes(true));
    else body = [h("div.tabs", { style: { justifyContent: "center" } }, drawerTabs("sheet")), h("div.scroll", {}, drawerBody(ui.sheet))];
    replace(el, sheetHandle(el), body);
    if (sheetTrap && sheetTrapKind !== ui.sheet) {
      sheetTrap.deactivate({ restoreFocus: false });
      sheetTrap = null;
      sheetTrapKind = null;
    }
    if (!sheetTrap) {
      sheetTrapKind = ui.sheet;
      sheetTrap = trapFocus(el, { onEscape: () => setSheet(null), returnFocusTo: sheetOpener?.el ?? null, initialFocus });
    }
  }
  const selectionInfo = () => {
    const ed = S.eds[S.role === "annotator" ? "notes" : S.active];
    const sel = ed ? ed.selected().filter(e => e && !isLabel(e)) : [];
    return { count: sel.length, sig: sel.map(e => `${e.id}:${e.type}`).sort().join(",") };
  };
  const syncRibbonSelection = () => {
    const { sig } = selectionInfo();
    if (sig !== ui.ribbon.lastSelSig) {
      ui.ribbon.lastSelSig = sig;
      ui.ribbon.manualCollapsed = false;
    }
  };
  const currentActiveTab = () => {
    const secs = panelSections(ui.panel, availableFor(S, ui.workspaceMode));
    if (ui.panel.mode === "tabs") return secs.find(s => s.active)?.id ?? secs[0]?.id ?? "properties";
    return secs.some(s => s.id === ui.panel.tab) ? ui.panel.tab : (secs[0]?.id ?? "properties");
  };
  /** @param {"artboard"} [kind]  answer as if this were selected */
  const designChromeState = kind => {
    const sel = S.eds.board.selected().filter(e => !isLabel(e));
    const selectionKind = kind ?? designSelectionKind({ selectedElements: sel, hasArtboardNode: Boolean(nodeSelection) });
    return designChromeVisibility({
      workspaceMode: ui.workspaceMode,
      effectiveRole: S.effective,
      canWriteBoard: S.canWriteStream("board"),
      readOnly: S.readOnly,
      review: ui.review,
      markup: S.markup,
      viewport: isPhone() ? "narrow" : "desktop",
      selectionKind,
      toggledHidden: ui.designChromeHidden,
    });
  };
  /** May this page open the Design Sheet? With or without a selection: the board's outline and tokens need none. */
  const canDesignSheet = () => designChromeState("artboard").mobileSheet;
  const openDesignSheet = (tab, opener = null) => { designSheet.show(tab); setSheet("design", { opener }); };
  const isRibbonExpanded = () => {
    syncRibbonSelection();
    const { count } = selectionInfo();
    return shouldExpandRibbon({
      selectionCount: count,
      pinnedOpen: ui.ribbon.pinnedOpen,
      manualCollapsed: ui.ribbon.manualCollapsed,
      activeTab: currentActiveTab(),
      designInspectorVisible: designChromeState().inspector,
    });
  };
  const onRibbonTab = (id, activeTabId) => {
    const expanded = isRibbonExpanded();
    if (expanded && id === activeTabId) {
      ui.ribbon.pinnedOpen = false;
      ui.ribbon.manualCollapsed = true;
      if (ui.colorPicker) { cancelActiveSampler(); ui.colorPicker = null; }
      chromeDirty = true;
      return;
    }
    ui.ribbon.pinnedOpen = true;
    ui.ribbon.manualCollapsed = false;
    if (ui.colorPicker) { cancelActiveSampler(); ui.colorPicker = null; }
    setPanel({ type: "tab", id });
  };
  const onToggleRibbon = () => {
    const expanded = isRibbonExpanded();
    if (expanded) {
      ui.ribbon.pinnedOpen = false;
      ui.ribbon.manualCollapsed = true;
      if (ui.colorPicker) { cancelActiveSampler(); ui.colorPicker = null; }
    } else {
      ui.ribbon.pinnedOpen = true;
      ui.ribbon.manualCollapsed = false;
    }
    chromeDirty = true;
  };
  const onToggleRibbonAll = () => {
    ui.ribbon.showAll = !ui.ribbon.showAll;
    chromeDirty = true;
  };
  const designChanged = () => { designDirty = true; dirty = true; };
  const componentActions = createComponentActions({ session: S, getAstState, writeAst, getNodeSelection: () => nodeSelection, toast, readAst: astStore.read, onChange: designChanged, canEdit: canEditNode });
  const outlineDock = createOutlineDock({
    session: S,
    getAstState,
    components: componentActions,
    makeComponent: makeComponentSelected,
    canMakeComponent,
    newArtboard: preset => insertNewUiArtboard(UI_ARTBOARD_PRESETS.find(p => p.id === preset.id)),
    artboardPresets: UI_ARTBOARD_PRESETS,
    prefs,
    canvas,
    getAst: getArtboardAst,
    getAstHash: getArtboardHash,
    getNodeSelection: () => nodeSelection,
    selectElement: selectCanvasElement,
    selectArtboardNode: selectCanvasArtboardNode,
    writeAst,
    onHide: () => { ui.designChromeHidden = true; chromeDirty = true; },
    onChange: designChanged,
    toast,
  });
  const designInspector = createDesignInspector({
    session: S,
    getAst: getArtboardAst,
    getAstHash: getArtboardHash,
    getNodeSelection: () => nodeSelection,
    setNodeSelection: next => { nodeSelection = next; designChanged(); },
    components: componentActions,
    makeComponent: makeComponentSelected,
    canMakeComponent,
    copyCss: target => copyNodeCode(target, "css"),
    nodeRectOf: (elId, nodeId) => artboards.nodeRectOf("board", elId, nodeId),
    writeAst,
    prefs,
    canvas,
    onHide: () => { ui.designChromeHidden = true; chromeDirty = true; },
    onChange: designChanged,
    toast,
  });
  /** The Design Sheet's large controls for what is selected. @param {any} target */
  function mobileQuickControls(target) {
    const isArt = target.kind === "artboard-node" || target.kind === "artboard-el";
    const tokens = S.eds.board.doc.appState?.herdr?.tokens ?? null;
    const commitArt = transform => {
      if (!canEditNode() || !target.node) return;
      const el = S.eds.board.doc.get(target.el.id);
      if (!el || el.isDeleted || el.locked) return;
      const latestAst = getArtboardAst(target.el.id);
      const latestHash = getArtboardHash(target.el.id);
      const base = latestAst && latestHash ? latestAst : target.ast;
      const hash = latestAst && latestHash ? latestHash : target.hash;
      if (!base || !hash) return;
      writeAst({ id: target.el.id, base, hash, nodeId: target.node?.id }, transform).then(
        designChanged,
        err => toast(err?.message ?? String(err), 4000),
      );
    };
    const commitNat = mutate => {
      if (target.locked || !canEditNode()) return;
      S.act("board", ed => ed.transact(tx => { const x = tx.get(target.el.id); if (x && !x.locked) mutate(x); }));
      designChanged();
    };
    // The editor's own text edit: it measures the text again.
    const commitText = txt => {
      if (target.locked || !canEditNode()) return;
      if (!txt.trim()) { toast("Text can't be empty", 3000); designChanged(); return; }
      S.act("board", ed => { ed.text = { id: target.el.id, value: txt, isNew: false }; ed.commitText(); });
      designChanged();
    };
    return renderMobileDesignSheet({
      target,
      tokens,
      disabled: target.locked || !canEditNode(),
      onApplyFill: val => isArt
        ? commitArt((b, p) => updateNodeStyle(b, target.node.id, { fill: val }, p))
        : commitNat(x => {
            x.backgroundColor = val;
            // A stored fill (a gradient) is painted over the background: a flat color takes its place.
            if (x.customData?.style?.fill !== undefined) {
              const { fill: _, ...style } = x.customData.style;
              x.customData = { ...x.customData, style };
            }
          }),
      onApplyText: txt => isArt
        ? commitArt((b, p) => updateNodeProps(b, target.node.id, target.node.type === "input" ? { label: txt } : { text: txt }, p))
        : commitText(txt),
      onApplyRadius: rad => isArt
        ? commitArt((b, p) => updateNodeStyle(b, target.node.id, { radius: { topLeft: rad, topRight: rad, bottomRight: rad, bottomLeft: rad } }, p))
        : commitNat(x => { x.customData = { ...(x.customData ?? {}), style: { ...(x.customData?.style ?? {}), radii: [rad, rad, rad, rad] } }; }),
      onApplyVariant: variant => isArt && target.node?.type === "instance"
        ? commitArt((b, p) => setInstanceVariant(b, target.node.id, variant, p))
        : undefined,
      onCopyCode: isArt && target.ast ? async () => {
        try {
          const title = artboardOf(target.el)?.title || "Artboard";
          const code = exportArtboardCode(target.ast, tokens, "react", { title });
          const clip = globalThis.navigator?.clipboard;
          if (!clip || typeof clip.writeText !== "function") throw new Error("Clipboard unavailable");
          await clip.writeText(code);
          toast("Copied React + Tailwind", 1800);
        } catch (err) {
          toast(`Export failed: ${err instanceof Error ? err.message : String(err)}`, 4000);
        }
      } : undefined,
    });
  }
  const designSheet = createDesignSheet({ inspector: designInspector, dock: outlineDock, quickControls: mobileQuickControls, onChange: designChanged });
  const panelNodes = (inSheet = false) => renderPanel(null, {
    session: editSession, state: ui.panel, h, inSheet, workspaceMode: ui.workspaceMode, library: ui.library, setLibrary, setState: setPanel,
    prefs, canvas, clock, colorPicker: ui.colorPicker, colorPickerState: ui.colorPickerState,
    setColorPicker: prop => { cancelActiveSampler(); ui.colorPicker = prop; chromeDirty = true; },
    ribbonExpanded: inSheet ? true : isRibbonExpanded(),
    ribbonShowAll: ui.ribbon.showAll,
    onRibbonTab,
    onToggleRibbon,
    onToggleRibbonAll,
    localView: resolvedLocalView(),
    onSoloLayer: toggleSoloLayer,
    onResetLocalView: resetLocalView,
    onJumpFrame: id => { jumpToFrame(id); },
    onStepFrame: delta => { stepBoardFrame(delta); },
    onChange: () => { chromeDirty = true; },
  });

  // `#dialogs` hosts presenter modals (mermaid/embed/export/share) while `document.body` hosts
  // `help-dialog.js`, `views-menu.js`, `settings-dialog.js`, `versions-dialog.js`, and `move.js`;
  // `dismissOverlays()` + `hasOpenDialog()` coordinate both via `a11y.js` without collision.
  const boardDialogs = createBoardDialogs({
    S: editSession,
    ui,
    board,
    canvas,
    image,
    clock,
    toast,
    displayBoardTitle,
    getDialogsContainer: () => $("#dialogs"),
    getChromeRoots: () => chromeRoots(),
    isShareOpen: () => Boolean(activeShare),
    getOpener: () => dialogOpener,
    clearOpener: () => { dialogOpener = null; },
    restoreOpener,
    setPendingFocus: held => { pendingFocus = held; },
    onDirty: () => { chromeDirty = true; },
  });
  function dialogs() {
    boardDialogs.render();
  }

  // Sign in again (C-9): a link (so it reads as one and opens in a new tab if asked), whose click remembers this
  // board and leaves through the root's relogin.go(). The link carries nothing but its fixed path.
  const reloginLink = () => h("a.btn.primary", { href: relogin.href, onclick: e => { if (e.button || e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); relogin.go(); } }, "Sign in again");
  // The cap's countdown in whole seconds, on the clock port (C-17: nextTryAt is the clock's now(), so is this).
  const nextTryIn = () => { const n = S.limitedNextTry; return n == null ? null : Math.max(0, n - clock.now()); };
  const expiry = () => expiryNotice({ expAt, now: clock.now() });
  function banners() {
    const out = [];
    const b = S.status === "refused" && trashShown() ? null : connectionBanner({ status: S.status, online: S.online, viewer: S.effective === "viewer", pending: S.pending, readOnly: S.readOnly,
      limited: S.limited, nextTryIn: nextTryIn(), relogin: !!relogin });
    if (b) out.push(h("div.banner", {}, b.text,
      b.relogin ? [reloginLink(), " "] : null,
      b.action === "reload" ? h("button.btn", { onclick: () => location.reload() }, "Reload")
        : b.action === "retry" ? h("button.btn", { onclick: reconnectNow }, S.status === "limited" ? "Retry now" : S.online ? "Retry" : "Retry now") : null));
    // Before the sign-in ends (or once it has, while the link still holds): warn, with the way out. Not when the
    // refused banner already offers it.
    const x = S.status === "refused" ? null : expiry();
    if (x) out.push(h("div.banner.expiry", {}, x.text, relogin ? reloginLink() : "Reload the page after signing in again."));
    // Settings changes the room refused (stale-setting: someone changed the same setting first). Retry when ready.
    for (const r of S.settingsRefused) {
      const what = r.keys.join(", ") || "a setting";
      out.push(h("div.banner", {}, r.code === "stale-setting" ? `⚠ Your change to ${what} was not saved: someone changed it first. ` : `⚠ Your change to ${what} was refused (${r.code}). `,
        r.ready ? h("button.btn", { onclick: () => { S.retrySetting(r.stream, r.i); chromeDirty = true; } }, "Apply mine again") : h("span.dim", {}, "Waiting for their change… "),
        " ", h("button.btn", { onclick: () => { S.dismissSetting(r.stream, r.i); chromeDirty = true; } }, "Keep theirs")));
    }
    return out;
  }

  // The chrome is a set of parts, each rebuilt only when what it shows changes (C-2, C-8). Two triggers:
  //   chromeDirty  a local action (click, key, tool, resize, a session event): every part rebuilds, at once.
  //   designDirty  the dock, the inspector or the Design Sheet changed something of its own: they rebuild, at once.
  //   a part key   what that part shows, computed at most every CHROME_MS while anything moved (S.version(), the
  //                connection): incoming ops, a pan or a zoom leave every key alone, so nothing rebuilds.
  // Keys read per-revision memos (notesInfo, boardInfo), never a scan per frame. ui.rebuilds counts rebuilds per part.
  const CHROME_MS = 250;
  const rebuilds = ui.rebuilds = { topbar: 0, panel: 0, drawer: 0, timeline: 0, hud: 0, overlays: 0, dock: 0, sheet: 0, dialogs: 0, designDock: 0, designInspector: 0, inspect: 0 };
  /** @type {HTMLElement | null} */
  let outlineDockEl = null;
  /** @type {HTMLElement | null} */
  let designInspectorEl = null;
  /** @type {HTMLElement | null} */
  let inspectEl = null;
  let chromeAt = -Infinity, gateKey = "", chromeHeld = false;
  // Why: defer chrome rebuilds between a non-canvas pointerdown and pointerup so `replace()` never
  // detaches the pressed button before its `click` event fires.
  document.addEventListener("pointerdown", e => { if (e.target !== canvas) chromeHeld = true; }, true);
  addEventListener("pointerup", () => { chromeHeld = false; }, true);
  addEventListener("pointercancel", () => { chromeHeld = false; }, true);
  // Don't rebuild a panel or drawer the user is typing in.
  const busy = el => el.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName);
  // What every part depends on from the page and the session (a change rebuilds them all, as chromeDirty does).
  const envKey = () => [S.role, S.effective, S.readOnly, S.may(), S.canWriteStream("board"), S.tool, ui.review, whyNotComment(), S.active, S.toolLock(), ui.theme, ui.workspaceMode, ui.timelineExpanded, isPhone(), isNarrowPhone(), isCompactPhone(), JSON.stringify(ui.panel), ui.ribbon.pinnedOpen, ui.ribbon.manualCollapsed, ui.ribbon.showAll, ui.designChromeHidden, Boolean(nodeSelection), nodeSelection?.el?.id ?? "", nodeSelection?.row?.nodeId ?? "", extraNodeIds().join(","), ui.inspect.on, ui.inspect.id, inspectSel?.row.nodeId ?? "", ui.drawer, ui.sheet, ui.dialog, ui.colorPicker, ui.library.length, S.canShare, canMove(), currentBoardTitle ?? "", ui.renamingBoard, serverCanRename, S.eds.board.grid, boardModeration().locked, ui.localView.soloLayerId ?? "", ui.localView.activeViewId ?? ""].join("|");
  const notesRowsKey = () => {
    const { notes, labels } = notesInfo(S.eds.notes.doc);
    return JSON.stringify([notes.length, S.mine.size, notes.slice(0, 200).map(e => [e.id, e.text ?? labels.get(e.id)?.text ?? "", e.backgroundColor, e.strokeColor, S.isMine(e.id)])]);
  };
  // The side panel shows the active Editor's style and selection (propsModel), the board's frames, layers and their
  // counts, the active layer, the playback chip and the library (panel.js renderPanel).
  const panelKey = () => {
    const B = S.eds.board, ed = S.eds[S.role === "annotator" ? "notes" : S.active], bi = boardInfo(B.doc);
    const selList = ed.selected().filter(e => !isLabel(e));
    const selFirst = selList[0] ?? null;
    const selSig = selList.map(e => `${e.id}:${e.type}`).sort().join(",");
    return JSON.stringify([propsModel(ed), B.sel.size > 0, S.eds.notes.sel.size > 0, selSig, selFirst?.id ?? null, selFirst?.type ?? null, Boolean(selFirst?.locked), selFirst?.customData?.meta ?? null, B.selected()[0]?.customData?.anim ?? null,
      bi.spansSig, bi.framesSig, B.frameAt, !!B.play, B.doc.layers, bi.counts, B.activeLayer, ui.colorPicker, ui.ribbon.pinnedOpen, ui.ribbon.manualCollapsed, ui.ribbon.showAll, ui.localView, viewsOf(B.doc)]);
  };
  const hudKey = () => {
    const { canUndo, canRedo } = undoRedoState();
    const ed = activeEditor();
    const sel = ed ? ed.selected().filter(e => !isLabel(e)) : [];
    const selLinkUrl = sel.length === 1 ? (elementLinkTarget(sel[0]) ?? "") : "";
    const phoneSel = isPhone() ? sel : [];
    return JSON.stringify([boardInfo(S.eds.board.doc).framesSig, S.eds.board.frameAt, canUndo, canRedo, phoneSel.length, phoneSel[0]?.strokeColor ?? "", selLinkUrl, ui.localView, viewsOf(S.eds.board.doc)]);
  };
  const buildTopbar = () => {
    const root = $("#topbar"), active = document.activeElement;
    if (ui.renamingBoard && busy(root)) return false;
    const ownsFocus = root.contains(active);
    const identity = ownsFocus && {
      fk: active.getAttribute?.("data-fk"),
      ariaLabel: active.getAttribute?.("aria-label"),
      title: active.getAttribute?.("title"),
      role: active.getAttribute?.("role"),
    };
    if (S.markup) {
      refreshAround(root, topbar().flat(Infinity).filter(Boolean), "markup-bar",
        (rail, fresh) => refreshMarkupBar(rail, [...fresh.children]));
    } else replace(root, topbar());
    if (ui.renamingBoard) {
      const inp = /** @type {HTMLInputElement | null} */ (root.querySelector?.("input.board-name-input") ?? root.all?.().find(e => e.tagName === "INPUT" && e.classList?.contains("board-name-input")));
      if (inp) { inp.focus?.(); inp.select?.(); }
      return root;
    }
    if (focusBoardTitleAfterRename) {
      focusBoardTitleAfterRename = false;
      const btn = /** @type {HTMLElement | null} */ (root.querySelector?.(".board-name-btn") ?? root.all?.().find(e => e.classList?.contains("board-name-btn")));
      if (btn) { btn.focus?.(); return root; }
    }
    if (!identity) return root;
    const descendants = [];
    const visit = el => { for (const child of el.children) { descendants.push(child); visit(child); } };
    visit(root);
    const same = descendants.find(el => identity.fk
      ? el.getAttribute?.("data-fk") === identity.fk
      : identity.ariaLabel
        ? el.getAttribute?.("aria-label") === identity.ariaLabel
        : identity.title ? el.getAttribute?.("title") === identity.title : identity.role && el.getAttribute?.("role") === identity.role);
    const closedMenuItem = identity.role === "menuitem" && !ui.moreOpen;
    const fallback = closedMenuItem ? descendants.find(el => el.getAttribute?.("aria-label") === "More") : null;
    (fallback ?? same)?.focus?.();
    return root;
  };
  const ribbonTabsKey = () => {
    if (S.role === "viewer" || ui.workspaceMode === "present" || !ui.panel.open) return "";
    if (S.role === "annotator") return `annot:${isRibbonExpanded() ? "1" : "0"}`;
    const secs = panelSections(ui.panel, availableFor(S, ui.workspaceMode));
    return `${secs.map(s => s.id).join(",")}:${currentActiveTab()}:${isRibbonExpanded() ? "1" : "0"}`;
  };
  const parts = {
    topbar: { key: () => `${ui.workspaceMode}:${ui.inspect.on ? "inspect" : canInspect() ? "may-inspect" : ""}:${notesCount()}${S.canShare ? ":share" : ""}${canMove() ? ":move" : ""}:${moveInfo.space?.id ?? ""}:${moveInfo.space?.name ?? ""}:${currentBoardTitle ?? ""}:${ui.renamingBoard ? "1" : "0"}:${S.eds.board.grid}:${boardModeration().locked ? "1" : "0"}:${ui.localView.soloLayerId ?? ""}:${ui.localView.activeViewId ?? ""}:${viewsOf(S.eds.board.doc).length}:${ribbonTabsKey()}`, build: buildTopbar },
    panel: { key: () => (S.role === "viewer" || ui.workspaceMode === "present" || !ui.panel.open ? "" : `${ui.workspaceMode}:${panelKey()}`), build: buildPanel },
    drawer: { key: () => (ui.workspaceMode === "present" ? "" : ui.drawer === "notes" ? notesRowsKey() : ""), build: buildDrawer },
    timeline: { key: () => { const B = S.eds.board, bi = boardInfo(B.doc), t = B.time(); return S.role !== "presenter" || ui.workspaceMode === "present" ? "" : JSON.stringify([ui.workspaceMode, ui.timelineExpanded, isCompactPhone(), bi.marks, bi.spansSig, bi.tracksSig, bi.cuesSig, bi.dur, !!B.play, B.playLoop, B.playSpeed, B.reducedMotion, B.play ? null : t, ui.workspaceMode === "animate" ? [...B.sel].join(",") : ""]); }, build: timeline },
    hud: { key: hudKey, build: hud },
    overlays: { key: () => JSON.stringify([S.status, trashShown(), S.online, S.pending, S.limited, nextTryIn() == null ? null : Math.ceil(nextTryIn() / 1000), S.settingsRefused.map(r => [r.stream, r.i, r.ready, r.code, r.keys]), expiry()?.bucket ?? null]), build: () => replace($("#overlays"), banners()) },
    dock: { key: () => "", build: dock },
    sheet: {
      key: () => {
        if (!ui.sheet || !isPhone()) return "";
        if (ui.sheet === "panel") return panelKey();
        if (ui.sheet === "tools") return `${S.eds.board.grid}|${canRenameBoard()}`;
        if (ui.sheet === "rename") return `rename:${currentBoardTitle ?? ""}`;
        if (ui.sheet === "design") return `design:${designSheet.key()}`;
        if (ui.sheet === "actions") {
          const { stream: st, selected } = resolveActionSheetSelection();
          const ids = selected.map(e => `${e.id}:${e.locked ? 1 : 0}:${(e.groupIds ?? []).length}:${e.type}`);
          return `actions:${canComment()}:${st}:${canWriteSelection(st, selected) ? 1 : 0}:${ids.join(",")}`;
        }
        return notesRowsKey();
      },
      build: sheetView,
    },
    dialogs: { key: () => (ui.dialog === "export" ? `${S.eds.board.doc.rev}|${JSON.stringify(ui.export)}` : ui.dialog === "embed" ? `embed|${ui.embed.error}` : `${ui.mermaid.elbow}`), build: dialogs },
    designDock: { key: () => (designChromeState().dock ? `1:${outlineDock.key()}` : "0"), build: buildDesignDock },
    designInspector: { key: () => (designChromeState().inspector ? `1:${designInspector.key()}` : "0"), build: buildDesignInspector },
    inspect: { key: () => (ui.inspect.on ? `${ui.inspect.id ?? ""}:${inspectSel?.row.nodeId ?? ""}:${S.eds.board.doc.rev}:${astStore.revision}:${artboardLayout}` : ""), build: buildInspect },
  };
  const keys = {};
  function buildPanel() {
    const panel = $("#panel"), lay = panelLayout(ui.panel, $(".main").getBoundingClientRect().width);
    panel.hidden = S.role === "viewer" || ui.workspaceMode === "present" || !lay.show;
    if (panel.hidden) return true;
    if (busy(panel)) return false;
    syncRibbonSelection();
    const expanded = isRibbonExpanded();
    const activeTab = currentActiveTab();
    if (!expanded && ui.colorPicker && !isPhone()) {
      cancelActiveSampler();
      ui.colorPicker = null;
    }
    const VERTICAL_RIBBON_TABS = new Set(["layers", "frames", "library"]);
    const ribbonLayout = S.role !== "annotator" && expanded && VERTICAL_RIBBON_TABS.has(activeTab) ? "vertical" : "horizontal";
    panel.setAttribute?.("data-ribbon-expanded", String(expanded));
    panel.setAttribute?.("data-ribbon-layout", ribbonLayout);
    panel.style.width = `${lay.width}px`;
    const edge = h("div.edge", { title: "Drag to resize (180–520 px)", onpointerdown: e => {
      e.preventDefault(); const sw = ui.panel.width, sx = e.clientX;
      const mv = ev => setPanel({ type: "width", width: dragWidth(sw, sx, ev.clientX) }), end = () => { removeEventListener("pointermove", mv); removeEventListener("pointerup", end); };
      addEventListener("pointermove", mv); addEventListener("pointerup", end);
    } });
    const top = panel.scrollTop;
    replace(panel, edge, panelNodes());
    panel.classList.toggle("ro", !mayEdit());
    panel.scrollTop = top;
    return true;
  }
  function buildDrawer() {
    const drawer = $("#drawer");
    drawer.hidden = !ui.drawer || ui.workspaceMode === "present";
    if (drawer.hidden) return true;
    if (busy(drawer)) {
      // Typing in the compose box: refresh only the rows (a note just added must show), and leave the box (its text, its focus) alone.
      if (ui.drawer !== "notes" || !notesRefs.list || !drawer.contains(notesRefs.list)) return false;
      notesRefs.list.replaceChildren(...notesList(true).childNodes);
      return true;
    }
    replace(drawer, h("header", {}, h("h3", {}, "Annotations"), drawerTabs("drawer"), h("button.tb", { title: "Close", "aria-label": "Close annotations", onclick: () => { ui.drawer = null; chromeDirty = true; } }, icon("close", { size: 16 }))), drawerBody(ui.drawer));
    return true;
  }
  function buildDesignDock() {
    const dc = designChromeState();
    if (!dc.dock) {
      if (outlineDockEl) { outlineDockEl.remove(); outlineDockEl = null; }
      return true;
    }
    if (!outlineDockEl) {
      outlineDockEl = h("aside.outline-dock", { id: "outlineDock", "data-design-dock": "1", "aria-label": "Outline, components and design tokens" });
      outlineDockEl.addEventListener("focusout", () => { designStale = true; });   // a redraw its field held back
      $(".main")?.append(outlineDockEl);
    } else if (!outlineDockEl.parentNode) {
      $(".main")?.append(outlineDockEl);
    }
    return outlineDock.render(outlineDockEl);
  }
  function buildDesignInspector() {
    const dc = designChromeState();
    if (!dc.inspector) {
      if (designInspectorEl) { designInspectorEl.remove(); designInspectorEl = null; }
      return true;
    }
    if (!designInspectorEl) {
      designInspectorEl = h("aside.design-inspector", { id: "designInspector", "data-design-inspector": "1", "aria-label": "Design inspector" });
      designInspectorEl.addEventListener("focusout", () => { designStale = true; });
      $(".main")?.append(designInspectorEl);
    } else if (!designInspectorEl.parentNode) {
      $(".main")?.append(designInspectorEl);
    }
    return designInspector.render(designInspectorEl);
  }
  const copyText = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`Copied ${label}`, 1800);
    } catch (error) { toast(`Could not copy ${label}. ` + (error?.message ?? error), 4000); }
  };
  const boardTokens = () => S.eds.board.doc.appState?.herdr?.tokens;
  const inspectPanel = createInspectPanel({
    getTarget() {
      const el = ui.inspect.id ? S.eds.board.doc.get(ui.inspect.id) : null;
      if (!el) return null;
      if (inspectSel) return { el, ast: inspectSel.ast, nodeId: inspectSel.row.nodeId, rect: inspectSel.row.rect };
      const ast = getArtboardAst(el.id);
      return ast && { el, ast, nodeId: ast.rootId, rect: { x: 0, y: 0, width: ast.width, height: ast.height } };
    },
    getTokens: boardTokens,
    copyText,
    onExit: () => setInspect(false),
  });
  function buildInspect() {
    if (!ui.inspect.on) { inspectEl?.remove(); inspectEl = null; return true; }
    if (!inspectEl) inspectEl = h("aside.design-inspector.inspect-panel", { id: "inspectPanel", "aria-label": "Inspect" });
    if (!inspectEl.parentNode) $(".main")?.append(inspectEl);
    inspectPanel.render(inspectEl);
    return true;
  }
  // Focus across a rebuild of the chrome: wherever it was inside a rebuilt root, it goes back to that control's twin (by label, title, text or position).
  let pendingFocus = null;
  const chromeRoots = () => [...["#topbar", "#panel", "#drawer", "#timeline", "#hudBL", "#hudBC", "#hudBR", "#dock", "#sheet", "#dialogs", "#overlays"].map(sel => $(sel)), outlineDockEl, designInspectorEl, inspectEl].filter(Boolean);
  let shownDesignChrome = "";
  function chrome() {
    // Why: if a presenter is demoted mid-session to annotator/viewer, force back to `"draw"` and
    // collapse the authoring timeline so they are never stranded in Present mode without exit controls.
    if ((S.role !== "presenter" || S.effective !== "presenter") && ui.workspaceMode !== "draw") {
      ui.workspaceMode = "draw";
      ui.timelineExpanded = false;
      syncWorkspaceModeAttr("draw");
      chromeDirty = true;
    }
    inPlace();
    document.body.classList.toggle("stale", S.status !== "live");
    $("#veil").hidden = S.online;
    const now = clock.mono();
    // Countdowns (the cap's retry, the sign-in's expiry) tick once a second; playback every frame (its key buckets it).
    const ticking = expAt != null || S.limitedNextTry != null ? Math.floor(clock.now() / 1000) : "";
    const gate = [S.version(), S.status, S.pending, S.online, S.congested, S.limited, S.limitedNextTry, ticking, S.eds.board.play ? now : ""].join("|");
    if (!chromeDirty && !designDirty && !designStale && gate === gateKey) return;
    const dcNow = designChromeState(), designChrome = dcNow.visible ? "open" : "closed";
    if (shownDesignChrome !== designChrome) {
      shownDesignChrome = designChrome;
      document.body?.setAttribute?.("data-design-chrome", designChrome);
    }
    if (ui.sheet === "design" && !canDesignSheet()) {
      setSheet(null, { restore: false });
    }
    checkReview();
    if (chromeHeld) return;                                   // a press on the chrome: don't swap the button under it
    // Why: throttle mid-drag and incoming remote-op chrome rebuilds to CHROME_MS (250 ms), while
    // discrete local UI clicks (`chromeDirty && !S.gesture`) bypass throttling for instant feedback.
    if ((S.gesture || !(chromeDirty || designDirty || designStale)) && now - chromeAt < CHROME_MS) return;
    const env = envKey(), force = chromeDirty || env !== keys.env;
    const own = designDirty ? new Set(["designDock", "designInspector", ...(ui.sheet === "design" ? ["sheet"] : [])]) : null;
    chromeDirty = designDirty = designStale = false; gateKey = gate; chromeAt = now; keys.env = env;
    const held = pendingFocus ?? captureFocus(chromeRoots());
    pendingFocus = null;
    for (const [name, part] of Object.entries(parts)) {
      const k = part.key();
      if (!force && !own?.has(name) && k === keys[name]) continue;
      if (part.build() === false) { keys[name] = undefined; continue; }   // busy: try again later
      keys[name] = k; rebuilds[name]++;
    }
    restoreFocus(held);
    if (collab && isPhone()) {
      collab.setBottomInset(bottomOverlap(canvas.getBoundingClientRect(), [$("#sheet"), $("#dock")].map(el => el.getBoundingClientRect())));
    } else if (collab) {
      const rail = document.querySelector(".tool-rail");             // it lies over the canvas, and over a popover
      collab.setBottomInset(rail ? bottomOverlap(canvas.getBoundingClientRect(), [rail.getBoundingClientRect()], 0) : 0);
    }
  }

  // ── loop ──
  // Link liveness, page side (C-4). Back online, or back to the front after RESUME_PROBE_MS hidden: the link may have
  // died without a close (Wi-Fi switch, sleep, a NAT timeout) and nothing else would notice while the board is quiet,
  // so reconnect (the session handle's only lever; the hello's `since` keeps it a small catch-up). Both are jittered
  // (clock.random): a whole office's network coming back, or a whole all-hands switching back to the board at once,
  // must not arrive as one wave of hellos. The window follows the role (manager, p8-tidy): editors (presenters) are
  // few and need < 150 ms, so 0–2 s; annotators and viewers are the 100k, so 0–15 s (100k over 15 s is about 6.7k
  // hellos/s, versus 50k/s over 2 s). A role not known yet takes the wide window. The user's own click (Retry, the
  // pill) skips the jitter and cancels a probe still waiting. Gateway hello admission (engine) is the backstop.
  // The idle-link watchdog itself is sync.js's (J3, after engine's heartbeat E-1).
  // A tab coming back skips the reconnect when the room spoke within HEARD_MS (presence, here, emotes, records: any
  // room event): its link is alive, and on a busy all-hands that is every tab, so a mass return sends no hellos.
  const HEARD_MS = 10_000, PROBE_COALESCE_MS = 1000;
  let probeTimer = null, hiddenAt = null, heard = null, lastProbe = null;
  // A probe remembers two counts when armed and stands down at fire time if either moved: messages heard from the room
  // (S.onHeard: welcome, here, presence, … never a local action, p8-tidyv R2-L1), so the link is alive (H3); and hellos
  // the link sent (any reconnect: backoff, pill, Retry), so a hello is already out and waiting for its welcome
  // (R2-M2). Replacing either would send a second hello for one return, doubling a return wave.
  let heardN = 0;
  S.onHeard(() => { heard = { mono: clock.mono(), wall: clock.now() }; heardN++; });
  const since = t => Math.max(clock.mono() - t.mono, clock.now() - t.wall);
  const cancelProbe = () => { if (probeTimer != null) { clock.clear(probeTimer); probeTimer = null; } };
  // The user's own reconnect (Retry, the pill). One at a time (p8-tidyv L1): a second click while it is in flight does
  // nothing. In flight until the link's status next changes, or USER_RECONNECT_MS at most.
  const USER_RECONNECT_MS = 5000;
  let userReconnect = null;
  const endUserReconnect = () => { if (userReconnect != null) { clock.clear(userReconnect); userReconnect = null; } };
  S.onStatus(() => { endUserReconnect(); });
  function reconnectNow() {
    if (userReconnect != null) return;
    cancelProbe(); S.reconnect(); chromeDirty = true;
    userReconnect = clock.set(() => { userReconnect = null; }, USER_RECONNECT_MS);
  }
  const probe = () => {
    if (probeTimer != null) return;
    if (lastProbe && since(lastProbe) < PROBE_COALESCE_MS) return;
    const armed = heardN, armedHellos = S.connection.hellos;
    probeTimer = clock.set(() => {
      probeTimer = null;
      if (heardN !== armed) return;                        // heard since armed: the link is alive (H3)
      if (S.connection.hellos !== armedHellos) return;     // a hello went out since armed: wait for it (R2-M2)
      if (shouldProbe({ status: S.status, gesture: S.gesture })) {
        lastProbe = { mono: clock.mono(), wall: clock.now() };
        S.reconnect();
      }
    }, clock.random() * probeJitterMs(S.roleSeen ? S.effective : null));
  };
  addEventListener("online", () => { S.online = true; chromeDirty = true; probe(); });
  addEventListener("offline", () => { S.online = false; chromeDirty = true; });
  addEventListener("popstate", () => {
    if (!sheetHistory.popped()) return;
    if (!collab?.closeSheet() && ui.sheet) setSheet(null);
  });
  addEventListener("hashchange", () => {
    const next = parseDeepLink(globalThis.location);
    if (!next) return;
    if (S.status === "live" && S.eds.board.size.w && S.eds.board.size.h) {
      if (!applyDeepLink(next, { animate: true })) {
        toast(`Linked ${next.kind === "el" ? "element" : next.kind} not found`);
      }
    } else {
      pendingDeepLink = next;
    }
  });
  addEventListener("beforeunload", /** @param {BeforeUnloadEvent} e */ e => {
    if (S.pending > 0) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  addEventListener("pageshow", /** @param {PageTransitionEvent} e */ e => {
    if (!e?.persisted) return;
    hiddenAt = null;
    if (heard && since(heard) <= HEARD_MS) return;
    probe();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") { hiddenAt = { mono: clock.mono(), wall: clock.now() }; return; }
    const was = hiddenAt; hiddenAt = null;
    // Either clock: mono may not advance through a laptop's sleep on every platform; a false positive costs one reconnect.
    if (was && since(was) > RESUME_PROBE_MS && !(heard && since(heard) <= HEARD_MS)) probe();
  });
  matchMedia("(max-width: 640px)").addEventListener("change", () => { chromeDirty = true; });
  matchMedia("(max-width: 1023px)").addEventListener("change", () => { chromeDirty = true; });
  matchMedia("(min-width: 1024px) and (max-width: 1279px)").addEventListener("change", e => {
    if (!e.matches && ui.moreOpen) { ui.moreOpen = false; chromeDirty = true; }
  });
  setTheme(ui.theme);
  let savedMine = 0, fitted = false, templateChecked = false, mineUser = me.user;
  function saveMine() {
    const u = S.connection.lastUser;
    if (u != null && u !== mineUser) {
      // Another user on this tab: the session has forgotten the old user's notes (S.mine reads the room's user), so
      // start from what is stored under the new user's key; the old user's key is never written again.
      mineUser = u;
      try { const v = JSON.parse(get(mineKeyOf(u)) ?? "[]"); if (Array.isArray(v)) for (const id of v) if (typeof id === "string") S.mine.add(id); } catch {}
      savedMine = S.mine.size; return;
    }
    if (S.mine.size !== savedMine) { savedMine = S.mine.size; put(mineKeyOf(mineUser), JSON.stringify([...S.mine].slice(-5000))); }
  }
  // Auto-seed a pending template chosen from Home when a brand-new empty board first goes live (#25).
  function maybeSeedTemplate() {
    if (templateChecked || S.status !== "live") return false;
    templateChecked = true;
    if (!S.may() || S.role !== "presenter") return false;
    if (S.eds.board.doc.live().length !== 0) return false;
    const tplId = consumePendingTemplate(null, clock.now());
    if (!tplId || tplId === "blank") return false;
    const scene = buildTemplateScene(tplId);
    if (!scene || !Array.isArray(scene.elements) || !scene.elements.length) return false;
    const herdr = scene.appState?.herdr;
    if (herdr) {
      const patch = {};
      if (Array.isArray(herdr.layers) && herdr.layers.length) patch.layers = herdr.layers;
      if (Array.isArray(herdr.views)) patch.views = herdr.views;
      if (herdr.timeline) patch.timeline = herdr.timeline;
      if (Object.keys(patch).length) S.act("board", ed => ed.setAppState(patch), { settings: true });
    }
    let seeded = false;
    S.act("board", ed => {
      const ok = Boolean(ed.transact(tx => {
        for (const el of scene.elements) tx.add(el);
        return true;
      }, { history: false }));
      if (ok) { ed.fixLayer(); ed.select([]); seeded = true; }
    });
    if (!seeded) return false;
    const frames = listNamedFrames(S.eds.board.doc);
    if (frames.length) {
      jumpToFrame(frames[0].id, { animate: false });
      S.eds.board.flash = null;
    } else {
      S.fit({ animate: false });
    }
    fitted = true;
    const meta = getTemplate(tplId);
    toast(`Loaded template: ${meta?.title ?? tplId}`, 2400);
    chromeDirty = true;
    dirty = true;
    return true;
  }
  // First catch-up done: seed any pending template on an empty board, resolve any deep link, or fit everything once.
  function fitOnce() {
    if (S.status !== "live") return;
    if (!S.eds.board.size.w || !S.eds.board.size.h) return;
    if (maybeSeedTemplate()) return;
    if (pendingDeepLink) {
      const target = pendingDeepLink;
      const hasContent = S.eds.board.doc.live().length || S.eds.notes.doc.live().length || viewsOf(S.eds.board.doc).length;
      if (hasContent && !S.gesture) {
        pendingDeepLink = null;
        fitted = true;
        if (!applyDeepLink(target, { animate: true })) {
          toast(`Linked ${target.kind === "el" ? "element" : target.kind} not found`);
          S.fit({ animate: false });
        }
        return;
      }
    }
    if (fitted) return;
    const hasContent = S.eds.board.doc.live().length || S.eds.notes.doc.live().length;
    if (!hasContent) { fitted = true; return; }
    if (S.gesture) return;
    fitted = true;
    S.fit({ animate: false });
  }
  let lastFrameAt = clock.mono(), boardWritable = false;
  (function frame() {
    const nowAt = clock.mono(), dt = Math.max(0, Math.min(100, nowAt - lastFrameAt));
    lastFrameAt = nowAt;
    if (dt > 0) {
      if (S.eds.board.hasCameraMotion()) { S.eds.board.stepCamera(dt); S.eds.notes.view = { ...S.eds.board.view }; dirty = true; }
      else if (S.eds.notes.hasCameraMotion()) { S.eds.notes.stepCamera(dt); S.eds.board.view = { ...S.eds.notes.view }; dirty = true; }
    }
    const live = S.eds.board.needsTick() || S.eds.notes.needsTick();
    if (boardWritable !== S.canWriteStream("board")) { boardWritable = S.canWriteStream("board"); dirty = true; }
    if (!dirty && hoverDirty) dirty = hoverMoved();
    if (dirty || live || seen !== S.version()) { dirty = hoverDirty = false; draw(); seen = S.version(); }
    else if (linkHintDirty) syncLinkHint();
    collabTick();
    fitOnce();
    const f = S.takeFlash(); if (f) toast(f);
    chrome();
    saveMine();
    requestAnimationFrame(frame);
  })();

  function openAdminShare() {
    if (!admin) return null;
    cancelActiveSampler();
    dismissOverlays();
    const savedOpener = captureOpener();
    activeShare = mountShareDialog({
      root: $("#dialogs"),
      board,
      boardTitle: displayBoardTitle(),
      role: S.effective ?? me.role ?? "viewer",
      isAdmin: S.effective === "owner",
      admin,
      origin: globalThis.location?.origin ?? "",
      onClose: () => {
        activeShare = null;
        chromeDirty = true;
        const active = document.activeElement;
        if (!active || active === document.body || active.isConnected === false) restoreOpener(savedOpener, canvas);
      },
    });
    chromeDirty = true;
    return activeShare;
  }
  if (notice) toast(notice, 6000);
  return { S, ui, net, collab, port, setTheme, openDialog, openShare: openShareDialog, setPanel, startComment };
}
