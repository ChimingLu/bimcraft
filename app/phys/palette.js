/* SPDX-License-Identifier: Apache-2.0 */
/**
 * palette.js — the colours of the environment maps. DOM-free.
 *   RAMPS { sun, heat, wind, diff }      lists of sRGB stops, light to strong; each reads in order of lightness, so it survives a grey print
 *   colorAt(ramp, t) → [r, g, b] 0…1     t clamped to 0…1        css([r, g, b]) → 'rgb(…)'
 *   CLASSES [[r, g, b] × 5]              comfort classes A … E     niceRange(values, { zero, sym }) → [lo, hi]
 */
const hex = (s) => s.split(' ').map((h) => [0, 2, 4].map((k) => parseInt(h.slice(k, k + 2), 16) / 255));
export const RAMPS = Object.freeze({
  sun: hex('2b3a67 4a5f94 7f8fb0 c2b98f f0cf5a ffe98a'),
  heat: hex('26305f 5b3a86 a13f7c da5a52 f2923b ffe27a'),
  wind: hex('eef4f7 bcd9e6 7db6d3 3f8bbd 23599a 2a2a6b'),
  diff: hex('2166ac 67a9cf d1e5f0 f5f5f2 fddbc7 ef8a62 b2182b'),
});
export const CLASSES = Object.freeze(hex('2f7f5f 8fbf6a f2d35c ec8f3c b5383c'));
export function colorAt(ramp, t) {
  const R = RAMPS[ramp] || ramp, x = Math.max(0, Math.min(1, t)) * (R.length - 1), i = Math.min(R.length - 2, Math.floor(x)), f = x - i;
  return [0, 1, 2].map((k) => R[i][k] + (R[i + 1][k] - R[i][k]) * f);
}
export const css = (c) => `rgb(${c.map((x) => Math.round(x * 255)).join(' ')})`;
export function niceRange(values, { zero = true, sym = false } = {}) {
  const s = Float32Array.from(values).filter(Number.isFinite).sort();
  if (!s.length) return [0, 1];
  let lo = s[Math.floor(0.005 * (s.length - 1))], hi = s[Math.floor(0.995 * (s.length - 1))];
  if (sym) { const m = Math.max(Math.abs(lo), Math.abs(hi)) || 1; lo = -m; hi = m; } else if (zero && lo > 0 && lo < hi * 0.6) lo = 0;
  if (hi - lo < 1e-6) { hi = lo + 1; }
  const step = 10 ** Math.floor(Math.log10((hi - lo) / 5)), k = [1, 2, 5, 10].find((m) => (hi - lo) / (m * step) <= 6) * step;
  return [Math.floor(lo / k + 1e-6) * k, Math.ceil(hi / k - 1e-6) * k];
}
