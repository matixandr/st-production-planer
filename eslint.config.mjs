import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    ".cache/**",
    // A KubeJS script that runs inside the game, not part of the site.
    "scripts/game-export/**",
    // Throwaway performance test scripts.
    "scripts/dev/perf/**",
  ]),
]);

export default eslintConfig;
