// @ts-check
// Mermaid flowchart → editable board elements, laid out in layers.
//
// Supported (the flowchart subset people and agents actually write):
//   graph|flowchart TD|TB|BT|LR|RL
//   nodes   A  A[box]  A(round)  A([stadium])  A[[sub]]  A[(db)]  A((circle))  A{diamond}  A{{hex}}  A>flag]
//   edges   -->  ---  -.->  -.-  ==>  ===  with labels: -->|text|  or  -- text -->  ; chains A --> B --> C ; A & B --> C
//   subgraph id [title] ... end   (drawn as a frame around its nodes)
//   %% comments; classDef/class/style/click/linkStyle lines are ignored.
// Pure: no Herdr, DOM or Node imports.

import { makeElement, textSize } from "./model.js";
import { edgePoint } from "./geometry.js";
import { elbowRoute } from "./elbow.js";
import { overlaps } from "./lint.js";
import { labelHostHeight, labelHostWidth, wrapLines, textWidth } from "./text.js";

const SHAPES = [
  // [open, close, element type], longest openers first so "((" wins over "(".
  ["([", "])", "rectangle"], ["[[", "]]", "rectangle"], ["[(", ")]", "rectangle"], ["((", "))", "ellipse"],
  ["{{", "}}", "diamond"], ["[", "]", "rectangle"], ["(", ")", "rectangle"], ["{", "}", "diamond"], [">", "]", "rectangle"],
];

const ARROW = /^(<?)(-->|---|-\.->|-\.-|==>|===|--x|--o)(?:\|([^|]*)\|)?/;
const TEXT_ARROW = /^(--|==|-\.)\s*([^-=.>][^>]*?)\s*(-->|==>|\.->|---|===|-\.-)/;

export function isMermaid(text) { return /^\s*(%%[^\n]*\n\s*)*(graph|flowchart)\b/i.test(String(text ?? "")); }

