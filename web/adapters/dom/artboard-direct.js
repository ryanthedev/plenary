// @ts-check
import { getOrderedChildren } from "../../../packages/core/ui-ast.js";
import { insertNode, positionedAncestor, reparentNode, reorderNode, resizeInFlow, sizeInFlow, updateNodeLayout } from "./artboard-author.js";

function ancestry(ast, id) {
  const ids = [];
  for (let node = ast.nodes[id]; node?.parentId; node = ast.nodes[node.parentId]) ids.unshift(node.id);
  return ids;
}
export function parentNodeId(ast, id) {
  return ancestry(ast, id).at(-2) ?? null;
}
export function drill(ast, hit, current, double, deep) {
  const path = ancestry(ast, hit);
  if (deep) return path.at(-1) ?? null;
  if (!current) return double ? (path[0] ?? null) : null;
  const scope = ancestry(ast, current).slice(0, -1);
  if (!scope.every((id, i) => path[i] === id)) return null;
  const level = scope.length;
  return path[level + (double && path[level] === current && path[level + 1] ? 1 : 0)] ?? null;
}

const right = (r) => r.x + r.width,
  bottom = (r) => r.y + r.height;
const contains = (a, b) => a.x <= b.x && a.y <= b.y && right(a) >= right(b) && bottom(a) >= bottom(b);
const segment = (x, y, u, v) => ({ from: { x, y }, to: { x: u, y: v }, px: Math.round(Math.hypot(u - x, v - y)) });
export function redlines(a, b) {
  if (!contains(a, b) && contains(b, a)) return redlines(b, a);
  if (contains(a, b)) {
    const x = b.x + b.width / 2,
      y = b.y + b.height / 2;
    return [
      segment(a.x, y, b.x, y),
      segment(right(b), y, right(a), y),
      segment(x, a.y, x, b.y),
      segment(x, bottom(b), x, bottom(a)),
    ];
  }
  const lines = [];
  const y = (Math.max(a.y, b.y) + Math.min(bottom(a), bottom(b))) / 2;
  const x = (Math.max(a.x, b.x) + Math.min(right(a), right(b))) / 2;
  if (right(a) <= b.x || right(b) <= a.x)
    lines.push(segment(Math.min(right(a), right(b)), y, Math.max(a.x, b.x), y));
  if (bottom(a) <= b.y || bottom(b) <= a.y)
    lines.push(segment(x, Math.min(bottom(a), bottom(b)), x, Math.max(a.y, b.y)));
  return lines;
}

const live = (ast, parent) => getOrderedChildren(ast.nodes, parent).filter((n) => !n.isDeleted);
const flow = (n) => n.visible !== false && n.layout?.position !== "absolute";
function layoutOf(n) {
  const column = ["artboard", "box"].includes(n.type);
  return {
    display: n.type === "grid" ? "grid" : column || ["button", "badge"].includes(n.type) ? "flex" : "block",
    direction: column ? "column" : "row",
    ...n.layout,
  };
}
export function toggleFlex(ast, id, peer) {
  const n = ast.nodes[id];
  if (["box", "grid", "button", "badge", "table"].includes(n.type))
    return updateNodeLayout(ast, id, { display: layoutOf(n).display.includes("flex") ? "block" : "flex" }, peer);
  const index = live(ast, n.parentId).indexOf(n);
  const wrapped = insertNode(
    ast,
    n.parentId,
    { type: "box", layout: { display: "flex", direction: "row" } },
    index,
    peer,
  );
  return reparentNode(wrapped, id, live(wrapped, n.parentId)[index].id, 0, peer);
}

// Pick the nearest painted lane, then the near/far half along the main axis.
// Map the resulting visual slot back to the full live sibling list.
export function insertion(ast, parent, id, layout, rows, p) {
  const vertical = layout.display !== "grid" && layout.direction?.startsWith("column");
  const reverse = layout.display !== "grid" && layout.direction?.endsWith("reverse");
  const list = live(ast, parent),
    others = list.filter((n) => n.id !== id);
  const rects = new Map(rows.map((row) => [row.nodeId, row.rect]));
  const siblings = others.filter((n) => flow(n) && rects.has(n.id));
  let best = Infinity,
    slot = 0,
    line;
  for (const [i, node] of siblings.entries()) {
    const r = rects.get(node.id);
    const dx = Math.max(0, r.x - p.x, p.x - right(r)),
      dy = Math.max(0, r.y - p.y, p.y - bottom(r));
    const distance = Math.hypot(dx, dy);
    if (distance >= best) continue;
    best = distance;
    const far = vertical ? p.y > r.y + r.height / 2 : p.x > r.x + r.width / 2;
    slot = i + Number(far !== !!reverse);
    const x = far ? right(r) : r.x,
      y = far ? bottom(r) : r.y;
    line = vertical ? segment(r.x, y, right(r), y) : segment(x, r.y, x, bottom(r));
  }
  if (list.filter(flow).findIndex((n) => n.id === id) === slot) return null;
  if (!line) {
    const r = rects.get(parent);
    if (!r) return null;
    line = vertical ? segment(r.x, r.y, right(r), r.y) : segment(r.x, r.y, r.x, bottom(r));
  }
  const index = slot < siblings.length ? others.indexOf(siblings[slot]) : others.length;
  return { line, index, parent };
}

