// Run with: node --test src/lib/detail-links.test.ts   (Node >= 22.18 strips TS types by default)
//
// The app is a static export: detail pages live at /events/view?id=<uuid> (and the same for
// clients and vendors). A link built by hand as /events/<id> still works through the server's
// redirect, but costs a full page reload. Every page link must go through eventHref,
// clientHref or vendorHref in routes.ts. This is a line-by-line text scan, not a parser: it
// catches the usual ways of building such a link by hand (the shapes in RAW_DETAIL_LINK and in
// the test below), not every way of computing a string.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SRC = join(import.meta.dirname, "..");

// routes.ts builds the page links; api.ts builds API paths (/api/v1/events/<id>), not pages.
const ALLOWED = new Set(["lib/routes.ts", "lib/api.ts"]);

const KIND = "(?:events|clients|vendors)";
const RAW_DETAIL_LINK: [string, RegExp][] = [
  // `/events/${id}`, "/events/" + id, `/events/` + id, "/events/".concat(id), `${base}/events/${id}`
  // (a literal that starts with /<kind>/, so imports like "@/components/events/x" are not hits)
  ["a literal starting /<kind>/ that is not /<kind>/view", new RegExp(`["'\`](?:\\$\\{[^}\`]*\\})?/${KIND}/(?!view\\b)`)],
  // "/clients" + "/" + id
  ['"/<kind>" concatenated', new RegExp(`["'\`]/${KIND}["'\`]\\s*(?:\\+|\\.concat\\()`)],
  // `/${kind}/${id}` and `${base}/${id}`
  ["a template literal /${x}/${y}", /`\/?\$\{[^}`]+\}\/\$\{/],
  // base + "/" + id
  ['concatenation + "/" +', /\+\s*["'`]\/["'`]\s*\+/],
  // ["/clients", id].join("/")
  ['["/<kind>", ...].join()', new RegExp(`\\[\\s*["'\`]/${KIND}/?["'\`]\\s*,.*\\]\\s*\\.join\\(`)],
];

/** One entry per line that looks like a hand-built detail link, naming the shapes it matched. */
export function findRawDetailLinks(path: string, text: string): string[] {
  const hits: string[] = [];
  text.split("\n").forEach((line, i) => {
    const what = RAW_DETAIL_LINK.filter(([, re]) => re.test(line)).map(([name]) => name);
    if (what.length) hits.push(`${path}:${i + 1}: ${what.join("; ")}: ${line.trim()}`);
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
    // Shapes an earlier, narrower scan missed:
    "<Link href={`/${kind}/${id}`}>",
    '<Link href={base + "/" + r.party_id}>',
    "<Link href={`/events/` + e.id}>",
    '<Link href={"/events/".concat(e.id)}>',
    '<Link href={["/clients", c.id].join("/")}>',
    '<Link href={`/${"events"}/${e.id}`}>',
    "router.push('/vendors/' + v.id)",
    '<Link href={"/clients" + "/" + c.id}>',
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
    "<Link href={`/events/view?id=${e.id}`}>",
    '<Link href={clientHref(c.id) + "#notes"}>',
    "const label = `${a} / ${b}`;",
    'const parts = ["/events", "/clients"];',
    'p.date = p.date.split("-").reverse().join("/");',
    "const re = /^\\/events\\/([^/]+)/;",
  ]) {
    assert.deepEqual(findRawDetailLinks("x.tsx", ok), [], ok);
  }
});
