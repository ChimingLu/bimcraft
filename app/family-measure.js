/* SPDX-License-Identifier: Apache-2.0 */
/**
 * family-measure.js — how big a family really is, in millimetres: from its evaluated recipe, and from the meshes of what is placed in the model
 * (two ways that share no arithmetic, so one checks the other). No DOM.
 *
 *   r1(mm)                    to 0.1 mm, never −0
 *   measure(ev)               → [x0, y0, z0, x1, y1, z1] | null   an evaluated family's box: what a cut takes away or a hidden solid does not count
 *   measureSolid(ev, id)      → the box of one solid (all copies of a repeated one) before cuts | null (hidden) | undefined (no such solid)
 *   sizeOf(box)               → [width, depth, height] | null
 *   measurePlaced(ed, w, fam) → [{ guid, size, level, lift, at, rot, drawn, mesh }]   every placed element (up to PLACED_MAX): its size as the recipe draws it and
 *                             as its mesh has it, both along the element's own axes; lift = how far it is off its level; at = [x, y] and rot: where its origin
 *                             stands in the level's plan (all four null in a wall)
 *   standing(w, guids, box)   → [{ guid, x, y, z, rot, covers }]   where furniture and fixtures stand, read back from the model: their origin in the level's plan,
 *                             and the plan rectangle [x0, y0, x1, y1] a family of this box (measure) covers there
 */
import { evaluateFamily, evalCtx, arcPoints, planeTo3 } from './family-model.js';
import { readFamilyElements } from './family-ops.js';
import { snapshotModel } from './model-ops.js';
import { productTriangles, val } from './ifc-util.js';

export const PLACED_MAX = 50;
export const r1 = (v) => Math.round(v * 10) / 10 + 0;   // + 0: never −0

const grow = (b, p) => { for (let i = 0; i < 3; i++) { if (p[i] < b[i]) b[i] = p[i]; if (p[i] > b[i + 3]) b[i + 3] = p[i]; } };
const join = (a, b) => { if (!a) return b; if (!b) return a; const o = a.slice(); grow(o, b.slice(0, 3)); grow(o, b.slice(3)); return o; };

