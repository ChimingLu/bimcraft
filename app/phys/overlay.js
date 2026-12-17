/* SPDX-License-Identifier: Apache-2.0 */
/**
 * overlay.js — an environment map drawn over the 3D view: coloured cells, lines, a legend that reads the value under the pointer, and the same legend in pictures.
 *
 *   createOverlay({ viewer(), place(p mm) → scene, wrap (the element over the view), t }) → overlay
 *   overlay.show({ map: { tris, cell }, values, ramp | classes (words, with colors [[r, g, b]] of their own), range, unit, title, cond, lines: [{ pts, v }], digits, north: [x, y], at: [x, y, z] })
 *   overlay.neighbours([tris]) the site file's buildings, see-through ([] removes them) · overlay.hide() · overlay.on · overlay.setOpacity(x) · overlay.draw(g, r)   for viewimage.js drawOverlay
 */
import * as THREE from 'three';
import { el } from '../ui-util.js';
import { RAMPS, CLASSES, colorAt, css } from './palette.js';

export function createOverlay({ viewer, place, wrap, t }) {
  let group = null, now = null, mesh = null, legend = null, spot = null, opacity = 0.92, canvas = null, frame = 0;
  const fmt = (v, d) => (Number.isFinite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: 0 }) : '–');
  const paint = (s, v) => (s.classes ? s.colors?.[v] ?? CLASSES[Math.min(CLASSES.length - 1, s.classes.length === 2 ? v * 4 : v)] : colorAt(s.ramp, (v - s.range[0]) / (s.range[1] - s.range[0])));
  const word = (s, v) => (!Number.isFinite(v) ? '–' : s.classes ? s.classes[v] : fmt(v, s.digits) + (s.unit ? ' ' + s.unit : ''));

  function clear() {
    const v = viewer();
    if (group) { group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); }); v?.scene.remove(group); }
    group = mesh = null;
    legend?.remove(); legend = spot = null; now = null;
    canvas?.removeEventListener('pointermove', move); canvas = null;
  }
  function move(e) {
    if (frame || !mesh || e.buttons) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const v = viewer(); if (!v || !mesh || !canvas) return;
      const b = canvas.getBoundingClientRect(), ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2((e.clientX - b.left) / b.width * 2 - 1, 1 - (e.clientY - b.top) / b.height * 2), v.camera);
      const hit = ray.intersectObject(mesh, false)[0];
      if (spot) spot.textContent = hit ? t('phys.legend.here', { value: word(now, now.values[now.faces[hit.faceIndex]]) }) : t('phys.legend.point');
    });
  }
  function matrix() {   // scene metres → world, from three moved axes
    const o = place([0, 0, 0]), x = place([1000, 0, 0]), y = place([0, 1000, 0]), z = place([0, 0, 1000]), c = (p) => p.map((v, i) => v - o[i]);
    return new THREE.Matrix4().makeBasis(new THREE.Vector3(...c(x)), new THREE.Vector3(...c(y)), new THREE.Vector3(...c(z))).setPosition(...o);
  }
  function show(s) {
    clear();
    const v = viewer(); if (!v) return;
    now = { digits: 1, ...s };
    group = new THREE.Group(); group.name = 'phys'; group.matrixAutoUpdate = false; group.matrix.copy(matrix());
    if (s.map) {
      const T = s.map.tris, n = T.length / 9, pos = [], col = [], faces = [], base = s.at || [T[0], T[1], T[2]];
      for (let f = 0; f < n; f++) { const val = s.values[s.map.cell[f]]; if (!Number.isFinite(val)) continue; const c = new THREE.Color().setRGB(...paint(now, val), THREE.SRGBColorSpace); faces.push(s.map.cell[f]); for (let k = 0; k < 9; k++) pos.push(T[f * 9 + k] - base[k % 3]); for (let k = 0; k < 3; k++) col.push(c.r, c.g, c.b); }
      now.faces = faces;
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false, transparent: opacity < 1, opacity, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
      mesh.position.set(...base); mesh.renderOrder = 5; group.add(mesh);
    }
    if (s.lines?.length) {
      const pos = [], col = [];
      for (const l of s.lines) for (let i = 3; i < l.pts.length; i += 3) { for (const j of [i - 3, i]) { pos.push(l.pts[j], l.pts[j + 1], l.pts[j + 2]); const c = new THREE.Color().setRGB(...paint(now, l.v[j / 3]), THREE.SRGBColorSpace); col.push(c.r, c.g, c.b); } }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      group.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, toneMapped: false })));
    }
    v.scene.add(group); group.updateMatrixWorld(true); v.render();
    spot = el('p', { className: 'ph-legend-spot', 'aria-live': 'off' }, t('phys.legend.point'));
    legend = el('div', { className: 'ph-legend', 'data-phys-legend': '' }, el('p', { className: 'ph-legend-title' }, s.title),
      s.classes ? el('ul', { className: 'ph-legend-classes' }, ...s.classes.map((w, i) => { const li = el('li', {}, el('i', {}), w); li.firstChild.style.background = css(paint(now, i)); return li; }))
        : el('div', {}, bar(now), el('div', { className: 'ph-legend-ticks' }, ...ticks(now).map((x) => el('span', {}, fmt(x, now.digits)))), s.unit ? el('p', { className: 'ph-legend-unit' }, s.unit) : null),
      el('p', { className: 'ph-legend-cond' }, s.cond), s.map ? spot : null);
    wrap.append(legend);
    canvas = v.renderer.domElement; canvas.addEventListener('pointermove', move);
  }
  let ghost = null;
  function neighbours(list) {   // the neighbours read from a site file, drawn see-through: [tris] in scene metres
    const v = viewer(); if (ghost) { ghost.geometry.dispose(); ghost.material.dispose(); ghost.parent?.remove(ghost); ghost = null; }
    const n = list.reduce((k, x) => k + x.length, 0);
    if (v && n) {
      const pos = new Float32Array(n), m = matrix(), p = new THREE.Vector3(); let at = 0;
      for (const T of list) for (let i = 0; i < T.length; i += 3) { p.set(T[i], T[i + 1], T[i + 2]).applyMatrix4(m).toArray(pos, at); at += 3; }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.computeVertexNormals();
      ghost = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0x9aa3ad, transparent: true, opacity: 0.55, side: THREE.DoubleSide })); ghost.name = 'phys-neighbours'; v.scene.add(ghost);
    }
    v?.render();
  }
  const ticks = (s) => [0, 0.25, 0.5, 0.75, 1].map((f) => s.range[0] + f * (s.range[1] - s.range[0]));
  const stops = (s) => (RAMPS[s.ramp] || []).map(css);
  function bar(s) { const d = el('div', { className: 'ph-legend-bar' }); d.style.background = `linear-gradient(to right, ${stops(s).join(', ')})`; return d; }   // i18n-ignore: CSS

  function wrapText(g, text, width) { const out = []; let line = ''; for (const ch of String(text).split(/(?<=[\s，、；。])|(?=[一-鿿])/)) { if (line && g.measureText(line + ch).width > width) { out.push(line.trim()); line = ch; } else line += ch; } if (line.trim()) out.push(line.trim()); return out; }
  function draw(g, r) {
    if (!now) return;
    const v = viewer(), W = 270 * r, pad = 12 * r, x = 14 * r, font = (px, b = '') => { g.font = `${b} ${px * r}px system-ui, sans-serif`; };   // i18n-ignore: a font
    font(11); const cond = wrapText(g, now.cond || '', W - 2 * pad);
    font(13, '600'); const title = wrapText(g, now.title, W - 2 * pad);
    const H = pad * 2 + title.length * 17 * r + (now.classes ? now.classes.length * 17 * r : 52 * r) + cond.length * 14 * r + 6 * r, y = g.canvas.height - H - 14 * r;
    g.fillStyle = 'rgba(255,255,255,.94)'; g.fillRect(x, y, W, H); g.strokeStyle = '#8a8f98'; g.lineWidth = r; g.strokeRect(x, y, W, H);
    let yy = y + pad; g.textBaseline = 'top'; g.fillStyle = '#111418';
    for (const l of title) { font(13, '600'); g.fillText(l, x + pad, yy); yy += 17 * r; }
    if (now.classes) now.classes.forEach((w, i) => { g.fillStyle = css(paint(now, i)); g.fillRect(x + pad, yy + 1 * r, 12 * r, 12 * r); g.fillStyle = '#111418'; font(11.5); g.fillText(w, x + pad + 18 * r, yy + 1 * r); yy += 17 * r; });
    else {
      const G = g.createLinearGradient(x + pad, 0, x + W - pad, 0), c = stops(now); c.forEach((k, i) => G.addColorStop(i / (c.length - 1), k)); g.fillStyle = G; g.fillRect(x + pad, yy + 4 * r, W - 2 * pad, 12 * r); g.fillStyle = '#111418'; font(11);
      if (now.unit) g.fillText(now.unit, x + pad, yy + 34 * r);
      ticks(now).forEach((k, i) => { g.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center'; g.fillText(fmt(k, now.digits), x + pad + (W - 2 * pad) * i / 4, yy + 20 * r); }); g.textAlign = 'left'; yy += 52 * r;
    }
    g.fillStyle = '#444b55'; for (const l of cond) { font(11); g.fillText(l, x + pad, yy + 4 * r); yy += 14 * r; }
    if (now.north && v) {   // north as it lies on the ground in this view
      const o = new THREE.Vector3(...place([0, 0, 0])), n = new THREE.Vector3(...place([now.north[0] * 1000, now.north[1] * 1000, 0])).sub(o), c = v.controls.target.clone(), a = c.clone().project(v.camera), b = c.clone().add(n.multiplyScalar(v.camera.position.distanceTo(c) * 0.05)).project(v.camera);
      const s = g.canvas, dx = (b.x - a.x) * s.width, dy = (a.y - b.y) * s.height, l = Math.hypot(dx, dy) || 1, ux = dx / l, uy = dy / l, cx = s.width - 46 * r, cy = s.height - 50 * r, L = 24 * r;
      g.fillStyle = 'rgba(255,255,255,.94)'; g.beginPath(); g.arc(cx, cy, 36 * r, 0, 7); g.fill(); g.strokeStyle = '#8a8f98'; g.stroke();
      g.strokeStyle = g.fillStyle = '#111418'; g.lineWidth = 2 * r; g.beginPath(); g.moveTo(cx - ux * L * 0.8, cy - uy * L * 0.8); g.lineTo(cx + ux * L * 0.5, cy + uy * L * 0.5); g.stroke();
      g.beginPath(); g.moveTo(cx + ux * L * 0.75, cy + uy * L * 0.75); g.lineTo(cx + ux * L * 0.25 - uy * 5 * r, cy + uy * L * 0.25 + ux * 5 * r); g.lineTo(cx + ux * L * 0.25 + uy * 5 * r, cy + uy * L * 0.25 - ux * 5 * r); g.fill();
      font(11, '700'); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t('phys.north'), cx + ux * L * 1.15, cy + uy * L * 1.15); g.textAlign = 'left';
    }
  }
  return {
    show, draw, neighbours, get on() { return !!now; }, get state() { return now; },
    hide() { const v = viewer(); const had = !!group; clear(); if (had) v?.render(); },
    setOpacity(x) { opacity = x; if (mesh) { mesh.material.opacity = x; mesh.material.transparent = x < 1; mesh.material.needsUpdate = true; viewer()?.render(); } },
  };
}
