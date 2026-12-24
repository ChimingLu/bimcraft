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
const { createDispatcher } = await imp('host.js');
const { previewRollback } = await imp('preview-rollback.js');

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
const previews = previewRollback({ ed: () => C.ed, undo: async () => { C.ed.undo(); }, redo: async () => { C.ed.redo(); } });   // as the window has it (agents.js installAgents)
const d = createDispatcher({ server: { name: 'bimcraft', title: 'BimCraft', version: 'test' }, allowed: () => allowed, rollback: previews });
for (const x of AG.modelTools({ ed: () => C.ed, apply: async (label, op) => C.ed.modelChange(op, { label: 'Assistant: ' + label }) })) d.tool(previews.inTurn(x));
const call = async (name, a = {}) => { const r = await d.call(name, a); return { r, v: r.structuredContent, text: r.content?.[0]?.text || '', bad: !!r.isError }; };
const size = (g) => { const w = C.w(), id = w.byGuidAny(g); return id ? meshBox(C.ed, id) : null; };
const steps = () => C.ed.changes.length;
const lines = () => dec(C.ed.save()).split('\n').filter((q) => /^#\d+=/.test(q)).sort().join('\n');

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
// previews of a change to what is placed, with a step the person can redo: nothing moves, and their redo is still there
C.ed.modelChange(FO.placeFamily({ storey: C.levels[0].guid, family: 'fam-testtable', x: 0, y: 6000 }), { label: 'theirs' });
C.ed.undo();
const redo = C.ed.undone.slice(), list = C.ed.changes.slice(), file = lines();
const untouched = () => C.ed.undone.length === redo.length && redo.every((c, i) => c === C.ed.undone[i]) && list.length === steps() && list.every((c, i) => c === C.ed.changes[i]) && lines() === file;
for (const [name, a, why] of [
  ['family_save', { recipe: wide, update: true }, 'a change to a family with three placed, and a new size'],
  ['family_insert', { family: 'fam-testtable', at: [{ x: 0, y: 6000 }], values: { Width: 1000 } }, 'placing it at values no size has'],
  ['family_insert', { family: 'fam-testtable', at: [{ x: 0, y: 6000 }], size: 'Huge' }, 'a call that is refused'],
]) {
  x = await call(name, { ...a, preview: true });
  ok(x.bad === (a.size === 'Huge') && untouched() && near(size(g1)[4] - size(g1)[1], 600, 1), name + ' as a preview, ' + why + ': the file, the steps and the redo entries as they were', [x.text, steps(), C.ed.undone.length].join(' · '));
}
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

console.log('== materials, texts and fills that differ by size');
const cupboard = (sizes) => ({ format: 'cadcraft-family', version: 1, key: 'fam-cupboard', name: 'Cupboard', kind: 'furniture', host: 'none', ifc: { class: 'IfcFurniture' },
  params: [{ key: 'Width', kind: 'length', value: 900 }, { key: 'Doors', kind: 'material', value: 'material-plywood' }, { key: 'Note', kind: 'text', value: 'standard' }, { key: 'Hatch', kind: 'fill', value: 'none' }],
  solids: [{ id: 'body', op: 'box', x0: '-Width / 2', y0: 18, z0: 0, x1: 'Width / 2', y1: 450, z1: 1800, style: 'ceramic' }, { id: 'door', name: 'Door', op: 'box', x0: '-Width / 2', y0: 0, z0: 80, x1: 'Width / 2', y1: 18, z1: 1800, style: 'wood', material: 'Doors' }], symbol: { mode: 'symbol', parts: [{ id: 'p1', kind: 'rect', x0: '-Width / 2', y0: 0, x1: 'Width / 2', y1: 450, fill: 'Hatch' }] }, sizes });
const two = [{ name: 'S', values: { Width: 900, Doors: 'material-plywood', Note: 'standard', Hatch: 'none' } }, { name: 'L', values: { Width: 1200, Doors: 'material-brick', Note: 'wide', Hatch: 'none' } }];
const hatch = FM.FILL_KEYS.find((k) => k !== 'none'); two[1].values.Hatch = hatch;
let rd = FM.readFamily(cupboard(two)).family.sizes;
ok(JSON.stringify(rd) === JSON.stringify(two), 'readFamily keeps the words of each size', JSON.stringify(rd));
rd = FM.readFamily(cupboard([{ name: 'S', values: { Width: 900, Doors: '', Note: '', Hatch: 'none' } }, { name: 'L', values: { Width: 1200, Doors: 'White oak', Note: { a: 1 }, Hatch: 'zigzag' } }])).family.sizes;
ok(rd[0].values.Doors === '' && rd[0].values.Note === '' && Object.keys(rd[1].values).join() === 'Width', 'an empty word is a word (no material); one that cannot be read leaves the default', JSON.stringify(rd));
x = await call('family_check', { recipe: cupboard(two) });
ok(x.v.ok && !x.v.notKept.length && !x.v.warnings.length && x.v.rows.some((q) => q.result === 'pass' && q.check === 'Its materials are in the project'), 'both materials are in the project: said, nothing to warn of', x.text);
x = await call('family_save', { recipe: cupboard(two) });
ok(!x.bad && x.v.sizes.find((z) => z.name === 'L').values.Doors === 'material-brick' && x.v.sizes.find((z) => z.name === 'S').values.Doors === 'material-plywood', 'saved with a material of its own in each size', x.text);
x = await call('family_check', { key: 'fam-cupboard' });
ok(!x.v.notKept.length && x.v.counts.fail === 0, 'the saved family passes the check it passed as a recipe', JSON.stringify(x.v?.rows?.[0]));
/** The colours an element has in the saved file, opened again (the engine that made it does not read a new style). */
async function colours(g) {
  const eng = await quiet(IfcModel.create)(WebIFC, null);
  await quiet((b) => eng.load(b))(C.ed.save());
  const e = new IfcEditor(WebIFC, eng), w = new ModelWriter(WebIFC, e.api, e.mid), out = new Set();
  FO.familyWriter(w);
  const id = w.byGuidAny(g);
  e.api.StreamAllMeshes(e.mid, (q) => { if (q.expressID === id) for (let i = 0; i < q.geometries.size(); i++) { const c = q.geometries.get(i).color; out.add('#' + [c.x, c.y, c.z].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')); } });
  return [...out];
}
const lib = Object.fromEntries((await call('family_describe')).v.materials.map((q) => [q.id, q]));
ok(lib['material-brick']?.name === 'Brick veneer' && /^#[0-9a-f]{6}$/.test(lib['material-brick'].color), 'family_describe lists the project\'s materials', JSON.stringify(lib).slice(0, 200));
x = await call('family_insert', { family: 'fam-cupboard', size: 'L', at: [{ x: 3000, y: -4000 }] });
const col = await colours(x.v.placed[0]);
ok(col.includes(lib['material-brick'].color) && !col.includes(lib['material-plywood'].color), 'the wide one is drawn in the colour of its own material', col.join() + ' ' + x.text);
const exported = FO.familyFile(C.w(), 'fam-cupboard'), D = await building('Another');
D.ed.modelChange(FO.importFamily(exported));
ok(JSON.stringify(FO.familyFile(D.w(), 'fam-cupboard').sizes) === JSON.stringify(exported.sizes) && exported.sizes.some((z) => z.values.Doors === 'material-brick' && z.values.Note === 'wide' && z.values.Hatch === hatch), 'a family file taken to another model keeps them', JSON.stringify(exported.sizes));

console.log('== a material the project does not have');
const named = (material, value) => { const q = cupboard(); delete q.sizes; q.solids[0].material = material; q.solids[1].material = material; if (value) { q.params[1].value = value; q.solids[1].material = 'Doors'; } return q; };
x = await call('family_check', { recipe: named('White') });
ok(x.v.ok && x.v.warnings.filter((q) => /no material "White" \(body, Door\)/.test(q)).length === 1 && x.v.rows.some((q) => q.result === 'unverified' && q.check === 'Its materials are in the project' && /"White"/.test(q.why)), 'one warning for all its parts, and never a pass', x.text);
x = await call('family_check', { recipe: named('', 'Oak') });
ok(x.v.warnings.some((q) => /no material "Oak" \(Door\)/.test(q)) && x.v.rows.some((q) => q.result === 'unverified' && /"Oak"/.test(q.why)), 'through a parameter too', x.text);
x = await call('family_check', { recipe: named('Brick veneer') });
ok(!x.v.ok && x.v.errors.length === 1 && /"Brick veneer" \(body, Door\) is not the id of a material\. "Brick veneer" has the id material-brick\./.test(x.v.errors[0]), 'a name instead of an id: the id is said', x.v.errors?.join(' | '));
x = await call('family_check', { recipe: named('白色') });
ok(!x.v.ok && /"白色" .* Use an id family_describe lists in materials/.test(x.v.errors[0]), 'a word that is none: what to do is said', x.v.errors?.join(' | '));
x = await call('family_check', { recipe: named('', '橡木') });
ok(x.v.verdict === 'fail' && x.v.warnings.some((q) => /"橡木" \(Doors\) is not the id of a material/.test(q)), 'the same in a parameter', x.text);
for (const [values, re] of [[{ Doors: 'Oak' }, /no material with the id "Oak" for "Doors"\. Use an id/], [{ Doors: '橡木' }, /no material with the id "橡木"/], [{ Doors: 'plywood' }, /"Plywood" has the id material-plywood/], [{ Hatch: 'zigzag' }, /not a fill for "Hatch"/]]) {
  const was = steps(); x = await call('family_insert', { family: 'fam-cupboard', at: [{ x: 0, y: 0 }], values });
  ok(x.bad && re.test(x.text) && steps() === was, 'family_insert with ' + JSON.stringify(values) + ': refused, not dropped', x.text);
}
x = await call('family_insert', { family: 'fam-cupboard', at: [{ x: 0, y: -8000 }], values: { Doors: 'material-osb' } });
ok(!x.bad && x.v.values.Doors === 'material-osb' && (await colours(x.v.placed[0])).includes(lib['material-osb'].color), 'with an id of the project: drawn in it', x.text);
const F = (await call('family_describe')).v.format;
ok(Object.keys(F.style.colours).join() === Object.keys(FM.STYLES).join() && F.style.colours.wood === '#c7a373' && /see-through/.test(F.style.colours.glass), 'the format says the colour of every style', JSON.stringify(F.style));

console.log('== where it stands');
x = await call('family_insert', { family: 'fam-cupboard', size: 'S', at: [{ x: 1000, y: 500 }, { x: 5000, y: 500, rot: 90 }, { x: 5000, y: 5000, rot: 270 }, { x: 9000, y: 500, rot: 30 }], level: 'Level 2' });
const P = x.v.positions, boxes = x.v.placed.map(size);
ok(P.length === 4 && P.every((q, i) => q.guid === x.v.placed[i]) && P.map((q) => [q.x, q.y, q.z, q.rot].join()).join(' ') === '1000,500,0,0 5000,500,0,90 5000,5000,0,270 9000,500,0,30', 'each one\'s point and turn, read back from the model', JSON.stringify(P));
ok(P[0].covers.join() === '550,500,1450,950' && P[1].covers.join() === '4550,50,5000,950', 'the middle of the front edge at the point, the depth to the north, turned about it', JSON.stringify(P));
ok(P.every((q, i) => [0, 1, 3, 4].every((k, j) => near(q.covers[j], boxes[i][k], 1))), 'covers is what the meshes cover, turned ones too', JSON.stringify([P.map((q) => q.covers), boxes]));
x = await call('family_check', { key: 'fam-cupboard' });
const put = x.v.rows.filter((q) => q.check === 'Placed in the model');
ok(put.length === 6 && put.filter((q) => q.level === 'Level 2').length === 4 && put.some((q) => q.at.join() === '5000,5000' && q.rot === 270), 'the second look sees the level, the point and the turn of each', JSON.stringify(put));

console.log('== what it is made of, in the IFC');
{
  const CC = await imp('carbon-calc.js'), PI = await imp('ifc-props.js'), PM = await imp('project-materials.js');
  // a hollow case with a front opening (244 000 cm³), a slab on it (20 000) and a bar with a style only (16 000), by hand: 280 000 cm³ in all
  const kase = ({ slab = 'material-concrete', body = 'Skin', inst = true, extra = {} } = {}) => ({ format: 'cadcraft-family', version: 1, key: 'fam-case', name: 'Case', kind: 'furniture', host: 'none', ifc: { class: 'IfcFurniture' },
    params: [{ key: 'Width', kind: 'length', value: 1000 }, { key: 'Skin', kind: 'material', value: 'material-plywood', ...(inst ? { instance: true } : {}) }],
    solids: [{ id: 'out', op: 'box', x0: 0, y0: 0, z0: 0, x1: 'Width', y1: 500, z1: 1000, style: 'wood', ...(body ? { material: body } : {}) }, { id: 'in', op: 'box', x0: 100, y0: -10, z0: 100, x1: 'Width - 100', y1: 400, z1: 900, style: 'wood' },
      { id: 'slab', op: 'box', x0: 0, y0: 0, z0: 1000, x1: 'Width', y1: 500, z1: 1040, style: 'solid', ...(slab ? { material: slab } : {}) }, { id: 'bar', op: 'box', x0: 0, y0: -40, z0: 1000, x1: 'Width', y1: 0, z1: 1400, style: 'frame' }],
    booleans: [{ id: 'case', op: 'difference', a: 'out', b: 'in' }], ...extra });
  const E = await building('Materials'), st = E.levels[0].guid, bare = strip0(dec(E.ed.save()));
  function strip0(s) { return s.split('\n').filter((q) => /^#\d+=/.test(q)).sort().join('\n'); }
  const line = (b, id) => b.ed.api.GetLine(b.ed.mid, id, false), v = (q) => (q && typeof q === 'object' && 'value' in q ? q.value : q);
  const count = (b, cls) => (dec(b.ed.save()).match(new RegExp('=\\s*' + cls + '\\(', 'g')) || []).length;
  /** What an object's own relation says, read from the lines: 'Name fraction · …' ('Name' alone for an IfcMaterial); null without one. */
  const says = (b, id) => {
    const rels = [], api = b.ed.api, list = api.GetLineIDsWithType(b.ed.mid, api.GetTypeCodeFromName('IFCRELASSOCIATESMATERIAL'));
    for (let i = 0; i < list.size(); i++) { const r = line(b, list.get(i)); if (r.RelatedObjects.some((h) => h.value === id)) rels.push(r.RelatingMaterial.value); }
    if (rels.length !== 1) return rels.length ? rels.length + ' relations' : null;
    const l = line(b, rels[0]);
    if (l.MaterialConstituents) return l.MaterialConstituents.map((h) => { const c = line(b, h.value); return v(line(b, c.Material.value).Name) + ' ' + (v(c.Fraction) === null ? '-' : v(c.Fraction).toFixed(4)) + (v(c.Name) === v(line(b, c.Material.value).Name) ? '' : ' (named ' + v(c.Name) + ')'); }).join(' · ');
    if (l.Materials) return 'list: ' + l.Materials.map((h) => v(line(b, h.value).Name)).join(' · ');
    return v(l.Name);
  };
  const type = (b, key) => [...FM.familyIndex(b.w()).sizes].filter(([, s]) => s.family === key).map(([t]) => t);
  const put = (b, o) => { const r = b.ed.modelChange(FO.placeFamily({ storey: b.levels[0].guid, ...o })); return { id: r.id, guid: v(line(b, r.id).GlobalId) }; };
  const partsOf = (b, id) => CC.readElements(b.w()).find((q) => q.id === id).parts.map((p) => (p.material || '(none)') + ' ' + (p.volume * 1e6).toFixed(0)).join(' · ');

  E.ed.modelChange(FO.importFamily(kase()));
  const T = type(E, 'fam-case')[0];
  ok(says(E, T) === 'Plywood 0.8714 · Concrete 0.0714', 'the size is made of plywood and concrete, each with its fraction of the volume (244 and 20 of 280)', says(E, T));
  const a = put(E, { family: 'fam-case', x: 0, y: 0 });
  ok(says(E, a.id) === null && partsOf(E, a.id) === 'Plywood 244000 · Concrete 20000 · (none) 16000', 'an element says nothing of its own; the carbon check reads its size\'s: the volumes by hand, the bar as a part with no material', says(E, a.id) + ' | ' + partsOf(E, a.id));
  const cr = CC.calcCarbonModel(E.w());
  ok(near(cr.res.rows.find((r) => r.factor === 'plywood').mass, 0.244 * 600, 0.01) && near(cr.res.rows.find((r) => r.factor === 'concrete').mass, 0.02 * 2400, 0.01) && cr.res.unmatched.length === 1, 'plywood 146.4 kg, concrete 48 kg, and one part named as not counted', JSON.stringify(cr.res.rows.map((r) => [r.factor, r.mass])));

  // fractions another program wrote: rounded ones are a whole, a real gap is said, percentages are shares
  const F2 = await building('Fractions'), split = (fr) => {
    const r = F2.ed.modelChange(FO.placeFamily({ storey: F2.levels[0].guid, family: 'fam-chair', x: 0, y: 0 })), w = F2.w();
    F2.ed.modelChange(() => { const q = F2.w(); return q.run(() => { q.associateMaterial(r.id, q.make('IFCMATERIALCONSTITUENTSET', null, null, fr.map((f, i) => q.H(q.make('IFCMATERIALCONSTITUENT', null, null, q.H(q.material('M' + i)), f, null))))); return { id: null, ids: [] }; }); });
    const p = CC.readElements(w).find((q) => q.id === r.id).parts, all = p.reduce((s, q) => s + q.volume, 0);
    return p.map((q) => (q.material || '(none)') + ' ' + (q.volume / all).toFixed(4)).join(' · ');
  };
  const got = [[0.33, 0.33, 0.33], [0.9994, 0.0001], [0.5, 0.3], [null, null], [60, 40]].map(split);
  ok(got.join(' | ') === 'M0 0.3333 · M1 0.3333 · M2 0.3333 | M0 0.9994 · M1 0.0001 · (none) 0.0005 | M0 0.5000 · M1 0.3000 · (none) 0.2000 | M0 0.5000 · M1 0.5000 | M0 0.6000 · M1 0.4000', 'fractions from elsewhere: 0.33 three times is a whole, a real gap is a part with no material', got.join(' | '));

  // an element with a value of its own
  const b1 = put(E, { family: 'fam-case', instance: { Skin: 'material-osb' }, x: 3000, y: 0 });
  ok(says(E, b1.id) === 'OSB sheathing 0.8714 · Concrete 0.0714' && says(E, T) === 'Plywood 0.8714 · Concrete 0.0714' && count(E, 'IFCMATERIALCONSTITUENTSET') === 2, 'an element with a material of its own says so itself; its size stays', says(E, b1.id));
  const eng = await quiet(IfcModel.create)(WebIFC, null), model = await quiet((q) => eng.load(q))(E.ed.save());
  const ix = PI.propertyIndex(WebIFC, eng.api, model.modelID, model), mats = ix.ids.map((id) => ix.value('material', id)).sort();
  ok(mats.join(' | ') === 'OSB sheathing, Concrete | Plywood, Concrete', 'schedules, tags and colour by material read both, the first one from its size', mats.join(' | '));
  E.ed.modelChange(FO.setFamilyInstance([b1.guid], { Skin: 'material-plywood' }));
  ok(says(E, b1.id) === null && count(E, 'IFCMATERIALCONSTITUENTSET') === 1 && count(E, 'IFCMATERIALCONSTITUENT') === 2, 'back to its size\'s value: nothing of its own, no set left over', says(E, b1.id));
  E.ed.undo();
  ok(says(E, b1.id) === 'OSB sheathing 0.8714 · Concrete 0.0714' && count(E, 'IFCMATERIALCONSTITUENTSET') === 2, 'undone: its own again', says(E, b1.id));
  E.ed.modelChange(FO.removeFamilyElements([b1.guid]));
  ok(count(E, 'IFCMATERIALCONSTITUENTSET') === 1 && count(E, 'IFCRELASSOCIATESMATERIAL') === 1, 'deleted: its set goes with it');

  // the family changed
  const relLine = () => dec(E.ed.save()).split('\n').filter((q) => /IFCRELASSOCIATESMATERIAL|IFCMATERIALCONSTITUENT/.test(q)).join('\n'), r0 = relLine();
  E.ed.modelChange(FO.saveFamily(kase()));
  ok(relLine() === r0, 'saved again as it is: the same lines');
  E.ed.modelChange(FO.saveFamily(kase({ slab: 'material-plywood' })));
  ok(says(E, T) === 'Plywood 0.9429' && count(E, 'IFCMATERIALCONSTITUENTSET') === 1, 'the slab in plywood too: one material, 264 of 280', says(E, T));
  const one = kase({ slab: 'material-plywood' }); one.solids.pop();
  E.ed.modelChange(FO.saveFamily(one));
  ok(says(E, T) === 'Plywood' && !count(E, 'IFCMATERIALCONSTITUENTSET') && !count(E, 'IFCMATERIALCONSTITUENT') && partsOf(E, a.id) === 'Plywood 264000', 'one material all through: the IfcMaterial itself', says(E, T));
  E.ed.modelChange(() => { const w = E.w(); return w.run(() => { PM.saveMaterial(w, { ...PM.readMaterials(w).find((m) => m.id === 'material-plywood'), name: 'Birch plywood' }); return { id: null, ids: [] }; }); });
  ok(says(E, T) === 'Birch plywood', 'renamed in the material library: the family follows', says(E, T));
  E.ed.modelChange(FO.saveFamily(kase({ slab: '', body: '' })));
  ok(says(E, T) === null && !count(E, 'IFCRELASSOCIATESMATERIAL'), 'no material any more: none in the IFC');
  // a material another program gave
  E.ed.modelChange(() => { const w = E.w(); return w.run(() => { w.associateMaterial(type(E, 'fam-case')[0], w.make('IFCMATERIAL', w.L('Oak 40'), null, null)); return { id: null, ids: [] }; }); });
  E.ed.modelChange(FO.saveFamily(kase({ slab: '', body: '' })));
  ok(says(E, T) === 'Oak 40', 'one that came from elsewhere stays when the family names none', says(E, T));
  E.ed.modelChange(FO.saveFamily(kase()));
  ok(says(E, T) === 'Birch plywood 0.8714 · Concrete 0.0714', 'and gives way when it does', says(E, T));
  E.ed.modelChange(FO.removeFamilyElements([a.guid]));
  E.ed.modelChange(FO.removeFamily('fam-case'));
  ok(!count(E, 'IFCRELASSOCIATESMATERIAL') && !count(E, 'IFCMATERIALCONSTITUENTSET'), 'the family removed: no relation and no set left');
  while (E.ed.changes.length) E.ed.undo();
  ok(strip0(dec(E.ed.save())) === bare, 'everything undone: the file as it was, line for line');
  while (E.ed.undone.length) E.ed.redo();
  ok(!count(E, 'IFCRELASSOCIATESMATERIAL'), 'and done again: the same end');

  // a door: its frame is as deep as its wall
  const G = await building('Door'), door = { format: 'cadcraft-family', version: 1, key: 'fam-mdoor', name: 'Solid door', kind: 'door', host: 'wall', base: 'door-single', ifc: { class: 'IfcDoor' },
    params: [{ key: 'Width', kind: 'length', value: 1000 }, { key: 'Height', kind: 'length', value: 2000 }],
    solids: [{ id: 'jamb', op: 'box', x0: 0, y0: '-WallThickness / 2', z0: 0, x1: 100, y1: 'WallThickness / 2', z1: 'Height', style: 'frame', material: 'material-studs' }, { id: 'leaf', op: 'box', x0: 100, y0: -20, z0: 0, x1: 'Width', y1: 20, z1: 'Height', style: 'leaf', material: 'material-plywood' }], booleans: [] };
  G.ed.modelChange(FO.importFamily(door));
  G.ed.modelChange(OPS.drawWalls({ storey: G.levels[0].guid, segs: [{ a: [0, 0], b: [6000, 0] }], typeKey: 'ext-2x6' }));
  const wl = OPS.snapshotModel(G.ed).walls[0], dr = G.ed.modelChange(OPS.placeOpening({ wall: wl.guid, typeKey: 'door-single', family: 'fam-mdoor', offset: 1000, width: 1000, height: 2000 }));
  const share = (t) => { const j = 100 * t, l = 900 * 40; return { j: (j / (j + l)).toFixed(4), l: (l / (j + l)).toFixed(4) }; };
  const own = share(wl.t), did = dr.id, sets = count(G, 'IFCMATERIALCONSTITUENTSET');
  ok(says(G, did) === [['Plywood', own.l], ['Wood framing', own.j]].sort((p, q) => q[1] - p[1]).map((q) => q.join(' ')).join(' · '), 'a door in a wall ' + wl.t + ' thick: its own shares, the frame as deep as that wall', says(G, did) + ' of its size ' + says(G, type(G, 'fam-mdoor')[0]));
  G.ed.modelChange(OPS.removeWalls([wl.guid]));
  ok(sets === 2 && count(G, 'IFCMATERIALCONSTITUENTSET') === 1 && says(G, did) === null, 'its wall deleted with it: its own material data goes, its size\'s stays', sets + ' → ' + count(G, 'IFCMATERIALCONSTITUENTSET'));

  // the colours: measuring must not make the engine remember them too early
  const H = await building('Colours');
  H.ed.modelChange(FO.importFamily(kase()));
  const h1 = put(H, { family: 'fam-case', x: 0, y: 0 }), seen = new Set();
  H.ed.api.StreamAllMeshes(H.ed.mid, (q) => { if (q.expressID === h1.id) for (let i = 0; i < q.geometries.size(); i++) { const c = q.geometries.get(i).color; seen.add('#' + [c.x, c.y, c.z].map((n) => Math.round(n * 255).toString(16).padStart(2, '0')).join('')); } });
  ok(seen.has(lib['material-plywood'].color) && seen.has(lib['material-concrete'].color) && seen.size === 3, 'drawn at once in its three colours', [...seen].join());

  // IFC2X3 has no fractions
  const x3 = await (async () => { const eng = await quiet(IfcModel.create)(WebIFC, null); await quiet((q) => eng.load(q))(fs.readFileSync(path.join(ROOT, 'tools/detailcraft-test/fixtures/ios-steel-ifc2x3.ifc'))); const ed = new IfcEditor(WebIFC, eng); return { ed, w: () => { const w = new ModelWriter(WebIFC, ed.api, ed.mid); FO.familyWriter(w); return w; } }; })();
  const had = count(x3, 'IFCMATERIALLIST'), text0 = strip0(dec(x3.ed.save()));
  x3.ed.modelChange(FO.importFamily(kase()));
  ok(says(x3, type(x3, 'fam-case')[0]) === 'list: Plywood · Concrete' && count(x3, 'IFCMATERIALLIST') === had + 1, 'IFC2X3: a list of the two, the larger first', says(x3, type(x3, 'fam-case')[0]));
  x3.ed.modelChange(FO.removeFamily('fam-case'));
  ok(count(x3, 'IFCMATERIALLIST') === had, 'IFC2X3: the list goes with the family, the file\'s own stay');
  while (x3.ed.changes.length) x3.ed.undo();
  ok(strip0(dec(x3.ed.save())) === text0, 'IFC2X3: undone line for line');
}
x = await call('carbon_check');
ok(!x.bad && x.v.byMaterial.some((q) => /brick/i.test(JSON.stringify(q))), 'the assistant\'s carbon check counts the cupboard\'s brick doors', x.text.slice(0, 500));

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
