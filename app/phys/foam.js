/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file — case files, dictionary words and a shell script for OpenFOAM; error codes. */
/**
 * foam.js — the wind study as OpenFOAM cases, and the pedestrian samples back. DOM-free. Text files only; nothing is run here.
 *
 *   foamFiles(scene, { directions, north, z0, uRef, sensors, cell, end }) → [[path, text | Uint8Array]]     one folder a direction, `Allrun` for all; zip them with bcf.js zip
 *   readSamples(text) → Float64Array [x, y, z, ux, uy, uz]…        a `sets` file in raw format (x y z Ux Uy Uz, # comments)
 *   matchSamples(rows, sensors, frame, ground, uRef) → Float32Array    speed ratio at each cell (NaN where the file has no point near)
 *
 * Written from the published user guide (blockMesh, snappyHexMesh, simpleFoam, kEpsilon, atmBoundaryLayer inlets and wall functions); no tutorial file is copied.
 * The geometry is turned so the wind always blows along +X. Steady RANS, k-epsilon, the domain of the COST 732 / AIJ practice: 5H in front, 15H behind, 5H beside and 5H above.
 */
import { flowFrame } from './wind-grid.js';

const n = (x) => (Math.abs(x) < 5e-7 ? '0' : String(Math.round(x * 1e6) / 1e6));
const v3 = (p) => `(${p.map(n).join(' ')})`;
const head = (cls, object, loc) => `FoamFile\n{\n    version     2.0;\n    format      ascii;\n    class       ${cls};\n    location    "${loc}";\n    object      ${object};\n}\n\n`;
const slug = (a) => 'dir' + String(Math.round(a)).padStart(3, '0');

/** Binary STL of the design and its neighbours in the flow frame, ground at z = 0. */
export function stl(scene, frame) {
  const list = scene.items, count = list.reduce((s, x) => s + x.tris.length / 9, 0), b = new Uint8Array(84 + count * 50), d = new DataView(b.buffer);
  b.set(new TextEncoder().encode('BimCraft wind study, metres'.padEnd(80, ' ')));
  d.setUint32(80, count, true);
  let o = 84;
  for (const it of list) for (let i = 0; i < it.tris.length; i += 9) {
    const P = [0, 3, 6].map((k) => [...frame.to([it.tris[i + k], it.tris[i + k + 1]]), it.tris[i + k + 2] - scene.ground]);
    const a = P[1].map((x, k) => x - P[0][k]), c = P[2].map((x, k) => x - P[0][k]), N = [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]], l = Math.hypot(...N) || 1;
    for (const p of [N.map((x) => x / l), ...P]) for (const x of p) { d.setFloat32(o, x, true); o += 4; }
    o += 2;
  }
  return b;
}

