/* SPDX-License-Identifier: Apache-2.0 */
/**
 * wind-grid.js — the box of cells a wind run is computed in, and which cells are solid. DOM-free, metres.
 *
 *   flowFrame(scene, azimuth, north) → frame       axes turned so the wind blows along +X; azimuth = where it comes FROM, degrees clockwise from true north
 *       frame.to([x, y]) · frame.from([x, y]) · frame.dir([x, y]) turn points and vectors between the plan and the flow frame
 *   windGrid(scene, { azimuth, north, cells, reach }) → grid { nx, ny, nz, h, x0, y0, z0, solid (Uint8Array x-fastest), frame, H, blockage, cellsHigh }
 *   logWind({ z0 }) → u(z)/u(10 m)                 the logarithmic profile;  siteSpeed(v, z0)  an airport's 10 m wind over the site's own roughness
 *   TERRAIN   roughness lengths of the updated Davenport classification (Wieringa 1992, J. Wind Eng. Ind. Aerodyn. 41–44:357–368)
 *
 * Solid cells: surfaces are marked on cells half the size, half a small cell inside the material; what the outside air cannot reach is solid; a cell is solid
 * when half of its eight small cells are (on the near side of a body, more than half). A closed building is therefore one solid, whatever its rooms look like.
 */
const R = Math.PI / 180;
export const TERRAIN = Object.freeze([['open', 0.03], ['rural', 0.1], ['suburb', 0.5], ['city', 1]]);
export const logWind = ({ z0 = 0.5 } = {}) => (z) => Math.log((Math.max(z, 0) + z0) / z0) / Math.log((10 + z0) / z0);
/** Wind at 10 m over open ground (z0 = 0.03 m, a weather station) → at 10 m over the site: both profiles meet at 60 m. */
export const siteFactor = (z0, met = 0.03, blend = 60) => (Math.log((blend + met) / met) / Math.log((10 + met) / met)) * (Math.log((10 + z0) / z0) / Math.log((blend + z0) / z0));

export function flowFrame(scene, azimuth, north = [0, 1]) {
  const E = [north[1], -north[0]], s = Math.sin(azimuth * R), c = Math.cos(azimuth * R);
  const X = [-(E[0] * s + north[0] * c), -(E[1] * s + north[1] * c)], Y = [-X[1], X[0]], o = [(scene.lo[0] + scene.hi[0]) / 2, (scene.lo[1] + scene.hi[1]) / 2];
  return {
    azimuth, X, Y, origin: o,
    to: (p) => [(p[0] - o[0]) * X[0] + (p[1] - o[1]) * X[1], (p[0] - o[0]) * Y[0] + (p[1] - o[1]) * Y[1]],
    from: (q) => [o[0] + q[0] * X[0] + q[1] * Y[0], o[1] + q[0] * X[1] + q[1] * Y[1]],
    dir: (v) => [v[0] * X[0] + v[1] * X[1], v[0] * Y[0] + v[1] * Y[1]],
    back: (v) => [v[0] * X[0] + v[1] * Y[0], v[0] * X[1] + v[1] * Y[1]],
  };
}

/** reach: multiples of the height in front, behind, at each side and above. */
export function windGrid(scene, { azimuth = 0, north = [0, 1], cells = 300000, reach = { front: 4, back: 8, side: 4, top: 3.5 }, minCell = 0.25 } = {}) {
  const frame = flowFrame(scene, azimuth, north), g = scene.ground;
  const near = scene.items.filter((it) => it.design || it.cls === 'CONTEXT' || it.part >= 0);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, H = 0;
  const turned = [];
  for (const it of near) {
    const T = new Float64Array(it.tris.length);
    let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity, bz = 0;
    for (let i = 0; i < T.length; i += 3) {
      const q = frame.to([it.tris[i], it.tris[i + 1]]); T[i] = q[0]; T[i + 1] = q[1]; T[i + 2] = it.tris[i + 2] - g;
      bx0 = Math.min(bx0, q[0]); bx1 = Math.max(bx1, q[0]); by0 = Math.min(by0, q[1]); by1 = Math.max(by1, q[1]); bz = Math.max(bz, T[i + 2]);
    }
    turned.push(T);
    if (bz <= 0.3) continue;   // paving and slabs on the ground do not size the box
    H = Math.max(H, bz); x0 = Math.min(x0, bx0); x1 = Math.max(x1, bx1); y0 = Math.min(y0, by0); y1 = Math.max(y1, by1);
  }
  if (!(H > 0)) throw Object.assign(new Error('nothing above the ground'), { code: 'empty' });
  const L = [x1 - x0 + (reach.front + reach.back) * H, y1 - y0 + 2 * reach.side * H, H * (1 + reach.top)];
  const h = Math.max(minCell, Math.cbrt(L[0] * L[1] * L[2] / cells));
  const nx = Math.max(8, Math.round(L[0] / h)), ny = Math.max(8, Math.round(L[1] / h)), nz = Math.max(6, Math.round(L[2] / h));
  const ox = x0 - reach.front * H, oy = (y0 + y1) / 2 - ny * h / 2;
  const solid = solidCells(turned, { x0: ox, y0: oy, nx, ny, nz, h });
  let front = 0;
  for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) if (solid[i + nx * (j + ny * k)]) { front++; break; }
  return { nx, ny, nz, h, x0: ox, y0: oy, z0: 0, solid, frame, H, blockage: front / (ny * nz), cellsHigh: H / h };
}

