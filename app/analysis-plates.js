/* SPDX-License-Identifier: Apache-2.0 */
/**
 * analysis-plates.js — joins the concrete slabs and walls of a building model to its frame (analysis-bim.js reads them, frame/plate-bim.js
 * meshes them). No DOM. In a model a slab stops at a wall's face, a wall at the slab's underside and a beam hangs below both; plates act
 * together only where they share nodes. So everything is brought onto one set of lines, square to the building:
 *
 *   - the direction is the one most of the walls and slab edges run in; a slab or wall at another angle is left out and listed;
 *   - in plan the frame stays where it is: the axes of its columns and beams are lines. A wall's centre line goes onto a line when the
 *     thinner of the two lies inside the thicker (half a thickness and 25 mm); wall ends and slab edges go onto the line of the wall,
 *     beam or column they stop at. What is near no line makes its own;
 *   - in height a floor is one plane: that of most of its beams, else of its columns' tops, else the slab's own middle. The slabs, the
 *     beams of another depth, and the wall and column ends at that floor go onto it (the vertical offsets are left out, as is usual);
 *   - the faces of the columns are lines too, and the lines are cut into parts no longer than the plate size: 500 mm, up to 1500 mm when the
 *     building is too large for that (PLATE_SIZES); one too large even then is analysed without its slabs and walls, and it is said.
 *
 * All plates lie on this one grid, so neighbours share whole edges. A beam or column on it is cut at each grid node (`soft`: it stays one
 * span for its deflection and its unbraced length; `hard`: a floor crosses a column there, which holds it).
 *
 * What holds what: a slab is in the analysis when a beam, or a column or wall from below, carries it; with none of these it lies on the
 * ground (or on something not read) and is left out. A wall that nothing carries stands on the ground: its feet are held like the columns'.
 * A wall on something that was left out is left out too, and so is a group of plates that could move freely (rank of what holds it).
 *
 *   plateLayout({ elements, ends, slabs, walls, fix, supports: [p], beamEnds, fc }) → null (no plates) | {
 *     ends      the members' ends, moved in height where needed       shift(p) → where a point of the members went
 *     nodes     [{ id, p }]    plates [{ id, nodes, t, material, from }]    material     the plates, model mm
 *     soft, hard  points on the members' axes where they are cut      feet: Set(node id) held at the ground
 *     onSlab(p) → true when a column's foot there stands on a slab    left: [{ id, why }]    size    counts { … for the notes } }
 *   why: 'plate-ground' | 'plate-skew' | 'plate-loose' | 'plate-shape' | 'too-many' | the mesher's own codes
 */
import { addPlates } from './frame/plate-bim.js';

export const PLATE_SIZES = [500, 750, 1000, 1500];   // mm: the longest side of a plate. Beam moments and shears stay within about 5 % of a 200 mm mesh; 2000 mm is 12 % off
export const PLATE_NODES = 2000;               // the finest size with no more nodes than this is taken (about 5 s to solve)
export const PLATE_NODES_MAX = 3000;           // more than this at the coarsest size: no plates, and it is said
export const OPENING_MIN = 300;                // mm: an opening smaller than this both ways is not modelled
const NODE = 15, LINE = 10, NEAR = 25, JAMB = 50, REACH_Z = 100, FACE = 100;

const span = (a, b, lo, hi, gap = 50) => a <= hi + gap && b >= lo - gap;
const inPoly = (x, y, L) => { let c = false; for (let i = 0, j = L.length - 1; i < L.length; j = i++) { const a = L[i], b = L[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
const toSeg = (x, y, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], q = dx * dx + dy * dy, t = q > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / q)) : 0; return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy); };
const near = (x, y, L, m) => inPoly(x, y, L) || L.some((a, i) => toSeg(x, y, a, L[(i + 1) % L.length]) <= m);
const along = (a, b, step = 500) => { const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step)); return Array.from({ length: n + 1 }, (_, k) => [a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); };
const area = (L) => Math.abs(L.reduce((s, q, i) => { const n = L[(i + 1) % L.length]; return s + q[0] * n[1] - n[0] * q[1]; }, 0) / 2);

/** The direction (radians, −45°…45°) most of the walls and slab edges run in. */
export function mainDirection(slabs, walls) {
  const dirs = [];
  const put = (a, b, w) => { const L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 100) return; let t = Math.atan2(b[1] - a[1], b[0] - a[0]); t -= Math.round(t / (Math.PI / 2)) * (Math.PI / 2); dirs.push({ t, L, w: L * w }); };
  for (const w of walls) put(w.from, w.to, 2);
  for (const s of slabs) s.outline.forEach((q, i) => put(q, s.outline[(i + 1) % s.outline.length], 1));
  let best = null;
  const off = (a, b) => { const d = Math.abs(a - b); return Math.min(d, Math.PI / 2 - d); };
  for (const d of dirs) { const mine = dirs.filter((e) => off(d.t, e.t) < 0.0035), sum = mine.reduce((s, e) => s + e.w, 0); if (!best || sum > best.sum * (1 + 1e-9)) best = { sum, t: mine.reduce((p, e) => (e.L > p.L ? e : p)).t }; }
  return best && Math.abs(best.t) > 1e-9 ? best.t : 0;
}

