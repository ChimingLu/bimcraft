/* SPDX-License-Identifier: Apache-2.0 */
/**
 * comfort.js — thermal comfort outdoors (UTCI) and indoors (PMV / PPD, adaptive). DOM-free.
 *
 *   utci(ta, tr, v10, rh) → °C (NaN outside −50 … 50 °C or −30 … 70 K of radiant excess; wind held to 0.5 … 17 m/s)       stress(u) → 0 … 9 (4 cold classes… 5 = none)
 *   pmv({ ta, tr, v, rh, met, clo, wme }) → { pmv, ppd }        ISO 7730:2005, Annex D      category(pmv) → 'A' | 'B' | 'C' | 'out'
 *   runningMean(epw) → Float32Array(365) outdoor running mean (α = 0.8)      adaptive(to, trm) → { neutral, lo80, hi80, lo90, hi90, inside }      ASHRAE 55 adaptive model
 *   await outdoorBase(rays, sensors, { north }) → { share (sky seen, by solid angle), bits }                       what a standing person sees, once per place
 *   radiantTemperature({ ta, ir, ghi, dni, dhi, sinAlt, share, sun, albedo }) → °C                               see the notes at the function
 *   outdoorMap(base, epw, picks, { wind(i, hourIndex) → m/s at 1.5 m, site, albedo }) → { mean, hot (share of the hours over 32 °C), over38, n }
 */
import { UTCI_TERMS } from './utci-table.js';
import { SKY, patchOf } from './sky.js';
import { sunDir } from './sunpath.js';
import { bit } from './rays.js';

const R = Math.PI / 180, SIGMA = 5.670374e-8;
const G = [-2836.5744, -6028.076559, 19.54263612, -0.02737830188, 0.000016261698, 7.0229056e-10, -1.8680009e-13];
const satKPa = (t) => { const k = t + 273.15; let s = 2.7150305 * Math.log(k); for (let i = 0; i < 7; i++) s += G[i] * k ** (i - 2); return Math.exp(s) / 1000; };   // ITS-90 (Hardy 1998)

const POW = [new Float64Array(7), new Float64Array(7), new Float64Array(7), new Float64Array(7)];
const A0 = Uint8Array.from(UTCI_TERMS, (t) => t[0]), A1 = Uint8Array.from(UTCI_TERMS, (t) => t[1]), A2 = Uint8Array.from(UTCI_TERMS, (t) => t[2]), A3 = Uint8Array.from(UTCI_TERMS, (t) => t[3]), K = Float64Array.from(UTCI_TERMS, (t) => t[4]);
export function utci(ta, tr, v10, rh) {
  const d = tr - ta, v = Math.max(0.5, Math.min(17, v10));
  if (!(ta >= -50 && ta <= 50 && d >= -30 && d <= 70 && rh >= 0)) return NaN;
  const x = [ta, v, d, satKPa(ta) * Math.min(100, rh) / 100];
  for (let i = 0; i < 4; i++) { const p = POW[i]; p[0] = 1; for (let k = 1; k < 7; k++) p[k] = p[k - 1] * x[i]; }
  let s = ta;
  for (let i = 0; i < K.length; i++) s += K[i] * POW[0][A0[i]] * POW[1][A1[i]] * POW[2][A2[i]] * POW[3][A3[i]];
  return s;
}
export const STRESS = Object.freeze([-40, -27, -13, 0, 9, 26, 32, 38, 46]);
export const stress = (u) => { let i = 0; while (i < 9 && u > STRESS[i]) i++; return i; };

export function pmv({ ta, tr = ta, v = 0.1, rh = 50, met = 1.2, clo = 0.5, wme = 0 }) {
  const pa = rh * 10 * Math.exp(16.6536 - 4030.183 / (ta + 235)), icl = 0.155 * clo, m = met * 58.15, w = wme * 58.15, mw = m - w;
  const fcl = icl <= 0.078 ? 1 + 1.29 * icl : 1.05 + 0.645 * icl, hcf = 12.1 * Math.sqrt(v), taa = ta + 273, tra = tr + 273;
  const tcla = taa + (35.5 - ta) / (3.5 * (6.45 * icl + 0.1)), p1 = icl * fcl, p2 = p1 * 3.96, p3 = p1 * 100, p4 = p1 * taa, p5 = 308.7 - 0.028 * mw + p2 * (tra / 100) ** 4;
  let xn = tcla / 100, xf = tcla / 50, hc = hcf, n = 0;
  while (Math.abs(xn - xf) > 0.00015) {
    xf = (xf + xn) / 2;
    const hcn = 2.38 * Math.abs(100 * xf - taa) ** 0.25; hc = Math.max(hcf, hcn);
    xn = (p5 + p4 * hc - p2 * xf ** 4) / (100 + p3 * hc);
    if (++n > 150) return { pmv: NaN, ppd: NaN };
  }
  const tcl = 100 * xn - 273;
  const loss = 3.05e-3 * (5733 - 6.99 * mw - pa) + (mw > 58.15 ? 0.42 * (mw - 58.15) : 0) + 1.7e-5 * m * (5867 - pa) + 0.0014 * m * (34 - ta) + 3.96 * fcl * (xn ** 4 - (tra / 100) ** 4) + fcl * hc * (tcl - ta);
  const p = (0.303 * Math.exp(-0.036 * m) + 0.028) * (mw - loss);
  return { pmv: p, ppd: 100 - 95 * Math.exp(-0.03353 * p ** 4 - 0.2179 * p * p) };
}
export const category = (p) => { const a = Math.abs(p); return a < 0.2 ? 'A' : a < 0.5 ? 'B' : a < 0.7 ? 'C' : 'out'; };

