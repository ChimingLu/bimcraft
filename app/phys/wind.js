/* SPDX-License-Identifier: Apache-2.0 */
/**
 * wind.js — quick wind round the design: runs the directions, reads the fields at the cells, and joins them with a year's wind. DOM-free.
 *
 *   inflowOf(grid, z0) → { prof, nuz (lattice speeds and viscosities by level), k }            u_lattice = k · u / u(10 m)
 *   await runWind(scene, { directions, north, z0, cells, solver, onProgress, signal }) → [{ azimuth, grid facts, at(p) …}]   see below
 *       solver(job, { signal, onProgress }) → mean field; job = the arguments of lbm-job.js windRun
 *   field(grid, mean, z0) → { speed(p), vec(p), cp(p, n), drift }         p in scene metres; speeds are shares of the wind at 10 m over the site
 *   windAt(sensors, f) → Float32Array     speed ratio at each cell (NaN inside a solid)
 *   pressureAt(sensors, f) → Float32Array   Cp on each outside cell, referred to the approaching wind at the top of the design
 *   section(f, { offset, vertical, count }) · streamlines(f, { count }) → pictures of the flow
 *   exceedance(ratios by direction, rose, factor, limit) → Float32Array     the share of the year over `limit` m/s at each cell
 *   classify(ratios, rose, factor, criteria) → { cls (Uint8Array), worst }
 *   percentile speeds, rose sectors and directions are matched by the nearest angle
 *
 * Quick wind is for comparing designs: steady approach flow, no gusts, cells of a metre or more. It is not an environmental-impact wind report.
 */
import { windGrid, logWind } from './wind-grid.js';
import { SPEED, NU, plan } from './lbm3d.js';

export function inflowOf(grid, z0) {
  const u = logWind({ z0 }), top = u((grid.nz - 0.5) * grid.h), k = SPEED / top;
  // the mixing the approaching wind brings with it: the log layer's eddy viscosity 0.4 · u* · z. With it the profile keeps its shape over open ground
  // (without it the wind at 1.5 m loses a third of its speed before it reaches the design)
  const star = 0.4 / Math.log((10 + z0) / z0);
  return { prof: Float32Array.from({ length: grid.nz }, (_, i) => k * u((i + 0.5) * grid.h)), nuz: Float32Array.from({ length: grid.nz }, (_, i) => NU + 0.4 * star * k * (i + 0.5)), k };
}