/** A profile's points with its arcs: chords, and the arc's own outermost points so a round end measures its true size. */
function outline(pts) {
  const out = [];
  pts.forEach((a, i) => {
    out.push([a[0], a[1]]);
    if (!a[2]) return;
    const b = pts[(i + 1) % pts.length], th = 4 * Math.atan(a[2]), dx = b[0] - a[0], dy = b[1] - a[1], k = 1 / (2 * Math.tan(th / 2));
    out.push(...arcPoints(a, b, a[2]));
    const cx = (a[0] + b[0]) / 2 - dy * k, cy = (a[1] + b[1]) / 2 + dx * k, r = Math.hypot(a[0] - cx, a[1] - cy), a0 = Math.atan2(a[1] - cy, a[0] - cx);
    for (let q = 0; q < 4; q++) { const at = q * Math.PI / 2, turn = (((at - a0) * Math.sign(th)) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI); if (turn < Math.abs(th)) out.push([cx + r * Math.cos(at), cy + r * Math.sin(at)]); }
  });
  return out;
}
function solidBox(s) {
  if (s.op === 'box') return s.box.slice();
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  if (s.op === 'sweep') {   // a rod per straight piece: it reaches its radius across itself, and stops flat at its ends
    for (let i = 1; i < s.path.length; i++) {
      const p = s.path[i - 1], q = s.path[i], d = [0, 1, 2].map((k) => q[k] - p[k]), L = Math.hypot(...d) || 1, e = d.map((x) => s.radius * Math.sqrt(Math.max(0, 1 - (x / L) ** 2)));
      for (const v of [p, q]) { grow(b, v.map((x, k) => x - e[k])); grow(b, v.map((x, k) => x + e[k])); }
    }
    return b;
  }
  const pts = outline(s.profile);
  if (s.op === 'extrude') { for (const [u, v] of pts) { grow(b, planeTo3(s.plane, s.at, u, v)); grow(b, planeTo3(s.plane, s.at + s.depth, u, v)); } return b; }
  // revolve: each point's circle about the axis, from its start to the angle, at its ends and where it turns back on each axis
  const A = planeTo3(s.plane, s.at, s.axis[0], s.axis[1]), B = planeTo3(s.plane, s.at, s.axis[2], s.axis[3]), L = Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]) || 1, d = [0, 1, 2].map((k) => (B[k] - A[k]) / L), end = s.angle * Math.PI / 180;
  for (const [u, v] of pts) {
    const p = planeTo3(s.plane, s.at, u, v), a = p.map((x, k) => x - A[k]), h = a[0] * d[0] + a[1] * d[1] + a[2] * d[2], c = A.map((x, k) => x + h * d[k]);
    const e = a.map((x, k) => x - h * d[k]), f = [d[1] * e[2] - d[2] * e[1], d[2] * e[0] - d[0] * e[2], d[0] * e[1] - d[1] * e[0]];
    const at = (th) => c.map((x, k) => x + e[k] * Math.cos(th) + f[k] * Math.sin(th));
    grow(b, at(0)); grow(b, at(end));
    for (let k = 0; k < 3; k++) for (const half of [0, Math.PI]) { const th = ((Math.atan2(f[k], e[k]) + half) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI); if (th < end) grow(b, at(th)); }
  }
  return b;
}
export function measure(ev) {
  const of = (n) => (n.kind === 'solid' ? solidBox(ev.solids.get(n.id)) : n.op === 'union' ? join(of(n.a), of(n.b)) : of(n.a));
  return ev.roots.reduce((b, n) => join(b, of(n)), null);
}
/** An angle as 0 up to 360. */
const turn = (deg) => (r1(deg) % 360 + 360) % 360;
export function standing(w, guids, box) {
  const want = new Set(guids);
  return readFamilyElements(w).filter((e) => want.has(e.guid)).map((e) => {
    const a = e.rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), ps = [[0, 1], [3, 1], [3, 4], [0, 4]].map(([i, j]) => [e.x + box[i] * c - box[j] * s, e.y + box[i] * s + box[j] * c]);
    return { guid: e.guid, x: r1(e.x), y: r1(e.y), z: r1(e.z), rot: turn(e.rot), covers: [Math.min, Math.max].flatMap((f) => [0, 1].map((k) => r1(f(...ps.map((p) => p[k]))))) };
  });
}
export const sizeOf = (b) => (b ? [r1(b[3] - b[0]), r1(b[4] - b[1]), r1(b[5] - b[2])] : null);
/** One solid's box, every copy of a repeated one; null when it is hidden, undefined when the family has none by that id. */
export function measureSolid(ev, id) {
  const ids = ev.instances?.get(id) || (ev.solids.has(id) ? [id] : null);
  if (!ids) return undefined;
  return ids.map((k) => ev.solids.get(k)).filter((s) => s.visible).reduce((b, s) => join(b, solidBox(s)), null);
}

/** A placed element's width, depth and height from its own mesh: its triangles turned back to the element's axes (only the turn counts, so a model
 *  shifted to its origin measures the same). */
function meshSize(ed, id) {
  const { api, mid } = ed, lp = api.GetLine(mid, id, false)?.ObjectPlacement?.value;
  if (!lp) return null;
  const M = api.GetWorldTransformMatrix(mid, lp), { positions: pos } = productTriangles(api, mid, id, 1);   // 1: millimetres
  if (!pos.length) return null;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = pos[i] * M[k * 4] + pos[i + 1] * M[k * 4 + 1] + pos[i + 2] * M[k * 4 + 2]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
  return hi.map((v, k) => r1(v - lo[k]));
}
export function measurePlaced(ed, w, fam) {
  const at = (values, extra) => { const ev = evaluateFamily(fam, values, evalCtx(w, extra)); return ev.ok ? measure(ev) : null; };
  if (fam.host === 'wall') {
    const snap = snapshotModel(ed);
    return snap.openings.filter((o) => o.family === fam.key).slice(0, PLACED_MAX).map((o) => {
      const wall = snap.walls.find((x) => x.id === o.wall);
      return { guid: o.guid, size: o.sizeName, level: null, lift: null, at: null, rot: null, drawn: sizeOf(at({ ...o.values, ...o.instance }, { wallThickness: wall?.t, face: o.face === 'right' ? -1 : 1 })), mesh: meshSize(ed, o.id) };
    });
  }
  return readFamilyElements(w).filter((e) => e.family === fam.key).slice(0, PLACED_MAX).map((e) => {
    const box = at({ ...e.values, ...e.instance });
    return { guid: e.guid, size: e.size, level: e.storey ? String(val(w.api.GetLine(w.mid, e.storey, false)?.Name) ?? '') : null, lift: r1(e.z), at: [r1(e.x), r1(e.y)], rot: turn(e.rot), drawn: sizeOf(box), mesh: meshSize(ed, e.id) };
  });
}