/** An outline with every edge along x or y → its edges [{ along: 0 | 1, v, lo, hi }] in order, or null. */
function squareEdges(loop) {
  const P = loop.filter((q, i) => { const n = loop[(i + 1) % loop.length]; return Math.hypot(n[0] - q[0], n[1] - q[1]) > 5; });
  const edges = [];
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length], dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]);
    if (Math.min(dx, dy) > Math.max(2, 0.002 * Math.max(dx, dy))) return null;
    const k = dx > dy ? 0 : 1, e = { along: k, v: (a[1 - k] + b[1 - k]) / 2, lo: Math.min(a[k], b[k]), hi: Math.max(a[k], b[k]) };
    const p = edges[edges.length - 1];
    if (p && p.along === k) { if (Math.abs(p.v - e.v) > 5) return null; p.lo = Math.min(p.lo, e.lo); p.hi = Math.max(p.hi, e.hi); } else edges.push(e);
  }
  if (edges.length > 1 && edges[0].along === edges[edges.length - 1].along) { const e = edges.pop(); edges[0].lo = Math.min(edges[0].lo, e.lo); edges[0].hi = Math.max(edges[0].hi, e.hi); }
  return edges.length >= 4 && edges.length % 2 === 0 ? edges : null;
}

/** Lines across one axis: each { v, items: [{ h, lo, hi }] }: h = half the width of what lies on it, between lo and hi along it. */
function lineSet() {
  const L = [];
  const reach = (l, lo, hi) => l.items.reduce((m, it) => (span(lo, hi, it.lo, it.hi) ? Math.max(m, it.h) : m), -1);
  return {
    list: L,
    /** The line for v; `own` = the half width of what is placed (a wall), `free` = how near any line will do. */
    at(v, { lo = -Infinity, hi = Infinity, own = -1, free = NEAR, touch = true, item = null } = {}) {
      let best = null;
      for (const l of L) {
        const d = Math.abs(l.v - v), h = touch ? reach(l, lo, hi) : -1;
        if (d <= free || (h >= 0 && d <= Math.max(h, own) + NEAR)) if (!best || d < best.d) best = { l, d };
      }
      const l = best ? best.l : { v, items: [] };
      if (!best) L.push(l);
      if (item) l.items.push(item);
      return l.v;
    },
  };
}
const cutLines = (vs, size) => { const s = [...new Set(vs)].sort((a, b) => a - b), out = s.slice(0, 1); for (let i = 1; i < s.length; i++) { const n = Math.max(1, Math.ceil((s[i] - s[i - 1]) / size - 1e-9)); for (let j = 1; j < n; j++) out.push(s[i - 1] + (s[i] - s[i - 1]) * j / n); out.push(s[i]); } return out; };

/** The rank of what holds a rigid body: rows = [direction, point | null (a rotation)]. 6 = it cannot move. */
export function heldRank(rows) {
  const pts = rows.filter((r) => r[1]).map((r) => r[1]);
  if (!pts.length) return 0;
  const c = [0, 1, 2].map((k) => pts.reduce((s, p) => s + p[k], 0) / pts.length), size = Math.max(1000, ...pts.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2])));
  const A = Array.from({ length: 6 }, () => new Float64Array(6));
  for (const [d, p] of rows) {
    const r = p ? p.map((x, k) => (x - c[k]) / size) : null;
    const v = p ? [...d, r[1] * d[2] - r[2] * d[1], r[2] * d[0] - r[0] * d[2], r[0] * d[1] - r[1] * d[0]] : [0, 0, 0, ...d];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) A[i][j] += v[i] * v[j];
  }
  let rank = 0;
  const used = new Set(), top = Math.max(...A.map((r, i) => r[i]));
  for (let s = 0; s < 6; s++) {
    let p = -1;
    for (let i = 0; i < 6; i++) if (!used.has(i) && (p < 0 || A[i][i] > A[p][p])) p = i;
    if (!(A[p][p] > 1e-6 * top)) break;
    used.add(p); rank++;
    for (let i = 0; i < 6; i++) if (!used.has(i)) { const f = A[i][p] / A[p][p]; for (let j = 0; j < 6; j++) A[i][j] -= f * A[p][j]; }
  }
  return rank;
}

