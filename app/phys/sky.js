/* SPDX-License-Identifier: Apache-2.0 */
/**
 * sky.js — the light of many hours added up into one sky, and what each cell gets of it. DOM-free.
 *
 *   SKY   577 patches: Tregenza's rings halved both ways (14 rings of 6° and the zenith cap) → { n, dirs (flat, east / north / up), omega (sr), alt }
 *   perez(sunDir, dni, dhi, dayOfYear) → Float64Array(577)        the sky's radiance, W/m²sr, scaled so a level surface gets exactly `dhi`
 *       Perez, Seals & Michalsky 1993, "All-weather model for sky luminance distribution", Solar Energy 50:235–245 (its Table 1)
 *   skySum(site, hours) → { sky (kWh/m²sr per patch), suns: [{ dir, e: [x, y, z] }], ghi, dhi, beam (kWh/m²), hours }
 *       hours = [{ month, day, hour, tz, dni, dhi, ghi }] each one hour long. The sun's beam is summed as vectors in groups by patch, so a surface that sees
 *       a group gets exactly DNI · cos θ of every hour in it; only the shadow test uses the group's mean direction.
 *   epwHours(epw, picks) · clearHours(site, { months, hours, tz })   the hours to add up: a weather file's, or a clear sky's (Hottel, daylight-bim-sky.js)
 *   await radiation(rays, sensors, sum, { albedo, north }) → { total, beam, sky, ground, svf }  (Float32Array, kWh/m²; svf = sky view factor 0…1)
 * Left out: light reflected between buildings. The ground is level, open and has one reflectance.
 */
import { sunDir } from './sunpath.js';
import { dayOfYear } from '../render/sun.js';
import { clearSky, climateFor } from '../daylight-bim-sky.js';
import { bit } from './rays.js';

const R = Math.PI / 180;
const RINGS = [30, 30, 24, 24, 18, 12, 6];

export const SKY = (() => {
  const dirs = [], omega = [], alt = [], rings = [];
  RINGS.forEach((count, r) => { for (const half of [0, 1]) {
    const a0 = (r * 12 + half * 6) * R, a1 = a0 + 6 * R, n = count * 2, a = Math.asin((Math.sin(a0) + Math.sin(a1)) / 2);
    rings.push({ first: omega.length, n });
    for (let i = 0; i < n; i++) { const az = (i + 0.5) / n * 2 * Math.PI; dirs.push(Math.sin(az) * Math.cos(a), Math.cos(az) * Math.cos(a), Math.sin(a)); omega.push((Math.sin(a1) - Math.sin(a0)) * 2 * Math.PI / n); alt.push(a); }
  } });
  dirs.push(0, 0, 1); omega.push((1 - Math.sin(84 * R)) * 2 * Math.PI); alt.push(Math.PI / 2);
  return Object.freeze({ n: omega.length, dirs: Float64Array.from(dirs), omega: Float64Array.from(omega), alt: Float64Array.from(alt), rings });
})();
// what a level surface gets from each patch per unit radiance: ∫ sin(alt) dΩ, exact for a ring piece
const LEVEL = SKY.omega.map((o, i) => { const z = SKY.dirs[i * 3 + 2]; return i === SKY.n - 1 ? Math.PI * Math.cos(84 * R) ** 2 : o * z; });

export function patchOf(d) {
  const a = Math.asin(Math.max(-1, Math.min(1, d[2]))) / R;
  if (a >= 84) return SKY.n - 1;
  const g = SKY.rings[Math.max(0, Math.min(13, Math.floor(a / 6)))], az = (Math.atan2(d[0], d[1]) / (2 * Math.PI) + 1) % 1;
  return g.first + Math.min(g.n - 1, Math.floor(az * g.n));
}

