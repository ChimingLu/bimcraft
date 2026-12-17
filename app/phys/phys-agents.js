/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file — tool names, descriptions and results are read by the assistant program, not shown to the person (AGENTS-SPEC §5). */
/**
 * phys-agents.js — the Environment tab as tools for the person's assistant, written to the AI tool contract (docs/AI-CONNECT-SPEC.md § 2): read-only, bounded inputs,
 * errors that say what to try next. Each tool runs the SAME functions as the panel (study.js). The weather file and the wind field come from the panel, where the person
 * opened or calculated them: a tool never asks the network for either.
 *
 *   physTools(env) → [tool definitions]      env = { ed(), phys() (the mounted panel, or null) }
 *
 *   sun_hours          read   hours of sun on the ground or the facades for one day, and whether the sun reaches each room
 *   solar_radiation    read   kWh/m² over months on walls and roofs, by orientation and storey
 *   outdoor_comfort    read   UTCI round the building over months and hours (needs a weather file)
 *   wind_results       read   the wind field last calculated in the panel: speed ratios by direction, comfort classes
 */
import { ToolError } from '../host.js';
import { createStudy, siteFacts } from './study.js';

const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const num = (description, minimum, maximum, extra = {}) => ({ type: 'number', description, minimum, maximum, ...extra });
const int = (description, minimum, maximum, extra = {}) => ({ ...num(description, minimum, maximum, extra), type: 'integer' });
const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const AID = 'Design aid for comparing designs, not a code check or a permit document.';
const PLACE = { latitude: num('Latitude in degrees, when the model has none.', -90, 90), longitude: num('Longitude in degrees, when the model has none.', -180, 180) };
const figures = (r) => r.metrics.map((m) => ({ id: m.id, value: r2(m.value), unit: m.unit }));

