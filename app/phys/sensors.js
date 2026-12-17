/* SPDX-License-Identifier: Apache-2.0 */
/**
 * sensors.js — where the analyses measure: square cells on the ground and on the building's outside faces. DOM-free, metres, Z up.
 *
 *   groundGrid(scene, { margin, spacing, height, max }) → sensors        level cells `height` above the ground round the design; cells inside a building left out
 *   await surfaceGrid(scene, rays, { spacing, max, keep, onProgress, signal }) → sensors      cells on every outside face of the design
 *   windowPoints(rooms) → sensors       nine points on the outside of each window of daylight-bim.js gatherRooms
 *   sensors = { kind, n, spacing, pts, nrm (Float64Array, 3 a cell), area (Float64Array, m²), face: ['roof' | 'wall' | 'soffit' | 'ground'], of: [item index | -1],
 *               tris (Float32Array, 9 a triangle, scene metres), cell (Uint32Array: the cell each triangle shows) }
 * Cells line up across neighbouring triangles and elements in one plane, so a facade reads as one grid. A face is outside when at least one of 96
 * directions round it gets away from the building: up into the sky, or down onto ground that is itself outdoors (a model without a ground slab
 * would otherwise show its rooms as outside). A room behind closed glass is therefore inside.
 */
import { bit } from './rays.js';

/** Even directions over the whole sphere (a Fibonacci spiral). */
export function sphereDirs(n) {
  const out = [], g = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) { const z = 1 - (2 * i + 1) / n, r = Math.sqrt(1 - z * z); out.push(Math.cos(g * i) * r, Math.sin(g * i) * r, z); }
  return out;
}

/** The cells of a level slice z0…z1 that are outdoors: 1 = open and reached from the edge of the grid. */
export function openCells(scene, { x0, y0, nx, ny, h, z0, z1 }) {
  const wall = new Uint8Array(nx * ny);
  for (const it of scene.items) for (let t = 0; t < it.tris.length; t += 9) {
    let P = [[it.tris[t], it.tris[t + 1], it.tris[t + 2]], [it.tris[t + 3], it.tris[t + 4], it.tris[t + 5]], [it.tris[t + 6], it.tris[t + 7], it.tris[t + 8]]];
    if (Math.min(P[0][2], P[1][2], P[2][2]) > z1 || Math.max(P[0][2], P[1][2], P[2][2]) < z0) continue;
    P = clipAxis(clipAxis(P, 2, z0, 1), 2, z1, -1);
    if (P.length < 2) continue;
    const i0 = Math.max(0, Math.floor((Math.min(...P.map((p) => p[0])) - x0) / h)), i1 = Math.min(nx - 1, Math.floor((Math.max(...P.map((p) => p[0])) - x0) / h));
    const j0 = Math.max(0, Math.floor((Math.min(...P.map((p) => p[1])) - y0) / h)), j1 = Math.min(ny - 1, Math.floor((Math.max(...P.map((p) => p[1])) - y0) / h));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      if (wall[j * nx + i]) continue;
      let Q = clipAxis(clipAxis(P, 0, x0 + i * h, 1), 0, x0 + (i + 1) * h, -1);
      if (Q.length) Q = clipAxis(clipAxis(Q, 1, y0 + j * h, 1), 1, y0 + (j + 1) * h, -1);
      if (Q.length) wall[j * nx + i] = 1;
    }
  }
  const open = new Uint8Array(nx * ny), stack = [];
  const push = (i, j) => { if (i < 0 || j < 0 || i >= nx || j >= ny) return; const k = j * nx + i; if (!wall[k] && !open[k]) { open[k] = 1; stack.push(k); } };
  for (let i = 0; i < nx; i++) { push(i, 0); push(i, ny - 1); }
  for (let j = 0; j < ny; j++) { push(0, j); push(nx - 1, j); }
  while (stack.length) { const k = stack.pop(), i = k % nx, j = (k - i) / nx; push(i - 1, j); push(i + 1, j); push(i, j - 1); push(i, j + 1); }
  return open;
}

/** A convex polygon cut by a plane square to an axis: keeps side · (p[axis] − at) ≥ 0. */
export function clipAxis(P, axis, at, side) {
  const out = [];
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length], da = side * (a[axis] - at), db = side * (b[axis] - at);
    if (da >= 0) out.push(a);
    if ((da > 0 && db < 0) || (da < 0 && db > 0)) { const s = da / (da - db); out.push(a.map((v, k) => v + (b[k] - v) * s)); }
  }
  return out;
}

