/* SPDX-License-Identifier: Apache-2.0 */
/**
 * sunlaw.js — the winter-solstice "effective sunlight" drawing of Taiwan's building code, Article 39-1 (and Taipei City's own rule). DOM-free.
 *
 * The official figures (39-1-(1) … (6)) are a PLAN construction, not a 3-D shadow: the parts of the building above 21 m are taken as an outline with no top,
 * the sun comes level from the directions of the table for 23.5° N between 7:00 and 17:00 mean solar time, and a place that gets less than one hour in all
 * is hatched. The hatched corner in figure 39-1-(2) is cut between the 7:00/16:00 and the 8:00/17:00 crossings, so morning and afternoon count together.
 * This file does that construction exactly: from each point, the sun directions hidden by the outline are one set of angles; what is left is turned into hours
 * by the table, straight between its hours. A design aid: the figures, zoning and exceptions are for the architect to confirm.
 *
 *   outlineAbove(scene, height) → Float64Array segments [ax, ay, bx, by]…    the plan edges of every design triangle above ground + height
 *   lawHours(x, y, segs, north) → hours of sun, 0…10
 *   lawGrid(scene, rule, { north, margin, spacing, max, site }) → { grid (cells as sensors.js), hours, area (m² under the limit outside the site) }
 *   northEdges(ring, north) → [bool]        which edges of the site outline are "north boundary lines": outward normal within 45° of true north
 *   lawFacts(scene, rule, { north, site }) → { above, width, setback, single10, setback20 }   the two measured exceptions, in metres
 */
import { clipAxis } from './sensors.js';
import { inRing, ringArea } from './scene.js';

const R = Math.PI / 180;
export const AZIMUTH = Object.freeze([-62.59, -55.41, -46.13, -33.93, -18.29, 0, 18.29, 33.93, 46.13, 55.41, 62.59]);   // from south, west positive, at 7:00 … 17:00
const hourAt = (az) => { for (let i = 1; i < AZIMUTH.length; i++) if (az <= AZIMUTH[i]) return 7 + i - 1 + (az - AZIMUTH[i - 1]) / (AZIMUTH[i] - AZIMUTH[i - 1]); return 17; };

export function outlineAbove(scene, height) {
  const z = scene.ground + height, seen = new Set(), out = [];
  const add = (a, b) => {
    const k = (p) => Math.round(p[0] * 1000) + ',' + Math.round(p[1] * 1000), ka = k(a), kb = k(b);
    if (ka === kb) return;
    const id = ka < kb ? ka + ';' + kb : kb + ';' + ka;
    if (seen.has(id)) return;
    seen.add(id); out.push(a[0], a[1], b[0], b[1]);
  };
  for (const it of scene.items) if (it.design) for (let t = 0; t < it.tris.length; t += 9) {
    const T = it.tris;
    if (Math.max(T[t + 2], T[t + 5], T[t + 8]) <= z + 1e-6) continue;
    const P = clipAxis([[T[t], T[t + 1], T[t + 2]], [T[t + 3], T[t + 4], T[t + 5]], [T[t + 6], T[t + 7], T[t + 8]]], 2, z, 1);
    for (let i = 0; i < P.length; i++) add(P[i], P[(i + 1) % P.length]);
  }
  return Float64Array.from(out);
}

const LO = AZIMUTH[0] * R, HI = AZIMUTH[10] * R;
export function lawHours(x, y, segs, north = [0, 1]) {
  const E = [north[1], -north[0]], hid = [];
  const ang = (dx, dy) => Math.atan2(-(dx * E[0] + dy * E[1]), -(dx * north[0] + dy * north[1]));
  const put = (a, b) => { if (b > LO && a < HI) hid.push([Math.max(a, LO), Math.min(b, HI)]); };
  for (let i = 0; i < segs.length; i += 4) {
    const a = ang(segs[i] - x, segs[i + 1] - y), b = ang(segs[i + 2] - x, segs[i + 3] - y), lo = Math.min(a, b), hi = Math.max(a, b);
    if (hi - lo <= Math.PI) put(lo, hi); else { put(-Math.PI, lo); put(hi, Math.PI); }
  }
  hid.sort((p, q) => p[0] - q[0]);
  let at = LO, sun = 0;
  for (const [a, b] of hid) { if (a > at) sun += hourAt(a / R) - hourAt(at / R); if (b > at) at = b; }
  return at < HI ? sun + 17 - hourAt(at / R) : sun;
}

