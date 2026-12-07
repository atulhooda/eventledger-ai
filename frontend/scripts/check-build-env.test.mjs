// Run with: node --test scripts/check-build-env.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildEnvProblems, buildPlan, isPublicAnonKey } from "./check-build-env.mjs";

const BUILD_EXPORT = fileURLToPath(new URL("./build-export.mjs", import.meta.url));

/** An unsigned JWT with this payload (the checks only read the role). */
function jwt(payload, encoding = "base64url") {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString(encoding);
  return `${part({ alg: "HS256", typ: "JWT" })}.${part(payload)}.c2ln`;
}

const ANON = jwt({ iss: "supabase", ref: "abcd", role: "anon" });
const SERVICE = jwt({ iss: "supabase", ref: "abcd", role: "service_role" });
const SUPA = { AUTH_MODE: "supabase", SUPABASE_URL: "https://x.supabase.co" };

test("a normal build passes", () => {
  assert.deepEqual(buildEnvProblems({}), []);
  assert.deepEqual(buildEnvProblems({ AUTH_MODE: "password" }), []);
  assert.deepEqual(buildEnvProblems({ ...SUPA, SUPABASE_ANON_KEY: ANON }), []);
  assert.deepEqual(buildEnvProblems({ ...SUPA, SUPABASE_ANON_KEY: "sb_publishable_abc123" }), []);
});

test("only a publishable key or an anon JWT is accepted as the anon key", () => {
  for (const key of ["sb_publishable_abc123", "sb_publishable_A-b_9", " sb_publishable_abc\n", ANON, ` ${ANON}\n`]) {
    assert.equal(isPublicAnonKey(key), true, key);
  }
  for (const key of [
    "sb_publishable_",
    "sb_publishable_abc def",
    "sb_publishable_abc​",
    '"sb_publishable_abc"',
    "a.b.c",
    "x.!!!.y",
    jwt({ role: 1 }),
    jwt(["anon"]),
    jwt({ roles: "anon" }),
    jwt({ role: "authenticated" }),
    `${ANON}.`,
    jwt({ role: "anon", n: "~~~" }, "base64"), // standard base64: "+" and "=" padding
    "anon",
  ]) {
    assert.equal(isPublicAnonKey(key), false, JSON.stringify(key));
  }
});

test("a secret or service_role key as the anon key fails, however it is pasted", () => {
  const padded = jwt({ iss: "supabase", role: "service_role", n: "~~~" }, "base64"); // "+" and "=" padding
  assert.match(padded, /=\./, "the padded case must really carry '=' padding");
  const disguised = [
    "sb_secret_abc123",
    '"sb_secret_abc123"',
    "'sb_secret_abc123'",
    "​sb_secret_abc123",
    "﻿sb_secret_abc123",
    "SB_SECRET_abc123",
    " sb_secret_abc123 ",
    SERVICE,
    ` ${SERVICE} `,
    `"${SERVICE}"`,
    `${SERVICE}.`,
    `Bearer ${SERVICE}`,
    padded,
    `${SERVICE.split(".")[0]}.\n${SERVICE.split(".")[1]}.c2ln`,
  ];
  for (const name of ["SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY"]) {
    for (const key of disguised) {
      const got = buildEnvProblems({ ...SUPA, [name]: key });
      assert.equal(got.length, 1, `${name}=${JSON.stringify(key)}`);
      assert.match(got[0], new RegExp(`^${name} `));
      assert.match(got[0], /rotate that key in Supabase/i, JSON.stringify(key));
      assert.ok(!got[0].includes(key.trim()), "the message must not print the key");
    }
  }
});

test("NEXT_PUBLIC_AUTH_MODE alone fails: the API reads only AUTH_MODE", () => {
  for (const env of [{ NEXT_PUBLIC_AUTH_MODE: "supabase" }, { NEXT_PUBLIC_AUTH_MODE: "password", AUTH_MODE: " " }]) {
    const got = buildEnvProblems(env);
    assert.equal(got.length, 1, JSON.stringify(env));
    assert.match(got[0], /AUTH_MODE is not/);
  }
});

test("the page and API sign-in modes must agree when both are set", () => {
  assert.equal(buildEnvProblems({ AUTH_MODE: "password", NEXT_PUBLIC_AUTH_MODE: "supabase" }).length, 1);
  assert.deepEqual(buildEnvProblems({ AUTH_MODE: "password", NEXT_PUBLIC_AUTH_MODE: "password" }), []);
  assert.deepEqual(buildEnvProblems({ AUTH_MODE: "supabase", NEXT_PUBLIC_AUTH_MODE: "" }), []);
});

test("the page and API Supabase projects must agree when both are set", () => {
  const a = "https://aaaa.supabase.co";
  assert.equal(buildEnvProblems({ SUPABASE_URL: a, NEXT_PUBLIC_SUPABASE_URL: "https://bbbb.supabase.co" }).length, 1);
  assert.deepEqual(buildEnvProblems({ SUPABASE_URL: a, NEXT_PUBLIC_SUPABASE_URL: `${a}/` }), []);
  assert.deepEqual(buildEnvProblems({ NEXT_PUBLIC_SUPABASE_URL: a }), []);
});

