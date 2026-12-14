import fs from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Credits and licences | Star Technology Planner",
};

interface ModCredit {
  id: string;
  name: string;
  version: string;
  license: string;
}

// Written by scripts/build-data.mjs: every mod whose items or fluids appear on the site.
function readMods(): ModCredit[] {
  try {
    return JSON.parse(fs.readFileSync(path.join(process.cwd(), "public", "data", "mods.json"), "utf8"));
  } catch {
    return [];
  }
}

const REPO = "https://github.com/matixandr/st-production-planer";

export default function Credits() {
  const mods = readMods();
  return (
    <div className="h-full overflow-y-auto">
      <main className="mx-auto flex max-w-[980px] flex-col gap-6 px-6 py-10">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="mc-shadow text-mc-lg">Credits and licences</h1>
          <Link href="/" className="mc-btn">
            Back to the planner
          </Link>
        </div>

        <section className="mc-panel flex flex-col gap-3 p-5">
          <p>NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.</p>
          <p>
            This is a free fan tool for players of the Star Technology modpack. It is not run for profit, carries no ads and is not affiliated with the
            modpack&apos;s developers or with any mod author.
          </p>
        </section>

        <section className="mc-panel flex flex-col gap-3 p-5">
          <h2>Where the data comes from</h2>
          <p>
            Recipes, item names and icons were exported from a running copy of Star Technology, a Minecraft 1.20.1 modpack by the StarT Dev Team built on
            GregTech CEu Modern. Icons are rendered by the game itself, so every texture remains the work of its mod&apos;s authors and stays under that
            mod&apos;s licence, listed below. Minecraft&apos;s own textures belong to Mojang Studios.
          </p>
          <p>
            Are you a mod author and want your mod&apos;s icons taken off this site? Open an issue at{" "}
            <a className="underline" href={`${REPO}/issues`}>
              {REPO.replace("https://", "")}
            </a>{" "}
            and they will be removed.
          </p>
        </section>

        <section className="mc-panel flex flex-col gap-3 p-5">
          <h2>Mods shown on this site</h2>
          <p className="text-ink-soft">Licence as each mod declares it in its own files.</p>
          <div className="mc-inset p-[2px]">
            <table className="w-full border-collapse bg-[#b7b7b7] text-left">
              <thead>
                <tr className="bg-[#9a9a9a]">
                  <th className="px-3 py-2 font-normal">Mod</th>
                  <th className="px-3 py-2 font-normal">Licence</th>
                </tr>
              </thead>
              <tbody>
                {mods.map((mod) => (
                  <tr key={mod.id} className="border-t-2 border-[#a3a3a3] align-top">
                    <td className="px-3 py-2">{mod.name}</td>
                    <td className="px-3 py-2 break-words">{mod.license || "Not stated"}</td>
                  </tr>
                ))}
                {mods.length === 0 ? (
                  <tr>
                    <td className="px-3 py-2" colSpan={2}>
                      The mod list has not been generated yet. Run the data build.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>

        <section className="mc-panel flex flex-col gap-3 p-5">
          <h2>Built with</h2>
          <ul className="flex list-none flex-col gap-2">
            <li>Monocraft typeface by Idrees Hassan, SIL Open Font License 1.1.</li>
            <li>React Flow for the graph canvas, dagre for its layout, Motion for animation, Next.js and Tailwind CSS.</li>
            <li>IconExporter by rubensworks and KubeJS, used to export icons and recipes from the game.</li>
            <li>
              The planner&apos;s own code is MIT licensed:{" "}
              <a className="underline" href={REPO}>
                {REPO.replace("https://", "")}
              </a>
              . That licence covers the code only, not the game data and icons.
            </li>
          </ul>
        </section>
      </main>
    </div>
  );
}
