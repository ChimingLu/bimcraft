/* SPDX-License-Identifier: Apache-2.0 */
/**
 * study.js — the environment studies of one model state: what the panel (phys-ui.js) and the assistant's tools (phys-agents.js) both call. DOM-free.
 *
 *   siteFacts(W, api, mid) → { lat, lon, elevation (null when the model has none), north, outline: [[x, y] m] | null }
 *   createStudy({ W, parts, site: { lat, lon, north, elevation }, tz, context, contextAt, contextHeight, ground, outline, pool }) → study
 *       study.scene · study.hash (changes with any geometry) · study.rooms() (daylight-bim.js gatherRooms, read once)
 *       await study.sun({ month, day, from, to, step, on: 'ground' | 'facade', spacing, margin })
 *       await study.roomSun({ month, day, from, to })
 *       study.law({ rule, spacing })
 *       await study.solar({ epw, months, hours, on, spacing, albedo, shades: false })        shades: false = leave the shading devices out (to compare)
 *       await study.wind({ directions, z0, cells, solver, spacing, margin, onField })
 *       study.windYear({ wind, epw, criteria, months, hours })
 *       study.vent({ wind, direction, speed, tout, tin, open })
 *       await study.comfort({ epw, months, hours, wind, z0, spacing, margin })
 *   Every answer: { kind, map: { tris, cell, n, pts, area, face } | null, layers: [{ id, unit, values, classes? }], metrics: [{ id, value, unit }], cond, hash, … }
 * Layer, metric and class ids become words in the panel (phys.layer.*, phys.metric.*).
 */
import { fileSpace, gatherScene, ringArea } from './scene.js';
import { createRays, bit } from './rays.js';
import { groundGrid, surfaceGrid } from './sensors.js';
import { daySuns } from './sunpath.js';
import { sunHours, roomSun } from './sunhours.js';
import { lawGrid, lawFacts, northEdges } from './sunlaw.js';
import { skySum, epwHours, clearHours, radiation } from './sky.js';
import { runWind, windAt, pressureAt, classify, meanSpeed, nearest } from './wind.js';
import { siteFactor, logWind } from './wind-grid.js';
import { windRose, pickHours } from './epw.js';
import { ventModel, solveNetwork, cpSwami, singleSided, density } from './vent.js';
import { outdoorBase, outdoorMap } from './comfort.js';
import { gatherRooms } from '../daylight-bim.js';
import { siteOf } from '../daylight-bim-sky.js';
import { ids, val } from '../ifc-util.js';
import { ModelWriter } from '../model-write.js';
import { readSite } from '../model-site.js';
import { toLocal } from '../site-context.js';

export const SHADES = /^IFC(SHADINGDEVICE|SOLARDEVICE)/;

export function siteFacts(W, api, mid) {
  let north = [0, 1], outline = null;
  try {
    for (const id of ids(api, mid, 'IFCGEOMETRICREPRESENTATIONCONTEXT')) {
      const r = api.GetLine(mid, id, true).TrueNorth?.DirectionRatios?.map((x) => Number(val(x)));
      if (r && r.length >= 2 && Math.hypot(r[0], r[1]) > 1e-9) { const l = Math.hypot(r[0], r[1]); north = [r[0] / l, r[1] / l]; break; }
    }
  } catch { /* no context: north is up the plan */ }
  try {
    const w = new ModelWriter(W, api, mid), s = readSite(w);
    if (s?.points?.length >= 3) { const lp = api.GetLine(mid, s.id, false).ObjectPlacement?.value, M = lp ? [...api.GetWorldTransformMatrix(mid, lp)] : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], k = w.unitMm; M[12] *= k; M[13] *= k; outline = s.points.map(([x, y]) => [(M[0] * x + M[4] * y + M[12]) / 1000, (M[1] * x + M[5] * y + M[13]) / 1000]); }
  } catch { /* no outline */ }
  const s = siteOf(api, mid), real = s && !(s.lat === 0 && s.lon === 0);   // many programs write 0, 0 for "not set"
  return { lat: real ? s.lat : null, lon: real ? s.lon : null, elevation: real ? s.elevation : 0, north, outline };
}

