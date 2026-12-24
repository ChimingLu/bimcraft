/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file — read by the assistant program, not shown to the person (AGENTS-SPEC §5). */
/**
 * family-brief.js — how the person's assistant makes a family and how it is judged. No DOM.
 *
 * An assistant that says "done, everything checked" is only worth something when each number was compared with where it came from. So the assistant
 * writes down what the family has to be BEFORE it writes the recipe (the expected list: a measurement, its value, its source), and the judgement is
 * worked out here, not by the assistant:
 *   pass         measured, within TOLERANCE of a number somebody can be held to (stated by the person or a data sheet, or measured in a model)
 *   fail         measured and off, or a check every family has to meet did not hold
 *   unverified   nothing to compare with (a picture without dimensions, a number the assistant chose, something no tool measures)
 * The whole is a pass only when every row is one. What was not verified is said, never counted as a pass.
 *
 *   judge(checked, expect, placed) → { verdict, counts, rows, partsNotListed, next }     checked: family-agents.js checkRecipe's; placed: family-measure.js measurePlaced's
 *   procedure(), SOURCES, TOLERANCE, ROUNDS, EXPECT (the input schema of the list)
 */
import { measureSolid, r1 } from './family-measure.js';

export const TOLERANCE = 1;   // mm
export const ROUNDS = 3;      // corrections before the assistant stops and asks
const MESH_TOLERANCE = 2;     // mm: a round part's mesh is a polygon inside the true circle, about 1 mm short at furniture sizes
const ROWS = 200;

/** Where a number comes from. held: somebody can be held to it, so a match is a pass. */
export const SOURCES = {
  stated: { held: true, means: 'The number itself was said by the person, or is written on a drawing or a data sheet.' },
  model: { held: true, means: 'Measured in a CAD or building model.' },
  picture: { held: false, means: 'Judged from a photo or sketch without dimensions.', why: 'The recipe has this number, but it was judged from a picture, so nothing confirms it.' },
  assumed: { held: false, means: 'Nobody gave it; you chose it.', why: 'The recipe has this number, but it was assumed: the person has to confirm it.' },
};
const WHOLE = ['width', 'depth', 'height'], SIDES = { left: 0, front: 1, bottom: 2, right: 3, back: 4, top: 5 }, POINT = ['x', 'y', 'z', 'size'];
const DIMS = [...WHOLE, ...Object.keys(SIDES), ...POINT];

export const EXPECT = {
  type: 'array', maxItems: 100, description: 'What the family has to be, from the source and not from the recipe: one row per measurement or part. Without it nothing can pass.',
  items: {
    type: 'object', additionalProperties: false, required: ['what', 'source'], properties: {
      what: { type: 'string', minLength: 1, maxLength: 120, description: 'What it is, in words, such as "seat height".' },
      source: { type: 'string', enum: Object.keys(SOURCES), description: 'Where the number comes from: stated, model, picture or assumed (see family_describe).' },
      dim: { type: 'string', enum: DIMS, description: 'What to measure: width, depth, height; a side\'s position (left, right along x; front, back along y; bottom, top along z); or x, y, z, size of a connector. Leave out for what cannot be measured.' },
      value: { type: 'number', minimum: -1e7, maximum: 1e7, description: 'The expected millimetres, with dim.' },
      of: { type: 'string', minLength: 1, maxLength: 24, description: 'The id of a solid (before cuts) or a connector. Default: the whole family.' },
      size: { type: 'string', minLength: 1, maxLength: 80, description: 'The size it holds for, by name. Default: every size.' },
    },
  },
};

/** A miss that is a unit, not a mistake in the shape. */
function unitHint(measured, value) {
  const k = Math.abs(value) > 1e-6 ? Math.abs(measured / value) : 0;
  for (const [f, name] of [[10, 'centimetres'], [25.4, 'inches'], [304.8, 'feet'], [1000, 'metres']]) {
    if (Math.abs(k / f - 1) < 0.01 || Math.abs(k * f - 1) < 0.01) return ' That is a factor of ' + f + ': look for ' + name + ' taken as millimetres, or the other way round.';
  }
  return '';
}
/** One expected measurement on one evaluated size → { mm } or { why } it cannot be measured. */
function read(z, e) {
  const { ev, box } = z;
  const link = e.of ? ev.connectors.find((c) => c.id === e.of) : null;
  if (link) return POINT.includes(e.dim) ? { mm: e.dim === 'size' ? link.size : link.p[POINT.indexOf(e.dim)] } : { why: 'A connector has x, y, z and size, not ' + e.dim + '.' };
  const b = e.of ? measureSolid(ev, e.of) : box;
  if (b === undefined) return { why: 'The family has no solid or connector "' + e.of + '". It has: ' + [...ev.solids.keys()].filter((k) => !k.includes('~')).concat(ev.connectors.map((c) => c.id)).slice(0, 30).join(', ') + '.' };
  if (b === null) return { why: '"' + e.of + '" is hidden at this size.' };
  if (POINT.includes(e.dim)) return { why: e.dim + ' is read from a connector (of). For a solid or the whole family use width, depth, height or a side.' };
  return { mm: e.dim in SIDES ? b[SIDES[e.dim]] : b[WHOLE.indexOf(e.dim) + 3] - b[WHOLE.indexOf(e.dim)] };
}

