// @ts-check
export { ICONS } from "./icon-registry.js";
// SVG endpoint arcs converted to cubic segments of at most one quadrant.
function arc(out, x, y, rx, ry, angle, large, sweep, X, Y) {
  if (x === X && y === Y) return;
  if (!rx || !ry) {
    out.push(["L", X, Y]);
    return;
  }
  const a = (angle * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a);
  const u = (c * (x - X) + s * (y - Y)) / 2,
    v = (c * (y - Y) - s * (x - X)) / 2;
  const k = Math.max(1, Math.hypot(u / rx, v / ry));
  rx *= k;
  ry *= k;
  const h = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, 1 / ((u / rx) ** 2 + (v / ry) ** 2) - 1));
  const dx = (h * v) / ry,
    dy = (-h * u) / rx;
  const cx = (x + X) / 2 + c * rx * dx - s * ry * dy,
    cy = (y + Y) / 2 + s * rx * dx + c * ry * dy;
  let t = Math.atan2(v / ry - dy, u / rx - dx);
  let delta = Math.atan2(-v / ry - dy, -u / rx - dx) - t;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  const n = Math.ceil((Math.abs(delta) * 2) / Math.PI),
    step = delta / n,
    f = (4 / 3) * Math.tan(step / 4);
  const point = (t, d) => {
    const U = rx * (Math.cos(t) - d * Math.sin(t)),
      V = ry * (Math.sin(t) + d * Math.cos(t));
    return [cx + c * U - s * V, cy + s * U + c * V];
  };
  for (let i = 1; i <= n; i++, t += step)
    out.push(["C", ...(i === n ? [X, Y] : point(t + step, 0)), ...point(t, f), ...point(t + step, -f)]);
}

/** Parse bounded SVG path data. Reject the entire path on a bad token or incomplete group. */
export function parsePath(d) {
  if (typeof d !== "string" || d.length > 16384 || !/^\s*[mM]/.test(d) || /,\s*(?:,|[a-z]|$)|[a-z]\s*,/i.test(d))
    return null;
  const tokens = d.match(/[a-z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[^\s,]/gi);
  if (!tokens) return null;
  let x = 0,
    y = 0,
    mx = 0,
    my = 0,
    i = 0,
    cmd = "",
    prev = "",
    cx = 0,
    cy = 0;
  const out = [];
  while (i < tokens.length) {
    if (/^[a-z]$/i.test(tokens[i])) cmd = tokens[i++];
    const op = cmd.toUpperCase(),
      rel = cmd !== op;
    const n = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 }[op];
    // SVG allows the two one-digit arc flags and the following coordinate to abut.
    if (op === "A") {
      for (const j of [i + 3, i + 4]) {
        const token = tokens[j];
        if (!token || !/^[01]/.test(token)) return null;
        if (token.length > 1) tokens.splice(j, 1, token[0], token.slice(1));
      }
    }
    if (n == null || i + n > tokens.length) return null;
    const args = tokens.slice(i, i + n).map(Number);
    i += n;
    if (!args.every(Number.isFinite)) return null;
    const X = (j) => args[j] + (rel ? x : 0),
      Y = (j) => args[j] + (rel ? y : 0);
    let ex = op === "V" ? x : X(n - 2 < 0 ? 0 : n - 2),
      ey = op === "H" ? y : Y(n - 1);
    if (op === "Z") {
      ex = mx;
      ey = my;
      out.push(["Z"]);
      cmd = "";
    } else if (op === "M") {
      mx = ex;
      my = ey;
      out.push(["M", ex, ey]);
      cmd = rel ? "l" : "L";
    } else if (op === "C" || op === "S") {
      const reflect = prev === "C" || prev === "S";
      out.push([
        "C",
        ex,
        ey,
        op === "C" ? X(0) : reflect ? 2 * x - cx : x,
        op === "C" ? Y(1) : reflect ? 2 * y - cy : y,
        X(n - 4),
        Y(n - 3),
      ]);
      cx = X(n - 4);
      cy = Y(n - 3);
    } else if (op === "Q" || op === "T") {
      const reflect = prev === "Q" || prev === "T";
      cx = op === "Q" ? X(0) : reflect ? 2 * x - cx : x;
      cy = op === "Q" ? Y(1) : reflect ? 2 * y - cy : y;
      out.push(["Q", ex, ey, cx, cy]);
    } else if (op === "A") {
      const [rx, ry, a, l, s] = args;
      if (rx < 0 || ry < 0 || ![0, 1].includes(l) || ![0, 1].includes(s)) return null;
      arc(out, x, y, rx, ry, a, l, s, ex, ey);
    } else out.push(["L", ex, ey]);
    x = ex;
    y = ey;
    prev = op;
  }
  return out.some((c) => c.length > 1 && c[0] !== "M") &&
    out.every((c) => c.slice(1).every((v) => Math.abs(v) <= 1e9))
    ? out
    : null;
}

/** Transform endpoints and every control point, leaving close commands intact. */
export function mapCommands(cmds, project) {
  const out = new Array(cmds.length);
  for (let n = 0; n < cmds.length; n++) {
    const c = cmds[n];
    if (c.length === 3) {
      const p = project(c[1], c[2]);
      out[n] = [c[0], p[0], p[1]];
    } else if (c.length === 7) {
      const p = project(c[1], c[2]), q = project(c[3], c[4]), r = project(c[5], c[6]);
      out[n] = [c[0], p[0], p[1], q[0], q[1], r[0], r[1]];
    } else {
      const result = [c[0]];
      for (let i = 1; i < c.length; i += 2) result.push(...project(c[i], c[i + 1]));
      out[n] = result;
    }
  }
  return out;
}

export function vectorCommands(path, b) {
  const vb = path?.vb;
  if (!Array.isArray(vb) || vb.length !== 4 || !vb.every(Number.isFinite) || vb[2] <= 0 || vb[3] <= 0) return null;
  const cmds = parsePath(path.d);
  if (!cmds) return null;
  const mapped = mapCommands(cmds, (x, y) => [
    b.x + ((x - vb[0]) * b.w) / vb[2],
    b.y + ((y - vb[1]) * b.h) / vb[3],
  ]);
  return mapped.every((c) => c.slice(1).every(Number.isFinite)) ? mapped : null;
}

/** Polygon approximation for sketch strokes and containment. */
export function flatten(cmds) {
  const paths = [];
  let pts = [];
  for (const [op, x, y, a, b, c, d] of cmds) {
    if (op === "M") {
      pts = [[x, y]];
      paths.push(pts);
    } else if (op === "Z") pts.push(pts[0]);
    else if (op === "L") pts.push([x, y]);
    else {
      const [px, py] = pts.at(-1);
      for (let i = 1; i <= 12; i++) {
        const t = i / 12,
          u = 1 - t;
        const at = (p, q, r, end) =>
          op === "Q"
            ? u * u * p + 2 * u * t * q + t * t * end
            : u ** 3 * p + 3 * u * t * (u * q + t * r) + t ** 3 * end;
        pts.push([at(px, a, c, x), at(py, b, d, y)]);
      }
    }
  }
  return paths;
}
