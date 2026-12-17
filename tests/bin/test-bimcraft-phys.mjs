#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * test-bimcraft-phys.mjs — the Environment tab's engines (app/phys), checked against what can be worked out by hand or is published.
 * Runs from a clean clone (`npm test`) or on its own: node tests/bin/test-bimcraft-phys.mjs [--only sun,law,sky,…]
 */
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(here, '..');
const APP = [path.join(ROOT, 'public_html/assets/apps/bimcraft/dev'), path.join(ROOT, '../app')].find((d) => fs.existsSync(path.join(d, 'phys/scene.js')));
const FIX = [path.join(ROOT, 'fixtures'), path.join(ROOT, '../fixtures')].find((d) => fs.existsSync(path.join(d, 'showcase')));
const VENDOR = [path.join(ROOT, 'public_html/assets/vendor/manifold-3d/current/manifold.js'), path.join(ROOT, '../devshell/vendor/manifold-3d/3.5.4/manifold.js')].find((p) => fs.existsSync(p));
const imp = (p) => import(pathToFileURL(path.join(APP, p)).href);
let bad = 0, good = 0;
const ok = (c, label, detail = '') => { if (c) good++; else bad++; console.log((c ? '  ok   ' : '  FAIL ') + label + (!c && detail !== '' ? ' (' + detail + ')' : '')); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const oi = process.argv.indexOf('--only'), only = oi > 0 ? process.argv[oi + 1].split(',') : null;
const part = async (name, title, fn) => { if (only && !only.includes(name)) return; console.log('== ' + title); try { await fn(); } catch (e) { ok(false, name + ' ran to its end', e.stack); } };

const S = await imp('phys/scene.js'), N = await imp('phys/sensors.js'), Y = await imp('phys/rays.js'), P = await imp('phys/sunpath.js');
const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const scene = (boxes, { ground = 0 } = {}) => {
  const items = boxes.map((b, i) => ({ key: 'b' + i, id: i, cls: 'IFCWALL', name: '', storey: '', design: b.design !== false, tris: Float64Array.from(S.prism(b.ring, b.z0 ?? 0, b.z1)) }));
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (const it of items) if (it.design) it.tris.forEach((v, i) => { lo[i % 3] = Math.min(lo[i % 3], v); hi[i % 3] = Math.max(hi[i % 3], v); });
  return { items, lo, hi, ground, spaces: [], parcels: [] };
};
const at = (...p) => ({ n: p.length, pts: Float64Array.from(p.flat()), nrm: Float64Array.from(p.flatMap(() => [0, 0, 1])) });
const TAIPEI = { lat: 25.04, lon: 121.56, north: [0, 1] };

await part('epw', 'EPW weather file', async () => {
  const E = await imp('phys/epw.js');
  const row = (m, d, h, o = {}) => { const r = Array(35).fill('0'); r[0] = '2020'; r[1] = m; r[2] = d; r[3] = h; r[4] = 60; r[6] = o.t ?? 25; r[7] = 20; r[8] = 70; r[9] = 101325; r[12] = 400; r[13] = o.ghi ?? 100; r[14] = o.dni ?? 50; r[15] = o.dhi ?? 60; r[20] = o.wd ?? 90; r[21] = o.ws ?? 3; return r.join(','); };
  const rows = []; [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31].forEach((n, m) => { for (let d = 1; d <= n; d++) for (let h = 1; h <= 24; h++) rows.push(row(m + 1, d, h, m === 0 && d === 1 && h === 1 ? { t: 99.9, ghi: 9999, wd: 0, ws: 0 } : h === 2 ? { wd: 355 } : {})); });
  const head = ['LOCATION,Made up,-,TWN,test,000000,25.04,121.56,8.0,9.0', 'DESIGN CONDITIONS,0', 'TYPICAL/EXTREME PERIODS,0', 'GROUND TEMPERATURES,0', 'HOLIDAYS/DAYLIGHT SAVINGS,No,0,0,0', 'COMMENTS 1,', 'COMMENTS 2,', 'DATA PERIODS,1,1,Data,Sunday,1/1,12/31'];
  const e = E.parseEpw([...head, ...rows].join('\r\n'));
  ok(e.n === 8760 && e.lat === 25.04 && e.tz === 8 && e.hour[0] === 0.5 && e.hour[23] === 23.5, '8,760 hours, the place, hours at their middle');
  ok(Number.isNaN(e.dry[0]) && e.ghi[0] === 0 && e.missing.dry === 1 && e.missing.ghi === 1, 'missing marks: NaN for the temperature, 0 for radiation, both counted');
  ok(E.pickHours(e, { months: [12, 2], hours: [8, 17] }).length === (31 + 31 + 28) * 9, 'winter months wrap round the year, 8–17 is nine hours');
  const r = E.windRose(e);
  ok(near(r.freq[4], (365 * 23 - 1) / 8760, 1e-9) && near(r.freq[0], 365 / 8760, 1e-9) && near(r.calm, 1 / 8760, 1e-9) && near(r.freq.reduce((s, x) => s + x, r.calm), 1, 1e-9), 'wind rose: east 23 of 24 h, 355° counts as north, shares add up to 1');
  const why = (t) => { try { E.parseEpw(t); return 'read'; } catch (x) { return x.code; } };
  ok(why('hello') === 'epw_format' && why([...head, ...rows.slice(5)].join('\n')) === 'epw_rows', 'refuses what is not an EPW, and a year with hours missing');
});

await part('sun', 'Hours of sun', async () => {
  const H = await imp('phys/sunhours.js');
  ok(near(P.dayLength(TAIPEI, { month: 12, day: 21 }), 10.45, 0.05), 'Taipei\'s winter solstice: 10.45 h between the geometric sunrise and sunset (2/15 acos(−tan φ tan δ))', P.dayLength(TAIPEI, { month: 12, day: 21 }));
  // a 30 m block; at solar noon on the winter solstice the shadow reaches 30 / tan(altitude) north
  const sc = scene([{ ring: rect(-100, 0, 100, 10), z1: 30 }]), rays = Y.createRays(sc);
  let noon = null; for (let h = 11; h < 13; h += 1 / 120) { const s = P.sunDir(TAIPEI, { month: 12, day: 21, hour: h, tz: 8 }); if (!noon || s.altitude > noon.altitude) noon = s; }
  const reach = 30 / Math.tan(noon.altitude * Math.PI / 180);
  const b = await rays.visible(at([0, 10 + reach - 0.2, 0], [0, 10 + reach + 0.2, 0]), noon.dir);
  ok(near(noon.altitude, 41.5, 0.1) && !Y.bit(b, 1, 0, 0) && Y.bit(b, 1, 1, 0), `noon shadow of a 30 m block ends ${reach.toFixed(1)} m north, to 0.2 m`);
  const open = await H.sunHours(rays, at([0, -60, 0]), P.daySuns(TAIPEI, { month: 12, day: 21, step: 10, tz: 8 }));
  ok(near(open.hours[0], 10.45, 0.2) && open.longest[0] === open.hours[0], 'south of the block: the whole day', open.hours[0]);
  // a slim tower due south takes the middle of the day: the total is more than the longest run
  const t = scene([{ ring: rect(-5, -30, 5, -20), z1: 80 }]), r2 = await H.sunHours(Y.createRays(t), at([0, 0, 0]), P.daySuns(TAIPEI, { month: 12, day: 21, step: 10, tz: 8 }));
  ok(r2.hours[0] > r2.longest[0] + 2 && r2.hours[0] < 10, 'a tower to the south splits the day: total above the longest run', r2.hours[0] + ' / ' + r2.longest[0]);
  const turned = await H.sunHours(Y.createRays(scene([{ ring: rect(20, -5, 30, 5), z1: 80 }])), at([0, 0, 0]), P.daySuns({ ...TAIPEI, north: [-1, 0] }, { month: 12, day: 21, step: 10, tz: 8 }));
  ok(near(turned.hours[0], r2.hours[0], 1e-6), 'the same with true north turned to −X (the tower is then at +X)', turned.hours[0]);
});

await part('law', 'Article 39-1, the official plan construction', async () => {
  const L = await imp('phys/sunlaw.js'), rule = JSON.parse(fs.readFileSync(path.join(APP, 'phys/rules-tw.json'), 'utf8')).sunlight[0];
  const sc = scene([{ ring: rect(0, 0, 20, 20), z1: 40 }, { ring: rect(20, 0, 40, 20), z1: 21 }]), segs = L.outlineAbove(sc, 21);
  let x1 = -1e9; for (let i = 0; i < segs.length; i += 2) x1 = Math.max(x1, segs[i]);
  ok(near(x1, 20, 1e-9), 'the part up to 21 m is not checked, only the 40 m block is');
  ok(near(L.lawHours(0, -50, segs), 10, 1e-9), 'south of the building: all ten hours of the table');
  // figure 39-1-(2): on the crossing of the 8:00 line of one corner and the 17:00 line of the other there is exactly one hour
  const tan = (a) => Math.tan(a * Math.PI / 180), cross = (am, pm) => { const d = 20 / (tan(am) + tan(pm)); return [20 - d * tan(am), 20 + d]; };
  const A = cross(55.41, 62.59), B = cross(62.59, 55.41);
  ok(near(L.lawHours(A[0], A[1], segs), 1, 1e-6) && near(L.lawHours(B[0], B[1], segs), 1, 1e-6), 'the two corners of the figure\'s cut have exactly one hour (8:00 × 17:00 and 7:00 × 16:00)', L.lawHours(...A, segs) + ' ' + L.lawHours(...B, segs));
  ok(L.lawHours(10, A[1] - 0.5, segs) < 1 && L.lawHours(10, A[1] + 0.5, segs) > 1, 'below the cut less than one hour, above it more: morning and afternoon count together');
  const tn = [Math.sin(0.5), Math.cos(0.5)], rot = (x, y) => [x * Math.cos(0.5) + y * Math.sin(0.5), -x * Math.sin(0.5) + y * Math.cos(0.5)];
  const s2 = scene([{ ring: rect(0, 0, 20, 20).map((p) => rot(...p)), z1: 40 }]);
  ok(near(L.lawHours(...rot(...A), L.outlineAbove(s2, 21), tn), 1, 1e-6), 'turned with true north, the same');
  const site = rect(-3, -3, 23, 27);
  ok(L.northEdges(site).join() === 'false,false,true,false', 'the north boundary is the edge whose outward normal is within 45° of north');
  const f = L.lawFacts(sc, rule, { site });
  ok(near(f.width, 20, 1e-6) && near(f.setback, 7, 1e-6) && f.setback20 && !f.single10, 'width across north 20 m and 7 m back from the north boundary: the second exception fits');
  const g = L.lawGrid(sc, rule, { site, spacing: 0.5 });
  ok(g.grid.n > 100 && g.area >= 0 && g.area < g.grid.n * 0.25, 'the grid lists only cells under one hour, and the area outside the site apart');
});

await part('sensors', 'Cells on the ground and the facades', async () => {
  const hollow = scene([{ ring: rect(0, 0, 10, 0.3), z1: 3 }, { ring: rect(0, 7.7, 10, 8), z1: 3 }, { ring: rect(0, 0.3, 0.3, 7.7), z1: 3 }, { ring: rect(9.7, 0.3, 10, 7.7), z1: 3 }, { ring: rect(0, 0, 10, 8), z0: 3, z1: 3.3 }]);
  const g = N.groundGrid(hollow, { margin: 5, spacing: 1 });
  let inside = 0; for (let i = 0; i < g.n; i++) if (g.pts[i * 3] > 0.3 && g.pts[i * 3] < 9.7 && g.pts[i * 3 + 1] > 0.3 && g.pts[i * 3 + 1] < 7.7) inside++;
  ok(g.n > 250 && inside === 0, 'no ground cells inside a closed room', g.n + ' / ' + inside);
  const f = await N.surfaceGrid(hollow, Y.createRays(hollow), { spacing: 1 });
  const sum = (k) => f.area.reduce((s, a, i) => s + (f.face[i] === k ? a : 0), 0);
  ok(near(sum('wall'), 36 * 3.3, 0.5) && near(sum('roof'), 80, 0.1), 'the outside faces: 118.8 m² of wall, 80 m² of roof, none of the room\'s own', sum('wall') + ' ' + sum('roof') + ' ' + sum('soffit'));
});

await part('sky', 'Solar radiation', async () => {
  const K = await imp('phys/sky.js');
  ok(K.SKY.n === 577 && near(K.SKY.omega.reduce((s, x) => s + x, 0), 2 * Math.PI, 1e-9), '577 patches that fill the hemisphere');
  ok(K.SKY.omega.every((_, i) => K.patchOf([K.SKY.dirs[i * 3], K.SKY.dirs[i * 3 + 1], K.SKY.dirs[i * 3 + 2]]) === i), 'each patch holds its own direction');
  const hours = K.clearHours(TAIPEI, { tz: 8 }), sum = K.skySum(TAIPEI, hours), empty = Y.createRays(scene([{ ring: rect(500, 500, 501, 501), z1: 1 }]));
  const r = await K.radiation(empty, { ...at([0, 0, 0], [0, 0, 0]), nrm: Float64Array.from([0, 0, 1, 0, -1, 0]) }, sum);
  ok(near(r.total[0] / sum.ghi, 1, 0.02) && sum.ghi > 1500, `an open level surface gets the year's GHI (${sum.ghi.toFixed(0)} kWh/m²) within 2 %`, r.total[0]);
  ok(near(r.svf[0], 1, 0.005) && near(r.svf[1], 0.5, 0.01), 'sky view factor: level 1, upright 0.5', r.svf[0] + ' ' + r.svf[1]);
  // in front of a very long, very high wall a level point sees half the sky
  const wall = Y.createRays(scene([{ ring: rect(-4000, 0, 4000, 1), z1: 4000 }]));
  const w = await K.radiation(wall, at([0, -0.5, 0]), sum);
  ok(near(w.svf[0], 0.5, 0.01), 'at the foot of an endless wall the level sky view factor is 0.5', w.svf[0]);
  const d = K.perez([0, Math.cos(0.8), Math.sin(0.8)], 700, 120, 172); let lv = 0, sunw = 0, anti = 0; for (let i = 0; i < 576; i++) { lv += d[i] * K.SKY.omega[i] * K.SKY.dirs[i * 3 + 2]; if (K.SKY.dirs[i * 3 + 1] > 0) sunw += d[i]; else anti += d[i]; }
  ok(near(lv, 120, 2) && sunw > anti * 1.5 && d.every((x) => x >= 0), 'Perez sky: its level irradiance is the diffuse given, and the sun\'s half is brighter');
});

await part('pool', 'The worker pool gives the same answer', async () => {
  const np = path.join(ROOT, 'tools/compute-test/node-pool.mjs');
  const { nodeMakeWorker } = await import(pathToFileURL(np).href), { createPool } = await imp('compute/pool.js');
  const pool = createPool({ workerUrl: pathToFileURL(path.join(APP, 'compute/pool-worker.js')).href, size: 3, makeWorker: nodeMakeWorker });
  try {
    const sc = scene([{ ring: rect(0, 0, 20, 12), z1: 30 }, { ring: rect(30, 5, 45, 20), z1: 50 }]), g = N.groundGrid(sc, { spacing: 2 }), dirs = N.sphereDirs(200);
    const a = await Y.createRays(sc).visible(g, dirs), b = await Y.createRays(sc, { pool }).visible(g, dirs);
    ok(a.length === b.length && a.every((x, i) => x === b[i]), `${g.n * 200} rays, bit for bit`);
  } finally { pool.close(); }
});

const block = (b = 10, H = 20) => scene([{ ring: rect(0, 0, b, b), z1: H }]);

await part('lbm', 'Wind: the lattice Boltzmann solver', async () => {
  const L = await imp('phys/lbm3d.js');
  {
    const nx = 14, ny = 12, nz = 10, solid = new Uint8Array(nx * ny * nz); for (let z = 0; z < 4; z++) for (let y = 4; y < 8; y++) for (let x = 5; x < 9; x++) solid[(z * ny + y) * nx + x] = 1;
    const l = L.createLbm({ nx, ny, nz, solid, closed: true, ground: 'wall', lid: 0.08, nu: 0.02 }), m0 = l.mass(); l.step(200);
    ok(near(l.mass() / m0, 1, 1e-6), 'a closed box with a block in it keeps its air over 200 steps', l.mass() / m0);
  }
  {   // lid-driven cavity at Re 100 (Ghia, Ghia & Shin 1982): the fastest return flow on the upright middle line is −0.2109 of the lid, at 0.4531 of the height
    const n = 33, ny = 3, l = L.createLbm({ nx: n + 2, ny, nz: n, solid: Uint8Array.from({ length: (n + 2) * ny * n }, (_, i) => (i % (n + 2) === 0 || i % (n + 2) === n + 1 ? 1 : 0)), closed: true, ground: 'wall', lid: 0.1, nu: 0.1 * n / 100, cs: 0 });
    l.step(6000); const u = l.macro(), line = Array.from({ length: n }, (_, k) => u[4 * ((n + 1) / 2 + (n + 2) * (1 + ny * k)) + 1] / 0.1), low = Math.min(...line);
    ok(near(low, -0.2109, 0.012) && near((line.indexOf(low) + 0.5) / n, 0.4531, 0.04), `lid-driven cavity, Re 100: ${low.toFixed(4)} against −0.2109 (Ghia et al.)`, line.map((x) => x.toFixed(3)).join());
  }
});

await part('wind', 'Wind: the box, the block and the year', async () => {
  const G = await imp('phys/wind-grid.js'), V = await imp('phys/wind.js'), J = await imp('phys/lbm-job.js'), E = await imp('phys/epw.js');
  const sizes = []; for (const b of [9.1, 10, 11.3, 12.2, 13.3, 14.7]) for (const azimuth of [270, 290]) { const g = G.windGrid(block(b), { azimuth, cells: 500000 }); sizes.push(g.solid.reduce((a, x) => a + x, 0) * g.h ** 3 / (b * b * 20)); }
  const avg = sizes.reduce((a, x) => a + x, 0) / sizes.length; ok(near(avg, 1, 0.05), 'blocks keep their volume in cells: within 5 % on average over twelve', avg + ': ' + sizes.map((x) => x.toFixed(2)).join());
  const thin = scene([{ ring: rect(0, 0, 0.2, 12), z1: 12 }]), tg = G.windGrid(thin, { azimuth: 270, cells: 60000 }); let gaps = 0; for (let k = 0; k < Math.floor(12 / tg.h); k++) { let any = false; for (let i = 0; i < tg.nx; i++) any ||= !!tg.solid[i + tg.nx * (Math.round(6 - tg.y0) / tg.h | 0) + tg.nx * tg.ny * k]; if (!any) gaps++; }
  ok(gaps === 0, 'a free-standing wall 20 cm thick does not vanish between the cells', gaps);
  const F = G.flowFrame(block(), 0), d = F.dir([0, -1]);
  ok(near(d[0], 1, 1e-9) && near(d[1], 0, 1e-9), 'north wind blows to the south, along +X of the flow frame', d.join());
  const back = F.from(F.to([3, 7])); ok(near(back[0], 3, 1e-9) && near(back[1], 7, 1e-9), 'into the flow frame and back');
  const [f] = await V.runWind(block(), { directions: [270], z0: 0.1, cells: 30000, solver: (j) => J.windRun(j) }), u = G.logWind({ z0: 0.1 });
  const side = Math.max(...Array.from({ length: 20 }, (_, i) => f.speed([i * 0.5, 10 + f.grid.h * 1.2], 2) || 0)), behind = f.speed([10 + 8, 5], 2);
  ok(behind < 0.7 * u(2) && side > behind, `shelter behind the block (${behind.toFixed(2)}) and more wind beside it (${side.toFixed(2)})`);
  ok(f.cp([-f.grid.h, 5], 14) > 0.25 && f.cp([10 + f.grid.h, 5], 14) < 0, 'pressure on the windward face, suction on the lee', [f.cp([-f.grid.h, 5], 14), f.cp([10 + f.grid.h, 5], 14)].join());
  // a year of wind that is always 10 m/s from the west, ratio 0.6 → 6 m/s: over 5 m/s all the time
  const n = 8760, epw = { n, windDir: new Float32Array(n).fill(270), windSpeed: new Float32Array(n).fill(10) }, rose = E.windRose(epw, { sectors: 16 });
  const over = V.exceedance([Float32Array.of(0.6, 0.4)], [270], rose, 1, 5);
  ok(near(over[0], 1, 0.02) && near(over[1], 0, 0.02), 'share of the year over 5 m/s: all at ratio 0.6, none at 0.4', [...over].join());
  const rules = JSON.parse(fs.readFileSync(path.join(APP, 'phys/rules-wind.json'), 'utf8')).criteria, nen = rules.find((x) => x.id === 'nen8100'), c = V.classify([Float32Array.of(0.6, 0.4)], [270], rose, 1, nen);
  ok(c.cls[0] === 4 && c.cls[1] === 0, 'NEN 8100 classes E and A', [...c.cls].join());
  ok(near(G.siteFactor(0.03), 1, 1e-9) && G.siteFactor(1) < G.siteFactor(0.1), 'the station\'s own roughness changes nothing; a city slows its wind');
});

await part('foam', 'OpenFOAM files', async () => {
  const O = await imp('phys/foam.js'), G = await imp('phys/wind-grid.js'), sc = block(), map = N.groundGrid(sc, { spacing: 5, margin: 10, height: 1.5 });
  const files = O.foamFiles(sc, { directions: [0, 90], north: [0, 1], z0: 0.5, uRef: 5, sensors: map }), names = files.map((x) => x[0]);
  ok(['dir000', 'dir090'].every((d) => ['system/controlDict', 'system/blockMeshDict', 'system/snappyHexMeshDict', '0/U', '0/p', '0/k', '0/epsilon', '0/nut'].every((x) => names.some((y) => y.endsWith(d + '/' + x)))), 'a whole case for each direction', names.slice(0, 20).join());
  ok(files.every(([, t]) => typeof t !== 'string' || (t.match(/\{/g) || []).length === (t.match(/\}/g) || []).length), 'every bracket closed');
  const frame = G.flowFrame(sc, 90), text = '# x y z\n' + Array.from({ length: map.n }, (_, i) => { const q = frame.to([map.pts[i * 3], map.pts[i * 3 + 1]]); return [q[0], q[1], 1.5, 3, 0, 4].join(' '); }).join('\n');
  const r = O.matchSamples(O.readSamples(text), map, frame, 0, 5);
  ok([...r].every((x) => near(x, 1, 1e-6)), 'samples of 5 m/s come back as a ratio of 1 at every cell', [...r].slice(0, 5).join());
});

await part('vent', 'Natural ventilation', async () => {
  const V = await imp('phys/vent.js'), Q = (openings, T = 25, out = 25) => V.solveNetwork({ rooms: [{ id: 1, volume: 100, T }], openings, out: { T: out } });
  const hole = (id, z, p = 0, height = 0, area = 1) => ({ id, a: -1, b: 0, area, z, height, p });
  const wind = Q([hole('a', 1, 6), hole('b', 1, -4)]), want = 0.6 * Math.sqrt(2 * 5 / V.density(25));
  ok(wind.ok && near(wind.rooms[0].fresh, want, 0.01 * want), `two openings, 10 Pa across: Cd·A·√(2·5/ρ) = ${want.toFixed(3)} m³/s`, wind.rooms[0].fresh);
  const stack = Q([hole('a', 1), hole('b', 5)], 30, 20), w2 = 0.6 * Math.sqrt(2 * 9.81 * 2 * 10 / 303);
  ok(near(stack.rooms[0].fresh, w2, 0.03 * w2), 'warm air, openings 4 m apart: the stack formula within 3 %', stack.rooms[0].fresh);
  const one = Q([hole('a', 1, 0, 2, 2)], 30, 20), w3 = 0.6 * 2 / 3 * Math.sqrt(9.81 * 2 * 10 / 303);
  ok(near(one.rooms[0].fresh, w3, 0.04 * w3), 'one window exchanges by itself: Cd·A/3·√(gHΔT/T) within 4 %', one.rooms[0].fresh);
});

await part('comfort', 'Thermal comfort', async () => {
  const C = await imp('phys/comfort.js');
  ok(near(C.utci(25, 25, 1, 50), 24.6, 0.05), 'UTCI 24.6 °C at 25 / 25 °C, 1 m/s, 50 %', C.utci(25, 25, 1, 50));
  ok(Number.isNaN(C.utci(60, 60, 1, 50)), 'no UTCI outside its range');
  const rows = [[22, 22, 0.1, 60, 1.2, 0.5, -0.75], [27, 27, 0.1, 60, 1.2, 0.5, 0.77], [27, 27, 0.3, 60, 1.2, 0.5, 0.44], [23.5, 25.5, 0.1, 60, 1.2, 0.5, -0.01], [19, 19, 0.1, 40, 1.2, 1, -0.6]];
  ok(rows.every(([ta, tr, v, rh, met, clo, want]) => near(C.pmv({ ta, tr, v, rh, met, clo }).pmv, want, 0.02)), 'ISO 7730 table rows within 0.02');
  ok(near(C.pmv({ ta: 23.5, tr: 25.5, v: 0.1, rh: 60, met: 1.2, clo: 0.5 }).ppd, 5, 0.1), 'PPD never under 5 %');
});

await part('store', 'Variants and the report', async () => {
  const T = await imp('phys/store.js'), R = await imp('phys/report.js');
  const A = { pts: Float64Array.of(0, 0, 0, 2, 0, 0), nrm: Float64Array.of(0, 0, 1, 0, 0, 1), values: Float32Array.of(1, 2) }, B = { pts: Float64Array.of(2, 0, 0, 4, 0, 0), nrm: Float64Array.of(0, 0, 1, 0, 0, 1), values: Float32Array.of(5, 7) }, d = T.difference(A, B);
  ok(d.values[0] === 3 && Number.isNaN(d.values[1]), 'difference only where both have a cell: 5 − 2 = 3', [...d.values].join());
  const C = { pts: Float64Array.of(0, 0, 0, 0.1, 0, 0, 0, 0, 0), nrm: Float64Array.of(0, 0, 1, 0, 0, 1, 1, 0, 0), values: Float32Array.of(1, 50, 9) };
  ok(T.difference({ ...C, pts: Float32Array.from(C.pts) }, C).values.every((x) => x === 0), 'a variant against itself is zero everywhere, also with cells 10 cm apart or facing another way');
  const jpg = Uint8Array.of(0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 10, 0, 10, 1, 1, 0x11, 0, 0xff, 0xd9), b = R.pdfOfJpegs([{ bytes: jpg, w: 10, h: 10 }, { bytes: jpg, w: 10, h: 10 }]), t = Buffer.from(b).toString('latin1');
  const start = Number(/startxref\s+(\d+)/.exec(t)[1]), offs = [...t.slice(start).matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]));
  ok(t.startsWith('%PDF-') && t.slice(start, start + 4) === 'xref' && offs.length > 4 && offs.every((o, i) => t.slice(o).startsWith(i + 1 + ' 0 obj')) && /\/Count 2/.test(t), 'a PDF of two pages whose cross-reference table points at its objects');
});