export function solidCells(list, { x0, y0, nx, ny, nz, h }) {
  const s = h / 2, mx = nx * 2, my = ny * 2, mz = nz * 2, M = mx * my, mark = new Uint8Array(M * mz);   // 1 = surface (inside the material), 2 = barrier only, 4 = outside air
  const o = [x0, y0, 0], size = [mx, my, mz], stride = [1, mx, M];
  for (const T of list) for (let t = 0; t < T.length; t += 9) {
    const ux = T[t + 3] - T[t], uy = T[t + 4] - T[t + 1], uz = T[t + 5] - T[t + 2], vx = T[t + 6] - T[t], vy = T[t + 7] - T[t + 1], vz = T[t + 8] - T[t + 2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx], l = Math.hypot(...n);
    if (!(l > 1e-12)) continue;
    const a = Math.abs(n[0]) >= Math.abs(n[1]) && Math.abs(n[0]) >= Math.abs(n[2]) ? 0 : Math.abs(n[1]) >= Math.abs(n[2]) ? 1 : 2, b = (a + 1) % 3, c = (a + 2) % 3;
    const P = [0, 3, 6].map((k) => [(T[t + k + a] - o[a]) / s, (T[t + k + b] - o[b]) / s, (T[t + k + c] - o[c]) / s]);
    const b0 = Math.max(0, Math.ceil(Math.min(P[0][1], P[1][1], P[2][1]) - 0.5 - 1e-6)), b1 = Math.min(size[b] - 1, Math.floor(Math.max(P[0][1], P[1][1], P[2][1]) - 0.5 + 1e-6));
    const c0 = Math.max(0, Math.ceil(Math.min(P[0][2], P[1][2], P[2][2]) - 0.5 - 1e-6)), c1 = Math.min(size[c] - 1, Math.floor(Math.max(P[0][2], P[1][2], P[2][2]) - 0.5 + 1e-6));
    const D = (P[1][1] - P[0][1]) * (P[2][2] - P[0][2]) - (P[2][1] - P[0][1]) * (P[1][2] - P[0][2]);
    if (Math.abs(D) < 1e-12) continue;
    const push = -0.5 * l / n[a];   // along the axis, half a small cell into the material (measured square to the face)
    const shift = Math.max(-0.75, Math.min(0.75, push));
    for (let j = b0; j <= b1; j++) for (let k = c0; k <= c1; k++) {
      const p = j + 0.5 - P[0][1], q = k + 0.5 - P[0][2];
      const w1 = (p * (P[2][2] - P[0][2]) - (P[2][1] - P[0][1]) * q) / D, w2 = ((P[1][1] - P[0][1]) * q - p * (P[1][2] - P[0][2])) / D;
      if (w1 < -1e-6 || w2 < -1e-6 || w1 + w2 > 1 + 1e-6) continue;
      const d = P[0][0] + w1 * (P[1][0] - P[0][0]) + w2 * (P[2][0] - P[0][0]), base = j * stride[b] + k * stride[c];
      const i1 = Math.floor(d + shift), i0 = Math.floor(d);
      if (i1 >= 0 && i1 < size[a]) mark[base + i1 * stride[a]] |= 1;
      if (i0 >= 0 && i0 < size[a]) mark[base + i0 * stride[a]] |= 2;
    }
  }
  // the outside air, from the top and the sides
  let stack = new Int32Array(1 << 16), top = 0;
  const push = (i) => { if (mark[i]) return; mark[i] = 4; if (top === stack.length) { const g = new Int32Array(stack.length * 2); g.set(stack); stack = g; } stack[top++] = i; };
  for (let j = 0; j < my; j++) for (let i = 0; i < mx; i++) push(i + mx * j + M * (mz - 1));
  for (let k = 0; k < mz; k++) { for (let i = 0; i < mx; i++) { push(i + M * k); push(i + mx * (my - 1) + M * k); } for (let j = 0; j < my; j++) { push(mx * j + M * k); push(mx - 1 + mx * j + M * k); } }
  const around = (i, f) => { const x = i % mx, y = ((i - x) / mx) % my, z = Math.floor(i / M); if (x) f(i - 1); if (x < mx - 1) f(i + 1); if (y) f(i - mx); if (y < my - 1) f(i + mx); if (z) f(i - M); if (z < mz - 1) f(i + M); };
  while (top) around(stack[--top], push);
  const solid = new Uint8Array(nx * ny * nz), full = new Uint8Array(nx * ny * nz), halves = [];
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let n = 0, lx = 0, ly = 0, lz = 0;
    for (let q = 0; q < 8; q++) {
      const at = (i * 2 + (q & 1)) + mx * (j * 2 + ((q >> 1) & 1)) + M * (k * 2 + (q >> 2)), m = mark[at];
      let on = m !== 4;
      if (m === 2) around(at, (b) => { if (mark[b] === 4) on = false; });
      if (on) { n++; lx += (q & 1) * 2 - 1; ly += (q & 2) - 1; lz += (q >> 2) * 2 - 1; }
    }
    const c = i + nx * (j + ny * k); full[c] = n; if (n >= 4) solid[c] = 1;
    if (n === 4) halves.push(c, lx === 4 && i + 1 < nx ? 1 : ly === 4 && j + 1 < ny ? nx : lz === 4 && k + 1 < nz ? nx * ny : 0);
  }
  // a cell half full towards +x, +y or +z with more material beyond is the near side of a body: left open, as the far side's half cell is kept, so bodies keep their size
  for (let q = 0; q < halves.length; q += 2) if (halves[q + 1] && full[halves[q] + halves[q + 1]] >= 4) solid[halves[q]] = 0;
  return solid;
}
