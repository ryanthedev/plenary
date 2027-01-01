// @ts-check
import { getOrderedChildren } from "../../../packages/core/ui-ast.js";
import { insertNode, reparentNode, reorderNode, updateNodeLayout } from "./artboard-author.js";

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

export function previewDrag(hit, start, p, resize) {
  const { ast, rows, row } = hit,
    id = row.nodeId,
    n = ast.nodes[id],
    r = row.rect;
  const rectOf = (key) => rows.find((item) => item.nodeId === key)?.rect;
  if (n.layout?.position === "absolute") {
    const dx = p.x - start.x,
      dy = p.y - start.y;
    const rect = resize
      ? { ...r, width: Math.max(1, r.width + dx), height: Math.max(1, r.height + dy) }
      : { ...r, x: r.x + dx, y: r.y + dy };
    if (!dx && !dy) return null;
    // The emitter positions the root and explicitly positioned ancestors.
    let container = ast.nodes[n.parentId];
    while (container.parentId && !container.layout?.position) container = ast.nodes[container.parentId];
    const parent = rectOf(container.id);
    const patch = resize
      ? { width: rect.width, height: rect.height }
      : { left: rect.x - parent.x, top: rect.y - parent.y, right: undefined, bottom: undefined };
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