// Parse into { dir, nodes: Map id → {id, label, type, rounded}, edges: [{from, to, label, style, head}], groups: [{id, title, nodes}] }.
export function parseMermaid(src) {
  const lines = String(src).replace(/\r/g, "").split(/\n|;/).map(l => l.replace(/%%.*$/, "").trim()).filter(Boolean);
  const head = lines.shift() ?? "";
  const m = /^(graph|flowchart)\s*(TD|TB|BT|LR|RL)?/i.exec(head);
  if (!m) throw new Error("not a Mermaid flowchart (expected `graph TD` or `flowchart LR` first)");
  const dir = (m[2] ?? "TD").toUpperCase().replace("TB", "TD");
  const nodes = new Map(), edges = [], groups = [], stack = [];

  const node = (id, label, type, rounded) => {
    let n = nodes.get(id);
    if (!n) { n = { id, label: id, type: "rectangle", rounded: false }; nodes.set(id, n); }
    if (label != null) { n.label = label; n.type = type; n.rounded = rounded; }
    for (const g of stack) if (!g.nodes.includes(id)) g.nodes.push(id);
    return n;
  };

  // Read one node reference at the start of s: returns [id, rest] (and registers it).
  const readNode = s => {
    const idm = /^([\p{L}\p{N}_]+)/u.exec(s);   // letters, digits, _ (no "-": `A-->B` must split)
    if (!idm) throw new Error(`can't read a node at: ${s.slice(0, 30)}`);
    const id = idm[1]; let rest = s.slice(id.length);
    for (const [open, close, type] of SHAPES) {
      if (!rest.startsWith(open)) continue;
      const end = rest.indexOf(close, open.length);
      if (end < 0) continue;
      let label = rest.slice(open.length, end).trim().replace(/^"(.*)"$/s, "$1");
      label = label.replace(/<br\s*\/?>/gi, "\n").replace(/\\n/g, "\n");
      node(id, label, type, open === "(" || open === "([");
      return [id, rest.slice(end + close.length).trim()];
    }
    node(id);
    return [id, rest.trim()];
  };
  const readGroup = s => {   // A & B & C
    const ids = []; let rest = s;
    for (;;) { const [id, r] = readNode(rest); ids.push(id); rest = r; if (!rest.startsWith("&")) return [ids, rest]; rest = rest.slice(1).trim(); }
  };

  for (const line of lines) {
    if (/^(classDef|class|style|click|linkStyle|direction)\b/.test(line)) continue;
    const sg = /^subgraph\s+([^\s[]+)\s*(?:\[(.*)\])?\s*(.*)$/.exec(line);
    if (sg) { const g = { id: sg[1], title: (sg[2] ?? sg[3] ?? sg[1]).trim() || sg[1], nodes: [] }; groups.push(g); stack.push(g); continue; }
    if (line === "end") { stack.pop(); continue; }
    let [from, rest] = readGroup(line);
    while (rest) {
      let style = "solid", head = true, label = null, a;
      if ((a = ARROW.exec(rest))) {
        const op = a[2]; label = a[3]?.trim() || null;
        if (op.includes(".")) style = "dashed";
        if (op.startsWith("==")) style = "thick";
        head = op.endsWith(">") || op.endsWith("x") || op.endsWith("o");
        rest = rest.slice(a[0].length).trim();
      } else if ((a = TEXT_ARROW.exec(rest))) {
        label = a[2].trim();
        if (a[1] === "-.") style = "dashed"; if (a[1] === "==") style = "thick";
        head = a[3].endsWith(">");
        rest = rest.slice(a[0].length).trim();
      } else break;
      const [to, r] = readGroup(rest); rest = r;
      for (const f of from) for (const t of to) edges.push({ from: f, to: t, label, style, head });
      from = to;
    }
  }
  return { dir, nodes, edges, groups };
}

// ── layout: layered (longest-path ranks, barycenter ordering) ───────────────
//
// Ranks are doubled: nodes sit on even ranks, and every edge passes through one placeholder
// ("lane") per odd and skipped rank. A lane is as big as the edge's label where the label goes,
// and a thin strip elsewhere, so ordering and spacing keep labels off nodes and off each other,
// edges that skip ranks go around the nodes in between, and A→B / B→A get a lane each.

const GAP_RANK = 45, GAP_NODE = 50, GAP_LANE = 16, LANE = 16, PAD_FRAME = 30, TITLE = 24, EDGE_FS = 16;
const MIN_W = { rectangle: 120, diamond: 140, ellipse: 150 }, MIN_H = { rectangle: 60, diamond: 90, ellipse: 75 };
export const LANE_PREFIX = "\u0000lane:";

// A node's box: the old look (wrapped near 180px, 120..240 wide), never too small for its label:
// its longest word fits whole (labelHostWidth), and its wrapped lines fit inside (labelHostHeight).
function nodeSize(n) {
  const label = { text: n.label, fontSize: 20, fontFamily: 2, lineHeight: 1.25 }, type = n.type;
  const textW = Math.max(...wrapLines(n.label, 180, 20, 2).map(l => textWidth(l, 20, 2)));
  let w = Math.max(120, Math.min(240, textW + 40));
  if (type === "diamond") w = Math.max(w * 1.5, 140); else if (type === "ellipse") w *= 1.25;
  w = Math.max(w, MIN_W[type] ?? 120, labelHostWidth(label, type));
  const h = Math.max(MIN_H[type] ?? 60, labelHostHeight(label, { type, width: w }) + (type === "rectangle" ? 12 : 0));
  return { w, h };
}
const edgeLabelSize = text => { const s = textSize(text, EDGE_FS, 1.25, 2); return { w: s.w + 12, h: s.h + 8 }; };

const GROUP_PREFIX = "\u0000grp:";

/**
 * Lay out one flat level of items (real nodes or child-subgraph super-nodes).
 * @param {string[]} ids
 * @param {Map<string, { w: number, h: number }>} baseSizes
 * @param {Array<{ from: string, to: string, label?: string | null, edgeIdx: number }>} edges
 * @param {string} dir
 */
function layoutLevel(ids, baseSizes, edges, dir) {
  /** @type {Map<string, { x: number, y: number, w: number, h: number }>} */
  const place = new Map();
  /** @type {Map<number, Array<{ x: number, y: number, w: number, h: number }>>} */
  const lanesByEdge = new Map();
  /** @type {Map<string, number>} */
  const rank = new Map();

  if (!ids.length) {
    return { place, lanesByEdge, rank, bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 } };
  }

  // Pack 4+ completely unconnected items into a compact grid so unconnected subgraphs
  // or nodes don't stretch into a single giant strip.
  if (!edges.length && ids.length >= 4) {
    const cols = Math.ceil(Math.sqrt(ids.length));
    let y = 0;
    for (let r = 0; r < ids.length; r += cols) {
      const row = ids.slice(r, r + cols);
      const rowH = Math.max(...row.map(id => baseSizes.get(id).h));
      let x = 0;
      for (let c = 0; c < row.length; c++) {
        const id = row[c], s = baseSizes.get(id);
        place.set(id, { x, y: y + (rowH - s.h) / 2, w: s.w, h: s.h });
        rank.set(id, (r / cols) * 2);
        x += s.w + GAP_NODE;
      }
      y += rowH + GAP_RANK;
    }
    const boxes = ids.map(id => place.get(id));
    return {
      place,
      lanesByEdge,
      rank,
      bounds: {
        minX: Math.min(...boxes.map(b => b.x)),
        minY: Math.min(...boxes.map(b => b.y)),
        maxX: Math.max(...boxes.map(b => b.x + b.w)),
        maxY: Math.max(...boxes.map(b => b.y + b.h)),
      },
    };
  }

  const out = new Map(ids.map(id => [id, []])), inn = new Map(ids.map(id => [id, []]));
  // Break cycles: drop edges that go back to a node on the DFS stack.
  const state = new Map(), forward = [];
  const dfs = id => {
    state.set(id, 1);
    for (const e of edges.filter(e => e.from === id)) {
      if (state.get(e.to) === 1) continue;           // back edge: ignore for ranking
      forward.push(e);
      if (!state.get(e.to)) dfs(e.to);
    }
    state.set(id, 2);
  };
  for (const id of ids) if (!state.get(id)) dfs(id);
  for (const e of forward) { out.get(e.from).push(e.to); inn.get(e.to).push(e.from); }
  // Longest-path rank (doubled: nodes on even ranks).
  const visit = id => {
    if (rank.has(id)) return rank.get(id);
    rank.set(id, 0);
    const r = inn.get(id).length ? Math.max(...inn.get(id).map(p => visit(p) + 2)) : 0;
    rank.set(id, r); return r;
  };
  ids.forEach(visit);
  const horizontal = dir === "LR" || dir === "RL";
  /** @type {Map<string, { w: number, h: number, lane?: boolean, label?: boolean }>} */
  const size = new Map(ids.map(id => [id, { ...baseSizes.get(id) }]));
  // Lanes: each edge (either way round) gets one per rank strictly between its ends; its label
  // rides the middle one. Ordering runs on the chains, so up/down neighbours are lanes too.
  const up = new Map(ids.map(id => [id, []])), down = new Map(ids.map(id => [id, []]));
  const laneChains = edges.map(e => {
    const a = rank.get(e.from), b = rank.get(e.to);
    if (e.from === e.to || a === undefined || b === undefined) return { edgeIdx: e.edgeIdx, ids: [] };
    const [lo, hi] = a <= b ? [e.from, e.to] : [e.to, e.from], r0 = rank.get(lo), r1 = rank.get(hi);
    const chain = [lo], mid = r0 + Math.floor((r1 - r0) / 2);   // the middle rank: the label sits halfway along
    for (let r = r0 + 1; r < r1; r++) {
      const id = `${LANE_PREFIX}${e.edgeIdx}:${r}`, ls = r === mid && e.label ? edgeLabelSize(e.label) : null;
      rank.set(id, r); up.set(id, []); down.set(id, []);
      size.set(id, ls ? { w: ls.w, h: ls.h, label: true } : { w: LANE, h: LANE, lane: true });
      chain.push(id);
    }
    chain.push(hi);
    for (let k = 1; k < chain.length; k++) { down.get(chain[k - 1]).push(chain[k]); up.get(chain[k]).push(chain[k - 1]); }
    // The route bends only at lanes beside nodes (even ranks) and at the label's lane; an edge
    // with neither keeps its one lane (it parts A→B from B→A; dropped later if it's on the line).
    let inner = chain.slice(1, -1).filter(id => rank.get(id) % 2 === 0 || size.get(id).label);
    if (!inner.length) inner = chain.slice(1, -1);
    return { edgeIdx: e.edgeIdx, ids: a <= b ? inner : inner.reverse() };   // in the edge's own direction
  });
  const all = [...rank.keys()], layers = [];
  for (const id of all) (layers[rank.get(id)] ??= []).push(id);
  for (let r = 0; r < layers.length; r++) layers[r] ??= [];
  // Barycenter passes to reduce crossings.
  const pos = new Map();
  const order = (layer, by) => {
    layer.sort((a, b) => by(a) - by(b));
    layer.forEach((id, i) => pos.set(id, i));
  };
  layers.forEach(l => order(l, id => l.indexOf(id)));
  for (let pass = 0; pass < 8; pass++) {
    const goingDown = pass % 2 === 0;
    const seq = goingDown ? layers.slice(1) : layers.slice(0, -1).reverse();
    for (const layer of seq) {
      const bc = id => { const ns = goingDown ? up.get(id) : down.get(id); return ns.length ? ns.reduce((s, x) => s + pos.get(x), 0) / ns.length : pos.get(id); };
      const b = new Map(layer.map(id => [id, bc(id)]));
      order(layer, id => b.get(id));
    }
  }
  // Coordinates: ranks along the flow, items centered across it.
  const along = id => (horizontal ? size.get(id).w : size.get(id).h), across = id => (horizontal ? size.get(id).h : size.get(id).w);
  const gapAcross = (a, b) => (size.get(a).lane || size.get(b).lane || size.get(a).label || size.get(b).label ? GAP_LANE : GAP_NODE);
  const rankDepth = layers.map(l => Math.max(0, ...l.map(along)));
  // Across: start packed and centered, then sweep: each item moves toward the average of its
  // neighbours in the rank before (going down) or after (going up), as far as the items beside
  // it allow. Chains line up, so long edges run straight past the nodes they skip.
  const cx = new Map();
  const sep = (a, b) => across(a) / 2 + gapAcross(a, b) + across(b) / 2;
  const rankWidth = layers.map(l => l.reduce((s, id, i) => s + across(id) + (i ? gapAcross(l[i - 1], id) : 0), 0));
  const widest = Math.max(...rankWidth);
  layers.forEach((l, r) => { let c = (widest - rankWidth[r]) / 2; l.forEach((id, i) => { if (i) c += gapAcross(l[i - 1], id); cx.set(id, c + across(id) / 2); c += across(id); }); });
  for (let pass = 0; pass < 12; pass++) {
    const goingDown = pass % 2 === 0, seq = goingDown ? layers.slice(1) : layers.slice(0, -1).reverse();
    for (const l of seq) {
      const want = l.map(id => { const ns = (goingDown ? up : down).get(id); return ns.length ? ns.reduce((s, x) => s + cx.get(x), 0) / ns.length : cx.get(id); });
      const fwd = [], bwd = [];
      l.forEach((id, i) => { fwd[i] = i ? Math.max(want[i], fwd[i - 1] + sep(l[i - 1], id)) : want[i]; });
      for (let i = l.length - 1; i >= 0; i--) bwd[i] = i < l.length - 1 ? Math.min(want[i], bwd[i + 1] - sep(l[i], l[i + 1])) : want[i];
      l.forEach((id, i) => cx.set(id, (fwd[i] + bwd[i]) / 2));
      l.forEach((id, i) => { if (i) cx.set(id, Math.max(cx.get(id), cx.get(l[i - 1]) + sep(l[i - 1], id))); });
    }
  }
  const lo = Math.min(...[...cx].map(([id, c]) => c - across(id) / 2));
  let a = 0;
  layers.forEach((layer, r) => {
    for (const id of layer) {
      const s = size.get(id), mid = a + rankDepth[r] / 2, c = cx.get(id) - lo - across(id) / 2;
      const x = horizontal ? mid - s.w / 2 : c, y = horizontal ? c : mid - s.h / 2;
      place.set(id, { x, y, w: s.w, h: s.h });
    }
    a += rankDepth[r] + (r < layers.length - 1 ? GAP_RANK : 0);
  });
  // Flip for bottom-up / right-to-left.
  if (dir === "BT" || dir === "RL") {
    const total = a;
    for (const p of place.values()) { if (dir === "BT") p.y = total - p.y - p.h; else p.x = total - p.x - p.w; }
  }
  for (const lc of laneChains) {
    lanesByEdge.set(lc.edgeIdx, lc.ids.map(id => place.get(id)));
  }
  const boxes = ids.map(id => place.get(id));
  return {
    place,
    lanesByEdge,
    rank,
    bounds: {
      minX: Math.min(...boxes.map(b => b.x)),
      minY: Math.min(...boxes.map(b => b.y)),
      maxX: Math.max(...boxes.map(b => b.x + b.w)),
      maxY: Math.max(...boxes.map(b => b.y + b.h)),
    },
  };
}