export function judge(c, expect = [], placed = []) {
  const rows = [], add = (result, check, more = {}) => rows.push({ result, check, ...more });
  const kinds = { fail: 0, unverified: 1, pass: 2 };

  // what every family has to meet
  if (c.errors.length) add('fail', 'The recipe reads, and every size can be drawn', { why: c.errors[0] });
  else add('pass', 'The recipe reads, and every size can be drawn');
  if (c.notKept.length) add('fail', 'Every field is kept as given', { why: c.notKept.length + ' would change or be left out, first ' + c.notKept[0].field + '.' });
  if (c.evals.length) {
    const idle = c.parameters.filter((p) => p.kind !== 'text' && !p.drives.length && p.tried.some((x) => !x.refused)), untried = c.parameters.filter((p) => p.tried.every((x) => x.refused));
    if (idle.length) add('fail', 'Every parameter moves something', { why: idle.map((p) => p.key).join(', ') + ': no change when tried at other values.' });
    else if (!c.parameters.length) add('unverified', 'Every parameter moves something', { why: 'The family has no parameter to try: it keeps one shape.' });
    else if (untried.length) add('unverified', 'Every parameter moves something', { why: untried.map((p) => p.key).join(', ') + ': it cannot be drawn at any other value tried.' });
    else add('pass', 'Every parameter moves something');
  }
  const whole = (dim) => expect.some((e) => !e.of && e.dim === dim);
  if (c.family?.host === 'none' && !whole('bottom')) for (const z of c.evals) if (Math.abs(z.box[2]) > 0.5) add('unverified', 'It stands on the floor', { size: z.name, why: 'It starts ' + r1(Math.abs(z.box[2])) + ' mm ' + (z.box[2] > 0 ? 'above' : 'below') + ' the floor. If that is meant, put a row with dim "bottom" in the list.' });

  if (c.missing?.length) add('unverified', 'Its materials are in the project', { why: c.missing.map((m) => '"' + m + '"').slice(0, 10).join(', ') + ': not in the project, so the parts are drawn in the colour of their style.' });
  else if (c.missing) add('pass', 'Its materials are in the project');

  // the expected list
  for (const e of expect) {
    if (!e.dim) { add('unverified', e.what, { source: e.source, why: 'No tool measures this. Look at the drawn family, or ask the person to.' }); continue; }
    const at = c.evals.filter((z) => !e.size || z.name === e.size);
    if (!at.length) { add('fail', e.what, { source: e.source, expected: e.value, ...(e.size ? { size: e.size } : {}), why: e.size ? 'There is no size "' + e.size + '" that can be drawn. There is: ' + (c.evals.map((z) => z.name).slice(0, 20).join(', ') || 'none') + '.' : 'No size can be drawn.' }); continue; }
    for (const z of at) {
      const m = read(z, e), row = { size: z.name, source: e.source, expected: e.value };
      if (m.why) { add('fail', e.what, { ...row, why: m.why }); continue; }
      const off = m.mm - e.value, src = SOURCES[e.source];
      Object.assign(row, { measured: r1(m.mm), off: r1(off) });
      if (Math.abs(off) > TOLERANCE + 1e-6) add('fail', e.what, { ...row, why: 'Off by more than ' + TOLERANCE + ' mm.' + unitHint(m.mm, e.value) });
      else add(src.held ? 'pass' : 'unverified', e.what, src.held ? row : { ...row, why: src.why });
    }
  }
  // the overall sizes nobody gave a number for (a door's or window's depth is its wall's)
  for (const z of c.evals) {
    const miss = WHOLE.filter((d, i) => !(d === 'depth' && c.family.host === 'wall') && !expect.some((e) => !e.of && e.dim === d && (!e.size || e.size === z.name)) && Number.isFinite(z.box[i]));
    if (miss.length) add('unverified', 'Overall ' + miss.join(', '), { size: z.name, why: 'Not in the expected list. Measured: ' + miss.map((d) => d + ' ' + r1(z.box[WHOLE.indexOf(d) + 3] - z.box[WHOLE.indexOf(d)])).join(', ') + '.' });
  }
  const listed = new Set(expect.map((e) => e.of)), loose = (c.family?.connectors || []).filter((x) => !listed.has(x.id));
  if (c.evals.length && loose.length) add('unverified', 'Connectors ' + loose.map((x) => x.id).join(', '), { why: 'Not in the expected list: nothing says they are in the right place and of the right size.' });
  // what is in the model already: its mesh against the recipe
  for (const p of placed) {
    const row = { ...(p.size ? { size: p.size } : {}), guid: p.guid, ...(p.at ? { level: p.level, at: p.at, rot: p.rot } : {}), measured: p.mesh, expected: p.drawn };
    if (!p.mesh || !p.drawn) add('unverified', 'Placed in the model', { ...row, why: 'Its shape in the model could not be measured.' });
    else if (p.mesh.some((v, k) => Math.abs(v - p.drawn[k]) > MESH_TOLERANCE)) add('fail', 'Placed in the model', { ...row, why: 'Its shape in the model is not the one the family draws.' });
    else if (p.lift !== null && Math.abs(p.lift) > TOLERANCE) add('unverified', 'Placed in the model', { ...row, why: 'It is ' + Math.abs(p.lift) + ' mm ' + (p.lift > 0 ? 'above' : 'below') + ' ' + (p.level || 'its level') + '. Right only if that is meant.' });
    else add('pass', 'Placed in the model', row);
  }

  const counts = { pass: 0, fail: 0, unverified: 0 };
  for (const r of rows) counts[r.result]++;
  const verdict = counts.fail ? 'fail' : counts.unverified ? 'unverified' : 'pass';
  rows.sort((a, b) => kinds[a.result] - kinds[b.result]);   // what needs attention first (the sort keeps the order within a kind)
  const own = (c.family?.solids || []).map((s) => s.id).filter((id) => !listed.has(id));
  return { verdict, counts, rows: rows.slice(0, ROWS), partsNotListed: own.slice(0, 50), ...(rows.length > ROWS ? { rowsLeftOut: rows.length - ROWS } : {}), next: NEXT[verdict] };
}
const NEXT = {
  fail: 'Correct the recipe, not the expected list, and check again: that is one round. After ' + ROUNDS + ' rounds stop, and tell the person what is still off.',
  unverified: 'Nothing is off, but this is not a pass. Tell the person each unverified row and why; ask for the numbers that are missing.',
  pass: 'Every row was measured and holds.',
};