export function groundGrid(scene, { margin = 30, spacing = 2, height = 1.5, max = 12000, bounds = null } = {}) {
  const b = bounds ? [...bounds] : [scene.lo[0] - margin, scene.lo[1] - margin, scene.hi[0] + margin, scene.hi[1] + margin];
  const area = (b[2] - b[0]) * (b[3] - b[1]), s = area / (spacing * spacing) <= max ? spacing : Math.ceil(Math.sqrt(area / max) * 2) / 2;
  b[0] = Math.floor(b[0] / s) * s; b[1] = Math.floor(b[1] / s) * s;   // the same cells whatever the design's size, so two designs can be compared
  const W = b[2] - b[0], H = b[3] - b[1];
  const nx = Math.max(1, Math.ceil(W / s)), ny = Math.max(1, Math.ceil(H / s)), z = scene.ground + height;
  const fine = Math.max(1, Math.min(8, Math.round(s / 0.5))), open = openCells(scene, { x0: b[0], y0: b[1], nx: nx * fine, ny: ny * fine, h: s / fine, z0: z - 0.4, z1: z + 0.4 });
  const pts = [], nrm = [], tris = [], cell = [], ij = [];
  const mid = Math.floor(fine / 2);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (!open[(j * fine + mid) * nx * fine + i * fine + mid]) continue;
    const x = b[0] + i * s, y = b[1] + j * s, off = fine % 2 ? s / 2 : (mid + 0.5) * s / fine, c = pts.length / 3;
    pts.push(x + off, y + off, z); nrm.push(0, 0, 1); ij.push(i, j);
    const g = scene.ground + 0.05;
    tris.push(x, y, g, x + s, y, g, x + s, y + s, g, x, y, g, x + s, y + s, g, x, y + s, g); cell.push(c, c);
  }
  const n = pts.length / 3;
  return { kind: 'ground', n, spacing: s, height, grid: { x0: b[0], y0: b[1], nx, ny, ij: Uint32Array.from(ij) }, pts: Float64Array.from(pts), nrm: Float64Array.from(nrm), area: new Float64Array(n).fill(s * s), face: Array(n).fill('ground'), of: Array(n).fill(-1), tris: Float32Array.from(tris), cell: Uint32Array.from(cell) };
}

/** (x, y) → is the ground there outdoors? Beyond the design it always is. */
function outdoorGround(scene) {
  const W = scene.hi[0] - scene.lo[0] + 2, H = scene.hi[1] - scene.lo[1] + 2, h = Math.max(0.25, Math.sqrt(W * H / 400000));
  const x0 = scene.lo[0] - 1, y0 = scene.lo[1] - 1, nx = Math.ceil(W / h), ny = Math.ceil(H / h);
  const open = openCells(scene, { x0, y0, nx, ny, h, z0: scene.ground + 0.1, z1: scene.ground + 1.1 });
  return (x, y) => { const i = Math.floor((x - x0) / h), j = Math.floor((y - y0) / h); return i < 0 || j < 0 || i >= nx || j >= ny || !!open[j * nx + i]; };
}