export function plateLayout(input) {
  const left = [];
  let slabs = input.slabs.slice(), walls = input.walls.slice();
  if (!slabs.length && !walls.length) return null;
  const O = (walls[0]?.from || slabs[0].outline[0]).slice(0, 2), th = mainDirection(slabs, walls), C = Math.cos(th), S = Math.sin(th);
  const toL = (p) => { const x = p[0] - O[0], y = p[1] - O[1]; return [C * x + S * y, -S * x + C * y, p[2] ?? 0]; };
  const toW = (p) => [O[0] + C * p[0] - S * p[1], O[1] + S * p[0] + C * p[1], p[2]];
  const M = input.elements.map((el, k) => member(el, input.ends[k], toL));
  const drop = (list, why) => { for (const x of list) left.push({ id: x.id, why }); const gone = new Set(list); slabs = slabs.filter((s) => !gone.has(s)); walls = walls.filter((w) => !gone.has(w)); };

  // what is at another angle than the building
  slabs = slabs.map((s) => ({ ...s, src: s, loop: s.outline.map((q) => toL(q).slice(0, 2)), gaps: (s.holes || []).map((h) => h.map((q) => toL(q).slice(0, 2))) }));
  walls = walls.map((w) => { const a = toL(w.from), b = toL(w.to), k = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? 0 : 1, L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return { ...w, src: w, along: k, v: (a[1 - k] + b[1 - k]) / 2, lo: Math.min(a[k], b[k]), hi: Math.max(a[k], b[k]), flip: b[k] < a[k], skew: Math.abs(b[1 - k] - a[1 - k]) > Math.max(2, 0.002 * L), wide: Math.max(w.reach || 0, w.t / 2), pts: along(a, b) }; });
  const lost = [];   // left out, but still there: nothing may be held up in the air where it was
  { const sk = [...slabs.filter((s) => !(s.edges = squareEdges(s.loop))), ...walls.filter((w) => w.skew)]; lost.push(...sk); drop(sk, 'plate-skew'); }
  const allSlabs = [...slabs, ...lost.filter((x) => x.loop)], allWalls = [...walls, ...lost.filter((x) => x.pts)];

  // what carries a slab: a beam in it, or a column or wall that comes from below
  const zone = (s) => s.t / 2 + REACH_Z;
  const wallOver = (w, s) => w.pts.some((q) => near(q[0], q[1], s.loop, w.wide + 50));
  const contact = (s) => {
    const c = { beams: [], tops: [], feet: [], below: false };
    for (const m of M) {
      if (m.kind === 'beam') { if (Math.abs(m.a[2] - s.z) <= m.hz + s.t / 2 + NEAR && m.pts.filter((q) => near(q[0], q[1], s.loop, m.hp + NEAR)).length >= 2) c.beams.push(m); continue; }
      if (m.kind !== 'column' || !near(m.a[0], m.a[1], s.loop, Math.max(m.hx, m.hy) + NEAR)) continue;
      if (Math.abs(m.z1 - s.z) <= zone(s) || Math.abs(m[m.head][2] - s.z) <= zone(s)) { c.tops.push(m); c.below = true; }
      else if (Math.abs(m.z0 - s.z) <= zone(s) || Math.abs(m[m.foot][2] - s.z) <= zone(s)) c.feet.push(m);
      else if (m.z0 < s.z && m.z1 > s.z) c.below = true;
    }
    if (allWalls.some((w) => w.z0 < s.z - zone(s) && w.z1 >= s.z - zone(s) && wallOver(w, s))) c.below = true;
    return c;
  };
  for (const s of allSlabs) s.on = contact(s);
  const ground = slabs.filter((s) => !s.on.below && !s.on.beams.length);
  drop(ground, 'plate-ground');

  for (let pass = 0; ; pass++) {
    if (!slabs.length && !walls.length) return { left, none: true };
    const r = arrange();
    if (!r.bad.length) return r.out;
    for (const [x, why] of r.bad) { lost.push(x); drop([x], why); }
    if (pass > slabs.length + walls.length + 50) return { left: [...left, ...[...slabs, ...walls].map((x) => ({ id: x.id, why: 'plate-loose' }))], none: true };
  }

  function arrange() {
    const bad = [];
    // 1. the floors' planes, the largest slab first
    const planes = [];
    for (const s of [...slabs].sort((p, q) => area(q.loop) - area(p.loop))) {
      let P = planes.find((p) => p.slabs.some((o) => o.on.beams.some((b) => s.on.beams.includes(b)))) || planes.find((p) => Math.abs(p.zs - s.z) <= (p.t + s.t) / 2);
      if (!P) { P = { zs: s.z, t: s.t, slabs: [] }; planes.push(P); }
      P.slabs.push(s); s.plane = P;
    }
    for (const P of planes) {
      const beams = [...new Set(P.slabs.flatMap((s) => s.on.beams))], tops = [...new Set(P.slabs.flatMap((s) => s.on.tops))];
      const vote = new Map(), put = (z, w) => { const k = [...vote.keys()].find((q) => Math.abs(q - z) <= LINE); vote.set(k ?? z, (vote.get(k ?? z) || 0) + w); };
      if (beams.length) beams.forEach((b) => put(b.a[2], b.L)); else tops.forEach((c) => put(c[c.head][2], 1));
      P.z = vote.size ? [...vote].reduce((p, q) => (q[1] > p[1] ? q : p))[0] : P.zs;
      P.beams = beams;
    }
    for (const P of planes) { const same = planes.find((q) => q !== P && Math.abs(q.z - P.z) <= NEAR); if (same) P.z = same.z; }

    // 2. the members' heights: beams and column ends of a floor onto its plane, and whatever ended on them with them
    const E = M.map((m) => ({ a: [...m.a], b: [...m.b] })), moves = [];
    const movedBeams = new Set();
    M.forEach((m, k) => {
      const P = planes.filter((p) => p.beams.includes(m)).sort((p, q) => Math.abs(p.z - m.a[2]) - Math.abs(q.z - m.a[2]))[0];
      if (!P) return;
      m.plane = P;
      if (Math.abs(P.z - m.a[2]) < 1e-6 && Math.abs(P.z - m.b[2]) < 1e-6) return;
      moves.push({ a: m.a, b: m.b, z: P.z }); movedBeams.add(k); E[k].a[2] = P.z; E[k].b[2] = P.z;
    });
    const onto = (p) => { for (const v of moves) if (Math.abs(p[2] - (v.a[2] + v.b[2]) / 2) <= LINE + Math.abs(v.a[2] - v.b[2]) && toSeg(p[0], p[1], v.a, v.b) <= LINE) return [p[0], p[1], v.z]; return p; };
    M.forEach((m, k) => { if (movedBeams.has(k)) return; E[k].a = onto(E[k].a); E[k].b = onto(E[k].b); });
    M.forEach((m, k) => {
      if (m.kind !== 'column') return;
      for (const s of slabs) {
        const top = s.on.tops.includes(m), foot = s.on.feet.includes(m);
        if (!top && !foot) continue;
        const e = top ? m.head : m.foot, o = top ? m.foot : m.head, old = m[e];
        if (Math.abs(E[k][e][2] - s.plane.z) < 1e-6 || Math.abs(E[k][o][2] - s.plane.z) < 200) continue;
        moves.push({ a: old, b: old, z: s.plane.z }); E[k][e] = [old[0], old[1], s.plane.z];
      }
    });

    // 3. lines in plan: the frame's axes first (they stay), then walls, their ends and the slabs' edges
    const X = lineSet(), Y = lineSet(), Z = lineSet(), axis = [X, Y];
    for (const P of planes) Z.at(P.z, { touch: false, free: 1e-6 });
    const wallNear = (w, x, y, m) => toSeg(x, y, w.along ? [w.v, w.lo] : [w.lo, w.v], w.along ? [w.v, w.hi] : [w.hi, w.v]) <= m;
    const used = new Set();
    M.forEach((m, k) => {
      if (m.kind === 'column') { if (slabs.some((s) => s.on.tops.includes(m) || s.on.feet.includes(m) || (m.z0 < s.z && m.z1 > s.z && near(m.a[0], m.a[1], s.loop, Math.max(m.hx, m.hy) + NEAR))) || walls.some((w) => w.z0 < m.z1 - 1 && w.z1 > m.z0 + 1 && wallNear(w, m.a[0], m.a[1], Math.max(m.hx, m.hy) + w.wide + NEAR))) used.add(k); }
      else if (m.kind === 'beam' && (m.plane || walls.some((w) => m.a[2] > w.z0 - m.hz - NEAR && m.a[2] < w.z1 + m.hz + NEAR && m.pts.some((q) => wallNear(w, q[0], q[1], w.wide + m.hp + 150))))) used.add(k);
    });
    const frameLine = (set, v, item) => set.at(v, { touch: false, free: LINE, item });
    for (const k of used) { const m = M[k]; if (m.kind === 'column') { const [x, y] = E[k].a; frameLine(X, x, { h: m.hx, lo: y - m.hy, hi: y + m.hy }); frameLine(Y, y, { h: m.hy, lo: x - m.hx, hi: x + m.hx }); } }
    for (const k of used) { const m = M[k]; if (m.kind === 'beam' && m.along >= 0) frameLine(axis[1 - m.along], (E[k].a[1 - m.along] + E[k].b[1 - m.along]) / 2, { h: m.hp, lo: Math.min(m.a[m.along], m.b[m.along]), hi: Math.max(m.a[m.along], m.b[m.along]) }); }
    const W = [...walls].sort((p, q) => (q.hi - q.lo) - (p.hi - p.lo));
    for (const w of W) w.at = axis[1 - w.along].at(w.v, { lo: w.lo, hi: w.hi, own: w.wide, item: { h: w.wide, lo: w.lo, hi: w.hi } });
    for (const w of W) { const set = axis[w.along], q = { lo: w.v - w.wide, hi: w.v + w.wide }; w.u0 = set.at(w.lo, q); w.u1 = set.at(w.hi, q); }

    // 4. heights: a wall's ends onto the floor or the beam they stop at; beams that end at a wall are carried onto it
    for (const w of W) {
      const stops = [];
      for (const s of slabs) if (Math.abs(w.z0 - s.z) <= zone(s) || Math.abs(w.z1 - s.z) <= zone(s) || (w.z0 < s.z && w.z1 > s.z)) if (wallOver(w, s)) stops.push([s.z, zone(s), s.plane.z]);
      for (const k of used) { const m = M[k]; if (m.kind === 'beam' && m.pts.some((q) => wallNear(w, q[0], q[1], w.wide + m.hp + NEAR))) stops.push([m.a[2], m.hz + NEAR, (E[k].a[2] + E[k].b[2]) / 2]); }
      const end = (z) => { const c = stops.filter((q) => Math.abs(z - q[0]) <= q[1]).sort((p, q) => Math.abs(z - p[2]) - Math.abs(z - q[2]))[0]; return c ? c[2] : z; };
      w.a0 = Z.at(end(w.z0), { touch: false }); w.a1 = Z.at(end(w.z1), { touch: false });
      if (Math.abs(w.u1 - w.u0) < 50 || w.a1 - w.a0 < 50) bad.push([w, 'plate-shape']);
    }
    if (bad.length) return { bad };
    const met = (p, k) => M.some((m, j) => j !== k && segNear(p, E[j].a, E[j].b, LINE));
    for (const k of used) {
      const m = M[k];
      if (m.kind !== 'beam') continue;
      for (const [e, o] of [['a', 'b'], ['b', 'a']]) {
        const p = E[k][e];
        if (met(p, k)) continue;
        const d = [p[0] - E[k][o][0], p[1] - E[k][o][1]], L = Math.hypot(...d);
        let best = null;
        for (const w of walls) {
          const c = 1 - w.along;
          if (p[2] < w.a0 - 1 || p[2] > w.a1 + 1 || Math.abs(d[c]) < 0.2 * L) continue;
          const s = (w.at - p[c]) / d[c] * L, q = [p[0] + d[0] / L * s, p[1] + d[1] / L * s];
          if (Math.abs(s) > w.wide + 150 || s < -0.5 * L || q[w.along] < Math.min(w.u0, w.u1) - w.wide || q[w.along] > Math.max(w.u0, w.u1) + w.wide) continue;
          if (!best || Math.abs(s) < Math.abs(best.s)) best = { s, q };
        }
        if (best) { moves.push({ a: [...p], b: [...p], z: p[2], to: [...best.q, p[2]] }); E[k][e] = [...best.q, p[2]]; }
      }
    }
    // every end and joint of the frame that lies in a slab or a wall is a crossing of lines
    const inWall = (p) => walls.some((w) => Math.abs(p[1 - w.along] - w.at) <= LINE && p[w.along] >= w.u0 - LINE && p[w.along] <= w.u1 + LINE && p[2] >= w.a0 - LINE && p[2] <= w.a1 + LINE);
    const inSlab = (p) => slabs.some((s) => Math.abs(p[2] - s.plane.z) <= LINE && near(p[0], p[1], s.loop, NEAR + 1));
    const corner = (p) => { X.at(p[0], { touch: false, free: LINE }); Y.at(p[1], { touch: false, free: LINE }); };
    M.forEach((m, k) => { for (const p of [E[k].a, E[k].b]) { const w = inWall(p); if (w) Z.at(p[2], { touch: false, free: LINE }); if (w || inSlab(p)) corner(p); } });

    // 5. slab edges, then openings
    for (const s of slabs) {
      const ring = (edges) => { const v = edges.map((e) => axis[1 - e.along].at(e.v, { lo: e.lo, hi: e.hi })); return edges.map((e, i) => { const p = (i + edges.length - 1) % edges.length; return e.along ? [v[i], v[p]] : [v[p], v[i]]; }); };
      s.ring = ring(s.edges);
      s.rings = [];
      for (const g of s.gaps) {
        const bx = box(g);
        if (bx[1] - bx[0] < OPENING_MIN && bx[3] - bx[2] < OPENING_MIN) continue;
        const h = ring(squareEdges(g) || squareEdges([[bx[0], bx[2]], [bx[1], bx[2]], [bx[1], bx[3]], [bx[0], bx[3]]]));
        if (area(h) > 1) s.rings.push(h);
      }
      if (!(area(s.ring) > 1e4)) bad.push([s, 'plate-shape']);
    }
    if (bad.length) return { bad };
    for (const w of walls) {
      const d = w.flip ? (u) => w.hi - u : (u) => w.lo + u;
      w.open = (w.openings || []).filter((o) => o.u1 - o.u0 >= OPENING_MIN || o.v1 - o.v0 >= OPENING_MIN).map((o) => {
        const u = [d(o.u0), d(o.u1)].sort((p, q) => p - q).map((q) => clamp(axis[w.along].at(clamp(q, w.u0, w.u1), { touch: false, free: JAMB }), w.u0, w.u1));
        const v = [o.v0, o.v1].map((q) => clamp(Z.at(clamp(w.z0 + q, w.a0, w.a1), { touch: false, free: JAMB }), w.a0, w.a1));
        return { u0: u[0], u1: u[1], v0: v[0], v1: v[1] };
      }).filter((o) => o.u1 > o.u0 && o.v1 > o.v0);
    }

    // 6. lines at the faces of the columns: what lies over a column goes straight down it, and only that (without them a beam's end shear comes out low)
    const face = (set, v) => { if (!set.list.some((l) => Math.abs(l.v - v) < FACE)) set.list.push({ v, items: [] }); };
    for (const k of used) { const m = M[k], [x, y] = E[k].a; if (m.kind === 'column' && slabs.some((s) => near(x, y, s.loop, Math.max(m.hx, m.hy) + NEAR))) { face(X, x - m.hx); face(X, x + m.hx); face(Y, y - m.hy); face(Y, y + m.hy); } }

    // 7. the mesh, at the finest size that is not too many nodes
    let raw = null, made = null, size = 0;
    for (size of PLATE_SIZES) {
      const G = [X, Y, Z].map((q) => cutLines(q.list.map((l) => l.v), size)), within = (list, lo, hi) => list.filter((v) => v >= lo && v <= hi);
      raw = { nodes: [], materials: [] };
      made = addPlates(raw, {
        slabs: slabs.map((s) => { const b = box(s.ring); return { id: s.id, ref: s.ref, outline: s.ring, holes: s.rings, z: s.plane.z, t: s.t, points: [...within(G[0], b[0], b[1]).map((x) => [x, b[2]]), ...within(G[1], b[2], b[3]).map((y) => [b[0], y])] }; }),
        walls: walls.map((w) => { const at = (u) => (w.along ? [w.at, u] : [u, w.at]); return { id: w.id, ref: w.ref, from: at(w.u0), to: at(w.u1), z0: w.a0, z1: w.a1, t: w.t, openings: w.open.map((o) => ({ u0: o.u0 - w.u0, u1: o.u1 - w.u0, v0: o.v0 - w.a0, v1: o.v1 - w.a0 })), points: [...within(G[w.along], w.u0, w.u1).map((u) => [u - w.u0, 0]), ...within(G[2], w.a0, w.a1).map((z) => [0, z - w.a0])] }; }),
      }, { fc: input.fc, size: 1e9 });
      if (raw.nodes.length <= PLATE_NODES) break;
    }
    if (made.skipped.length) { const by = new Map([...slabs.map((s) => ['slab-' + s.id, s]), ...walls.map((w) => ['wall-' + w.id, w])]); for (const x of made.skipped) if (by.has(x.id)) bad.push([by.get(x.id), x.why]); if (bad.length) return { bad }; }
    if (raw.nodes.length > PLATE_NODES_MAX) return { bad: [], out: { left: [...left, ...[...slabs, ...walls].map((x) => ({ id: x.id, why: 'too-many' }))], none: true } };

    // 8. each node onto the frame: an end of a member, else a point on its axis
    const cut = [], mine = raw.nodes.map(() => []);   // the members at each node: [k, 'a' | 'b' | null]
    const ends = new Map();   // node → the member end that lies there (each end takes its nearest node only)
    for (const e of E) for (const q of [e.a, e.b]) {
      let best = null;
      raw.nodes.forEach((nd, i) => { const d = Math.hypot(q[0] - nd.x, q[1] - nd.y, q[2] - nd.z); if (d <= NODE && (!best || d < best.d)) best = { i, d, q }; });
      if (best && !(ends.get(best.i)?.d <= best.d)) ends.set(best.i, best);
    }
    const N = raw.nodes.map((nd, i) => {
      const end = ends.get(i);
      let p = end ? [...end.q] : [nd.x, nd.y, nd.z];
      for (let k = 0; k < M.length; k++) {
        const { a, b } = E[k], s = segNear(p, a, b, end ? LINE : NODE);
        if (!s) continue;
        const e = s.s * s.L <= LINE ? 'a' : (1 - s.s) * s.L <= LINE ? 'b' : null;
        mine[i].push([k, e]);
        if (!end && !mine[i].slice(0, -1).length) p = [0, 1, 2].map((c) => a[c] + (b[c] - a[c]) * s.s);
        if (!e) cut.push({ i, k });
      }
      return p;
    });
    const idx = new Map(raw.nodes.map((nd, i) => [nd.id, i])), of = new Map();   // element → its nodes
    for (const p of raw.plates) { const id = p.id.replace(/\.p\d+$/, ''); if (!of.has(id)) of.set(id, new Set()); for (const q of p.nodes) of.get(id).add(idx.get(q)); }
    const nodesOf = (x) => of.get((x.loop ? 'slab-' : 'wall-') + x.id) || new Set();

    // 9. what stands on what
    const low = (w) => [...nodesOf(w)].filter((i) => Math.abs(raw.nodes[i].z - w.a0) < 1);
    const slabNodes = new Set(slabs.filter((s) => s.on.below).flatMap((s) => [...nodesOf(s)])), anySlab = new Set(slabs.flatMap((s) => [...nodesOf(s)]));
    const above = new Set();   // nodes that a wall comes up to from below
    for (const w of walls) for (const i of nodesOf(w)) if (raw.nodes[i].z > w.a0 + 1) above.add(i);
    const feet = new Set();
    let onGround = 0;
    for (const w of walls) {
      const f = low(w), held = f.some((i) => anySlab.has(i) || above.has(i) || mine[i].some(([k]) => M[k].kind === 'beam' || Math.min(E[k].a[2], E[k].b[2]) < w.a0 - LINE));
      if (held) continue;
      const over = lost.some((x) => (x.loop ? Math.abs(w.z0 - x.z) <= zone(x) && x.on && (x.on.below || x.on.beams.length > 0) && wallOver(w, x) : x.z0 < w.z0 - 200 && Math.abs(x.z1 - w.z0) <= 400 && w.pts.some((q) => x.pts.some((r) => Math.hypot(q[0] - r[0], q[1] - r[1]) <= 300 + x.wide))));
      if (over) bad.push([w, 'plate-loose']); else { onGround++; f.forEach((i) => feet.add(i)); }
    }
    if (bad.length) return { bad };

    // 10. a group of plates that could move freely is left out: it would stop the whole analysis
    const nE = slabs.length + walls.length, all = [...slabs, ...walls], up = Array.from({ length: nE + M.length }, (_, i) => i);
    const root = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; }, join = (i, j) => { up[root(i)] = root(j); };
    const standing = (k) => M[k].type === 'column' && !raw.nodes.some((nd, i) => slabNodes.has(i) && mine[i].some(([q, e]) => q === k && e === (E[k].a[2] <= E[k].b[2] ? 'a' : 'b')));
    for (let k = 0; k < M.length; k++) for (let j = 0; j < M.length; j++) if (k !== j && (segNear(E[k].a, E[j].a, E[j].b, LINE) || segNear(E[k].b, E[j].a, E[j].b, LINE))) join(nE + k, nE + j);
    const own = (input.supports || []).map(toL), grounded = new Set(); M.forEach((m, k) => { if (standing(k) || own.some((q) => segNear(q, E[k].a, E[k].b, LINE))) grounded.add(root(nE + k)); });
    const firm = M.map((m, k) => grounded.has(root(nE + k))), owner = raw.nodes.map(() => []);
    all.forEach((x, q) => { for (const i of nodesOf(x)) owner[i].push(q); });
    owner.forEach((list, i) => { list.forEach((q) => join(q, list[0])); if (list.length) for (const [k] of mine[i]) if (!firm[k]) join(nE + k, list[0]); });
    const rows = new Map(), unit = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    owner.forEach((list, i) => {
      if (!list.length) return;
      const r = root(list[0]), put = (d, p) => { if (!rows.has(r)) rows.set(r, []); rows.get(r).push([d, p]); };
      if (feet.has(i)) unit.forEach((d, c) => { if (input.fix[c]) put(d, N[i]); if (input.fix[3 + c]) put(d, null); });
      for (const [k, e] of mine[i]) {
        if (!firm[k]) continue;
        unit.forEach((d) => put(d, N[i]));
        const pin = e && (M[k].type === 'brace' || (M[k].type === 'beam' && input.beamEnds === 'pinned'));
        if (!pin) unit.forEach((d) => put(d, null)); else { const v = [0, 1, 2].map((c) => (E[k].b[c] - E[k].a[c]) / (M[k].L || 1)); put(v, null); }
      }
    });
    all.forEach((x, q) => { if (heldRank(rows.get(root(q)) || []) < 6) bad.push([x, 'plate-loose']); });
    if (bad.length) return { bad };

    const hard = [], soft = [];
    for (const { i, k } of cut) (M[k].kind === 'column' && anySlab.has(i) ? hard : soft).push(toW(N[i]));
    const standsOn = [...slabNodes].map((i) => toW(N[i]));
    return { bad, out: {
      left, size, soft, hard, feet: new Set([...feet].map((i) => raw.nodes[i].id)),
      ends: E.map((e, k) => (same(e.a, M[k].a) && same(e.b, M[k].b) ? input.ends[k] : [toW(e.a), toW(e.b)])),
      shift: (p) => {
        let q = toL(p), hit = false;
        for (const v of moves) if (v.to ? Math.hypot(q[0] - v.a[0], q[1] - v.a[1], q[2] - v.a[2]) <= LINE : Math.abs(q[2] - (v.a[2] + v.b[2]) / 2) <= LINE + Math.abs(v.a[2] - v.b[2]) && toSeg(q[0], q[1], v.a, v.b) <= LINE) { q = v.to || [q[0], q[1], v.z]; hit = true; }
        return hit ? toW(q) : p;
      },
      onSlab: (p) => standsOn.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) <= NODE),
      nodes: raw.nodes.map((nd, i) => ({ id: nd.id, p: toW(N[i]) })), plates: raw.plates, material: raw.materials[0],
      counts: { slabs: slabs.length, walls: walls.length, standing: onGround, moved: movedBeams.size,
        skewBeams: M.filter((m) => m.plane && m.along < 0).length },
    } };
  }
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const same = (p, q) => p.every((v, i) => Math.abs(v - q[i]) < 1e-9);
const box = (L) => [Math.min(...L.map((q) => q[0])), Math.max(...L.map((q) => q[0])), Math.min(...L.map((q) => q[1])), Math.max(...L.map((q) => q[1]))];
/** { s: 0…1, L } when p lies within m of the segment a–b, else null. */
function segNear(p, a, b, m) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], q = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const s = q > 0 ? clamp(((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / q, 0, 1) : 0;
  return Math.hypot(p[0] - a[0] - s * d[0], p[1] - a[1] - s * d[1], p[2] - a[2] - s * d[2]) <= m ? { s, L: Math.sqrt(q) } : null;
}
/** A member on the building's own axes: kind column (upright), beam (level; along 0 = x, 1 = y, −1 = at an angle) or other. */
function member(el, [p, q], toL) {
  const a0 = toL(p), b0 = toL(q), up = a0[2] <= b0[2], d = [b0[0] - a0[0], b0[1] - a0[1], b0[2] - a0[2]], L = Math.hypot(...d), flat = Math.hypot(d[0], d[1]);
  const o = toL([0, 0, 0]), dir = (v) => { const w = toL([v[0], v[1], 0]); return [w[0] - o[0], w[1] - o[1], v[2]]; };
  const [du, dv] = el.box || [el.size, el.size], U = dir(el.U), V = dir(el.V);
  const half = (n) => (Math.abs(U[0] * n[0] + U[1] * n[1] + U[2] * n[2]) * du + Math.abs(V[0] * n[0] + V[1] * n[1] + V[2] * n[2]) * dv) / 2;
  const kind = flat <= 0.002 * L ? 'column' : Math.abs(d[2]) <= Math.max(2, 0.002 * L) ? 'beam' : 'other';
  // a member keeps its own order of ends; `foot` and `head` say which is which for a column
  const m = { type: el.type, kind, a: a0, b: b0, L, z0: Math.min(el.a[2], el.b[2]), z1: Math.max(el.a[2], el.b[2]), pts: [], plane: null };
  if (kind === 'column') { m.foot = up ? 'a' : 'b'; m.head = up ? 'b' : 'a'; m.hx = half([1, 0, 0]); m.hy = half([0, 1, 0]); }
  if (kind === 'beam') { m.along = Math.abs(d[1]) <= Math.max(5, 0.002 * L) ? 0 : Math.abs(d[0]) <= Math.max(5, 0.002 * L) ? 1 : -1; m.hz = half([0, 0, 1]); m.hp = half([-d[1] / flat, d[0] / flat, 0]); m.pts = along(a0, b0); }
  return m;
}
