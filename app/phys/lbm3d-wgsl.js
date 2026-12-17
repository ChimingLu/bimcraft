/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file — shader source and error codes. */
/**
 * lbm3d-wgsl.js — lbm3d.js's scheme on the graphics card (WebGPU). The numbers match the processor's to rounding.
 *
 *   await gpuSolver({ adapter, maxCells }) → solver(job, { signal, onProgress }) → mean field, or null without WebGPU.   job = lbm-job.js windRun's arguments
 *   solver.maxCells    what fits one buffer of this card (19 floats a cell, two copies)      solver.dispose()
 *   bytesFor(cells)    graphics memory a run takes
 * Work is sent in short batches that grow or shrink to about 60 ms, so the page stays live and no dispatch runs into the system's watchdog.
 */
import { C, W, OPP, MIRROR_Y, MIRROR_Z, CS, dragOf } from './lbm3d.js';
import { gpuAdapter } from '../render/pt-gpu.js';

const BATCH_MS = 60;
export const bytesFor = (n) => n * (19 * 8 + 4 + 20);
const f32 = (x) => { const s = String(x); return /[.e]/.test(s) ? s.replace(/e\+/, 'e') : s + '.0'; };

const SHADER = `
struct P { nx: u32, ny: u32, nz: u32, mean: u32, cd: f32, smag: f32, rho0: f32, pad: f32 };
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> f: array<f32>;
@group(0) @binding(2) var<storage, read_write> g: array<f32>;
@group(0) @binding(3) var<storage, read> solid: array<u32>;
@group(0) @binding(4) var<storage, read> lev: array<vec2f>;
@group(0) @binding(5) var<storage, read_write> sum: array<f32>;
const CV = array<vec3i, 19>(${C.map((c) => `vec3i(${c.join(',')})`).join(',')});
const WV = array<f32, 19>(${W.map(f32).join(',')});
const OP = array<u32, 19>(${OPP.map((x) => x + 'u').join(',')});
const MY = array<u32, 19>(${MIRROR_Y.map((x) => x + 'u').join(',')});
const MZ = array<u32, 19>(${MIRROR_Z.map((x) => x + 'u').join(',')});
fn eq(q: u32, r: f32, u: vec3f) -> f32 { let cu = 3.0 * dot(vec3f(CV[q]), u); return WV[q] * r * (1.0 + cu + 0.5 * cu * cu - 1.5 * dot(u, u)); }
fn keep(c: u32, r: f32, u: vec3f) { if (p.mean == 1u) { let k = c * 5u; sum[k] += u.x; sum[k + 1u] += u.y; sum[k + 2u] += u.z; sum[k + 3u] += length(u); sum[k + 4u] += r - 1.0; } }
@compute @workgroup_size(32, 1, 1)
fn step(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= p.nx) { return; }
  let N = p.nx * p.ny * p.nz; let c = id.x + p.nx * (id.y + p.ny * id.z);
  if (solid[c] == 1u) { return; }
  let l = lev[id.z];
  if (id.x == 0u || id.x == p.nx - 1u) {
    var s = c + 1u; if (id.x != 0u) { s = c - 1u; }
    var r = p.rho0; var u = vec3f(l.x, 0.0, 0.0);
    if (solid[s] == 0u) {
      var m = 0.0; var v = vec3f(0.0);
      for (var q = 0u; q < 19u; q++) { let x = f[q * N + s]; m += x; v += x * vec3f(CV[q]); }
      if (id.x == 0u) { r = m; } else { u = v / m; u.x = max(0.0, u.x); }
    }
    for (var q = 0u; q < 19u; q++) { g[q * N + c] = eq(q, r, u); }
    keep(c, r, u);
    return;
  }
  var F: array<f32, 19>;
  var r = 0.0; var m = vec3f(0.0); var d = vec3f(0.0); var o = vec3f(0.0);
  let here = vec3i(id); let ny = i32(p.ny); let nz = i32(p.nz);
  for (var q = 0u; q < 19u; q++) {
    let e = CV[q]; var a = here - e; var qq = q;
    if (a.y < 0 || a.y >= ny) { qq = MY[qq]; a.y = here.y; }
    if (a.z < 0 || a.z >= nz) { qq = MZ[qq]; a.z = here.z; }
    let s = u32(a.x) + p.nx * (u32(a.y) + p.ny * u32(a.z));
    var x: f32;
    if (solid[s] == 1u) { x = f[OP[q] * N + c]; } else { x = f[qq * N + s]; }
    let v = vec3f(e);
    r += x; m += x * v; d += x * v * v; o += x * vec3f(v.x * v.y, v.x * v.z, v.y * v.z);
  }
  let u = m / r;
  d = d - r * u * u - vec3f(r / 3.0); o = o - r * vec3f(u.x * u.y, u.x * u.z, u.y * u.z);
  let P2 = sqrt(dot(d, d) + 2.0 * dot(o, o));
  let tau = 0.5 * (l.y + sqrt(l.y * l.y + p.smag * P2 / r)); let k = 1.0 - 1.0 / tau;
  let tr = (d.x + d.y + d.z) / 3.0; let uu = 1.5 * dot(u, u);
  var force = vec3f(0.0);
  if (id.z == 0u) { let h = vec3f(u.xy, 0.0); force = -p.cd * r * length(h) * h; }
  for (var q = 0u; q < 19u; q++) {
    let v = vec3f(CV[q]); let cu = 3.0 * dot(v, u);
    let pi = dot(v * v, d) + 2.0 * (v.x * v.y * o.x + v.x * v.z * o.y + v.y * v.z * o.z) - tr;
    g[q * N + c] = WV[q] * (r * (1.0 + cu + 0.5 * cu * cu - uu) + k * 4.5 * pi + 3.0 * dot(v, force));
  }
  keep(c, r, u);
}`;

