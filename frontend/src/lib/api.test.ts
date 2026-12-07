// Run with: node --test src/lib/api.test.ts   (Node >= 22.18 strips TS types by default)
//
// The detail pages take the record id from the address (?id=, ?open=), which anyone can craft.
// The real guard is on the pages: they only pass on a UUID (recordIdParam in routes.ts). This
// file pins the backstop in apiPath. Percent-encoding keeps "?" and "#" inside the id, but it
// cannot keep "/" or dot segments in place: the server decodes %2F before it routes, and the
// browser resolves "." and "..". So those values throw before any request is sent.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { api, apiPath, setSession } from "./api.ts";

// Odd but harmless: each stays one encoded path segment.
const CRAFTED = ["a#b", "x?role=owner", "%2e%2e", "%2F", "...", " "];
// Would move the request to another API path: refused, nothing is fetched.
const REFUSED = ["", ".", "..", "a/b", "../org/members/x", "%2e%2e/org", "a\\b", "..\\org"];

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
  assert.equal(apiPath`/events/${"a#b"}/tasks`, "/events/a%23b/tasks");
  assert.equal(apiPath`/events/${"%2e%2e"}`, "/events/%252e%252e");
  assert.equal(apiPath`/a/${"x"}/b/${"y?z"}`, "/a/x/b/y%3Fz");
  assert.equal(apiPath`/plain`, "/plain");
});

test("apiPath refuses empty, dot and slash values", () => {
  for (const id of REFUSED) {
    assert.throws(() => apiPath`/events/${id}`, /not valid/, JSON.stringify(id));
    assert.throws(() => apiPath`/a/${"ok"}/b/${id}`, /not valid/, JSON.stringify(id));
  }
});

test("a dot or slash id sends no request at all", async () => {
  for (const id of REFUSED) {
    const label = JSON.stringify(id);
    await assert.rejects(async () => api.event(id), /not valid/, label);
    await assert.rejects(async () => api.transaction(id), /not valid/, label);
    await assert.rejects(async () => api.transactionJournal(id), /not valid/, label);
    await assert.rejects(async () => api.ai.documentsForTxn(id), /not valid/, label);
    await assert.rejects(async () => api.deleteTransaction(id), /not valid/, label);
    await assert.rejects(async () => api.removeMember(id), /not valid/, label);
    await assert.rejects(async () => api.ai.documentFile(id), /not valid/, label);
    await assert.rejects(async () => api.ai.voice(id, new Blob(["x"]), { language: "en" }, "k"), /not valid/, label);
  }
  assert.deepEqual(calls, []);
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

/** Paths in api.ts's `api` object that put a value in the path without apiPath. */
export function rawApiPaths(source: string): string[] {
  const body = source.slice(source.indexOf("export const api = {"));
  return [
    // A template literal that starts with "/", has a ${value}, and is not tagged apiPath`...`.
    ...body.matchAll(/(?<!apiPath)`\/[^`]*\$\{[^`]*`/g),
    // A string literal that starts with "/" and is then concatenated: "/events/" + id.
    ...body.matchAll(/["'`]\/[^"'`\n]*["'`]\s*(?:\+|\.concat\()/g),
    // A value concatenated onto a path ending in "/": base + "/" + id, or prefix + "/x/" + id.
    ...body.matchAll(/\+\s*["'`][^"'`\n]*\/["'`]\s*\+/g),
    // An array of path parts joined together: ["/events/tasks", id].join("/").
    ...body.matchAll(/\[\s*["'`]\/[^\]\n]*\]\s*\.join\(/g),
  ].map((m) => m[0]);
}

test("every API path with a value in it goes through apiPath", () => {
  const src = readFileSync(join(import.meta.dirname, "api.ts"), "utf8");
  assert.deepEqual(rawApiPaths(src), []);
  assert.ok((src.match(/apiPath`/g) ?? []).length >= 30);
});

test("the source check catches paths built without apiPath", () => {
  for (const bad of [
    "patchTask: (id, b) => patch<Task>(`/events/tasks/${id}`, b),",
    'patchTask: (id, b) => patch<Task>("/events/tasks/" + id, b),',
    "patchTask: (id, b) => patch<Task>('/events/tasks/' + id, b),",
    'patchTask: (id, b) => patch<Task>("/events/tasks/".concat(id), b),',
    'patchTask: (id, b) => patch<Task>(base + "/" + id, b),',
    'deleteTask: (id) => del(["/events/tasks", id].join("/")),',
    "deleteTask: (id) => del([ '/events/tasks', id ].join('/')),",
  ]) {
    assert.ok(rawApiPaths(`export const api = {\n  ${bad}\n};`).length >= 1, bad);
  }
  for (const ok of ["me: () => get<Me>(\"/me\"),", "event: (id) => get(apiPath`/events/${id}`),"]) {
    assert.deepEqual(rawApiPaths(`export const api = {\n  ${ok}\n};`), [], ok);
  }
});
