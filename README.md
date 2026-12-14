# Star Technology Planner

A production planner for the [Star Technology](https://github.com/StarT-Dev-Team/Star-Technology)
modpack (Minecraft 1.20.1, GregTech CEu Modern). Pick an item and how much of it you want; the
planner draws the machines as a graph and works out machine counts, power and raw materials.

NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.
This is a free fan tool, not affiliated with the StarT Dev Team or any mod author.

## What it does

- Knows every recipe in the pack (about 73,000) and every item and fluid, with in-game icons.
- Each machine in the graph is a small machine GUI: inputs, outputs, how many you need, its tier.
- Click any input to choose how to make it. Recipes are listed simplest first, judged by the
  voltage tier and number of steps needed to reach them from raw materials.
- GregTech power maths: voltage tiers, overclocking (4x power for 2x speed, or perfect
  overclocks), blast furnace coils, chanced outputs with tier boost, parallel recipes, steam
  machines.
- Summary of average EU/t, peak amps per voltage tier, supplies, leftovers and machines to build.
- Plans are saved in the browser and can be shared as a link.

## Run it

```
npm install
npm run dev
```

Then open http://localhost:3000. `npm run build` writes a fully static site to `out/`, which any
static host can serve. Set `NEXT_PUBLIC_BASE_PATH` (for example `/st-production-planer`) when the
site lives under a sub-path.

The app needs the dataset in `public/data/`. It is generated from the game; see
[scripts/game-export/README.md](scripts/game-export/README.md).

## Layout

| Path | What it holds |
| --- | --- |
| `scripts/build-data.mjs` | Turns the in-game export into `public/data/` |
| `scripts/game-export/` | Export script for the game and the export instructions |
| `scripts/dev/` | Small tools: check the solver, take screenshots, measure frame rate |
| `src/lib/data/dataset.ts` | Loads and indexes the dataset in the browser |
| `src/lib/gt.ts` | Voltage tiers, overclocking, coils |
| `src/lib/planner/` | Plan model, machine setup, solver, recipe ranking, saved state |
| `src/components/planner/` | Graph canvas, machine nodes, sidebar, inspector, pickers |
| `src/components/ui/` | Slots, tooltips and windows in Minecraft's GUI style |

## How the numbers are worked out

Every recipe in a plan runs often enough to cover what the rest of the plan needs of the item it
was chosen to make. The solver repeats that substitution until the rates settle, which also
handles loops such as a catalyst that is mostly returned. Machine count is runs per second times
the overclocked recipe time. Average power is the number of recipes running at once times their
EU/t; peak amps assume every machine you would build runs at the same moment.

Things worth knowing:

- Multiblock bonuses differ per machine and are not in the exported data. Set the voltage,
  parallel count and "perfect overclock" for a multiblock yourself in its settings.
- Blast furnace coils cover GregTech's eight coils and the pack's three (Zalloy, Magmada Alloy,
  Abyssal Alloy). The list lives in `src/lib/gt.ts`; update it if the pack adds more.
- Recipes from other mods (Create, crafting, sieves) have no reliable duration, so they show no
  machine count.
- NBT is ignored: an item is identified by its id alone.

## Keeping large plans smooth

A plan with fifty machines puts thousands of elements on screen, so a few things are deliberate:

- Belts only animate next to the selected machine. Animating all of them made the browser
  repaint the whole graph on every frame, even when nothing was happening.
- Icons come from many small atlas sheets (256 icons each) at 32 px and 64 px. Large sheets
  overflowed the browser's decoded-image cache and were decoded again while panning.
- Zoomed out below 40%, each machine is drawn as one big icon of what it makes; the slots and
  text, unreadable at that size, are not painted.
- "Fit" stops at 100% or 50% when the plan fits, because the pixel font is only sharp there.

`node scripts/dev/perf.mjs <plan link>` reports frame times and where the browser spends them.
Use `npx tsx scripts/dev/make-link.ts <item id> <depth>` to make a link to a big plan.

## Licences

The code is MIT licensed (see `LICENSE`). That does not cover the game data and icons in
`public/data/`: textures belong to the authors of each mod and to Mojang, under the licences
listed on the site's credits page. The Monocraft font is under the SIL Open Font License
(`src/app/fonts/Monocraft-LICENSE.txt`).
