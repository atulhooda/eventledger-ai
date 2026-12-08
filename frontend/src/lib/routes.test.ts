// Run with: node --test src/lib/routes.test.ts   (Node >= 22.18 strips TS types by default)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { appHref, clientHref, docHref, eventHref, eventIdOnPage, isUuid, recordIdParam, vendorHref } from "./routes.ts";

const ID = "0f5a3a8e-2b8e-4c39-9a52-8f0d6c1f7e11";

test("detail links use the static view page with the id in the query", () => {
  assert.equal(eventHref(ID), `/events/view?id=${ID}`);
  assert.equal(clientHref(ID), `/clients/view?id=${ID}`);
  assert.equal(vendorHref(ID), `/vendors/view?id=${ID}`);
  assert.equal(docHref("quotation", ID), `/quotations/view?id=${ID}`);
  assert.equal(docHref("work_order", ID), `/work-orders/view?id=${ID}`);
});

test("detail links encode the id", () => {
  assert.equal(eventHref("a b&c=d/e?f#g"), "/events/view?id=a%20b%26c%3Dd%2Fe%3Ff%23g");
});

test("appHref maps the server's legacy detail links", () => {
  assert.equal(appHref(`/events/${ID}`), `/events/view?id=${ID}`);
  assert.equal(appHref(`/clients/${ID}`), `/clients/view?id=${ID}`);
  assert.equal(appHref(`/vendors/${ID}/`), `/vendors/view?id=${ID}`);
});

test("appHref keeps the extra query", () => {
  assert.equal(appHref(`/events/${ID}?q=advance&tab=money`), `/events/view?id=${ID}&q=advance&tab=money`);
  assert.equal(appHref(`/events/${ID}?`), `/events/view?id=${ID}`);
});

test("appHref leaves view links and every other path unchanged", () => {
  for (const path of [
    `/events/view?id=${ID}`,
    "/events/view",
    "/events",
    "/transactions?type=expense",
    `/events/${ID}/payments`,
    `/reports/${ID}`,
    `/events/${ID}#notes`,
    "/",
    "",
  ]) {
    assert.equal(appHref(path), path);
  }
});

test("isUuid accepts record ids only", () => {
  assert.equal(isUuid(ID), true);
  assert.equal(isUuid(ID.toUpperCase()), true);
  assert.equal(isUuid("00000000-0000-4000-8000-000000000001"), true);
  for (const bad of [null, undefined, "", "view", `${ID} `, ` ${ID}`, `${ID}x`, ID.slice(1), "../org/members/x", "a#b", `${ID}/x`, `${ID}?a=1`]) {
    assert.equal(isUuid(bad), false, String(bad));
  }
});

test("eventIdOnPage reads ?id= on the event view page", () => {
  assert.equal(eventIdOnPage("/events/view", new URLSearchParams({ id: ID })), ID);
  assert.equal(eventIdOnPage("/events/view/", new URLSearchParams({ id: ID, tab: "money" })), ID);
});

test("eventIdOnPage follows a query-only move between two events", () => {
  const OTHER = "1d613e76-ff1b-48e4-843c-b972cbea3ded";
  assert.equal(eventIdOnPage("/events/view", new URLSearchParams(`id=${ID}`)), ID);
  assert.equal(eventIdOnPage("/events/view", new URLSearchParams(`id=${OTHER}`)), OTHER);
});

test("eventIdOnPage refuses an id that is not a UUID", () => {
  for (const q of ["", "id=", "id=view", "id=..%2Forg%2Fmembers%2Fx", "id=a%23b", `id=${ID}x`, `ID=${ID}`]) {
    assert.equal(eventIdOnPage("/events/view", new URLSearchParams(q)), null, q);
  }
  assert.equal(eventIdOnPage("/events/view", null), null);
});

test("eventIdOnPage still reads the old /events/<uuid> address", () => {
  assert.equal(eventIdOnPage(`/events/${ID}`, new URLSearchParams()), ID);
  assert.equal(eventIdOnPage(`/events/${ID}/`, null), ID);
  assert.equal(eventIdOnPage("/events/not-a-uuid", null), null);
});

test("eventIdOnPage is null on every other page", () => {
  const q = new URLSearchParams({ id: ID });
  for (const path of ["/", "/events", "/clients/view", "/vendors/view", `/clients/${ID}`, `/vendors/${ID}`, "/transactions", "/eventsview", `/x/events/${ID}`, null, undefined, ""]) {
    assert.equal(eventIdOnPage(path, q), null, String(path));
  }
});

test("recordIdParam returns a UUID from the query and null for anything else", () => {
  assert.equal(recordIdParam(new URLSearchParams({ open: ID }), "open"), ID);
  assert.equal(recordIdParam(new URLSearchParams({ id: ID, tab: "money" }), "id"), ID);
  for (const v of ["", ".", "..", "../org/members/x", "a/b", "a#b", "%2e%2e", `${ID}/x`, `${ID} `, "view"]) {
    assert.equal(recordIdParam(new URLSearchParams({ open: v }), "open"), null, v);
  }
  assert.equal(recordIdParam(new URLSearchParams({ id: ID }), "open"), null);
  assert.equal(recordIdParam(null, "id"), null);
});

test("pages read ?id= and ?open= only through recordIdParam", () => {
  // A raw searchParams.get("id") / get("open") would hand a crafted value to the API calls.
  const src = join(import.meta.dirname, "..");
  const hits = readdirSync(src, { recursive: true, encoding: "utf8" })
    .map((p) => p.split(sep).join("/"))
    .filter((p) => /\.(ts|tsx)$/.test(p) && !/\.test\.tsx?$/.test(p) && p !== "lib/routes.ts")
    .flatMap((p) =>
      readFileSync(join(src, p), "utf8")
        .split("\n")
        .flatMap((line, i) => (/\.get\(\s*["'`](id|open)["'`]\s*\)/.test(line) ? [`${p}:${i + 1}: ${line.trim()}`] : [])),
    );
  assert.deepEqual(hits, [], `use recordIdParam from lib/routes.ts:\n${hits.join("\n")}`);
});
