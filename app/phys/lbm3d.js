/* SPDX-License-Identifier: Apache-2.0 */
/**
 * lbm3d.js — air round buildings by the lattice Boltzmann method, on the processor. DOM-free. lbm3d-wgsl.js is the same scheme on the graphics card.
 *
 * Scheme: D3Q19, populations after collision kept, pulled from the neighbours; regularised collision (Latt & Chopard 2006, Math. Comput. Simul. 72:165–168)
 * with Smagorinsky's eddy viscosity from the local non-equilibrium stress (Hou et al. 1996). Lattice units throughout: cell = step = 1, sound² = 1/3.
 * Edges of the box: inflow profile at x = 0, pressure outlet at the last x, free slip at the sides and the top, half-way bounce-back at solid cells, and at
 * the ground free slip with the drag of a rough wall (log law: Cd = (0.4 / ln((½ + z0)/z0))²) taken from the lowest cell, or bounce-back.
 *
 *   C, W, OPP, MIRROR_Y, MIRROR_Z                 the 19 directions, weights, opposites and mirror images
 *   createLbm({ nx, ny, nz, solid, inflow (nz speeds), nu, cs, ground: 'drag' | 'wall' | 'slip', z0 (cells), lid, closed }) → solver
 *       lid = speed of a moving top wall along x; closed = no inflow or outlet (x ends are free slip)
 *   solver.step(n) · solver.startMean() · solver.mean() → { u (Float32Array ×3), speed, rho }  ·  solver.macro() → { rho, u } now  ·  solver.mass()
 *   plan(grid, { uRef, maxSteps }) → { speed, warm, count }     how long to run: the air passes the box `warm` + `count` steps
 */