const BINS = [1.065, 1.23, 1.5, 1.95, 2.8, 4.5, 6.2];
const PEREZ = [
  [1.3525, -0.2576, -0.2690, -1.4366, -0.7670, 0.0007, 1.2734, -0.1233, 2.8000, 0.6004, 1.2375, 1.0000, 1.8734, 0.6297, 0.9738, 0.2809, 0.0356, -0.1246, -0.5718, 0.9938],
  [-1.2219, -0.7730, 1.4148, 1.1016, -0.2054, 0.0367, -3.9128, 0.9156, 6.9750, 0.1774, 6.4477, -0.1239, -1.5798, -0.5081, -1.7812, 0.1080, 0.2624, 0.0672, -0.2190, -0.4285],
  [-1.1000, -0.2515, 0.8952, 0.0156, 0.2782, -0.1812, -4.5000, 1.1766, 24.7219, -13.0812, -37.7000, 34.8438, -5.0000, 1.5218, 3.9229, -2.6204, -0.0156, 0.1597, 0.4199, -0.5562],
  [-0.5484, -0.6654, -0.2672, 0.7117, 0.7234, -0.6219, -5.6812, 2.6297, 33.3389, -18.3000, -62.2500, 52.0781, -3.5000, 0.0016, 1.1477, 0.1062, 0.4659, -0.3296, -0.0876, -0.0329],
  [-0.6000, -0.3566, -2.5000, 2.3250, 0.2937, 0.0496, -5.6812, 1.8415, 21.0000, -4.7656, -21.5906, 7.2492, -3.5000, -0.1554, 1.4062, 0.3988, 0.0032, 0.0766, -0.0656, -0.1294],
  [-1.0156, -0.3670, 1.0078, 1.4051, 0.2875, -0.5328, -3.8500, 3.3750, 14.0000, -0.9999, -7.1406, 7.5469, -3.4000, -0.1078, -1.0750, 1.5702, -0.0672, 0.4016, 0.3017, -0.4844],
  [-1.0000, 0.0211, 0.5025, -0.5119, -0.3000, 0.1922, 0.7023, -1.6317, 19.0000, -5.0000, 1.2438, -1.9094, -4.0000, 0.0250, 0.3844, 0.2656, 1.0468, -0.3788, -2.4517, 1.4656],
  [-1.0500, 0.0289, 0.4260, 0.3590, -0.3250, 0.1156, 0.7781, 0.0025, 31.0625, -14.5000, -46.1148, 55.3750, -7.2312, 0.4050, 13.3500, 0.6234, 1.5000, -0.6426, 1.8564, 0.5636],
];

/** sun: a unit vector east / north / up, above the horizon. */
export function perez(sun, dni, dhi, n) {
  const out = new Float64Array(SKY.n);
  if (!(dhi > 0)) return out;
  const z = Math.acos(Math.max(0.01, Math.min(1, sun[2]))), zd = z / R;
  const eps = ((dhi + dni) / dhi + 1.041 * z ** 3) / (1 + 1.041 * z ** 3), m = 1 / (Math.cos(z) + 0.15 * (93.885 - zd) ** -1.253);
  const delta = Math.max(0.01, Math.min(0.6, dhi * m / (1367 * (1 + 0.033 * Math.cos(2 * Math.PI * n / 365)))));
  let b = BINS.findIndex((x) => eps < x); if (b < 0) b = 7;
  const x = PEREZ[b], par = (k) => x[k] + x[k + 1] * z + delta * (x[k + 2] + x[k + 3] * z);
  const A = par(0), B = par(4), E = par(16);
  const C = b ? par(8) : Math.exp((delta * (x[8] + x[9] * z)) ** x[10]) - x[11], D = b ? par(12) : -Math.exp(delta * (x[12] + x[13] * z)) + x[14] + delta * x[15];
  let level = 0;
  for (let i = 0; i < SKY.n; i++) {
    const up = SKY.dirs[i * 3 + 2], c = Math.max(-1, Math.min(1, SKY.dirs[i * 3] * sun[0] + SKY.dirs[i * 3 + 1] * sun[1] + up * sun[2])), g = Math.acos(c);
    out[i] = Math.max(0, (1 + A * Math.exp(B / Math.max(up, 0.01))) * (1 + C * Math.exp(D * g) + E * c * c));
    level += out[i] * LEVEL[i];
  }
  if (!(level > 0)) return out.fill(dhi / Math.PI);
  for (let i = 0; i < SKY.n; i++) out[i] *= dhi / level;
  return out;
}

