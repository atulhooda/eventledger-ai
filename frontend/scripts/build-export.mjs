// Builds the web app's static export for the one-image build (root Dockerfile, web stage):
//
//   node scripts/build-export.mjs        (run from frontend/, with the build arguments in the env)
//
// It checks the raw build arguments (scripts/check-build-env.mjs), works out the NEXT_PUBLIC_*
// values, runs `pnpm build` with them, and fails unless out/index.html was written.
// It is one script so the Dockerfile's RUN line names no build argument: BuildKit prints each
// RUN line with its $VARIABLES filled in, so a key used there lands in the build log before
// any check can refuse it.
// Tests: node --test scripts/check-build-env.test.mjs

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { buildPlan } from "./check-build-env.mjs";

const { problems, values } = buildPlan(process.env);
if (problems.length) {
  for (const p of problems) console.error(`build variables: ${p}`);
  process.exit(1);
}

const env = { ...process.env, ...values };
// The image always calls its own origin; never bake in another API address.
delete env.NEXT_PUBLIC_API_URL;
console.log(`build-export: AUTH_MODE=${values.NEXT_PUBLIC_AUTH_MODE}, app name "${values.NEXT_PUBLIC_APP_NAME}"`);

const build = spawnSync("pnpm", ["build"], { stdio: "inherit", env });
if (build.error) {
  console.error(`build-export: could not run pnpm build: ${build.error.message}`);
  process.exit(1);
}
if (build.status !== 0) process.exit(build.status ?? 1);
if (!existsSync("out/index.html")) {
  console.error("build-export: pnpm build finished but out/index.html is missing (is output: \"export\" still set?)");
  process.exit(1);
}