export async function runWind(scene, { directions = [0], north = [0, 1], z0 = 0.5, cells = 250000, reach, solver, onProgress = () => {}, onDirection = async () => {}, signal = null, passes, mean } = {}) {
  const out = [];
  let done = 0;
  const part = new Float64Array(directions.length), tell = () => onProgress(part.reduce((s, x) => s + x, 0) / directions.length, done);
  const one = async (azimuth, i) => {
    const grid = windGrid(scene, { azimuth, north, cells, ...(reach ? { reach } : {}) }), { prof, nuz, k } = inflowOf(grid, z0), steps = plan(grid, { ...(passes ? { passes } : {}), ...(mean ? { mean } : {}) });
    const m = await solver({ nx: grid.nx, ny: grid.ny, nz: grid.nz, solid: grid.solid, inflow: prof, nuz, z0: z0 / grid.h, ...steps }, { signal, onProgress: (p) => { part[i] = p; tell(); } });
    if (!m || signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
    const f = field(grid, m, z0, k);
    if (f.broken) throw Object.assign(new Error('diverged'), { code: 'diverged' });
    out[i] = await onDirection(f, i) ?? f;
    part[i] = 1; done++; tell();
  };
  if (solver.parallel > 1) { let next = 0; await Promise.all(Array.from({ length: Math.min(solver.parallel, directions.length) }, async () => { while (next < directions.length) { const i = next++; await one(directions[i], i); } })); } else for (let i = 0; i < directions.length; i++) await one(directions[i], i);
  return out;
}

export function field(grid, m, z0, k) {
  const { nx, ny, nz, h, solid, frame } = grid, u = logWind({ z0 });
  const at = (i, j, l) => i + nx * (j + ny * l);
  let broken = false;
  for (let c = 0; c < solid.length; c += 97) if (!solid[c] && !Number.isFinite(m[c * 5 + 3])) broken = true;
  const uH = k * u(grid.H), ref = (() => { let s = 0, n = 0; const i = 2; for (let j = 0; j < ny; j++) for (let l = Math.floor(nz / 3); l < nz; l++) { const c = at(i, j, l); if (!solid[c]) { s += m[c * 5 + 4]; n++; } } return s / n; })();
  /** the mean of the open cells round a place, by distance; null where all are solid */
  const mix = (q, z, ch) => {
    const fx = Math.max(0, Math.min(nx - 1.001, (q[0] - grid.x0) / h - 0.5)), fy = Math.max(0, Math.min(ny - 1.001, (q[1] - grid.y0) / h - 0.5)), fz = Math.max(0, Math.min(nz - 1.001, z / h - 0.5));
    const i = Math.floor(fx), j = Math.floor(fy), l = Math.floor(fz), a = fx - i, b = fy - j, c = fz - l, out = ch.map(() => 0);
    let w = 0;
    for (let e = 0; e < 8; e++) {
      const s = at(i + (e & 1), j + ((e >> 1) & 1), l + (e >> 2)), ww = (e & 1 ? a : 1 - a) * ((e >> 1) & 1 ? b : 1 - b) * (e >> 2 ? c : 1 - c);
      if (solid[s] || ww <= 0) continue;
      w += ww; ch.forEach((x, n) => { out[n] += ww * m[s * 5 + x]; });
    }
    return w > 1e-3 ? out.map((x) => x / w) : null;
  };
  const low = (z) => (z < h / 2 ? Math.log((z + z0) / z0) / Math.log((h / 2 + z0) / z0) : 1);   // below the middle of the lowest cell: the log law down to the ground
  const inBox = (q, z) => q[0] >= grid.x0 && q[0] <= grid.x0 + nx * h && q[1] >= grid.y0 && q[1] <= grid.y0 + ny * h && z >= 0 && z <= nz * h;
  return {
    grid, broken, azimuth: frame.azimuth, uH: uH / k, mean: m, k, ref, ground: grid.ground,
    speed(q, z) { if (!inBox(q, z)) return u(z); const s = mix(q, z, [3]); return s ? s[0] * low(z) / k : NaN; },
    vec(q, z) { if (!inBox(q, z)) return null; const s = mix(q, z, [0, 1, 2]); return s ? s.map((x) => x * low(z) / k) : null; },
    cp(q, z) { const s = mix(q, z, [4]); return s ? ((s[0] - ref) / 3) / (0.5 * uH * uH) : NaN; },
  };
}

export function windAt(sensors, f, ground) {
  const out = new Float32Array(sensors.n);
  for (let i = 0; i < sensors.n; i++) out[i] = f.speed(f.grid.frame.to([sensors.pts[i * 3], sensors.pts[i * 3 + 1]]), sensors.pts[i * 3 + 2] - ground);
  return out;
}
export function pressureAt(sensors, f, ground) {
  const out = new Float32Array(sensors.n), d = f.grid.h;
  for (let i = 0; i < sensors.n; i++) {
    let v = NaN;
    for (const k of [0.75, 1.25, 1.75]) { const x = sensors.pts[i * 3] + sensors.nrm[i * 3] * d * k, y = sensors.pts[i * 3 + 1] + sensors.nrm[i * 3 + 1] * d * k, z = sensors.pts[i * 3 + 2] + sensors.nrm[i * 3 + 2] * d * k - ground; if (z < 0) continue; v = f.cp(f.grid.frame.to([x, y]), z); if (Number.isFinite(v)) break; }
    out[i] = v;
  }
  return out;
}

/** An upright slice along the wind through the design's middle (moved `offset` m to the side): cells of { tris, value } in scene metres. */
export function section(f, ground, { offset = 0, max = 6000 } = {}) {
  const g = f.grid, j = Math.max(0, Math.min(g.ny - 1, Math.round((offset - g.y0) / g.h - 0.5))), s = Math.max(1, Math.ceil(Math.sqrt(g.nx * g.nz / max))), tris = [], value = [], cell = [], y = g.y0 + (j + 0.5) * g.h;
  for (let l = 0; l + s <= g.nz; l += s) for (let i = 0; i + s <= g.nx; i += s) {
    const c = i + (s >> 1) + g.nx * (j + g.ny * (l + (s >> 1)));
    if (g.solid[c]) continue;
    const a = g.frame.from([g.x0 + i * g.h, y]), b = g.frame.from([g.x0 + (i + s) * g.h, y]), z0 = ground + l * g.h, z1 = z0 + s * g.h, n = value.length;
    tris.push(a[0], a[1], z0, b[0], b[1], z0, b[0], b[1], z1, a[0], a[1], z0, b[0], b[1], z1, a[0], a[1], z1); cell.push(n, n); value.push(f.mean[c * 5 + 3] / f.k);
  }
  return { kind: 'section', n: value.length, tris: Float32Array.from(tris), cell: Uint32Array.from(cell), value: Float32Array.from(value) };
}

/** Lines that follow the mean wind, from a grid of starts upwind: [{ pts: [x, y, z …] scene metres, v: [speed ratio…] }] */
export function streamlines(f, ground, { count = 120, steps = 600 } = {}) {
  const g = f.grid, { H } = g, out = [], b = [Infinity, -Infinity];
  for (let k = 0; k < g.nz; k++) for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) if (g.solid[i + g.nx * (j + g.ny * k)]) { const y = g.y0 + (j + 0.5) * g.h; b[0] = Math.min(b[0], y); b[1] = Math.max(b[1], y); }
  const rows = Math.max(3, Math.round(Math.sqrt(count / 3))), cols = Math.ceil(count / rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    let p = [g.x0 + g.h, b[0] - 0.6 * H + (c + 0.5) / cols * (b[1] - b[0] + 1.2 * H), Math.max(1.5, (r + 0.35) / rows * 1.3 * H)];
    const pts = [], v = [];
    for (let s = 0; s < steps; s++) {
      const a = f.vec([p[0], p[1]], p[2]); if (!a) break;
      const l = Math.hypot(...a); if (l < 0.01) break;
      const w = g.frame.from(p); pts.push(w[0], w[1], p[2] + ground); v.push(l);
      const half = [0, 1, 2].map((k) => p[k] + a[k] / l * g.h * 0.35), m = f.vec([half[0], half[1]], Math.max(0.1, half[2])); if (!m) break;
      const ml = Math.hypot(...m); if (ml < 0.01) break;
      p = [0, 1, 2].map((k) => p[k] + m[k] / ml * g.h * 0.7); p[2] = Math.max(0.1, p[2]);
      if (p[0] > g.x0 + (g.nx - 1) * g.h || p[2] > (g.nz - 1) * g.h) break;
    }
    if (pts.length > 6) out.push({ pts: Float32Array.from(pts), v: Float32Array.from(v) });
  }
  return out;
}