function hashOf(scene) {
  let h = 0x811c9dc5;
  const add = (x) => { h = Math.imul(h ^ (Math.round(x * 1000) | 0), 0x01000193); };
  for (const it of scene.items) { add(it.tris.length); for (let i = 0; i < it.tris.length; i += 3) add(it.tris[i] + 3 * it.tris[i + 1] + 7 * it.tris[i + 2]); }
  add(scene.ground);
  return (h >>> 0).toString(16).padStart(8, '0');
}
const mean = (v, w = null) => { let s = 0, n = 0; for (let i = 0; i < v.length; i++) if (Number.isFinite(v[i])) { const k = w ? w[i] : 1; s += v[i] * k; n += k; } return n ? s / n : NaN; };
const share = (v, f, w = null) => { let s = 0, n = 0; for (let i = 0; i < v.length; i++) if (Number.isFinite(v[i])) { const k = w ? w[i] : 1; if (f(v[i])) s += k; n += k; } return n ? s / n : NaN; };
const SIDES = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];

export function createStudy({ W, parts, site, tz = null, context = null, contextAt = [0, 0], contextHeight = 6, ground = null, outline = null, pool = null }) {
  parts = parts.map((p) => ({ ...p, api: fileSpace(p.api, p.mid) }));
  const north = site.north, E = [north[1], -north[0]];
  let offset = contextAt;
  if (context?.origin && site.lat !== null && (site.from === undefined || site.from === 'model' || site.from === 'typed')) {   // a county's middle does not place the neighbours: their own point then lies on the model's origin
    const [e, n] = toLocal(context.origin, site.lon, site.lat); offset = [contextAt[0] - (E[0] * e + north[0] * n), contextAt[1] - (E[1] * e + north[1] * n)]; }
  const scene = gatherScene({ parts, context, ground, north, offset, defaultHeight: contextHeight });
  if (!scene.items.some((x) => x.design)) throw Object.assign(new Error('no geometry'), { code: 'empty' });
  const hash = hashOf(scene), zone = tz ?? Math.round(site.lon / 15);
  let rays = null, rooms = null;
  const grids = new Map();
  const R = () => (rays ||= createRays(scene, { pool }));
  const study = { scene, hash, site, north, zone, outline, rays: R };
  const side = (nx, ny) => SIDES[Math.round((Math.atan2(nx * E[0] + ny * E[1], nx * north[0] + ny * north[1]) / (Math.PI / 4) + 8)) % 8];

  async function cells(on, { spacing, margin = 30, height = 1.5 }, opts) {
    const key = [on, spacing, margin, height].join();
    if (!grids.has(key)) grids.set(key, on === 'facade' ? await surfaceGrid(scene, R(), { spacing, ...opts }) : groundGrid(scene, { margin, spacing, height }));
    return grids.get(key);
  }
  const answer = (kind, map, layers, metrics, cond, more = {}) => ({ kind, map, layers, metrics: metrics.filter((m) => Number.isFinite(m.value)), cond, hash, ...more });
  const need = () => { if (site.lat === null) throw Object.assign(new Error('no place'), { code: 'place' }); };

  study.rooms = () => (rooms ||= gatherRooms(W, parts[0].api, parts[0].mid, { keep: true }));

  study.sun = async ({ month = 12, day = 21, from = 8, to = 16, step = 10, on = 'ground', spacing = 2, margin = 30, signal, onProgress } = {}) => {
    need();
    const map = await cells(on, { spacing, margin, height: 0 }, { signal }), suns = daySuns(site, { month, day, from, to, step, tz: zone }), r = await sunHours(R(), map, suns, { signal, onProgress });
    return answer('sun', map, [{ id: 'hours', unit: 'h', values: r.hours }, { id: 'longest', unit: 'h', values: r.longest }],
      [{ id: 'sun.mean', value: mean(r.hours, map.area), unit: 'h' }, { id: 'sun.none', value: 100 * share(r.hours, (x) => x < 1, map.area), unit: '%' }, { id: 'sun.two', value: 100 * share(r.hours, (x) => x >= 2, map.area), unit: '%' }],
      { month, day, from, to, step, on, spacing: map.spacing }, { steps: r, suns });
  };

  study.roomSun = async ({ month = 12, day = 21, from = 0, to = 24, step = 10, signal, onProgress } = {}) => {
    need();
    const g = study.rooms(), list = await roomSun(R(), g.rooms, daySuns(site, { month, day, from, to, step, tz: zone }), { signal, onProgress });
    return answer('rooms', null, [], [{ id: 'rooms.n', value: list.length, unit: '' }, { id: 'rooms.sun', value: 100 * share(list.map((x) => x.hours), (x) => x > 0), unit: '%' }, { id: 'rooms.mean', value: mean(list.map((x) => x.hours)), unit: 'h' }],
      { month, day, from, to, step }, { rooms: list.map((x) => ({ id: x.room.id, name: [x.room.name, x.room.longName].filter(Boolean).join(' '), storey: x.room.storey, windows: x.room.windows.length, window: x.window?.id ?? null, hours: x.hours })) });
  };

  study.law = ({ rule, spacing = 0.5 }) => {
    const g = lawGrid(scene, rule, { north, spacing, site: outline, parcels: scene.parcels.map((p) => p.ring) }), facts = lawFacts(scene, rule, { north, site: outline });
    return answer('law', g.grid, g.grid ? [{ id: 'law', unit: 'h', values: g.hours }] : [], [{ id: 'law.area', value: g.area, unit: 'm²' }, ...(scene.parcels.length ? [{ id: 'law.parcel', value: g.parcelArea, unit: 'm²' }] : [])],
      { rule: rule.id, height: rule.height, hours: rule.hours, outline: !!outline }, { facts, north: outline ? northEdges(outline, north) : null, outline });
  };

  study.solar = async ({ epw = null, months = [1, 12], hours = [0, 24], on = 'facade', spacing = 1, margin = 15, albedo = 0.2, shades = true, signal, onProgress } = {}) => {
    need();
    const list = epw ? epwHours(epw, pickHours(epw, { months, hours })) : clearHours(site, { months, hours, tz: zone }), sum = skySum(epw ? { ...site, lat: epw.lat, lon: epw.lon } : site, list);
    const map = await cells(on, { spacing, margin, height: 0 }, { signal }), cast = shades ? R() : createRays(scene, { pool, keep: (x) => !SHADES.test(x.cls) });
    if (!shades && pool) rays = null;   // the pool holds one ray scene at a time
    const r = await radiation(cast, map, sum, { albedo, north, signal, onProgress });
    const groups = new Map(), storeys = new Map();
    for (let i = 0; i < map.n; i++) {
      const it = scene.items[map.of[i]], f = map.face[i], k = f === 'wall' ? side(map.nrm[i * 3], map.nrm[i * 3 + 1]) : f;
      for (const [M, key] of [[groups, k], ...(it && f === 'wall' ? [[storeys, it.storey]] : [])]) { const g = M.get(key) || { key, area: 0, sum: 0, peak: 0 }; g.area += map.area[i]; g.sum += map.area[i] * r.total[i]; g.peak = Math.max(g.peak, r.total[i]); M.set(key, g); }
    }
    const tidy = (M) => [...M.values()].map((g) => ({ ...g, mean: g.sum / g.area })), wall = (i) => map.face[i] === 'wall';
    const wa = map.area.map((a, i) => (wall(i) ? a : 0)), order = [...r.total.keys()].filter((i) => map.face[i] !== 'roof').sort((a, b) => r.total[b] - r.total[a]).slice(0, 10);
    return answer('solar', map, [{ id: 'solar', unit: 'kWh/m²', values: r.total }, { id: 'beam', unit: 'kWh/m²', values: r.beam }, { id: 'svf', unit: '', values: r.svf }],
      [{ id: 'solar.ghi', value: sum.ghi, unit: 'kWh/m²' }, ...(on === 'facade' ? [{ id: 'solar.wall', value: mean(r.total, wa), unit: 'kWh/m²' }, { id: 'solar.walltotal', value: r.total.reduce((s, x, i) => s + x * wa[i], 0) / 1000, unit: 'MWh' }, { id: 'solar.roof', value: mean(r.total, map.area.map((a, i) => (map.face[i] === 'roof' ? a : 0))), unit: 'kWh/m²' }] : [{ id: 'solar.ground', value: mean(r.total, map.area), unit: 'kWh/m²' }])],
      { source: epw ? 'epw' : 'clear', city: epw?.city, months, hours, on, albedo, shades, spacing: map.spacing }, { groups: tidy(groups), storeys: tidy(storeys), hot: order.map((i) => ({ at: [...map.pts.slice(i * 3, i * 3 + 3)], value: r.total[i], item: scene.items[map.of[i]]?.id ?? null, name: scene.items[map.of[i]]?.name || '' })) });
  };

  study.wind = async ({ directions = [0], z0 = 0.5, cells: count = 250000, solver, spacing = 2, margin = 30, facade = false, onField = null, signal, onProgress } = {}) => {
    const map = await cells('ground', { spacing, margin, height: 1.5 }), face = facade ? await cells('facade', { spacing: Math.max(1.5, spacing) }, { signal }) : null;
    const facts = [], ratios = [], press = [];
    await runWind(scene, { directions, north, z0, cells: count, solver, signal, onProgress, onDirection: async (f, i) => {
      ratios[i] = windAt(map, f, scene.ground); if (face) press[i] = pressureAt(face, f, scene.ground);
      facts[i] = { azimuth: directions[i], h: f.grid.h, n: [f.grid.nx, f.grid.ny, f.grid.nz], blockage: f.grid.blockage, high: f.grid.cellsHigh, H: f.grid.H, uH: f.uH };
      await onField?.(f, i);
      return facts[i];
    } });
    const out = answer('wind', map, ratios.map((values, i) => ({ id: 'ratio', dir: directions[i], unit: '', values })),
      [{ id: 'wind.mean', value: mean(ratios.map((r) => mean(r))), unit: '' }, { id: 'wind.max', value: Math.max(...ratios.map((r) => { const s = r.filter(Number.isFinite).sort(); return s[Math.floor(0.99 * (s.length - 1))]; })), unit: '' }],
      { directions, z0, spacing: map.spacing, cells: Math.round(mean(facts.map((f) => f.n[0] * f.n[1] * f.n[2]))), h: mean(facts.map((f) => f.h)), solver: solver.kind || 'cpu' }, { facts, ratios, pressure: face ? { map: face, values: press } : null, open: logWind({ z0 })(1.5) });
    out.warn = windWarnings(facts);
    return out;
  };

  study.windYear = ({ wind, epw, criteria, months = [1, 12], hours = [0, 24] }) => {
    const picks = pickHours(epw, { months, hours }), rose = windRose(epw, { picks }), factor = siteFactor(wind.cond.z0), c = classify(wind.ratios, wind.cond.directions, rose, factor, criteria), v = meanSpeed(wind.ratios, wind.cond.directions, rose, factor);
    const cls = Float32Array.from(c.cls, (x) => (x === 255 ? NaN : x)), danger = Float32Array.from(c.danger), part = criteria.classes.map((k, i) => ({ id: 'class.' + criteria.id + '.' + k.id, value: 100 * share(cls, (x) => x === i), unit: '%' }));
    return answer('windyear', wind.map, [{ id: 'class', unit: '', values: cls, classes: criteria.classes.map((k) => criteria.id + '.' + k.id) }, { id: 'speed', unit: 'm/s', values: v }, { id: 'danger', unit: '', values: danger, classes: ['danger.no', 'danger.yes'] }],
      [{ id: 'wind.year', value: mean(v), unit: 'm/s' }, ...part, { id: 'wind.danger', value: 100 * share(danger, (x) => x > 0), unit: '%' }], { ...wind.cond, city: epw.city, months, hours, criteria: criteria.id, factor }, { rose });
  };

  study.vent = ({ wind = null, direction = 0, speed = 3, tout = 26, tin = 28, open = 0.3, z0 = 0.5 } = {}) => {
    const g = study.rooms(), m = ventModel(g, { open, ground: scene.ground }), H = scene.hi[2] - scene.ground, uH = speed * logWind({ z0 })(H), q = 0.5 * density(tout) * uH * uH;
    const k = wind?.pressure ? nearest(wind.cond.directions, 360)[Math.round(direction) % 360] : -1, P = wind?.pressure, flow = direction * Math.PI / 180, from = [E[0] * Math.sin(flow) + north[0] * Math.cos(flow), E[1] * Math.sin(flow) + north[1] * Math.cos(flow)];
    for (const o of m.openings) if (o.a < 0) {
      let cp = NaN;
      if (k >= 0) { let best = 9; for (let i = 0; i < P.map.n; i++) { if (P.map.nrm[i * 3] * o.n[0] + P.map.nrm[i * 3 + 1] * o.n[1] < 0.5) continue; const d = Math.hypot(P.map.pts[i * 3] - o.at[0], P.map.pts[i * 3 + 1] - o.at[1], P.map.pts[i * 3 + 2] - o.at[2]); if (d < best && Number.isFinite(P.values[k][i])) { best = d; cp = Math.max(-1.5, Math.min(1, P.values[k][i])); } } }
      if (Number.isNaN(cp)) cp = cpSwami(Math.acos(Math.max(-1, Math.min(1, from[0] * o.n[0] + from[1] * o.n[1]))) * 180 / Math.PI);
      o.cp = cp; o.p = cp * q;
    }
    for (const r of m.rooms) r.T = tin;
    const s = solveNetwork({ rooms: m.rooms, openings: m.openings, out: { T: tout } });
    const rooms = s.rooms.map((r, i) => {
      const own = m.openings.filter((o) => o.a < 0 && o.b === i), sides = new Set(own.map((o) => side(o.n[0], o.n[1]))), area = own.reduce((t, o) => t + o.area, 0), one = own.length ? singleSided({ area, height: Math.max(...own.map((o) => o.height)), U: speed, dT: tin - tout }) : 0;
      const fresh = Math.max(r.fresh, one), v = m.rooms[i].volume, R0 = m.rooms[i].room;
      return { id: r.id, name: [R0.name, R0.longName].filter(Boolean).join(' '), storey: R0.storey, volume: v, open: area, sides: sides.size, fresh, through: r.through, ach: v > 0 ? fresh * 3600 / v : 0, way: !own.length ? 'none' : r.fresh > one ? 'network' : 'single' };
    });
    return answer('vent', null, [], [{ id: 'vent.mean', value: mean(rooms.map((r) => r.ach)), unit: '/h' }, { id: 'vent.low', value: 100 * share(rooms.map((r) => r.ach), (x) => x < 2), unit: '%' }], { direction, speed, tout, tin, open, cp: k >= 0 ? 'field' : 'formula' }, { rooms, ok: s.ok, doors: m.openings.filter((o) => o.kind === 'door').length, left: m.left });
  };

  study.comfort = async ({ epw, months = [6, 9], hours = [8, 18], wind = null, z0 = 0.5, spacing = 3, margin = 30, albedo = 0.2, signal, onProgress } = {}) => {
    const map = wind?.map || await cells('ground', { spacing, margin, height: 1.5 }), base = await outdoorBase(R(), map, { north, signal, onProgress: (p) => onProgress?.(p * 0.3) });
    const picks = pickHours(epw, { months, hours }), f = siteFactor(wind?.cond.z0 ?? z0), plain = logWind({ z0 })(1.5), near = wind ? nearest(wind.cond.directions, 360) : null, buf = new Float32Array(map.n);
    const r = await outdoorMap(base, epw, picks, { site: { ...site, lat: epw.lat, lon: epw.lon }, albedo, signal, onProgress: (p) => onProgress?.(0.3 + p * 0.7), wind: (h) => {
      const v = Number.isFinite(epw.windSpeed[h]) ? epw.windSpeed[h] : 0; if (!wind) return v * f * plain;
      const q = wind.ratios[near[Math.round(((epw.windDir[h] % 360) + 360) % 360) % 360 || 0]]; for (let i = 0; i < map.n; i++) buf[i] = v * f * q[i]; return buf;
    } });
    return answer('comfort', map, [{ id: 'utci', unit: '°C', values: r.mean }, { id: 'hot', unit: '%', values: r.hot.map((x) => x * 100) }, { id: 'over38', unit: '%', values: r.over38.map((x) => x * 100) }],
      [{ id: 'utci.mean', value: mean(r.mean), unit: '°C' }, { id: 'utci.hot', value: 100 * mean(r.hot), unit: '%' }, { id: 'utci.over38', value: 100 * mean(r.over38), unit: '%' }], { city: epw.city, months, hours, wind: wind ? 'field' : 'epw', spacing: map.spacing, n: r.n });
  };
  return study;
}

/** What a reader must know about a wind run: codes for phys.warn.* */
export function windWarnings(facts) {
  const out = [];
  if (facts.some((f) => f.blockage > 0.05)) out.push('blockage');
  if (facts.some((f) => f.h > 2)) out.push('coarse');
  if (facts.some((f) => f.high < 8)) out.push('few');
  if (facts.length < 8) out.push('directions');
  return out;
}
export { bit, ringArea };
