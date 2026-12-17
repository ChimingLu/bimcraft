/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file — error codes; the panel turns them into words. */
/**
 * epw.js — an EnergyPlus weather file (EPW) the person brings, read into typed arrays. DOM-free. No weather data is shipped.
 * Written from the published format (EnergyPlus Auxiliary Programs, "EnergyPlus Weather File (EPW) Data Dictionary").
 *
 *   parseEpw(text) → { city, country, source, lat, lon, tz, elevation, n, month, day, hour (0.5 … 23.5, the middle of the hour, standard time),
 *                      dry, dew, rh, pressure, ir, ghi, dni, dhi, windDir, windSpeed, missing: { field: count } }   throws { code }
 *   pickHours(epw, { months: [a, b], hours: [a, b] }) → Uint32Array of hour indices       months wrap (11 → 2); hours are clock hours, b excluded
 *   windRose(epw, { sectors = 16, picks }) → { sectors, calm (share), freq: [share], mean: [m/s], speeds: [Float64Array] }   sector 0 = from the north
 * Missing marks of the format (9999, 99.9 …) become NaN for weather and 0 for radiation; `missing` counts both.
 */
const FIELDS = { dry: [6, 99.9], dew: [7, 99.9], rh: [8, 999], pressure: [9, 999999], ir: [12, 9999], ghi: [13, 9999], dni: [14, 9999], dhi: [15, 9999], windDir: [20, 999], windSpeed: [21, 999] };
const RADIATION = new Set(['ghi', 'dni', 'dhi']);
const fail = (code) => { throw Object.assign(new Error(code), { code }); };

export function parseEpw(text) {
  if (typeof text !== 'string' || text.length > 2e7) fail('epw_size');
  const lines = text.split(/\r\n|\n|\r/);
  const loc = (lines[0] || '').split(',');
  if (!/^﻿?LOCATION$/i.test((loc[0] || '').trim())) fail('epw_format');
  const lat = Number(loc[6]), lon = Number(loc[7]), tz = Number(loc[8]), elevation = Number(loc[9]);
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180) || !(Math.abs(tz) <= 14)) fail('epw_place');
  let at = lines.findIndex((l) => /^DATA PERIODS/i.test(l));
  if (at < 0) fail('epw_format');
  const rows = [];
  for (at++; at < lines.length; at++) if (lines[at].trim()) rows.push(lines[at].split(','));
  if (rows.length !== 8760 && rows.length !== 8784) fail('epw_rows');
  const n = rows.length, out = {
    city: (loc[1] || '').trim().slice(0, 80), country: (loc[3] || '').trim().slice(0, 20), source: (loc[4] || '').trim().slice(0, 80),
    lat, lon, tz, elevation: Number.isFinite(elevation) ? elevation : 0, n,
    month: new Uint8Array(n), day: new Uint8Array(n), hour: new Float32Array(n), missing: {},
  };
  for (const k of Object.keys(FIELDS)) { out[k] = new Float32Array(n); out.missing[k] = 0; }
  rows.forEach((r, i) => {
    const m = Number(r[1]), d = Number(r[2]), h = Number(r[3]);
    if (r.length < 22 || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31) || !(h >= 1 && h <= 24)) fail('epw_rows');
    out.month[i] = m; out.day[i] = d; out.hour[i] = h - 0.5;
    for (const [k, [col, none]] of Object.entries(FIELDS)) {
      const v = r[col].trim() === '' ? NaN : Number(r[col]);
      if (!Number.isFinite(v) || v >= none || (RADIATION.has(k) && v < 0)) { out.missing[k]++; out[k][i] = RADIATION.has(k) ? 0 : NaN; } else out[k][i] = v;
    }
  });
  return out;
}

const within = (x, a, b) => (a <= b ? x >= a && x <= b : x >= a || x <= b);
export function pickHours(epw, { months = [1, 12], hours = [0, 24] } = {}) {
  const out = [];
  for (let i = 0; i < epw.n; i++) if (within(epw.month[i], months[0], months[1]) && epw.hour[i] > hours[0] && epw.hour[i] < hours[1]) out.push(i);
  return Uint32Array.from(out);
}

export function windRose(epw, { sectors = 16, picks = null, calmBelow = 0.3 } = {}) {
  const lists = Array.from({ length: sectors }, () => []);
  let calm = 0, total = 0;
  const each = (i) => {
    const v = epw.windSpeed[i], d = epw.windDir[i];
    if (!Number.isFinite(v)) return;
    total++;
    if (v < calmBelow || !Number.isFinite(d)) { calm++; return; }
    lists[Math.round((((d % 360) + 360) % 360) / (360 / sectors)) % sectors].push(v);
  };
  if (picks) picks.forEach(each); else for (let i = 0; i < epw.n; i++) each(i);
  return { sectors, total, calm: total ? calm / total : 0, freq: lists.map((l) => (total ? l.length / total : 0)), mean: lists.map((l) => (l.length ? l.reduce((s, x) => s + x, 0) / l.length : 0)), speeds: lists.map((l) => Float64Array.from(l)) };
}
