/* SPDX-License-Identifier: Apache-2.0 */
/**
 * sunpath.js — the sun through a day, in the model's plan axes. DOM-free. The position is render/sun.js (NOAA's equations).
 *
 *   sunDir(site, { month, day, hour, tz, year }) → { dir: [x, y, z] (unit, toward the sun), altitude, azimuth, up }    site = { lat, lon, north: [x, y] }
 *   daySuns(site, { month, day, from, to, step (minutes), tz }) → { step, times: [h], suns: [sunDir…] }                one sample in the middle of every step
 *   dayLength(site, { month, day, tz }) → hours between sunrise and sunset (geometric: the sun's centre, no refraction)
 *   PLACES   the middle of each Taiwan county and city, for a model that has no latitude and longitude
 */
import { sunPosition } from '../render/sun.js';

export const PLACES = Object.freeze([
  ['taipei', 25.04, 121.56], ['new-taipei', 25.01, 121.46], ['keelung', 25.13, 121.74], ['taoyuan', 24.99, 121.3], ['hsinchu', 24.8, 120.97], ['miaoli', 24.56, 120.82],
  ['taichung', 24.16, 120.65], ['changhua', 24.08, 120.54], ['nantou', 23.9, 120.69], ['yunlin', 23.7, 120.53], ['chiayi', 23.48, 120.45], ['tainan', 22.99, 120.19],
  ['kaohsiung', 22.63, 120.3], ['pingtung', 22.67, 120.49], ['yilan', 24.75, 121.75], ['hualien', 23.98, 121.6], ['taitung', 22.76, 121.14], ['penghu', 23.57, 119.58],
  ['kinmen', 24.43, 118.32], ['lienchiang', 26.16, 119.95],
]);

export function sunDir(site, { month, day, hour, tz = Math.round(site.lon / 15), year = 2026 }) {
  const s = sunPosition({ month, day, hour, lat: site.lat, lon: site.lon, tz, year });
  const N = site.north || [0, 1], E = [N[1], -N[0]];
  return { dir: [E[0] * s.dir[0] + N[0] * s.dir[1], E[1] * s.dir[0] + N[1] * s.dir[1], s.dir[2]], altitude: s.altitude, azimuth: s.azimuth, up: s.up };
}

export function daySuns(site, { month, day, from = 0, to = 24, step = 10, tz, year } = {}) {
  const times = [], suns = [], dt = step / 60;
  for (let h = from + dt / 2; h < to - 1e-9; h += dt) { times.push(h); suns.push(sunDir(site, { month, day, hour: h, tz, year })); }
  return { step, times, suns };
}

export function dayLength(site, { month, day, tz } = {}) {
  let n = 0;
  const step = 0.5;
  for (let m = step / 2; m < 1440; m += step) if (sunDir(site, { month, day, hour: m / 60, tz }).up) n++;
  return n * step / 60;
}
