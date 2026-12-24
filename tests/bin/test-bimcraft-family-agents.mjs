#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * test-bimcraft-family-agents.mjs — families made by the person's assistant (family-agents.js): what family_check finds in a recipe (errors, fields
 * that would not be kept, sizes, parameters that drive nothing), its measured sizes against the meshes the IFC engine makes, and family_save /
 * family_insert on a new building through the real tool list (agents.js modelTools), one undo step each. No other files.
 *   node bin/test-bimcraft-family-agents.mjs [--verbose]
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
const IFC4 = await imp('ifc/schema-ifc4.js');
const OPS = await imp('model-ops.js');
const N = await imp('new-model.js');
const FM = await imp('family-model.js');
const FO = await imp('family-ops.js');
const FS = await imp('family-starters.js');
const FA = await imp('family-agents.js');
const FME = await imp('family-measure.js');
const AG = await imp('agents.js');
const { createDispatcher, undoRollback } = await imp('host.js');

let pass = 0, fail = 0;
const ok = (c, m, detail = '') => { if (c) { pass++; if (VERBOSE) console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m + (detail ? ' (' + String(detail).slice(0, 600) + ')' : '')); } };
const near = (a, b, e = 0.01) => Math.abs(a - b) <= e;
const quiet = (fn) => async (...a) => { const l = console.log, w = console.warn; console.log = console.warn = () => {}; try { return await fn(...a); } finally { console.log = l; console.warn = w; } };
const dec = (b) => new TextDecoder().decode(b);
const clone = (x) => JSON.parse(JSON.stringify(x));

async function building(name = 'Families') {
  const text = N.newBuilding({ name, levels: N.stackLevels(2, 3000, (i) => 'Level ' + (i + 1)), fileName: 'f.ifc', now: new Date('2026-12-24T12:00:00Z') });
  const eng = await quiet(IfcModel.create)(WebIFC, null);
  await quiet((b) => eng.load(b))(new TextEncoder().encode(text));
  const ed = new IfcEditor(WebIFC, eng);
  return { ed, eng, levels: OPS.snapshotModel(ed).levels, w: () => { const w = new ModelWriter(WebIFC, ed.api, ed.mid); FO.familyWriter(w); return w; } };
}
/** An element's box in millimetres (x, y in plan, z up) from the engine's own triangles. */
function meshBox(ed, id) {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], api = ed.api;
  api.StreamAllMeshes(ed.mid, (mesh) => {
    if (mesh.expressID !== id) return;
    for (let i = 0; i < mesh.geometries.size(); i++) {
      const pg = mesh.geometries.get(i), g = api.GetGeometry(ed.mid, pg.geometryExpressID), V = api.GetVertexArray(g.GetVertexData(), g.GetVertexDataSize()), M = pg.flatTransformation;
      for (let k = 0; k < V.length; k += 6) {
        const [x, y, z] = [V[k], V[k + 1], V[k + 2]], X = M[0] * x + M[4] * y + M[8] * z + M[12], Y = M[1] * x + M[5] * y + M[9] * z + M[13], Z = M[2] * x + M[6] * y + M[10] * z + M[14];
        const p = [X * 1000, -Z * 1000, Y * 1000];   // the engine's y is up, in metres
        for (let q = 0; q < 3; q++) { if (p[q] < b[q]) b[q] = p[q]; if (p[q] > b[q + 3]) b[q + 3] = p[q]; }
      }
    }
  });
  return b;
}

// a console table: a top and a tube frame, everything from the parameters
const table = () => ({
  format: 'cadcraft-family', version: 1, key: 'fam-testtable', name: 'Test table', kind: 'furniture', host: 'none', ifc: { class: 'IfcFurniture', predefined: 'TABLE' },
  params: [{ key: 'Width', kind: 'length', value: 1200 }, { key: 'Depth', kind: 'length', value: 600 }, { key: 'Height', kind: 'length', value: 750 }, { key: 'Tube', kind: 'length', value: 30 }],
  solids: [
    { id: 'top', op: 'box', x0: '-Width / 2', y0: 0, z0: 'Height - 30', x1: 'Width / 2', y1: 'Depth', z1: 'Height', style: 'wood' },
    { id: 'leg', op: 'sweep', path: [['-Width / 2 + 50', 'Depth / 2', 0], ['-Width / 2 + 50', 'Depth / 2', 'Height - 30']], radius: 'Tube / 2', style: 'metal' },
    { id: 'leg2', op: 'sweep', path: [['Width / 2 - 50', 'Depth / 2', 0], ['Width / 2 - 50', 'Depth / 2', 'Height - 30']], radius: 'Tube / 2', style: 'metal' },
  ],
  booleans: [], sizes: [{ name: 'Small', values: { Width: 1200 } }, { name: 'Large', values: { Width: 1800 } }],
});
const check = (r, o) => FA.checkRecipe(r, o);
const warned = (c, re) => c.warnings.some((x) => re.test(x));