export async function surfaceGrid(scene, rays, { spacing = 1, max = 20000, keep = (it) => it.design, onProgress, signal } = {}) {
  let total = 0;
  for (const it of scene.items) if (keep(it)) for (let t = 0; t < it.tris.length; t += 9) total += triNormal(it.tris, t).area;
  // most faces of a BIM model are inside it: start from a spacing that keeps the candidates bounded, then cells are dropped by the sky test
  const s = Math.max(spacing, Math.sqrt(total / (max * 6)));
  const cells = new Map(), list = [];
  scene.items.forEach((it, of) => {
    if (!keep(it)) return;
    for (let t = 0; t < it.tris.length; t += 9) {
      const { n, area } = triNormal(it.tris, t);
      if (area < 1e-4) continue;
      const level = Math.abs(n[2]) > 0.999, u = level ? unit([1 - n[0] * n[0], -n[0] * n[1], -n[0] * n[2]]) : unit([-n[1], n[0], 0]), v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
      const P = [0, 3, 6].map((k) => [dot3(it.tris, t + k, u), dot3(it.tris, t + k, v)]), d = dot3(it.tris, t, n);
      const plane = n.map((x) => Math.round(x * 50)).join() + '|' + Math.round(d * 20);
      const i0 = Math.floor(Math.min(P[0][0], P[1][0], P[2][0]) / s), i1 = Math.floor(Math.max(P[0][0], P[1][0], P[2][0]) / s), j0 = Math.floor(Math.min(P[0][1], P[1][1], P[2][1]) / s), j1 = Math.floor(Math.max(P[0][1], P[1][1], P[2][1]) / s);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        let Q = P;
        if (i1 > i0) Q = clipAxis(clipAxis(Q, 0, i * s, 1), 0, (i + 1) * s, -1);
        if (Q.length > 2 && j1 > j0) Q = clipAxis(clipAxis(Q, 1, j * s, 1), 1, (j + 1) * s, -1);
        if (Q.length < 3) continue;
        let A = 0, cu = 0, cv = 0;
        for (let k = 1; k + 1 < Q.length; k++) { const a = Math.abs((Q[k][0] - Q[0][0]) * (Q[k + 1][1] - Q[0][1]) - (Q[k][1] - Q[0][1]) * (Q[k + 1][0] - Q[0][0])) / 2; A += a; cu += a * (Q[0][0] + Q[k][0] + Q[k + 1][0]) / 3; cv += a * (Q[0][1] + Q[k][1] + Q[k + 1][1]) / 3; }
        if (A < 1e-6) continue;
        const id = plane + '|' + i + '|' + j;
        let c = cells.get(id);
        if (!c) { c = { n, u, v, d, A: 0, cu: 0, cv: 0, best: 0, at: null, of, polys: [] }; cells.set(id, c); list.push(c); }
        c.A += A; c.polys.push(Q);
        if (A > c.best) { c.best = A; c.at = [cu / A, cv / A]; c.of = of; }   // measured in the middle of its largest piece, never in a hole between pieces
      }
    }
  });
  const pts = new Float64Array(list.length * 3), nrm = new Float64Array(list.length * 3);
  list.forEach((c, i) => { for (let k = 0; k < 3; k++) { pts[i * 3 + k] = c.u[k] * c.at[0] + c.v[k] * c.at[1] + c.n[k] * c.d; nrm[i * 3 + k] = c.n[k]; } });
  const dirs = sphereDirs(96), seen = await rays.visible({ pts, nrm }, dirs, { signal, onProgress });
  const D = dirs.length / 3, G = outdoorGround(scene);
  let out = list.map((c, i) => i).filter((i) => {
    const x = pts[i * 3], y = pts[i * 3 + 1], up = pts[i * 3 + 2] - scene.ground;
    if (up <= -0.05) return false;
    for (let k = 0; k < D; k++) if (bit(seen, D, i, k)) {
      const dz = dirs[k * 3 + 2], t = dz < 0 ? Math.max(0, up) / -dz : 0;
      if (dz >= 0 || G(x + dirs[k * 3] * t, y + dirs[k * 3 + 1] * t)) return true;
    }
    return false;
  });
  if (out.length > max * 1.5 && spacing < 50) return surfaceGrid(scene, rays, { spacing: s * Math.sqrt(out.length / max), max, keep, onProgress, signal });
  const R = { kind: 'surface', n: out.length, spacing: s, pts: new Float64Array(out.length * 3), nrm: new Float64Array(out.length * 3), area: new Float64Array(out.length), face: [], of: [], tris: [], cell: [] };
  out.forEach((i, m) => {
    const c = list[i];
    for (let k = 0; k < 3; k++) { R.pts[m * 3 + k] = pts[i * 3 + k]; R.nrm[m * 3 + k] = nrm[i * 3 + k]; }
    R.area[m] = c.A; R.of.push(c.of); R.face.push(c.n[2] > 0.5 ? 'roof' : c.n[2] < -0.5 ? 'soffit' : 'wall');
    const at = (q) => [0, 1, 2].map((k) => c.u[k] * q[0] + c.v[k] * q[1] + c.n[k] * (c.d + 0.03));
    for (const Q of c.polys) for (let k = 1; k + 1 < Q.length; k++) { R.tris.push(...at(Q[0]), ...at(Q[k]), ...at(Q[k + 1])); R.cell.push(m); }
  });
  R.tris = Float32Array.from(R.tris); R.cell = Uint32Array.from(R.cell);
  return R;
}

export function windowPoints(rooms) {
  const pts = [], nrm = [], win = [];
  for (const r of rooms) for (const w of r.windows) for (const a of [0.15, 0.5, 0.85]) for (const b of [-0.35, 0, 0.35]) {
    const s = w.span[0] + a * (w.span[1] - w.span[0]);
    pts.push(w.origin[0] + w.s[0] * s, w.origin[1] + w.s[1] * s, w.origin[2] + b * w.hz); nrm.push(...w.n); win.push({ room: r, window: w });
  }
  return { kind: 'window', n: win.length, pts: Float64Array.from(pts), nrm: Float64Array.from(nrm), win };
}

const dot3 = (T, i, n) => T[i] * n[0] + T[i + 1] * n[1] + T[i + 2] * n[2];
const unit = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
function triNormal(T, t) {
  const ax = T[t + 3] - T[t], ay = T[t + 4] - T[t + 1], az = T[t + 5] - T[t + 2], bx = T[t + 6] - T[t], by = T[t + 7] - T[t + 1], bz = T[t + 8] - T[t + 2];
  const n = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx], l = Math.hypot(...n);
  return { n: l > 0 ? n.map((x) => x / l) : [0, 0, 1], area: l / 2 };
}
