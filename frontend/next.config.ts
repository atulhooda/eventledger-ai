import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The app is fully client-rendered (auth session lives in the browser), so it is exported
  // as plain files (`out/`) that the FastAPI backend serves from the same origin as the API
  // (STATIC_DIR, see backend/app/frontend.py). No Node server at runtime, so no rewrites,
  // redirects, headers, route handlers or Cache Components / PPR.
  output: "export",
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
