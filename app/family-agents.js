/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file — tool names, descriptions and results are read by the assistant program, not shown to the person (AGENTS-SPEC §5). */
/**
 * family-agents.js — making families (parametric doors, windows, furniture, fixtures) as tools for the person's assistant, written to the AI tool
 * contract (docs/AI-CONNECT-SPEC.md § 2). A family is one recipe (family-model.js "cadcraft-family"): the assistant writes the recipe, these tools
 * check it, keep it in the model and place it, through the SAME functions as the family editor (family-ops.js). No DOM.
 *
 *   familyTools(env) → [tool definitions]
 *     env = { ed() (an IfcEditor or null), apply(label, op) → Promise<op result>, level(ref) → a level (agents.js levelRef) } as agents.js modelTools(env)
 *
 *   family_describe  read   how to make one (family-brief.js procedure), the model's families with their sizes, the starters, and the recipe format; or one family's whole recipe
 *   family_check     read   a recipe tried before it is saved, or a saved family with what is placed from it: a verdict against the expected sizes, errors, fields that
 *                           would not be kept, every size measured, every parameter flexed
 *   family_save      edit   the same check, then a new family, or an existing one changed with everything placed from it; one undo step
 *   family_insert    edit   furniture and fixtures at points on a level, or a door / window family in a wall; one undo step
 *
 * What the check finds that the reader (readFamily) lets through:
 *   - readFamily keeps a recipe safe by replacing what it does not know (an unknown IFC class becomes a proxy, "600mm" as a value becomes 0) and
 *     leaving out fields it has no use for. Right for a file from anywhere, but an assistant has to be told: notKept lists each one.
 *   - A recipe whose numbers are typed in looks right at its first size. Flexing (every input parameter tried at other values) shows which
 *     parameters move something and which drive nothing.
 *
 *   checkRecipe(recipe, { w }) → { ok, family, evals, missing, errors, notKept, warnings, sizes, parameters }     (Node-tested; family, evals and missing are not for the assistant)
 *     missing: the materials it names that the project does not have; null when it names none, or no model is open to look in
 */
import { ToolError } from './host.js';
import { t } from './i18n.js';
import { ModelWriter } from './model-write.js';
import { undoJournal } from './ifc-place.js';
import { FUNCTION_NAMES } from './expr.js';
import { readFamily, evaluateFamily, familyIndex, familyFor, evalCtx, inputParams, sizeValues, instanceValues, sizeKey, defaultSizeName, cleanValue, isWordKind, newFamilyKey,
  projectMaterial, FAMILY_FORMAT, KINDS, PARAM_KINDS, PLANES, STYLES, IFC_CLASSES, FILL_KEYS, LIMITS, CONNECTOR_DIRS, MATERIAL_RE } from './family-model.js';
import { readMaterials } from './project-materials.js';
import { SYMBOL_FIELDS } from './family-symbol.js';
import { usesOf } from './family-edit.js';
import { PLACED_MAX, measure, measurePlaced, standing, sizeOf, r1 } from './family-measure.js';
import { space } from './family-space.js';
import { judge, procedure, EXPECT, PLACES, halfRow } from './family-brief.js';
import { starterRecipe, STARTER_KEYS } from './family-starters.js';
import { readFamilies, familyFile, familyWriter, importFamily, saveFamily, newSize, placeFamilies, joinJournals } from './family-ops.js';
import { placeOpening, snapshotModel } from './model-ops.js';
import { PIPE_SYSTEMS, DUCT_SYSTEMS, carrierOf } from './mep-model.js';
import { FIXTURE_KINDS } from './mep/fixtures.js';

const obj = (properties, required = [], description) => ({ type: 'object', ...(description ? { description } : {}), properties, required, additionalProperties: false });
const num = (description, minimum, maximum) => ({ type: 'number', description, minimum, maximum });
const str = (description, maxLength = 80) => ({ type: 'string', description, minLength: 1, maxLength });
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const LIMIT = 100;   // families, notes and warnings listed at most

/** IFC4's own words for ifc.predefined, by class (the others are written NOTDEFINED). A word IFC does not have would make a file other programs refuse. */
export const PREDEFINED = {
  IfcFurniture: ['CHAIR', 'TABLE', 'DESK', 'BED', 'FILECABINET', 'SHELF', 'SOFA', 'USERDEFINED', 'NOTDEFINED'],
  IfcSanitaryTerminal: ['BATH', 'BIDET', 'CISTERN', 'SHOWER', 'SINK', 'SANITARYFOUNTAIN', 'TOILETPAN', 'URINAL', 'WASHHANDBASIN', 'WCSEAT', 'USERDEFINED', 'NOTDEFINED'],
};
const SYSTEMS = { pipe: Object.keys(PIPE_SYSTEMS), duct: Object.keys(DUCT_SYSTEMS).filter((system) => !carrierOf({ kind: 'duct', system })) };

/** A refusal ({ key, fill }) from the family modules as a sentence; the reason inside it (fill.why) may be a key too. */
function say(e) {
  if (!e?.key) return String(e?.message || e);
  const fill = { ...(e.fill || {}) };
  if (/^fam\./.test(String(fill.why))) fill.why = say({ key: fill.why, fill: { ...fill, why: undefined } });
  return t(e.key, fill);
}

