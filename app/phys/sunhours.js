/* SPDX-License-Identifier: Apache-2.0 */
/**
 * sunhours.js — hours of sun on each cell through a day. DOM-free.
 *
 *   await sunHours(rays, sensors, day, opts) → { hours, longest (Float32Array, h), bits, dirs (the day's steps with the sun up), day }     day = sunpath.js daySuns
 *   hoursOf(bits, D, n, day) → { hours, longest }         total, and the longest run without a break
 *   sunAtStep(result, i, k) → bool | null                 cell i at step k of the day (null: the sun is down)
 *   await roomSun(rays, rooms, day, opts) → [{ room, hours, window }]     the sun that reaches any point of any window of each room (glass outside)
 */
import { bit } from './rays.js';
import { windowPoints } from './sensors.js';

export async function sunHours(rays, sensors, day, opts = {}) {
  const steps = day.suns.map((s, k) => k).filter((k) => day.suns[k].up), dirs = steps.flatMap((k) => day.suns[k].dir);
  const bits = await rays.visible(sensors, dirs, opts);
  return { ...hoursOf(bits, steps.length, sensors.n, { ...day, steps }), bits, steps, day };
}

export function hoursOf(bits, D, n, { step, steps }) {
  const hours = new Float32Array(n), longest = new Float32Array(n), dt = step / 60;
  for (let i = 0; i < n; i++) {
    let run = 0, best = 0, sum = 0;
    for (let k = 0; k < D; k++) {
      if (k && steps && steps[k] !== steps[k - 1] + 1) run = 0;
      if (bit(bits, D, i, k)) { run++; sum++; if (run > best) best = run; } else run = 0;
    }
    hours[i] = sum * dt; longest[i] = best * dt;
  }
  return { hours, longest };
}

export function sunAtStep(r, i, k) { const j = r.steps.indexOf(k); return j < 0 ? null : !!bit(r.bits, r.steps.length, i, j); }

export async function roomSun(rays, rooms, day, opts = {}) {
  const P = windowPoints(rooms), r = await sunHours(rays, P, day, opts), D = r.steps.length, out = new Map(rooms.map((x) => [x, { room: x, hours: 0, window: null, any: new Uint8Array(D) }]));
  for (let i = 0; i < P.n; i += 9) {
    const { room, window } = P.win[i], o = out.get(room);
    let n = 0;
    for (let k = 0; k < D; k++) { let on = 0; for (let j = i; j < i + 9 && !on; j++) on = bit(r.bits, D, j, k); if (on) { n++; o.any[k] = 1; } }
    if (n && (!o.window || n > o.best)) { o.best = n; o.window = window; }
  }
  return [...out.values()].map((o) => ({ room: o.room, window: o.window, hours: o.any.reduce((s, x) => s + x, 0) * day.step / 60 }));
}