const gap = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
/** Which computed direction stands for each sector of the rose. */
export const nearest = (directions, sectors) => Array.from({ length: sectors }, (_, s) => { let b = 0; directions.forEach((d, i) => { if (gap(d, s * 360 / sectors) < gap(directions[b], s * 360 / sectors) - 1e-9) b = i; }); return b; });

export function exceedance(ratios, directions, rose, factor, limit) {
  const n = ratios[0].length, out = new Float32Array(n), map = nearest(directions, rose.sectors);
  const sorted = rose.speeds.map((l) => Float64Array.from(l).sort());
  const over = (l, v) => { let a = 0, b = l.length; while (a < b) { const m = (a + b) >> 1; if (l[m] > v) b = m; else a = m + 1; } return l.length - a; };
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let s = 0; s < rose.sectors; s++) { const r = ratios[map[s]][i] * factor; if (Number.isNaN(r)) { sum = NaN; break; } if (r > 0) sum += over(sorted[s], limit / r); }
    out[i] = sum / Math.max(1, rose.total);
  }
  return out;
}

/** criteria: rules-wind.json. 'bands' = one speed, the share of time decides; 'ladder' = one share, the speed decides. cls 255 = inside a building. */
export function classify(ratios, directions, rose, factor, cr) {
  const n = ratios[0].length, cls = new Uint8Array(n), last = cr.classes.length - 1;
  if (cr.kind === 'bands') { const e = exceedance(ratios, directions, rose, factor, cr.speed); for (let i = 0; i < n; i++) { cls[i] = Number.isNaN(e[i]) ? 255 : last; for (let c = 0; c < last; c++) if (e[i] < cr.classes[c].below) { cls[i] = c; break; } } } else {
    cls.fill(last);
    for (let c = last - 1; c >= 0; c--) { const e = exceedance(ratios, directions, rose, factor, cr.classes[c].speed); for (let i = 0; i < n; i++) { if (Number.isNaN(e[i])) cls[i] = 255; else if (e[i] < cr.share) cls[i] = c; } }
  }
  const d = exceedance(ratios, directions, rose, factor, cr.danger.speed), danger = new Uint8Array(n);
  for (let i = 0; i < n; i++) danger[i] = d[i] >= cr.danger.share ? 1 : 0;
  return { cls, danger };
}
/** The year's mean speed at each cell, m/s. */
export function meanSpeed(ratios, directions, rose, factor) {
  const map = nearest(directions, rose.sectors), n = ratios[0].length, out = new Float32Array(n);
  for (let i = 0; i < n; i++) { let v = 0; for (let s = 0; s < rose.sectors; s++) v += rose.freq[s] * rose.mean[s] * ratios[map[s]][i]; out[i] = v * factor; }
  return out;
}
