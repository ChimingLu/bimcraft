/* SPDX-License-Identifier: Apache-2.0 */
/**
 * scene.js — the triangles the environment analyses run on. DOM-free. Everything is in metres, Z up, in the plan axes of the ACTIVE model.
 *
 *   affineOf(fn) → [16]                     the column-major matrix of an affine point function (how the host places a model)
 *   gatherScene({ parts, context, ground, north, offset }) → scene
 *       parts    [{ api, mid, M }]          open models; M = file millimetres → metres of the active model (null = the active model itself)
 *       context  a site-context object (site-context.js) whose buildings are extruded as neighbours; nothing is written to the model
 *       scene  { items: [{ key, cls, name, storey, design, tris: Float64Array (9 per triangle) }], lo, hi (of the design), ground, spaces: [{ tris, lo, hi }], contextCount, contextSkipped }
 *   bvhOf(scene, { from }) → { bvh, origin }    the ray scene (compute/bvh-scene.js), moved to a local origin so 32-bit floats stay exact
 *   fileSpace(api, mid) → api          the same model with its shapes in the file's own coordinates: the app opens files with COORDINATE_TO_ORIGIN, which moves every shape (heights too)
 *   prism(ring, z0, z1) → [9 per triangle]  a closed upright solid over a plan outline
 * Terrain (IfcSite, geographic elements) is left out: the ground is a level plane at `ground`. Glass counts as solid.
 */
import { ids, val, lengthUnitMm, productTriangles, inv4, mul4 } from '../ifc-util.js';
import { buildScene } from '../compute/bvh-scene.js';
import { earcut } from '../usd/earcut.js';

const SKIP = /^IFC(OPENINGELEMENT|OPENINGSTANDARDCASE|ANNOTATION|GRID|VIRTUALELEMENT|SITE|BUILDINGSTOREY|BUILDING|GEOGRAPHICELEMENT|PROXYGROUND)$/;

export function affineOf(fn) {
  const o = fn([0, 0, 0]), x = fn([1000, 0, 0]), y = fn([0, 1000, 0]), z = fn([0, 0, 1000]);
  const col = (p) => [(p[0] - o[0]) / 1000, (p[1] - o[1]) / 1000, (p[2] - o[2]) / 1000, 0];
  return [...col(x), ...col(y), ...col(z), o[0], o[1], o[2], 1];
}

export function fileSpace(api, mid) {
  const C = api.GetCoordinationMatrix(mid), Ci = inv4(C);
  if (!Ci || C.every((v, i) => v === (i % 5 ? 0 : 1))) return api;
  const flat = (m, id) => {
    const f = api.GetFlatMesh(m, id); if (m !== mid) return f;
    const n = f.geometries.size(), list = Array.from({ length: n }, (_, i) => { const g = f.geometries.get(i); return { color: g.color, geometryExpressID: g.geometryExpressID, flatTransformation: mul4(Ci, g.flatTransformation) }; });
    return { expressID: f.expressID, geometries: { size: () => n, get: (i) => list[i] }, delete: () => f.delete?.() };
  };
  return new Proxy(api, { get(o, k) { if (k === 'GetFlatMesh') return flat; const v = o[k]; return typeof v === 'function' ? v.bind(o) : v; } });
}

