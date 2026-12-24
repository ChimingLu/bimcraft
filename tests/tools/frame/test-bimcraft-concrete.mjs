#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * test-bimcraft-concrete.mjs — BimCraft's side of the Concrete and Seismic blocks (0.8 SU.1056, session bim-analysis_PART_4):
 * analysis-bim.js analyses a concrete element as concrete (E = 4700 sqrt(f'c), cracked bending stiffness), makes the floors
 * rigid diaphragms, leaves a model with no concrete settings exactly as before, and sectionsOfElements feeds the Concrete block.
 *
 *   node tools/frame/test-bimcraft-concrete.mjs [--verbose]
 */
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const VERBOSE = process.argv.includes('--verbose');
let pass = 0, fail = 0;
const ok = (c, name, extra = '') => { if (c) { pass++; if (VERBOSE) console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); } };
const rel = (a, b) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-300);
const BC = path.join(ROOT, 'public_html/assets/apps/bimcraft/dev');
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(spec, ctx, next) {
  if (spec === 'manifold-3d') return { url: ${JSON.stringify(pathToFileURL(path.join(ROOT, 'public_html/assets/vendor/manifold-3d/current/manifold.js')).href)}, shortCircuit: true };
  return next(spec, ctx);
}`), import.meta.url);
const bl = (f) => import(pathToFileURL(path.join(BC, f)).href);
(await bl('i18n.js')).init({ strings: JSON.parse(fs.readFileSync(path.join(BC, 'lang/en.json'), 'utf8')) });
const AB = await bl('analysis-bim.js'), FPN = await bl('frame/frame-panel.js'), FS = await bl('frame/frame-solve.js'), FC = await bl('frame/frame-concrete.js');
const { t } = await bl('i18n.js');

const b = 400, I = b ** 4 / 12;
const sec = { name: 'C400', A: b * b, Iy: I, Iz: I, J: 0.141 * b ** 4 };
const mat = { name: 'Concrete', kind: 'concrete', E: 25000, G: 10400, rho: 2400 };
const U = [1, 0, 0], V = [0, 1, 0];
const col = (k, x, y, z0, z1) => ({ id: 10 + k, gid: 'COL' + k, cls: 'IfcColumn', type: 'column', name: 'Col ' + k, a: [x, y, z0], b: [x, y, z1], U, V, sec, size: b, mat });
const bm = (k, x0, x1, z) => ({ id: 20 + k, gid: 'BM' + k, cls: 'IfcBeam', type: 'beam', name: 'Beam ' + k, a: [x0, 0, z], b: [x1, 0, z], U, V, sec: { ...sec, name: 'B300' }, size: 300, mat });
const elements = [col(1, 0, 0, 0, 3500), col(2, 6000, 0, 0, 3500), col(3, 0, 0, 3500, 7000), col(4, 6000, 0, 3500, 7000), bm(1, 0, 6000, 3500), bm(2, 0, 6000, 7000)];
const A0 = FPN.defaultAnalysis((k) => k);

console.log('No concrete settings: as before');
{
  const f = AB.frameOfElements(elements, A0, {});
  const m0 = f.model.materials[0], s0 = f.model.sections.find((s) => s.name === 'C400');
  ok(m0.E === 25000 && !f.model.diaphragms?.length, 'the IFC material is kept and there are no diaphragms', JSON.stringify(m0));
  ok(rel(s0.Iy, I) < 1e-12, 'the section is gross');
}

console.log('With concrete settings');
{
  const A = FPN.cleanAnalysis({ ...A0, concrete: { mat: { fc: 30, cracked: true }, forms: {}, floors: [{ id: 'f1', name: 'Level 1', z: 3500, w: 0 }, { id: 'f2', name: 'Roof', z: 7000, w: 0 }] } });
  ok(A.concrete && A.concrete.floors.length === 2, 'cleanAnalysis keeps the concrete settings');
  const f = AB.frameOfElements(elements, A, {});
  const m = f.model;
  ok(m.materials.length === 1 && rel(m.materials[0].E, 4700 * Math.sqrt(30)) < 1e-12 && m.materials[0].rho === 2400, 'one concrete material, E = 4700 sqrt(30) (ACI 318-19 19.2.2.1.b)');
  const sc = m.sections.find((s) => s.name === 'C400'), sb = m.sections.find((s) => s.name === 'B300');
  ok(rel(sc.Iy, 0.7 * I) < 1e-9 && rel(sb.Iy, 0.35 * I) < 1e-9, 'columns 0.70 Ig, beams 0.35 Ig (Table 6.6.3.1.1(a))', sc.Iy / I + ' ' + sb.Iy / I);
  ok(sc.A === b * b, 'area is not reduced');
  ok(m.diaphragms.length === 2 && m.diaphragms[0].z === 3500, 'the two floors are rigid diaphragms');
  ok(f.notes.some((n) => n.key === 'frame.note.concrete-cracked' && n.n === 6), 'the note says six members use cracked stiffness');
  const sol = FS.solveFrame(m);
  ok(sol && sol.results, 'the model solves with diaphragms');
  // gross vs cracked: a sideways load on the top is moved further by the cracked frame
  const lat = (conc) => { const f2 = AB.frameOfElements(elements, FPN.cleanAnalysis({ ...A0, concrete: { ...A.concrete, mat: { ...A.concrete.mat, cracked: conc } }, cases: [{ id: 'W', name: 'Push', kind: 'wind', selfWeight: 0, loads: [{ type: 'node', at: [0, 0, 7000], F: [10000, 0, 0, 0, 0, 0] }] }], combos: [] }), {});
    const s = FS.solveFrame(f2.model); const k = f2.model.nodes.findIndex((n) => n.z === 7000 && n.x === 0); return Math.abs(s.results['case:W'].u[6 * k]); };
  const dg = lat(false), dc = lat(true);
  ok(Number.isFinite(dg) && Number.isFinite(dc) && dc > dg * 1.3, 'cracked stiffness moves the roof further than gross', dg + ' ' + dc);
}

console.log('Sections for the Concrete block');
{
  const s = AB.sectionsOfElements(elements);
  ok(s.length === 2 && s.some((x) => x.name === 'C400' && x.A === b * b), 'one entry per section name, with A, Iy, Iz');
  const R = FC.rcOf(FC.cleanConcrete({ forms: { C400: { b, h: b, cover: 40, role: 'column', bottom: { n: 4, d: 20 }, top: { n: 4, d: 20 }, cage: { ny: 3, nz: 3, d: 20 }, tie: { legs: 2, d: 10, s: 200 } } } }), AB.frameOfElements(elements, A0, {}).model);
  ok(R && typeof R === 'object', 'rcOf takes the BimCraft model (section name picks the form)');
}

console.log('Materials named in Chinese');
{
  const is = (kind, list) => list.filter((n) => AB.materialKind(n) !== kind).map((n) => n + ': ' + AB.materialKind(n)).join('; ');
  let e = is('concrete', ['混凝土', '鋼筋混凝土', '钢筋混凝土', '鋼骨鋼筋混凝土 SRC', '預力混凝土', '場鑄混凝土 280kgf/cm²', 'C30混凝土', 'C30砼', '砼柱', '水泥', '木模混凝土']);
  ok(!e, 'concrete: 混凝土 anywhere in the name (鋼筋混凝土 is not steel), 砼, a bare 水泥', e);
  e = is('timber', ['木材', '木', '原木', '花旗松木 120x240', '木結構', '木结构', '木樑', '集成材', '結構用集成材 GL24h', '膠合木', '單板層積材', '夾板', 'CLT板']);
  ok(!e, 'timber: 木, 集成材 and the other glued products', e);
  e = is('steel', ['鋼', '鋼材', '鋼骨', 'H型鋼 SN490B', '不鏽鋼', '钢结构', '木紋鋼板', '仿木鋼樑', '水泥砂漿', '水泥粉光', '水泥板', '磚', '鋁合金', '']);
  ok(!e, 'anything else is steel, as before: 木紋鋼板 is no timber, the finishes 水泥砂漿 and 水泥粉光 no concrete', e);
  const same = [['C30/37 Concrete', 'concrete'], ['Béton armé', 'concrete'], ['Stahlbeton', 'concrete'], ['Hormigón', 'concrete'], ['Glulam GL24h', 'timber'], ['Brettschichtholz', 'timber'], ['CLT 120', 'timber'], ['S355', 'steel'], ['A992', 'steel']].filter(([n, k]) => AB.materialKind(n) !== k);
  ok(!same.length, 'names in English, French, German and Spanish as before', JSON.stringify(same));

  // a model: four columns, a floor and a wall drawn here, once with the interface in English, once in Chinese with the materials named in Chinese
  const W = await bl('ifc/api.js'), { IfcModel } = await bl('ifc-model.js'), { IfcEditor } = await bl('ifc-edit.js'), I18N = await bl('i18n.js');
  const NM = await bl('new-model.js'), OPS = await bl('model-ops.js'), MC = await bl('model-columns.js'), PM = await bl('project-materials.js'), { ids } = await bl('ifc-util.js');
  const lang = (l) => JSON.parse(fs.readFileSync(path.join(BC, 'lang', l + '.json'), 'utf8')), en = lang('en');
  const api = new W.IfcAPI();
  await api.Init();
  const step = (s) => "'\\X2\\" + [...s].map((c) => c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')).join('') + "\\X0\\'";
  const read = async (strings, names) => {
    I18N.init({ strings });
    try {
      const m = new IfcModel(W, api);
      await m.load(new TextEncoder().encode(NM.newBuilding({ name: 'H', levels: NM.stackLevels(2, 3000, (i) => 'Level ' + (i + 1)), fileName: 'h.ifc', now: new Date('2026-10-28T12:00:00Z') })));
      const ed = new IfcEditor(W, m), lv = OPS.snapshotModel(ed).levels, P = [[0, 0], [6000, 0], [6000, 5000], [0, 5000]];
      ed.modelChange(OPS.drawWalls({ storey: lv[0].guid, segs: P.map((p, i) => ({ a: p, b: P[(i + 1) % 4] })), typeKey: 'concrete-200', topLevel: lv[1].guid, extSide: 'right' }));
      ed.modelChange(OPS.placeFloor({ storey: lv[0].guid, seed: [2000, 2000], mode: 'room', kind: 'concrete' }));
      ed.modelChange(MC.placeColumns({ storey: lv[0].guid, points: [[1000, 1000], [5000, 1000], [5000, 4000], [1000, 4000]], topLevel: lv[1].guid }));
      let text = new TextDecoder().decode(ed.save());
      for (const [a, b2] of Object.entries(names)) text = text.replaceAll("IFCMATERIAL('" + a + "'", 'IFCMATERIAL(' + step(b2));
      return AB.readFrameElements(W, api, api.OpenModel(new TextEncoder().encode(text), { COORDINATE_TO_ORIGIN: false }));
    } finally { I18N.init({ strings: en }); }
  };
  const zh = { ...en, ...lang('zh-Hant') };
  const a = await read(en, {}), z = await read(zh, { Concrete: '鋼筋混凝土' }), bare = await read(zh, {});
  const say = (r) => JSON.stringify([r.elements.map((x) => [x.mat.kind, x.mat.E, x.mat.rho]), r.slabs.length, r.walls.length]);
  ok(a.elements.length === 4 && a.elements.every((x) => x.mat.kind === 'concrete') && a.slabs.length === 1 && a.walls.length === 4, 'the model in English: four concrete columns, one slab, four walls', say(a));
  ok(z.elements.every((x) => x.mat.name === '鋼筋混凝土') && say(z) === say(a), 'the same model with its material named 鋼筋混凝土: the same stiffness and weight, the same slab and walls', say(z));
  ok(bare.slabs.length === 1, 'a concrete floor drawn in the Chinese interface (its material is written as 混凝土) is read as a concrete slab', say(bare));
  const own = (r) => { const f = AB.frameOfElements(r.elements, A0, {}); return JSON.stringify(f.model.materials.map((m) => [m.E, m.G, m.rho])); };
  ok(own(z) === own(a) && own(z) === '[[30000,12500,2400]]', 'the analytical model has one material, E 30 GPa and 2400 kg/m³', own(z));

  console.log('Walls of several layers');
  const near = (x, y) => Math.abs(x - y) < 0.01;
  /** One wall from a to b (its centre line), of the layers [name, mm], the first on the side `ext`; `edit` changes the file's text before it is read. */
  const wall = async (layers, { a: p = [0, 0], b: q = [6000, 0], ext = 'right', edit = (x) => x } = {}) => {
    const m = new IfcModel(W, api);
    await m.load(new TextEncoder().encode(NM.newBuilding({ name: 'H', levels: NM.stackLevels(2, 3000, (i) => 'Level ' + (i + 1)), fileName: 'h.ifc', now: new Date('2026-10-28T12:00:00Z') })));
    const ed = new IfcEditor(W, m), lv = OPS.snapshotModel(ed).levels;
    ed.modelChange(OPS.saveWallAssembly({ key: 'wall-own', name: 'Own', exterior: true, layers: layers.map(([mat, t]) => ({ mat, t, function: t > 0 ? 'structure' : 'membrane', core: t > 0 })) }));
    ed.modelChange(OPS.drawWalls({ storey: lv[0].guid, segs: [{ a: p, b: q }], typeKey: 'wall-own', topLevel: lv[1].guid, extSide: ext }));
    return AB.readFrameElements(W, api, api.OpenModel(new TextEncoder().encode(edit(new TextDecoder().decode(ed.save()))), { COORDINATE_TO_ORIGIN: false })).walls;
  };
  for (const names of [['水泥粉光', '鋼筋混凝土', '水泥粉光'], ['Plaster', 'Concrete', 'Plaster']]) {
    const w = await wall([[names[0], 15], [names[1], 150], [names[2], 15]]);
    ok(w.length === 1 && near(w[0].t, 150) && near(w[0].from[1], 0) && near(w[0].to[1], 0) && near(Math.abs(w[0].to[0] - w[0].from[0]), 6000) && near(w[0].z1 - w[0].z0, 3000), names.join(' / ') + ': the concrete inside is read, 150 mm thick, on the wall\'s line', JSON.stringify(w));
  }
  // 10 + 20 + 150 + 20 = 200: the concrete runs from 30 to 180 of the first layer's face, its middle 105, 5 mm beyond the wall's own middle
  const uneven = [['磁磚', 10], ['水泥砂漿', 20], ['鋼筋混凝土', 150], ['粉刷', 20]];
  const r1 = (await wall(uneven))[0], l1 = (await wall(uneven, { ext: 'left' }))[0], up = (await wall(uneven, { b: [0, 6000] }))[0];
  ok(near(r1.t, 150) && near(r1.from[1], 5) && near(r1.to[1], 5) && near(l1.from[1], -5) && near(l1.to[1], -5) && near(l1.t, 150), 'uneven finishes, by hand: the concrete\'s middle is 5 mm from the wall\'s, away from the first layer, whichever side that is on', JSON.stringify([r1, l1]));
  const c30 = Math.cos(Math.PI / 6), sk = (await wall(uneven, { b: [6000 * c30, 3000] }))[0];
  const off = (p) => -0.5 * p[0] + c30 * p[1];   // how far left of the line at 30° a point is
  ok(near(up.from[0], -5) && near(up.to[0], -5) && near(off(sk.from), 5) && near(off(sk.to), 5) && near(sk.t, 150), 'the same for a wall drawn upwards and one at 30°', JSON.stringify([up, sk]));
  const plainSet = (x) => { const u = /#(\d+)=IFCMATERIALLAYERSETUSAGE\((#\d+),/.exec(x); return x.replace(new RegExp('(IFCRELASSOCIATESMATERIAL\\([^;]*,)#' + u[1] + '\\);'), '$1' + u[2] + ');'); };
  const bareSet = (await wall(uneven, { edit: plainSet }))[0];
  ok(bareSet && near(bareSet.t, 150) && near(bareSet.from[1], 0), 'a file that does not say which way the layers run: the same thickness, on the wall\'s own middle', JSON.stringify(bareSet));
  ok((await wall([['Concrete', 150], ['Insulation', 50], ['Gypsum board', 12.5]]))[0]?.t.toFixed(3) === '150.000', 'concrete first: its own 150 mm, not the 212.5 mm of the whole wall');
  const none = await Promise.all([[['水泥粉光', 15], ['紅磚', 240], ['水泥粉光', 15]], [['Cement mortar', 15], ['Brick', 240]], [['Gypsum board', 12.5], ['Wood framing', 140]]].map((x) => wall(x)));
  ok(none.every((w) => !w.length), 'no concrete layer, or only a render of cement: no concrete wall (brick with cement mortar outside is not 255 mm of concrete)', JSON.stringify(none));
  const run = (...l) => { const x = AB.concreteRun(l.map(([name, t]) => ({ name, t }))), sum = l.reduce((q, [, t]) => q + t, 0) || 1; return x && [x.from * sum, x.to * sum].map((v) => Math.round(v * 1000) / 1000).join('-'); };
  ok(run(['Concrete', 60], ['Insulation', 50], ['Concrete', 150]) === '110-260' && run(['Concrete', 100], ['Membrane', 0], ['Concrete', 50], ['Plaster', 10]) === '0-150' && run(['Plaster', 10], ['Concrete', 80], ['Air', 20], ['Concrete', 80]) === '10-90',
    'two leaves apart: the thicker (the first of two as thick); neighbouring concrete layers are one');
  ok(run(['Concrete', 40]) === '0-40' && run(['Concrete', 0], ['Plaster', 0]) === '0-1' && run(['Plaster', 0]) === null && AB.concreteRun([]) === null && run(['Concrete', 49], ['Brick', 100]) === null && run(['Concrete', 50], ['Brick', 100]) === '0-50',
    'a wall of one layer is what it is; in a wall of several, concrete under 50 mm is a finish; no thicknesses: the first name decides');
  const PB = await bl('frame/plate-bim.js'), raw = { nodes: [], materials: [] }, made = PB.addPlates(raw, { walls: [r1] }, { size: 1000 });
  ok(made.plates > 0 && !made.skipped.length && raw.plates.every((x) => near(x.t, 150)), 'meshed, its plates are 150 mm thick', JSON.stringify(made));
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
