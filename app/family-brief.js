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
 *   judge(checked, expect, placed, places) → { verdict, counts, rows, partsNotListed, next }     checked: family-agents.js checkRecipe's; placed: family-measure.js measurePlaced's
 *   halfRow(expect, places) → what is wrong with the first row that cannot be read, or null
 *   PLACES (the input schema of where it has to stand), procedure(), SOURCES, TOLERANCE, ROUNDS, EXPECT (the input schema of the list)
 */
import { measureSolid, r1 } from './family-measure.js';
import { CONNECTOR_DIRS } from './family-model.js';

export const TOLERANCE = 1;   // mm
export const ROUNDS = 3;      // corrections before the assistant stops and asks
const MESH_TOLERANCE = 2;     // mm: a round part's mesh is a polygon inside the true circle, about 1 mm short at furniture sizes
const CLEAR = 0.1;          // percent: an opening may hold this much and still be clear
const ROWS = 200;

/** Where a number comes from. held: somebody can be held to it, so a match is a pass. */
export const SOURCES = {
  stated: { held: true, means: 'The number itself was said by the person, or is written on a drawing or a data sheet.' },
  model: { held: true, means: 'Measured in a CAD or building model.' },
  derived: { held: true, means: 'Worked out from numbers that are stated or measured, such as the middle of a stated depth. Say how in the row (how).' },
  agreed: { held: true, means: 'You proposed the number itself and the person said yes to it.' },
  picture: { held: false, means: 'Judged from a photo or sketch without dimensions.', why: 'The recipe has this number, but it was judged from a picture, so nothing confirms it.' },
  assumed: { held: false, means: 'Nobody gave it; you chose it.', why: 'The recipe has this number, but it was assumed: the person has to confirm it.' },
};
const WHOLE = ['width', 'depth', 'height'], SIDES = { left: 0, front: 1, bottom: 2, right: 3, back: 4, top: 5 }, POINT = ['x', 'y', 'z', 'size'], WORDS = ['dir', 'system', 'flow'];
const DIMS = [...WHOLE, ...Object.keys(SIDES), ...POINT, 'filled', ...WORDS];
const HOW = { type: 'string', minLength: 1, maxLength: 200, description: 'For the source derived: how it was worked out, from which numbers.' };

export const EXPECT = {
  type: 'array', maxItems: 100, description: 'What the family has to be, from the source and not from the recipe: one row per measurement or part. Without it nothing can pass.',
  items: {
    type: 'object', additionalProperties: false, required: ['what', 'source'], properties: {
      what: { type: 'string', minLength: 1, maxLength: 120, description: 'What it is, in words, such as "seat height".' },
      source: { type: 'string', enum: Object.keys(SOURCES), description: 'Where the number comes from: stated, model, picture or assumed (see family_describe).' },
      dim: { type: 'string', enum: DIMS, description: 'What to measure: width, depth, height; a side\'s position (left, right along x; front, back along y; bottom, top along z); x, y, z, size, dir, system, flow of a connector; or filled: how many percent of the solid named in of hold material in the finished family (0 = a clear opening, 100 = solid). Leave out for what cannot be measured.' },
      value: { type: 'number', minimum: -1e7, maximum: 1e7, description: 'The expected millimetres (percent for filled), with dim.' },
      is: { type: 'string', minLength: 1, maxLength: 24, description: 'Instead of value for dir (such as +y, the back), system (such as san) and flow (in or out).' },
      how: HOW,
      of: { type: 'string', minLength: 1, maxLength: 24, description: 'The id of a solid (before cuts) or a connector. Default: the whole family.' },
      size: { type: 'string', minLength: 1, maxLength: 80, description: 'The size it holds for, by name. Default: every size.' },
    },
  },
};

