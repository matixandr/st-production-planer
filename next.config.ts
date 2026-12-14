import type { NextConfig } from "next";

// The planner is a fully static site: all data is fetched by the browser from /data.
// Set NEXT_PUBLIC_BASE_PATH (for example "/st-production-planer") when hosting under a sub-path.
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

const nextConfig: NextConfig = {
  output: "export",
  basePath: basePath || undefined,
  images: { unoptimized: true },
  devIndicators: false,
  turbopack: {
    // Pin the workspace root; a stray lockfile higher up would otherwise be picked up.
    root: process.cwd(),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
