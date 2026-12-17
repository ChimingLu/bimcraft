/* SPDX-License-Identifier: Apache-2.0 */
/**
 * rays.js — the ray tests of every analysis: points against directions, in the page's worker pool or on this thread. DOM-free.
 *
 *   createRays(scene, { pool, keep }) → rays          scene = scene.js gatherScene; keep(item) = what casts shadows
 *   await rays.visible({ pts, nrm }, dirs, { signal, onProgress }) → bits     pts in the scene's metres (Float64Array), dirs a flat list of unit vectors
 *   bit(bits, dirCount, point, dir) → bool
 * Points are moved LIFT off their surface along the normal.
 */
import { sceneBuffers } from '../compute/bvh-scene.js';
import { bvhOf } from './scene.js';
import { traceVisible } from './ray-job.js';

const CHUNK_RAYS = 60000;
export const LIFT = 0.02;
export const bit = (bits, D, i, k) => (bits[i * Math.ceil(D / 8) + (k >> 3)] >> (k & 7)) & 1;

export function createRays(scene, { pool = null, keep } = {}) {
  const { bvh, origin, triangles } = bvhOf(scene, { keep });
  let shared = null;
  const share = () => (shared ||= (async () => {
    const b = sceneBuffers(bvh);
    for (const k of ['nodes', 'tris', 'inst', 'meta']) if (b[k]) await pool.share('phys.' + k, b[k]); else await pool.unshare('phys.' + k);
  })());
  return {
    triangles, origin,
    async visible({ pts, nrm }, dirs, { signal = null, onProgress = () => {} } = {}) {
      const n = pts.length / 3, D = dirs.length / 3, bytes = Math.ceil(D / 8), out = new Uint8Array(bytes * n);
      if (!n || !D) return out;
      const P = new Float32Array(n * 3), N = Float32Array.from(nrm), dir = Float32Array.from(dirs);
      for (let i = 0; i < n * 3; i++) P[i] = pts[i] - origin[i % 3] + N[i] * LIFT;
      const per = Math.max(8, Math.ceil(CHUNK_RAYS / D)), jobs = [];
      for (let first = 0; first < n; first += per) jobs.push({ first, count: Math.min(per, n - first) });
      let done = 0;
      const put = (j, bits) => { out.set(bits, j.first * bytes); onProgress(++done / jobs.length); };
      if (pool) {
        await share();
        const kind = new URL('./ray-job.js', import.meta.url).href;
        await Promise.all(jobs.map((j) => pool.run(kind, 'visible', { pts: P.slice(j.first * 3, (j.first + j.count) * 3), nrm: N.slice(j.first * 3, (j.first + j.count) * 3), dirs: dir, first: 0, count: j.count }, { signal, priority: 5 }).then((b) => put(j, b))));
      } else for (const j of jobs) {
        if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
        put(j, traceVisible(bvh, { pts: P, nrm: N, dirs: dir, ...j }));
        await new Promise((r) => setTimeout(r, 0));
      }
      return out;
    },
  };
}
