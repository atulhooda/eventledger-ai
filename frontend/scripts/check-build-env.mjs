// Build-time checks for the one-image build (root Dockerfile, web stage). scripts/build-export.mjs
// runs them on the raw build arguments, before it fills in any NEXT_PUBLIC_* fallback.
//
// Everything NEXT_PUBLIC_* is written into the browser JavaScript, so the build fails when:
// - SUPABASE_ANON_KEY / NEXT_PUBLIC_SUPABASE_ANON_KEY is anything but a publishable key
//   (sb_publishable_...) or a JWT whose role is "anon". This is an allowlist: a secret key
//   (sb_secret_...) or a service_role JWT, quoted, padded or otherwise disguised, never ships;
// - NEXT_PUBLIC_AUTH_MODE is set without AUTH_MODE (the API reads only AUTH_MODE, and without
//   it falls back to the dev sign-in mock);
// - one of these pairs is both set and differs: NEXT_PUBLIC_AUTH_MODE / AUTH_MODE,
//   NEXT_PUBLIC_SUPABASE_URL / SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY
//   (each compared trimmed; the URLs also ignore a trailing "/");
// - the sign-in mode the pages get is not dev, password or supabase, or is supabase without a
//   Supabase URL and anon key.
// NEXT_PUBLIC_APP_NAME and NEXT_PUBLIC_LOGO_URL are never compared: they only change what the
// pages show, and no backend setting has to match them.
// The messages never print a key. Only a value that really is secret (sb_secret_..., or a JWT
// whose role is service_role) gets the advice to rotate it.
// Tests: node --test scripts/check-build-env.test.mjs

const PUBLISHABLE_KEY = /^sb_publishable_[A-Za-z0-9_-]+$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const AUTH_MODES = ["dev", "password", "supabase"];

/** The role in a JWT's payload, or null when the value is not a plain three-part base64url JWT. */
function jwtRole(value) {
  const parts = value.split(".");
  if (parts.length !== 3 || !parts.every((p) => BASE64URL.test(p))) return null;
  return payloadRole(parts[1]);
}

/** The string role in a base64url (or base64) JSON payload, or null. */
function payloadRole(part) {
  try {
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return payload && typeof payload === "object" && typeof payload.role === "string" ? payload.role : null;
  } catch {
    return null;
  }
}

// Spaces, line breaks, zero-width characters and the byte-order mark.
const INVISIBLE = /[\s\u200B-\u200D\u2060\uFEFF]/g;
const LOOSE_PART = /^[A-Za-z0-9_+/-]+={0,2}$/;

/**
 * What a refused anon-key value most likely is, for the message only (never for accepting it):
 * "secret" (sb_secret_..., or a JWT whose role is service_role, signed or not), "anon" (the anon
 * JWT pasted with something extra: quotes, a "Bearer " prefix, a trailing dot, spaces, or
 * without its signature), "user" (a signed-in user's token, role "authenticated"), or null.
 * The JWT is read loosely: a prefix and wrapping are dropped, base64 padding is allowed and the
 * signature may be empty or missing.
 */
export function refusedKeyKind(value) {
  const bare = value.replace(INVISIBLE, "");
  if (/sb_secret_|service_role/i.test(bare)) return "secret";
  const token = value
    .trim()
    .replace(/^bearer\s+/i, "")
    .replace(INVISIBLE, "")
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/\.+$/, "");
  const parts = token.split(".");
  let role = null;
  if ((parts.length === 2 || parts.length === 3) && LOOSE_PART.test(parts[0]) && LOOSE_PART.test(parts[1])) {
    role = payloadRole(parts[1]);
  }
  if (role === "service_role") return "secret";
  if (role === "anon") return "anon";
  if (role === "authenticated") return "user";
  return null;
}

/** True when this value may ship to every browser as the Supabase anon key. */
export function isPublicAnonKey(value) {
  const key = value.trim();
  return PUBLISHABLE_KEY.test(key) || jwtRole(key) === "anon";
}

const set = (v) => typeof v === "string" && v.trim() !== "";
const sameUrl = (a, b) => a.trim().replace(/\/+$/, "") === b.trim().replace(/\/+$/, "");
// Like the shell's ${A:-B}: an empty value counts as unset.
const firstOf = (...vs) => vs.find((v) => typeof v === "string" && v !== "") ?? "";