export const PLACES = {
  type: 'array', maxItems: 50, description: 'With key: where each placed one has to stand, from the source and the walls, one row each. Without it nothing says they are in the right place.',
  items: {
    type: 'object', additionalProperties: false, required: ['what', 'source'], properties: {
      what: { type: 'string', minLength: 1, maxLength: 120, description: 'Which one it is, in words.' },
      source: { type: 'string', enum: Object.keys(SOURCES), description: 'Where the place comes from, as in expect.' }, how: HOW,
      size: { type: 'string', minLength: 1, maxLength: 80, description: 'Its size, by name.' }, level: { type: 'string', minLength: 1, maxLength: 255, description: 'Its level, by name.' },
      covers: { type: 'array', minItems: 4, maxItems: 4, items: { type: 'number', minimum: -1e7, maximum: 1e7 }, description: 'On a floor: the plan rectangle [x0, y0, x1, y1] it has to take up, in millimetres.' },
      rot: { type: 'number', minimum: -360, maximum: 360, description: 'On a floor: its turn; 0 = the front faces south (-y), 180 = north.' },
      wall: { type: 'string', minLength: 1, maxLength: 64, description: 'A door or window: the wall\'s GlobalId.' }, offset: { type: 'number', minimum: 0, maximum: 1e7, description: 'A door or window: millimetres from the wall\'s start to its near edge.' },
    },
  },
};
export function halfRow(expect = [], places = []) {
  const no = (e, why) => '"' + e.what + '" has ' + why + '.';
  for (const e of expect) {
    const word = WORDS.includes(e.dim);
    if (!e.dim && (e.value !== undefined || e.is !== undefined)) return no(e, 'a value without a dim');
    if (e.dim && (word ? e.is === undefined : e.value === undefined)) return no(e, 'a dim without a value' + (word ? ': give ' + e.dim + ' as a word in is' : ''));
    if (e.dim && (word ? e.value !== undefined : e.is !== undefined)) return no(e, 'both a number and a word; ' + e.dim + ' takes only ' + (word ? 'is' : 'value'));
    if (e.dim === 'filled' && !e.of) return no(e, 'filled without of: name the solid that is the opening');
    if (e.dim === 'dir' && !CONNECTOR_DIRS[e.is]) return no(e, 'the direction ' + e.is + '; use one of ' + Object.keys(CONNECTOR_DIRS).join(', '));
  }
  for (const e of places) if (!e.covers && !(e.wall && e.offset !== undefined)) return no(e, 'no place: give covers on a floor, or wall and offset for a door or window');
  for (const e of [...expect, ...places]) if (e.source === 'derived' && !e.how) return no(e, 'the source derived without how it was worked out');
  return null;
}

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
  const { ev, box, sp } = z;
  if (e.dim === 'filled' && !ev.connectors.some((c) => c.id === e.of)) { const f = sp.filled(e.of); if (f !== undefined && f !== null) return { mm: f }; }
  const link = e.of ? ev.connectors.find((c) => c.id === e.of) : null;
  if (link && WORDS.includes(e.dim)) return { word: e.dim === 'dir' ? Object.keys(CONNECTOR_DIRS).find((k) => CONNECTOR_DIRS[k].every((v, i) => v === link.dir[i])) : link[e.dim] };
  if (link) return POINT.includes(e.dim) ? { mm: e.dim === 'size' ? link.size : link.p[POINT.indexOf(e.dim)] } : { why: 'A connector has x, y, z and size (and dir, system, flow), not ' + e.dim + '.' };
  const b = e.of ? measureSolid(ev, e.of) : box;
  if (b === undefined) return { why: 'The family has no solid or connector "' + e.of + '". It has: ' + [...ev.solids.keys()].filter((k) => !k.includes('~')).concat(ev.connectors.map((c) => c.id)).slice(0, 30).join(', ') + '.' };
  if (b === null) return { why: '"' + e.of + '" is hidden at this size.' };
  if (POINT.includes(e.dim) || WORDS.includes(e.dim)) return { why: e.dim + ' is read from a connector (of). For a solid or the whole family use width, depth, height or a side.' };
  return { mm: e.dim in SIDES ? b[SIDES[e.dim]] : b[WHOLE.indexOf(e.dim) + 3] - b[WHOLE.indexOf(e.dim)] };
}

