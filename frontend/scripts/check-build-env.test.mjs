// Run with: node --test scripts/check-build-env.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildEnvProblems } from "./check-build-env.mjs";

const SCRIPT = fileURLToPath(new URL("./check-build-env.mjs", import.meta.url));

/** An unsigned JWT with this payload (the guard only reads the role). */
function jwt(payload) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${part({ alg: "HS256", typ: "JWT" })}.${part(payload)}.c2ln`;
}

const ANON = jwt({ iss: "supabase", ref: "abcd", role: "anon" });
const SERVICE = jwt({ iss: "supabase", ref: "abcd", role: "service_role" });

test("a normal build passes", () => {
  assert.deepEqual(buildEnvProblems({}), []);
  assert.deepEqual(buildEnvProblems({ AUTH_MODE: "password" }), []);
  assert.deepEqual(
    buildEnvProblems({ AUTH_MODE: "supabase", SUPABASE_URL: "https://x.supabase.co", SUPABASE_ANON_KEY: ANON }),
    [],
  );
  assert.deepEqual(buildEnvProblems({ SUPABASE_ANON_KEY: "sb_publishable_abc123" }), []);
});

test("a secret or service_role key as the anon key fails", () => {
  for (const name of ["SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY"]) {
    for (const key of ["sb_secret_abc123", ` ${SERVICE} `, SERVICE]) {
      const got = buildEnvProblems({ [name]: key });
      assert.equal(got.length, 1, `${name}=${key}`);
      assert.match(got[0], new RegExp(name));
    }
  }
});

test("values that only look like JWTs are not treated as service_role", () => {
  for (const key of ["a.b.c", "x.!!!.y", jwt({ role: 1 }), jwt(["service_role"]), jwt({ roles: "service_role" })]) {
    assert.deepEqual(buildEnvProblems({ SUPABASE_ANON_KEY: key }), [], key);
  }
});

test("the page and API sign-in modes must agree when both are set", () => {
  assert.equal(buildEnvProblems({ AUTH_MODE: "password", NEXT_PUBLIC_AUTH_MODE: "supabase" }).length, 1);
  assert.deepEqual(buildEnvProblems({ AUTH_MODE: "password", NEXT_PUBLIC_AUTH_MODE: "password" }), []);
  assert.deepEqual(buildEnvProblems({ NEXT_PUBLIC_AUTH_MODE: "supabase" }), []);
  assert.deepEqual(buildEnvProblems({ AUTH_MODE: "supabase", NEXT_PUBLIC_AUTH_MODE: "" }), []);
});

test("the page and API Supabase projects must agree when both are set", () => {
  const a = "https://aaaa.supabase.co";
  assert.equal(buildEnvProblems({ SUPABASE_URL: a, NEXT_PUBLIC_SUPABASE_URL: "https://bbbb.supabase.co" }).length, 1);
  assert.deepEqual(buildEnvProblems({ SUPABASE_URL: a, NEXT_PUBLIC_SUPABASE_URL: `${a}/` }), []);
  assert.deepEqual(buildEnvProblems({ NEXT_PUBLIC_SUPABASE_URL: a }), []);
});

test("run as a script it fails the build, and passes a clean one", () => {
  const run = (env) => spawnSync(process.execPath, [SCRIPT], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
  const bad = run({ SUPABASE_ANON_KEY: SERVICE, AUTH_MODE: "dev", NEXT_PUBLIC_AUTH_MODE: "supabase" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /service_role/);
  assert.match(bad.stderr, /NEXT_PUBLIC_AUTH_MODE/);
  const ok = run({ AUTH_MODE: "password" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stderr, "");
});