/** The eight resize handles, corners first: a small node keeps its corners. */
export const HANDLES = Object.freeze(["nw", "ne", "se", "sw", "n", "e", "s", "w"]);
/** Where handle `dir` sits on a rectangle. */
export const handlePoint = (r, dir) => ({
  x: dir.includes("w") ? r.x : dir.includes("e") ? right(r) : r.x + r.width / 2,
  y: dir.includes("n") ? r.y : dir.includes("s") ? bottom(r) : r.y + r.height / 2,
});
/** The handles a rectangle has room for at this zoom. */
export const handlesFor = (r, scale) => HANDLES.filter((dir) =>
  dir.length === 2 || (dir === "n" || dir === "s" ? r.width : r.height) * scale >= 32);
/**
 * The handle under a point (design pixels), or null. Inside a small node the handles shrink, so it can still be dragged.
 * @param {{x:number,y:number,width:number,height:number}} r @param {{x:number,y:number}} p @param {number} scale
 */
export function handleAt(r, p, scale) {
  const reach = 8 / scale;
  return handlesFor(r, scale).find((dir) => {
    const at = handlePoint(r, dir);
    const near = (v, edge, from, size) => Math.abs(v - edge) <= (v > from && v < from + size ? Math.min(reach, size / 4) : reach);
    return near(p.x, at.x, r.x, r.width) && near(p.y, at.y, r.y, r.height);
  }) ?? null;
}
/** @param {string} dir @param {number} [angle]  the artboard's own rotation, radians */
export function handleCursor(dir, angle = 0) {
  const turn = { e: 0, w: 0, se: 1, nw: 1, n: 2, s: 2, ne: 3, sw: 3 }[dir] + Math.round(angle / (Math.PI / 4));
  return ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"][((turn % 4) + 4) % 4];
}
/** The rectangle after dragging handle `dir` by (dx, dy): the opposite edge or corner stays; `locked` keeps the proportions. */
export function resizeRect(r, dir, dx, dy, locked = false) {
  const we = dir.includes("e") ? 1 : dir.includes("w") ? -1 : 0, ns = dir.includes("s") ? 1 : dir.includes("n") ? -1 : 0;
  let width = r.width + we * dx, height = r.height + ns * dy;
  if (locked && r.width > 0 && r.height > 0) {
    const sx = width / r.width, sy = height / r.height;
    const by = Math.max(!ns ? sx : !we ? sy : Math.abs(sx - 1) > Math.abs(sy - 1) ? sx : sy, 1 / Math.min(r.width, r.height));
    width = r.width * by;
    height = r.height * by;
  }
  width = we || locked ? Math.max(1, Math.round(width)) : r.width;
  height = ns || locked ? Math.max(1, Math.round(height)) : r.height;
  return {
    x: we < 0 ? right(r) - width : we ? r.x : r.x + (r.width - width) / 2,
    y: ns < 0 ? bottom(r) - height : ns ? r.y : r.y + (r.height - height) / 2,
    width,
    height,
  };
}

/**
 * What dropping here would do: a rectangle or an insertion line to paint, and the edit. A resize in the flow also has
 * `unplaced`, the design to measure first: given its rectangles, `transform` holds the opposite edge exactly.
 * @param {any} hit @param {{x:number,y:number}} start @param {{x:number,y:number}} p
 * @param {boolean | string | null} resize  the handle being dragged (true: the bottom right one) @param {boolean} [locked]  keep proportions
 */
