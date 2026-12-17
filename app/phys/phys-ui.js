/* SPDX-License-Identifier: Apache-2.0 */
/**
 * phys-ui.js — BimCraft's Environment tab: sun and shadow, solar radiation, wind and ventilation, comfort, and comparing design variants. Every number comes from
 * study.js (the assistant's tools call the same functions); this file holds the settings, draws the maps (overlay.js) and the tables. Design aid, not a permit check.
 *
 *   mountPhys(host) → { render(), changed(), state } | null without a pane
 *   host = { pane, wrap (the element over the 3D view), W, editor(), viewer(), place(p mm), parts() → [{ api, mid, M }], select(keys), status(text, isError),
 *            download(name, data, type), fileName(), storeyName(id), shown() }
 * Settings stay in this browser (localStorage `bimcraft.phys`); the weather file is kept for this page only. Nothing is written into the model.
 */
import { el } from '../ui-util.js';
import { t } from '../i18n.js';
import { machine } from '../compute-bim.js';
import { pagePool } from '../compute/runtime.js';
import { viewPng } from '../viewimage.js';
import { readContext } from '../site-context.js';
import { zip } from '../bcf.js';
import { createStudy, siteFacts } from './study.js';
import { PLACES } from './sunpath.js';
import { sunAtStep } from './sunhours.js';
import { parseEpw, windRose } from './epw.js';
import { TERRAIN, flowFrame } from './wind-grid.js';
import { section, streamlines } from './wind.js';
import { gpuSolver } from './lbm3d-wgsl.js';
import { foamFiles, readSamples, matchSamples } from './foam.js';
import { pmv, category, adaptive, runningMean, STRESS } from './comfort.js';
import { createOverlay } from './overlay.js';
import { niceRange } from './palette.js';
import { openStore, variantOf, difference, sameStudy } from './store.js';
import { reportPdf } from './report.js';

const KEY = 'bimcraft.phys';
const DEFAULTS = { place: '', lat: '', lon: '', month: 12, day: 21, from: 8, to: 16, on: 'ground', spacing: 2, margin: 30, rule: 'tw-39-1', sm0: 1, sm1: 12, sh0: 0, sh1: 24, son: 'facade', albedo: 0.2, shades: true,
  dirs: 8, dir0: 0, terrain: 'suburb', quality: 'normal', facade: true, criteria: 'nen8100', wspeed: 3, wdir: 0, tout: 26, tin: 28, open: 30, cm0: 6, cm1: 9, ch0: 8, ch1: 18, met: 1.2, clo: 0.5, rh: 60, v: 0.15, tr: '', height: 6, ox: 0, oy: 0, ground: '' };
const CELLS = { gpu: { quick: 5e5, normal: 1.5e6, fine: 4e6 }, cpu: { quick: 6e4, normal: 1.2e5, fine: 2.5e5 } };
const LOOK = { hours: ['sun', 1], longest: ['sun', 1], law: ['heat', 2], solar: ['heat', 0], beam: ['heat', 0], svf: ['sun', 2], ratio: ['wind', 2], speed: ['wind', 1], utci: ['heat', 1], hot: ['heat', 0], over38: ['heat', 0], pressure: ['diff', 2], over: ['heat', 1] };
const SUN_DAYS = [['winter', 12, 21], ['equinox', 3, 21], ['summer', 6, 21]];

