// Run with: node --test src/lib/detail-links.test.ts   (Node >= 22.6 strips TS types natively)
//
// The app is a static export: detail pages live at /events/view?id=<uuid> (and the same for
// clients and vendors). A link built by hand as /events/<id> still works through the server's
// redirect, but costs a full page reload. Every page link must go through eventHref,
// clientHref or vendorHref in routes.ts. This test fails on any hand-built detail link.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SRC = join(import.meta.dirname, "..");

// routes.ts builds the page links; api.ts builds API paths (/api/v1/events/<id>), not pages.
const ALLOWED = new Set(["lib/routes.ts", "lib/api.ts"]);

const RAW_DETAIL_LINK: [string, RegExp][] = [
  ["template literal /<kind>/${id}", /\/(events|clients|vendors)\/\$\{/],
  ['concatenation "/<kind>/" + id', /["']\/(events|clients|vendors)\/["']\s*\+/],
  ["base path variable `${base}/${id}`", /`\$\{[^}`]+\}\/\$\{/],
];

export function findRawDetailLinks(path: string, text: string): string[] {
  const hits: string[] = [];
  text.split("\n").forEach((line, i) => {
    for (const [what, re] of RAW_DETAIL_LINK) {
      if (re.test(line)) hits.push(`${path}:${i + 1}: ${what}: ${line.trim()}`);
    }
  });
  return hits;
}

function sourceFiles(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((p) => p.split(sep).join("/"))
    .filter((p) => /\.(ts|tsx)$/.test(p) && !/\.test\.tsx?$/.test(p) && !ALLOWED.has(p));
}

test("no page builds a detail link by hand", () => {
  const files = sourceFiles();
  assert.ok(files.some((f) => f.endsWith(".tsx")), `no .tsx files found under ${relative(process.cwd(), SRC)}`);
  const hits = files.flatMap((f) => findRawDetailLinks(f, readFileSync(join(SRC, f), "utf8")));
  assert.deepEqual(hits, [], `use eventHref / clientHref / vendorHref from lib/routes.ts:\n${hits.join("\n")}`);
});

test("the scan catches each kind of hand-built detail link", () => {
  for (const bad of [
    "<Link href={`/events/${e.id}`}>",
    "router.push(`/clients/${id}?q=1`)",
    'const to = "/vendors/" + v.id;',
    "<Link href={`${base}/${r.party_id}`}>",
  ]) {
    assert.equal(findRawDetailLinks("x.tsx", bad).length, 1, bad);
  }
});

test("the scan leaves list pages, view links and other pages alone", () => {
  for (const ok of [
    '<Link href="/events">',
    'router.push("/clients");',
    "<Link href={eventHref(e.id)}>",
    "<Link href={`/transactions?open=${tx.id}`}>",
    "<Link href={`/transactions?event_id=${ev.id}`}>",
  ]) {
    assert.deepEqual(findRawDetailLinks("x.tsx", ok), [], ok);
  }
});