const boxOf = (T, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]) => {
  for (let i = 0; i < T.length; i += 3) for (let k = 0; k < 3; k++) { const v = T[i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
  return { lo, hi };
};

export const ringArea = (R) => { let s = 0; for (let i = 0; i < R.length; i++) { const a = R[i], b = R[(i + 1) % R.length]; s += a[0] * b[1] - a[1] * b[0]; } return s / 2; };
export const inRing = (x, y, R) => { let c = false; for (let i = 0, j = R.length - 1; i < R.length; j = i++) if ((R[i][1] > y) !== (R[j][1] > y) && x < (R[j][0] - R[i][0]) * (y - R[i][1]) / (R[j][1] - R[i][1]) + R[i][0]) c = !c; return c; };

export function prism(ring, z0, z1) {
  const R = ringArea(ring) < 0 ? ring.slice().reverse() : ring, out = [];
  for (let i = 0; i < R.length; i++) {
    const a = R[i], b = R[(i + 1) % R.length];
    out.push(a[0], a[1], z0, b[0], b[1], z0, b[0], b[1], z1, a[0], a[1], z0, b[0], b[1], z1, a[0], a[1], z1);
  }
  const cap = earcut(R.flat());
  for (let i = 0; i < cap.length; i += 3) {
    let [a, b, c] = [cap[i], cap[i + 1], cap[i + 2]];
    if ((R[b][0] - R[a][0]) * (R[c][1] - R[a][1]) - (R[b][1] - R[a][1]) * (R[c][0] - R[a][0]) < 0) [b, c] = [c, b];
    out.push(R[a][0], R[a][1], z1, R[b][0], R[b][1], z1, R[c][0], R[c][1], z1);
    out.push(R[a][0], R[a][1], z0, R[c][0], R[c][1], z0, R[b][0], R[b][1], z0);
  }
  return out;
}

/** A solid whose faces point inward (negative volume) is turned round, so every face's normal points out of the material. */
function outward(T) {
  let v = 0;
  const ox = T[0], oy = T[1], oz = T[2];
  for (let i = 0; i < T.length; i += 9) {
    const ax = T[i] - ox, ay = T[i + 1] - oy, az = T[i + 2] - oz, bx = T[i + 3] - ox, by = T[i + 4] - oy, bz = T[i + 5] - oz, cx = T[i + 6] - ox, cy = T[i + 7] - oy, cz = T[i + 8] - oz;
    v += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  if (v < 0) for (let i = 0; i < T.length; i += 9) for (let k = 0; k < 3; k++) { const s = T[i + 3 + k]; T[i + 3 + k] = T[i + 6 + k]; T[i + 6 + k] = s; }
  return T;
}

function storeyMap(api, mid) {
  const inside = new Map(), parent = new Map(), storeys = new Map();
  const get = (id) => api.GetLine(mid, id, false), list = (cls) => { try { return ids(api, mid, cls); } catch { return []; } };
  for (const id of list('IFCBUILDINGSTOREY')) { const l = get(id); storeys.set(id, { name: String(val(l.Name) ?? ''), elevation: Number(val(l.Elevation)) || 0 }); }
  for (const r of list('IFCRELCONTAINEDINSPATIALSTRUCTURE')) { const l = get(r); for (const h of l?.RelatedElements || []) inside.set(h.value, l.RelatingStructure?.value); }
  for (const r of list('IFCRELAGGREGATES')) { const l = get(r); for (const h of l?.RelatedObjects || []) parent.set(h.value, l.RelatingObject?.value); }
  const of = (id) => { let s = inside.get(id) ?? parent.get(id); for (let k = 0; s && !storeys.has(s) && k < 6; k++) s = inside.get(s) ?? parent.get(s); return storeys.get(s)?.name ?? ''; };
  return { storeys, of };
}

export function gatherScene({ parts, context = null, ground = null, north = [0, 1], offset = [0, 0], defaultHeight = 6 }) {
  const items = [], spaces = [], lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let auto = null;
  parts.forEach(({ api, mid, M }, pi) => {
    const mm = lengthUnitMm(api, mid), k = mm / 1000, S = storeyMap(api, mid);
    if (pi === 0) for (const s of S.storeys.values()) { const z = s.elevation * k; if (auto === null || Math.abs(z) < Math.abs(auto)) auto = z; }   // the level nearest ±0 is the ground floor
    for (const id of ids(api, mid, 'IFCPRODUCT', true)) {
      const l = api.GetLine(mid, id, false), cls = String(l?.constructor?.name || '').toUpperCase();
      if (!l?.Representation || SKIP.test(cls)) continue;
      let t;
      try { t = productTriangles(api, mid, id, mm); } catch { continue; }
      if (!t.indices.length) continue;
      const T = new Float64Array(t.indices.length * 3);
      for (let i = 0; i < t.indices.length; i++) {
        const v = t.indices[i] * 3; let x = t.positions[v], y = t.positions[v + 1], z = t.positions[v + 2];
        if (M) { x *= mm; y *= mm; z *= mm; T[i * 3] = M[0] * x + M[4] * y + M[8] * z + M[12]; T[i * 3 + 1] = M[1] * x + M[5] * y + M[9] * z + M[13]; T[i * 3 + 2] = M[2] * x + M[6] * y + M[10] * z + M[14]; } else { T[i * 3] = x * k; T[i * 3 + 1] = y * k; T[i * 3 + 2] = z * k; }
      }
      if (cls === 'IFCSPACE') { if (pi === 0) spaces.push({ id, tris: T, ...boxOf(T) }); continue; }
      boxOf(T, lo, hi);
      items.push({ key: pi + ':' + id, id, part: pi, cls, name: String(val(l.Name) ?? ''), storey: S.of(id), design: pi === 0, tris: outward(T) });
    }
  });
  const g = ground ?? auto ?? (Number.isFinite(lo[2]) ? lo[2] : 0);
  let contextCount = 0, contextSkipped = 0;
  const parcels = [];
  if (context) {
    const E = [north[1], -north[0]];
    for (const it of context.items || []) {
      if (it.kind !== 'building' && it.kind !== 'parcel') continue;
      const ring = it.ring.map(([e, n]) => [E[0] * e + north[0] * n + offset[0], E[1] * e + north[1] * n + offset[1]]);
      if (it.kind === 'parcel') { parcels.push({ id: it.id, name: it.name, ring }); continue; }
      // what stands where the design goes is taken to be demolished: an outline holding the design's middle, or whose own middle is under the design
      const c = ring.reduce((s, p) => [s[0] + p[0] / ring.length, s[1] + p[1] / ring.length], [0, 0]);
      if (inRing((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, ring) || (c[0] > lo[0] && c[0] < hi[0] && c[1] > lo[1] && c[1] < hi[1])) { contextSkipped++; continue; }
      contextCount++;
      items.push({ key: 'ctx:' + it.id, id: null, part: -1, cls: 'CONTEXT', name: it.name, storey: '', design: false, tris: Float64Array.from(prism(ring, g, g + (it.height ?? defaultHeight))) });
    }
  }
  return { items, lo, hi, ground: g, spaces, parcels, contextCount, contextSkipped, triangles: items.reduce((s, x) => s + x.tris.length / 9, 0) };
}

/** The ray scene. `keep(item)` picks what casts shadows. 12 floats a triangle as compute/bvh-core.js reads them: a corner, then the two edges from it. */
export function bvhOf(scene, { keep = () => true } = {}) {
  const list = scene.items.filter(keep), n = list.reduce((s, x) => s + x.tris.length / 9, 0);
  const origin = [(scene.lo[0] + scene.hi[0]) / 2, (scene.lo[1] + scene.hi[1]) / 2, scene.ground].map((v) => (Number.isFinite(v) ? v : 0));
  const tris = new Float32Array(Math.max(1, n) * 12);
  let o = 0;
  for (const it of list) for (let i = 0; i < it.tris.length; i += 9, o += 12) for (let k = 0; k < 3; k++) {
    tris[o + k] = it.tris[i + k] - origin[k];
    tris[o + 4 + k] = it.tris[i + 3 + k] - it.tris[i + k];
    tris[o + 8 + k] = it.tris[i + 6 + k] - it.tris[i + k];
  }
  return { bvh: buildScene({ meshes: [{ tris }] }), origin, triangles: n };
}