/**
 * Build the nesting hierarchy for groups: parent index (-1 for root), child indices, and node ownership.
 * @param {Array<{ id: string, title: string, nodes: string[] }>} groups
 * @param {Map<string, any>} nodeMap
 */
function buildGroupTree(groups, nodeMap) {
  /** @type {Array<{ idx: number, nodes: string[], set: Set<string> }>} */
  const active = [];
  for (let i = 0; i < groups.length; i++) {
    const valid = [...new Set(groups[i].nodes.filter(id => nodeMap.has(id)))];
    if (valid.length) active.push({ idx: i, nodes: valid, set: new Set(valid) });
  }
  /** @type {Map<number, number>} */
  const parentOf = new Map();
  /** @type {Map<number, number[]>} */
  const childrenOf = new Map([[-1, []]]);
  for (const a of active) childrenOf.set(a.idx, []);

  for (const a of active) {
    let bestParent = -1, bestSize = Infinity;
    for (const b of active) {
      if (b.idx === a.idx) continue;
      if (b.set.size < a.set.size) continue;
      if (b.set.size === a.set.size && b.idx > a.idx) continue;
      let containsAll = true;
      for (const n of a.set) if (!b.set.has(n)) { containsAll = false; break; }
      if (!containsAll) continue;
      if (b.set.size < bestSize || (b.set.size === bestSize && b.idx > bestParent)) {
        bestSize = b.set.size;
        bestParent = b.idx;
      }
    }
    parentOf.set(a.idx, bestParent);
    childrenOf.get(bestParent).push(a.idx);
  }

  /** @type {Map<string, number>} */
  const ownerOf = new Map();
  for (const id of nodeMap.keys()) {
    let bestGrp = -1, bestSize = Infinity;
    for (const a of active) {
      if (!a.set.has(id)) continue;
      if (a.set.size < bestSize) { bestSize = a.set.size; bestGrp = a.idx; }
    }
    ownerOf.set(id, bestGrp);
  }

  return { active, parentOf, childrenOf, ownerOf };
}

