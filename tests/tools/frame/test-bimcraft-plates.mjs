#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * test-bimcraft-plates.mjs — concrete slabs and walls in BimCraft's frame analysis (analysis-bim.js + analysis-plates.js): they share nodes
 * with the beams, columns, walls and slabs they meet, their feet are held, and the results agree with statics worked by hand. What
 * cannot be joined is left out and listed, and never stops the analysis of the frame.
 *
 *   node tools/frame/test-bimcraft-plates.mjs [--verbose]
 */
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const VERBOSE = process.argv.includes('--verbose');
let pass = 0, fail = 0;
const ok = (c, name, extra = '') => { if (c) { pass++; if (VERBOSE) console.log('  ok   ' + name + (extra ? ' — ' + extra : '')); } else { fail++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); } };
const rel = (a, b) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-300);
const BC = path.join(ROOT, 'public_html/assets/apps/bimcraft/dev');
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(spec, ctx, next) {
  if (spec === 'manifold-3d') return { url: ${JSON.stringify(pathToFileURL(path.join(ROOT, 'public_html/assets/vendor/manifold-3d/current/manifold.js')).href)}, shortCircuit: true };
  return next(spec, ctx);
}`), import.meta.url);
const bl = (f) => import(pathToFileURL(path.join(BC, f)).href);
const lang = (l) => JSON.parse(fs.readFileSync(path.join(BC, 'lang', l + '.json'), 'utf8')), en = lang('en');
(await bl('i18n.js')).init({ strings: en });
const AB = await bl('analysis-bim.js'), AP = await bl('analysis-plates.js'), FPN = await bl('frame/frame-panel.js'), FS = await bl('frame/frame-solve.js'), PS = await bl('frame/plate-solve.js');
const FM = await bl('frame/frame-model.js'), FC = await bl('frame/frame-concrete.js'), FD = await bl('frame/frame-design.js'), RD = await bl('frame/rc-design.js'), FR = await bl('frame/frame-report.js');

// ---------------------------------------------------------------------------------------------------------------- helpers
const G9 = 9.80665, RHO = 2400e-9 * G9;                  // N/mm³ of concrete
const rect = (b, h) => ({ name: b + 'x' + h, A: b * h, Iy: b * h ** 3 / 12, Iz: h * b ** 3 / 12, J: 0.2 * b * h * Math.min(b, h) ** 2 });
const CONC = { name: 'Concrete', kind: 'concrete', E: 30000, G: 12500, rho: 2400 };
let n = 0;
const col = (x, y, z0 = 0, z1 = 3000, s = 400) => ({ id: ++n, gid: 'C' + n, cls: 'IfcColumn', type: 'column', name: 'C' + n, a: [x, y, z0], b: [x, y, z1], U: [1, 0, 0], V: [0, 1, 0], box: [s, s], sec: rect(s, s), size: s, mat: CONC });
const beam = (p, q, z = 2700, b = 300, h = 600, more = {}) => { const d = [q[0] - p[0], q[1] - p[1]], L = Math.hypot(...d); return { id: ++n, gid: 'B' + n, cls: 'IfcBeam', type: 'beam', name: 'B' + n, a: [...p, z], b: [...q, z], U: [-d[1] / L, d[0] / L, 0], V: [0, 0, 1], box: [b, h], sec: rect(b, h), size: Math.max(b, h), mat: CONC, ...more }; };
const slab = (id, outline, z = 2925, t = 150, more = {}) => ({ id, ref: id, outline, z, t, ...more });
const wall = (id, from, to, z0 = 0, z1 = 3000, t = 200, more = {}) => ({ id, ref: id, from, to, z0, z1, t, ...more });
const box = (a, b, c, d) => [[a, c], [b, c], [b, d], [a, d]];
const P = [[0, 0], [6000, 0], [6000, 5000], [0, 5000]];
const cols = (z0, z1) => P.map(([x, y]) => col(x, y, z0, z1)), beams = (z) => P.map((p, i) => beam(p, P[(i + 1) % 4], z));
const floor = (id = 'S', z = 2925) => slab(id, box(150, 5850, 150, 4850), z);
const settings = (o = {}) => ({ ...FPN.defaultAnalysis((k) => k), ...o });
const run = (elements, slabs = [], walls = [], A = settings()) => {
  const { frame, sol } = AB.analyseElements({ elements, slabs, walls, skipped: [] }, A, { name: 't' }), m = frame.model, key = 'case:' + A.cases[0].id;
  return { frame, sol, m, A, key, R: sol.results?.[key], at: new Map(m.nodes.map((x) => [x.id, x])), plates: m.plates || [], left: frame.skipped.map((s) => s.id + ' ' + s.why).join(', '), note: (k) => frame.notes.find((x) => x.key === 'frame.note.' + k)?.n };
};
const weight = (elements, slabs, walls) => elements.reduce((s, e) => s + e.sec.A * Math.hypot(...e.b.map((v, i) => v - e.a[i])) * RHO, 0) + slabs.reduce((s, q) => s + q, 0) + walls.reduce((s, q) => s + q, 0);
/** Largest node of plate p along axis 'x' | 'y' | 'z' less the smallest. */
const wide = (r, p, k) => { const v = p.nodes.map((q) => r.at.get(q)[k]); return Math.max(...v) - Math.min(...v); };
const mid = (r, p, k) => p.nodes.reduce((s, q) => s + r.at.get(q)[k], 0) / 4;
const area = (r, p) => { const v = p.nodes.map((q) => r.at.get(q)); const c = (a, b) => [a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x]; const s = [0, 0, 0]; v.forEach((a, i) => { const b = v[(i + 1) % 4], q = c(a, b); for (let k = 0; k < 3; k++) s[k] += q[k]; }); return Math.hypot(...s) / 2; };
const sumArea = (r, id) => r.plates.filter((p) => !id || p.id.startsWith(id)).reduce((s, p) => s + area(r, p), 0);
/** Slab moment about y over the whole width (N·mm), at the column of plates whose middle is x. */
const slabMoment = (r, x) => { let s = 0; r.m.plates.forEach((p, k) => { if (wide(r, p, 'z') < 1 && Math.abs(mid(r, p, 'x') - x) < 1) s += PS.plateCentre(r.sol.prep, r.R, k)[3] * wide(r, p, 'y'); }); return s; };
const beamMoment = (r, x) => { let s = 0; r.m.members.forEach((b, k) => { const a = r.at.get(b.i), e = r.at.get(b.j); if (Math.abs(a.y - e.y) > 1 || Math.abs(a.z - e.z) > 1 || Math.min(a.x, e.x) > x || Math.max(a.x, e.x) <= x) return; const N = 40, d = FS.diagram(r.sol.prep, r.R, k, N), t = Math.abs(x - a.x) / Math.abs(e.x - a.x) * N, i = Math.min(N - 1, Math.floor(t)); s += d.My[i] + (d.My[i + 1] - d.My[i]) * (t - i); }); return s; };
const xsOf = (r) => [...new Set(r.plates.filter((p) => wide(r, p, 'z') < 1).map((p) => Math.round(mid(r, p, 'x') * 1000) / 1000))].sort((a, b) => a - b);
const most = (r) => { let v = 0; for (let k = 0; k < r.R.u.length; k += 6) v = Math.max(v, Math.hypot(r.R.u[k], r.R.u[k + 1], r.R.u[k + 2])); return v; };

console.log('Slabs and walls against statics worked by hand');
{
  // a floor spanning one way between two walls: M(x) less the free parabola q x (L − x) / 2 is one constant, the end moment, whatever the walls' stiffness
  const r = run([], [slab('S', box(100, 5900, 0, 5000))], [wall('A', [0, 0], [0, 5000]), wall('B', [6000, 0], [6000, 5000])]);
  ok(r.sol.ok && r.note('plate-slabs') === 1 && r.note('plate-walls') === 2 && !r.left, 'a floor on two walls: solved, nothing left out', JSON.stringify(r.sol.error || r.left));
  const q = RHO * 150, c = xsOf(r).map((x) => slabMoment(r, x) / 5000 - q * x * (6000 - x) / 2), free = q * 6000 ** 2 / 8;
  ok(c.length >= 12 && (Math.max(...c) - Math.min(...c)) / free < 0.002 && c[0] < 0 && -c[0] < free, 'the floor carries q L² / 8 between its walls, and its ends turn them', c.map((v) => (v / 1000).toFixed(2)).join(' '));
  const W = weight([], [6000 * 5000 * 150 * RHO], [2 * 5000 * 2925 * 200 * RHO]);
  ok(rel(-r.R.applied[2], W) < 1e-9 && rel(r.R.reacted[2], W) < 1e-6, 'their weight, by volume, is what the ground takes', [W, r.R.reacted[2]].join(' '));
}
{
  // a floor on two beams and four columns: beams and floor together carry W L² / 8
  const els = [...cols(), beam(P[0], P[1]), beam(P[3], P[2])], r = run(els, [slab('S', box(0, 6000, 150, 4850))]);
  const W = RHO * 150 * 5000 + 2 * RHO * 300 * 600, free = W * 6000 ** 2 / 8;
  const c = xsOf(r).map((x) => slabMoment(r, x) + beamMoment(r, x) - W * x * (6000 - x) / 2);
  ok(r.sol.ok && (Math.max(...c) - Math.min(...c)) / free < 0.01, 'a floor on two beams: at every cut the beams and the floor carry the whole moment together', c.map((v) => (v / free * 100).toFixed(1) + ' %').join(' '));
  ok(beamMoment(r, 3000) > 3 * Math.abs(slabMoment(r, xsOf(r)[Math.floor(xsOf(r).length / 2)])), 'most of it in the beams');
}
{
  // a wall of its own as a cantilever, pushed along its length at the top: P H³ / 3EI + 1.2 P H / GA
  const L = 2000, H = 9000, t = 200, F = 1e5, A = settings();
  A.cases = [{ id: 'W', name: 'W', kind: 'wind', selfWeight: 0, loads: [0, 1].map((k) => ({ type: 'node', at: [k * L, 0, H], F: [F / 2, 0, 0, 0, 0, 0] })) }]; A.combos = [];
  const r = run([], [], [wall('W', [0, 0], [L, 0], 0, H, t)], A), E = 4700 * Math.sqrt(28), hand = F * H ** 3 / (3 * E * t * L ** 3 / 12) + 1.2 * F * H / (E / 2.4 * L * t);
  const top = [...r.at.values()].filter((q) => Math.abs(q.z - H) < 1), u = top.reduce((s, q) => s + r.R.u[6 * r.sol.prep.idx.get(q.id)], 0) / top.length;
  ok(r.sol.ok && rel(u, hand) < 0.03 && rel(-r.R.reacted[0], F) < 1e-6, 'a wall pushed at its top moves as a cantilever does (bending and shear, within 3 %)', u.toFixed(3) + ' mm, by hand ' + hand.toFixed(3));
}

console.log('Joined on shared nodes');
{
  const els = [...cols(), ...beams()], r = run(els, [floor()], [wall('A', [200, 0], [3000, 0], 0, 2850), wall('F', [2000, 3000], [4000, 3000], 0, 2850)]);
  const at = (x, y, z) => [...r.at.values()].filter((q) => Math.hypot(q.x - x, q.y - y, q.z - z) < 1), users = (id) => [r.m.members.filter((m) => m.i === id || m.j === id).length, r.plates.filter((p) => p.id.startsWith('slab') && p.nodes.includes(id)).length, r.plates.filter((p) => p.id.startsWith('wall') && p.nodes.includes(id)).length];
  const corner = at(0, 0, 2700), top = at(2000, 3000, 2700);
  ok(corner.length === 1 && users(corner[0].id).every((k) => k > 0), 'a column, two beams, the floor and a wall that stops at the column\'s face meet in one node', corner.map((q) => users(q.id)).join('|'));
  ok(top.length === 1 && users(top[0].id)[1] > 0 && users(top[0].id)[2] > 0, 'a wall under the middle of the floor shares its top nodes with it');
  ok(r.plates.every((p) => wide(r, p, 'z') < 1 ? p.nodes.every((q) => Math.abs(r.at.get(q).z - 2700) < 1) : true) && Math.max(...r.m.nodes.filter((q) => q.z > 2701).map((q) => q.z), 0) <= 3000, 'the floor lies in the beams\' plane');
  const loose = r.m.nodes.filter((q) => !r.m.members.some((m) => m.i === q.id || m.j === q.id) && !r.plates.some((p) => p.nodes.includes(q.id)));
  ok(!loose.length && r.m.nodes.every((a, i) => r.m.nodes.every((b, j) => j <= i || Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) > 5)), 'no node on its own, no two in one place');
  ok(r.note('plate-feet-fixed') === 2 && r.m.supports.every((s) => r.at.get(s.node).z === 0 && s.fix.every(Boolean)), 'the feet of both walls are held like the column bases');
}
{
  const turn = (th, o) => { const c = Math.cos(th), s = Math.sin(th); return { p: ([x, y]) => [o[0] + c * x - s * y, o[1] + s * x + c * y], U: [c, s, 0], V: [-s, c, 0] }; };
  const both = (T) => {
    const cc = (z0, z1) => P.map((p) => ({ ...col(...T.p(p), z0, z1), U: T.U, V: T.V })), bb = (z) => P.map((p, i) => beam(T.p(p), T.p(P[(i + 1) % 4]), z)), sl = (id, z) => slab(id, box(150, 5850, 150, 4850).map(T.p), z);
    return run([...cc(0, 3000), ...cc(3000, 6000), ...bb(2700), ...bb(5700)], [sl('S1', 2925), sl('S2', 5925)], [wall('W1', T.p([200, 2500]), T.p([3000, 2500]), 0, 2850, 200, { openings: [{ u0: 500, u1: 1400, v0: 0, v1: 2100 }] }), wall('W2', T.p([3000, 2500]), T.p([200, 2500]), 3000, 5850)]);
  };
  const a = both(turn(0, [0, 0])), others = [both(turn(Math.PI / 6, [0, 0])), both(turn(0.2, [2.5e8, 2.65e9])), both(turn(Math.PI / 2, [0, 0]))];
  ok(a.sol.ok && a.note('plate-feet-fixed') === 1 && !a.left, 'two storeys: only the lower wall stands on the ground, the upper one on the floor and it', a.left);
  ok(others.every((r) => r.plates.length === a.plates.length && r.m.members.length === a.m.members.length && rel(most(r), most(a)) < 1e-4), 'the same building turned by 30°, by 90°, and far from the origin (TWD97): the same mesh and movement', [a, ...others].map((r) => most(r).toPrecision(6)).join(' '));
  const again = a.m.nodes.map((q) => ({ type: 'node', at: [q.x, q.y, q.z], F: [1, 0, 0, 0, 0, 0] }));   // forces kept in the settings by their place (the earthquake cases are) find their nodes again
  const S = settings(); S.cases = [...S.cases, { id: 'N', name: 'N', kind: 'other', selfWeight: 0, loads: again }];
  n = 0; const els = [...cols(0, 3000), ...cols(3000, 6000), ...beams(2700), ...beams(5700)], w = [wall('W1', [200, 2500], [3000, 2500], 0, 2850, 200, { openings: [{ u0: 500, u1: 1400, v0: 0, v1: 2100 }] }), wall('W2', [3000, 2500], [200, 2500], 3000, 5850)];
  const b = run(els, [floor('S1', 2925), floor('S2', 5925)], w, S);
  ok(b.m.cases[b.m.cases.length - 1].loads.length === again.length && b.m.nodes.length === a.m.nodes.length, 'forces kept at the places of its nodes find those nodes again', b.m.cases[b.m.cases.length - 1].loads.length + ' of ' + again.length);

  // the Seismic block: floors, their weights, forces, reactions
  const D = S.cases[0].id, fl = FC.suggestFloors(a.m), wt = FC.floorWeights(a.m, [{ id: D, f: 1 }], fl);
  ok(fl.map((f) => f.z).join() === '2700,5700', 'the floors suggested are the two levels, not the heights of the walls\' nodes', JSON.stringify(fl.map((f) => f.z)));
  ok(rel(wt.total, a.R.reacted[2]) < 1e-9 && rel(wt.weights.F1 + wt.weights.F2 + wt.ground, wt.total) < 1e-9, 'the floors\' weights and the ground\'s share make the whole weight, slabs and walls with it');
  const E = settings(); E.concrete = FC.cleanConcrete({ mat: { fc: 28, cracked: true }, floors: fl.map((f) => ({ ...f, w: wt.weights[f.id] / 1000 })) });
  const lay = [els, [floor('S1', 2925), floor('S2', 5925)], w], q = FC.seismicCases(run(...lay, E).frame, E.concrete);
  E.cases = [...E.cases, ...q.cases];
  const e = run(...lay, E), X = e.sol.results['case:EX1'], sum = q.cases.find((c) => c.id === 'EX1').loads.reduce((s, l) => s + l.F[0], 0);
  ok(q.ok && sum > 1000 && rel(-X.reacted[0], sum) < 1e-6, 'its earthquake forces all reach the ground', (sum / 1000).toFixed(1) + ' kN');
}

console.log('Openings');
{
  const r = run([], [], [wall('W', [0, 0], [6000, 0], 0, 3000, 200, { openings: [{ u0: 1000, u1: 1900, v0: 0, v1: 2100 }, { u0: 3000, u1: 4500, v0: 900, v1: 2100 }, { u0: 5200, u1: 5400, v0: 500, v1: 700 }] })]);
  ok(r.sol.ok && rel(sumArea(r), 6000 * 3000 - 900 * 2100 - 1500 * 1200) < 1e-9, 'a wall with a door and a window: its plates are the wall less both; a 200 mm hole is not cut', (sumArea(r) / 1e6).toFixed(3) + ' m²');
  ok(!r.m.supports.some((s) => { const q = r.at.get(s.node); return q.x > 1001 && q.x < 1899; }), 'no support in the doorway');
  const s = run([...cols(), ...beams()], [slab('S', box(150, 5850, 150, 4850), 2925, 150, { holes: [box(2000, 4000, 2000, 3500)] })]);
  ok(s.sol.ok && rel(sumArea(s), 6000 * 5000 - 2000 * 1500) < 1e-9, 'a floor with a stair opening', (sumArea(s) / 1e6).toFixed(3) + ' m²');
}

console.log('Loads spread over slabs');
{
  const live = (...loads) => { const A = settings(); A.cases[1].loads = loads; A.combos = [{ id: 'U', name: '1.2D+1.6L', factors: [{ case: A.cases[0].id, f: 1.2 }, { case: A.cases[1].id, f: 1.6 }] }]; return A; };
  const on = (slab, q) => ({ type: 'area', slab, dir: 'Z', q }), L = (r) => r.sol.results['case:' + r.A.cases[1].id];
  // 3 kN/m² on a floor of 6 m × 5 m between two walls: 90 kN, and q L² / 8 = 13.5 kNm/m less one constant end moment
  const two = [[slab('S', box(100, 5900, 0, 5000))], [wall('A', [0, 0], [0, 5000]), wall('B', [6000, 0], [6000, 5000])]], r = run([], ...two, live(on('S', -3)));
  ok(r.sol.ok && rel(-L(r).applied[2], 90000) < 1e-9 && rel(L(r).reacted[2], 90000) < 1e-6, '3 kN/m² on 30 m²: 90 kN, all of it on the ground', String(L(r).reacted[2]));
  const m = { ...r, R: L(r) }, c = xsOf(r).map((x) => slabMoment(m, x) / 5000 - 0.003 * x * (6000 - x) / 2);
  ok((Math.max(...c) - Math.min(...c)) / 13500 < 0.002 && c[0] < 0, 'and the floor carries q L² / 8 = 13.5 kNm/m of it between its walls', c.map((v) => (v / 1000).toFixed(2)).join(' '));
  const D = r.sol.results[r.key].reacted[2], U = r.sol.results['combo:U'].reacted[2];
  ok(rel(U, 1.2 * D + 1.6 * 90000) < 1e-6 && rel(D, run([], ...two).R.reacted[2]) < 1e-9, 'the combination 1.2 D + 1.6 L has both, and the dead case is what it was', (U / 1000).toFixed(2) + ' kN');
  // a load of the floor's own weight moves it as its own weight does
  const own = run([...cols(), ...beams()], [floor()], [], live(on('S', -2400 * 9.80665 * 0.15 / 1000))), none = run([...cols(), ...beams()], [], []);
  ok(rel(L(own).reacted[2], own.R.reacted[2] - none.R.reacted[2]) < 1e-6, 'a load as heavy as the floor puts as much on the ground as the floor');

  // each floor its own load; two on one add up; an opening carries none
  const els = [...cols(0, 3000), ...cols(3000, 6000), ...beams(2700), ...beams(5700)], fl = [slab('S1', box(150, 5850, 150, 4850), 2925, 150, { holes: [box(2000, 4000, 2000, 3500)] }), floor('S2', 5925)];
  const f = run(els, fl, [], live(on('S1', -2), on('S1', -0.5), on('S2', -1.5)));
  ok(rel(L(f).reacted[2], 2500 * (30 - 3) + 1500 * 30) < 1e-6, 'two floors, one with a stair opening of 3 m²: (2 + 0.5) × 27 + 1.5 × 30 = 112.5 kN', (L(f).reacted[2] / 1000).toFixed(3));
  ok(f.m.cases[1].loads.length === f.plates.length && !(f.sol.warnings || []).length && f.m.slabLoads.length === 3 && rel(f.m.slabLoads[0].area, 27e6) < 1e-9, 'one load for each plate in the solver, three for the reader');
  const T = FR.reportTables(FR.reportData(f.m, f.sol), (k, v) => k + (v ? JSON.stringify(v) : ''), { model: f.m }), tab = T.find((x) => x.title === 'frame.rep.slab-loads'), cs = T.find((x) => x.title === 'frame.rep.cases');
  ok(cs.rows[1][3] === '3' && tab?.rows.length === 3 && rel(tab.rows.reduce((a, x) => a + Number(x[5]), 0), 112.5) < 1e-4 && tab.rows[0][2] === '3000', 'the report counts three loads and lists each with its slab, height, area and total', JSON.stringify([cs.rows, tab?.rows]));
  const fs2 = FC.suggestFloors(f.m), w = FC.floorWeights(f.m, [{ id: f.A.cases[1].id, f: 0.25 }], fs2);
  ok(rel(w.total, 0.25 * 112500) < 1e-9, 'a quarter of the live load as seismic weight: 28.1 kN on the floors', (w.total / 1000).toFixed(3));
  const T30 = (q) => [Math.cos(0.5) * q[0] - Math.sin(0.5) * q[1] + 2.5e8, Math.sin(0.5) * q[0] + Math.cos(0.5) * q[1] + 2.65e9], tw = run([], [slab('S', two[0][0].outline.map(T30))], two[1].map((x) => ({ ...x, from: T30(x.from), to: T30(x.to) })), live(on('S', -3)));
  ok(rel(L(tw).reacted[2], 90000) < 1e-6, 'the same 90 kN on a turned building far from the origin');

  // a load whose slab is not in the analysis
  const lost = run([...cols(), ...beams()], [slab('K', [[0, 0], [6000, 0], [5000, 5000], [0, 5000]])], [], live(on('K', -2), on('deleted', -2))), gr = run([...cols(), ...beams()], [slab('G', box(0, 6000, 0, 5000), -75)], [], live(on('G', -2)));
  ok(lost.sol.ok && lost.note('plate-loads-off') === 2 && !lost.m.slabLoads && Math.abs(L(lost).applied[2]) < 1e-9, 'on a slab that was left out, or is gone from the model: said, and not counted');
  ok(gr.sol.ok && gr.note('plate-loads-off') === undefined && gr.note('plate-ground') === 1, 'on a slab on the ground: the ground takes it, nothing is missing from the frame');

  // the settings are untrusted
  const clean = FPN.cleanAnalysis({ cases: [{ id: 'L', name: 'L', kind: 'live', loads: [on('S', -2), on('', -2), on('S', 0), on('S', 'x'), on('S', NaN), on('S', 1e9), { ...on('S', -2), dir: 'X' }, { type: 'area', plate: 'p', dir: 'Z', p: 1 }, { ...on('S', '-3'), extra: 1 }] }] });
  ok(JSON.stringify(clean.cases[0].loads) === JSON.stringify([on('S', -2), on('S', -3)]), 'loads without a slab, a number or a way down are dropped when the settings are read', JSON.stringify(clean.cases[0].loads));
}

console.log('A beam or column cut by the plates\' nodes stays one member');
{
  // the same steel floor beams with and without the slab: the checks see 6 m and 5 m spans, once each
  const W = { name: 'IPE300', A: 5381, Iy: 83.56e6, Iz: 6.038e6, J: 201e3, shape: { kind: 'I', d: 300, bf: 150, tw: 7.1, tf: 10.7, r: 15 } }, steel = { name: 'Steel S355', kind: 'steel', ...FM.STEEL };
  const make = () => { n = 0; return [...cols(), ...P.map((p, i) => beam(p, P[(i + 1) % 4], 2700, 150, 300, { sec: W, mat: steel }))]; };
  const A = settings(); A.combos = [{ id: 'U', name: 'U', limit: 'strength', clause: 'x', factors: [{ case: A.cases[0].id, f: 1.4 }] }, { id: 'S', name: 'S', limit: 'service', clause: 'x', factors: [{ case: A.cases[0].id, f: 1 }] }];
  const bare = run(make(), [], [], A), r = run(make(), [floor()], [], A);
  const cut = r.frame.parts.get('B5');
  ok(bare.frame.parts.get('B5').length === 1 && cut.length > 8 && cut[0].s0 === 0 && rel(cut[cut.length - 1].s1, 6000) < 1e-9, 'the beam is cut at the plates\' nodes', cut.length + ' pieces');
  const chk = (x) => FD.checkFrame(x.m, x.sol, { code: 'en', grade: 'S355', deflLimit: 360 });
  const c0 = chk(bare), c1 = chk(r), rows = c1.members.filter((m) => m.span === 'B5');
  ok(c0.ok && c1.ok && rows.length === cut.length && rows.every((m) => rel(m.L, 6000) < 1e-9 && rel(m.defl.L, 6000) < 1e-9) && rel(c0.members.find((m) => m.id === 'B5').L, 6000) < 1e-9, 'its steel check uses the 6 m between the columns, not a plate\'s 500 mm', JSON.stringify(rows.slice(0, 2).map((m) => [m.L, m.lb])));
  ok(JSON.stringify(c1.counts.checked) === JSON.stringify(c0.counts.checked) && FS.onePerSpan(c1.members).length === c0.members.length, 'as many members in the check\'s table as were drawn', JSON.stringify([c0.counts, c1.counts]));
  ok(new Set(rows.map((m) => m.defl.value)).size === 1 && rows[0].defl.value > 0, 'one deflection for the span');
  const data = FR.reportData(r.m, r.sol);
  ok(JSON.stringify(data).length > 0 && FR.reportTables(data, (k, v) => k + JSON.stringify(v || ''), { notes: [], model: r.m }).length > 0, 'the report is made');

  // by hand: a simply supported beam in one piece and in four pieces of one span
  const L = 6000, w = 10, sec = { id: 's', name: 's', ...rect(300, 600) }, mt = { id: 'g', name: 'g', E: 30000, G: 12500, rho: 0 };
  const model = (k) => {
    const nodes = Array.from({ length: k + 1 }, (_, i) => ({ id: 'n' + i, x: L * i / k, y: 0, z: 0 })), members = Array.from({ length: k }, (_, i) => ({ id: 'm' + i, i: 'n' + i, j: 'n' + (i + 1), section: 's', material: 'g', roll: 0, rel: { i: [...FM.RELEASES.rigid], j: [...FM.RELEASES.rigid] } }));
    const { model: m } = FM.cleanFrame({ format: FM.FORMAT, version: FM.VERSION, name: 'b', nodes, materials: [mt], sections: [sec], members, supports: [{ node: 'n0', fix: [true, true, true, true, false, false] }, { node: 'n' + k, fix: [false, true, true, false, false, false] }], cases: [{ id: 'q', name: 'q', kind: 'dead', selfWeight: 0, loads: members.map((b) => ({ type: 'udl', member: b.id, dir: 'Z', w: -w })) }], combos: [] });
    if (k > 1) { const span = { id: 'm', L, pieces: members.map((_, i) => ({ k: i, s0: L * i / k })) }; for (const b of m.members) b.span = span; }
    const sol = FS.solveFrame(m); return { m, sol, R: sol.results['case:q'] };
  };
  const one = model(1), four = model(4), hand = 5 * w * L ** 4 / (384 * 30000 * sec.Iy);
  const d1 = FS.memberExtremes(one.sol.prep, one.R, 0).defl, d4 = [0, 1, 2, 3].map((k) => FS.memberExtremes(four.sol.prep, four.R, k).defl);
  ok(rel(d1.value, hand) < 0.03 && d4.every((d) => rel(d.value, d1.value) < 0.005 && rel(d.ratio, L / d1.value) < 0.005), 'deflection of a span in four pieces = in one piece = 5 w L⁴ / 384 EI', [hand, d1.value, d4[0].value].map((v) => v.toFixed(4)).join(' '));
  // concrete: the same span for its slenderness
  const rcIn = (m) => FC.rcOf(FC.cleanConcrete({ mat: { fc: 28 }, forms: { '400X400': { b: 400, h: 400, role: 'column', cover: 40, side: { n: 0, d: 0 }, bottom: { n: 3, d: 20 }, top: { n: 3, d: 20 }, tie: { d: 10, s: 200, legs: 2 } } }, floors: [] }), m);
  const wl = [wall('A', [0, 200], [0, 4800], 0, 2850)], cr = run(make(), [floor()], wl, A), rc = RD.checkRcFrame(cr.m, cr.sol, rcIn(cr.m)), rc0 = RD.checkRcFrame(bare.m, bare.sol, rcIn(bare.m));
  const cs = rc.members.filter((m) => m.span === 'C1');
  ok(rc.ok && rc0.ok && cs.length > 3 && cs.every((m) => m.status === cs[0].status || m.util !== undefined) && FS.onePerSpan(rc.members).length === rc0.members.length, 'a column in the line of a wall, cut at its nodes, is one column in the concrete check', cs.length + ' pieces; ' + FS.onePerSpan(rc.members).length + ' rows, ' + rc0.members.length + ' without plates');
}

console.log('Left out, and said');
{
  const frame = [...cols(), ...beams()], bare = run(frame);
  const g = run(frame, [slab('G', box(0, 6000, 0, 5000), -75)]);
  ok(g.sol.ok && g.note('plate-ground') === 1 && !g.plates.length && !g.left && rel(g.R.reacted[2], bare.R.reacted[2]) < 1e-9, 'a slab on the ground: noted, not in the frame, and not in the list of failures');
  const k = run(frame, [slab('K', [[0, 0], [6000, 0], [5000, 5000], [0, 5000]])], [wall('P', [1000, 2500], [4000, 2500], 3000, 6000)]);
  ok(k.sol.ok && k.left === 'K plate-skew, P plate-loose' && k.note('plate-skew') === 1 && k.note('plate-loose') === 1, 'a slab with a slanting edge, and the wall that stood on it', k.left);
  const s = run(frame, [floor()], [wall('T', [1000, 1000], [3000, 2500], 0, 2850)]);
  ok(s.sol.ok && s.left === 'T plate-skew' && s.note('plate-slabs') === 1, 'a wall at an angle to the building; the floor stays in', s.left);
  const pin = run(cols(), [], [wall('W', [0, 8000], [4000, 8000])], settings({ bases: 'pinned', cases: settings().cases }));
  ok(pin.left === 'W plate-loose' && !pin.plates.length, 'a wall by itself on a pinned foot would tip over', pin.left);
  const fixed = run(cols(), [], [wall('W', [0, 8000], [4000, 8000])]);
  ok(fixed.sol.ok && !fixed.left && fixed.note('plate-feet-fixed') === 1, 'on a fixed foot it stands');
  const els = [], sl = [];
  for (let f = 0; f < 10; f++) { for (let i = 0; i <= 8; i++) for (let j = 0; j <= 6; j++) { els.push(col(6000 * i, 6000 * j, 3200 * f, 3200 * (f + 1), 600)); if (i < 8) els.push(beam([6000 * i, 6000 * j], [6000 * i + 6000, 6000 * j], 3200 * f + 2900)); if (j < 6) els.push(beam([6000 * i, 6000 * j], [6000 * i, 6000 * j + 6000], 3200 * f + 2900)); } sl.push(slab('S' + f, box(-150, 48150, -150, 36150), 3200 * f + 3125)); }
  const fr = AB.frameOfElements(els, settings(), { slabs: sl });
  ok(!fr.model.plates?.length && fr.notes.find((x) => x.key === 'frame.note.plate-many')?.n === 10 && fr.model.members.length > els.length - 1, 'a building too large for its slabs: the frame alone, and how many slabs are missing', String(fr.model.plates?.length || 0));
}
{
  // a frame that stands and plates that do not: the frame's own result
  const real = AP.plateLayout, frame = [...cols(), ...beams()];
  ok(typeof real === 'function' && run(frame).R && !('span' in run(frame).m.members[0]), 'a model without slabs and walls has no spans, no plates and no notes of them', JSON.stringify(run(frame).frame.notes.filter((x) => /plate/.test(x.key))));
  const c = run([...frame, col(3000, 2500, 3000, 6000)], [floor()]);
  ok(c.sol.ok && c.note('plate-columns') === 1 && c.m.supports.length === 4 && !(c.sol.warnings || []).length, 'a column standing on the floor has no support of its own, and can not spin the run to a stop', JSON.stringify([c.note('plate-columns'), c.m.supports.length, c.sol.error || c.sol.warnings]));
  const two = run([beam([100, 1000], [5900, 1000])], [], [wall('A', [0, 0], [0, 3000]), wall('B', [6000, 0], [6000, 3000])]);
  ok(two.sol.ok && !(two.sol.warnings || []).length && rel(two.R.reacted[2], weight([], [], [2 * 3000 * 2700 * 200 * RHO, 6000 * 300 * 600 * RHO])) < 1e-6, 'a beam between two walls square to it, whose tops go to its axis', JSON.stringify([two.sol.error, two.R?.reacted[2]]));
}

console.log('From a model file');
{
  const W = await bl('ifc/api.js'), { IfcModel } = await bl('ifc-model.js'), { IfcEditor } = await bl('ifc-edit.js'), NM = await bl('new-model.js'), OPS = await bl('model-ops.js'), MC = await bl('model-columns.js'), MF = await bl('model-floors.js');
  const api = new W.IfcAPI();
  await api.Init();
  /** A room of concrete walls with columns and a concrete floor, drawn as in the app; `edit` changes the file's text before it is read. */
  const model = async (draw, edit = (x) => x) => {
    const m = new IfcModel(W, api);
    await m.load(new TextEncoder().encode(NM.newBuilding({ name: 'H', levels: NM.stackLevels(3, 3000, (i) => 'Level ' + (i + 1)), fileName: 'h.ifc', now: new Date('2026-10-28T12:00:00Z') })));
    const ed = new IfcEditor(W, m), lv = OPS.snapshotModel(ed).levels;
    draw(ed, lv);
    return AB.readFrameElements(W, api, api.OpenModel(new TextEncoder().encode(edit(new TextDecoder().decode(ed.save()))), { COORDINATE_TO_ORIGIN: false }));
  };
  const { ModelWriter } = await bl('model-write.js');
  const room = (ed, lv, k = 0) => ed.modelChange(OPS.drawWalls({ storey: lv[k].guid, segs: P.map((p, i) => ({ a: p, b: P[(i + 1) % 4] })), typeKey: 'concrete-200', topLevel: lv[k + 1].guid, extSide: 'right' }));
  const lay = (ed, lv, k) => ed.modelChange(MF.placeDrawnFloor({ storey: lv[k].guid, points: box(0, 6000, 0, 5000), kind: 'concrete', thickness: 150 }));
  const draw = (ed, lv) => {
    room(ed, lv); room(ed, lv, 1); lay(ed, lv, 1);
    const walls = OPS.snapshotModel(ed).walls, slabs = MF.readDrawnFloors(new ModelWriter(W, ed.api, ed.mid));
    ed.modelChange(OPS.placeOpening({ wall: walls[0].guid, typeKey: 'door-single', offset: 1000, width: 900, height: 2100 }));
    ed.modelChange(MF.addFloorOpening(slabs[0].guid, box(2000, 3500, 2000, 3000)));
    ed.modelChange(MC.placeColumns({ storey: lv[0].guid, points: [[0, 0], [6000, 5000]], topLevel: lv[1].guid }));
  };
  const r = await model(draw);
  const near = (x, y) => Math.abs(x - y) < 0.01, S = r.slabs[0], D = r.walls.filter((w) => w.openings);
  ok(r.walls.length === 8 && r.slabs.length === 1 && r.elements.length === 2 && !r.skipped.length && near(S.t, 150) && near(S.z, 2925) && S.holes?.length === 1 && near(S.holes[0][2][0], 3500), 'read: eight walls, a floor 150 mm thick under its level, with its stair opening', JSON.stringify([S, r.skipped]));
  ok(D.length === 1 && D[0].openings.length === 1 && near(D[0].from[0] + D[0].openings[0].u0, 1000) && near(D[0].openings[0].u1 - D[0].openings[0].u0, 900) && near(D[0].openings[0].v1, 2100), 'the door is a hole in its wall, where it was drawn', JSON.stringify(D));
  const x = run(r.elements, r.slabs, r.walls), wallArea = 2 * 22000 * 3000 - 900 * 2100, slabArea = 6000 * 5000 - 1500 * 1000;
  ok(x.sol.ok && !x.left && x.note('plate-walls') === 8 && x.note('plate-slabs') === 1 && x.note('plate-feet-fixed') === 4, 'in the analysis: all of them, the lower four on the ground', x.left || JSON.stringify(x.sol.error || ''));
  ok(rel(sumArea(x, 'wall'), wallArea) < 1e-6 && rel(sumArea(x, 'slab'), slabArea) < 1e-6 && rel(x.R.reacted[2], weight(r.elements, [slabArea * 150 * RHO], [wallArea * 200 * RHO])) < 1e-6, 'their areas and the weight on the ground, by hand', [sumArea(x, 'wall') / 1e6, sumArea(x, 'slab') / 1e6, x.R.reacted[2] / 1000].map((v) => v.toFixed(3)).join(' '));

  // a load on the floor, kept in the file with the analysis' settings
  const m2 = new IfcModel(W, api);
  await m2.load(new TextEncoder().encode(NM.newBuilding({ name: 'H', levels: NM.stackLevels(3, 3000, (i) => 'Level ' + (i + 1)), fileName: 'h.ifc', now: new Date('2026-10-28T12:00:00Z') })));
  const e2 = new IfcEditor(W, m2); draw(e2, OPS.snapshotModel(e2).levels);
  const B = settings(), sid = AB.readFrameElements(W, e2.api, e2.mid).slabs[0].id; B.cases[1].loads = [{ type: 'area', slab: sid, dir: 'Z', q: -2 }];
  e2.modelChange(AB.writeAnalysis(JSON.stringify(FPN.cleanAnalysis(B))));
  const mid2 = api.OpenModel(e2.save(), { COORDINATE_TO_ORIGIN: false }), kept = AB.readAnalysis(W, api, mid2), z = AB.analyseIfc(W, api, mid2, kept);
  ok(JSON.stringify(kept?.cases[1].loads) === JSON.stringify(B.cases[1].loads) && rel(z.sol.results['case:' + B.cases[1].id].reacted[2], 2000 * 28.5) < 1e-6, '2 kN/m² on the floor, saved in the IFC file and read back: 57 kN', JSON.stringify(kept?.cases));

  // a floor of layers: only the concrete is the plate, at its own height
  const layered = (sense, layers) => (text) => {
    const id = /#(\d+)=\s*IFCSLAB\(/.exec(text)[1], re = new RegExp('(IFCRELASSOCIATESMATERIAL\\([^;]*\\(#' + id + '\\),)#\\d+\\);'), top = Math.max(...[...text.matchAll(/^#(\d+)=/gm)].map((m) => +m[1]));
    if (!re.test(text)) throw new Error('the floor has no material of its own in the file');
    const step = (q) => "'\\X2\\" + [...q].map((c) => c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')).join('') + "\\X0\\'";
    let k = top; const rows = [], ly = layers.map(([name, t]) => { const m = ++k, l = ++k; rows.push('#' + m + '=IFCMATERIAL(' + step(name) + ',$,$);', '#' + l + '=IFCMATERIALLAYER(#' + m + ',' + t.toFixed(1) + ',$,$,$,$,$);'); return '#' + l; });
    const set = ++k, use = ++k; rows.push('#' + set + '=IFCMATERIALLAYERSET((' + ly.join(',') + '),$,$);', '#' + use + '=IFCMATERIALLAYERSETUSAGE(#' + set + ',.AXIS3.,.' + sense + '.,0.,$);');
    const at = text.lastIndexOf('ENDSEC;');
    return (text.slice(0, at) + rows.join('\n') + '\n' + text.slice(at)).replace(re, '$1#' + use + ');');
  };
  const L3 = [['鋼筋混凝土', 120], ['水泥砂漿', 20], ['地磚', 10]];
  const up = (await model(draw, layered('POSITIVE', L3))).slabs, tiles = (await model(draw, layered('POSITIVE', [...L3].reverse()))).slabs;
  ok(up.length === 1 && near(up[0].t, 120) && near(up[0].z, 2910), 'a floor of 鋼筋混凝土 120, 水泥砂漿 20 and 地磚 10, from the bottom: 120 mm of concrete, its middle at 2910', JSON.stringify(up.map((q) => [q.t, q.z])));
  ok(tiles.length === 1 && near(tiles[0].t, 120) && near(tiles[0].z, 2940), 'the same layers the other way round: its middle at 2940', JSON.stringify(tiles.map((q) => [q.t, q.z])));
  ok(!(await model(draw, layered('POSITIVE', [['木地板', 30], ['夾板', 120]]))).slabs.length, 'a floor of timber layers is no concrete slab');
}
{
  // the panel says it too, not only the report
  const { t } = await bl('i18n.js'), el = (tag, attrs, ...kids) => ({ tag, attrs: attrs || {}, kids: kids.flat(9) }), textOf = (x) => (x && x.kids ? x.kids.map(textOf).join(' ') : typeof x === 'string' ? x : '');
  const elements = [...cols(), ...beams()], show = (slabs, walls) => {
    const panel = FPN.framePanel({ el, t, cls: {}, version: () => 1, analysis: () => settings(), setAnalysis() {}, analyse: () => AB.analyseElements({ elements, slabs, walls, skipped: [] }, settings(), {}), selection: () => [], member: () => null, select() {}, print() {}, download() {}, fileName: () => 't', show: () => ({ max: 0, scale: 0 }), hide() {} });
    panel.run(); return panel.panel().map(textOf).join(' ');
  };
  const a = show([floor(), slab('G', box(0, 6000, 0, 5000), -75)], [wall('A', [200, 0], [3000, 0], 0, 2850)]), b2 = show([], []);
  ok(['1 concrete slab is in the analysis', '1 concrete wall is in the analysis', 'nothing of the frame under it', 'its foot is fixed', 'up to 500 mm long'].every((k) => a.includes(k)) && !/concrete slab is|concrete wall is|plates are up to/.test(b2), 'the Analysis panel says which slabs and walls are in, how their feet are held and what was left out', a.slice(0, 600));
}
{
  // the Loads block: slabs selected, or all of them
  const { t } = await bl('i18n.js'), el = (tag, attrs, ...kids) => ({ tag, attrs: attrs || {}, kids: kids.flat(9).filter((x) => x !== null && x !== undefined) }), all = (x) => (x && x.kids ? [x, ...x.kids.flatMap(all)] : []), textOf = (x) => (x && x.kids ? x.kids.map(textOf).join(' ') : typeof x === 'string' ? x : '');
  let A = settings(), picked = [], members = [], version = 1; const said = [];
  const host = { el, t, cls: {}, version: () => version, analysis: () => A, setAnalysis: (label, next) => { A = FPN.cleanAnalysis(next); version++; return true; }, analyse: () => AB.analyseElements({ elements: [...cols(), ...beams()], slabs: [floor('S1'), floor('S2', 5925)], walls: [], skipped: [] }, A, {}),
    selection: () => members, slabs: () => ({ all: [{ id: 'S1', label: 'Floor, top at 3000 mm' }, { id: 'S2', label: 'Floor, top at 6000 mm' }], picked }), member: (id) => ({ label: id, type: 'beam', profile: '', start: [0, 0, 0], end: [1, 0, 0] }), select() {}, print: (x) => said.push(x), download() {}, fileName: () => 't', show: () => ({ max: 0, scale: 0 }), hide() {} };
  const panel = FPN.framePanel(host), nodes = () => panel.panel().flatMap(all), by = (k, v) => nodes().find((x) => k in x.attrs && (v === undefined || x.attrs[k] === v));
  const pick = (key, v) => by('data-fa-load', key).attrs.onchange({ target: { value: v } }), type = (v) => by('data-fa-load', 'value').attrs.oninput({ target: { value: v } });
  ok(by('data-fa-load', 'kind').kids.some((o) => o.attrs.value === 'area') && !by('data-fa-load-all'), 'the kinds of load have "Spread over a slab"');
  pick('kind', 'area'); pick('case', A.cases[1].id); type('2,5');
  ok(by('data-fa-load-add').attrs.disabled === true && /kN\/m²/.test(textOf({ kids: nodes().filter((x) => x.tag === 'label') })) && /all 2 slabs/i.test(textOf(by('data-fa-load-all'))), 'with no slab selected: its unit, and a button for all the slabs');
  by('data-fa-load-all').attrs.onclick();
  ok(JSON.stringify(A.cases[1].loads) === JSON.stringify(['S1', 'S2'].map((slab) => ({ type: 'area', slab, dir: 'Z', q: -2.5 }))) && !A.cases[0].loads.length && /2 slabs/.test(said.join()), '2,5 on all slabs of the live case: one load on each, down', JSON.stringify(A.cases));
  const table = textOf(by('data-fa-slab-loads'));
  ok(/Floor, top at 3000 mm, Floor, top at 6000 mm/.test(table) && /2\.5 kN\/m² down/i.test(table), 'listed in one row with both slabs', table);
  type('1'); picked = ['S2']; pick('kind', 'udl'); by('data-fa-load-add').attrs.onclick();
  ok(A.cases[1].loads.length === 3 && A.cases[1].loads[2].slab === 'S2' && A.cases[1].loads[2].q === -1, 'a slab selected alone: the load goes on that slab, whatever kind was chosen before');
  picked = []; members = ['B1']; nodes();
  ok(by('data-fa-load', 'kind').kids.find((o) => o.attrs.selected)?.attrs.value === 'udl', 'a beam selected next: the loads of a beam again');
  by('data-fa-slab-remove').attrs.onclick();
  ok(A.cases[1].loads.length === 1 && A.cases[1].loads[0].q === -1, 'Remove takes the row\'s loads off, and leaves the other', JSON.stringify(A.cases[1].loads));
  const plain = FPN.framePanel({ ...host, slabs: undefined });
  ok(!plain.panel().flatMap(all).some((x) => x.tag === 'option' && x.attrs.value === 'area'), 'an app that has no slabs does not offer it');
}
{
  const zh = lang('zh-Hant'), src = fs.readFileSync(path.join(BC, 'analysis-bim.js'), 'utf8'), keys = [...new Set([...src.matchAll(/'(?:frame\.note\.)?(plate-(?:slabs|walls|size|feet-fixed|feet-pinned|moved|skew-beams|columns|ground|skew|loose|many|other|mechanism|loads-off))'/g)].map((m) => 'frame.note.' + m[1]))];
  const shape = (v) => (typeof v === 'string' ? v : v?.other);
  ok(keys.length === 15 && keys.every((k) => /\{n\}/.test(shape(en[k])) && /\{n\}/.test(shape(zh[k]))), 'each of the 15 notes has its text in English and Traditional Chinese, with its number', keys.filter((k) => !shape(en[k]) || !shape(zh[k])).join(', ') || String(keys.length));
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
