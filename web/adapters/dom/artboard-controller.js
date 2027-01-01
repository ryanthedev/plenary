// @ts-check
/**
 * @module web/adapters/dom/artboard-controller
 * What is selected inside an artboard, and what the keyboard and the clipboard do to it: the primary node and its
 * siblings, drilling in and out, copy, cut and paste, arrow-key nudges, node shortcuts and the inline text draft.
 * The page wires the listeners and paints. Nothing here waits on a timer: a nudge joins the save in flight, so there is
 * no clock to inject.
 */

import { artboardOf } from "../../../packages/core/artboard.js";
import { drill, parentNodeId, toggleFlex } from "./artboard-direct.js";
import {
  AST_MIME, copyNodes, deleteNodes, detachNodeInstance, duplicateNodes, editText, makeComponent, nudgeNodes, parseClip, pasteNodes, pasteTarget,
  replayShifts, shiftNodes, wrapNodes,
} from "./artboard-edit.js";
import { isArtboardNodeLocked } from "./design-inspector.js";

/**
 * @param {{
 *   session: any,
 *   artboards: Pick<ReturnType<typeof import("./artboard-overlay.js").createArtboardOverlay>, "lookup" | "nodeRectOf">,
 *   getAst: (artboardId: string) => any,
 *   getAstHash: (artboardId: string) => string | null,
 *   writeAst: (source: any, transform: (base: any, peer: string) => any) => Promise<any>,
 *   canEditNode: () => boolean,
 *   ink: HTMLTextAreaElement,
 *   syncText: () => void,
 *   changed: () => void,
 *   repaint: () => void,
 *   toast: (msg: string, ms?: number) => void,
 * }} deps  `ink`: the text field a draft is typed in, placed by `syncText`. `changed` repaints the canvas and the
 *   chrome, `repaint` the canvas alone. `writeAst` hands a text it could not save back to `recoverDraft`.
 */
