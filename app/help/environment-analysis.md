---
title: Study sun, radiation, wind and comfort round a building
summary: The Environment tab maps hours of sun, solar radiation, wind and outdoor comfort on the model, checks the winter-solstice sunlight rule of Taiwan as a design aid, works out natural ventilation, and compares design variants.
section: tasks
order: 49
keywords: environment, sun, sunlight, shadow, winter solstice, solar radiation, insolation, irradiation, epw, weather file, wind, cfd, lattice boltzmann, openfoam, pedestrian wind, comfort, utci, pmv, ppd, adaptive, natural ventilation, air change, wind rose, nen 8100, lawson, variants, comparison, report
---

The {{ui:Environment}} tab in the right panel studies the open model in its surroundings. The active model is the design; every other open, visible model counts as a neighbour. Everything is worked out on your computer, nothing is written into the model and nothing is uploaded.

:::warning
Everything in this tab is **a design aid**, for comparing designs early. It is not a permit, code or environmental-impact document.
:::

## Set up

1. Open an IFC model and the {{ui:Environment}} tab.
2. Under {{ui:Project settings}}, pick the place if the model has no latitude and longitude. Nothing about the sun is calculated without one.
3. Open a weather file (EPW) for a year of radiation, wind comfort or outdoor comfort. BimCraft has none of its own and downloads none.
4. Add the neighbours: open them as further models, or bring a site file (`.ccsite.json`). Without them the result is for empty surroundings.

## Sun and shadow

{{ui:Calculate sun hours}} colours the ground, or the walls and roofs, with the hours of direct sun of the chosen day: the total, and the longest run without a break. Drag the slider to see the shadow at any moment. {{ui:Sun into rooms}} lists, for each room, whether the sun reaches a window.

The **winter-solstice check** follows the plan construction in the official figures of Article 39-1 of Taiwan's building design rules: the parts of the building above 21 m, the sun's directions from 7:00 to 17:00 at 23.5° north, and the places with less than one hour. The text of the rule does not say whether the hour is a total or unbroken; BimCraft reads it as a total from the figures. Your architect confirms the zoning, the exceptions and the reading.

## Solar radiation

The energy in kWh/m² on walls, roofs or the ground over the months you choose: direct sun, sky (the Perez model) and light off the ground. Light reflected between buildings is left out. Untick {{ui:Include shading devices}} and calculate again to see what the shades do. Without a weather file the year is taken as cloudless, which is an upper bound.

## Wind

{{ui:Calculate wind}} runs the air round the buildings for each direction with the lattice Boltzmann method, on the graphics card when the browser offers WebGPU, else on the processor with a coarser grid. The map shows the **speed ratio** at 1.5 m: the wind there as a share of the wind at 10 m. Eight or sixteen directions and a weather file also give the year's comfort classes (NEN 8100 or Lawson).

Use it to compare designs, not for wind speeds:

- The cells are even and about a metre or more, so a person's height is often one cell.
- The approaching wind is steady: no gusts.
- The calm zone behind a building comes out longer than in reality.

For absolute speeds use OpenFOAM or a wind tunnel. {{ui:Export OpenFOAM cases}} writes one case a direction; these files have not yet been checked by running OpenFOAM, so read them first.

**Natural ventilation** balances the air through windows and open inside doors, driven by wind and by warm air rising, and gives each room's air changes an hour.

## Comfort

Outdoors, the map shows **UTCI**: the air temperature that would feel the same, from the weather file, the sun and shade at each place, and the calculated wind (or the weather file's, when no wind has been calculated). Indoors, PMV, PPD and the adaptive range are worked out for the temperatures you type; there is no building heat simulation.

## Compare designs and export

Save a design as a variant, change the model, calculate again and save the next. Tick variants to see their figures side by side; a star marks figures made under different conditions. {{ui:Show difference}} colours what changed. Pictures, a PDF report and a CSV carry their conditions with them.

## When the model changes

Results made before a change stay on screen with a note that they are out of date. Calculate again.