// ======================================================================================================== checking
const NOT_FIELDS = new Set(['format', 'version', 'key', 'revision', 'starter', 'uses']);   // the file's own marks; `uses` is read by importFamily
const blank = (v) => v === undefined || v === null || v === '';
const tidy = (v) => String(v).replace(/\s+/g, ' ').trim();
const same = (a, b) => !blank(b) && (tidy(a) === tidy(b) || (Number.isFinite(Number(a)) && Math.abs(Number(a) - Number(b)) < 1e-9));
const brief = (v) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > 80 ? s.slice(0, 80) + '…' : typeof v === 'object' ? s : v; };
/** What was given and is not in the family as read: replaced by something else, or left out. `kept` null = left out. */
function notKeptIn(given, kept, at, out, depth = 0) {
  if (blank(given) || out.length >= LIMIT || depth > 8) return;
  const miss = () => out.push({ field: at, given: brief(given), kept: blank(kept) ? null : brief(kept) });
  if (Array.isArray(given)) {
    if (!Array.isArray(kept)) { if (given.length) miss(); return; }
    const name = (x) => (isObj(x) ? x.id ?? x.key : undefined);
    given.forEach((g, i) => {
      const k = name(g) !== undefined ? kept.find((x) => name(x) === name(g)) : kept[i];
      if (k === undefined && Number(g) === 0) return;   // a bulge of 0 is a straight segment
      notKeptIn(g, k, at + '.' + (name(g) ?? i + 1), out, depth + 1);
    });
  } else if (isObj(given)) {
    if (!isObj(kept)) { miss(); return; }
    for (const [k, v] of Object.entries(given)) {
      if ((depth === 0 && NOT_FIELDS.has(k)) || (k === 'detail' && v === 'coarse')) continue;   // coarse = shown at every level, kept as no field
      notKeptIn(v, Object.hasOwn(kept, k) ? kept[k] : undefined, at ? at + '.' + k : k, out, depth + 1);
    }
  } else if (!same(given, kept)) miss();
}

/** Other values to try a parameter at: a quarter up and down for a length, one step for a count or a pen, the other answer for a Yes / No. */
function others(p, v) {
  switch (p.kind) {
    case 'length': return v ? [r1(v * 1.25), r1(v * 0.8)] : [100];
    case 'angle': return [v + 15, v - 15];
    case 'yesno': return [v ? 0 : 1];
    case 'pen': return [v >= 16 ? 1 : v + 1];
    case 'fill': return [FILL_KEYS.find((k) => k !== v && k !== 'none')];
    case 'text': return [v + ' x'];
    case 'material': return [v === 'flex' ? 'flex2' : 'flex'];
    default: return [v + 1, v - 1];
  }
}
/** The project's materials (the starting ones with no model open) as the assistant needs them: a solid takes the id. */
function materialList(w) { try { return readMaterials(w).map((m) => ({ id: m.id, name: m.name, color: m.color })); } catch (e) { return []; } }
/** What to write instead of a material word that is no id, or the id of none. */
function materialHint(w, word) {
  const m = materialList(w).find((x) => x.name.toLowerCase() === tidy(word).toLowerCase());
  return m ? ' "' + m.name + '" has the id ' + m.id + '.' : ' Use an id family_describe lists in materials; if none fits, leave it out, choose the style with the nearest colour, and tell the person.';
}
const some = (a) => a.slice(0, 5).join(', ') + (a.length > 5 ? ' and ' + (a.length - 5) + ' more' : '');
/** [[word, where], …] as one sentence a word: a cabinet's eleven white panels are one thing to correct. */
function byWord(pairs, sentence) {
  const at = new Map();
  for (const [word, where] of pairs) at.set(word, (at.get(word) || new Set()).add(where));
  return [...at].map(([word, where]) => sentence(word, some([...where])));
}

/** What a family is at some values, in the three parts a parameter can drive. A hidden solid counts (its numbers and that it is hidden): a parameter of a part that is off is not idle. */
const drawn = (ev) => ({ solids: JSON.stringify([[...ev.solids.values()], ev.roots]), connectors: JSON.stringify(ev.connectors), symbol: JSON.stringify(ev.symbol) });