// ============================================================================================ checking a recipe
console.log('== a good recipe');
let c = check(table());
ok(c.ok && !c.errors.length && !c.notKept.length && !c.warnings.length, 'no errors, nothing changed, nothing to warn about', JSON.stringify([c.errors, c.notKept, c.warnings]));
ok(c.sizes.length === 2 && c.sizes[0].size.join() === '1200,600,750' && c.sizes[1].size.join() === '1800,600,750', 'both sizes measured: 1200 and 1800 × 600 × 750', JSON.stringify(c.sizes));
ok(c.parameters.length === 4 && c.parameters.every((p) => p.drives.includes('solids')), 'every parameter drives the solids', JSON.stringify(c.parameters));
ok(c.parameters[0].tried.length === 2 && c.parameters[0].tried[0].value === 1500 && c.parameters[0].tried[0].size[0] === 1500, 'Width flexed to 1500: 1500 wide');
const ex = check(FA.recipeFormat().example);
ok(ex.ok && !ex.notKept.length && !ex.warnings.length && ex.sizes[1].size[0] === 1800, 'the example the format gives passes its own check', JSON.stringify([ex.errors, ex.notKept, ex.warnings]));

console.log('== what the reader lets through');
let bad = table(); bad.solids[0].x0 = -600; bad.solids[0].x1 = 600; bad.solids[1].path.forEach((p) => { p[0] = -550; }); bad.solids[2].path.forEach((p) => { p[0] = 550; });
ok(FM.readFamily(bad).ok, '(the reader takes a recipe with its width typed in)');
c = check(bad);
ok(c.ok && c.parameters[0].drives.length === 0 && warned(c, /^"Width" drives nothing/) && c.sizes[1].size[0] === 1200, 'a width typed in as numbers: Width drives nothing, and Large measures 1200', JSON.stringify(c.warnings));
bad = table(); bad.solids[0].z1 = 'max(Height, 2000)'; bad.solids[0].z0 = 1970; bad.solids[1].path[1][2] = bad.solids[2].path[1][2] = 1970;
c = check(bad);
ok(warned(c, /Changing "Height".*changes nothing, although it is used in: top z1/), 'a parameter used where it has no effect is said with where it is used', JSON.stringify(c.warnings));
bad = table(); bad.params.push({ key: 'Half', kind: 'length', value: 0, formula: 'Width / 2' });
ok(warned(check(bad), /"Half" has a formula, but nothing uses it/), 'an unused formula');
bad = table(); bad.solids[0].z0 = '-40';
ok(warned(check(bad), /goes 40 mm below the floor/), 'a solid below the floor');
bad = table(); for (const s of bad.solids) if (s.op === 'sweep') { s.path = s.path.map(([x, y, z]) => [x, y, z === 0 ? 300 : z]); }
ok(warned(check(bad), /starts 300 mm above the floor/), 'a family that hangs 300 mm above the floor');
bad = table(); bad.solids[0].z0 = 'Height - 700';
ok(check(bad).ok && warned(check(bad), /At Height = 600 it goes 100 mm below the floor/), 'a fault that only shows at another height is found by flexing', JSON.stringify(check(bad).warnings));
bad = table(); bad.solids[1].radius = 'Tube / 2 - 13';
ok(warned(check(bad), /cannot be drawn at Tube = 24/), 'a parameter it cannot be drawn at when smaller', JSON.stringify(check(bad).warnings));