export const C = Object.freeze([[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [1, 1, 0], [-1, -1, 0], [1, -1, 0], [-1, 1, 0], [1, 0, 1], [-1, 0, -1], [1, 0, -1], [-1, 0, 1], [0, 1, 1], [0, -1, -1], [0, 1, -1], [0, -1, 1]]);
export const W = Object.freeze(C.map((c) => { const n = c.filter(Boolean).length; return n === 0 ? 1 / 3 : n === 1 ? 1 / 18 : 1 / 36; }));
const find = (x, y, z) => C.findIndex((c) => c[0] === x && c[1] === y && c[2] === z);
export const OPP = Object.freeze(C.map((c) => find(-c[0], -c[1], -c[2])));
export const MIRROR_X = Object.freeze(C.map((c) => find(-c[0], c[1], c[2])));
export const MIRROR_Y = Object.freeze(C.map((c) => find(c[0], -c[1], c[2])));
export const MIRROR_Z = Object.freeze(C.map((c) => find(c[0], c[1], -c[2])));
export const SPEED = 0.08;          // the fastest inflow in lattice units: Mach 0.14
export const NU = 2e-5, CS = 0.16;  // what is left below the eddy viscosity; Smagorinsky's constant

export function plan(grid, { passes = 1.5, mean = 1.5, speed = SPEED } = {}) { const pass = grid.nx / speed; return { warm: Math.round(pass * passes), count: Math.round(pass * mean) }; }
export const dragOf = (z0) => (0.4 / Math.log((0.5 + z0) / z0)) ** 2;

export function createLbm({ nx, ny, nz, solid, inflow = null, nu = NU, nuz = null, cs = CS, ground = 'drag', z0 = 0.1, lid = 0, closed = false, rho0 = 1, start = null }) {
  const N = nx * ny * nz, Q = 19, Cd = ground === 'drag' ? dragOf(z0) : 0;
  let f = new Float32Array(N * Q), g = new Float32Array(N * Q);
  const prof = inflow || new Float32Array(nz), F = new Float64Array(Q), tauz = Float64Array.from({ length: nz }, (_, k) => 3 * (nuz ? nuz[k] : nu) + 0.5), smag = 18 * Math.SQRT2 * cs * cs;
  let sum = null, samples = 0;
  const eq = (q, r, x, y, z) => { const c = C[q], cu = 3 * (c[0] * x + c[1] * y + c[2] * z); return W[q] * r * (1 + cu + 0.5 * cu * cu - 1.5 * (x * x + y * y + z * z)); };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const c = i + nx * (j + ny * k), u = start ? start(i, j, k) : [solid[c] ? 0 : prof[k], 0, 0]; for (let q = 0; q < Q; q++) f[q * N + c] = eq(q, rho0, ...u); }
  const cx = Int32Array.from(C, (c) => c[0]), cy = Int32Array.from(C, (c) => c[1]), cz = Int32Array.from(C, (c) => c[2]), w = Float64Array.from(W);
  const off = Int32Array.from(C, (c) => -(c[0] + nx * (c[1] + ny * c[2])));
  const wallZ0 = ground === 'wall', topWall = lid !== 0;

  function pull(q, i, j, k, c) {
    let qq = q, x = i - cx[q], y = j - cy[q], z = k - cz[q];
    if (x < 0 || x >= nx) { if (!closed) return f[q * N + c]; qq = MIRROR_X[qq]; x = i; }
    if (y < 0 || y >= ny) { qq = MIRROR_Y[qq]; y = j; }
    if (z < 0) { if (wallZ0) return f[OPP[q] * N + c]; qq = MIRROR_Z[qq]; z = k; }
    if (z >= nz) { if (topWall) return f[OPP[q] * N + c] + 6 * w[q] * cx[q] * lid; qq = MIRROR_Z[qq]; z = k; }
    const s = x + nx * (y + ny * z);
    return solid[s] ? f[OPP[q] * N + c] : f[qq * N + s];
  }
  function moments(a, c) { let r = 0, x = 0, y = 0, z = 0; for (let q = 0; q < Q; q++) { const v = a[q * N + c]; r += v; x += v * cx[q]; y += v * cy[q]; z += v * cz[q]; } return [r, x / r, y / r, z / r]; }

  function once() {
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = i + nx * (j + ny * k), tau0 = tauz[k];
      if (solid[c]) continue;
      if (!closed && (i === 0 || i === nx - 1)) {
        const s = i === 0 ? c + 1 : c - 1;
        let r = rho0, ux = prof[k], uy = 0, uz = 0;
        if (!solid[s]) { const m = moments(f, s); if (i === 0) r = m[0]; else { ux = Math.max(0, m[1]); uy = m[2]; uz = m[3]; } }
        for (let q = 0; q < Q; q++) g[q * N + c] = eq(q, r, ux, uy, uz);
        if (sum) addMean(c, r, ux, uy, uz);
        continue;
      }
      const inner = i > 0 && i < nx - 1 && j > 0 && j < ny - 1 && k > 0 && k < nz - 1;
      for (let q = 0; q < Q; q++) { const s = c + off[q]; F[q] = inner ? (solid[s] ? f[OPP[q] * N + c] : f[q * N + s]) : pull(q, i, j, k, c); }
      const F1 = F[1], F2 = F[2], F3 = F[3], F4 = F[4], F5 = F[5], F6 = F[6], F7 = F[7], F8 = F[8], F9 = F[9], F10 = F[10], F11 = F[11], F12 = F[12], F13 = F[13], F14 = F[14], F15 = F[15], F16 = F[16], F17 = F[17], F18 = F[18];
      const r = F[0] + F1 + F2 + F3 + F4 + F5 + F6 + F7 + F8 + F9 + F10 + F11 + F12 + F13 + F14 + F15 + F16 + F17 + F18, ri = 1 / r;
      const x = (F1 - F2 + F7 - F8 + F9 - F10 + F11 - F12 + F13 - F14) * ri, y = (F3 - F4 + F7 - F8 - F9 + F10 + F15 - F16 + F17 - F18) * ri, z = (F5 - F6 + F11 - F12 - F13 + F14 + F15 - F16 - F17 + F18) * ri;
      // the non-equilibrium stress: Σ c c f − ρ(u u + 1/3)
      const t = r / 3;
      const xx = F1 + F2 + F7 + F8 + F9 + F10 + F11 + F12 + F13 + F14 - r * x * x - t, yy = F3 + F4 + F7 + F8 + F9 + F10 + F15 + F16 + F17 + F18 - r * y * y - t, zz = F5 + F6 + F11 + F12 + F13 + F14 + F15 + F16 + F17 + F18 - r * z * z - t;
      const xy = F7 + F8 - F9 - F10 - r * x * y, xz = F11 + F12 - F13 - F14 - r * x * z, yz = F15 + F16 - F17 - F18 - r * y * z;
      const P = Math.sqrt(xx * xx + yy * yy + zz * zz + 2 * (xy * xy + xz * xz + yz * yz));
      const tau = 0.5 * (tau0 + Math.sqrt(tau0 * tau0 + smag * P * ri)), keep = 1 - 1 / tau;
      const uu = 1.5 * (x * x + y * y + z * z), tr = (xx + yy + zz) / 3;
      let fx = 0, fy = 0;
      if (k === 0 && Cd) { const s = Cd * r * Math.sqrt(x * x + y * y); fx = -s * x; fy = -s * y; }
      for (let q = 0; q < Q; q++) {
        const a = cx[q], b = cy[q], d = cz[q], cu = 3 * (a * x + b * y + d * z);
        const pi = a * a * xx + b * b * yy + d * d * zz + 2 * (a * b * xy + a * d * xz + b * d * yz) - tr;
        g[q * N + c] = w[q] * (r * (1 + cu + 0.5 * cu * cu - uu) + keep * 4.5 * pi + 3 * (a * fx + b * fy));
      }
      if (sum) addMean(c, r, x, y, z);
    }
    if (sum) samples++;
    const s = f; f = g; g = s;
  }
  function addMean(c, r, x, y, z) { sum[c * 5] += x; sum[c * 5 + 1] += y; sum[c * 5 + 2] += z; sum[c * 5 + 3] += Math.sqrt(x * x + y * y + z * z); sum[c * 5 + 4] += r - 1; }
  return {
    nx, ny, nz, N,
    step(n = 1) { for (let i = 0; i < n; i++) once(); },
    startMean() { sum = new Float32Array(N * 5); samples = 0; },
    mean() { const out = new Float32Array(N * 5), d = 1 / Math.max(1, samples); for (let i = 0; i < out.length; i++) out[i] = sum[i] * d; for (let c = 0; c < N; c++) if (!solid[c]) out[c * 5 + 4] += 1; return out; },
    macro() { const out = new Float32Array(N * 4); for (let c = 0; c < N; c++) if (!solid[c]) out.set(moments(f, c), c * 4); return out; },
    mass() { let m = 0; for (let c = 0; c < N; c++) if (!solid[c]) for (let q = 0; q < Q; q++) m += f[q * N + c]; return m; },
  };
}
