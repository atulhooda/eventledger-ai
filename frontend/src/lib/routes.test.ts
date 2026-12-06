// Run with: node --test src/lib/routes.test.ts   (Node >= 22.6 strips TS types natively)
import { test } from "node:test";
import assert from "node:assert/strict";
import { appHref, clientHref, eventHref, vendorHref } from "./routes.ts";

const ID = "0f5a3a8e-2b8e-4c39-9a52-8f0d6c1f7e11";

test("detail links use the static view page with the id in the query", () => {
  assert.equal(eventHref(ID), `/events/view?id=${ID}`);
  assert.equal(clientHref(ID), `/clients/view?id=${ID}`);
  assert.equal(vendorHref(ID), `/vendors/view?id=${ID}`);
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