export function checkRecipe(given, { w = null } = {}) {
  const recipe = isObj(given) && blank(given.key) ? { ...given, key: newFamilyKey() } : given;   // a new family needs no key: family_save gives it one
  const errors = [], notKept = [], warnings = [], sizes = [], parameters = [], evals = [];
  let missing = null;
  const done = (family = null) => ({ ok: !errors.length, family, evals, missing, errors: errors.slice(0, LIMIT), notKept, warnings: warnings.slice(0, LIMIT), sizes, parameters });
  const r = readFamily(recipe);
  const noId = (word, where) => '"' + brief(word) + '" (' + where + ') is not the id of a material.' + materialHint(w, word);
  if (!r.ok) {
    const mat = r.errors.filter((e) => e.key === 'fam.err.field' && e.fill?.field === 'material'), solidOf = (e) => recipe.solids.find((s) => s?.id === e.fill.id) || {};
    errors.push(...byWord(mat.map((e) => { const s = solidOf(e); return [typeof s.material === 'string' ? s.material : JSON.stringify(s.material), brief(tidy(s.name || s.id))]; }), noId), ...new Set(r.errors.filter((e) => !mat.includes(e)).map(say)));
    return done();
  }
  const fam = r.family;
  notKeptIn(recipe, fam, '', notKept);
  const materialWords = fam.params.filter((p) => p.kind === 'material').flatMap((p) => [[recipe.params.find((x) => x?.key === p.key)?.value, p.key], ...(Array.isArray(recipe.sizes) ? recipe.sizes : []).map((z) => [z?.values?.[p.key], p.key])]);
  warnings.push(...byWord(materialWords.filter(([v]) => !blank(v) && !MATERIAL_RE.test(tidy(v))), noId));

  // what the reader does not look into
  const words = PREDEFINED[fam.ifc.class], pre = fam.ifc.predefined;
  if (pre && words && !words.includes(pre)) errors.push('ifc.predefined "' + pre + '" is not a word IFC has for ' + fam.ifc.class + '. Use one of ' + words.join(', ') + '.');
  else if (pre && !words && pre !== 'NOTDEFINED') notKept.push({ field: 'ifc.predefined', given: pre, kept: 'NOTDEFINED' });
  for (const c of fam.connectors || []) if (!SYSTEMS[c.domain].includes(c.system)) errors.push('Connector "' + (c.name || c.id) + '": there is no ' + c.domain + ' system "' + c.system + '". Use one of ' + SYSTEMS[c.domain].join(', ') + '.');
  if (blank(recipe.kind)) warnings.push('No kind is given: the family is kept as "' + fam.kind + '".');
  if (fam.host !== 'wall' && blank(recipe.ifc?.class) && fam.kind !== 'generic') warnings.push('No ifc.class is given: other programs will read it as ' + fam.ifc.class + '. For furniture say IfcFurniture, for a plumbing fixture IfcSanitaryTerminal.');

  // the families it holds: the ones the recipe brings with it, then the model's, then the starters
  const own = new Map();
  for (const u of Array.isArray(recipe.uses) ? recipe.uses.slice(0, 20) : []) { const f = readFamily(u); if (f.ok) own.set(f.family.key, f.family); }
  const resolve = (k) => own.get(k) || (w ? familyFor(w, k) : starterRecipe(k));
  const ctx = w ? evalCtx(w, { resolve, detail: 'fine' }) : { resolve, detail: 'fine' };
  const at = (values) => evaluateFamily(fam, values, ctx);

  const floor = fam.host !== 'wall';
  const shares = new Map();   // finished parts that share space at some size
  let sunk = false;
  const below = (box, where) => { if (floor && !sunk && box && box[2] < -0.5) { sunk = true; warnings.push(where + ' it goes ' + r1(-box[2]) + ' mm below the floor (z = 0).'); } };
  for (const z of fam.sizes?.length ? fam.sizes : [{ values: {} }]) {
    const values = sizeValues(fam, z.values), name = z.name || defaultSizeName(fam, values), ev = at(values);
    if (!ev.ok) { errors.push(say({ key: 'fam.err.atsize', fill: { size: name, why: say(ev.error) } })); continue; }
    const box = measure(ev);
    if (!box) { errors.push('At the size "' + name + '" every solid is hidden: there is nothing to draw.'); continue; }
    sizes.push({ name, values, size: sizeOf(box), from: box.slice(0, 3).map(r1) });
    const sp = space(ev), idle = sp.idleCuts(), buried = sp.buried(), clash = sp.clashes();
    evals.push({ name, ev, box, sp, idle, buried });
    if (idle.length) warnings.push('At the size "' + name + '" these cuts take nothing away: ' + some(idle) + '.');
    if (buried.length) warnings.push('At the size "' + name + '" these parts lie almost wholly inside other parts: ' + some(buried) + '. If one is meant as an opening, cut it with a boolean.');
    for (const [a, b] of clash) { if (!shares.has(a + ' ' + b)) shares.set(a + ' ' + b, [a, b]); }
    below(box, 'At the size "' + name + '"');
    if (floor && box[2] > 0.5 && fam.ifc.class !== 'IfcLightFixture') warnings.push('At the size "' + name + '" it starts ' + r1(box[2]) + ' mm above the floor: right for something hung on a wall, else bring it down to z = 0.');
  }

  if (shares.size) warnings.push('These parts run into each other: ' + some([...shares.values()].map((x) => x.join(' and '))) + '. Right for a pane set in its frame; else move one, or cut it.');

  // the materials as drawn: a solid's own, or the one its parameter has at each size
  const used = evals.flatMap((z) => [...z.ev.solids.values()].filter((x) => x.material).map((x) => [x.material, x.name || x.id]));
  if (w && used.length) {
    const none = used.filter(([m]) => !projectMaterial(w, m));
    missing = [...new Set(none.map(([m]) => m))];
    warnings.push(...byWord(none, (m, where) => 'The project has no material "' + m + '" (' + where + '): drawn in the colour of the style.' + materialHint(w, m)));
  }

  // flexing: every input parameter at other values, from the first size
  const base = sizes[0] ? { ...sizes[0].values, ...instanceValues(fam, {}) } : null, ev0 = base ? at(base) : null;
  if (ev0?.ok) {
    const was = drawn(ev0);
    for (const p of inputParams(fam)) {
      const drives = new Set(), tried = [];
      for (const v of others(p, base[p.key])) {
        const ev = at({ ...base, [p.key]: v });
        if (!ev.ok) { tried.push({ value: v, refused: say(ev.error) }); continue; }
        const now = drawn(ev), box = measure(ev);
        for (const k of Object.keys(was)) if (now[k] !== was[k]) drives.add(k);
        tried.push({ value: v, size: sizeOf(box) });
        below(box, 'At ' + p.key + ' = ' + v);
        if (!now.solids || now.solids === was.solids) continue;
        const sp = space(ev), hit = sp.clashes().filter(([a, b]) => !shares.has(a + ' ' + b)).map(([a, b]) => a + ' and ' + b), idle = sp.idleCuts().filter((id) => !evals.some((z) => z.idle.includes(id)));
        if (hit.length) warnings.push('At ' + p.key + ' = ' + v + ' these parts run into each other: ' + some(hit) + '. Tell the person how far ' + p.key + ' can go, or let the parts follow it.');
        if (idle.length) warnings.push('At ' + p.key + ' = ' + v + ' these cuts take nothing away: ' + some(idle) + '.');
      }
      parameters.push({ key: p.key, kind: p.kind, value: base[p.key], drives: [...drives], tried });
      const bad = tried.find((x) => x.refused);
      if (bad) warnings.push('It cannot be drawn at ' + p.key + ' = ' + bad.value + ': ' + bad.refused);
      if (drives.size || p.kind === 'text' || tried.every((x) => x.refused)) continue;   // a text can be there just to be read
      const uses = usesOf(fam, p.key);
      warnings.push(uses.length ? 'Changing "' + p.key + '" (' + tried.map((x) => x.value).join(', ') + ') changes nothing, although it is used in: ' + uses.slice(0, 5).join(', ') + '.'
        : '"' + p.key + '" drives nothing: no solid, connector or symbol uses it, so sizes that differ in it look the same. Use it in the expressions, or take it out.');
    }
    for (const p of fam.params) if (p.formula && !usesOf(fam, p.key).length) warnings.push('"' + p.key + '" has a formula, but nothing uses it.');
  }
  return done(fam);
}