export async function gpuSolver({ adapter = null, maxCells = Infinity } = {}) {
  adapter ||= await gpuAdapter();
  if (!adapter) return null;
  const room = Math.min(adapter.limits.maxStorageBufferBindingSize, adapter.limits.maxBufferSize), fit = Math.min(maxCells, Math.floor(room / 76));
  let device;
  try { device = await adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize: room, maxBufferSize: adapter.limits.maxBufferSize } }); } catch { return null; }
  let lost = false;
  device.lost.then(() => { lost = true; });
  device.pushErrorScope('validation');
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code: SHADER }), entryPoint: 'step' } }).catch(() => null);
  if (await device.popErrorScope() || !pipeline) { device.destroy(); return null; }

  async function solver({ nx, ny, nz, solid, inflow, nuz, z0, warm, count }, { signal = null, onProgress = () => {} } = {}) {
    const N = nx * ny * nz, B = GPUBufferUsage, bufs = [], make = (size, usage) => { const b = device.createBuffer({ size: Math.max(16, size), usage }); bufs.push(b); return b; };
    if (N > fit) throw Object.assign(new Error('too many cells'), { code: 'gpu_memory' });
    device.pushErrorScope('out-of-memory');
    const f = [0, 1].map(() => make(N * 76, B.STORAGE | B.COPY_DST)), flags = make(N * 4, B.STORAGE | B.COPY_DST), lev = make(nz * 8, B.STORAGE | B.COPY_DST), sum = make(N * 20, B.STORAGE | B.COPY_SRC), read = make(N * 20, B.MAP_READ | B.COPY_DST), uni = [0, 1].map(() => make(32, B.UNIFORM | B.COPY_DST));
    try {
      if (await device.popErrorScope()) throw Object.assign(new Error('out of graphics memory'), { code: 'gpu_memory' });
      device.queue.writeBuffer(flags, 0, Uint32Array.from(solid));
      device.queue.writeBuffer(lev, 0, Float32Array.from({ length: nz * 2 }, (_, i) => (i & 1 ? 3 * nuz[i >> 1] + 0.5 : inflow[i >> 1])));
      // the start: the inflow profile everywhere, one direction at a time
      const row = new Float32Array(N);
      for (let q = 0; q < 19; q++) {
        for (let k = 0; k < nz; k++) { const u = inflow[k], cu = 3 * C[q][0] * u, v = W[q] * (1 + cu + 0.5 * cu * cu - 1.5 * u * u), a = k * nx * ny; for (let i = a; i < a + nx * ny; i++) row[i] = solid[i] ? W[q] : v; }
        device.queue.writeBuffer(f[0], q * N * 4, row);
      }
      for (const m of [0, 1]) { const d = new DataView(new ArrayBuffer(32)); [nx, ny, nz, m].forEach((x, i) => d.setUint32(i * 4, x, true)); [dragOf(z0), 18 * Math.SQRT2 * CS * CS, 1, 0].forEach((x, i) => d.setFloat32(16 + i * 4, x, true)); device.queue.writeBuffer(uni[m], 0, d.buffer); }
      const group = (m, a) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [uni[m], f[a], f[1 - a], flags, lev, sum].map((buffer, binding) => ({ binding, resource: { buffer } })) });
      const groups = [0, 1].map((m) => [group(m, 0), group(m, 1)]), all = warm + count;
      let n = 0, batch = 4;
      while (n < all) {
        if (signal?.aborted) return null;
        if (lost) throw Object.assign(new Error('the graphics card stopped'), { code: 'gpu_lost' });
        const t = performance.now(), to = Math.min(all, n + batch), enc = device.createCommandEncoder(), pass = enc.beginComputePass();
        pass.setPipeline(pipeline);
        for (; n < to; n++) { pass.setBindGroup(0, groups[n >= warm ? 1 : 0][n & 1]); pass.dispatchWorkgroups(Math.ceil(nx / 32), ny, nz); }
        pass.end(); device.queue.submit([enc.finish()]);
        await device.queue.onSubmittedWorkDone();
        const ms = performance.now() - t;
        batch = Math.max(1, Math.min(400, Math.round(batch * Math.max(0.5, Math.min(2, BATCH_MS / Math.max(ms, 1))))));
        onProgress(n / all);
      }
      const enc = device.createCommandEncoder(); enc.copyBufferToBuffer(sum, 0, read, 0, N * 20); device.queue.submit([enc.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      const out = new Float32Array(read.getMappedRange().slice(0)); read.unmap();
      for (let i = 0; i < out.length; i++) out[i] /= count;
      for (let c = 0; c < N; c++) if (!solid[c]) out[c * 5 + 4] += 1;
      return out;
    } finally { for (const b of bufs) b.destroy(); }
  }
  return Object.assign(solver, { maxCells: fit, parallel: 1, kind: 'gpu', dispose: () => device.destroy() });
}
