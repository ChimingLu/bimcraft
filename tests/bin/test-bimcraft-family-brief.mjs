#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * test-bimcraft-family-brief.mjs — how a family the assistant made is judged (family-brief.js) and measured in the model (family-measure.js): what is a
 * pass, what fails, and what is only unverified; the saved family and the meshes of what is placed; the procedure the assistant is given. Through
 * family_check of the real tool list (agents.js modelTools) on a new building. No other files.
 *   node bin/test-bimcraft-family-brief.mjs [--verbose]
 */
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'public_html/assets/apps/bimcraft/dev');
const VERBOSE = process.argv.includes('--verbose');
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(spec, ctx, next) {
  if (spec === 'manifold-3d') return { url: ${JSON.stringify(pathToFileURL(path.join(ROOT, 'public_html/assets/vendor/manifold-3d/current/manifold.js')).href)}, shortCircuit: true };
  return next(spec, ctx);
}`), import.meta.url);
const imp = (f) => import(pathToFileURL(path.join(APP, f)).href);
(await imp('i18n.js')).init({ strings: JSON.parse(fs.readFileSync(path.join(APP, 'lang/en.json'), 'utf8')) });
const WebIFC = await imp('ifc/api.js');
const { IfcModel } = await imp('ifc-model.js');
const { IfcEditor } = await imp('ifc-edit.js');
const OPS = await imp('model-ops.js');
const N = await imp('new-model.js');
const FM = await imp('family-model.js');
const FO = await imp('family-ops.js');
const FS = await imp('family-starters.js');
const FA = await imp('family-agents.js');
const FB = await imp('family-brief.js');
const FSP = await imp('family-space.js');
const AG = await imp('agents.js');
const { createDispatcher } = await imp('host.js');
const { previewRollback } = await imp('preview-rollback.js');

let pass = 0, fail = 0;
const ok = (c, m, detail = '') => { if (c) { pass++; if (VERBOSE) console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m + (detail ? ' (' + (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 700) + ')' : '')); } };
const quiet = (fn) => async (...a) => { const l = console.log, w = console.warn; console.log = console.warn = () => {}; try { return await fn(...a); } finally { console.log = l; console.warn = w; } };
const clone = (x) => JSON.parse(JSON.stringify(x));

// "a bench 400 deep and 450 high, in lengths of 1200 and 1800"
const bench = () => clone(FA.recipeFormat().example);
const brief = () => [
  { what: 'Length', dim: 'width', value: 1200, size: '1200', source: 'stated' }, { what: 'Length', dim: 'width', value: 1800, size: '1800', source: 'stated' },
  { what: 'Depth', dim: 'depth', value: 400, source: 'stated' }, { what: 'Height', dim: 'height', value: 450, source: 'stated' },
];
const judge = (recipe, expect, placed) => FB.judge(FA.checkRecipe(recipe), expect, placed);
const rows = (j, result) => j.rows.filter((r) => r.result === result);
const only = (j, result, re) => rows(j, result).length === 1 && re.test(rows(j, result)[0].check + ' ' + (rows(j, result)[0].why || ''));

console.log('== a pass, and what is not one');
let j = judge(bench(), brief());
ok(j.verdict === 'pass' && j.counts.fail === 0 && j.counts.unverified === 0 && rows(j, 'pass').filter((r) => r.source).length === 6, 'every stated size measured at both sizes: a pass', j);
ok(rows(j, 'pass').some((r) => r.check === 'Length' && r.size === '1800' && r.measured === 1800 && r.off === 0), 'each row says the size, what was measured and how far off');
j = judge(bench(), []);
ok(j.verdict === 'unverified' && rows(j, 'unverified').length === 2 && /Measured: width 1800, depth 400, height 450/.test(rows(j, 'unverified')[1].why), 'no expected list: never a pass; what was measured is said', j);
j = judge(bench(), undefined);
ok(j.verdict === 'unverified', 'nor when it is left out');
j = judge(bench(), brief().filter((e) => e.dim !== 'depth'));
ok(j.verdict === 'unverified' && rows(j, 'unverified').every((r) => r.check === 'Overall depth') && rows(j, 'unverified').length === 2, 'a depth nobody gave a number for: unverified at both sizes', j);
for (const [source, verdict] of [['stated', 'pass'], ['model', 'pass'], ['picture', 'unverified'], ['assumed', 'unverified']]) {
  const list = brief(); list[2].source = source; j = judge(bench(), list);
  ok(j.verdict === verdict, 'a depth that matches, from "' + source + '": ' + verdict, j);
  list[2].value = 500; j = judge(bench(), list);
  ok(j.verdict === 'fail' && rows(j, 'fail').length === 2, 'a depth that is off, from "' + source + '": a fail', j);
}
j = judge(bench(), [...brief(), { what: 'Oak, oiled', source: 'stated' }]);
ok(j.verdict === 'unverified' && only(j, 'unverified', /Oak, oiled No tool measures this/), 'something no tool measures: unverified, although the person said it', j);

console.log('== the tolerance is 1 mm');
for (const [off, verdict] of [[1, 'pass'], [-1, 'pass'], [1.1, 'fail'], [-1.1, 'fail'], [0.4, 'pass']]) {
  const list = brief(); list[3].value = 450 + off; j = judge(bench(), list);
  ok(j.verdict === verdict, 'expected ' + list[3].value + ', drawn 450: ' + verdict, j.rows[0]);
}
for (const [value, re, m] of [[17.72, /factor of 25\.4: look for inches/, 'inches'], [45, /factor of 10: look for centimetres/, 'centimetres'], [0.45, /factor of 1000: look for metres/, 'metres'], [450 * 304.8, /factor of 304\.8: look for feet/, 'feet'], [300, /^Off by more than 1 mm\.$/, 'no unit, just wrong']]) {
  const list = brief(); list[3].value = value; j = judge(bench(), list);
  ok(j.verdict === 'fail' && re.test(rows(j, 'fail')[0].why), 'expected ' + value + ': ' + m, rows(j, 'fail')[0]);
}

console.log('== parts, sides and connectors');
const part = (e, recipe = bench()) => judge(recipe, [...brief(), { what: 'part', source: 'stated', ...e }]);
ok(part({ of: 'seat', dim: 'top', value: 450 }).verdict === 'pass' && part({ of: 'seat', dim: 'bottom', value: 410 }).verdict === 'pass' && part({ of: 'seat', dim: 'height', value: 40 }).verdict === 'pass', 'the seat: top at 450, bottom at 410, 40 thick');
ok(part({ of: 'seat', dim: 'front', value: 0 }).verdict === 'pass' && part({ of: 'seat', dim: 'back', value: 400 }).verdict === 'pass' && part({ of: 'seat', dim: 'left', value: -600, size: '1200' }).verdict === 'pass' && part({ of: 'seat', dim: 'right', value: 900, size: '1800' }).verdict === 'pass', 'its sides: front 0, back 400, left −600 at 1200, right 900 at 1800');
ok(part({ of: 'seat', dim: 'top', value: 440 }).verdict === 'fail', 'a part in the wrong place: a fail');
j = part({ of: 'back', dim: 'top', value: 800 });
ok(j.verdict === 'fail' && /no solid or connector "back"\. It has: seat, leg\./.test(rows(j, 'fail')[0].why), 'a part the family does not have: a fail that names those it has', j);
j = part({ dim: 'width', value: 2400, size: '2400' });
ok(j.verdict === 'fail' && /no size "2400" that can be drawn\. There is: 1200, 1800/.test(rows(j, 'fail')[0].why), 'a size it does not have: a fail', j);
j = part({ of: 'seat', dim: 'top', value: 450 });
ok(j.partsNotListed.join() === 'leg', 'the part nobody gave a number for is named', j.partsNotListed);
let r = bench(); r.solids[1] = { id: 'leg', op: 'box', x0: '-Width / 2', y0: 0, z0: 0, x1: '-Width / 2 + Tube', y1: 'Tube', z1: 'Height - 40', style: 'metal', array: { count: 3, dx: '(Width - Tube) / 2' } };
ok(part({ of: 'leg', dim: 'width', value: 1200, size: '1200' }, r).verdict === 'pass' && part({ of: 'leg', dim: 'right', value: 900, size: '1800' }, r).verdict === 'pass', 'a repeated solid: from its first copy to its last');
r = bench(); r.params.push({ key: 'Arm', kind: 'yesno', value: 0 }); r.solids.push({ id: 'arm', op: 'box', x0: 0, y0: 0, z0: 'Height', x1: 50, y1: 'Depth', z1: 'Height + 200', style: 'wood', visible: 'Arm' });
j = part({ of: 'arm', dim: 'height', value: 200 }, r);
ok(j.verdict === 'fail' && /"arm" is hidden at this size/.test(rows(j, 'fail')[0].why), 'a part that is hidden: a fail', j);
const basin = { format: 'cadcraft-family', version: 1, name: 'Basin', kind: 'fixture', host: 'none', ifc: { class: 'IfcSanitaryTerminal', predefined: 'WASHHANDBASIN' }, params: [{ key: 'Width', kind: 'length', value: 500 }, { key: 'Rim', kind: 'length', value: 850 }],
  solids: [{ id: 'bowl', op: 'box', x0: '-Width / 2', y0: 0, z0: 0, x1: 'Width / 2', y1: 400, z1: 'Rim', style: 'ceramic' }], booleans: [],
  connectors: [{ id: 'drain', domain: 'pipe', system: 'san', x: 0, y: 200, z: 'Rim - 400', dir: '-z', size: 40, flow: 'out' }] };
const sink = [{ what: 'W', dim: 'width', value: 500, source: 'stated' }, { what: 'D', dim: 'depth', value: 400, source: 'stated' }, { what: 'H', dim: 'height', value: 850, source: 'stated' }];
j = judge(basin, sink);
ok(j.verdict === 'unverified' && only(j, 'unverified', /Connectors drain/), 'a connector nobody gave a place for: unverified', j);
const ways = [['dir', '-z'], ['system', 'san'], ['flow', 'out']].map(([dim, is]) => ({ what: 'Drain ' + dim, of: 'drain', dim, is, source: 'stated' }));
const drain = (dim, value) => judge(basin, [...sink, ...ways, { what: 'Drain', of: 'drain', dim, value, source: 'stated' }]);
ok(drain('z', 450).verdict === 'pass' && drain('size', 40).verdict === 'pass' && drain('y', 200).verdict === 'pass' && drain('z', 500).verdict === 'fail', 'its height and size against the list');
ok(/A connector has x, y, z and size \(and dir, system, flow\), not width/.test(rows(drain('width', 40), 'fail')[0]?.why) && /x is read from a connector/.test(rows(judge(basin, [...sink, { what: 'x', of: 'bowl', dim: 'x', value: 0, source: 'stated' }]), 'fail')[0]?.why), 'a measurement that does not fit what it is of: said, not guessed');

for (const [dim, is] of [['dir', '+z'], ['system', 'cw'], ['flow', 'in']]) { j = judge(basin, [...sink, ...ways.map((e) => (e.dim === dim ? { ...e, is } : e))]); ok(j.verdict === 'fail' && rows(j, 'fail').length === 1, 'a connector with the wrong ' + dim + ': a fail', j); }
j = judge(basin, [...sink, ways[1]]);
ok(j.verdict === 'unverified' && only(j, 'unverified', /Connector drain: dir, flow .*dir -z, flow out/), 'a connector listed without its direction: unverified, and says what it has', j);

console.log('== openings');
// a counter with a round basin let into it: what the trial of 2026-12-24 made, cut down
const round = (r0, at, depth) => ({ op: 'extrude', plane: 'xy', at, profile: [['-' + r0, 'Depth / 2', 1], [r0, 'Depth / 2', 1]], depth, style: 'ceramic' });
const counter = () => ({ format: 'cadcraft-family', version: 1, name: 'Counter', kind: 'furniture', host: 'none', ifc: { class: 'IfcFurniture', predefined: 'TABLE' },
  params: [{ key: 'Width', kind: 'length', value: 600 }, { key: 'Depth', kind: 'length', value: 480 }, { key: 'Bowl', kind: 'length', value: 180 }],
  solids: [{ id: 'side', op: 'box', x0: '-Width / 2', y0: 0, z0: 0, x1: '-Width / 2 + 18', y1: 'Depth', z1: 830, style: 'wood' }, { id: 'door', op: 'box', x0: '-Width / 2 + 18', y0: 0, z0: 0, x1: 'Width / 2', y1: 18, z1: 830, style: 'wood' },
    { id: 'top', op: 'box', x0: '-Width / 2', y0: 0, z0: 830, x1: 'Width / 2', y1: 'Depth', z1: 850, style: 'metal' }, { id: 'hole', ...round('Bowl', 829, 22) }, { id: 'bowl', ...round('(Bowl + 10)', 690, 140) }, { id: 'hollow', ...round('Bowl', 700, 150) }],
  booleans: [{ id: 'b1', op: 'difference', a: 'top', b: 'hole' }, { id: 'b2', op: 'difference', a: 'bowl', b: 'hollow' }] });
const top = [['width', 600], ['depth', 480], ['height', 850]].map(([dim, value]) => ({ what: dim, dim, value, source: 'stated' }));
const across = [{ what: 'Basin 360', of: 'hollow', dim: 'width', value: 360, source: 'stated' }], open = [...top, ...across, { what: 'Basin open', of: 'hollow', dim: 'filled', value: 0, source: 'stated' }];
ok(judge(counter(), open).verdict === 'pass', 'a basin cut through the top and out of its bowl: a pass', judge(counter(), open).rows[0]);
j = judge(counter(), [...top, ...across]);
ok(j.verdict === 'unverified' && only(j, 'unverified', /Openings hollow/), 'an opening measured only as a shape: unverified', j);
r = counter(); r.booleans.shift();
j = judge(r, open);
ok(j.verdict === 'fail' && /1[23](\.\d)? % of it holds material: the opening is not clear/.test(rows(j, 'fail')[0].why), 'the hole in the top left out: a fail', j.rows[0]);
ok(judge(r, [...top, ...across]).verdict === 'unverified' && judge(r, [...top, ...across]).rows.some((q) => /^hole: almost wholly inside/.test(q.why)), 'and without a row for it, never a pass: the cutting shape lies in the top');
r = counter(); r.solids.push({ id: 'sheet', op: 'box', x0: '-Width / 2', y0: 0, z0: 850, x1: 'Width / 2', y1: 'Depth', z1: 851, style: 'metal' }); r.solids[5].depth = 151;
j = judge(r, [...top.slice(0, 2), { ...top[2], value: 851 }, open[4]]);
ok(j.verdict === 'fail' && /not clear/.test(rows(j, 'fail')[0].why), 'a sheet of 1 mm over the basin is seen too: a fail', j.rows[0]);
r = counter(); r.booleans = [];
ok(judge(r, [...top, ...across]).verdict === 'unverified' && judge(r, open).verdict === 'fail', 'every cut left out: never a pass');
r = counter(); r.solids[3].at = 950;
j = judge(r, [...top, ...across]);
ok(j.verdict === 'fail' && /b1: nothing is taken away/.test(rows(j, 'fail')[0].why), 'a cut beside its part: a fail without any row for it', j.rows[0]);
let wn = FA.checkRecipe(counter()).warnings;
ok(wn.some((q) => /At Bowl = 225 these parts run into each other: door and bowl/.test(q)) && !wn.some((q) => /^These parts/.test(q)), 'a basin that reaches the door when it grows: a warning at that value only', wn);
const S = (list, booleans = []) => { const q = FM.readFamily({ ...counter(), key: 'fam-s', params: [], solids: list, booleans }); return FSP.space(FM.evaluateFamily(q.family, {})); };
const vol = (s, b) => { let n = 0; const N1 = 60; for (let a = 0; a < N1; a++) for (let c = 0; c < N1; c++) for (let e = 0; e < N1; e++) if (s.full([b[0] + (b[3] - b[0]) * (a + 0.49) / N1, b[1] + (b[4] - b[1]) * (c + 0.51) / N1, b[2] + (b[5] - b[2]) * (e + 0.48) / N1])) n++; return n / N1 ** 3 * (b[3] - b[0]) * (b[4] - b[1]) * (b[5] - b[2]); };
for (const [name, solid, box, want] of [
  ['a disk', { op: 'extrude', plane: 'xz', at: 5, profile: [[-50, 0, 1], [50, 0, 1]], depth: 20 }, [-60, 0, -60, 60, 30, 60], Math.PI * 2500 * 20],
  ['a plate with a round notch', { op: 'extrude', plane: 'yz', at: 0, profile: [[0, 0, -1], [100, 0], [100, 100], [0, 100]], depth: 10 }, [0, 0, 0, 10, 100, 100], (10000 - Math.PI * 1250) * 10],
  ['a rod', { op: 'sweep', path: [[0, 0, 0], [0, 60, 80]], radius: 10 }, [-12, -12, -12, 12, 72, 92], Math.PI * 100 * 100],
  ['a half ring', { op: 'revolve', plane: 'xz', at: 0, profile: [[40, 0], [60, 0], [60, 10], [40, 10]], axis: [0, 0, 0, 1], angle: 180 }, [-60, -60, 0, 60, 60, 10], Math.PI * 2000 * 10 / 2],
  ['a full ring on the other side of its axis', { op: 'revolve', plane: 'xz', at: 0, profile: [[-60, 0], [-40, 0], [-40, 10], [-60, 10]], axis: [0, 0, 0, 1], angle: 360 }, [-60, -60, 0, 60, 60, 10], Math.PI * 2000 * 10],
]) { const got = vol(S([{ id: 'a', style: 'wood', ...solid }]), box); ok(Math.abs(got / want - 1) < 0.02, name + ': the space it fills is its volume', [got, want]); }

console.log('== where a number comes from');
for (const source of ['derived', 'agreed']) { const list = brief(); list[2] = { ...list[2], source, how: 'half of 800' }; j = judge(bench(), list); ok(j.verdict === 'pass' && j.sources[source] === 1 && j.sources.stated === 3 && j.rows.some((q) => q.how === 'half of 800'), source + ': a match passes, is counted and shows how', j.sources); }

console.log('== what every family has to meet');
r = bench(); r.solids[0].x0 = -600; r.solids[0].x1 = 600; r.solids[1].path = r.solids[1].path.map((p, i) => [i < 2 ? -540 : 540, p[1], p[2]]);
j = judge(r, brief());
ok(j.verdict === 'fail' && rows(j, 'fail').some((x) => /Width: no change/.test(x.why)) && rows(j, 'fail').some((x) => x.check === 'Length' && x.size === '1800' && x.measured === 1200) && j.rows[0].result === 'fail', 'a width typed in: it fails at 1800 and as a parameter that moves nothing; the fails come first', j);
r = bench(); r.solids[0].style = 'oak';
ok(judge(r, brief()).verdict === 'fail', 'a field that would change: a fail');
r = bench(); r.solids[0].x1 = 'Widht';
j = judge(r, brief());
ok(j.verdict === 'fail' && /Widht/.test(rows(j, 'fail')[0].why) && !rows(j, 'pass').length, 'a recipe with an error: a fail, and nothing passes', j);
r = bench(); r.solids[1].path = r.solids[1].path.map(([x, y, z]) => [x, y, z === 0 ? 100 : z]); r.solids[0].z0 = 'Height - 40';
j = judge(r, [...brief().slice(0, 3), { what: 'Height', dim: 'height', value: 350, source: 'stated' }]);
ok(j.verdict === 'unverified' && rows(j, 'unverified').every((x) => /starts 100 mm above the floor/.test(x.why)), 'it hangs above the floor: unverified', j);
ok(judge(r, [...brief().slice(0, 3), { what: 'Height', dim: 'height', value: 350, source: 'stated' }, { what: 'Hung', dim: 'bottom', value: 100, source: 'stated' }]).verdict === 'pass', 'unless the list says where its bottom is');
j = judge({ format: 'cadcraft-family', version: 1, name: 'Block', kind: 'generic', host: 'none', ifc: { class: 'IfcBuildingElementProxy' }, params: [], solids: [{ id: 's1', op: 'box', x0: 0, y0: 0, z0: 0, x1: 500, y1: 400, z1: 850, style: 'solid' }], booleans: [] }, sink);
ok(j.verdict === 'unverified' && only(j, 'unverified', /no parameter to try/), 'a shape with no parameter: it cannot be flexed, so unverified', j);
const { starter: _s, ...door } = FS.starterRecipe('door-single');
j = judge(door, [{ what: 'W', dim: 'width', value: 914.4, source: 'stated' }, { what: 'H', dim: 'height', value: 2032, source: 'stated' }]);
ok(j.verdict === 'pass', 'a door: its depth is its wall\'s, so it is not asked for', j);
r = bench(); r.sizes = Array.from({ length: 30 }, (_, i) => ({ name: 'S' + i, values: { Width: 1000 + i * 10 } }));
j = judge(r, Array.from({ length: 10 }, (_, i) => ({ what: 'Depth ' + i, dim: 'depth', value: i === 9 ? 999 : 400, source: 'stated' })));
ok(j.verdict === 'fail' && j.rows.length === 200 && j.rowsLeftOut > 100 && j.counts.fail === 30 && rows(j, 'fail').length === 30, 'more rows than fit: the fails are kept, every row is counted', [j.rows.length, j.rowsLeftOut, j.counts]);

// ============================================================================================ through the tool, on a model
console.log('== the procedure the assistant is given');
const text = N.newBuilding({ name: 'Brief', levels: N.stackLevels(2, 3000, (i) => 'Level ' + (i + 1)), fileName: 'b.ifc', now: new Date('2026-12-24T12:00:00Z') });
const eng = await quiet(IfcModel.create)(WebIFC, null);
await quiet((b) => eng.load(b))(new TextEncoder().encode(text));
const ed = new IfcEditor(WebIFC, eng);
let allowed = ['read', 'edit'];
const tools = AG.modelTools({ ed: () => ed, apply: async (label, op) => ed.modelChange(op, { label: 'Assistant: ' + label }) });
const previews = previewRollback({ ed: () => ed, undo: async () => { ed.undo(); }, redo: async () => { ed.redo(); } });   // as the window has it (agents.js installAgents)
const d = createDispatcher({ server: { name: 'bimcraft', title: 'BimCraft', version: 'test' }, allowed: () => allowed, rollback: previews });
for (const x of tools) d.tool(previews.inTurn(x));
const call = async (name, a = {}) => { const q = await d.call(name, a); return { v: q.structuredContent, text: q.content?.[0]?.text || '', bad: !!q.isError }; };
let x = await call('family_describe');
const P = x.v.procedure, all = JSON.stringify(P), named = [...new Set(all.match(/\bfamily_[a-z]+/g))];
ok(P.steps.length >= 6 && named.length >= 3 && named.every((n) => tools.some((q) => q.name === n)), 'every tool it names is there: ' + named.join(', '));
ok(Object.keys(P.sources).join() === Object.keys(FB.SOURCES).join() && FB.EXPECT.items.properties.source.enum.join() === Object.keys(P.sources).join(), 'the sources it explains are the ones the tool takes');
ok(all.includes('at most ' + FB.ROUNDS) && P.tolerance === FB.TOLERANCE + ' mm' && FB.ROUNDS === 3 && FB.TOLERANCE === 1, 'three rounds, one millimetre');
ok(Buffer.byteLength(JSON.stringify(x.v)) < 48000, 'the whole answer is well under the size limit (' + Buffer.byteLength(JSON.stringify(x.v)) + ' bytes)');
r = bench(); r.symbol = { mode: 'symbol', parts: [{ id: 'p1', kind: 'rect', x0: '-Width / 2', y0: 0, x1: 'Width / 2', y1: 'Depth' }] };
x = await call('family_check', { recipe: r, expect: brief() });
ok(x.v.verdict === 'pass' && !x.v.notKept.length && x.v.parameters[0].drives.join() === 'solids,symbol', 'a plan symbol as the format describes it is kept, and follows the size', x.text);

console.log('== the saved family and what is placed');
x = await call('family_save', { recipe: { ...bench(), key: 'fam-tried' }, preview: true });
ok(!x.bad && !ed.changes.length && (await call('family_check', { key: 'fam-tried', expect: brief() })).bad, 'a family saved as a preview only is not there to be judged', x.text);
x = await call('family_save', { recipe: bench() });
const key = x.v.key;
ok(/not verified yet/.test(x.v.next), 'saving says it is not verified yet');
allowed = ['read'];
x = await call('family_check', { key, expect: brief() });
ok(!x.bad && x.v.checked === 'the saved family' && x.v.verdict === 'pass' && !('evals' in x.v) && !('family' in x.v), 'the second look needs only the Read permission: the saved family passes', x.text);
ok((await call('family_save', { recipe: bench() })).bad, '(and it cannot change anything)');
allowed = ['read', 'edit'];
x = await call('family_insert', { family: key, size: '1800', at: [{ x: 0, y: 0 }, { x: 4000, y: 300, rot: 37 }], level: 'Level 2' });
const [g1] = x.v.placed;
x = await call('family_check', { key, expect: brief() });
ok(x.v.verdict === 'unverified' && x.v.rows[0].check === 'Where 2 placed ones stand' && x.v.counts.unverified === 1, 'placed, and nobody said where they belong: not a pass', x.text);
const where = [{ what: 'first', source: 'stated', size: '1800', level: 'Level 2', covers: [-900, 0, 900, 400], rot: 0 }, { what: 'turned', source: 'derived', how: 'from the slanted wall', covers: x.v.rows.find((q) => q.rot === 37).covers, rot: 37 }];
x = await call('family_check', { key, expect: brief(), places: where });
const put = (v) => (v?.rows || []).filter((q) => q.check === 'Shape as placed');
ok(x.v.verdict === 'pass' && put(x.v).length === 2 && put(x.v).every((q) => q.measured.join() === '1800,400,450' && q.size === '1800'), 'both placed ones measured from their meshes, the turned one too: 1800 × 400 × 450', x.text);
for (const [change, re, m] of [[{ covers: [-800, 0, 1000, 400] }, /it covers -900, 0, 900, 400/, '100 mm beside its spot'], [{ rot: 180 }, /it is turned 0/, 'turned round on the same spot'], [{ level: 'Level 1' }, /it is on Level 2/, 'on another level'], [{ size: '1200' }, /its size is 1800/, 'in another size']]) {
  x = await call('family_check', { key, expect: brief(), places: [{ ...where[0], ...change }, where[1]] });
  ok(x.v.verdict === 'fail' && x.v.counts.fail === 1 && re.test(x.v.rows[0].why), m + ': a fail', x.v.rows[0]);
}
x = await call('family_check', { key, expect: brief(), places: [{ ...where[0], rot: undefined }, where[1]] });
ok(x.v.verdict === 'unverified' && /no rot/.test(x.v.rows[0].why), 'a place without its turn: unverified', x.v.rows[0]);
x = await call('family_check', { key, expect: brief(), places: [...where, { ...where[0], what: 'third' }] });
ok(x.v.verdict === 'fail' && /None is left/.test(x.v.rows[0].why), 'one that was never placed: a fail', x.v.rows[0]);
await call('elements_move', { guids: [g1], by: [0, 0, 200] }).then((q) => { if (q.bad) console.log('  (elements_move: ' + q.text.slice(0, 200) + ')'); });
x = await call('family_check', { key, expect: brief() });
ok(x.v.verdict === 'unverified' && put(x.v).some((q) => q.guid === g1 && /200 mm above Level 2/.test(q.why)), 'one lifted off its level: unverified, and said', put(x.v));
ed.undo();
// the recipe in the file changed without its elements being drawn again (as a file edited elsewhere could be)
ed.modelChange(OPS.op((w) => { FO.familyWriter(w); const fam = clone(FM.familyFor(w, key)); fam.solids[0].y1 = 'Depth + 100'; FM.storeFamily(w, fam, { update: true }); return { id: null, ids: [] }; }), { label: 'test' });
x = await call('family_check', { key, expect: brief().map((e) => (e.dim === 'depth' ? { ...e, value: 500 } : e)) });
ok(x.v.verdict === 'fail' && put(x.v).length === 2 && put(x.v).every((q) => q.result === 'fail' && q.measured[1] === 400 && q.expected[1] === 500), 'what is placed is not what the recipe draws: a fail, although the recipe alone would pass', put(x.v));
ed.undo();
x = await call('walls_add', { points: [[0, 8000], [6000, 12500]] });
const wall = x.v.walls[0];
for (const f of ['door-single', 'win-fixed']) await call('family_insert', { family: f, wall, offset: f === 'win-fixed' ? 4000 : 800 });
x = await call('family_check', { key: 'door-single', expect: [{ what: 'W', dim: 'width', value: 914.4, source: 'stated' }, { what: 'H', dim: 'height', value: 2032, source: 'stated' }], places: [{ what: 'door', source: 'stated', wall, offset: 800 }] });
ok(x.v.verdict === 'pass', 'a door at its offset in its wall: a pass', x.v.rows[0]);
x = await call('family_check', { key: 'door-single', places: [{ what: 'door', source: 'stated', wall, offset: 900 }] });
ok(x.v.verdict === 'fail' && /at 800/.test(x.v.rows[0].why), 'at another offset: a fail', x.v.rows[0]);
x = await call('family_save', { recipe: { ...counter(), key: 'fam-counter' } });
await call('family_insert', { family: 'fam-counter', at: [{ x: 9000, y: 0, rot: 30 }] });
x = await call('family_check', { key: 'fam-counter', expect: open });
ok(put(x.v).length === 1 && put(x.v)[0].result === 'pass', 'the placed mesh is open where the family is', x.v.rows[0]);
// the cut gone from the recipe, the element not drawn again: the same outside, another inside
ed.modelChange(OPS.op((w) => { FO.familyWriter(w); const fam = clone(FM.familyFor(w, 'fam-counter')); fam.booleans.shift(); fam.solids = fam.solids.filter((s) => s.id !== 'hole'); FM.storeFamily(w, fam, { update: true }); return { id: null, ids: [] }; }), { label: 'test' });
x = await call('family_check', { key: 'fam-counter', expect: top });
ok(put(x.v)[0].result === 'fail' && /points differ/.test(put(x.v)[0].why), 'a mesh of the same size with another opening: a fail', put(x.v));
ed.undo();
const oGuid = OPS.snapshotModel(ed).openings.find((o) => o.kind === 'door').guid;
ed.modelChange(OPS.changeOpening(oGuid, { hand: 'b', face: 'right' }), { label: 'flip' });
for (const [f, w, h] of [['door-single', 914.4, 2032], ['win-fixed', 1219.2, 1219.2]]) {
  x = await call('family_check', { key: f, expect: [{ what: 'W', dim: 'width', value: w, source: 'stated' }, { what: 'H', dim: 'height', value: h, source: 'stated' }] });
  ok(put(x.v).length === 1 && put(x.v)[0].result === 'pass', f + ' in a slanting wall' + (f === 'door-single' ? ', turned round' : '') + ': measured in the wall\'s own direction', put(x.v));
}
for (const f of [...FS.STARTER_FURNITURE, ...FS.STARTER_FIXTURES]) {
  await call('family_insert', { family: f, at: [{ x: 0, y: -5000, rot: 20 }] });
  x = await call('family_check', { key: f });
  ok(put(x.v).length === 1 && put(x.v)[0].result === 'pass' && x.v.counts.fail === 0, f + ': its mesh is what its recipe draws', x.v.rows.slice(0, 2));
}

console.log('== refusals');
for (const [a, re, why] of [
  [{}, /one of them/, 'neither a recipe nor a key'], [{ recipe: bench(), key }, /one of them/, 'both'], [{ key: 'fam-none' }, /no family "fam-none"/, 'an unknown key'],
  [{ recipe: bench(), expect: [{ what: 'Depth', dim: 'depth', source: 'stated' }] }, /"Depth" has a dim without a value/, 'a dim without a value'], [{ recipe: bench(), expect: [{ what: 'Depth', value: 400, source: 'stated' }] }, /a value without a dim/, 'a value without a dim'],
  [{ recipe: bench(), expect: [{ what: 'Depth', dim: 'depth', value: 400 }] }, /source/, 'a number without its source'], [{ recipe: bench(), expect: [{ what: 'Depth', dim: 'depth', value: 400, source: 'measured by me' }] }, /source|stated/, 'a source that is none'],
  [{ recipe: bench(), expect: [{ what: 'Drain', of: 'd', dim: 'dir', value: 3, source: 'stated' }] }, /as a word in is/, 'a direction as a number'], [{ recipe: bench(), expect: [{ what: 'Drain', of: 'd', dim: 'dir', is: 'back', source: 'stated' }] }, /use one of \+x/, 'a direction that is none'],
  [{ recipe: bench(), expect: [{ what: 'Hole', dim: 'filled', value: 0, source: 'stated' }] }, /name the solid/, 'filled of nothing'], [{ recipe: bench(), expect: [{ what: 'Depth', dim: 'depth', value: 400, source: 'derived' }] }, /without how/, 'derived without how'],
  [{ key, places: [{ what: 'one', source: 'stated', rot: 0 }] }, /no place/, 'a place without one'], [{ recipe: bench(), places: where }, /key of a saved family/, 'places with a recipe'],
]) { x = await call('family_check', a); ok(x.bad && re.test(x.text), why + ': refused', x.text); }
const d0 = createDispatcher({ server: { name: 'bimcraft', title: 'BimCraft', version: 'test' }, allowed: () => ['read'] });
for (const q of FA.familyTools({ ed: () => null, apply: async () => null, level: () => null })) d0.tool(q);
x = await d0.call('family_check', { recipe: bench(), expect: brief() });
ok(!x.isError && x.structuredContent.verdict === 'pass', 'a recipe can be judged with no model open');
x = await d0.call('family_check', { key: 'fam-desk' });
ok(x.isError && /No IFC model is open/.test(x.content[0].text), 'a saved family cannot');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
