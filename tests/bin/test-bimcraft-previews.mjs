#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * test-bimcraft-previews.mjs — a preview of an edit tool leaves nothing behind (preview-rollback.js). Every edit tool the window previews by running it
 * and taking it back is called with preview: true on a small new building, through the window's own installAgents and host.control (a stand-in for the
 * page queues and reloads as model-ui.js does): the undo steps, the redo entries, the elements and the saved file stay as they were. Then the same call for
 * real, so a preview that did nothing does not pass. After that: refused and failing tools, the person's own steps meanwhile, calls that overlap, Suggest.
 *   node bin/test-bimcraft-previews.mjs [--verbose]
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
const { ModelWriter } = await imp('model-write.js');
const OPS = await imp('model-ops.js');
const N = await imp('new-model.js');
const FO = await imp('family-ops.js');
const FS = await imp('family-starters.js');
const { writeViewsOp } = await imp('views-bim.js');
const { readRuns } = await imp('mep-model.js');
const AG = await imp('agents.js');
const { getHost } = await imp('host.js');
const { previewRollback } = await imp('preview-rollback.js');

let pass = 0, fail = 0;
const ok = (c, m, detail = '') => { if (c) { pass++; if (VERBOSE) console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m + (detail ? ' (' + String(detail).slice(0, 600) + ')' : '')); } };
const quiet = (fn) => async (...a) => { const l = console.log, w = console.warn; console.log = console.warn = () => {}; try { return await fn(...a); } finally { console.log = l; console.warn = w; } };
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

// ============================================================================================ a building and a window
const text = N.newBuilding({ name: 'Previews', levels: N.stackLevels(2, 3000, (i) => 'Level ' + (i + 1)), fileName: 'p.ifc', now: new Date('2026-12-24T12:00:00Z') });
const eng = await quiet(IfcModel.create)(WebIFC, null);
await quiet((b) => eng.load(b))(new TextEncoder().encode(text));
const ed = new IfcEditor(WebIFC, eng);
const writer = () => new ModelWriter(WebIFC, ed.api, ed.mid);
const [L1, L2] = OPS.snapshotModel(ed).levels.map((l) => l.guid);

/** What installAgents gets from the page: commits apply at once or wait for the reload, as in model-ui.js; undo and redo are refused while a file opens. */
const S = { busy: false, reloading: false, queue: [], reloadMs: 2 };
const page = { busy: null, refusedUndo: 0, drawn: [], picked: [] };
const reload = async () => {
  S.busy = true;
  await pause(S.reloadMs);
  S.busy = false;
  const q = S.queue.splice(0);
  for (const [run, meta] of q) ed.modelChange(run, meta);
  if (q.length) reload();
};
const commit = (run, meta = {}) => { if (S.busy || S.reloading) { S.queue.push([run, meta]); return; } try { ed.modelChange(run, meta); } catch (e) { return; } reload(); };
const step = (name) => async () => {
  if (page.busy) { page.refusedUndo++; return; }
  const c = ed[name]();
  if (c?.journal) { S.reloading = true; setTimeout(() => { S.reloading = false; page.picked = []; }, S.reloadMs); }   // the reload drops what is picked
};
const control = getHost({ app: 'bimcraft' }).control;
globalThis.window = {}; globalThis.document = { addEventListener() {} };
AG.installAgents({ extend: () => ({ S, ed: () => ed, commit, host: { afterEdit: () => page.drawn.push(ed.undone.length) } }) },
  { control, undo: step('undo'), redo: step('redo'), busy: () => page.busy, model: () => null, selection: () => page.picked, select: (keys) => { page.picked = keys; } });
control.configure({ enabled: true, groups: ['read', 'edit'] });
const call = async (name, a = {}) => { const r = await control.call(name, a); return { v: r.structuredContent, text: r.content?.[0]?.text || '', bad: !!r.isError }; };