export function foamCase(scene, { azimuth, north, z0 = 0.5, uRef = 5, sensors, cell = null, end = 2000 }) {
  const frame = flowFrame(scene, azimuth, north), lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  let H = 0;
  for (const it of scene.items) for (let i = 0; i < it.tris.length; i += 3) { const q = frame.to([it.tris[i], it.tris[i + 1]]); H = Math.max(H, it.tris[i + 2] - scene.ground); for (const k of [0, 1]) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); } }
  const box = [lo[0] - 5 * H, lo[1] - 5 * H, hi[0] + 15 * H, hi[1] + 5 * H, 6 * H], h = cell || Math.max(1, H / 5), N = [(box[2] - box[0]) / h, (box[3] - box[1]) / h, box[4] / h].map((x) => Math.max(4, Math.round(x)));
  const V = [[box[0], box[1], 0], [box[2], box[1], 0], [box[2], box[3], 0], [box[0], box[3], 0], [box[0], box[1], box[4]], [box[2], box[1], box[4]], [box[2], box[3], box[4]], [box[0], box[3], box[4]]];
  const C = 0.09, star = 0.41 * uRef / Math.log((10 + z0) / z0), k0 = star ** 2 / Math.sqrt(C), e0 = star ** 3 / (0.41 * (0.5 * H + z0)), nut = C * k0 * k0 / e0;
  const abl = `        flowDir         (1 0 0);\n        zDir            (0 0 1);\n        Uref            ${n(uRef)};\n        Zref            10;\n        z0              uniform ${n(z0)};\n        zGround         uniform 0;\n        d               uniform 0;\n`;
  const field = (name, dims, value, cls, b) => head(cls, name, '0') + `dimensions      ${dims};\n\ninternalField   uniform ${value};\n\nboundaryField\n{\n${Object.entries(b).map(([p, t]) => `    ${p}\n    {\n${t}    }\n`).join('')}}\n`;
  const type = (t, more = '') => `        type            ${t};\n${more}`, val = (x) => `        value           uniform ${x};\n`;
  const slip = { sides: type('slip'), top: type('slip') };
  const pts = []; for (let i = 0; i < sensors.n; i++) pts.push([...frame.to([sensors.pts[i * 3], sensors.pts[i * 3 + 1]]), sensors.pts[i * 3 + 2] - scene.ground]);
  const near = [lo[0] - H, lo[1] - H, 0, hi[0] + 3 * H, hi[1] + H, 1.5 * H];
  return [
    ['constant/triSurface/buildings.stl', stl(scene, frame)],
    ['constant/transportProperties', head('dictionary', 'transportProperties', 'constant') + 'transportModel  Newtonian;\n\nnu              [0 2 -1 0 0 0 0] 1.5e-05;\n'],
    ['constant/turbulenceProperties', head('dictionary', 'turbulenceProperties', 'constant') + 'simulationType  RAS;\n\nRAS\n{\n    RASModel        kEpsilon;\n    turbulence      on;\n    printCoeffs     on;\n}\n'],
    ['0/U', field('U', '[0 1 -1 0 0 0 0]', v3([uRef, 0, 0]), 'volVectorField', { inlet: type('atmBoundaryLayerInletVelocity', abl + val(v3([uRef, 0, 0]))), outlet: type('inletOutlet', '        inletValue      uniform (0 0 0);\n' + val(v3([uRef, 0, 0]))), ground: type('noSlip'), buildings: type('noSlip'), ...slip })],
    ['0/p', field('p', '[0 2 -2 0 0 0 0]', '0', 'volScalarField', { inlet: type('zeroGradient'), outlet: type('fixedValue', val(0)), ground: type('zeroGradient'), buildings: type('zeroGradient'), ...slip })],
    ['0/k', field('k', '[0 2 -2 0 0 0 0]', n(k0), 'volScalarField', { inlet: type('atmBoundaryLayerInletK', abl + val(n(k0))), outlet: type('inletOutlet', `        inletValue      uniform ${n(k0)};\n` + val(n(k0))), ground: type('kqRWallFunction', val(n(k0))), buildings: type('kqRWallFunction', val(n(k0))), ...slip })],
    ['0/epsilon', field('epsilon', '[0 2 -3 0 0 0 0]', n(e0), 'volScalarField', { inlet: type('atmBoundaryLayerInletEpsilon', abl + val(n(e0))), outlet: type('inletOutlet', `        inletValue      uniform ${n(e0)};\n` + val(n(e0))), ground: type('epsilonWallFunction', val(n(e0))), buildings: type('epsilonWallFunction', val(n(e0))), ...slip })],
    ['0/nut', field('nut', '[0 2 -1 0 0 0 0]', n(nut), 'volScalarField', { inlet: type('calculated', val(n(nut))), outlet: type('calculated', val(n(nut))), ground: type('atmNutkWallFunction', `        z0              uniform ${n(z0)};\n` + val(0)), buildings: type('nutkWallFunction', val(0)), ...slip })],
    ['system/blockMeshDict', head('dictionary', 'blockMeshDict', 'system') + `scale   1;\n\nvertices\n(\n${V.map((p) => '    ' + v3(p)).join('\n')}\n);\n\nblocks\n(\n    hex (0 1 2 3 4 5 6 7) (${N.join(' ')}) simpleGrading (1 1 1)\n);\n\nedges ();\n\nboundary\n(\n${[['inlet', 'patch', '(0 4 7 3)'], ['outlet', 'patch', '(1 2 6 5)'], ['ground', 'wall', '(0 3 2 1)'], ['top', 'patch', '(4 5 6 7)'], ['sides', 'patch', '(0 1 5 4) (3 7 6 2)']].map(([p, t, f]) => `    ${p}\n    {\n        type ${t};\n        faces ( ${f} );\n    }`).join('\n')}\n);\n`],
    ['system/snappyHexMeshDict', head('dictionary', 'snappyHexMeshDict', 'system') + `castellatedMesh true;\nsnap            true;\naddLayers       false;\n\ngeometry\n{\n    buildings.stl\n    {\n        type triSurfaceMesh;\n        name buildings;\n    }\n    near\n    {\n        type searchableBox;\n        min ${v3(near.slice(0, 3))};\n        max ${v3(near.slice(3))};\n    }\n    walkers\n    {\n        type searchableBox;\n        min ${v3([lo[0] - 0.5 * H, lo[1] - 0.5 * H, 0])};\n        max ${v3([hi[0] + H, hi[1] + 0.5 * H, 4])};\n    }\n}\n\ncastellatedMeshControls\n{\n    maxLocalCells 4000000;\n    maxGlobalCells 12000000;\n    minRefinementCells 10;\n    nCellsBetweenLevels 3;\n    features ();\n    refinementSurfaces { buildings { level (2 3); patchInfo { type wall; } } }\n    resolveFeatureAngle 30;\n    refinementRegions\n    {\n        near { mode inside; levels ((1e15 1)); }\n        walkers { mode inside; levels ((1e15 3)); }\n    }\n    locationInMesh ${v3([box[0] + 1.37 * h, box[1] + 1.41 * h, box[4] - 1.33 * h])};\n    allowFreeStandingZoneFaces true;\n}\n\nsnapControls\n{\n    nSmoothPatch 3;\n    tolerance 2.0;\n    nSolveIter 50;\n    nRelaxIter 5;\n    nFeatureSnapIter 10;\n    implicitFeatureSnap true;\n    explicitFeatureSnap false;\n    multiRegionFeatureSnap false;\n}\n\naddLayersControls\n{\n    relativeSizes true;\n    layers {}\n    expansionRatio 1.2;\n    finalLayerThickness 0.5;\n    minThickness 0.1;\n    nGrow 0;\n    featureAngle 60;\n    nRelaxIter 3;\n    nSmoothSurfaceNormals 1;\n    nSmoothNormals 3;\n    nSmoothThickness 10;\n    maxFaceThicknessRatio 0.5;\n    maxThicknessToMedialRatio 0.3;\n    minMedianAxisAngle 90;\n    nBufferCellsNoExtrude 0;\n    nLayerIter 50;\n}\n\nmeshQualityControls\n{\n    maxNonOrtho 65;\n    maxBoundarySkewness 20;\n    maxInternalSkewness 4;\n    maxConcave 80;\n    minVol 1e-13;\n    minTetQuality 1e-15;\n    minArea -1;\n    minTwist 0.02;\n    minDeterminant 0.001;\n    minFaceWeight 0.05;\n    minVolRatio 0.01;\n    minTriangleTwist -1;\n    nSmoothScale 4;\n    errorReduction 0.75;\n}\n\nwriteFlags ();\nmergeTolerance 1e-6;\n`],
    ['system/controlDict', head('dictionary', 'controlDict', 'system') + `application     simpleFoam;\nstartFrom       startTime;\nstartTime       0;\nstopAt          endTime;\nendTime         ${end};\ndeltaT          1;\nwriteControl    timeStep;\nwriteInterval   ${end};\npurgeWrite      2;\nwriteFormat     ascii;\nwritePrecision  7;\nrunTimeModifiable true;\n\nlibs (atmosphericModels);\n\nfunctions\n{\n    pedestrian\n    {\n        type            sets;\n        libs            (sampling);\n        writeControl    onEnd;\n        interpolationScheme cellPoint;\n        setFormat       raw;\n        fields          (U);\n        sets\n        {\n            points\n            {\n                type    cloud;\n                axis    xyz;\n                points  #include "pedestrianPoints";\n            }\n        }\n    }\n}\n`],
    ['system/pedestrianPoints', `(\n${pts.map((p) => v3(p)).join('\n')}\n)\n`],
    ['system/fvSchemes', head('dictionary', 'fvSchemes', 'system') + 'ddtSchemes { default steadyState; }\ngradSchemes { default cellLimited Gauss linear 1; }\ndivSchemes\n{\n    default none;\n    div(phi,U) bounded Gauss linearUpwind grad(U);\n    div(phi,k) bounded Gauss limitedLinear 1;\n    div(phi,epsilon) bounded Gauss limitedLinear 1;\n    div((nuEff*dev2(T(grad(U))))) Gauss linear;\n}\nlaplacianSchemes { default Gauss linear limited corrected 0.5; }\ninterpolationSchemes { default linear; }\nsnGradSchemes { default limited corrected 0.5; }\nwallDist { method meshWave; }\n'],
    ['system/fvSolution', head('dictionary', 'fvSolution', 'system') + 'solvers\n{\n    p { solver GAMG; smoother GaussSeidel; tolerance 1e-7; relTol 0.05; }\n    "(U|k|epsilon)" { solver smoothSolver; smoother symGaussSeidel; tolerance 1e-8; relTol 0.1; }\n}\n\nSIMPLE\n{\n    consistent yes;\n    nNonOrthogonalCorrectors 1;\n    residualControl { p 1e-4; U 1e-5; "(k|epsilon)" 1e-5; }\n}\n\nrelaxationFactors\n{\n    equations { U 0.8; "(k|epsilon)" 0.7; }\n}\n'],
    ['Allrun', '#!/bin/sh\nset -e\ncd "${0%/*}"\nblockMesh > log.blockMesh 2>&1\nsnappyHexMesh -overwrite > log.snappyHexMesh 2>&1\ncheckMesh > log.checkMesh 2>&1 || true\nsimpleFoam > log.simpleFoam 2>&1\n'],
  ].map(([p, t]) => [slug(azimuth) + '/' + p, t]);
}