/** The way of working, in the order to do it. family_describe gives it with the recipe format. */
export const procedure = () => ({
  steps: [
    'Look first. If a family in the model or a starter does the job, place it with family_insert, or add a size to it with family_save and update: true.',
    'Decide whether a family can hold it (see grades). When it is not grade A, tell the person what would be lost and ask before going on.',
    'Write the expected list before the recipe: every overall size at every size name, the parts that matter and the connectors, each with its value and source. Take them from the person, the drawing or the model. Ask for an overall size nobody gave; choose small things yourself and mark them assumed. What the source says without a number ("on the right", "three drawers", "walnut") is a row without dim: do not turn it into a number and call that stated.',
    'Write the recipe with the sizes as parameters and every part as expressions of them. For a material or colour the source names, look in materials: if one fits, give its id. If none does, leave material out, choose the style with the nearest colour (see style in the format), and tell the person that it is only that colour until they add the material (Draw, Material library).',
    'Call family_check with the recipe and the expected list. Correct what fails. One correction and its check is a round, and there are at most ' + ROUNDS + ', the second look below included; then stop and tell the person what is still off. Never change an expected value to make a row pass. If a row says something its source does not, correct the row and tell the person which one and why.',
    'Save it with family_save, and place it with family_insert if the person asked for that.',
    'Have it looked at a second time by someone who did not make it: a new assistant with only the Read permission, given the family\'s key and the source, not your recipe, your list or your reasons. It writes its own expected list from the source and calls family_check with the key, which reads what was saved, measures what is placed and says where it stands (level, at, rot): nothing judges the place, so compare it with the source. If you cannot start one, read the source again from the beginning, do the same yourself, and say that you checked your own work.',
    'Correct what the second look finds with family_save and update: true, and have it looked at again.',
    'Report: the key, the sizes as measured, the verdict, every unverified or assumed row in plain words, the parts in partsNotListed that you shaped yourself, how many rounds it took, and who did the second look. Give only numbers a tool returned. Never say verified for a row that was not.',
  ],
  grades: {
    A: 'Boxes, constant outlines, turned shapes and round tubes, joined or cut: a family can hold it exactly.',
    B: 'Free curves, carved or tapering forms, scans and meshes: a family can only hold a simpler shape. Its overall sizes can be right; the form is not the source\'s.',
    C: 'Only its look in plan matters: a plain box of the right size with a plan symbol of its own.',
  },
  sources: Object.fromEntries(Object.entries(SOURCES).map(([k, s]) => [k, s.means + (s.held ? ' A match passes.' : ' A match stays unverified.')])),
  tolerance: TOLERANCE + ' mm',
  verdicts: { pass: 'Every row was measured and holds.', fail: 'At least one row does not hold.', unverified: 'Nothing is off, but at least one row could not be confirmed. This is not a pass.' },
});