// ======================================================================================================== the format, for the assistant
const hex = (rgb) => '#' + rgb.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
/** The recipe format in the assistant's words, from the modules' own lists (so a new solid or style is never missing here). */
export const recipeFormat = () => ({
  recipe: '{ format: "' + FAMILY_FORMAT + '", version: 1, key?, name, kind, host: "none" | "wall", ifc: { class, predefined }, params: [], solids: [], booleans: [], connectors: [], parts: [], sizes: [{ name, values }] }',
  key: 'Leave it out for a new family; family_save gives it one and returns it. Keep it to change a family that is there.',
  units: 'Lengths in millimetres, angles in degrees.',
  axes: 'Placed on a floor: x across (centred: -Width / 2 to Width / 2), y from the front (0) to the back (Depth), z up from the floor (0). In a wall: x along the wall from the opening\'s start (0 to Width), y across the wall from its middle, z up from the sill (0 to Height).',
  fields: 'Every number of a solid, connector or part is a number or an expression of the parameters, such as "Width / 2 - 25" or "if(Width > 1200, 3, 2)". Write sizes as expressions, not as numbers, so the family follows its parameters. Functions: ' + FUNCTION_NAMES.join(', ') + '.',
  kind: KINDS, ifcClass: IFC_CLASSES, predefined: PREDEFINED,
  params: '{ key, kind, value, formula?, label?, instance? }: key is letters, digits and _; value is a plain number (or a word for text and fill, a material\'s id for material); a parameter with a formula follows the others; instance: true is set on each placed element instead of on the size.',
  paramKind: PARAM_KINDS,
  solids: {
    every: '{ id, name?, op, style, visible? (an expression, 0 hides it), material?, array?: { count, dx, dy, dz } }; id is lower case letters, digits, _ and -',
    box: '{ x0, y0, z0, x1, y1, z1 }', extrude: '{ plane, at, profile: [[u, v, bulge?], …], depth }: along +z (xy), +y (xz) or +x (yz); bulge = tan(arc angle / 4), a plain number',
    revolve: '{ plane, at, profile, axis: [u0, v0, u1, v1], angle }: the profile stays on one side of the axis', sweep: '{ path: [[x, y, z], …], radius }: a round rod or tube along straight pieces',
  },
  plane: PLANES,
  style: { note: 'A style is only a colour: wood is one brown, not oak or walnut.', colours: Object.fromEntries(Object.entries(STYLES).map(([k, st]) => [k, hex(st.rgb) + (st.tr ? ', see-through' : '')])) },
  material: 'A solid\'s material colours it instead of its style. It is the id of one of the project\'s materials (family_describe lists them in materials, such as "material-plywood"), or the key of a material parameter when sizes differ in it. A name such as "Oak" is no id. No tool adds a material: the person does, in Draw, Material library. The IFC names it as what the element is made of, with its share of the volume: carbon_check and schedules read that. A solid with only a style counts there as not named.',
  placing: 'family_insert puts the recipe\'s point x = 0, y = 0, z = 0 at the place given: the middle of the front edge, on the floor, when the axes are used as above. At rot 0 the front faces -y (south) and the depth goes to +y (north); rot turns it counter-clockwise about that point.',
  booleans: '{ id, op: "difference" | "union", a, b }: a and b are ids of solids or earlier booleans, each used once',
  connectors: '{ id, name?, domain: "pipe" | "duct", system, x, y, z, dir, size, flow: "in" | "out" }: only for families placed on a floor', connectorDir: Object.keys(CONNECTOR_DIRS), system: SYSTEMS,
  fixture: { note: 'For a plumbing fixture: which one it is.', values: FIXTURE_KINDS },
  parts: '{ id, family (a key), at: [x, y, z], rot? (0, 90, 180, 270), values?, visible? }: another family inside this one',
  symbol: { note: '{ mode: "symbol", parts: [{ id, kind, …its fields, visible?, zmin?, zmax? }] }: its own lines in plan, only for families placed on a floor; a poly has pts [[x, y], …] and closed, a text has text.', fields: SYMBOL_FIELDS },
  wall: 'A door or window family has host "wall", kind "door" or "window", base = a starter door or window key (its plan symbol and hand), and length parameters Width and Height without formulas. Its expressions also read WallThickness and Face (1 or -1, the side it swings to).',
  limits: { params: LIMITS.params, solids: LIMITS.solids, booleans: LIMITS.booleans, sizes: LIMITS.sizes, points: LIMITS.points },
  example: {
    format: FAMILY_FORMAT, version: 1, name: 'Bench', kind: 'furniture', host: 'none', ifc: { class: 'IfcFurniture', predefined: 'CHAIR' },
    params: [{ key: 'Width', kind: 'length', value: 1200 }, { key: 'Depth', kind: 'length', value: 400 }, { key: 'Height', kind: 'length', value: 450 }, { key: 'Tube', kind: 'length', value: 30 }],
    solids: [
      { id: 'seat', op: 'box', x0: '-Width / 2', y0: 0, z0: 'Height - 40', x1: 'Width / 2', y1: 'Depth', z1: 'Height', style: 'wood' },
      { id: 'leg', op: 'sweep', path: [['-Width / 2 + 60', 'Depth / 2', 0], ['-Width / 2 + 60', 'Depth / 2', 'Height - 40 - Tube / 2'], ['Width / 2 - 60', 'Depth / 2', 'Height - 40 - Tube / 2'], ['Width / 2 - 60', 'Depth / 2', 0]], radius: 'Tube / 2', style: 'metal' },
    ],
    booleans: [], sizes: [{ name: '1200', values: { Width: 1200 } }, { name: '1800', values: { Width: 1800 } }],
  },
});