export function layoutGraph(g) {
  const ids = [...g.nodes.keys()];
  const nodeIndex = new Map(ids.map((id, i) => [id, i]));
  const baseNodeSizes = new Map(ids.map(id => [id, nodeSize(g.nodes.get(id))]));
  const groups = g.groups ?? [];
  const { active, parentOf, childrenOf, ownerOf } = buildGroupTree(groups, g.nodes);

  // Fast path: no non-empty subgraphs — single flat layered layout.
  if (!active.length) {
    const flatEdges = g.edges.map((e, i) => ({ from: e.from, to: e.to, label: e.label, edgeIdx: i }));
    const res = layoutLevel(ids, baseNodeSizes, flatEdges, g.dir);
    /** @type {Map<string, any> & { lanes?: any[][], all?: Map<string, any>, ranks?: Map<string, number>, edgeSpans?: number[] }} */
    const nodes = new Map(ids.map(id => [id, res.place.get(id)]));
    nodes.lanes = g.edges.map((_, i) => res.lanesByEdge.get(i) ?? []);
    nodes.all = res.place;
    nodes.ranks = res.rank;
    nodes.edgeSpans = g.edges.map(e => Math.abs((res.rank.get(e.to) ?? 0) - (res.rank.get(e.from) ?? 0)));
    return nodes;
  }

  // Ancestor path from root (-1) down to each real node: [topItem, ..., id].
  const pathOf = id => {
    const chain = [id];
    let cur = ownerOf.get(id) ?? -1;
    while (cur !== -1) {
      chain.push(`${GROUP_PREFIX}${cur}`);
      cur = parentOf.get(cur) ?? -1;
    }
    return chain.reverse();
  };

  // Partition each edge to the lowest common ancestor group of its endpoints.
  /** @type {Map<number, Array<{ from: string, to: string, label?: string | null, edgeIdx: number }>>} */
  const edgesByGroup = new Map([[-1, []]]);
  for (const a of active) edgesByGroup.set(a.idx, []);

  for (let i = 0; i < g.edges.length; i++) {
    const e = g.edges[i];
    if (e.from === e.to || !g.nodes.has(e.from) || !g.nodes.has(e.to)) continue;
    const pf = pathOf(e.from), pt = pathOf(e.to);
    let k = 0;
    while (k < pf.length - 1 && k < pt.length - 1 && pf[k] === pt[k]) k++;
    const lca = k === 0 ? -1 : parseInt(pf[k - 1].slice(GROUP_PREFIX.length), 10);
    edgesByGroup.get(lca).push({ from: pf[k], to: pt[k], label: e.label, edgeIdx: i });
  }

  // First-appearance order for groups so sibling ordering matches source order.
  const groupOrder = new Map(active.map(a => [a.idx, Math.min(...a.nodes.map(id => nodeIndex.get(id) ?? 0))]));

  /** @type {number[]} */
  const edgeSpans = g.edges.map(() => 0);

  /**
   * Recursively lay out a group (or -1 for root) bottom-up.
   * @param {number} grpIdx
   */
  const solve = grpIdx => {
    /** @type {Map<number, ReturnType<typeof solve>>} */
    const childResults = new Map();
    /** @type {Array<{ key: string, order: number, childGrp: number | null }>} */
    const items = [];
    for (const cg of childrenOf.get(grpIdx) ?? []) {
      const cr = solve(cg);
      if (cr.empty) continue;
      childResults.set(cg, cr);
      items.push({ key: `${GROUP_PREFIX}${cg}`, order: groupOrder.get(cg) ?? 0, childGrp: cg });
    }
    for (const id of ids) {
      if ((ownerOf.get(id) ?? -1) === grpIdx) {
        items.push({ key: id, order: nodeIndex.get(id) ?? 0, childGrp: null });
      }
    }
    if (!items.length) {
      return {
        empty: true,
        nodes: new Map(),
        lanes: new Map(),
        ranks: new Map(),
        innerBounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
        outerW: 0,
        outerH: 0,
      };
    }

    items.sort((a, b) => a.order - b.order);
    const itemIds = items.map(it => it.key);
    /** @type {Map<string, { w: number, h: number }>} */
    const itemSizes = new Map();
    for (const it of items) {
      if (it.childGrp !== null) {
        const cr = childResults.get(it.childGrp);
        itemSizes.set(it.key, { w: cr.outerW, h: cr.outerH });
      } else {
        itemSizes.set(it.key, baseNodeSizes.get(it.key));
      }
    }

    const levelEdges = edgesByGroup.get(grpIdx) ?? [];
    const res = layoutLevel(itemIds, itemSizes, levelEdges, g.dir);
    for (const e of levelEdges) {
      edgeSpans[e.edgeIdx] = Math.abs((res.rank.get(e.to) ?? 0) - (res.rank.get(e.from) ?? 0));
    }

    /** @type {Map<string, { x: number, y: number, w: number, h: number }>} */
    const placedNodes = new Map();
    /** @type {Map<number, Array<{ x: number, y: number, w: number, h: number }>>} */
    const placedLanes = new Map(res.lanesByEdge);
    /** @type {Map<string, number>} */
    const placedRanks = new Map();

    for (const it of items) {
      const box = res.place.get(it.key);
      if (it.childGrp === null) {
        placedNodes.set(it.key, { x: box.x, y: box.y, w: box.w, h: box.h });
        placedRanks.set(it.key, res.rank.get(it.key) ?? 0);
      } else {
        const cr = childResults.get(it.childGrp);
        const dx = box.x + PAD_FRAME - cr.innerBounds.minX;
        const dy = box.y + TITLE + PAD_FRAME - cr.innerBounds.minY;
        for (const [nid, p] of cr.nodes) {
          placedNodes.set(nid, { x: p.x + dx, y: p.y + dy, w: p.w, h: p.h });
        }
        for (const [eidx, chain] of cr.lanes) {
          placedLanes.set(eidx, chain.map(b => ({ x: b.x + dx, y: b.y + dy, w: b.w, h: b.h })));
        }
        const baseR = res.rank.get(it.key) ?? 0;
        for (const [nid, lr] of cr.ranks) {
          placedRanks.set(nid, baseR + lr);
        }
      }
    }

    return {
      empty: false,
      nodes: placedNodes,
      lanes: placedLanes,
      ranks: placedRanks,
      innerBounds: res.bounds,
      outerW: (res.bounds.maxX - res.bounds.minX) + 2 * PAD_FRAME,
      outerH: (res.bounds.maxY - res.bounds.minY) + 2 * PAD_FRAME + TITLE,
    };
  };

  const root = solve(-1);
  /** @type {Map<string, any> & { lanes?: any[][], all?: Map<string, any>, ranks?: Map<string, number>, edgeSpans?: number[] }} */
  const nodes = new Map(ids.map(id => [id, root.nodes.get(id)]));
  nodes.lanes = g.edges.map((_, i) => root.lanes.get(i) ?? []);
  nodes.all = new Map(nodes);
  nodes.ranks = root.ranks;
  nodes.edgeSpans = edgeSpans;
  return nodes;
}