// ============================================================================================ something for every tool to change
const wallOp = (y, x = 0) => OPS.drawWalls({ storey: L2, segs: [{ a: [x, y], b: [x + 3000, y] }], typeKey: 'int-2x4', height: 2400 });
const corners = [[0, 0], [8000, 0], [8000, 5000], [0, 5000]];
ed.modelChange(OPS.drawWalls({ storey: L1, segs: corners.map((p, i) => ({ a: p, b: corners[(i + 1) % 4] })), typeKey: 'ext-2x6', topLevel: L2, extSide: 'right' }));
const south = OPS.snapshotModel(ed).walls.find((w) => w.a[1] === 0 && w.b[1] === 0).guid;
ed.modelChange(OPS.placeOpening({ wall: south, typeKey: 'door-single', offset: 500 }));
const door = OPS.snapshotModel(ed).openings[0].guid;
const bench = [...ed.modelChange(FO.placeFamily({ storey: L1, family: 'fam-desk', x: 6000, y: 3000 })).made.keys()];
const desk = bench.find((g) => AG.productIds(ed).has(g));
ed.modelChange(writeViewsOp({ views: [], walks: [{ name: 'Tour', pts: [{ t: 0, pos: [0, 0, 1.6], dir: [1, 0, 0] }, { t: 20, pos: [5, 0, 1.6], dir: [1, 0, 0] }] }] }));
await call('carrier_add', { level: L1, kind: 'tray', points: [[0, 1000, 2700], [4000, 1000, 2700]] });
const tray = readRuns(writer())[0].guid;
const panels = (await call('pv_array_add', { level: L1, mount: 'ground', site: { lat: 40, lon: -105 }, modulesPerRow: 3, origin: [0, 20000, 0] })).v.guid;
await call('loads_set', { element: desk, flowLps: 0.2 });   // a property set element_set can change
const factor = (await call('carbon_factors_get')).v.rows[0].id;
const program = [{ name: 'Office', count: 20, area_m2: 25 }, { name: 'Lobby', area_m2: 100, ground: true }];
const ies = 'IESNA:LM-63-1995\nTILT=NONE\n1 1000 1 3 3 1 2 0 0 0\n1 1 10\n0 45 90\n0 45 90\n100 90 80\n100 70 60\n100 50 40\n';
const { key: _k, starter: _s, ...stool } = FS.starterRecipe('fam-desk');
ok(tray && panels && desk && factor && ed.changes.length === 7, 'the building: walls, a door, a desk, a walk, a tray, solar panels, a load', [tray, panels, desk, factor, ed.changes.length].join());

// the person took two steps back: their redo entries, which a preview must keep
ed.modelChange(wallOp(20000), { label: 'their wall' });
ed.modelChange(wallOp(22000), { label: 'their second wall' });
ed.undo(); ed.undo();
const theirRedo = ed.undone.slice();

