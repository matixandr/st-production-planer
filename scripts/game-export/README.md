# Exporting data from the game

The planner's recipes, names and icons come from a running copy of the modpack. Repeat this
whenever Star Technology updates and you want the site to match.

You need the modpack installed, plus one extra mod for the icons:
[IconExporter](https://modrinth.com/mod/icon-exporter) for Minecraft 1.20.1 Forge. It depends on
Cyclops Core, which the pack already ships.

## 1. Prepare the game folder

1. Put the IconExporter jar in `<game folder>/mods/`.
2. Copy `zz_planner_export.js` from this folder to `<game folder>/kubejs/server_scripts/`.
3. Create the empty folder `<game folder>/kubejs/planner_export/`. If it already holds an old
   export, delete `report.json` inside it.
4. Optional but recommended: create `<game folder>/config/iconexporter-common.toml` with

   ```toml
   [core]
   	[core.general]
   		analytics = false
   		versionChecker = false
   		fileNameHashTag = true
   ```

   `fileNameHashTag` keeps icon file names short, so items with long NBT data still export.

## 2. Export in the game

1. Start the pack and open a world. `zz_planner_export.js` runs by itself while the world loads.
2. Turn on commands for this session: Esc, Open to LAN, Allow Cheats: ON, Start LAN World.
3. Run `/kubejs export`. The game reloads its data for about two minutes and queues any command
   typed meanwhile, so wait for the "reloaded" message before doing anything else.
4. Run `/iconexporter export 64`. The screen goes blank and flashes through every item. This takes
   10 to 20 minutes. Keep the game window focused and do not press Esc.
5. Run `/iconexporter exportmetadata`.
6. Close the game. Remove the IconExporter jar and `zz_planner_export.js` again if you do not want
   them in your instance.

## 3. Build the dataset

```
node scripts/build-data.mjs --profile "<game folder>"
```

Without `--profile` the script looks at `ST_PROFILE`, then at the Lunar Client default
(`~/.lunarclient/profiles/star-technology`). The first run reads about 77,000 recipe files and
packs about 35,000 icons, which takes several minutes. Later runs reuse a cache in `.cache/`.
Pass `--keep-icons` to skip the icon atlas when only recipes or the script changed.

The result lands in `public/data/`:

| File | Content |
| --- | --- |
| `things.json` | Items, fluids, tags, recipe types, machines, icon positions, progression cost |
| `recipes.json` | Every recipe in compact form |
| `icons/32/`, `icons/64/` | Icon atlases at two resolutions, 256 icons per sheet |
| `mods.json` | Mods and their declared licences, for the credits page |

## What the game writes

| Location in the game folder | Written by |
| --- | --- |
| `local/kubejs/export/` | `/kubejs export`: final recipes, tags, registries |
| `kubejs/planner_export/` | `zz_planner_export.js`: machines, recipe types, names |
| `icon-exports-x64/` | `/iconexporter export 64` |
| `icon-exports-metadata.json` | `/iconexporter exportmetadata` |