export function foamFiles(scene, { directions, ...o }) {
  const out = directions.flatMap((azimuth) => foamCase(scene, { azimuth, ...o }));
  out.push(['Allrun', `#!/bin/sh\nset -e\ncd "\${0%/*}"\nfor d in ${directions.map(slug).join(' ')}; do echo "$d"; sh "$d/Allrun"; done\n`]);
  out.push(['README.txt', `BimCraft wind study for OpenFOAM (written for the openfoam.com releases, v2112 or later)\n\nNOT YET CHECKED BY RUNNING OpenFOAM: read the case files before relying on them.\n\nRun:      sh Allrun        (or sh dir000/Allrun for one direction)\nResults:  dirNNN/postProcessing/pedestrian/<time>/points_U.xy\nBack:     in BimCraft, Environment > Wind > Read OpenFOAM results, choose those files. Keep the folder name dirNNN: it says which direction the file belongs to.\n\nMetres. The geometry of each direction is turned so the wind blows along +X; the ground is z = 0. Wind at 10 m: ${o.uRef ?? 5} m/s, roughness length ${o.z0} m.\n`]);
  return out;
}

export function readSamples(text) {
  const out = [];
  for (const l of String(text).split(/\r?\n/)) { if (!l.trim() || l.trim()[0] === '#') continue; const p = l.trim().split(/[\s,]+/).map(Number); if (p.length >= 6 && p.slice(0, 6).every(Number.isFinite)) out.push(...p.slice(0, 6)); }
  if (!out.length) throw Object.assign(new Error('no samples'), { code: 'foam_format' });
  return Float64Array.from(out);
}

export function matchSamples(rows, sensors, frame, ground, uRef, tol = 0.6) {
  const cell = 1, key = (x, y) => Math.floor(x / cell) + ',' + Math.floor(y / cell), map = new Map(), out = new Float32Array(sensors.n).fill(NaN);
  for (let i = 0; i < rows.length; i += 6) { const k = key(rows[i], rows[i + 1]); if (!map.has(k)) map.set(k, []); map.get(k).push(i); }
  for (let s = 0; s < sensors.n; s++) {
    const [x, y] = frame.to([sensors.pts[s * 3], sensors.pts[s * 3 + 1]]), z = sensors.pts[s * 3 + 2] - ground;
    let best = tol;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const i of map.get(key(x + a * cell, y + b * cell)) || []) { const d = Math.hypot(rows[i] - x, rows[i + 1] - y, rows[i + 2] - z); if (d < best) { best = d; out[s] = Math.hypot(rows[i + 3], rows[i + 4], rows[i + 5]) / uRef; } }
  }
  return out;
}