/** Every problem with the raw build variables (an empty list means the build may go on). */
export function buildEnvProblems(env) {
  const problems = [];
  for (const name of ["SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY"]) {
    const key = env[name];
    if (!set(key) || isPublicAnonKey(key)) continue;
    const refused = `${name} is not a Supabase publishable key (sb_publishable_...) or anon JWT, so it is refused`;
    const message = {
      secret: `${name} looks like a Supabase secret or service_role key. Rotate that key in Supabase now (it gives admin access to your project), then set ${name} to the publishable key (sb_publishable_...) or the anon key.`,
      anon: `${refused}: it looks like the anon key with something extra (quotes, a prefix, spaces or a trailing dot) or a part missing. Paste it exactly as Supabase shows it. No rotation is needed: the anon key is public.`,
      user: `${refused}: it looks like a signed-in user's token (role "authenticated"), not a project key. Paste the publishable key or the anon key exactly as Supabase shows it. No rotation is needed.`,
    }[refusedKeyKind(key)];
    problems.push(
      message ??
        `${refused}: this value ships to every browser. Paste the key exactly, without quotes. If it was a secret or service_role key, rotate that key in Supabase now.`,
    );
  }
  if (set(env.NEXT_PUBLIC_AUTH_MODE) && !set(env.AUTH_MODE)) {
    problems.push(
      "NEXT_PUBLIC_AUTH_MODE is set but AUTH_MODE is not. The API reads only AUTH_MODE (without it, it falls back to the dev sign-in mock). Set AUTH_MODE and remove NEXT_PUBLIC_AUTH_MODE; the pages follow AUTH_MODE.",
    );
  } else if (set(env.NEXT_PUBLIC_AUTH_MODE) && env.NEXT_PUBLIC_AUTH_MODE.trim() !== env.AUTH_MODE.trim()) {
    problems.push(
      `NEXT_PUBLIC_AUTH_MODE (${env.NEXT_PUBLIC_AUTH_MODE}) differs from AUTH_MODE (${env.AUTH_MODE}). Set only AUTH_MODE; the pages follow it.`,
    );
  }
  if (set(env.NEXT_PUBLIC_SUPABASE_URL) && set(env.SUPABASE_URL) && !sameUrl(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_URL)) {
    problems.push(
      `NEXT_PUBLIC_SUPABASE_URL (${env.NEXT_PUBLIC_SUPABASE_URL}) differs from SUPABASE_URL (${env.SUPABASE_URL}). Set only SUPABASE_URL; the pages follow it.`,
    );
  }
  if (
    set(env.NEXT_PUBLIC_SUPABASE_ANON_KEY) &&
    set(env.SUPABASE_ANON_KEY) &&
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY.trim() !== env.SUPABASE_ANON_KEY.trim()
  ) {
    // Never print either key: one of them may be the stale or wrong one.
    problems.push(
      "NEXT_PUBLIC_SUPABASE_ANON_KEY differs from SUPABASE_ANON_KEY. Set only SUPABASE_ANON_KEY (remove NEXT_PUBLIC_SUPABASE_ANON_KEY); the pages follow it.",
    );
  }
  return problems;
}

/**
 * The checks above, then the NEXT_PUBLIC_* values the pages are built with: each falls back to
 * the backend variable that means the same thing, so one set of service variables drives both
 * halves. `problems` also covers the resulting sign-in mode.
 */
export function buildPlan(env) {
  const problems = buildEnvProblems(env);
  const values = {
    NEXT_PUBLIC_APP_NAME: firstOf(env.NEXT_PUBLIC_APP_NAME, env.APP_NAME, "Engageo"),
    NEXT_PUBLIC_AUTH_MODE: firstOf(env.NEXT_PUBLIC_AUTH_MODE, env.AUTH_MODE),
    NEXT_PUBLIC_SUPABASE_URL: firstOf(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_URL).trim(),
    NEXT_PUBLIC_SUPABASE_ANON_KEY: firstOf(env.NEXT_PUBLIC_SUPABASE_ANON_KEY, env.SUPABASE_ANON_KEY).trim(),
  };
  if (!AUTH_MODES.includes(values.NEXT_PUBLIC_AUTH_MODE)) {
    problems.push("AUTH_MODE must be dev, password or supabase at build time.");
  } else if (
    values.NEXT_PUBLIC_AUTH_MODE === "supabase" &&
    (!values.NEXT_PUBLIC_SUPABASE_URL || !values.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  ) {
    problems.push("AUTH_MODE=supabase needs SUPABASE_URL and SUPABASE_ANON_KEY at build time.");
  }
  return { problems, values };
}