await part('model', 'Studies on a sample building', async () => {
  const f = FIX && path.join(FIX, 'showcase/bimcraft-office-5-storey.ifc');
  if (!f || !fs.existsSync(f) || !VENDOR) { console.log('  skip (no sample file)'); return; }
  register('data:text/javascript,' + encodeURIComponent(`export const resolve = (s, c, n) => s === 'manifold-3d' ? { url: ${JSON.stringify(pathToFileURL(VENDOR).href)}, shortCircuit: true } : n(s, c);`));
  const WI = await imp('ifc/api.js'), { createStudy } = await imp('phys/study.js'), { physTools } = await imp('phys/phys-agents.js'), got = [];
  for (const origin of [false, true]) {
    const api = new WI.IfcAPI(); await api.Init(); const mid = api.OpenModel(new Uint8Array(fs.readFileSync(f)), { COORDINATE_TO_ORIGIN: origin }), st = createStudy({ W: WI, parts: [{ api, mid, M: null }], site: { ...TAIPEI, elevation: 0 } });
    got.push({ api, mid, st, sun: await st.sun({ spacing: 4 }), rooms: await st.roomSun() });
  }
  const m = (r) => JSON.stringify(r.metrics.map((x) => [x.id, x.value.toFixed(6)]));
  ok(got[0].st.hash === got[1].st.hash && m(got[0].sun) === m(got[1].sun) && m(got[0].rooms) === m(got[1].rooms), 'the same answers however the file was opened (the app moves every shape to the origin)');
  const { st, api, mid } = got[1], sol = await st.solar({ months: [6, 6], spacing: 2 });
  const roof = sol.groups.find((g) => g.key === 'roof'); ok(roof.area > 650, 'the four planes of a roof sloping 2° are all there', roof.area);
  ok(sol.groups.find((g) => g.key === 's') && sol.groups.find((g) => g.key === 'n'), 'faces by orientation');
  const tools = Object.fromEntries(physTools({ ed: () => ({ W: WI, api, mid }), phys: () => null }).map((x) => [x.name, x])), code = async (p) => { try { await p; return 'ran'; } catch (e) { return e.code; } };
  ok(await code(tools.sun_hours.run({})) === 'needs_person' && await code(tools.wind_results.run({})) === 'needs_person' && await code(tools.outdoor_comfort.run({ latitude: 25, longitude: 121.5 })) === 'needs_person', 'the assistant\'s tools say what is missing');
  const a = await tools.sun_hours.run({ latitude: 25.04, longitude: 121.56, spacingM: 4 });
  ok(near(a.figures[0].value, got[1].sun.metrics[0].value, 0.01) && a.rooms.length === 58, 'sun_hours gives the panel\'s numbers', JSON.stringify(a.figures));
});

console.log(bad ? `\n${bad} failed, ${good} passed` : `\nall ${good} checks passed`);
process.exit(bad ? 1 : 0);