// ======================================================================================================== the tools
const RECIPE = { type: 'object', description: 'The family recipe, as family_describe gives its format ("cadcraft-family" version 1). Lengths in millimetres.' };
const CHECK_NEXT = ['Correct the recipe and call family_check until it has no errors.', 'Call family_describe for the recipe format and an example.'];
const listed = (a) => a.slice(0, 5).join(' ') + (a.length > 5 ? ' (and ' + (a.length - 5) + ' more)' : '');

export function familyTools(env) {
  const E = () => { const ed = env.ed(); if (!ed) throw new ToolError('not_open', 'No IFC model is open in BimCraft.', { next: ['Open a model, then call this tool again.'] }); return ed; };
  const writer = (ed) => { const w = new ModelWriter(ed.W, ed.api, ed.mid); familyWriter(w); return w; };
  const W = () => writer(E());
  const maybeW = () => { const ed = env.ed(); return ed ? writer(ed) : null; };   // reading works with no model open: the starters and the format
  const edit = async (label, op) => { try { return await env.apply(label, op); } catch (e) { throw new ToolError(e?.key ? 'invalid_argument' : 'failed', say(e), { next: ['Nothing was changed. Correct what the message names and call again.'] }); } };
  const sizesOf = (w, key) => readFamilies(w).find((f) => f.key === key)?.sizes.map((z) => ({ name: z.name, guid: z.guid, values: z.values, placed: z.count })) || [];
  const family = (w, key) => {
    const fam = familyFor(w, key);
    if (!fam) throw new ToolError('not_found', 'There is no family "' + key + '" in the model or among the starters.', { next: ['Call family_describe without a key and use a key it lists.'] });
    return fam;
  };
  /** Values from the assistant for a family's own parameters: a name or a value the family would pass over is refused. */
  const valuesFor = (fam, given = {}) => {
    for (const [k, v] of Object.entries(given)) {
      const p = fam.params.find((x) => x.key === k);
      if (!p || p.formula) throw new ToolError('invalid_argument', p ? '"' + k + '" follows its formula (' + p.formula + '); it cannot be given a value.' : 'The family has no parameter "' + k + '".', { next: ['Its parameters are: ' + inputParams(fam).map((x) => x.key).join(', ') + '.'] });
      if (p.kind === 'material' && typeof v === 'string' && !blank(v) && !(MATERIAL_RE.test(tidy(v)) && projectMaterial(W(), tidy(v)))) throw new ToolError('invalid_argument', 'The project has no material with the id "' + v + '" for "' + k + '".' + materialHint(W(), v), { next: ['Call family_describe: materials lists the ids.'] });
      if (p.kind === 'fill' && typeof v === 'string' && cleanValue('fill', v) !== v) throw new ToolError('invalid_argument', '"' + v + '" is not a fill for "' + k + '".', { next: ['Use one of ' + FILL_KEYS.join(', ') + '.'] });
      if (isWordKind(p.kind) ? typeof v !== 'string' : typeof v === 'string' || !same(Number(v), cleanValue(p.kind, v))) throw new ToolError('invalid_argument', JSON.stringify(v) + ' is not a value for "' + k + '" (' + p.kind + ').', { next: ['Give a plain number in millimetres or degrees, true or false for a yesno, a word for text and fill, or a material\'s id.'] });
    }
    return given;
  };

  return [
    {
      name: 'family_describe', group: 'read', untrusted: true, title: 'Describe families',
      description: 'Families are parametric doors, windows, furniture and fixtures. Without a key: the procedure to follow when making one, the families in the open model with their sizes and how many are placed, the starter families, the project\'s materials, and the recipe format with an example. With a key: that family\'s whole recipe with its sizes, to change or to start a new one from. Read this, and follow its procedure, before writing a recipe.',
      inputSchema: obj({ key: str('A family\'s key, for its whole recipe (default: the list and the format).') }),
      run: (a) => {
        const w = maybeW();
        if (a.key) {
          if (w) { family(w, a.key); const g = familyIndex(w).groups.get(a.key); return { recipe: { ...familyFile(w, a.key), ...(g ? { revision: g.revision } : {}) }, inModel: !!g, sizes: sizesOf(w, a.key) }; }
          const fam = starterRecipe(a.key);
          if (!fam) throw new ToolError('not_found', 'There is no starter family "' + a.key + '", and no model is open.', { next: ['Open a model, or use a starter key from family_describe.'] });
          const { starter, ...recipe } = fam; void starter;
          return { recipe, inModel: false, sizes: [] };
        }
        const all = w ? readFamilies(w) : [], head = (f) => ({ key: f.key, name: f.name, kind: f.kind, host: f.host });
        return {
          procedure: procedure(),
          families: all.slice(0, LIMIT).map((f) => ({ ...head(f), editable: f.editable, placed: f.count, sizeCount: f.sizes.length, sizes: f.sizes.slice(0, 10).map((z) => ({ name: z.name, guid: z.guid, placed: z.count })) })), total: all.length,
          starters: STARTER_KEYS.map(starterRecipe).map(head), materials: materialList(w).slice(0, LIMIT), format: recipeFormat(),
        };
      },
    },
    {
      name: 'family_check', group: 'read', untrusted: true, title: 'Check a family recipe',
      description: 'Tries a family recipe without saving it, or with key checks a saved family and what is placed from it. With expect (sizes, openings, connectors) and places (where it has to stand), each with its source, it gives a verdict row by row, within 1 mm: pass, fail or unverified, which is not a pass. Also: errors, notKept (fields BimCraft would replace or leave out), every size measured, every parameter flexed with what it drives, and warnings such as cuts that miss or parts that run into each other.',
      inputSchema: obj({ recipe: { ...RECIPE, description: 'A recipe to try, as family_describe gives its format. Or give key.' }, key: str('Instead of a recipe: the key of a family in the model, to check what was saved and what is placed.'), expect: EXPECT, places: PLACES }),
      run: (a) => {
        if (!a.recipe === !a.key) throw new ToolError('invalid_argument', 'Give a recipe to try or the key of a saved family, one of them.', { next: ['Call family_describe for the keys and the recipe format.'] });
        const half = halfRow(a.expect, a.places);
        if (half) throw new ToolError('invalid_argument', half, { next: ['Correct that row and call again (family_describe, procedure).'] });
        if (a.places && !a.key) throw new ToolError('invalid_argument', 'places is about what stands in the model: give the key of a saved family with it, not a recipe.', { next: ['Save and place the family first.'] });
        const w = a.key ? W() : maybeW(), saved = a.key ? family(w, a.key) : null;
        const { family: fam, evals, missing, ...found } = checkRecipe(saved ? familyFile(w, a.key) : a.recipe, { w }), placed = saved ? measurePlaced(E(), w, saved) : [];
        const more = saved && placed.length >= PLACED_MAX ? sizesOf(w, a.key).reduce((n, z) => n + z.placed, 0) - placed.length : 0;
        return { checked: saved ? 'the saved family' : 'the recipe', ...judge({ ...found, family: fam, evals, missing, more }, a.expect, placed, a.places), ...found };
      },
    },
    {
      name: 'family_save', group: 'edit', rollbackPreview: true, title: 'Save a family in the model',
      description: 'Checks a recipe as family_check does and keeps it in the open model with its sizes. A new family by default (it gets a key of its own if its key is taken). update: true changes the family with that key instead: every size and every placed element is drawn again, and sizes the recipe adds are made. Refused with errors, or while fields would not be kept. Returns the key for family_insert, the sizes and the warnings to act on. One undo step.',
      inputSchema: obj({ recipe: RECIPE, update: { type: 'boolean', description: 'true changes the family that has the recipe\'s key, and everything placed from it (default false: a new family).' }, allowNotKept: { type: 'boolean', description: 'true saves although some fields will not be kept (family_check lists them in notKept; default false).' } }, ['recipe']),
      outputSchema: obj({ key: { type: 'string', description: 'The family\'s key.', maxLength: 80 }, name: { type: 'string', description: 'Its name.', maxLength: 80 }, updated: { type: 'boolean', description: 'true when an existing family was changed.' },
        sizes: { type: 'array', description: 'The family\'s sizes.', maxItems: 1000, items: { type: 'object' } }, redrawn: { type: 'integer', description: 'How many placed elements were drawn again.', minimum: 0 },
        warnings: { type: 'array', description: 'What to look at, as family_check says it.', maxItems: LIMIT, items: { type: 'string', maxLength: 1000 } }, notKept: { type: 'array', description: 'Fields that were not kept.', maxItems: LIMIT + 1, items: { type: 'object' } }, next: { type: 'string', description: 'What is still to do.', maxLength: 400 }, undo: { type: 'string', description: 'The undo label.', maxLength: 120 } }),
      run: async (a) => {
        const w = W(), update = a.update === true;
        const recipe = { ...a.recipe, key: blank(a.recipe.key) && !update ? newFamilyKey() : a.recipe.key };
        if (update) {
          const old = typeof recipe.key === 'string' ? familyFor(w, recipe.key) : null;
          if (!old) throw new ToolError('not_found', 'update needs the key of a family in the model or a starter; "' + (recipe.key ?? '') + '" is none.', { next: ['Call family_describe for the keys, or leave update out to make a new family.'] });
        }
        const c = checkRecipe(recipe, { w });
        if (!c.ok) throw new ToolError('invalid_argument', 'The family was not saved. ' + listed(c.errors), { next: CHECK_NEXT });
        if (c.notKept.length && a.allowNotKept !== true) throw new ToolError('invalid_argument', 'The family was not saved: these fields would not be kept. ' + listed(c.notKept.map((x) => x.field + ': ' + JSON.stringify(x.given) + (x.kept === null ? ' is left out.' : ' becomes ' + JSON.stringify(x.kept) + '.'))), { next: ['Correct or remove those fields (family_describe gives the words each one takes).', 'Or call again with allowNotKept: true if the person agrees.'] });
        const name = c.family.name, label = (update ? 'change' : 'add') + ' family ' + name;
        let key = recipe.key, r;
        if (update) {
          const have = new Set(sizesOf(w, key).filter((z) => z.guid).map((z) => sizeKey(c.family, z.values)));
          const added = c.sizes.filter((z) => !have.has(sizeKey(c.family, z.values)) && (recipe.sizes?.length || !have.size));
          r = await edit(label, inOneStep([saveFamily(recipe), ...added.map((z) => newSize(key, { name: z.name, values: z.values }))]));
        } else { r = await edit(label, importFamily(recipe)); key = r.key; }
        const box = new Map(c.sizes.map((z) => [sizeKey(c.family, z.values), z.size]));
        return { key, name, updated: update, sizes: sizesOf(W(), key).map((z) => ({ ...z, size: box.get(sizeKey(c.family, z.values)) ?? null })), redrawn: update ? r.ids?.length || 0 : 0, warnings: c.warnings, notKept: c.notKept, next: 'Saved, not verified yet: have it looked at a second time with family_check, this key and the expected sizes (family_describe, procedure).', undo: 'Assistant: ' + label };
      },
    },
    {
      name: 'family_insert', group: 'edit', rollbackPreview: true, title: 'Place a family',
      description: 'Places a family from the model or a starter (its key from family_describe or family_save). Furniture and fixtures: at one or more points on a level, each turned by rot; the answer says where each one stands and what it covers. A door or window family: in a wall, by offset along it. Choose a size by its name or GlobalId, and give values for parameters that differ; values no size has yet make a new size. One undo step.',
      inputSchema: obj({
        family: str('The family\'s key.'), size: str('A size\'s name or GlobalId (default: the family\'s default values).'),
        values: { type: 'object', description: 'Parameter values on top of the size, by key: numbers in millimetres or degrees, true or false, or words.', additionalProperties: { type: ['number', 'boolean', 'string'], maxLength: 120 } },
        level: { type: 'string', maxLength: 255, description: 'For furniture and fixtures: a level by its name or GlobalId (default: the level at elevation 0, else the lowest).' },
        at: { type: 'array', minItems: 1, maxItems: 200, description: 'For furniture and fixtures: where to place them, in millimetres in the level\'s plan. The family\'s own point x = 0, y = 0 goes there (for most the middle of the front edge, not a corner or the centre); at rot 0 its front faces south (-y).', items: obj({ x: num('Millimetres east.', -1e7, 1e7), y: num('Millimetres north.', -1e7, 1e7), rot: num('Turned counter-clockwise about that point, in degrees (default 0).', -360, 360) }, ['x', 'y']) },
        wall: str('For a door or window family: the wall\'s GlobalId, from walls_list.', 64), offset: num('Millimetres from the wall\'s start to the opening\'s near edge (default: the middle).', 0, 1e7), sill: num('Sill height above the floor in millimetres, for a window (a door only stands on a level its wall passes).', 0, 20000),
      }, ['family']),
      outputSchema: obj({ family: { type: 'string', description: 'The family\'s key.', maxLength: 80 }, placed: { type: 'array', description: 'GlobalIds of what was placed.', maxItems: 200, items: { type: 'string', maxLength: 64 } }, values: { type: 'object', description: 'The size values used.' },
        size: { type: ['array', 'null'], description: 'Measured width, depth and height in millimetres.', maxItems: 3, items: { type: 'number' } }, level: { type: ['string', 'null'], description: 'The level, for furniture and fixtures.', maxLength: 255 },
        positions: { type: ['array', 'null'], description: 'For furniture and fixtures, read back from the model: each one\'s guid, its point (x, y in the level\'s plan, z above the level), rot, and covers, the plan rectangle [x0, y0, x1, y1] it takes up. Null in a wall.', maxItems: 200, items: { type: 'object' } },
        offset: { type: ['number', 'null'], description: 'In a wall: where it went along it, in millimetres (moved in when it would pass an end).' }, sill: { type: ['number', 'null'], description: 'In a wall: its sill height as placed, in millimetres.' }, undo: { type: 'string', description: 'The undo label.', maxLength: 120 } }),
      run: async (a) => {
        const w = W(), fam = family(w, a.family), hosted = fam.host === 'wall';
        if (hosted ? !a.wall || a.at || a.level : !a.at || a.wall || a.offset !== undefined || a.sill !== undefined) throw new ToolError('invalid_argument', hosted ? 'This family goes in a wall: give wall (and offset, sill), not at or level.' : 'This family stands on a floor: give at (and level), not wall, offset or sill.', { next: hosted ? ['Call walls_list for the wall\'s GlobalId.'] : ['Give at as [{ x, y, rot }] in millimetres.'] });
        let from = {};
        if (a.size) {
          const all = sizesOf(w, a.family), z = all.find((x) => x.guid === a.size) || all.find((x) => x.name === a.size);
          if (!z) throw new ToolError('not_found', 'The family has no size "' + a.size + '".', { next: [all.length ? 'Its sizes are: ' + all.slice(0, 20).map((x) => x.name).join(', ') + '.' : 'It has no sizes yet: give values instead.'] });
          from = z.values;
        }
        const all = { ...from, ...valuesFor(fam, a.values) }, values = sizeValues(fam, all), instance = instanceValues(fam, all);
        const ev = evaluateFamily(fam, { ...values, ...instance }, evalCtx(w));
        if (!ev.ok) throw new ToolError('invalid_argument', 'The family cannot be drawn at these values: ' + say(ev.error), { next: ['Give other values, or call family_check on its recipe.'] });
        const level = hosted ? null : env.level(a.level);
        const label = 'place ' + (hosted || a.at.length === 1 ? '' : a.at.length + ' × ') + fam.name;
        const r = await edit(label, hosted ? placeOpening({ wall: a.wall, typeKey: fam.base, family: fam.key, values, instance, width: values.Width, height: values.Height, offset: a.offset, sill: a.sill })
          : placeFamilies(a.at.map((p) => ({ storey: level.guid, family: fam.key, values, instance, x: p.x, y: p.y, rot: p.rot || 0 }))));
        const guids = [...(r?.made?.keys?.() || [])], o = hosted ? snapshotModel(E()).openings.find((q) => q.guid === guids[0]) : null;
        return { family: fam.key, placed: hosted ? guids.slice(0, 1) : guids, values: { ...values, ...instance }, size: sizeOf(measure(ev)), level: level?.name ?? null, positions: hosted ? null : standing(W(), guids, measure(ev)), offset: o ? r1(o.offset) : null, sill: o ? r1(o.sill) : null, undo: 'Assistant: ' + label };
      },
    },
  ];
}

/** Several ops as one undo step: all of them, or (when one refuses) none. Made once, so Redo hands out the same GlobalIds again. */
function inOneStep(ops) {
  return (ed) => {
    let r = null;
    for (const op of ops) {
      try { const s = op(ed); r = r ? { ...r, journal: joinJournals(r.journal, s.journal) } : s; }
      catch (e) { if (r) undoJournal(ed.api, ed.mid, r.journal); throw e; }
    }
    return r;
  };
}