console.log('== fields that would not be kept');
const kept = (patch) => { const r = table(); patch(r); return check(r).notKept; };
const one = (l, field, given, k) => l.length === 1 && l[0].field === field && l[0].given === given && l[0].kept === k;
let l = kept((r) => { r.ifc.class = 'IfcRailing'; });
ok(l.some((x) => x.field === 'ifc.class' && x.given === 'IfcRailing' && x.kept === 'IfcBuildingElementProxy'), 'an IFC class families do not have', JSON.stringify(l));
ok(one(l = kept((r) => { r.kind = 'chair'; }), 'kind', 'chair', 'generic'), 'a kind that is none', JSON.stringify(l));
ok(one(l = kept((r) => { r.solids[0].style = 'oak'; }), 'solids.top.style', 'oak', 'solid'), 'a style that is none', JSON.stringify(l));
ok(one(l = kept((r) => { r.params[3].value = '30mm'; }), 'params.Tube.value', '30mm', 0), 'a value written with its unit', JSON.stringify(l));
ok(one(l = kept((r) => { r.params[0].min = 600; }), 'params.Width.min', 600, null), 'a field recipes do not have is left out', JSON.stringify(l));
ok(one(l = kept((r) => { r.sizes[1].values.Lenght = 5; }), 'sizes.2.values.Lenght', 5, null), 'a size value for no parameter', JSON.stringify(l));
ok(one(l = kept((r) => { r.params[0].kind = 'width'; }), 'params.Width.kind', 'width', 'number'), 'a parameter kind that is none', JSON.stringify(l));
ok(!kept((r) => { r.solids[0].x0 = '  -Width/2 '.replace('/', ' / '); r.solids[0].y0 = '0.0'; r.solids[0].detail = 'coarse'; r.solids[0].material = ''; r.uses = []; r.revision = 3; }).length, 'spaces, 0.0 for 0, an empty field and the file\'s own marks are no change');