export function judge(c, expect = [], placed = [], places = []) {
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
  const cuts = (c.family?.booleans || []).filter((b) => b.op === 'difference'), perCut = c.evals.filter((z) => z.idle.length), buried = [...new Set(c.evals.flatMap((z) => z.buried))];
  if (perCut.length) for (const z of perCut) add('fail', 'Every cut takes something away', { size: z.name, why: z.idle.join(', ') + ': nothing is taken away.' });
  else if (cuts.length && c.evals.length) add('pass', 'Every cut takes something away');
  if (buried.length) add('unverified', 'No part is hidden inside another', { why: buried.join(', ') + ': almost wholly inside other parts. If one is meant as an opening, its cut is missing.' });
  const whole = (dim) => expect.some((e) => !e.of && e.dim === dim);
  if (c.family?.host === 'none' && !whole('bottom')) for (const z of c.evals) if (Math.abs(z.box[2]) > 0.5) add('unverified', 'It stands on the floor', { size: z.name, why: 'It starts ' + r1(Math.abs(z.box[2])) + ' mm ' + (z.box[2] > 0 ? 'above' : 'below') + ' the floor. If that is meant, put a row with dim "bottom" in the list.' });

  if (c.missing?.length) add('unverified', 'Its materials are in the project', { why: c.missing.map((m) => '"' + m + '"').slice(0, 10).join(', ') + ': not in the project, so the parts are drawn in the colour of their style.' });
  else if (c.missing) add('pass', 'Its materials are in the project');

  // the expected list
  for (const e of expect) {
    if (!e.dim) { add('unverified', e.what, { source: e.source, why: 'No tool measures this. Look at the drawn family, or ask the person to.' }); continue; }
    const at = c.evals.filter((z) => !e.size || z.name === e.size);
    if (!at.length) { add('fail', e.what, { source: e.source, expected: e.value ?? e.is, ...(e.size ? { size: e.size } : {}), why: e.size ? 'There is no size "' + e.size + '" that can be drawn. There is: ' + (c.evals.map((z) => z.name).slice(0, 20).join(', ') || 'none') + '.' : 'No size can be drawn.' }); continue; }
    for (const z of at) {
      const m = read(z, e), row = { size: z.name, source: e.source, ...(e.how ? { how: e.how } : {}), expected: e.value ?? e.is };
      if (m.why) { add('fail', e.what, { ...row, why: m.why }); continue; }
      if (m.word !== undefined) {
        const s = SOURCES[e.source];
        if (m.word !== e.is) add('fail', e.what, { ...row, measured: m.word, why: 'The connector\'s ' + e.dim + ' is ' + m.word + '.' });
        else add(s.held ? 'pass' : 'unverified', e.what, { ...row, measured: m.word, ...(s.held ? {} : { why: s.why }) });
        continue;
      }
      const off = m.mm - e.value, src = SOURCES[e.source];
      Object.assign(row, { measured: r1(m.mm), off: r1(off) });
      if (Math.abs(off) > (e.dim === 'filled' && e.value === 0 ? CLEAR : TOLERANCE) + 1e-6) add('fail', e.what, { ...row, why: e.dim === 'filled' ? r1(m.mm) + ' % of it holds material' + (e.value === 0 ? ': the opening is not clear.' : '.') : 'Off by more than ' + TOLERANCE + ' mm.' + unitHint(m.mm, e.value) });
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
  if (c.evals.length) for (const x of c.family.connectors || []) {
    const left = listed.has(x.id) ? WORDS.filter((k) => !expect.some((e) => e.of === x.id && e.dim === k)) : [];
    if (left.length) add('unverified', 'Connector ' + x.id + ': ' + left.join(', '), { why: 'Not in the expected list. It has: ' + left.map((k) => k + ' ' + x[k]).join(', ') + '.' });
  }
  const cutters = new Set(cuts.map((b) => b.b)), shut = [...cutters].filter((id) => expect.some((e) => e.of === id && e.dim) && !expect.some((e) => e.of === id && e.dim === 'filled'));
  if (c.evals.length && shut.length) add('unverified', 'Openings ' + shut.join(', '), { why: 'Measured as shapes only: nothing says they are clear in the finished family. Add a row with dim "filled" (0 = clear) for each.' });
  // what is in the model already: its mesh against the recipe
  for (const p of placed) {
    const row = { ...(p.size ? { size: p.size } : {}), guid: p.guid, ...(p.at ? { level: p.level, at: p.at, rot: p.rot, covers: p.covers } : p.wall ? { wall: p.wall, offset: p.offset } : {}), measured: p.mesh, expected: p.drawn };
    if (!p.mesh || !p.drawn) add('unverified', 'Shape as placed', { ...row, why: 'Its shape in the model could not be measured.' });
    else if (p.mesh.some((v, k) => Math.abs(v - p.drawn[k]) > MESH_TOLERANCE)) add('fail', 'Shape as placed', { ...row, why: 'Its shape in the model is not the one the family draws.' });
    else if (p.wrong?.filled || p.wrong?.open) add('fail', 'Shape as placed', { ...row, why: 'Its shape in the model has material where the family is open, or the other way round (' + (p.wrong.filled + p.wrong.open) + ' points differ), such as a cut that was not drawn.' });
    else if (p.lift !== null && Math.abs(p.lift) > TOLERANCE) add('unverified', 'Shape as placed', { ...row, why: 'It is ' + Math.abs(p.lift) + ' mm ' + (p.lift > 0 ? 'above' : 'below') + ' ' + (p.level || 'its level') + '. Right only if that is meant.' });
    else add('pass', 'Shape as placed', row);
  }

  // where they stand: each expected place against one that is there
  const free = new Set(placed);
  const gap = (p, e) => (p.covers && e.covers ? Math.max(...e.covers.map((v, k) => Math.abs(v - p.covers[k]))) : p.wall && p.wall === e.wall ? Math.abs(p.offset - e.offset) : Infinity);
  const wrongs = (p, e) => [gap(p, e) > TOLERANCE + 1e-6 && (p.covers ? 'it covers ' + p.covers.join(', ') : 'it is in the wall ' + p.wall + ' at ' + p.offset), e.size && e.size !== p.size && 'its size is ' + p.size, e.level && e.level !== p.level && 'it is on ' + p.level,
    e.rot !== undefined && p.rot !== null && Math.abs(((e.rot - p.rot) % 360 + 540) % 360 - 180) > 0.5 && 'it is turned ' + p.rot].filter(Boolean);
  const pairs = new Map();
  for (const e of places) { const p = [...free].find((q) => !wrongs(q, e).length); if (p) { pairs.set(e, p); free.delete(p); } }   // the ones that fit first, so a miss is compared with what is left
  for (const e of places) {
    const s = SOURCES[e.source], row = { source: e.source, ...(e.how ? { how: e.how } : {}), expected: e.covers || [e.wall, e.offset] };
    let p = pairs.get(e);
    if (p) {
      Object.assign(row, { guid: p.guid, measured: p.covers || [p.wall, p.offset] });
      if (!s.held) add('unverified', 'Place: ' + e.what, { ...row, why: s.why });
      else if (e.covers && e.rot === undefined) add('unverified', 'Place: ' + e.what, { ...row, why: 'It covers the right spot, but the row has no rot: nothing says it faces the right way. It is turned ' + p.rot + '.' });
      else add('pass', 'Place: ' + e.what, row);
      continue;
    }
    p = [...free].sort((a, b) => wrongs(a, e).length - wrongs(b, e).length || gap(a, e) - gap(b, e))[0];
    if (p) free.delete(p);
    add('fail', 'Place: ' + e.what, { ...row, ...(p ? { guid: p.guid } : {}), why: p ? 'None stands there. The nearest: ' + wrongs(p, e).join('; ') + '.' : 'None is left to stand there.' });
  }
  if (free.size) add('unverified', 'Where ' + free.size + ' placed ' + (free.size > 1 ? 'ones stand' : 'one stands'), { guids: [...free].map((p) => p.guid).slice(0, 50), why: 'Not in places: nothing says that is the right spot.' });

  if (c.more > 0) add('unverified', 'The other ' + c.more + ' placed ones', { why: 'Only the first ' + placed.length + ' were measured.' });

  const counts = { pass: 0, fail: 0, unverified: 0 };
  for (const r of rows) counts[r.result]++;
  const verdict = counts.fail ? 'fail' : counts.unverified ? 'unverified' : 'pass';
  rows.sort((a, b) => kinds[a.result] - kinds[b.result]);   // what needs attention first (the sort keeps the order within a kind)
  const own = (c.family?.solids || []).map((s) => s.id).filter((id) => !listed.has(id));
  const from = {}; for (const e of [...expect, ...places]) from[e.source] = (from[e.source] || 0) + 1;
  return { verdict, counts, sources: from, rows: rows.slice(0, ROWS), partsNotListed: own.slice(0, 50), ...(rows.length > ROWS ? { rowsLeftOut: rows.length - ROWS } : {}), next: NEXT[verdict] };
}
const NEXT = {
  fail: 'If you made the family: correct the recipe, not the expected list, and check again: that is one round. After ' + ROUNDS + ' rounds stop, and tell the person what is still off. If you only look at it: report each failed row.',
  unverified: 'Nothing is off, but this is not a pass. Tell the person each unverified row and why; ask for the numbers that are missing.',
  pass: 'Every row was measured and holds.',
};

/** The way of working, in the order to do it. family_describe gives it with the recipe format. */
export const procedure = () => ({
  steps: [
    'Look first. If a family in the model or a starter does the job, place it with family_insert, or add a size to it with family_save and update: true.',
    'Decide whether a family can hold it (see grades). When it is not grade A, tell the person what would be lost and ask before going on.',
    'Write the expected list before the recipe: every overall size at every size name, the parts that matter, every opening (dim filled, 0 = clear, of its cutting solid), and the connectors (place, size, dir, system, flow), each with its value and source. Take them from the person, the drawing or the model. Ask for an overall size nobody gave; choose small things yourself and mark them assumed. What the source says without a number ("on the right", "three drawers", "walnut") is a row without dim: do not turn it into a number and call that stated. When stated numbers settle it ("in the middle" of a stated depth), it is derived: say how. The same number keeps its source in every check; it changes only when the person has said something new.',
    'Write the recipe with the sizes as parameters and every part as expressions of them. For a material or colour the source names, look in materials: if one fits, give its id. If none does, leave material out, choose the style with the nearest colour (see style in the format), and tell the person that it is only that colour until they add the material (Draw, Material library).',
    'Call family_check with the recipe and the expected list. Correct what fails. One correction and its check is a round, and there are at most ' + ROUNDS + ', the second look below included; then stop and tell the person what is still off. Never change an expected value to make a row pass. If a row says something its source does not, correct the row and tell the person which one and why.',
    'Save it with family_save, and place it with family_insert if the person asked for that. Then call family_check with the key, the list and places: the plan rectangle and turn each one has to have, worked out from the source and walls_list, not copied from the answer of family_insert.',
    'Have it looked at a second time by someone who did not make it: a new assistant with only the Read permission, given the family\'s key and the source, not your recipe, your list or your reasons. It writes its own expected list from the source and calls family_check with the key, and places, which reads what was saved and measures what is placed. For of it needs the ids of solids: it reads them with family_describe and the key after its list is written. If you cannot start one, read the source again from the beginning, do the same yourself, and say that you checked your own work.',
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