test("buildPlan fills each NEXT_PUBLIC_* value from its backend twin", () => {
  const { problems, values } = buildPlan({ ...SUPA, SUPABASE_ANON_KEY: ` ${ANON}\n`, APP_NAME: "Acme" });
  assert.deepEqual(problems, []);
  assert.deepEqual(values, {
    NEXT_PUBLIC_APP_NAME: "Acme",
    NEXT_PUBLIC_AUTH_MODE: "supabase",
    NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON,
  });
  assert.equal(buildPlan({ AUTH_MODE: "password" }).values.NEXT_PUBLIC_APP_NAME, "Engageo");
  assert.equal(buildPlan({ AUTH_MODE: "password", APP_NAME: "", NEXT_PUBLIC_APP_NAME: "Shown" }).values.NEXT_PUBLIC_APP_NAME, "Shown");
});

test("buildPlan refuses a missing or unknown sign-in mode, and supabase without its settings", () => {
  for (const env of [{}, { AUTH_MODE: "Supabase" }, { AUTH_MODE: " password" }, { AUTH_MODE: "none" }]) {
    assert.deepEqual(buildPlan(env).problems, ["AUTH_MODE must be dev, password or supabase at build time."], JSON.stringify(env));
  }
  assert.match(buildPlan({ AUTH_MODE: "supabase", SUPABASE_URL: "https://x.supabase.co" }).problems[0], /needs SUPABASE_URL and SUPABASE_ANON_KEY/);
  assert.match(buildPlan({ AUTH_MODE: "supabase", SUPABASE_ANON_KEY: ANON }).problems[0], /needs SUPABASE_URL and SUPABASE_ANON_KEY/);
  assert.deepEqual(buildPlan({ AUTH_MODE: "dev" }).problems, []);
});

/**
 * Runs build-export.mjs in an empty folder with a stand-in `pnpm` that records the NEXT_PUBLIC_*
 * values it was given and writes out/index.html (unless FAKE_NO_OUT=1).
 */
function runBuildExport(env) {
  const dir = mkdtempSync(join(tmpdir(), "build-export-"));
  try {
    const fakePnpm = join(dir, "pnpm");
    writeFileSync(
      fakePnpm,
      '#!/bin/sh\nenv | grep "^NEXT_PUBLIC_" | sort > build-env.txt\n[ "$FAKE_NO_OUT" = 1 ] || { mkdir -p out && echo ok > out/index.html; }\nexit "${FAKE_STATUS:-0}"\n',
    );
    chmodSync(fakePnpm, 0o755);
    const run = spawnSync(process.execPath, [BUILD_EXPORT], {
      cwd: dir,
      env: { PATH: `${dir}:${process.env.PATH}`, ...env },
      encoding: "utf8",
    });
    const built = existsSync(join(dir, "build-env.txt")) ? readFileSync(join(dir, "build-env.txt"), "utf8") : null;
    return { ...run, built };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("build-export stops before pnpm build on a bad key, without printing it", () => {
  const key = "sb_secret_THROWAWAY_test_000";
  const bad = runBuildExport({ ...SUPA, SUPABASE_ANON_KEY: `"${key}"`, NEXT_PUBLIC_AUTH_MODE: "dev" });
  assert.equal(bad.status, 1);
  assert.equal(bad.built, null, "pnpm build must not run");
  assert.match(bad.stderr, /SUPABASE_ANON_KEY looks like a Supabase secret/);
  assert.match(bad.stderr, /NEXT_PUBLIC_AUTH_MODE/);
  assert.ok(!(bad.stdout + bad.stderr).includes(key), "the key must not be printed");
});

test("build-export builds with the derived NEXT_PUBLIC_* values and checks the export", () => {
  const ok = runBuildExport({ ...SUPA, SUPABASE_ANON_KEY: ` ${ANON} `, NEXT_PUBLIC_API_URL: "https://elsewhere.example" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(
    ok.built,
    [
      "NEXT_PUBLIC_APP_NAME=Engageo",
      "NEXT_PUBLIC_AUTH_MODE=supabase",
      `NEXT_PUBLIC_SUPABASE_ANON_KEY=${ANON}`,
      "NEXT_PUBLIC_SUPABASE_URL=https://x.supabase.co",
      "",
    ].join("\n"),
  );

  const noOut = runBuildExport({ AUTH_MODE: "password", FAKE_NO_OUT: "1" });
  assert.equal(noOut.status, 1);
  assert.match(noOut.stderr, /out\/index\.html is missing/);

  const failed = runBuildExport({ AUTH_MODE: "password", FAKE_STATUS: "3" });
  assert.equal(failed.status, 3);
});
