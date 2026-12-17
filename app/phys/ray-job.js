/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file: a developer error */
/**
 * ray-job.js — pool job: which directions each point sees (compute/pool.js runs it; the scene is shared once as 'phys.*').
 *
 *   visible({ pts, nrm, dirs, first, count }, ctx) → Uint8Array     `count` points from `first`; one bit per direction, ⌈dirs/8⌉ bytes a point,
 *       set when the direction is in front of the point's surface (nrm · d > 0; nrm all zero = every direction) and nothing stands in the way
 *   traceVisible(view, args, cancelled, progress)                   the same on the calling thread, with a compute/bvh-scene.js scene
 */
import { sceneView, sceneOccluded } from '../compute/bvh-scene.js';

let cached = null, key = null;

export function traceVisible(view, { pts, nrm, dirs, first = 0, count = pts.length / 3 - first }, cancelled = () => false, progress = () => {}) {
  const D = dirs.length / 3, bytes = Math.ceil(D / 8), out = new Uint8Array(bytes * count), o = [0, 0, 0], d = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    if ((i & 31) === 0) { if (cancelled()) break; progress(i / count); }
    const p = (first + i) * 3, nx = nrm[p], ny = nrm[p + 1], nz = nrm[p + 2], free = nx === 0 && ny === 0 && nz === 0;
    o[0] = pts[p]; o[1] = pts[p + 1]; o[2] = pts[p + 2];
    for (let k = 0; k < D; k++) {
      d[0] = dirs[k * 3]; d[1] = dirs[k * 3 + 1]; d[2] = dirs[k * 3 + 2];
      if (!free && nx * d[0] + ny * d[1] + nz * d[2] <= 1e-4) continue;
      if (!sceneOccluded(view, o, d, 1e6)) out[i * bytes + (k >> 3)] |= 1 << (k & 7);
    }
  }
  return out;
}

export function visible(args, ctx) {
  const nodes = ctx.shared['phys.nodes'];
  if (!nodes) throw new Error('phys: no scene shared');
  if (key !== nodes) { cached = sceneView({ nodes, tris: ctx.shared['phys.tris'], inst: ctx.shared['phys.inst'], meta: ctx.shared['phys.meta'] }); key = nodes; }
  return traceVisible(cached, args, ctx.cancelled, (f) => ctx.progress(f));
}