export function previewDrag(hit, start, p, resize, locked = false) {
  const { ast, rows, row } = hit,
    id = row.nodeId,
    n = ast.nodes[id],
    r = row.rect;
  if (!n || n.parentId === null) return null;
  const rectOf = (key) => rows.find((item) => item.nodeId === key)?.rect;
  const dx = p.x - start.x,
    dy = p.y - start.y,
    free = n.layout?.position === "absolute";
  if (resize || free) {
    if (!dx && !dy) return null;
    const rect = resize
      ? resizeRect(r, resize === true ? "se" : String(resize), dx, dy, locked)
      : { ...r, x: r.x + dx, y: r.y + dy };
    /** @type {Record<string, any>} */
    const patch = {};
    if (rect.width !== r.width) patch.width = rect.width;
    if (rect.height !== r.height) patch.height = rect.height;
    if (!free) {
      if (!Object.keys(patch).length) return null;
      // The point that stays is where the old and the new rectangle agree: an edge, or the middle.
      const held = (axis, length) => {
        const part = (r[axis] - rect[axis]) / (rect[length] - r[length]);
        return { part, at: rect[axis] + part * rect[length] };
      };
      const resizing = { size: patch, hold: { ...(patch.width && { x: held("x", "width") }), ...(patch.height && { y: held("y", "height") }) } };
      // Without a measurement: as if the parent lays out from its start, where a new size moves only the far edges.
      const { left, top } = n.layout?.position === "relative" ? n.layout : { left: 0, top: 0 };
      const near = new Map(rows.map((item) => [item.nodeId, item.rect]));
      near.set(id, { ...rect, x: r.x - (typeof left === "number" ? left : 0), y: r.y - (typeof top === "number" ? top : 0) });
      return {
        rect,
        unplaced: (d, peer) => sizeInFlow(d, id, resizing, peer),
        transform: (d, peer, rects = near) => resizeInFlow(d, id, resizing, rects, peer),
      };
    }
    const parent = rectOf(positionedAncestor(ast, id));
    if (!parent) return null;
    // An edge the node was pinned by on the far side would move the near one.
    if (rect.x !== r.x || (patch.width && n.layout.right !== undefined)) Object.assign(patch, { left: rect.x - parent.x, right: undefined });
    if (rect.y !== r.y || (patch.height && n.layout.bottom !== undefined)) Object.assign(patch, { top: rect.y - parent.y, bottom: undefined });
    if (!Object.keys(patch).length) return null;
    return { rect, transform: (d, peer) => updateNodeLayout(d, id, patch, peer) };
  }
  if (!["flex", "inline-flex", "grid"].includes(layoutOf(ast.nodes[n.parentId]).display)) return null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const { nodeId, rect } = rows[i],
      parent = ast.nodes[nodeId];
    if (
      !parent ||
      nodeId === id ||
      ancestry(ast, nodeId).includes(id) ||
      !contains(rect, { ...p, width: 0, height: 0 })
    )
      continue;
    const layout = layoutOf(parent);
    if (
      !["box", "artboard", "grid", "button", "badge", "table"].includes(parent.type) ||
      !["flex", "inline-flex", "grid"].includes(layout.display)
    )
      continue;
    // Dropping across a sibling's face orders alongside it. Its interior
    // accepts children when it is itself a populated layout container.
    if (parent.parentId === n.parentId) {
      const vertical = layoutOf(ast.nodes[n.parentId]).direction.startsWith("column");
      const fraction = vertical ? (p.y - rect.y) / rect.height : (p.x - rect.x) / rect.width;
      if (fraction < 0.25 || fraction > 0.75 || (!live(ast, nodeId).length && !parent.layout?.display)) continue;
    }
    const result = insertion(ast, nodeId, id, layout, rows, p);
    if (!result) return null;
    return {
      line: result.line,
      transform: (d, peer) =>
        nodeId === n.parentId
          ? reorderNode(d, id, result.index, peer)
          : reparentNode(d, id, nodeId, result.index, peer),
    };
  }
  return null;
}

export function paintGuides(ctx, screen, lines, measure = true) {
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = ctx.fillStyle = measure ? "#ed008c" : "#315cff";
  ctx.lineWidth = measure ? 1.5 : 3;
  ctx.font = "bold 12px sans-serif";
  ctx.textAlign = "center";
  for (const line of lines) {
    const a = screen(line.from),
      b = screen(line.to);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    if (!measure) continue;
    const x = (a.x + b.x) / 2,
      y = (a.y + b.y) / 2,
      label = line.px + " px",
      w = ctx.measureText(label).width + 10;
    ctx.fillStyle = "#ed008c";
    ctx.fillRect(x - w / 2, y - 10, w, 19);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(label, x, y + 4);
  }
  ctx.restore();
}
