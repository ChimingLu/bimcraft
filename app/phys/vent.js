/* SPDX-License-Identifier: Apache-2.0 */
/**
 * vent.js — natural ventilation of the rooms: air flow through windows and doors driven by wind and warmth (a pressure network). DOM-free. Metres, m³/s, Pa.
 *
 *   solveNetwork({ rooms: [{ id, volume, T }], openings: [{ id, a, b, area, z, height, p }], out: { T } }) → { p: [Pa], flows: [{ id, in, out }], rooms: [{ id, fresh, ach }], residual, ok }
 *        a, b = room index or −1 for outdoors; p = the wind's pressure at an outdoor opening; z = middle above the ground
 *   cpSwami(angle, ratio)            average Cp of an upright wall (Swami & Chandra 1988, ASHRAE Trans. 94:243–266), when there is no wind field
 *   singleSided({ area, height, U, dT })   air change through one open side: de Gids & Phaff 1982 (AIVC; also EN 16798-7)
 *   ventModel(gathered, storeys, { open, doorOpen }) → { rooms, openings, left }      rooms, windows and doors from daylight-bim.js gatherRooms(…, { keep: true })
 *
 * Orifice equation Q = Cd·A·√(2Δp/ρ), Cd = 0.6, straightened near zero. Every opening is cut into four strips up its height, so warm air leaving at the top and
 * cool air entering at the bottom of one window comes out by itself. Newton's method with the flow balance of each room.
 */
const G = 9.81, CD = 0.6, STRIPS = 4, SMALL = 1e-3;
export const density = (t) => 353.05 / (t + 273.15);

export function cpSwami(deg, ratio = 1) {
  const a = Math.abs(((deg % 360) + 540) % 360 - 180) * Math.PI / 180, g = Math.log(ratio), s = Math.sin(a / 2), c = Math.cos(a / 2);
  return 0.6 * Math.log(1.248 - 0.703 * s - 1.175 * Math.sin(a) ** 2 + 0.131 * Math.sin(2 * a * g) ** 3 + 0.769 * c + 0.07 * g * g * s * s + 0.717 * c * c);
}
export const singleSided = ({ area, height, U, dT }) => 0.5 * area * Math.sqrt(0.001 * U * U + 0.0035 * height * Math.abs(dT) + 0.01);

export function solveNetwork({ rooms, openings, out = { T: 25 } }, { tol = 1e-6, max = 200 } = {}) {
  const n = rooms.length, rho = rooms.map((r) => density(r.T)), r0 = density(out.T), strips = [];
  openings.forEach((o, i) => { for (let k = 0; k < STRIPS; k++) strips.push({ o: i, a: o.a, b: o.b, A: o.area / STRIPS, z: o.z + ((k + 0.5) / STRIPS - 0.5) * (o.height || 0), p: o.p || 0 }); });
  const p = new Float64Array(n), used = new Uint8Array(n); for (const s of strips) { if (s.a >= 0) used[s.a] = 1; if (s.b >= 0) used[s.b] = 1; }
  // rooms that no path joins to the outdoors have no pressure of their own: they are held at zero
  const open = new Uint8Array(n); let grow = true;
  while (grow) { grow = false; for (const s of strips) for (const [x, y] of [[s.a, s.b], [s.b, s.a]]) if (y >= 0 && !open[y] && (x < 0 || open[x])) { open[y] = 1; grow = true; } }
  const at = (i, z, P) => (i < 0 ? -r0 * G * z : P[i] - rho[i] * G * z);
  const flow = (s, P) => {   // volume from a to b at the giver's density, kg/s kept as mass
    const d = at(s.a, s.z, P) + (s.a < 0 ? s.p : 0) - at(s.b, s.z, P) - (s.b < 0 ? s.p : 0), r = d >= 0 ? (s.a < 0 ? r0 : rho[s.a]) : (s.b < 0 ? r0 : rho[s.b]), k = CD * s.A * Math.sqrt(2 * r), m = Math.abs(d);
    return m < SMALL ? { q: k * d / Math.sqrt(SMALL), g: k / Math.sqrt(SMALL) } : { q: Math.sign(d) * k * Math.sqrt(m), g: k / (2 * Math.sqrt(m)) };
  };
  const balance = (P) => { const F = new Float64Array(n); for (const s of strips) { const { q } = flow(s, P); if (s.a >= 0) F[s.a] -= q; if (s.b >= 0) F[s.b] += q; } return F; };
  const size = (F) => { let m = 0; for (let i = 0; i < n; i++) if (open[i]) m = Math.max(m, Math.abs(F[i])); return m; };
  let F = balance(p), res = size(F), it = 0;
  for (; it < max && res > tol; it++) {
    const J = Array.from({ length: n }, () => new Float64Array(n + 1));
    for (const s of strips) { const { g } = flow(s, p); if (s.a >= 0) { J[s.a][s.a] += g; if (s.b >= 0) J[s.a][s.b] -= g; } if (s.b >= 0) { J[s.b][s.b] += g; if (s.a >= 0) J[s.b][s.a] -= g; } }
    for (let i = 0; i < n; i++) { if (!open[i]) { J[i].fill(0); J[i][i] = 1; } else J[i][n] = F[i]; }
    const dx = gauss(J, n);
    let step = 1, best = null;
    for (let k = 0; k < 12; k++, step /= 2) { const P = p.map((x, i) => x + step * dx[i]), f = balance(P), r = size(f); if (!best || r < best.r) best = { P, f, r }; if (r < res * (1 - 0.1 * step)) break; }
    p.set(best.P); F = best.f; if (best.r >= res * 0.999999 && it > 60) { res = best.r; break; } res = best.r;
  }
  const flows = openings.map((o) => ({ id: o.id, ab: 0, ba: 0 })), fresh = new Float64Array(n);
  for (const s of strips) { const { q } = flow(s, p); if (q > 0) { flows[s.o].ab += q / (s.a < 0 ? r0 : rho[s.a]); if (s.a < 0 && s.b >= 0) fresh[s.b] += q / r0; } else if (q < 0) { flows[s.o].ba -= q / (s.b < 0 ? r0 : rho[s.b]); if (s.b < 0 && s.a >= 0) fresh[s.a] -= q / r0; } }
  // air that arrives through other rooms counts apart
  const through = new Float64Array(n); for (const s of strips) if (s.a >= 0 && s.b >= 0) { const { q } = flow(s, p); if (q > 0) through[s.b] += q / rho[s.a]; else through[s.a] -= q / rho[s.b]; }
  return { p: [...p], flows, rooms: rooms.map((r, i) => ({ id: r.id, fresh: fresh[i], through: through[i], ach: r.volume > 0 ? fresh[i] * 3600 / r.volume : 0, total: r.volume > 0 ? (fresh[i] + through[i]) * 3600 / r.volume : 0 })), residual: res, ok: res < 1e-3, steps: it };
}

