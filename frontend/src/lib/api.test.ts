// Run with: node --test src/lib/api.test.ts   (Node >= 22.6 strips TS types natively)
//
// The detail pages take the record id from the address (?id=), which anyone can craft. Every
// id that goes into an API path must stay one encoded path segment, so a crafted id can never
// send the request, with the user's token, to a different API path.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { api, apiPath, setSession } from "./api.ts";

const CRAFTED = ["../org/members/x", "a#b", "x?role=owner", "%2e%2e/org", "a/b", " "];

let calls: string[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  setSession({ token: "t", orgId: "o" });
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

/** The one path segment the id landed in, decoded back. */
function segmentAfter(url: string, prefix: string): string {
  assert.ok(url.startsWith(prefix), `${url} does not start with ${prefix}`);
  const rest = url.slice(prefix.length);
  assert.doesNotMatch(rest, /[/?#]/, `${url}: the id escaped its path segment`);
  return decodeURIComponent(rest);
}

test("apiPath encodes each value as one path segment", () => {
  assert.equal(apiPath`/events/${"../org/members/x"}`, "/events/..%2Forg%2Fmembers%2Fx");
  assert.equal(apiPath`/events/${"a#b"}/tasks`, "/events/a%23b/tasks");
  assert.equal(apiPath`/a/${"x"}/b/${"y?z"}`, "/a/x/b/y%3Fz");
  assert.equal(apiPath`/plain`, "/plain");
});

test("a crafted id never reaches fetch unencoded (JSON requests)", async () => {
  for (const id of CRAFTED) {
    await api.event(id);
    await api.client(id);
    await api.vendor(id);
    await api.clientStatement(id).catch(() => {});
    await api.deleteEvent(id);
    await api.patchVendor(id, {});
    await api.ai.conversation(id);
    assert.equal(segmentAfter(calls[0], "/api/v1/events/"), id);
    assert.equal(segmentAfter(calls[1], "/api/v1/clients/"), id);
    assert.equal(segmentAfter(calls[2], "/api/v1/vendors/"), id);
    assert.equal(calls[3], `/api/v1/clients/${encodeURIComponent(id)}/statement`);
    assert.equal(segmentAfter(calls[4], "/api/v1/events/"), id);
    assert.equal(segmentAfter(calls[5], "/api/v1/vendors/"), id);
    assert.equal(segmentAfter(calls[6], "/api/v1/ai/conversations/"), id);
    calls = [];
  }
});

test("a crafted id never reaches fetch unencoded (uploads and files)", async () => {
  for (const id of CRAFTED) {
    await api.ai.documentFile(id);
    await api.ai.voice(id, new Blob(["x"]), { language: "en" }, "k");
    assert.equal(calls[0], `/api/v1/ai/documents/${encodeURIComponent(id)}/file`);
    assert.equal(calls[1], `/api/v1/ai/conversations/${encodeURIComponent(id)}/voice`);
    calls = [];
  }
});

test("every API path with a value in it goes through apiPath", () => {
  const src = readFileSync(join(import.meta.dirname, "api.ts"), "utf8");
  const body = src.slice(src.indexOf("export const api = {"));
  // A template literal that starts with "/" and is not tagged apiPath`...`.
  const raw = [...body.matchAll(/(?<!apiPath)`\/[^`]*\$\{[^`]*`/g)].map((m) => m[0]);
  assert.deepEqual(raw, []);
  assert.ok((body.match(/apiPath`/g) ?? []).length >= 30);
});
