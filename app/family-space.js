/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file — no words here. */
/**
 * family-space.js — where an evaluated family has material and where it is open. No DOM, no mesh: each solid is asked whether a point lies in it, and the
 * family's cuts and joins are followed, so a hole that was left out or misses its part is seen (boxes alone cannot see it: family-measure.js).
 *
 *   space(ev) → {
 *     full(p)          is there material at this point of the finished family
 *     filled(id)       0…100: how much of one solid's own shape (every copy) has material in the finished family: 0 = an opening, 100 = solid; null hidden, undefined none
 *     idleCuts()       ids of the cuts that take nothing away
 *     clashes()        [[a, b, mm³]]: finished parts that share space (more than a touch), by the ids of their first solids
 *     buried()         ids of parts that lie almost wholly inside other parts: most often a cutting shape whose cut was forgotten
 *     probes()         [{ p, full }]: points well inside material and well inside what cuts opened, to hold a mesh against
 *   }
 * Points are taken on a fixed grid, so the same family always gets the same answer.
 */
import { planeTo3 } from './family-model.js';
import { solidBox } from './family-measure.js';

const TOUCH = 1;        // mm: parts that share less than this across are taken as touching
const LEAST = 1000;     // mm³ of shared space worth telling
const DEEP = 3;         // mm: how far a probe keeps from every surface (a round part's mesh is a polygon inside the true circle)
const CLASHES = 20;
const BURIED = 0.8;     // the share of a part inside others from which it is asked about

const meet = (a, b) => { const o = [0, 1, 2].map((k) => Math.max(a[k], b[k])).concat([3, 4, 5].map((k) => Math.min(a[k], b[k]))); return [0, 1, 2].every((k) => o[k + 3] > o[k]) ? o : null; };
const across = (b) => Math.min(b[3] - b[0], b[4] - b[1], b[5] - b[2]);
const within = (b, p) => p[0] >= b[0] && p[0] <= b[3] && p[1] >= b[1] && p[1] <= b[4] && p[2] >= b[2] && p[2] <= b[5];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** n³ points through a box, each axis a little off the middle of its steps so none falls on a centre line or a shared face. */
function* grid(b, n) {
  const at = (k, i) => b[k] + (b[k + 3] - b[k]) * (i + [0.4871, 0.5123, 0.4937][k]) / n;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) yield [at(0, i), at(1, j), at(2, k)];
}
/** In an outline with arcs: inside the straight outline, turned over by each arc's segment (the disk on the arc's side of its chord). */
function inOutline(pts) {
  const arcs = [];
  pts.forEach((a, i) => {
    if (!a[2]) return;
    const b = pts[(i + 1) % pts.length], dx = b[0] - a[0], dy = b[1] - a[1], k = 1 / (2 * Math.tan(2 * Math.atan(a[2])));
    const cx = (a[0] + b[0]) / 2 - dy * k, cy = (a[1] + b[1]) / 2 + dx * k;
    arcs.push({ a, dx, dy, cx, cy, r2: (a[0] - cx) ** 2 + (a[1] - cy) ** 2, side: Math.sign(a[2]) });
  });
  return (u, v) => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const p = pts[i], q = pts[j]; if ((p[1] > v) !== (q[1] > v) && u < (q[0] - p[0]) * (v - p[1]) / (q[1] - p[1]) + p[0]) inside = !inside; }
    for (const s of arcs) if ((s.dx * (v - s.a[1]) - s.dy * (u - s.a[0])) * s.side < 0 && (u - s.cx) ** 2 + (v - s.cy) ** 2 < s.r2) inside = !inside;   // a bulge above 0 lies right of its chord
    return inside;
  };
}
/** One evaluated solid → (point) → is it inside. */
function inSolid(s) {
  if (s.op === 'box') return () => true;   // its box is all of it
  if (s.op === 'sweep') {
    const rods = s.path.slice(1).map((q, i) => { const p = s.path[i], d = sub(q, p), L = Math.hypot(...d) || 1; return { p, d: d.map((x) => x / L), L }; });
    return (x) => rods.some(({ p, d, L }) => { const a = sub(x, p), h = dot(a, d); return h > 0 && h < L && dot(a, a) - h * h < s.radius * s.radius; });
  }
  const O = planeTo3(s.plane, 0, 0, 0), U = sub(planeTo3(s.plane, 0, 1, 0), O), V = sub(planeTo3(s.plane, 0, 0, 1), O), N = sub(planeTo3(s.plane, 1, 0, 0), O), hit = inOutline(s.profile);
  if (s.op === 'extrude') return (x) => { const n = dot(x, N); return n > s.at && n < s.at + s.depth && hit(dot(x, U), dot(x, V)); };
  // revolve: the point turned back into the profile's plane, on the side of the axis the profile is on
  const [u0, v0, u1, v1] = s.axis, L = Math.hypot(u1 - u0, v1 - v0) || 1, du = (u1 - u0) / L, dv = (v1 - v0) / L;
  let far = 0;
  for (const q of s.profile) { const m = -dv * (q[0] - u0) + du * (q[1] - v0); if (Math.abs(m) > Math.abs(far)) far = m; }
  const k = far < 0 ? -1 : 1, eu = -dv * k, ev = du * k;   // out from the axis, in the plane
  const A = planeTo3(s.plane, s.at, u0, v0), D = [0, 1, 2].map((i) => U[i] * du + V[i] * dv), E = [0, 1, 2].map((i) => U[i] * eu + V[i] * ev);
  const F = [D[1] * E[2] - D[2] * E[1], D[2] * E[0] - D[0] * E[2], D[0] * E[1] - D[1] * E[0]], end = s.angle * Math.PI / 180;
  return (x) => {
    const a = sub(x, A), h = dot(a, D), e = dot(a, E), f = dot(a, F), r = Math.hypot(e, f), th = (Math.atan2(f, e) + 2 * Math.PI) % (2 * Math.PI);
    return th <= end && hit(u0 + h * du + r * eu, v0 + h * dv + r * ev);
  };
}