export function mountPhys(host) {
  if (!host.pane) return null;
  let saved = {}; try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { /* private window */ }
  const I = { ...DEFAULTS }; for (const k of Object.keys(DEFAULTS)) if (typeof saved[k] === typeof DEFAULTS[k]) I[k] = saved[k];
  const S = { facts: null, epw: null, epwName: '', context: null, contextName: '', study: null, made: '', stale: false, busy: null, res: {}, shown: null, error: '', figures: [], variants: null, pick: [], flow: null, open: new Set(['setup', 'sun']), gpu: undefined, rules: null, step: null };
  const overlay = createOverlay({ viewer: host.viewer, place: host.place, wrap: host.wrap, t }), store = openStore();
  const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(I)); } catch { /* this page only */ } };
  const num = (v, d = 1) => (Number.isFinite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: d }) : '–');
  const base = () => String(host.fileName() || 'model').replace(/\.ifc$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').slice(0, 80) || 'model';   // i18n-ignore: file names
  const unit = (u) => (u === 'h' ? t('phys.unit.h') : u === '/h' ? t('phys.unit.ach') : u);
  const why = (e) => { const k = 'phys.err.' + (e?.code || ''); const s = e?.code ? t(k) : ''; return s && s !== k ? s : t('phys.err.other', { why: String(e?.message || e) }); };
  const hour = (h) => String(Math.floor(h)).padStart(2, '0') + ':' + String(Math.round(h % 1 * 60)).padStart(2, '0');
  const compass = (d) => t('phys.dir.' + ['n', 'nne', 'ne', 'ene', 'e', 'ese', 'se', 'sse', 's', 'ssw', 'sw', 'wsw', 'w', 'wnw', 'nw', 'nnw'][Math.round(d / 22.5) % 16]);

  // ---------------------------------------------------------------- the study of the model as it is now
  function facts() { const e = host.editor(); if (!e) return null; if (!S.facts || S.facts.editor !== e) S.facts = { editor: e, ...siteFacts(host.W, e.api, e.mid) }; return S.facts; }
  function site() {
    const f = facts(); if (!f) return null;
    const p = PLACES.find((x) => x[0] === I.place), typed = I.place === 'typed' && I.lat !== '' && I.lon !== '';
    const at = typed ? [Number(I.lat), Number(I.lon)] : p ? [p[1], p[2]] : I.place === 'epw' && S.epw ? [S.epw.lat, S.epw.lon] : f.lat !== null ? [f.lat, f.lon] : S.context ? [S.context.origin.lat, S.context.origin.lon] : [null, null];
    return { lat: at[0], lon: at[1], north: f.north, elevation: f.elevation || 0, from: typed ? 'typed' : p ? 'place' : I.place === 'epw' && S.epw ? 'epw' : f.lat !== null ? 'model' : S.context ? 'context' : 'none' };
  }
  async function study() {
    const s = site(), key = JSON.stringify([s.lat, s.lon, s.north, I.ox, I.oy, I.height, I.ground, S.contextName, s.from, S.epw?.tz ?? null]);
    if (S.study && S.made === key && !S.stale) return S.study;
    const { facts: hw } = await machine(), st = createStudy({ W: host.W, parts: host.parts(), site: s, tz: S.epw && s.from === 'epw' ? S.epw.tz : null, context: S.context, contextAt: [I.ox, I.oy], contextHeight: I.height, ground: I.ground === '' ? null : Number(I.ground), outline: facts().outline, pool: hw.cores > 1 ? await pagePool() : null });
    const same = S.study && S.study.hash === st.hash;
    S.study = st; S.made = key; S.which = which(); S.stale = false;
    if (!same) S.flow = null;
    return st;
  }
  async function ghosts() { try { overlay.neighbours(S.context ? (await study()).scene.items.filter((x) => x.cls === 'CONTEXT').map((x) => x.tris) : []); } catch (e) { overlay.neighbours([]); if (!e?.code) console.error(e); } render(); }
  const apis = new WeakMap(); let seen = 0;
  const which = () => JSON.stringify(host.parts().map((p) => { if (!apis.has(p.api)) apis.set(p.api, ++seen); return [apis.get(p.api), p.mid, p.M]; }));   // which models, and where: another one opened, hidden or moved makes results old
  const old = (r) => !!r && (S.stale || (S.study && r.hash !== S.study.hash));

  async function run(kind, fn) {
    if (S.busy) return;
    const ctl = new AbortController(); S.busy = { kind, ctl, p: 0 }; S.error = ''; render();
    await new Promise((r) => setTimeout(r, 30));
    let last = 0;
    const onProgress = (p) => { if (!S.busy) return; S.busy.p = p; const n = performance.now(); if (n - last > 120) { last = n; const b = host.pane.querySelector('[data-phys-progress]'); if (b) b.value = p; } };
    try { const r = await fn(await study(), { signal: ctl.signal, onProgress }); host.status(t('phys.done.' + kind)); if (r?.map && r.layers.length) pick(r, 0); else if (r) S.res[r.kind] = r; } catch (e) { if (e?.code === 'cancelled' || ctl.signal.aborted) host.status(t('phys.cancelled')); else { S.error = why(e); host.status(S.error, true); if (!e?.code) console.error(e); } }
    S.busy = null; render();
  }

  // ---------------------------------------------------------------- what is drawn
  const condOf = (r) => {
    const c = r.cond, p = [];
    if (c.month) p.push(t('phys.cond.date', { month: c.month, day: c.day, from: hour(c.from), to: hour(c.to) }));
    if (c.months) p.push(t('phys.cond.period', { a: c.months[0], b: c.months[1], from: c.hours[0], to: c.hours[1] }));
    if (r.kind === 'solar') p.push(c.source === 'epw' ? t('phys.cond.epw', { city: c.city }) : t('phys.cond.clear'), c.shades ? '' : t('phys.cond.noshade'));
    else if (c.city) p.push(t('phys.cond.epw', { city: c.city }));
    if (r.kind === 'law') p.push(t('phys.cond.law', { height: c.height, hours: c.hours }));
    if (r.kind === 'wind' || r.kind === 'windyear') p.push(...(c.solver === 'foam' ? [t('phys.cond.foam')] : [t('phys.cond.wind', { h: num(c.h, 2), z0: c.z0 }), t('phys.cond.quick')]));
    if (r.kind === 'comfort') p.push(t(c.wind === 'field' ? 'phys.cond.windfield' : 'phys.cond.windfile'));
    return [...p.filter(Boolean), t('phys.aid')].join(t('phys.sep'));
  };
  const layerName = (l) => t('phys.layer.' + l.id) + (l.dir !== undefined && l.dir !== null ? t('phys.layer.dir', { dir: compass(l.dir) }) : '');
  function pick(r, i) {
    S.res[r.kind] = r; S.step = null;
    const l = r.layers[i], [ramp, digits] = LOOK[l.id] || ['heat', 1], law = l.id === 'law';
    S.shown = { kind: r.kind, i };
    overlay.show({ map: r.map, values: l.values, ramp, digits, classes: l.classes?.map((c) => t('phys.class.' + c)), range: l.classes ? [0, l.classes.length - 1] : law ? [0, r.cond.hours] : l.id === 'svf' ? [0, 1] : l.unit === '%' ? [0, 100] : l.id === 'utci' ? niceRange(l.values, { zero: false }) : niceRange(l.values), unit: unit(l.unit), title: layerName(l), cond: condOf(r), north: S.study.north });
  }
  function shadowAt(k) {
    const r = S.res.sun; if (!r) return;
    S.step = k; const on = new Float32Array(r.map.n); let up = true;
    for (let i = 0; i < r.map.n; i++) { const b = sunAtStep(r.steps, i, k); if (b === null) { up = false; on[i] = 0; } else on[i] = b ? 1 : 0; }
    const s = r.suns.suns[k];
    overlay.show({ map: r.map, values: on, classes: [t('phys.sun.shade'), t('phys.sun.lit')], colors: [[0.2, 0.24, 0.36], [1, 0.93, 0.62]], range: [0, 1], digits: 0, unit: '', title: t('phys.sun.at', { time: hour(r.suns.times[k]) }), cond: [t('phys.cond.day', { month: r.cond.month, day: r.cond.day }), up ? t('phys.sun.position', { alt: num(s.altitude, 0), az: num(s.azimuth, 0) }) : t('phys.sun.down'), t('phys.aid')].join(t('phys.sep')), north: S.study.north });
    S.shown = { kind: 'step', i: k };
  }
  function drawFlow(what) {
    const f = S.flow; if (!f) return;
    const lines = what === 'lines' ? streamlines(f, S.study.scene.ground) : null, s = what === 'section' ? section(f, S.study.scene.ground) : null, vals = s ? s.value : Float32Array.from(lines.flatMap((l) => [...l.v]));
    overlay.show({ map: s, values: s?.value, lines, ramp: 'wind', digits: 2, range: niceRange(vals), unit: '', title: t('phys.flow.' + what) + t('phys.layer.dir', { dir: compass(f.azimuth) }), cond: condOf(S.res.wind), north: S.study.north });
    S.shown = { kind: 'flow', i: what }; render();
  }
  function drawPressure(i) {
    const r = S.res.wind, P = r.pressure; if (!P) return;
    overlay.show({ map: P.map, values: P.values[i], ramp: 'diff', digits: 2, range: [-1, 1], unit: 'Cp', title: t('phys.layer.pressure') + t('phys.layer.dir', { dir: compass(r.cond.directions[i]) }), cond: condOf(r), north: S.study.north });
    S.shown = { kind: 'pressure', i }; render();
  }

  // ---------------------------------------------------------------- running each study
  async function solver() {
    if (S.gpu === undefined) S.gpu = await gpuSolver().catch(() => null);
    if (S.gpu) return S.gpu;
    const { facts: hw } = await machine(), pool = await pagePool(), url = new URL('./lbm-job.js', import.meta.url).href, cpu = (job, o) => pool.run(url, 'windRun', job, { signal: o.signal, onProgress: o.onProgress });
    return Object.assign(cpu, { parallel: Math.max(1, Math.min(8, hw.cores - 1)), kind: 'cpu', maxCells: 4e5 });
  }
  const directions = () => (I.dirs === 1 ? [I.dir0] : Array.from({ length: I.dirs }, (_, i) => i * 360 / I.dirs));
  const runWindStudy = () => run('wind', async (st, o) => {
    const sv = await solver(), want = CELLS[sv.kind][I.quality], cells = Math.min(want, sv.maxCells), dirs = directions(); let mid = null;
    const go = () => st.wind({ ...o, directions: dirs, z0: TERRAIN.find((x) => x[0] === I.terrain)[1], cells, solver: sv, spacing: I.spacing, margin: I.margin, facade: I.facade, onField: (f, i) => { if (i === 0) mid = f; } });
    let r;
    try { r = await go(); } catch (e) { if (sv.kind !== 'gpu' || !['gpu_lost', 'gpu_memory'].includes(e.code)) throw e; S.gpu = null; host.status(t('phys.wind.fallback')); return runCpu(st, o, dirs); }
    S.flow = mid; S.res.windyear = null; year(r, st); return r;
  });
  async function runCpu(st, o, dirs) { const sv = await solver(); let mid = null; const r = await st.wind({ ...o, directions: dirs, z0: TERRAIN.find((x) => x[0] === I.terrain)[1], cells: CELLS.cpu[I.quality], solver: sv, spacing: I.spacing, margin: I.margin, facade: I.facade, onField: (f, i) => { if (i === 0) mid = f; } }); S.flow = mid; year(r, st); return r; }
  function year(r, st = S.study) { S.res.windyear = S.epw && r && r.cond.directions.length > 1 && S.rules ? st.windYear({ wind: r, epw: S.epw, criteria: S.rules.wind.find((x) => x.id === I.criteria) }) : null; }

  async function exportFoam() {
    await run('foam', async (st) => {
      const map = S.res.wind?.map || (await st.sun({ spacing: I.spacing, margin: I.margin, month: 6, day: 21, from: 12, to: 12.2 })).map, pts = Float64Array.from(map.pts); for (let i = 2; i < pts.length; i += 3) pts[i] = st.scene.ground + 1.5;
      const files = foamFiles(st.scene, { directions: directions(), north: st.north, z0: TERRAIN.find((x) => x[0] === I.terrain)[1], uRef: 5, sensors: { n: map.n, pts } });
      const enc = new TextEncoder(); host.download(base() + ' openfoam.zip', await zip(files.map(([name, d]) => ({ name, data: typeof d === 'string' ? enc.encode(d) : d }))), 'application/zip'); return null;   // i18n-ignore: file names
    });
  }
  async function readFoam(list) {
    await run('foamread', async (st, o) => {
      const got = new Map();
      for (const f of list) { const m = /dir(\d{3})/.exec(f.webkitRelativePath || f.name); if (m) got.set(Number(m[1]), readSamples(await f.text())); }
      if (!got.size) throw Object.assign(new Error('names'), { code: 'foam_names' });
      const dirs = [...got.keys()].sort((a, b) => a - b), map = (S.res.wind && !old(S.res.wind) ? S.res.wind.map : (await st.sun({ spacing: I.spacing, margin: I.margin, month: 6, day: 21, from: 12, to: 12.2, ...o })).map), m2 = { ...map, pts: Float64Array.from(map.pts) }; for (let i = 2; i < m2.pts.length; i += 3) m2.pts[i] = st.scene.ground + 1.5;
      const z0 = TERRAIN.find((x) => x[0] === I.terrain)[1], ratios = dirs.map((d) => matchSamples(got.get(d), m2, flowFrame(st.scene, d, st.north), st.scene.ground, 5));
      if (ratios.every((r) => r.every(Number.isNaN))) throw Object.assign(new Error('match'), { code: 'foam_match' });
      const all = ratios.flatMap((r) => [...r]).filter(Number.isFinite), r = { kind: 'wind', map: m2, layers: ratios.map((values, i) => ({ id: 'ratio', dir: dirs[i], unit: '', values })), metrics: [{ id: 'wind.mean', value: all.reduce((s, x) => s + x, 0) / all.length, unit: '' }], cond: { directions: dirs, z0, spacing: map.spacing, solver: 'foam', h: NaN }, hash: st.hash, ratios, facts: [], pressure: null, warn: [] };
      S.flow = null; year(r, st); return r;
    });
  }

  // ---------------------------------------------------------------- pieces of the panel
  const field = (k, label, kind = 'number', o = {}) => el('label', { className: 'fa-field' }, el('span', {}, label), kind === 'select'
    ? el('select', { className: 'select-cc fa-select', 'data-phys-in': k, onchange: (e) => { const v = e.target.value; I[k] = typeof DEFAULTS[k] === 'number' ? Number(v) : v; keep(); o.after?.(); render(); } }, ...o.list.map(([v, w]) => el('option', { value: String(v), selected: String(I[k]) === String(v) }, w)))
    : kind === 'check' ? el('input', { type: 'checkbox', checked: !!I[k], 'data-phys-in': k, onchange: (e) => { I[k] = e.target.checked; keep(); o.after?.(); render(); } })
      : el('input', { type: 'number', className: 'bc-input fa-input', value: String(I[k]), min: String(o.min ?? ''), max: String(o.max ?? ''), step: String(o.step ?? 1), 'data-phys-in': k, onchange: (e) => { const v = Number(e.target.value); if (e.target.value === '' && DEFAULTS[k] === '') I[k] = ''; else if (Number.isFinite(v) && v >= (o.min ?? -1e9) && v <= (o.max ?? 1e9)) I[k] = DEFAULTS[k] === '' ? String(v) : v; else e.target.value = String(I[k]); keep(); o.after?.(); render(); } }));
  const button = (word, fn, { plot = false, off = false, id = '' } = {}) => el('button', { type: 'button', className: (plot ? 'btn-plot' : 'btn-line') + ' btn-sm-cc', disabled: off || !!S.busy, 'data-phys-do': id, onclick: fn }, word);
  const note = (s, cls = 'bc-muted') => el('p', { className: cls }, s);
  const form = (...x) => el('div', { className: 'as-form ph-form' }, ...x);
  const row = (...x) => el('div', { className: 'fa-head ph-row' }, ...x);
  const table = (head, rows, o = {}) => el('div', { className: 'fa-wrap' }, el('table', { className: 'bc-qto-table fa-table ph-table', 'data-phys-table': o.id || '' }, el('thead', {}, el('tr', {}, ...head.map((h) => el('th', {}, h)))), el('tbody', {}, ...rows.map((r) => el('tr', r.on ? { tabindex: '0', onclick: r.on } : {}, ...r.cells.map((c) => el('td', {}, c)))))));
  const sec = (id, title, ...body) => el('details', { className: 'ph-sec', open: S.open.has(id), 'data-phys-sec': id, ontoggle: (e) => { if (e.target.open === S.open.has(id)) return; if (e.target.open) S.open.add(id); else S.open.delete(id); } }, el('summary', { className: 'bc-h' }, title), ...body.flat().filter(Boolean));
  const months = (a, b) => [field(a, t('phys.in.m0'), 'number', { min: 1, max: 12 }), field(b, t('phys.in.m1'), 'number', { min: 1, max: 12 })];
  const hoursIn = (a, b) => [field(a, t('phys.in.h0'), 'number', { min: 0, max: 23 }), field(b, t('phys.in.h1'), 'number', { min: 1, max: 24 })];
  const grid = () => [field('spacing', t('phys.in.spacing'), 'number', { min: 0.5, max: 20, step: 0.5 }), field('margin', t('phys.in.margin'), 'number', { min: 0, max: 500, step: 5 })];
  const metrics = (r) => el('dl', { className: 'ph-metrics', 'data-phys-metrics': r.kind }, ...r.metrics.map((m) => el('div', {}, el('dt', {}, t('phys.metric.' + m.id)), el('dd', {}, num(m.value, m.unit === '' && m.id !== 'rooms.n' ? 2 : 1) + (m.unit ? ' ' + unit(m.unit) : '')))));
  const layers = (r) => (r.layers.length > 1 ? el('div', { className: 'ph-layers', role: 'group', 'aria-label': t('phys.layers') }, ...r.layers.map((l, i) => el('button', { type: 'button', className: 'btn-line btn-sm-cc' + (S.shown?.kind === r.kind && S.shown.i === i ? ' is-on' : ''), 'aria-pressed': S.shown?.kind === r.kind && S.shown.i === i ? 'true' : 'false', 'data-phys-layer': l.id, onclick: () => { pick(r, i); render(); } }, l.dir !== undefined && l.dir !== null ? compass(l.dir) : layerName(l)))) : null);
  const result = (kind, ...more) => { const r = S.res[kind]; if (!r) return []; return [old(r) ? note(t('phys.stale'), 'bc-muted fa-warn') : null, metrics(r), r.map && r.layers.length ? (S.shown?.kind === kind && overlay.on ? null : row(button(t('phys.do.show'), () => { pick(r, 0); render(); }))) : null, layers(r), ...more.map((f) => f(r))].flat().filter(Boolean); };
  const goRoom = (x) => () => host.select([x.id, x.window].filter(Boolean));
  const file = (accept, many, fn, id) => el('input', { type: 'file', className: 'visually-hidden', accept, multiple: many, tabindex: '-1', 'aria-hidden': 'true', 'data-phys-file': id, onchange: (e) => { const l = [...e.target.files]; e.target.value = ''; if (l.length) fn(l); } });
  const chooser = (id) => () => host.pane.querySelector(`[data-phys-file="${id}"]`)?.click();

  async function openEpw(f) { try { S.epw = parseEpw(await f.text()); S.epwName = f.name; S.error = ''; if (site().from === 'none') { I.place = 'epw'; keep(); } if (S.res.wind) year(S.res.wind); host.status(t('phys.epw.read', { city: S.epw.city })); } catch (e) { S.error = why(e); host.status(S.error, true); } render(); }
  async function openContext(f) { try { const r = readContext(await f.text()); if (!r.ok) throw new Error(r.why); S.context = r.ctx; S.contextName = f.name + ':' + f.size; S.stale = true; S.error = ''; await ghosts(); } catch { S.error = t('phys.err.context'); host.status(S.error, true); render(); } }

  function setup() {
    const s = site(), f = facts(), e = S.epw, miss = e ? Object.entries(e.missing).filter(([k, n]) => n > 80 && ['dry', 'rh', 'dni', 'dhi', 'windSpeed'].includes(k)).length : 0;
    const north = Math.round(Math.atan2(f.north[0], f.north[1]) * 1800 / Math.PI) / 10, n = S.study?.scene;
    return sec('setup', t('phys.sec.setup'),
      form(field('place', t('phys.in.place'), 'select', { list: [['', f.lat !== null ? t('phys.place.model', { lat: num(f.lat, 3), lon: num(f.lon, 3) }) : S.context ? t('phys.place.context', { lat: num(S.context.origin.lat, 3), lon: num(S.context.origin.lon, 3) }) : t('phys.place.none')], ...(e ? [['epw', t('phys.place.epw', { city: e.city })]] : []), ...PLACES.map(([k]) => [k, t('phys.place.' + k)]), ['typed', t('phys.place.typed')]] }),
        ...(I.place === 'typed' ? [field('lat', t('phys.in.lat'), 'number', { min: -90, max: 90, step: 0.001 }), field('lon', t('phys.in.lon'), 'number', { min: -180, max: 180, step: 0.001 })] : []),
        field('ground', t('phys.in.ground'), 'number', { min: -500, max: 9000, step: 0.1 })),
      s.lat === null ? note(t('phys.place.need'), 'bc-muted fa-warn') : null,
      note(north ? t('phys.north.turned', { deg: num(north, 1) }) : t('phys.north.up')),
      row(button(e ? t('phys.epw.other') : t('phys.epw.open'), chooser('epw'), { id: 'epw' }), file('.epw', false, (l) => openEpw(l[0]), 'epw'), button(S.context ? t('phys.ctx.other') : t('phys.ctx.open'), chooser('ctx'), { id: 'ctx' }), file('.json,.ccsite', false, (l) => openContext(l[0]), 'ctx')),
      e ? note(t('phys.epw.info', { city: e.city, country: e.country, source: e.source, lat: num(e.lat, 2), lon: num(e.lon, 2) })) : note(t('phys.epw.none')),
      miss ? note(t('phys.epw.missing'), 'bc-muted fa-warn') : null,
      S.context && !['model', 'typed'].includes(s.from) ? note(t('phys.ctx.origin')) : null,
      S.context ? form(field('height', t('phys.in.height'), 'number', { min: 1, max: 600, after: ghosts }), field('ox', t('phys.in.ox'), 'number', { min: -5000, max: 5000, step: 0.5, after: ghosts }), field('oy', t('phys.in.oy'), 'number', { min: -5000, max: 5000, step: 0.5, after: ghosts })) : note(t('phys.ctx.none')),
      n ? note(t('phys.scene', { n: num(n.items.filter((x) => x.design).length, 0), c: num(n.contextCount + n.items.filter((x) => x.part > 0).length, 0), s: num(n.contextSkipped, 0) })) : null);
  }

  function sunSec() {
    const r = S.res.sun, rr = S.res.rooms, L = S.res.law, rule = S.rules?.sunlight.find((x) => x.id === I.rule);
    return sec('sun', t('phys.sec.sun'),
      row(...SUN_DAYS.map(([k, m, d]) => button(t('phys.day.' + k), () => { I.month = m; I.day = d; keep(); render(); }))),
      form(field('month', t('phys.in.month'), 'number', { min: 1, max: 12 }), field('day', t('phys.in.day'), 'number', { min: 1, max: 31 }), ...hoursIn('from', 'to'), field('on', t('phys.in.on'), 'select', { list: [['ground', t('phys.on.ground')], ['facade', t('phys.on.facade')]] }), ...grid()),
      row(button(t('phys.do.sun'), () => run('sun', (st, o) => st.sun({ ...o, month: I.month, day: I.day, from: I.from, to: I.to, on: I.on, spacing: I.spacing, margin: I.margin })), { plot: true, id: 'sun' }), button(t('phys.do.rooms'), () => run('rooms', (st, o) => st.roomSun({ ...o, month: I.month, day: I.day })), { id: 'rooms' })),
      result('sun', (x) => el('label', { className: 'ph-slider' }, el('span', {}, t('phys.sun.slider')), el('input', { type: 'range', min: '0', max: String(x.suns.times.length - 1), value: String(S.step ?? Math.floor(x.suns.times.length / 2)), 'data-phys-step': '', 'aria-valuetext': hour(x.suns.times[S.step ?? 0]), oninput: (e) => shadowAt(Number(e.target.value)) }))),
      rr ? [old(rr) ? note(t('phys.stale'), 'bc-muted fa-warn') : null, el('h3', { className: 'bc-h fa-h3' }, t('phys.rooms.title')), note(t('phys.rooms.about')), metrics(rr), table([t('phys.col.room'), t('phys.col.windows'), t('phys.col.sun')], rr.rooms.map((x) => ({ on: goRoom(x), cells: [x.name || '#' + x.id, num(x.windows, 0), num(x.hours, 1) + ' ' + unit('h')] })), { id: 'rooms' })].flat() : [],
      el('h3', { className: 'bc-h fa-h3' }, t('phys.law.title')), note(t('phys.law.about')),
      S.rules ? form(field('rule', t('phys.in.rule'), 'select', { list: S.rules.sunlight.map((x) => [x.id, t('phys.rule.' + x.id)]) })) : null,
      row(button(t('phys.do.law'), () => run('law', async (st) => { const x = st.law({ rule }); if (!x.map?.n) overlay.hide(); return x; }), { id: 'law', off: !rule })),
      L ? [...result('law'), !L.facts.above ? note(t('phys.law.low', { height: L.cond.height })) : note([t('phys.law.width', { w: num(L.facts.width, 2) }), L.facts.single10 ? t('phys.law.single') : '', L.facts.setback !== null ? t('phys.law.setback', { d: num(L.facts.setback, 2) }) : '', L.facts.setback20 ? t('phys.law.setback20') : ''].filter(Boolean).join(' ')), L.cond.outline ? null : note(t('phys.law.nosite'), 'bc-muted fa-warn'), rule ? note(t('phys.law.source', { source: rule.source, date: S.rules.read })) : null] : null);
  }

  function solarSec() {
    return sec('solar', t('phys.sec.solar'),
      form(...months('sm0', 'sm1'), ...hoursIn('sh0', 'sh1'), field('son', t('phys.in.on'), 'select', { list: [['facade', t('phys.on.facade')], ['ground', t('phys.on.ground')]] }), field('spacing', t('phys.in.spacing'), 'number', { min: 0.5, max: 20, step: 0.5 }), field('albedo', t('phys.in.albedo'), 'number', { min: 0, max: 0.9, step: 0.05 }), field('shades', t('phys.in.shades'), 'check')),
      S.epw ? null : note(t('phys.solar.clear'), 'bc-muted fa-warn'),
      row(button(t('phys.do.solar'), () => run('solar', (st, o) => st.solar({ ...o, epw: S.epw, months: [I.sm0, I.sm1], hours: [I.sh0, I.sh1], on: I.son, spacing: I.spacing, albedo: I.albedo, shades: I.shades })), { plot: true, id: 'solar' })),
      result('solar', (r) => (r.groups.length > 1 ? table([t('phys.col.face'), t('phys.col.area'), t('phys.col.mean'), t('phys.col.peak')], r.groups.sort((a, b) => b.mean - a.mean).map((g) => ({ cells: [t('phys.face.' + g.key), num(g.area, 0), num(g.mean, 0), num(g.peak, 0)] })), { id: 'faces' }) : null),
        (r) => (r.storeys.length > 1 ? table([t('phys.col.storey'), t('phys.col.area'), t('phys.col.mean')], r.storeys.map((g) => ({ cells: [g.key || t('phys.nostorey'), num(g.area, 0), num(g.mean, 0)] })), { id: 'storeys' }) : null),
        (r) => (r.hot.length ? [el('h3', { className: 'bc-h fa-h3' }, t('phys.hot.title')), table([t('phys.col.element'), 'kWh/m²'], r.hot.slice(0, 5).map((h) => ({ on: h.item ? () => host.select([h.item]) : null, cells: [h.name || '#' + (h.item ?? ''), num(h.value, 0)] })), { id: 'hot' })] : null)),
      note(t('phys.solar.limits')));
  }

  function windSec() {
    const r = S.res.wind, y = S.res.windyear, v = S.res.vent;
    const rose = S.epw ? windRose(S.epw, { sectors: 16 }) : null;
    return sec('wind', t('phys.sec.wind'), note(t('phys.wind.limits'), 'bc-muted day-not'),
      form(field('dirs', t('phys.in.dirs'), 'select', { list: [[1, t('phys.dirs.one')], [8, t('phys.dirs.n', { n: 8 })], [16, t('phys.dirs.n', { n: 16 })]] }), I.dirs === 1 ? field('dir0', t('phys.in.dir0'), 'select', { list: Array.from({ length: 16 }, (_, i) => [i * 22.5, compass(i * 22.5)]) }) : null,
        field('terrain', t('phys.in.terrain'), 'select', { list: TERRAIN.map(([k, z]) => [k, t('phys.terrain.' + k, { z0: z })]) }), field('quality', t('phys.in.quality'), 'select', { list: ['quick', 'normal', 'fine'].map((k) => [k, t('phys.quality.' + k)]) }), ...grid(), field('facade', t('phys.in.facade'), 'check')),
      S.gpu === null ? note(t('phys.wind.nogpu'), 'bc-muted fa-warn') : null,
      row(button(t('phys.do.wind'), runWindStudy, { plot: true, id: 'wind' })),
      rose ? el('figure', { className: 'ph-rose' }, roseSvg(rose), el('figcaption', { className: 'bc-muted' }, t('phys.rose', { calm: num(rose.calm * 100, 0) }))) : note(t('phys.wind.noepw')),
      result('wind', (x) => (x.facts.length ? note(t('phys.wind.facts', { h: num(x.cond.h, 2), n: num(x.cond.cells, 0), b: num(100 * Math.max(...x.facts.map((f) => f.blockage)), 1), how: t('phys.solver.' + x.cond.solver) })) : null), (x) => x.warn.map((w) => note(t('phys.warn.' + w), 'bc-muted fa-warn')),
        () => row(S.flow ? button(t('phys.do.section'), () => drawFlow('section'), { id: 'section' }) : null, S.flow ? button(t('phys.do.lines'), () => drawFlow('lines'), { id: 'lines' }) : null, r?.pressure ? button(t('phys.do.pressure'), () => drawPressure(0), { id: 'pressure' }) : null)),
      r && S.shown?.kind === 'pressure' && r.cond.directions.length > 1 ? el('div', { className: 'ph-layers' }, ...r.cond.directions.map((d, i) => el('button', { type: 'button', className: 'btn-line btn-sm-cc' + (S.shown.i === i ? ' is-on' : ''), onclick: () => drawPressure(i) }, compass(d)))) : null,
      S.rules && S.epw ? form(field('criteria', t('phys.in.criteria'), 'select', { list: S.rules.wind.map((x) => [x.id, t('phys.criteria.' + x.id)]), after: () => { if (S.res.wind) { year(S.res.wind); if (S.res.windyear) pick(S.res.windyear, 0); } } })) : null,
      y ? [...result('windyear'), note(t('phys.criteria.about.' + y.cond.criteria, { f: num(y.cond.factor, 2) })), note(t('phys.criteria.source', { source: S.rules.wind.find((x) => x.id === y.cond.criteria).source, date: S.rules.read }))] : null,
      el('h3', { className: 'bc-h fa-h3' }, t('phys.foam.title')), note(t('phys.foam.about'), 'bc-muted day-not'), row(button(t('phys.do.foam'), exportFoam, { id: 'foam' }), button(t('phys.do.foamread'), chooser('foam'), { id: 'foamread' }), file('', true, readFoam, 'foam')),
      el('h3', { className: 'bc-h fa-h3' }, t('phys.vent.title')), note(t('phys.vent.about')),
      form(field('wdir', t('phys.in.wdir'), 'select', { list: Array.from({ length: 16 }, (_, i) => [i * 22.5, compass(i * 22.5)]) }), field('wspeed', t('phys.in.wspeed'), 'number', { min: 0, max: 20, step: 0.5 }), field('tout', t('phys.in.tout'), 'number', { min: -20, max: 45, step: 0.5 }), field('tin', t('phys.in.tin'), 'number', { min: 5, max: 45, step: 0.5 }), field('open', t('phys.in.open'), 'number', { min: 1, max: 100, step: 5 })),
      row(button(t('phys.do.vent'), () => run('vent', async (st) => st.vent({ wind: S.res.wind && !old(S.res.wind) ? S.res.wind : null, direction: I.wdir, speed: I.wspeed, tout: I.tout, tin: I.tin, open: I.open / 100, z0: TERRAIN.find((x) => x[0] === I.terrain)[1] })), { id: 'vent' })),
      v ? [...result('vent'), v.ok ? null : note(t('phys.vent.unsolved'), 'bc-muted fa-warn'), note(t('phys.vent.cp.' + v.cond.cp)), table([t('phys.col.room'), t('phys.col.opening'), t('phys.col.ach')], v.rooms.map((x) => ({ on: goRoom(x), cells: [x.name || '#' + x.id, num(x.open, 1) + ' m²', num(x.ach, 1)] })), { id: 'vent' })] : null);
  }
  function roseSvg(r) {
    const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), m = Math.max(...r.freq) || 1; s.setAttribute('viewBox', '-60 -60 120 120'); s.setAttribute('role', 'img'); s.setAttribute('aria-label', t('phys.rose.label', { dir: compass(r.freq.indexOf(m) * 22.5), share: num(m * 100, 0) }));   // i18n-ignore: SVG
    const add = (n, a, text) => { const x = document.createElementNS(NS, n); for (const [k, v] of Object.entries(a)) x.setAttribute(k, v); if (text) x.textContent = text; s.append(x); };
    for (const c of [22, 44]) add('circle', { r: c, class: 'ph-rose-ring' });
    r.freq.forEach((f, i) => { const a = i * Math.PI / 8, w = Math.PI / 20, R = 44 * f / m, p = (q, l) => (Math.sin(q) * l).toFixed(1) + ' ' + (-Math.cos(q) * l).toFixed(1); add('path', { d: `M0 0L${p(a - w, R)}A${R.toFixed(1)} ${R.toFixed(1)} 0 0 1 ${p(a + w, R)}Z`, class: 'ph-rose-arm' }); });
    for (const [d, x, y] of [[0, 0, -50], [90, 52, 3], [180, 0, 57], [270, -52, 3]]) add('text', { x, y, class: 'ph-rose-text', 'text-anchor': 'middle' }, compass(d));
    return s;
  }

  function comfortSec() {
    const tr = I.tr === '' ? I.tin : Number(I.tr), p = pmv({ ta: I.tin, tr, v: I.v, rh: I.rh, met: I.met, clo: I.clo }), to = (I.tin + tr) / 2, mm = S.epw ? runningMean(S.epw) : null, day = mm ? mm.slice(181, 212).reduce((s, x) => s + x, 0) / 31 : null, a = day === null ? null : adaptive(to, day);
    return sec('comfort', t('phys.sec.comfort'), el('h3', { className: 'bc-h fa-h3' }, t('phys.out.title')),
      form(...months('cm0', 'cm1'), ...hoursIn('ch0', 'ch1')),
      S.epw ? note(t(S.res.wind && !old(S.res.wind) ? 'phys.out.wind' : 'phys.out.nowind')) : note(t('phys.out.needepw'), 'bc-muted fa-warn'),
      row(button(t('phys.do.comfort'), () => run('comfort', (st, o) => st.comfort({ ...o, epw: S.epw, months: [I.cm0, I.cm1], hours: [I.ch0, I.ch1], wind: S.res.wind && !old(S.res.wind) ? S.res.wind : null, z0: TERRAIN.find((x) => x[0] === I.terrain)[1], spacing: Math.max(2, I.spacing), margin: I.margin, albedo: I.albedo })), { plot: true, id: 'comfort', off: !S.epw })),
      result('comfort'), note(t('phys.out.scale', { a: STRESS[5], b: STRESS[6], c: STRESS[7], d: STRESS[8] })), note(t('phys.out.limits')),
      el('h3', { className: 'bc-h fa-h3' }, t('phys.indoor.title')), note(t('phys.indoor.about')),
      form(field('tin', t('phys.in.tin'), 'number', { min: 5, max: 45, step: 0.5 }), field('tr', t('phys.in.tr'), 'number', { min: 5, max: 60, step: 0.5 }), field('rh', t('phys.in.rh'), 'number', { min: 0, max: 100, step: 5 }), field('v', t('phys.in.v'), 'number', { min: 0, max: 2, step: 0.05 }), field('met', t('phys.in.met'), 'number', { min: 0.8, max: 4, step: 0.1 }), field('clo', t('phys.in.clo'), 'number', { min: 0, max: 2, step: 0.1 })),
      el('p', { 'data-phys-pmv': '' }, t('phys.indoor.pmv', { pmv: num(p.pmv, 2), ppd: num(p.ppd, 0), cat: t('phys.cat.' + category(p.pmv)) })),
      a ? note(t('phys.indoor.adaptive', { out: num(day, 1), lo: num(a.lo80, 1), hi: num(a.hi80, 1), inside: t('phys.adaptive.' + a.inside) })) : null);
  }

  // ---------------------------------------------------------------- variants, pictures, files
  const order = ['sun', 'rooms', 'law', 'solar', 'wind', 'windyear', 'vent', 'comfort'], results = () => order.map((k) => S.res[k]).filter((r) => r && !old(r));
  async function saveVariant() { const i = host.pane.querySelector('[data-phys-name]'), name = i?.value.trim() || t('phys.variant.default', { n: (S.variants?.length || 0) + 1 }); try { await store.put(variantOf(name, results(), base())); S.variants = await store.list(); host.status(t('phys.variant.saved', { name })); } catch (e) { S.error = why(e); } render(); }
  function rowsOf(list) { const map = new Map(); for (const v of list) for (const r of v.results) for (const m of r.metrics) { const k = r.kind + '|' + m.id; if (!map.has(k)) map.set(k, { kind: r.kind, id: m.id, unit: m.unit, by: new Map(), conds: [] }); map.get(k).by.set(v.id, m.value); map.get(k).conds.push(r); } return [...map.values()].map((x) => ({ ...x, same: x.conds.every((c) => sameStudy(c, x.conds[0])) })); }
  function showDifference(a, b, i, l) {
    const A = a.results.find((r) => r.kind === i), B = S.res[i]; if (!A || !B) return;
    const la = A.layers.find((x) => x.id === l.id && (x.dir ?? null) === (l.dir ?? null)), d = difference({ ...la, pts: A.pts, nrm: A.nrm }, { values: l.values, pts: B.map.pts, nrm: B.map.nrm }), r = niceRange(d.values, { sym: true });
    overlay.show({ map: B.map, values: d.values, ramp: 'diff', digits: 2, range: r, unit: unit(l.unit), title: t('phys.diff.title', { layer: layerName(l), name: a.name }), cond: [t('phys.diff.share', { p: num(d.share * 100, 0) }), sameStudy(A, B) ? '' : t('phys.diff.conditions'), condOf(B)].filter(Boolean).join(t('phys.sep')), north: S.study.north }); S.shown = { kind: 'diff', i: a.id }; render();
  }
  const shot = () => { const v = host.viewer(); return viewPng({ renderer: v.renderer, render: () => v.renderer.render(v.scene, v.camera), scale: 2, drawOverlay: (g, r) => overlay.draw(g, r) }); };
  async function addFigure() {   // everything is read before the picture is awaited: the result shown may change meanwhile
    const { title, cond } = overlay.state, r = S.res[S.shown?.kind === 'step' ? 'sun' : S.shown?.kind], rows = (r?.metrics || []).map((m) => [t('phys.metric.' + m.id), num(m.value, 2) + (m.unit ? ' ' + unit(m.unit) : '')]);
    try { S.figures.push({ title, cond, picture: await shot(), rows, rowHead: [t('phys.col.metric'), t('phys.col.value')] }); host.status(t('phys.report.added', { n: S.figures.length })); } catch (e) { S.error = why(e); }
    render();
  }
  const cell = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : /^[=+\-@]/.test(s) && !Number.isFinite(Number(s)) ? "'" + s : s; };
  function csv() {
    const out = []; for (const r of results()) { out.push([t('phys.kind.' + r.kind), condOf(r)]); for (const m of r.metrics) out.push([t('phys.metric.' + m.id), Number(m.value.toFixed(4)), unit(m.unit)]);
      if (r.rooms) { out.push([], [t('phys.col.room'), r.kind === 'vent' ? t('phys.col.ach') : t('phys.col.sun')]); for (const x of r.rooms) out.push([x.name || x.id, Number((r.kind === 'vent' ? x.ach : x.hours).toFixed(2))]); }
      if (r.map && r.layers.length) { out.push([], ['X (m)', 'Y (m)', 'Z (m)', ...r.layers.map((l) => layerName(l) + (l.unit ? ' ' + unit(l.unit) : ''))]); for (let i = 0; i < r.map.n; i++) out.push([0, 1, 2].map((k) => Number(r.map.pts[i * 3 + k].toFixed(3))).concat(r.layers.map((l) => (l.classes ? (Number.isFinite(l.values[i]) ? t('phys.class.' + l.classes[l.values[i]]) : '') : Number.isFinite(l.values[i]) ? Number(l.values[i].toFixed(4)) : '')))); } out.push([]); }
    host.download(base() + ' environment.csv', '﻿' + out.map((r) => r.map(cell).join(',')).join('\r\n'), 'text/csv');   // i18n-ignore: file names
  }
  async function pdf() {
    const list = (S.variants || []).filter((v) => S.pick.includes(v.id)), rows = list.length ? rowsOf(list).map((r) => [t('phys.kind.' + r.kind) + t('phys.colon') + t('phys.metric.' + r.id) + (r.unit ? ' (' + unit(r.unit) + ')' : ''), ...list.map((v) => num(r.by.get(v.id), 2))]) : results().flatMap((r) => r.metrics.map((m) => [t('phys.kind.' + r.kind) + t('phys.colon') + t('phys.metric.' + m.id), num(m.value, 2) + (m.unit ? ' ' + unit(m.unit) : '')]));
    try { host.download(base() + ' environment.pdf', await reportPdf({ title: t('phys.report.title'), sub: base() + t('phys.sep') + new Date().toLocaleDateString(), notes: [t('phys.report.note'), ...(S.res.wind ? [t('phys.wind.limits')] : [])], table: rows.length ? { head: list.length ? [t('phys.col.metric'), ...list.map((v) => v.name)] : [t('phys.col.metric'), t('phys.col.value')], rows } : null, figures: S.figures, foot: t('phys.aid') }), 'application/pdf'); } catch (e) { S.error = why(e); render(); }   // i18n-ignore: file names
  }
  function compareSec() {
    const V = S.variants || [], list = V.filter((v) => S.pick.includes(v.id)), can = results().length > 0, B = S.res[S.shown?.kind], l = B?.layers[S.shown.i];
    return sec('compare', t('phys.sec.compare'), note(t('phys.variant.about')),
      row(el('input', { type: 'text', className: 'bc-input fa-input', maxlength: '60', placeholder: t('phys.variant.name'), 'aria-label': t('phys.variant.name'), 'data-phys-name': '' }), button(t('phys.do.save'), saveVariant, { off: !can, id: 'save' })),
      V.length ? el('ul', { className: 'ph-variants' }, ...V.map((v) => el('li', {}, el('label', {}, el('input', { type: 'checkbox', checked: S.pick.includes(v.id), onchange: (e) => { S.pick = e.target.checked ? [...S.pick, v.id] : S.pick.filter((x) => x !== v.id); render(); } }), ' ', v.name, el('span', { className: 'bc-muted' }, ' ' + v.file + t('phys.sep') + new Date(v.time).toLocaleString())), el('span', { className: 'ph-variant-acts' }, l && !l.classes && v.results.some((r) => r.kind === B.kind && r.layers.some((x) => x.id === l.id && (x.dir ?? null) === (l.dir ?? null))) ? el('button', { type: 'button', className: 'bc-linkbtn', onclick: () => showDifference(v, null, B.kind, l) }, t('phys.do.diff')) : null, el('button', { type: 'button', className: 'bc-linkbtn', onclick: async () => { await store.remove(v.id); S.pick = S.pick.filter((x) => x !== v.id); S.variants = await store.list(); render(); } }, t('phys.do.remove')))))) : note(t('phys.variant.none')),
      list.length ? [table([t('phys.col.metric'), ...list.map((v) => v.name)], rowsOf(list).map((r) => ({ cells: [t('phys.kind.' + r.kind) + t('phys.colon') + t('phys.metric.' + r.id) + (r.unit ? ' (' + unit(r.unit) + ')' : '') + (r.same ? '' : ' *'), ...list.map((v) => num(r.by.get(v.id), 2))] })), { id: 'compare' }), rowsOf(list).some((r) => !r.same) ? note(t('phys.variant.star')) : null].filter(Boolean) : null,
      el('h3', { className: 'bc-h fa-h3' }, t('phys.out.files')),
      row(button(t('phys.do.png'), async () => host.download(base() + ' environment.png', await shot(), 'image/png'), { off: !overlay.on, id: 'png' }), button(t('phys.do.figure'), addFigure, { off: !overlay.on, id: 'figure' }), button(t('phys.do.pdf', { n: S.figures.length }), pdf, { off: !can && !list.length, id: 'pdf' }), button(t('phys.do.csv'), csv, { off: !can, id: 'csv' }), S.figures.length ? button(t('phys.do.clearfig'), () => { S.figures = []; render(); }) : null));   // i18n-ignore: file names
  }

  function render() {
    if (!host.shown()) return;
    if (!host.editor()) { host.pane.replaceChildren(note(t('phys.needs-ifc'))); return; }
    if (S.study && !S.busy && S.which !== which()) S.stale = true;
    if (!S.rules) { S.rules = 'loading'; const get = async (f) => (await fetch(new URL(f, import.meta.url))).json(); Promise.all([get('./rules-tw.json'), get('./rules-wind.json'), store.list()]).then(([a, b, v]) => { S.rules = { sunlight: a.sunlight, wind: b.criteria, read: a.read }; S.variants = v; if (S.res.wind) year(S.res.wind); render(); }, () => { S.rules = null; S.error = t('phys.err.rules'); }); }
    const ready = S.rules === 'loading', hold = S.rules; if (ready) S.rules = null;
    const top = host.pane.closest('.bc-sec')?.parentElement, y = top?.scrollTop, focus = document.activeElement?.dataset?.physIn;
    host.pane.replaceChildren(note(t('phys.intro')), note(t('phys.not'), 'bc-muted day-not'),
      S.busy ? el('div', { className: 'ph-busy', role: 'status' }, el('span', {}, t('phys.busy.' + S.busy.kind)), el('progress', { max: 1, value: S.busy.p, 'data-phys-progress': '' }), el('button', { type: 'button', className: 'btn-line btn-sm-cc', onclick: () => S.busy?.ctl.abort() }, t('phys.do.cancel'))) : '',
      S.error ? note(S.error, 'fa-error') : '',
      overlay.on ? row(button(t('phys.do.hide'), () => { overlay.hide(); S.shown = null; render(); }, { id: 'hide' })) : '',
      setup(), sunSec(), solarSec(), windSec(), comfortSec(), compareSec());
    S.rules = hold;
    if (top && y !== undefined) top.scrollTop = y;
    if (focus) host.pane.querySelector(`[data-phys-in="${focus}"]`)?.focus({ preventScroll: true });
  }
  return {
    render, state: S, inputs: I, overlay, openEpw, openContext, readFoam,
    changed() { S.stale = true; S.facts = null; S.flow = null; if (!host.editor()) { overlay.hide(); overlay.neighbours([]); S.res = {}; S.study = null; S.shown = null; } render(); },
    hide() { overlay.hide(); S.shown = null; },
  };
}
