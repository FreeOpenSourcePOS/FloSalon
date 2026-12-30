import type { NextConfig } from "next";
import path from "node:path";

/**
 * NEXT_BUILD_MODE=desktop → static export, served by the Electron app's
 * embedded Express server (avoids file:// CORS/routing issues). Same
 * convention as FloCafe's frontend.
 */
const isDesktop = process.env.NEXT_BUILD_MODE === "desktop";

const nextConfig: NextConfig = {
  output: isDesktop ? "export" : undefined,
  trailingSlash: isDesktop,
  images: {
    unoptimized: isDesktop,
  },
  // The UI shares code with ../main/countries.ts and ../shared, so the root is the repository.
  outputFileTracingRoot: path.resolve(process.cwd(), ".."),
  turbopack: {
    root: path.resolve(process.cwd(), ".."),
    resolveAlias: {
      "@countries": "../main/countries.ts",
    },
  },
};

export default nextConfig;