// Build elements at `origin` (scene coords of the diagram's top-left).
export function mermaidToElements(src, { origin = { x: 0, y: 0 }, layer = "base", z = 0, elbow = false } = {}) {
  const g = parseMermaid(src), place = layoutGraph(g), els = [], idOf = new Map();
  let zz = z;
  const cd = () => ({ layer, z: ++zz });
  // Frames first (under everything), sized around their owned nodes (and any nested child frames).
  const { childrenOf, ownerOf } = buildGroupTree(g.groups, g.nodes);
  /** @type {Map<number, { x0: number, y0: number, x1: number, y1: number } | null>} */
  const frameCache = new Map();
  const frameOf = gi => {
    if (frameCache.has(gi)) return frameCache.get(gi);
    const grp = g.groups[gi];
    const boxes = grp.nodes
      .filter(id => ownerOf.get(id) === gi)
      .map(id => place.get(id))
      .filter(Boolean)
      .map(p => ({ x0: p.x, y0: p.y, x1: p.x + p.w, y1: p.y + p.h }));
    for (const cg of childrenOf.get(gi) ?? []) {
      const cf = frameOf(cg);
      if (cf) boxes.push({ x0: cf.x0, y0: cf.y0 - TITLE, x1: cf.x1, y1: cf.y1 });
    }
    if (!boxes.length) { frameCache.set(gi, null); return null; }
    const f = {
      x0: Math.min(...boxes.map(b => b.x0)) - PAD_FRAME,
      y0: Math.min(...boxes.map(b => b.y0)) - PAD_FRAME,
      x1: Math.max(...boxes.map(b => b.x1)) + PAD_FRAME,
      y1: Math.max(...boxes.map(b => b.y1)) + PAD_FRAME,
    };
    frameCache.set(gi, f);
    return f;
  };
  for (let gi = 0; gi < g.groups.length; gi++) {
    const f = frameOf(gi); if (!f) continue;
    els.push(makeElement("frame", { x: origin.x + f.x0, y: origin.y + f.y0, width: f.x1 - f.x0, height: f.y1 - f.y0, name: g.groups[gi].title, strokeWidth: 1, customData: { layer, z: z - 1 } }));
  }
  for (const [id, n] of g.nodes) {
    const p = place.get(id);
    const el = makeElement(n.type, { x: origin.x + p.x, y: origin.y + p.y, width: p.w, height: p.h, roundness: n.rounded ? { type: 3 } : null, customData: cd() });
    const label = makeElement("text", { x: el.x, y: el.y, text: n.label, originalText: n.label, fontFamily: 2, containerId: el.id, textAlign: "center", verticalAlign: "middle", customData: { layer, z: zz } });
    el.boundElements = [{ id: label.id, type: "text" }];
    const need = labelHostHeight(label, el); if (el.height < need) el.height = need;
    idOf.set(id, el); els.push(el, label);
  }
  const laneRoute = new Map(), onLanes = new Set();   // arrow id → its route through its lanes, for edges that collide
  const rankOf = id => place.ranks.get(id);
  for (const [i, e] of g.edges.entries()) {
    const s = idOf.get(e.from), t = idOf.get(e.to); if (!s || !t) continue;
    // Store the arrow already clipped to both outlines, so other tools draw it right too.
    // Straight edges pass through their lanes (bends only where a lane is off the line), as a curve.
    const cOf = b => [b.x + b.w / 2, b.y + b.h / 2];
    const box = el => ({ x: el.x, y: el.y, w: el.width, h: el.height });
    const sc = cOf(box(s)), tc = cOf(box(t));
    let via = (place.lanes[i] ?? []).map(b => { const c = cOf(b); return [origin.x + c[0], origin.y + c[1]]; });
    const offLine = (p, a, b) => Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
    if (via.every(p => offLine(p, sc, tc) < 1)) via = [];
    const first = via[0] ?? tc, last = via[via.length - 1] ?? sc;
    const lanes = [edgePoint(s, first[0], first[1]), ...via, edgePoint(t, last[0], last[1])];
    const a = makeElement(e.head ? "arrow" : "line", {
      startBinding: { elementId: s.id, focus: 0, gap: 6 }, endBinding: { elementId: t.id, focus: 0, gap: 6 },
      endArrowhead: e.head ? "arrow" : null, strokeStyle: e.style === "dashed" ? "dashed" : "solid", strokeWidth: e.style === "thick" ? 4 : 2,
      customData: cd(),
    });
    // Edges between neighbouring ranks start straight (or as elbows); longer ones go through their lanes.
    const span = place.edgeSpans ? place.edgeSpans[i] : Math.abs(rankOf(e.to) - rankOf(e.from));
    const short = span <= 2;
    if (elbow && e.head) setRoute(a, elbowRoute({ box: box(s) }, { box: box(t) }).points.map(p => [p.x, p.y]), true);
    else setRoute(a, short ? [edgePoint(s, tc[0], tc[1]), edgePoint(t, sc[0], sc[1])] : lanes, false);
    if (!(short || elbow && e.head)) onLanes.add(a.id);
    laneRoute.set(a.id, lanes);
    for (const host of [s, t]) host.boundElements = [...(host.boundElements ?? []), { id: a.id, type: "arrow" }];
    els.push(a);
    if (e.label) {
      const lt = makeElement("text", { x: a.x, y: a.y, text: e.label, originalText: e.label, fontSize: 16, fontFamily: 2, containerId: a.id, textAlign: "center", verticalAlign: "middle", customData: { layer, z: zz } });
      a.boundElements = [{ id: lt.id, type: "text" }];
      els.push(lt);
    }
  }
  // A straight edge or an elbow knows nothing of the others: one that collides with something
  // (A→B beside B→A, labels on a shared trunk, a label on a node) goes through its lanes instead.
  for (let round = 0; round < 3; round++) {
    const bad = new Set(overlaps(els).flatMap(p => p.ids));
    const fix = els.filter(a => laneRoute.has(a.id) && !onLanes.has(a.id) && bad.has(a.id));
    if (!fix.length) break;
    for (const a of fix) { setRoute(a, laneRoute.get(a.id), false); onLanes.add(a.id); }
  }
  return { elements: els, graph: g };
}

// Give an arrow its points (absolute), as an elbow or as a straight edge (a curve when it bends).
function setRoute(a, route, elbowed) {
  const p0 = route[0], xs = route.map(p => p[0]), ys = route.map(p => p[1]);
  Object.assign(a, { x: p0[0], y: p0[1], points: route.map(p => [p[0] - p0[0], p[1] - p0[1]]),
    width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys),
    elbowed, roundness: !elbowed && route.length > 2 ? { type: 2 } : null });
}