export function skySum(site, hours) {
  const sky = new Float64Array(SKY.n), groups = new Map(), flat = { ...site, north: [0, 1] };
  let ghi = 0, dhi = 0, beam = 0, count = 0;
  for (const h of hours) {
    if (!(h.dni > 0) && !(h.dhi > 0)) continue;
    const s = sunDir(flat, h);
    count++;
    const up = s.dir[2] > 0.01, d = h.dhi / 1000;
    if (d > 0) { const p = up ? perez(s.dir, h.dni, h.dhi, dayOfYear(h.month, h.day)) : null; for (let i = 0; i < SKY.n; i++) sky[i] += p ? p[i] / 1000 : d / Math.PI; dhi += d; }
    if (up && h.dni > 0) {
      const k = patchOf(s.dir), e = h.dni / 1000, g = groups.get(k) || [0, 0, 0];
      for (let j = 0; j < 3; j++) g[j] += e * s.dir[j];
      groups.set(k, g); beam += e * s.dir[2];
    }
    ghi += (h.ghi ?? (h.dhi + (up ? h.dni * s.dir[2] : 0))) / 1000;
  }
  return { sky, suns: [...groups.values()].map((e) => { const l = Math.hypot(...e); return { e, dir: e.map((x) => x / l) }; }), ghi, dhi, beam, hours: count };
}

export const epwHours = (epw, picks) => Array.from(picks, (i) => ({ month: epw.month[i], day: epw.day[i], hour: epw.hour[i], tz: epw.tz, dni: epw.dni[i], dhi: epw.dhi[i], ghi: epw.ghi[i] }));

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export function clearHours(site, { months = [1, 12], hours = [0, 24], tz = Math.round(site.lon / 15) } = {}) {
  const out = [], flat = { ...site, north: [0, 1] };
  for (let m = 1; m <= 12; m++) {
    if (!(months[0] <= months[1] ? m >= months[0] && m <= months[1] : m >= months[0] || m <= months[1])) continue;
    for (let day = 1; day <= DAYS[m - 1]; day++) for (let h = 0.5; h < 24; h++) {
      if (h < hours[0] || h > hours[1]) continue;
      const s = sunDir(flat, { month: m, day, hour: h, tz });
      if (!s.up) continue;
      const c = clearSky(dayOfYear(m, day), s.dir[2], { climate: climateFor(site.lat, m), altitudeKm: Math.max(0, (site.elevation || 0) / 1000) });
      out.push({ month: m, day, hour: h, tz, dni: c.Gbn, dhi: c.Gdh, ghi: c.Gbh + c.Gdh });
    }
  }
  return out;
}

export async function radiation(rays, sensors, sum, { albedo = 0.2, north = [0, 1], signal, onProgress } = {}) {
  const E = [north[1], -north[0]], turn = (x, y, z) => [E[0] * x + north[0] * y, E[1] * x + north[1] * y, z];
  const S = sum.suns.map((s) => ({ dir: turn(...s.dir), e: turn(...s.e) })), dirs = [];
  for (let i = 0; i < SKY.n; i++) dirs.push(...turn(SKY.dirs[i * 3], SKY.dirs[i * 3 + 1], SKY.dirs[i * 3 + 2]));
  for (const s of S) dirs.push(...s.dir);
  const D = dirs.length / 3, n = sensors.n, bits = await rays.visible(sensors, dirs, { signal, onProgress });
  const out = { total: new Float32Array(n), beam: new Float32Array(n), sky: new Float32Array(n), ground: new Float32Array(n), svf: new Float32Array(n) };
  for (let i = 0; i < n; i++) {
    const nx = sensors.nrm[i * 3], ny = sensors.nrm[i * 3 + 1], nz = sensors.nrm[i * 3 + 2];
    let sky = 0, beam = 0, vf = 0;
    for (let k = 0; k < SKY.n; k++) if (bit(bits, D, i, k)) {
      const w = nz > 0.9999 ? LEVEL[k] : SKY.omega[k] * Math.max(0, nx * dirs[k * 3] + ny * dirs[k * 3 + 1] + nz * dirs[k * 3 + 2]);
      sky += sum.sky[k] * w; vf += w;
    }
    S.forEach((s, j) => { if (bit(bits, D, i, SKY.n + j)) beam += Math.max(0, nx * s.e[0] + ny * s.e[1] + nz * s.e[2]); });
    const ground = sum.ghi * albedo * (1 - nz) / 2;
    out.sky[i] = sky; out.beam[i] = beam; out.ground[i] = ground; out.total[i] = sky + beam + ground; out.svf[i] = vf / Math.PI;
  }
  return out;
}
