/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file — database words and codes. */
/**
 * store.js — saved design variants of the environment studies, in this browser (IndexedDB 'bimcraft-phys'). Nothing leaves the machine.
 *
 *   openStore() → { list(), put(variant), remove(id) } (promises); without IndexedDB they are kept for this page only
 *   variantOf(name, results, file) → { id, name, file, hash, time, results: [{ kind, cond, metrics, layers, pts }] }      only what comparing needs
 *   difference(a, b) → { map index → value }      b − a on the cells both have (matched by place): Float32Array over b's cells, NaN elsewhere
 *   sameStudy(a, b)      the two results were made under the same conditions
 */
const DB = 'bimcraft-phys', STORE = 'variants';
export function openStore() {
  const mem = new Map();
  const db = new Promise((ok) => { try { const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' }); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); } catch { ok(null); } });
  const ask = async (mode, fn) => { const d = await db; return new Promise((ok, no) => { const r = fn(d.transaction(STORE, mode).objectStore(STORE)); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); };
  return {
    async list() { return ((await db) ? await ask('readonly', (s) => s.getAll()) : [...mem.values()]).sort((a, b) => a.time - b.time); },
    async put(v) { if (await db) await ask('readwrite', (s) => s.put(v)); else mem.set(v.id, v); },
    async remove(id) { if (await db) await ask('readwrite', (s) => s.delete(id)); else mem.delete(id); },
  };
}
export function variantOf(name, results, file) {
  const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  return { id, name, file, hash: results[0]?.hash || '', time: Date.now(), results: results.map((r) => ({ kind: r.kind, cond: structuredClone(r.cond), metrics: r.metrics.map((m) => ({ ...m })), layers: r.layers.filter((l) => !l.classes).map((l) => ({ id: l.id, dir: l.dir ?? null, unit: l.unit, values: Float32Array.from(l.values) })), pts: r.map ? Float32Array.from(r.map.pts) : null, nrm: r.map?.nrm ? Float32Array.from(r.map.nrm) : null })) };
}
const STEP = 0.3;   // cells of two variants within 30 cm, facing the same way, are the same place
export function difference(a, b) {
  const boxes = new Map(), n = b.values.length, out = new Float32Array(n).fill(NaN), f = (x) => Math.floor(x / STEP);
  for (let i = 0; i < a.values.length; i++) { const k = f(a.pts[i * 3]) + ',' + f(a.pts[i * 3 + 1]) + ',' + f(a.pts[i * 3 + 2]), l = boxes.get(k); if (l) l.push(i); else boxes.set(k, [i]); }
  let both = 0;
  for (let i = 0; i < n; i++) {
    const [x, y, z] = b.pts.subarray(i * 3, i * 3 + 3); let best = -1, d = STEP * STEP;
    for (let p = -1; p < 2; p++) for (let q = -1; q < 2; q++) for (let r = -1; r < 2; r++) for (const j of boxes.get((f(x) + p) + ',' + (f(y) + q) + ',' + (f(z) + r)) || []) {
      if (a.nrm && b.nrm && a.nrm[j * 3] * b.nrm[i * 3] + a.nrm[j * 3 + 1] * b.nrm[i * 3 + 1] + a.nrm[j * 3 + 2] * b.nrm[i * 3 + 2] < 0.9) continue;
      const e = (a.pts[j * 3] - x) ** 2 + (a.pts[j * 3 + 1] - y) ** 2 + (a.pts[j * 3 + 2] - z) ** 2; if (e < d) { d = e; best = j; }
    }
    if (best >= 0 && Number.isFinite(a.values[best]) && Number.isFinite(b.values[i])) { out[i] = b.values[i] - a.values[best]; both++; }
  }
  return { values: out, share: n ? both / n : 0 };
}
const LOOSE = new Set(['cells', 'h', 'solver', 'spacing', 'n']);
export function sameStudy(a, b) { const c = (x) => JSON.stringify(Object.entries(x.cond).filter(([k]) => !LOOSE.has(k)).sort()); return a.kind === b.kind && c(a) === c(b); }
