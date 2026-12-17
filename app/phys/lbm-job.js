/* SPDX-License-Identifier: Apache-2.0 */
/**
 * lbm-job.js — one wind direction on the processor, as a job of the page's worker pool (compute/pool.js).
 *   windRun({ nx, ny, nz, solid, inflow, nuz, z0, warm, count }, ctx) → Float32Array [ux, uy, uz, speed, rho] × cells, the means over the last `count` steps;
 *       stops early when the job is cancelled
 */
import { createLbm } from './lbm3d.js';

export async function windRun({ nx, ny, nz, solid, inflow, nuz, z0, warm, count }, ctx) {
  const s = createLbm({ nx, ny, nz, solid, inflow, nuz, z0 }), all = warm + count, PART = 10;
  for (let n = 0; n < all; n += PART) {
    if (n >= warm && n < warm + PART) s.startMean();
    s.step(PART);
    ctx?.progress?.(n / all);
    if (n % 50 === 0) await new Promise((r) => setTimeout(r, 0));   // lets a cancel message in
    if (ctx?.cancelled?.()) return null;
  }
  return s.mean();
}
