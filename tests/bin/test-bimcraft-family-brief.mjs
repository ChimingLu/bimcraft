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
const drain = (dim, value) => judge(basin, [...sink, { what: 'Drain', of: 'drain', dim, value, source: 'stated' }]);
ok(drain('z', 450).verdict === 'pass' && drain('size', 40).verdict === 'pass' && drain('y', 200).verdict === 'pass' && drain('z', 500).verdict === 'fail', 'its height and size against the list');
ok(/A connector has x, y, z and size, not width/.test(rows(drain('width', 40), 'fail')[0]?.why) && /x is read from a connector/.test(rows(judge(basin, [...sink, { what: 'x', of: 'bowl', dim: 'x', value: 0, source: 'stated' }]), 'fail')[0]?.why), 'a measurement that does not fit what it is of: said, not guessed');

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
const put = (v) => (v?.rows || []).filter((q) => q.check === 'Placed in the model');
ok(x.v.verdict === 'pass' && put(x.v).length === 2 && put(x.v).every((q) => q.measured.join() === '1800,400,450' && q.size === '1800'), 'both placed ones measured from their meshes, the turned one too: 1800 × 400 × 450', x.text);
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
]) { x = await call('family_check', a); ok(x.bad && re.test(x.text), why + ': refused', x.text); }
const d0 = createDispatcher({ server: { name: 'bimcraft', title: 'BimCraft', version: 'test' }, allowed: () => ['read'] });
for (const q of FA.familyTools({ ed: () => null, apply: async () => null, level: () => null })) d0.tool(q);
x = await d0.call('family_check', { recipe: bench(), expect: brief() });
ok(!x.isError && x.structuredContent.verdict === 'pass', 'a recipe can be judged with no model open');
x = await d0.call('family_check', { key: 'fam-desk' });
ok(x.isError && /No IFC model is open/.test(x.content[0].text), 'a saved family cannot');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