export function createArtboardController({ session, artboards, getAst, getAstHash, writeAst, canEditNode, ink, syncText, changed, repaint, toast }) {
  let nodeSelection = null, draft = null, saving = false;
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
    const hash=getAstHash(el.id), ast=getAst(el.id), node=ast?.nodes[nodeId];
    return node ? { el, ast, hash, rows:[], row:{ nodeId, parentId:node.parentId ?? null, type:node.type, rect:{x:0,y:0,width:el.width,height:el.height}, isText:node.type==="text" } } : null;
  }
  /**
   * A click on `hit`'s node: select what it drills to from `current`, and edit its text on a double click.
   * @param {any} hit @param {string | undefined} current @param {{ double: boolean, deep: boolean }} how
   */
  function drillTo(hit,current,{double,deep}) {
    const id=drill(hit.ast,hit.row.nodeId,current,double,deep);
    selectNode(id?artboards.lookup(hit.el.id,id) ?? null:null);
    if (double && id===hit.row.nodeId && hit.row.isText && canEditNode()) startDraft(hit);
  }
  /** Select one node, or none, without its siblings. @param {any} next */
  function selectNode(next) { nodeExtras=null; nodeSelection=next; }
  /** Follow the selected node through a new layout or a remote edit; one that is gone is no longer selected. */
  function refreshSelection() {
    if (!nodeSelection) return;
    const updated=artboards.lookup(nodeSelection.el.id,nodeSelection.row.nodeId);
    if (updated!==undefined && (updated?.hash!==nodeSelection.hash || updated?.row!==nodeSelection.row)) nodeSelection=updated;
  }
  /** Shift+click: add a sibling of the primary to the selection, or take it out. @param {any} hit */
  function toggleNode(hit) {
    const primary=nodeSelection.row.nodeId, id=drill(hit.ast,hit.row.nodeId,primary,false,false);
    if (!id) return;                                           // not a sibling: nothing it could join
    const extras=extraNodeIds();
    if (id===primary) {
      if (!extras.length) return;
      nodeSelection=artboards.lookup(hit.el.id,extras[0]) ?? unmeasured(hit.el,extras[0]);
      nodeExtras=nodeSelection && { el:hit.el.id, primary:extras[0], ids:extras.slice(1) };
    } else nodeExtras={ el:hit.el.id, primary, ids:extras.includes(id)?extras.filter(x=>x!==id):[...extras,id] };
    changed();
  }
  /**
   * Save one edit of artboard nodes. `select`: afterwards select the nodes it added. `grew`: see the writer's `Source`.
   * @param {(base: any, peer: string) => any} transform
   * @param {{ hit?: any, ids?: string[], select?: boolean, grew?: () => boolean }} [o]
   */
  function applyNodes(transform,{hit=nodeSelection,ids=selectedNodeIds(),select=false,grew}={}) {
    if (!canEditNode()) return Promise.resolve();
    const {el,ast,hash,row}=hit;
    let added=[];
    return writeAst({id:el.id,base:ast,hash,nodeId:row.nodeId,nodeIds:ids,grew},(base,peer)=>{
      const next=transform(base,peer), fresh=id=>!Object.hasOwn(base.nodes,id);
      if (select) added=Object.values(next.nodes).filter(n=>fresh(n.id) && !fresh(n.parentId)).map(n=>n.id);
      return next;
    }).then(()=>{
      const same=nodeSelection?.el.id===el.id ? nodeSelection.row.nodeId===row.nodeId : !nodeSelection && session.eds.board.sel.has(el.id);
      if (added.length && same) {
        nodeSelection=unmeasured(el,added[0]);
        nodeExtras={ el:el.id, primary:added[0], ids:added.slice(1) };
      }
      changed();
    },error=>{ session.eds.board.flash=error.message; repaint(); });   // the writer's recover has said why
  }
  const wrapSelected=auto=>{
    const rects=nodeRects(nodeSelection.el.id), ids=selectedNodeIds();
    return applyNodes((d,p)=>wrapNodes(d,ids,{auto,rects},p),{select:true});
  };
  const duplicateSelected=()=>{ const ids=selectedNodeIds(); return applyNodes((d,p)=>duplicateNodes(d,ids,p),{select:true}); };
  const deleteSelected=()=>{ const ids=selectedNodeIds(); return applyNodes((d,p)=>deleteNodes(d,ids,p)); };
  const shiftSelected=step=>{ const ids=selectedNodeIds(); return applyNodes((d,p)=>shiftNodes(d,ids,step,p)); };
  const canMakeComponent=()=>canEditNode() && innerSelected() && !extraNodeIds().length && nodeSelection.ast.nodes[nodeSelection.row.nodeId]?.type!=="instance"
    && session.eds.board.doc.editable(nodeSelection.el) && !isArtboardNodeLocked(nodeSelection.ast,nodeSelection.row.nodeId);
  function makeComponentSelected() {
    if (!nodeSelection) { toast("Select a layer inside an artboard first"); return; }
    const {ast,row}=nodeSelection, node=ast.nodes[row.nodeId];
    if (extraNodeIds().length) { toast("Select one layer to make a component"); return; }
    if (node.type==="instance") { toast("This is already a component instance"); return; }
    return applyNodes((d,p)=>makeComponent(d,node.id,node.name || node.type,p));
  }
  const detachSelected=()=>{ const id=nodeSelection.row.nodeId; return applyNodes((d,p)=>detachNodeInstance(d,id,p)); };
  const selectCanvasElement = elId => {
    nodeSelection = null;
    const B = session.eds.board;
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
    session.active = "board";
    B.select([elId]);
    changed();
  };
  const selectCanvasArtboardNode = (artboardId, nodeId) => {
    const B = session.eds.board;
    const el = B.doc.get(artboardId);
    if (!el || el.isDeleted) return;
    session.active = "board";
    nodeExtras = null;
    B.select([artboardId]);
    const looked = artboards.lookup(artboardId, nodeId);
    if (looked) {
      nodeSelection = looked;
    } else {
      nodeSelection = unmeasured(el, nodeId) ?? nodeSelection;
    }
    changed();
  };
  function parentSelection() {
    const {ast,row,el}=nodeSelection;
    const parent=parentNodeId(ast,row.nodeId);
    nodeSelection=parent?artboards.lookup(el.id,parent) ?? null:null;
    changed();
  }
  // Arrow keys repeat faster than a save: presses made until it is committed join it, as one edit and one undo step.
  /** @type {{ key: string, dx: number, dy: number, steps: number[] } | null} */
  let nudging=null;
  const nudgeKey=()=>nodeSelection.el.id+"|"+selectedNodeIds().join("|");
  function nudgeSelected(dx,dy) {
    const ids=selectedNodeIds(), key=nudgeKey(), step=Math.sign(dx+dy);
    repaint();
    if (nudging?.key===key) { nudging.dx+=dx; nudging.dy+=dy; nudging.steps.push(step); return; }
    const move=nudging={key,dx,dy,steps:[step]}, rects=nodeRects(nodeSelection.el.id);
    let used=0;                                                // presses the last transform took along
    const grew=()=>used!==move.steps.length;
    applyNodes((d,p)=>{
      used=move.steps.length;
      const flow=ids.filter(id=>d.nodes[id]?.layout?.position!=="absolute");
      const moved=move.dx || move.dy ? nudgeNodes(d,ids,move.dx,move.dy,rects,p) : d;
      return replayShifts(moved,flow,move.steps,p);
    },{grew}).finally(()=>{ if (nudging===move) nudging=null; repaint(); });
  }
  /** Where a selected absolute node will be once the nudge being saved lands; undefined when it isn't moving. @param {string} nodeId */
  function nudgedRect(nodeId) {
    if (!nudging || !nodeSelection || nudging.key!==nudgeKey() || nodeSelection.ast.nodes[nodeId]?.layout?.position!=="absolute") return undefined;
    const rect=artboards.nodeRectOf("board",nodeSelection.el.id,nodeId);
    return rect ? {...rect,x:rect.x+nudging.dx,y:rect.y+nudging.dy} : undefined;
  }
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
    if (run && canEditNode() && !session.gesture) run();
    return Boolean(run);
  }
  // Shift+A on one layout container turns its layout on and off; anything else gets wrapped in one.
  function autoLayoutSelected() {
    const id=nodeSelection.row.nodeId;
    if (!extraNodeIds().length && ["box","grid","button","badge","table"].includes(nodeSelection.ast.nodes[id].type)) return applyNodes((d,p)=>toggleFlex(d,id,p));
    return wrapSelected(true);
  }

  /** Put the selected artboard nodes on the clipboard. @returns {boolean} false: none is selected */
  function copySelectedNodes(e) {
    if (!innerSelected() || draft || session.textEditor()) return false;
    const { json, text } = copyNodes(nodeSelection.ast, selectedNodeIds(), nodeSelection.el.id);
    e.clipboardData.setData(AST_MIME, json);
    e.clipboardData.setData("text/plain", text);
    e.preventDefault();
    return true;
  }
  /** Paste artboard nodes into the selected node or artboard. @returns {boolean} false: the clipboard has none, or there is no artboard to take them */
  function pasteClipNodes(e) {
    const json = e.clipboardData?.getData(AST_MIME), B = session.eds.board;
    const only = B.sel.size === 1 ? B.selected()[0] : null;
    const el = nodeSelection?.el ?? (artboardOf(only) ? only : null);
    if (!json || !el || !canEditNode()) return false;
    const hit = nodeSelection ?? unmeasured(el, getAst(el.id)?.rootId);
    if (!hit) { toast("This artboard is still loading. Try again."); return true; }
    try {
      const clip = parseClip(json), selected = hit.row.nodeId, roots = clip.source === el.id ? clip.roots : [];
      applyNodes((d, p) => { const { parent, index } = pasteTarget(d, selected, roots); return pasteNodes(d, clip, parent, index, p); }, { hit, ids: [selected], select: true });
    } catch (error) { toast("Could not paste. " + error.message); }
    return true;
  }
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
      repaint();
    } catch (error) {
      session.eds.board.flash=error.message;
    } finally {
      saving = ink.readOnly = false;
    }
    syncText();
  }
  function startDraft(hit) {
    const nodeId = hit.row.nodeId, node = hit.ast.nodes[nodeId];
    if (node?.type !== "text") { toast("Text inside a component instance cannot be edited here"); return; }
    if (!canEditNode() || node.provenance?.lockedByUser || !session.eds.board.doc.editable(hit.el)) { toast("This artboard is locked"); return; }
    draft = { id:hit.el.id, nodeId, hash:hit.hash, base:hit.ast, text:node.text ?? "", rect:hit.row.rect };
    ink.value = draft.text;
    syncText();
    ink.focus();
    ink.select();
  }

  return {
    /** The primary selected node, as the overlay last laid it out; null when none is. */
    get selection() { return nodeSelection; },
    /** Replace the primary. Its siblings stay with it: they count again only if the same node is selected again. */
    setSelection: (/** @type {any} */ next) => { nodeSelection = next; },
    /** The text being typed into a node, or null. */
    get draft() { return draft; },
    selectNode, refreshSelection, drillTo, toggleNode, parentSelection, selectCanvasElement, selectCanvasArtboardNode,
    extraNodeIds, selectedNodeIds, innerSelected,
    applyNodes, wrapSelected, duplicateSelected, deleteSelected, shiftSelected, detachSelected, makeComponentSelected, canMakeComponent,
    nodeKey, nudgedRect, copySelectedNodes, pasteClipNodes,
    saveDraft, recoverDraft,
  };
}