export function runningMean(epw, alpha = 0.8) {
  const days = Math.floor(epw.n / 24), mean = new Float32Array(days), out = new Float32Array(days);
  for (let d = 0; d < days; d++) { let s = 0, n = 0; for (let h = 0; h < 24; h++) { const t = epw.dry[d * 24 + h]; if (Number.isFinite(t)) { s += t; n++; } } mean[d] = n ? s / n : (d ? mean[d - 1] : 20); }
  let r = mean[days - 1];
  for (let k = 0; k < 2; k++) for (let d = 0; d < days; d++) { r = (1 - alpha) * mean[(d + days - 1) % days] + alpha * r; out[d] = r; }
  return out;
}
export function adaptive(to, trm) {
  const t = 0.31 * trm + 17.8;
  return { neutral: t, lo80: t - 3.5, hi80: t + 3.5, lo90: t - 2.5, hi90: t + 2.5, inside: !(trm >= 10 && trm <= 33.5) ? 'range' : Math.abs(to - t) <= 2.5 ? '90' : Math.abs(to - t) <= 3.5 ? '80' : 'out' };
}

export async function outdoorBase(rays, sensors, { north = [0, 1], signal, onProgress } = {}) {
  const E = [north[1], -north[0]], dirs = [];
  for (let i = 0; i < SKY.n; i++) { const x = SKY.dirs[i * 3], y = SKY.dirs[i * 3 + 1]; dirs.push(E[0] * x + north[0] * y, E[1] * x + north[1] * y, SKY.dirs[i * 3 + 2]); }
  const bits = await rays.visible(sensors, dirs, { signal, onProgress }), share = new Float32Array(sensors.n);
  for (let i = 0; i < sensors.n; i++) { let s = 0; for (let k = 0; k < SKY.n; k++) if (bit(bits, SKY.n, i, k)) s += SKY.omega[k]; share[i] = s / (2 * Math.PI); }
  return { n: sensors.n, share, bits };
}

/**
 * Mean radiant temperature of a standing person: short-wave from the sun (projected area factor of Fanger's standing figure), the visible sky (even diffuse) and
 * the ground, long-wave from the sky (the file's horizontal infrared), and from walls and ground at air temperature; ground in the sun is taken at its sol-air
 * temperature (absorbed sun over 25 W/m²K), in the shade at air temperature. Absorptance 0.7 short-wave, 0.97 long-wave (VDI 3787-2).
 */
export function radiantTemperature({ ta, ir, ghi, dni, dhi, sinAlt, share, sun, albedo = 0.2 }) {
  const b = Math.asin(Math.max(0, Math.min(1, sinAlt))) / R, fp = 0.308 * Math.cos(b * (1 - b * b / 48402) * R), T = (ta + 273.15) ** 4 * SIGMA;
  const beam = sun ? dni : 0, down = beam * Math.max(0, sinAlt) + dhi * share, tg = ta + (1 - albedo) * down / 25;
  const short = beam * fp + 0.5 * dhi * share + 0.5 * albedo * down + 0.5 * (1 - share) * albedo * (dhi * 0.5);
  const long = 0.5 * share * (ir > 0 ? ir : 0.8 * T) + 0.5 * (1 - share) * T + 0.5 * SIGMA * (tg + 273.15) ** 4;
  return ((0.7 * short + 0.97 * long) / (0.97 * SIGMA)) ** 0.25 - 273.15;
}

export async function outdoorMap(base, epw, picks, { wind, site, albedo = 0.2, onProgress = () => {}, signal = null }) {
  const n = base.n, mean = new Float32Array(n), hot = new Float32Array(n), over38 = new Float32Array(n), count = new Uint16Array(n), flat = { ...site, north: [0, 1] }, v10 = Math.log(10 / 0.01) / Math.log(1.5 / 0.01);
  for (let p = 0; p < picks.length; p++) {
    const h = picks[p], ta = epw.dry[h], rh = epw.rh[h];
    if (!Number.isFinite(ta) || !Number.isFinite(rh)) continue;
    const s = sunDir(flat, { month: epw.month[h], day: epw.day[h], hour: epw.hour[h], tz: epw.tz }), k = s.up ? patchOf(s.dir) : -1, ir = epw.ir[h];
    const W = wind(h), q = { ta, ir, ghi: epw.ghi[h], dni: s.up ? epw.dni[h] : 0, dhi: epw.dhi[h], sinAlt: s.dir[2], albedo };
    for (let i = 0; i < n; i++) {
      const u = utci(ta, radiantTemperature({ ...q, share: base.share[i], sun: k >= 0 && !!bit(base.bits, SKY.n, i, k) }), (typeof W === 'number' ? W : W[i]) * v10, rh);
      if (Number.isNaN(u)) continue;
      mean[i] += u; count[i]++; if (u > 32) hot[i]++; if (u > 38) over38[i]++;
    }
    if (p % 20 === 0) { onProgress(p / picks.length); await new Promise((r) => setTimeout(r, 0)); if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' }); }
  }
  for (let i = 0; i < n; i++) { if (count[i]) { mean[i] /= count[i]; hot[i] /= count[i]; over38[i] /= count[i]; } else mean[i] = hot[i] = over38[i] = NaN; }
  return { mean, hot, over38, n: picks.length };
}
