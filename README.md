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
| `scripts/dev/` | Small tools: check the solver, take screenshots, make links to big plans |
| `scripts/dev/perf/` | Performance tests: what loading, moving around and editing a plan cost |
| `src/lib/data/dataset.ts` | Loads and indexes the dataset in the browser |
| `src/lib/gt.ts` | Voltage tiers, overclocking, coils |
| `src/lib/planner/` | Plan model, machine setup, solver, recipe ranking, "Make all", graph layout, saved state |
| `src/components/planner/` | Graph canvas, machine nodes, sidebar, inspector, pickers |
| `src/components/ui/` | Slots, tooltips and windows in Minecraft's GUI style |

## How the numbers are worked out

Every recipe in a plan runs often enough to cover what the rest of the plan needs of the item it
was chosen to make. Most recipes depend only on the recipes they feed, so they are worked out one
after another. Recipes that feed each other, such as a catalyst that is mostly returned, are
solved together as a set of linear equations. Machine count is runs per second times the
overclocked recipe time. Average power is the number of recipes running at once times their EU/t;
peak amps assume every machine you would build runs at the same moment.

Things worth knowing:

- Some loops have no answer: unpacking a dust into small dusts while packing the small dusts back
  returns exactly what it uses, so no number of runs ever gives a surplus. Such machines are shown
  as "stuck in a loop" and run zero times; what they would have made comes from supplies. "Make
  all" never picks a recipe that closes a loop like that, but you can still choose one by hand.
- Multiblock bonuses differ per machine and are not in the exported data. Set the voltage,
  parallel count and "perfect overclock" for a multiblock yourself in its settings.
- Blast furnace coils cover GregTech's eight coils and the pack's three (Zalloy, Magmada Alloy,
  Abyssal Alloy). The list lives in `src/lib/gt.ts`; update it if the pack adds more.
- Recipes from other mods (Create, crafting, sieves) have no reliable duration, so they show no
  machine count.
- NBT is ignored: an item is identified by its id alone.

## Keeping large plans smooth

A plan with fifty machines puts thousands of elements on screen, and plans grow to several hundred
machines, so a few things are deliberate:

- The solver works each recipe out once and solves loops as equations (see above). Repeating a
  substitution until the rates settled took most of a second on a large plan with a loop that has
  no answer, on every keystroke.
- The graph layout is the planner's own (`src/lib/planner/layout.ts`). dagre, used before, adds a
  dummy node in every column a long link passes and took seconds beyond three hundred machines.
- A change to the plan re-renders only the machines whose numbers changed: a new solution reuses
  the objects of the previous one wherever nothing differs. Selecting or dragging a machine does
  not re-render the sidebar or the other machines.
- The plan is worked out after the keystroke that changed it has been drawn, so typing a rate
  stays responsive on a large plan.
- The dataset is parsed and indexed in slices, so the page does not freeze while it loads.
- Belts only animate next to the selected machine. Animating all of them made the browser
  repaint the whole graph on every frame, even when nothing was happening.
- Icons come from many small atlas sheets (256 icons each) at 32 px and 64 px. Large sheets
  overflowed the browser's decoded-image cache and were decoded again while panning.
- Zoomed out below 40%, each machine is drawn as one big icon of what it makes; the slots and
  text, unreadable at that size, are not painted.
- "Fit" stops at 100% or 50% when the plan fits, because the pixel font is only sharp there.

Two things were tried and dropped because they measured worse: `will-change: transform` on the
canvas, and React Flow's `onlyRenderVisibleElements`.

What is still slow: on plans of several hundred machines, panning and zooming are limited by the
browser itself. Every frame it sorts the thousands of elements on screen into layers, which takes
20 ms and more on a plan of 450 machines. Fewer clipped text boxes and belt labels per machine
(`src/components/planner/graph-nodes.tsx`) is the next thing to try.

To measure a change, see `scripts/dev/perf/lib.mjs`: a test performs an interaction in headless
Chrome and reports the JavaScript time, the rendering time and how many components re-rendered.
The `final-*.mjs` scripts there compare two builds (copy the build to compare against to
`.cache/out-baseline` and the one under test to `.cache/out-after`):

```
node scripts/dev/perf/with-servers.mjs node scripts/dev/perf/final-edit.mjs
```

`check-solver.ts`, `check-expansion.ts` and `check-layout.ts` in the same folder check the solver,
"Make all" and the graph layout against the code they replaced; run them with `npx tsx` after
changing any of the three. `npx tsx scripts/dev/make-link.ts <item id> <depth>` makes a link to a
big plan.

## Licences

The code is MIT licensed (see `LICENSE`). That does not cover the game data and icons in
`public/data/`: textures belong to the authors of each mod and to Mojang, under the licences
listed on the site's credits page. The Monocraft font is under the SIL Open Font License
(`src/app/fonts/Monocraft-LICENSE.txt`).