function gauss(M, n) {
  for (let c = 0; c < n; c++) {
    let b = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[b][c])) b = r;
    [M[c], M[b]] = [M[b], M[c]];
    if (Math.abs(M[c][c]) < 1e-14) { M[c][c] = 1; M[c][n] = 0; }
    for (let r = c + 1; r < n; r++) { const k = M[r][c] / M[c][c]; if (k) for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j]; }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let j = r + 1; j < n; j++) s -= M[r][j] * x[j]; x[r] = s / M[r][r]; }
  return x;
}

/** Is a point inside a closed solid: crossings straight up. */
export function inside(T, x, y, z) {
  let n = 0;
  for (let i = 0; i < T.length; i += 9) {
    const ax = T[i] - x, ay = T[i + 1] - y, bx = T[i + 3] - x, by = T[i + 4] - y, cx = T[i + 6] - x, cy = T[i + 7] - y;
    const d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay); if (Math.abs(d) < 1e-12) continue;
    const u = (bx * cy - cx * by) / d, v = (cx * ay - ax * cy) / d, w = 1 - u - v;
    if (u < 0 || v < 0 || w <= 0) continue;
    if (u * T[i + 2] + v * T[i + 5] + w * T[i + 8] > z) n++;
  }
  return (n & 1) === 1;
}
const volumeOf = (T) => { let v = 0; for (let i = 0; i < T.length; i += 9) v += T[i] * (T[i + 4] * T[i + 8] - T[i + 5] * T[i + 7]) + T[i + 1] * (T[i + 5] * T[i + 6] - T[i + 3] * T[i + 8]) + T[i + 2] * (T[i + 3] * T[i + 7] - T[i + 4] * T[i + 6]); return Math.abs(v) / 6; };

/** open = the share of each window's area that opens; doorOpen = inside doors stand open. Doors to outside stay shut. */
export function ventModel(g, { open = 0.3, doorOpen = true, ground = 0 } = {}) {
  const solids = new Map([...g.prods].filter(([, p]) => p.cls === 'IFCSPACE')), index = new Map(g.rooms.map((r, i) => [r.id, i])), openings = [];
  const rooms = g.rooms.map((r) => ({ id: r.id, room: r, volume: volumeOf(solids.get(r.id)?.tr || []), T: 26 }));
  g.rooms.forEach((r, i) => { for (const w of r.windows) openings.push({ id: w.id, kind: 'window', a: -1, b: i, area: w.area * open, z: w.origin[2] - ground, height: 2 * (w.hz || 0.5), at: w.origin, n: w.n }); });
  let left = 0;
  if (doorOpen) for (const [id, p] of g.prods) {
    if (!/^IFCDOOR/.test(p.cls)) continue;
    const { lo, hi } = p.box, e = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]], c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2], z = lo[2] + Math.min(1, e[2] / 2), found = new Set();
    for (let k = 0; k < 16; k++) for (const d of [0.25, 0.45]) { const a = k * Math.PI / 8, r = Math.min(e[0], e[1]) / 2 + d, x = c[0] + Math.cos(a) * r, y = c[1] + Math.sin(a) * r; for (const [sid, s] of solids) { const b = s.box; if (x < b.lo[0] || x > b.hi[0] || y < b.lo[1] || y > b.hi[1] || z < b.lo[2] || z > b.hi[2]) continue; if (inside(s.tr, x, y, z)) found.add(sid); } }
    const R = [...found].map((s) => index.get(s)).filter((x) => x !== undefined);
    if (R.length === 2) openings.push({ id, kind: 'door', a: R[0], b: R[1], area: Math.max(e[0], e[1]) * e[2] * 0.9, z: (lo[2] + hi[2]) / 2 - ground, height: e[2] }); else left++;
  }
  return { rooms, openings, left };
}
