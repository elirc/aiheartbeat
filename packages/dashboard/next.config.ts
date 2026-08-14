import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@pulse/shared"],
  // @pulse/shared uses NodeNext-style ".js" relative imports from .ts sources.
  // Turbopack has no extension aliasing, so builds run through webpack (see the
  // --webpack flags in package.json) with this alias mapping ".js" -> ".ts".
  experimental: {
    extensionAlias: {
      ".js": [".ts", ".tsx", ".js"],
    },
  },
};

export default nextConfig;
