// Build-time guard for the one-image build (root Dockerfile, web stage). Run it with the raw
// build arguments in the environment, BEFORE the NEXT_PUBLIC_* fallbacks are applied:
//
//   node scripts/check-build-env.mjs
//
// Everything NEXT_PUBLIC_* is written into the browser JavaScript, so the build fails when:
// - the Supabase "anon" key is really a secret/admin key (an sb_secret_... key, or a JWT whose
//   role is service_role): that would hand admin access to every visitor;
// - NEXT_PUBLIC_AUTH_MODE and AUTH_MODE are both set and differ, or NEXT_PUBLIC_SUPABASE_URL and
//   SUPABASE_URL are both set and differ: the pages would sign in one way and the API verify
//   another.
// Tests: node --test scripts/check-build-env.test.mjs

import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** The JWT payload's role, or null when the value is not a decodable JWT. */
function jwtRole(value) {
  const parts = value.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return payload && typeof payload === "object" && typeof payload.role === "string" ? payload.role : null;
  } catch {
    return null;
  }
}

const set = (v) => typeof v === "string" && v.trim() !== "";
const sameUrl = (a, b) => a.trim().replace(/\/+$/, "") === b.trim().replace(/\/+$/, "");

/** Every problem with these build variables (an empty list means the build may go on). */
export function buildEnvProblems(env) {
  const problems = [];
  for (const name of ["SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY"]) {
    const key = env[name];
    if (!set(key)) continue;
    if (key.trim().startsWith("sb_secret_")) {
      problems.push(`${name} is a Supabase secret key (sb_secret_...). Use the publishable/anon key: this value ships to every browser.`);
    } else if (jwtRole(key.trim()) === "service_role") {
      problems.push(`${name} is a Supabase service_role key. Use the anon key: this value ships to every browser.`);
    }
  }
  if (set(env.NEXT_PUBLIC_AUTH_MODE) && set(env.AUTH_MODE) && env.NEXT_PUBLIC_AUTH_MODE.trim() !== env.AUTH_MODE.trim()) {
    problems.push(
      `NEXT_PUBLIC_AUTH_MODE (${env.NEXT_PUBLIC_AUTH_MODE}) differs from AUTH_MODE (${env.AUTH_MODE}). Set only AUTH_MODE; the pages follow it.`,
    );
  }
  if (set(env.NEXT_PUBLIC_SUPABASE_URL) && set(env.SUPABASE_URL) && !sameUrl(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_URL)) {
    problems.push(
      `NEXT_PUBLIC_SUPABASE_URL (${env.NEXT_PUBLIC_SUPABASE_URL}) differs from SUPABASE_URL (${env.SUPABASE_URL}). Set only SUPABASE_URL; the pages follow it.`,
    );
  }
  return problems;
}

// Run as a script (not imported by the tests): print every problem and fail the build.
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const problems = buildEnvProblems(process.env);
  for (const p of problems) console.error(`build variables: ${p}`);
  process.exit(problems.length ? 1 : 0);
}
