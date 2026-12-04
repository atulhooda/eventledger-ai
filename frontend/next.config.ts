import type { NextConfig } from "next";

// When deployed as its own service (Railway), proxy /api to the backend so the browser
// talks to one origin and no CORS setup is needed. Example: API_PROXY_URL=https://api.example.com
const apiProxy = (process.env.API_PROXY_URL || "").replace(/\/$/, "");

const nextConfig: NextConfig = {
  async rewrites() {
    return apiProxy
      ? [
          { source: "/api/:path*", destination: `${apiProxy}/api/:path*` },
          { source: "/health", destination: `${apiProxy}/health` },
        ]
      : [];
  },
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