export function northEdges(ring, north = [0, 1], limit = 45) {
  const R0 = ringArea(ring) < 0 ? -1 : 1;
  return ring.map((a, i) => { const b = ring[(i + 1) % ring.length], nx = R0 * (b[1] - a[1]), ny = -R0 * (b[0] - a[0]), l = Math.hypot(nx, ny); return l > 0 && (nx * north[0] + ny * north[1]) / l >= Math.cos(limit * R) - 1e-9; });
}

export function lawGrid(scene, rule, { north = [0, 1], margin = 40, spacing = 1, max = 8000, site = null, parcels = [] } = {}) {
  const segs = outlineAbove(scene, rule.height);
  if (!segs.length) return { segs, grid: null, hours: new Float32Array(0), area: 0 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < segs.length; i += 2) { x0 = Math.min(x0, segs[i]); x1 = Math.max(x1, segs[i]); y0 = Math.min(y0, segs[i + 1]); y1 = Math.max(y1, segs[i + 1]); }
  x0 -= margin; y0 -= margin; x1 += margin; y1 += margin;
  const s = Math.max(spacing, Math.sqrt((x1 - x0) * (y1 - y0) / max)), nx = Math.ceil((x1 - x0) / s), ny = Math.ceil((y1 - y0) / s);
  const pts = [], tris = [], cell = [], hours = [], z = scene.ground + 0.06;
  let area = 0, parcelArea = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = x0 + i * s, y = y0 + j * s, cx = x + s / 2, cy = y + s / 2, h = lawHours(cx, cy, segs, north);
    if (h >= rule.hours) continue;
    const c = hours.length, outside = !site || !inRing(cx, cy, site);
    if (outside) { area += s * s; if (parcels.some((p) => inRing(cx, cy, p))) parcelArea += s * s; }
    hours.push(h); pts.push(cx, cy, z);
    tris.push(x, y, z, x + s, y, z, x + s, y + s, z, x, y, z, x + s, y + s, z, x, y + s, z); cell.push(c, c);
  }
  const n = hours.length;
  return { segs, hours: Float32Array.from(hours), area, parcelArea, grid: { kind: 'law', n, spacing: s, pts: Float64Array.from(pts), area: new Float64Array(n).fill(s * s), tris: Float32Array.from(tris), cell: Uint32Array.from(cell) } };
}

export function lawFacts(scene, rule, { north = [0, 1], site = null } = {}) {
  const segs = outlineAbove(scene, rule.height), E = [north[1], -north[0]];
  if (!segs.length) return { above: false };
  let lo = Infinity, hi = -Infinity, setback = null;
  for (let i = 0; i < segs.length; i += 2) { const e = segs[i] * E[0] + segs[i + 1] * E[1]; lo = Math.min(lo, e); hi = Math.max(hi, e); }
  if (site) {
    const flags = northEdges(site, north);
    site.forEach((a, k) => { if (!flags[k]) return; const b = site[(k + 1) % site.length], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy; for (let i = 0; i < segs.length; i += 2) { const t = Math.max(0, Math.min(1, ((segs[i] - a[0]) * dx + (segs[i + 1] - a[1]) * dy) / L2)), d = Math.hypot(segs[i] - a[0] - t * dx, segs[i + 1] - a[1] - t * dy); if (setback === null || d < setback) setback = d; } });
  }
  const width = hi - lo;
  return { above: true, width, setback, single10: width <= rule.singleWidth, setback20: setback !== null && setback >= rule.setback && width <= rule.setbackWidth };
}