export function space(ev) {
  const shapes = new Map();
  const shape = (id) => { if (!shapes.has(id)) { const s = ev.solids.get(id), hit = inSolid(s), box = solidBox(s); shapes.set(id, { box, has: (p) => within(box, p) && hit(p) }); } return shapes.get(id); };
  const boxes = new Map();
  const boxOf = (n) => {
    if (n.kind === 'solid') return shape(n.id).box;
    if (!boxes.has(n)) { const a = boxOf(n.a); boxes.set(n, n.op === 'union' ? boxOf(n.b).map((v, k) => (k < 3 ? Math.min(v, a[k]) : Math.max(v, a[k]))) : a); }
    return boxes.get(n);
  };
  const has = (n, p) => (n.kind === 'solid' ? shape(n.id).has(p) : n.op === 'union' ? has(n.a, p) || has(n.b, p) : has(n.a, p) && !has(n.b, p));
  const full = (p) => ev.roots.some((n) => within(boxOf(n), p) && has(n, p));
  const cuts = [];
  const walk = (n) => { if (n.kind !== 'bool') return; if (n.op === 'difference') cuts.push(n); walk(n.a); walk(n.b); };
  ev.roots.forEach(walk);
  const first = (n) => (n.kind === 'solid' ? n.id : first(n.a));
  const base = (id) => id.replace(/~\d+$/, ''), nest = (id) => (id.includes('/') ? id.slice(0, id.indexOf('/')) : null);
  /** Points of the box that lie in both, on a finer grid when a coarse one finds none. */
  const shared = (box, A, B) => { for (const n of [12, 36]) { const ps = []; for (const p of grid(box, n)) if (A(p) && B(p)) ps.push(p); if (ps.length) return { ps, each: (box[3] - box[0]) * (box[4] - box[1]) * (box[5] - box[2]) / n ** 3 }; } return null; };
  const taken = cuts.map((n) => { const box = meet(boxOf(n.a), boxOf(n.b)); return { n, box, hit: box ? shared(box, (p) => has(n.a, p), (p) => has(n.b, p)) : null }; });

  return {
    full,
    filled(id) {
      const ids = ev.instances?.get(id) || (ev.solids.has(id) ? [id] : null);
      if (!ids) return undefined;
      let all = 0, on = 0;
      for (const x of ids) if (ev.solids.get(x).visible) { const s = shape(x); for (const p of grid(s.box, ids.length > 8 ? 12 : 24)) if (s.has(p)) { all++; if (full(p)) on++; } }
      if (!all) return null;
      if (on) return on / all * 100;
      // nothing met: a thin sheet can lie between the points, so each solid's own part of the opening is looked into
      let mm3 = 0, whole = 0;
      for (const x of ids) if (ev.solids.get(x).visible) {
        const s = shape(x), size = (b) => (b[3] - b[0]) * (b[4] - b[1]) * (b[5] - b[2]);
        whole += size(s.box);
        for (const [y, o] of ev.solids) { const box = o.visible && !ids.includes(y) ? meet(s.box, shape(y).box) : null; if (box) for (const p of grid(box, 8)) if (s.has(p) && full(p)) mm3 += size(box) / 512; }
      }
      return mm3 / whole * 100;
    },
    idleCuts: () => [...new Set(taken.filter((c) => !c.hit).map((c) => c.n.id))],
    clashes() {
      const out = [], R = ev.roots;
      for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length && out.length < CLASHES; j++) {
        const a = first(R[i]), b = first(R[j]);
        if (base(a) === base(b) || (nest(a) && nest(a) === nest(b))) continue;   // copies of one part, and a family inside this one, are not this recipe's business
        const box = meet(boxOf(R[i]), boxOf(R[j]));
        if (!box || across(box) <= TOUCH) continue;
        let n = 0;
        for (const p of grid(box, 14)) if (has(R[i], p) && has(R[j], p)) n++;
        const mm3 = n * (box[3] - box[0]) * (box[4] - box[1]) * (box[5] - box[2]) / 14 ** 3;
        if (mm3 >= LEAST && !out.some((x) => x[0] === base(a) && x[1] === base(b))) out.push([base(a), base(b), Math.round(mm3)]);
      }
      return out;
    },
    buried() {
      const out = new Set();
      for (const n of ev.roots) {
        const id = first(n), near = ev.roots.filter((m) => m !== n && base(first(m)) !== base(id) && !(nest(id) && nest(id) === nest(first(m))) && meet(boxOf(m), boxOf(n)));
        if (!near.length) continue;
        let all = 0, on = 0;
        for (const p of grid(boxOf(n), 14)) if (has(n, p)) { all++; if (near.some((m) => within(boxOf(m), p) && has(m, p))) on++; }
        if (all && on / all >= BURIED) out.add(base(id));
      }
      return [...out];
    },
    probes() {
      const out = [];
      const deep = (p, want) => [0, 1, 2].every((k) => [-DEEP, DEEP].every((d) => { const q = p.slice(); q[k] += d; return full(q) === want; }));
      const pick = (ps, want, most) => { const fit = ps.filter((p) => full(p) === want && deep(p, want)); for (let i = 0; i < Math.min(most, fit.length); i++) out.push({ p: fit[Math.floor(i * fit.length / Math.min(most, fit.length))], full: want }); };
      for (const n of ev.roots.slice(0, 60)) pick([...grid(boxOf(n), 10)].filter((p) => has(n, p)), true, 3);
      for (const c of taken) if (c.hit) pick(c.hit.ps, false, 4);
      return out;
    },
  };
}