export function physTools(env) {
  const panel = () => env.phys?.() || null;
  async function study(a) {
    const ed = env.ed(); if (!ed) throw new ToolError('not_open', 'No IFC model is open in BimCraft.', { next: ['Open a model, then call this tool again.'] });
    const f = siteFacts(ed.W, ed.api, ed.mid), epw = panel()?.state.epw || null, typed = a.latitude !== undefined && a.longitude !== undefined;
    const lat = typed ? a.latitude : f.lat ?? epw?.lat ?? null, lon = typed ? a.longitude : f.lon ?? epw?.lon ?? null;
    if (lat === null) throw new ToolError('needs_person', 'The model has no latitude and longitude.', { next: ['Ask the person where the site is, then call again with latitude and longitude.'] });
    try { return { epw, st: createStudy({ W: ed.W, parts: [{ api: ed.api, mid: ed.mid, M: null }], site: { lat, lon, north: f.north, elevation: f.elevation }, tz: !typed && f.lat === null && epw ? epw.tz : null, outline: f.outline }) }; } catch (e) {
      if (e.code === 'empty') throw new ToolError('not_found', 'The model has no shapes to study.', { next: ['Draw or open a building, then call again.'] });
      throw e;
    }
  }
  return [
    {
      name: 'sun_hours', group: 'read', untrusted: true, title: 'Hours of sun',
      description: 'Hours of direct sun in one day on the ground round the open model or on its walls and roofs (total and longest unbroken), and for each room whether the sun reaches a window. Other open models and neighbours loaded in the panel are not included. ' + AID,
      inputSchema: obj({ month: int('Month (default 12).', 1, 12, { default: 12 }), day: int('Day of the month (default 21).', 1, 31, { default: 21 }), fromHour: num('From this hour, standard time (default 8).', 0, 23.5, { default: 8 }), toHour: num('To this hour (default 16).', 0.5, 24, { default: 16 }), on: { type: 'string', enum: ['ground', 'facade'], description: 'Where to measure (default ground).', default: 'ground' }, spacingM: num('Cell size in metres (default 2).', 1, 20, { default: 2 }), ...PLACE }),
      run: async (a) => {
        const { st } = await study(a), o = { month: a.month ?? 12, day: a.day ?? 21 }, from = a.fromHour ?? 8, to = a.toHour ?? 16;
        if (to <= from) throw new ToolError('invalid_argument', 'toHour must be later than fromHour.', { next: ['Call again with a later toHour.'] });
        const r = await st.sun({ ...o, from, to, on: a.on ?? 'ground', spacing: a.spacingM ?? 2 }), q = await st.roomSun(o);
        return { conditions: { ...r.cond, latitude: st.site.lat, longitude: st.site.lon }, figures: figures(r), roomFigures: figures(q), rooms: q.rooms.slice(0, 100).map((x) => ({ room: x.name, storey: x.storey, windows: x.windows, sunHours: r2(x.hours) })), note: AID };
      },
    },
    {
      name: 'solar_radiation', group: 'read', untrusted: true, title: 'Solar radiation on walls and roofs',
      description: 'Solar radiation added up over a range of months on the open model\'s walls and roofs, in kWh/m², by orientation and storey, with the sunniest places. Uses the weather file open in the Environment tab; without one, a cloudless year, which is an upper bound. ' + AID,
      inputSchema: obj({ fromMonth: int('First month (default 1).', 1, 12, { default: 1 }), toMonth: int('Last month (default 12; may be before the first to wrap round the year).', 1, 12, { default: 12 }), shades: { type: 'boolean', description: 'Count shading devices (default true).', default: true }, spacingM: num('Cell size in metres (default 2).', 1, 20, { default: 2 }), ...PLACE }),
      run: async (a) => {
        const { st, epw } = await study(a), r = await st.solar({ epw, months: [a.fromMonth ?? 1, a.toMonth ?? 12], on: 'facade', spacing: a.spacingM ?? 2, shades: a.shades ?? true });
        return { conditions: r.cond, weather: epw ? 'weather file' : 'cloudless sky: an upper bound', figures: figures(r), faces: r.groups.map((g) => ({ face: g.key, areaM2: r2(g.area), meanKWhM2: r2(g.mean), highestKWhM2: r2(g.peak) })), storeys: r.storeys.slice(0, 100).map((g) => ({ storey: g.key, areaM2: r2(g.area), meanKWhM2: r2(g.mean) })), sunniest: r.hot.slice(0, 5).map((h) => ({ element: h.name, kWhM2: r2(h.value) })), note: AID };
      },
    },
    {
      name: 'outdoor_comfort', group: 'read', untrusted: true, title: 'Outdoor comfort (UTCI)',
      description: 'The outdoor thermal climate (UTCI) at walking height round the open model over months and hours of the day. Needs the weather file the person opens in the Environment tab; uses the weather file\'s wind, without the buildings\' effect on it. ' + AID,
      inputSchema: obj({ fromMonth: int('First month (default 6).', 1, 12, { default: 6 }), toMonth: int('Last month (default 9).', 1, 12, { default: 9 }), fromHour: int('From this hour (default 8).', 0, 23, { default: 8 }), toHour: int('To this hour (default 18).', 1, 24, { default: 18 }), ...PLACE }),
      run: async (a) => {
        const { st, epw } = await study(a);
        if (!epw) throw new ToolError('needs_person', 'No weather file is open.', { next: ['Ask the person to open an EPW weather file in the Environment tab, then call again.'] });
        const r = await st.comfort({ epw, months: [a.fromMonth ?? 6, a.toMonth ?? 9], hours: [a.fromHour ?? 8, a.toHour ?? 18], spacing: 3 });
        return { conditions: r.cond, figures: figures(r), note: AID };
      },
    },
    {
      name: 'wind_results', group: 'read', untrusted: true, title: 'Wind results from the panel',
      description: 'The wind field last calculated in the Environment tab: mean and highest speed ratio at walking height (wind at 10 m = 1) for each direction, and the year\'s comfort classes when a weather file is open. Does not calculate: the person starts that in the panel. For comparing designs only, never absolute wind speeds.',
      inputSchema: obj({}),
      run: async () => {
        const s = panel()?.state, r = s?.res.wind;
        if (!r) throw new ToolError('needs_person', 'No wind field has been calculated.', { next: ['Ask the person to open the Environment tab, choose the directions and click Calculate wind.'] });
        const out = r.layers.map((l) => { const v = [...l.values].filter(Number.isFinite).sort((x, y) => x - y); return { windFromDegrees: l.dir, meanRatio: r2(v.reduce((p, x) => p + x, 0) / v.length), highestRatio99: r2(v[Math.floor(v.length * 0.99)]) }; });
        return { outOfDate: !!s.stale || s.study?.hash !== r.hash, conditions: { ...r.cond, warnings: r.warn }, directions: out, year: s.res.windyear ? { criterion: s.res.windyear.cond.criteria, figures: figures(s.res.windyear) } : null, note: 'Quick calculation with even cells: ' + AID };
      },
    },
  ];
}