console.log('== errors');
const errs = (patch) => { const r = table(); patch(r); return check(r).errors; };
let e = errs((r) => { r.solids[0].x1 = 'Widht / 2'; });
ok(e.length && /Widht/.test(e[0]) && !/fam\.|expr\.|\{/.test(e.join()), 'a misspelled parameter, as a sentence', e);
ok(/no pipe system "water"/.test(errs((r) => { r.connectors = [{ id: 'c1', domain: 'pipe', system: 'water', x: 0, y: 0, z: 0, dir: '-z', size: 40, flow: 'out' }]; }).join()), 'a pipe system BimCraft has none of');
ok(/TOILET/.test(errs((r) => { r.ifc = { class: 'IfcSanitaryTerminal', predefined: 'TOILET' }; }).join()), 'a predefined type IFC has no word for');
e = errs((r) => { r.sizes.push({ name: 'Tiny', values: { Tube: 0 } }); });
ok(/Tiny/.test(e.join()) && !/fam\./.test(e.join()), 'a size that cannot be drawn is named', e);
ok(/hidden/.test(errs((r) => { for (const s of r.solids) s.visible = 0; }).join()), 'every solid hidden: nothing to draw');
ok(check(null).errors.length === 1 && check([]).errors.length >= 1 && check({}).errors.length >= 1, 'not a recipe at all: refused, not a crash');
const enumOf = (up) => JSON.stringify(IFC4).match(new RegExp('"' + up + '":\\["[A-Za-z]+","e","([^"]+)"'))[1].split(';').sort().join();
ok(enumOf('IFCFURNITURETYPEENUM') === [...FA.PREDEFINED.IfcFurniture].sort().join() && enumOf('IFCSANITARYTERMINALTYPEENUM') === [...FA.PREDEFINED.IfcSanitaryTerminal].sort().join(), 'the predefined types are IFC4\'s own lists');

console.log('== every starter family');
for (const key of FS.STARTER_KEYS) {
  const { starter, ...r } = FS.starterRecipe(key), x = check(r);
  ok(x.ok && !x.notKept.length && x.sizes[0].size.every((v) => v > 0), key + ': no errors, nothing changed', JSON.stringify([x.errors, x.notKept]));
  ok(x.parameters.every((p) => p.drives.length), key + ': every parameter drives something', JSON.stringify(x.warnings));
}

// ============================================================================================ measured against the engine
console.log('== measured sizes against the IFC engine\'s meshes');
const shapes = {
  arcs: { op: 'extrude', plane: 'xy', at: 100, profile: [[-300, 0, 1], [300, 0, 1]], depth: 'H' },
  slot: { op: 'extrude', plane: 'xz', at: 50, profile: [[0, 100], [500, 100, 1], [500, 300], [0, 300, 0.5]], depth: 'H' },
  side: { op: 'extrude', plane: 'yz', at: -20, profile: [[0, 0], [400, 0, -0.3], [400, 700], [0, 700]], depth: 'H' },
  vase: { op: 'revolve', plane: 'xz', at: 0, profile: [[0, 0], [150, 0], [220, 300, 0.4], [80, 600], [0, 600]], axis: [0, 0, 0, 1], angle: 360 },
  quarter: { op: 'revolve', plane: 'xz', at: 0, profile: [[200, 0], [300, 0], [300, 500], [200, 500]], axis: [0, 0, 0, 1], angle: 90 },
  most: { op: 'revolve', plane: 'xz', at: 0, profile: [[200, 0], [300, 0], [300, 500], [200, 500]], axis: [0, 0, 0, 1], angle: 200 },
  lying: { op: 'revolve', plane: 'xy', at: 400, profile: [[0, 100], [800, 100], [800, 180], [0, 180]], axis: [0, 0, 1, 0], angle: 360 },
  rod: { op: 'sweep', path: [[0, 0, 0], [0, 0, 500], [400, 300, 500]], radius: 20 },
};
const B = await building('Meshes'), L1 = B.levels[0].guid;
for (const [name, s] of Object.entries(shapes)) {
  const r = { format: 'cadcraft-family', version: 1, key: 'fam-shape-' + name, name, kind: 'generic', host: 'none', params: [{ key: 'H', kind: 'length', value: 250 }], solids: [{ id: 's1', ...s }], booleans: [] };
  const x = check(r);
  if (!x.ok) { ok(false, name + ': reads', x.errors); continue; }
  const { key } = B.ed.modelChange(FO.importFamily(r)), id = B.ed.modelChange(FO.placeFamily({ storey: L1, family: key, x: 0, y: 0 })).id;
  const m = meshBox(B.ed, id), a = FME.measure(FM.evaluateFamily(x.family, {})), off = Math.max(...a.map((v, i) => Math.abs(v - m[i])));
  // the engine draws circles as polygons inside the true circle: about 1 mm of these is its own rounding
  ok(off < 1.5 && a.every((v, i) => (i < 3 ? v <= m[i] + 0.5 : v >= m[i] - 0.5)), name + ': the box is the mesh\'s (within ' + off.toFixed(1) + ' mm)', JSON.stringify([a.map(Math.round), m.map(Math.round)]));
}
const cut = { format: 'cadcraft-family', version: 1, key: 'fam-cut', name: 'Cut', kind: 'generic', host: 'none', params: [], booleans: [{ id: 'b1', op: 'difference', a: 's1', b: 's2' }, { id: 'b2', op: 'union', a: 'b1', b: 's3' }],
  solids: [{ id: 's1', op: 'box', x0: 0, y0: 0, z0: 0, x1: 500, y1: 500, z1: 500 }, { id: 's2', op: 'box', x0: 100, y0: -300, z0: 100, x1: 400, y1: 900, z1: 400 }, { id: 's3', op: 'box', x0: 400, y0: 100, z0: 0, x1: 800, y1: 200, z1: 100 }] };
{
  const { key } = B.ed.modelChange(FO.importFamily(cut)), id = B.ed.modelChange(FO.placeFamily({ storey: L1, family: key, x: 0, y: 0 })).id, a = check(cut).sizes[0].size;
  const m = meshBox(B.ed, id);
  ok(a.join() === '800,500,500' && [0, 1, 2].every((k) => near(m[k + 3] - m[k], a[k], 1.5)), 'a cut that sticks out does not count, a joined solid does: 800 × 500 × 500, as the mesh', JSON.stringify([a, m.map(Math.round)]));
}
for (const key of [...FS.STARTER_FURNITURE, ...FS.STARTER_FIXTURES]) {
  const id = B.ed.modelChange(FO.placeFamily({ storey: L1, family: key, x: 0, y: 0 })).id;
  const m = meshBox(B.ed, id), a = FME.measure(FM.evaluateFamily(FM.familyFor(B.w(), key), {}, FM.evalCtx(B.w()))), off = Math.max(...a.map((v, i) => Math.abs(v - m[i])));
  ok(off < 1.5, key + ': the box is the mesh\'s (within ' + off.toFixed(1) + ' mm)', JSON.stringify([a.map(Math.round), m.map(Math.round)]));
}

// ============================================================================================ the tools
console.log('== the tools on a model');
const C = await building();
let allowed = ['read'];
const d = createDispatcher({ server: { name: 'bimcraft', title: 'BimCraft', version: 'test' }, allowed: () => allowed, rollback: undoRollback(async () => { C.ed.undo(); }) });
for (const x of AG.modelTools({ ed: () => C.ed, apply: async (label, op) => C.ed.modelChange(op, { label: 'Assistant: ' + label }) })) d.tool(x);
const call = async (name, a = {}) => { const r = await d.call(name, a); return { r, v: r.structuredContent, text: r.content?.[0]?.text || '', bad: !!r.isError }; };
const size = (g) => { const w = C.w(), id = w.byGuidAny(g); return id ? meshBox(C.ed, id) : null; };
const steps = () => C.ed.changes.length;

let x = await call('family_describe');
ok(!x.bad && x.v.families.length === 0 && x.v.starters.length === FS.STARTER_KEYS.length && x.v.format.example.name === 'Bench', 'family_describe: no families yet, the starters, the format', x.text);
ok(JSON.stringify(x.r).length < 40000, 'its answer is well under the size limit (' + JSON.stringify(x.r).length + ' characters)');
x = await call('family_describe', { key: 'fam-desk' });
ok(x.v.recipe.solids.length === 5 && x.v.inModel === false && !('starter' in x.v.recipe), 'family_describe with a starter\'s key: its recipe', x.text);
x = await call('family_describe', { key: 'fam-none' });
ok(x.bad && /no family "fam-none"/.test(x.text), 'an unknown key: refused');
x = await call('family_check', { recipe: table() });
ok(!x.bad && x.v.ok && x.v.sizes.length === 2 && !('family' in x.v) && steps() === 0, 'family_check through the tool; nothing in the model', x.text);
x = await call('family_save', { recipe: table() });
ok(x.bad && steps() === 0, 'family_save without the edit permission: refused');

allowed = ['read', 'edit'];
const before = dec(C.ed.save());
x = await call('family_save', { recipe: table(), preview: true });
ok(!x.bad && steps() === 0 && FO.readFamilies(C.w()).length === 0, 'family_save as a preview leaves nothing behind', x.text);
bad = table(); bad.solids[0].style = 'oak';
x = await call('family_save', { recipe: bad });
ok(x.bad && /solids\.top\.style: "oak" becomes "solid"/.test(x.text) && steps() === 0, 'a field that would change: not saved, and said', x.text);
x = await call('family_save', { recipe: bad, allowNotKept: true });
ok(!x.bad && x.v.notKept.length === 1 && steps() === 1, 'saved when allowed, and said');
C.ed.undo();
bad = table(); bad.solids[0].x1 = 'Widht';
x = await call('family_save', { recipe: bad });
ok(x.bad && /Widht/.test(x.text) && steps() === 0, 'a recipe with errors: not saved');

x = await call('family_save', { recipe: table() });
ok(!x.bad && x.v.key === 'fam-testtable' && x.v.sizes.length === 2 && x.v.sizes.find((z) => z.name === 'Large').size.join() === '1800,600,750' && steps() === 1 && C.ed.changes[0].label === 'Assistant: add family Test table', 'family_save: the key, both sizes, one undo step', x.text);
const again = await call('family_save', { recipe: table() });
ok(!again.bad && again.v.key !== 'fam-testtable', 'saved again: a family of its own, the first is not touched', again.text);
C.ed.undo();
ok(FO.readFamilies(C.w()).length === 1, 'one undo takes it away');
const { key: _none, ...keyless } = table();
x = await call('family_save', { recipe: keyless });
ok(!x.bad && FM.familyFor(C.w(), x.v.key)?.name === 'Test table', 'a recipe without a key: it gets one', x.text);
C.ed.undo();

x = await call('family_insert', { family: 'fam-testtable', size: 'Large', at: [{ x: 0, y: 0 }, { x: 5000, y: 0, rot: 90 }], level: 'Level 2' });
ok(!x.bad && x.v.placed.length === 2 && x.v.level === 'Level 2' && x.v.size.join() === '1800,600,750' && steps() === 2, 'family_insert: two on Level 2, one undo step', x.text);
const [g1, g2] = x.v.placed;
let m = size(g1);
ok(near(m[3] - m[0], 1800, 1) && near(m[2], 3000, 1) && near(m[5], 3750, 1), 'the first is 1800 wide and stands on Level 2 (z 3000 to 3750)', m);
m = size(g2);
ok(near(m[4] - m[1], 1800, 1) && near(m[3] - m[0], 600, 1) && near((m[1] + m[4]) / 2, 0, 1), 'the second is turned 90°', m);
x = await call('family_insert', { family: 'fam-testtable', at: [{ x: 0, y: 4000 }], values: { Width: 900 } });
ok(!x.bad && x.v.values.Width === 900 && x.v.size[0] === 900 && FO.readFamilies(C.w())[0].sizes.length === 3, 'values no size has: a new size, on the ground level', x.text);
const n = steps();
for (const [a, re, why] of [
  [{ family: 'fam-testtable', at: [{ x: 0, y: 0 }], values: { Widht: 900 } }, /no parameter "Widht"/, 'a value for no parameter'],
  [{ family: 'fam-testtable', at: [{ x: 0, y: 0 }], values: { Width: '900mm' } }, /is not a value for "Width"/, 'a value that is no number'],
  [{ family: 'fam-testtable', at: [{ x: 0, y: 0 }], values: { Tube: 0 } }, /cannot be drawn/, 'values it cannot be drawn at'],
  [{ family: 'fam-testtable', at: [{ x: 0, y: 0 }], size: 'Huge' }, /no size "Huge"/, 'a size it does not have'],
  [{ family: 'fam-testtable', at: [{ x: 0, y: 0 }], level: 'Roof' }, /No level "Roof"/, 'a level there is none of'],
  [{ family: 'fam-testtable' }, /stands on a floor/, 'no place given'],
  [{ family: 'door-single', at: [{ x: 0, y: 0 }] }, /goes in a wall/, 'a door on a floor'],
  [{ family: 'fam-none', at: [{ x: 0, y: 0 }] }, /no family "fam-none"/, 'an unknown family'],
]) { x = await call('family_insert', a); ok(x.bad && re.test(x.text) && steps() === n, 'family_insert, ' + why + ': refused, nothing changed', x.text); }

console.log('== changing a family that is placed');
const wide = clone(table()); wide.solids[0].y1 = 'Depth + 100'; wide.sizes.push({ name: 'Extra large', values: { Width: 2400 } });
x = await call('family_save', { recipe: { ...wide, key: 'fam-nothere' }, update: true });
ok(x.bad && /fam-nothere/.test(x.text), 'update with a key there is none of: refused');
x = await call('family_save', { recipe: wide, update: true });
ok(!x.bad && x.v.updated && x.v.redrawn === 3 && x.v.sizes.some((z) => z.name === 'Extra large') && x.v.sizes.length === 4 && steps() === n + 1, 'update: three placed ones drawn again, the new size made, one undo step', x.text);
m = size(g1);
ok(near(m[4] - m[1], 700, 1), 'the placed one is 700 deep now', m);
C.ed.undo();
m = size(g1);
ok(near(m[4] - m[1], 600, 1) && FO.readFamilies(C.w())[0].sizes.length === 3, 'one undo: 600 deep and the new size gone', m);
C.ed.redo();
ok(near(size(g1)[4] - size(g1)[1], 700, 1) && FO.readFamilies(C.w())[0].sizes.length === 4, 'redo: both again');
C.ed.undo();
x = await call('family_describe', { key: 'fam-testtable' });
const stale = x.v.recipe;
ok(stale.revision >= 1 && x.v.inModel && x.v.sizes.length === 3 && x.v.sizes.reduce((s, z) => s + z.placed, 0) === 3, 'family_describe: the recipe with its revision, sizes and what is placed', x.text);
x = await call('family_check', { recipe: stale });
ok(x.v.ok && !x.v.notKept.length, 'a recipe as described passes the check as it is', x.text);
await call('family_save', { recipe: stale, update: true });
x = await call('family_save', { recipe: stale, update: true });
ok(x.bad, 'a recipe read before someone else\'s change: refused, not written over', x.text);
C.ed.undo();

// the starter desk holding a family the model does not have: its recipe is stored first, then its size cannot be made, so both must go
x = await call('family_describe', { key: 'fam-desk' });
const lamp = { ...table(), key: 'fam-lamp', name: 'Lamp', sizes: undefined }, was = steps(), groups = FO.readFamilies(C.w()).length;
x = await call('family_save', { recipe: { ...x.v.recipe, parts: [{ id: 'p1', family: 'fam-lamp', at: [0, 0, 'Height'], values: {} }], uses: [lamp] }, update: true });
ok(x.bad && !/fam\.err|\{/.test(x.text) && steps() === was && FO.readFamilies(C.w()).length === groups && !FM.familyIndex(C.w()).groups.has('fam-desk'), 'a change that fails half way leaves nothing', x.text);

console.log('== a door family in a wall');
x = await call('walls_add', { points: [[0, 8000], [6000, 8000]] });
const wall = x.v.walls[0], { starter: _s, key: _k, ...doorBase } = FS.starterRecipe('door-single');
x = await call('family_save', { recipe: { ...doorBase, name: 'Wide door', key: 'fam-widedoor', params: doorBase.params.map((p) => (p.key === 'Width' ? { ...p, value: 1100 } : p)) } });
ok(!x.bad && x.v.key === 'fam-widedoor', 'a door family from the starter\'s recipe', x.text);
x = await call('family_insert', { family: 'fam-widedoor', wall, offset: 1000 });
const o = OPS.snapshotModel(C.ed).openings.find((q) => q.guid === x.v?.placed?.[0]);
ok(!x.bad && x.v.placed.length === 1 && o && near(o.width, 1100) && near(o.offset, 1000) && x.v.level === null, 'in the wall at 1000, 1100 wide', x.text);
ok(x.v.offset === 1000 && x.v.sill === 0, 'where it went is said');
x = await call('family_insert', { family: 'fam-widedoor', wall, offset: 5500, sill: 300 });
ok(!x.bad && x.v.offset === 4900 && x.v.sill === 0, 'past the wall\'s end, with a sill a door cannot have: the answer says 4900 and 0, where it really is', x.text);
C.ed.undo();
x = await call('family_insert', { family: 'win-fixed', wall, offset: 3000, sill: 850 });
ok(!x.bad && x.v.sill === 850 && OPS.snapshotModel(C.ed).openings.find((q) => q.guid === x.v.placed[0])?.kind === 'window', 'a starter window at a sill of 850', x.text);
C.ed.undo();
x = await call('family_insert', { family: 'fam-widedoor', wall, offset: 1000, at: [{ x: 0, y: 0 }] });
ok(x.bad, 'a wall and points at once: refused');
x = await call('family_insert', { family: 'fam-widedoor', wall, values: { Width: 9000 } });
ok(x.bad && !/model\.err|fam\./.test(x.text), 'a door wider than its wall: refused in a sentence', x.text);

while (steps()) C.ed.undo();
const strip = (s) => s.split('\n').filter((q) => /^#\d+=/.test(q)).length;
ok(strip(dec(C.ed.save())) === strip(before), 'everything undone: as many lines in the file as before');

console.log('== with no model open');
const d0 = createDispatcher({ server: { name: 'bimcraft', title: 'BimCraft', version: 'test' }, allowed: () => ['read', 'edit'] });
for (const q of FA.familyTools({ ed: () => null, apply: async () => { throw new Error('no'); }, level: () => null })) d0.tool(q);
x = await d0.call('family_check', { recipe: table() });
ok(!x.isError && x.structuredContent.ok, 'a recipe can be checked');
x = await d0.call('family_save', { recipe: table() });
ok(x.isError && /No IFC model is open/.test(x.content[0].text), 'saving says to open a model', x.content[0].text);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