const lines = () => new TextDecoder().decode(ed.save()).split('\n').filter((q) => /^#\d+=/.test(q)).sort().join('\n');
const state = () => ({ steps: ed.changes.slice(), redo: ed.undone.slice(), elements: AG.productIds(ed).size, file: lines() });
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const kept = (a, b) => [!same(a.steps, b.steps) && 'undo steps ' + a.steps.length + ' → ' + b.steps.length, !same(a.redo, b.redo) && 'redo entries ' + a.redo.length + ' → ' + b.redo.length,
  a.elements !== b.elements && 'elements ' + a.elements + ' → ' + b.elements].filter(Boolean).join(', ');
/** Take back what a real call did and give the person's redo entries back, for the next check. */
const reset = (s) => { while (ed.changes.length > s.steps.length) ed.undo(); ed.undone = s.redo.slice(); };

// ============================================================================================ every edit tool
const cases = {
  walls_add: [{ points: [[0, 9000], [4000, 9000]] }, { points: [[0, 9000], [4000, 9000], [4000, 12000]], closed: true }],
  opening_add: [{ wall: south, kind: 'door', offset: 4000 }, { wall: south, kind: 'window', offset: 4000, sill: 900 }],
  floor_add: [{ points: [[0, 9000], [4000, 9000], [4000, 12000]] }],
  levels_add: [{ elevations: [6000, 9000] }],
  grid_add: [{ u: { count: 2, spacing: 5000 }, v: { count: 2, spacing: 5000 } }],
  phase_set: [{ guids: [south], phase: 'demolish' }],
  furniture_add: [{ level: L1, at: [2000, 2500], kind: 'bedroom' }],
  massing_add: [{ program, width_m: 40, depth_m: 30, height_cap_mm: 9600, option: 'block2' }],
  scan_walls_build: [{ level: L1, walls: [{ id: 'w1', a: [0, 9000], b: [4000, 9000] }], doors: [{ wall: 'w1', offset: 500, width: 900 }] }],
  walk_narration_set: [{ walk: 'Tour', language: 'en-US', cues: [{ at: 1, text: 'The front door.' }] }],
  runs_sizes_set: [{ changes: [{ run: tray, w: 450, h: 100 }] }],
  loads_set: [{ element: desk, fixtureUnits: 2 }],
  photometry_set: [{ elements: [desk, south], name: 'a.ies', text: ies }],
  carrier_add: [{ level: L1, kind: 'conduit', points: [[0, 2000, 2700], [4000, 2000, 2700]] }],
  family_save: [{ recipe: { ...stool, name: 'Stool' } }],
  family_insert: [{ family: 'fam-desk', at: [{ x: 1000, y: 3000 }, { x: 1000, y: 4000 }] }],
  carbon_factors_set: [{ floorAreaM2: 120 }],
  carbon_factor_set: [{ element: south, factor }],
  cost5d_prices_set: [{ currency: 'USD', rows: [] }],
  pv_array_add: [{ level: L1, mount: 'ground', site: { lat: 40, lon: -105 }, modulesPerRow: 2, origin: [0, 30000, 0] }],
  pv_array_delete: [{ arrays: [panels] }],
  element_set: [{ guid: south, attribute: 'Name', value: 'South wall' }, { guid: desk, property: 'FlowLps', value: 0.5 }],
  elements_delete: [{ guids: [south] }, { guids: [desk] }],
  elements_move: [{ guids: [desk], by: [500, 0] }],
  wall_change: [{ guid: south, type: 'brick-2x4' }],
  opening_change: [{ guid: door, offset: 1500 }],
};
const byRollback = AG.modelTools({ ed: () => ed, apply: async () => null }).filter((t) => t.group === 'edit' && t.rollbackPreview).map((t) => t.name);
const own = ['plan_dimension'];   // counts for its own preview argument; only Suggest takes it back
ok(byRollback.length >= 27 && same(byRollback.slice().sort(), [...Object.keys(cases), ...own].sort()), 'every edit tool that is previewed this way has a case here', byRollback.filter((n) => !cases[n] && !own.includes(n)).join());

console.log('== every edit tool, with preview: true');
for (const [name, list] of Object.entries(cases)) for (const a of list) {
  const s = state(), what = name + (list.length > 1 ? ' ' + JSON.stringify(a).slice(0, 60) : '');
  const p = await call(name, { ...a, preview: true });
  const after = state();
  ok(!p.bad && p.v.preview === true && p.v.applied === false && p.v.would, what + ': answers what it would do', p.text);
  ok(!kept(s, after), what + ': the steps, the redo entries and the elements as before', kept(s, after));
  ok(s.file === after.file, what + ': the saved file as before');
  reset(s);
  const r = await call(name, a);
  ok(!r.bad && ed.changes.length === s.steps.length + (name === 'photometry_set' ? 2 : 1) && String(ed.changes.at(-1).label).startsWith('Assistant: '), what + ': the same call without preview does change the model', r.text);
  reset(s);
}
{
  const s = state(), p = await call('plan_dimension', { level: L1, preview: true });
  ok(!p.bad && p.v.dimensions > 0 && !kept(s, state()), 'plan_dimension: counts ' + p.v?.dimensions + ' and changes nothing', p.text);
}

// ============================================================================================ what a preview must not take
console.log('== refused, or half done');
let s = state(), x = await call('elements_move', { guids: [south], by: [1, 0], preview: true });
ok(x.bad && /wall_change/.test(x.text) && !kept(s, state()), 'a tool that refuses: its reason, and nothing undone', x.text + kept(s, state()));
x = await call('element_set', { guid: desk, property: 'FlowLps', value: 0.2, preview: true });
ok(!x.bad && x.v.would.changed === false && !kept(s, state()), 'a value that is already so: nothing changed, nothing undone', x.text + kept(s, state()));
x = await call('opening_add', { wall: south, kind: 'door', width: 9000, preview: true });
ok(x.bad && !kept(s, state()), 'an opening that does not fit: refused, nothing undone', kept(s, state()));
let made = null;
const off = control.tool({ name: 'two_steps', group: 'edit', rollbackPreview: true, title: 'Two steps', description: 'Test.', inputSchema: { type: 'object', properties: { fail: { type: 'boolean' } }, additionalProperties: false },
  run: async (a) => { for (const y of [9000, 10000, 11000]) { ed.modelChange(wallOp(y), { label: 'Assistant: wall' }); made = ed.changes.length; } if (a.fail) throw new Error('It stopped.'); return { made }; } });
x = await call('two_steps', { preview: true });
ok(!x.bad && made === s.steps.length + 3 && !kept(s, state()), 'three steps are all taken back', kept(s, state()));
x = await call('two_steps', { fail: true, preview: true });
ok(x.bad && /It stopped/.test(x.text) && !kept(s, state()), 'a tool that throws after three steps: its error, and all three taken back', x.text + kept(s, state()));
page.drawn = [];
await call('element_set', { guid: south, attribute: 'Name', value: 'X', preview: true });
ok(page.drawn.at(-1) === theirRedo.length, 'the window is told once the redo entries are back (its Redo button)', page.drawn.join());

page.picked = [7, 8];
await call('elements_delete', { guids: [desk], preview: true });
ok(page.picked.join() === '7,8', 'what the person had picked is picked again', page.picked.join());
S.reloadMs = 120;
let run = call('walls_add', { points: [[0, 9000], [4000, 9000]], preview: true });
await pause(60);
page.picked = [9];
await run;
ok(page.picked.join() === '9' && !kept(s, state()), 'or what they picked meanwhile', page.picked.join());
page.picked = [];

console.log('== the person draws while a preview runs');
run = call('walls_add', { points: [[0, 9000], [4000, 9000]], preview: true });
await pause(60);
ok(ed.changes.length === s.steps.length + 1 && S.busy, '(the preview\'s wall is in the model, which reloads)');
commit(wallOp(15000), { label: 'drawn meanwhile' });
x = await run;
ok(!x.bad && x.v.applied === false && ed.changes.length === s.steps.length + 1 && ed.changes.at(-1).label === 'drawn meanwhile' && AG.productIds(ed).size === s.elements + 1, 'their wall stays, the preview\'s goes', ed.changes.slice(s.steps.length).map((c) => c.label).join());
ok(!ed.undone.length, 'a new step of theirs ends their redo, as always', ed.undone.map((c) => c.label).join());
S.reloadMs = 2;
ed.undo();
ok(lines() === s.file, 'and one undo takes their wall away');
reset(s);

console.log('== calls that overlap');
const [p1, r1, p2] = await Promise.all([call('walls_add', { points: [[0, 9000], [4000, 9000]], preview: true }), call('walls_add', { points: [[0, 10000], [4000, 10000]] }), call('levels_add', { elevations: [6000], preview: true })]);
const left = OPS.snapshotModel(ed);
ok(!p1.bad && !r1.bad && !p2.bad && ed.changes.length === s.steps.length + 1 && left.walls.some((w) => w.guid === r1.v.walls[0]) && !left.walls.some((w) => w.guid === p1.v.would.walls[0]) && left.levels.length === 2,
  'a real edit between two previews stays, both previews go', ed.changes.slice(s.steps.length).map((c) => c.label).join());
reset(s);

console.log('== undo not possible for a moment');
S.reloadMs = 120;
run = call('walls_add', { points: [[0, 9000], [4000, 9000]], preview: true });
await pause(60);
page.busy = 'opening or saving a file'; page.refusedUndo = 0;
await pause(400);
page.busy = null;
x = await run;
ok(!x.bad && !kept(s, state()), 'the preview is taken back once the window lets it', x.text + kept(s, state()));
S.reloadMs = 2;
{
  const pr = previewRollback({ ed: () => ed, undo: async () => {}, redo: async () => {}, patience: 50 });
  const token = await pr.begin({});
  ed.modelChange(wallOp(9000), { label: 'Assistant: wall' });
  const why = await pr.rollback(token).then(() => '', (e) => e.message), next = await Promise.race([pr.begin({}).then(() => true), pause(500)]);
  ok(/could not be taken back: "Assistant: wall" is still in the model/.test(why) && next, 'never possible: the assistant is told, not "applied: false", and the next edit is not held up', why);
  reset(s);
}

console.log('== Suggest');
const seen = [];
control.configure({ groups: ['read', 'suggest'], suggest: (t, a, ctx) => { seen.push([t.name, ctx.would]); return { id: 'c' + seen.length }; } });
for (const [name, a] of [['walls_add', cases.walls_add[0]], ['plan_dimension', { level: L1 }], ['elements_delete', { guids: [desk] }]]) {
  x = await call(name, a);
  ok(!x.bad && x.v.suggested && seen.at(-1)[0] === name && seen.at(-1)[1] && !kept(s, state()), name + ' is suggested with what it would do, and changes nothing', x.text + kept(s, state()));
}
x = await control.apply('walls_add', cases.walls_add[0]);
ok(!x.isError && ed.changes.length === s.steps.length + 1, 'accepted: the wall is made');
reset(s);
off();

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
