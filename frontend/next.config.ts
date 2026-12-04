import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Client-rendered app (auth session lives in the browser), so no Cache Components / PPR.
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
