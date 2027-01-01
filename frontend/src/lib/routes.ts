/**
 * Links to the detail pages. The app is a static export (plain files, no Next.js server), so
 * each detail page is one file that reads the record id from the query string:
 * /events/view?id=<uuid>, not /events/<uuid>.
 */
type DetailKind = "events" | "clients" | "vendors";

function detailHref(kind: DetailKind, id: string): string {
  return `/${kind}/view?id=${encodeURIComponent(id)}`;
}

export const eventHref = (id: string) => detailHref("events", id);
/** The event's closing statement (accounts summary), a static page like the detail pages. */
export const closingHref = (id: string) => `/events/closing?id=${encodeURIComponent(id)}`;
export const clientHref = (id: string) => detailHref("clients", id);
export const vendorHref = (id: string) => detailHref("vendors", id);

/** Quotations and work orders follow the same pattern: /quotations/view?id=<uuid>. */
export const docHref = (kind: "quotation" | "work_order", id: string) =>
  `/${kind === "quotation" ? "quotations" : "work-orders"}/view?id=${encodeURIComponent(id)}`;

const LEGACY_DETAIL = /^\/(events|clients|vendors)\/([^/?#]+)\/?(?:\?([^#]*))?$/;

/**
 * The server builds links as /events/<id>, /clients/<id> and /vendors/<id> (assistant
 * results, saved drafts, stored conversations). Map those to the detail pages above and
 * keep any extra query (e.g. ?q=); every other path is returned unchanged.
 */
export function appHref(path: string): string {
  const m = LEGACY_DETAIL.exec(path);
  if (!m || m[2] === "view") return path;
  return `/${m[1]}/view?id=${m[2]}${m[3] ? `&${m[3]}` : ""}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Record ids are UUIDs. Anything else in a link (?id=, a path segment) is not a record. */
export function isUuid(value: string | null | undefined): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** Only what the pages need from URLSearchParams / Next's ReadonlyURLSearchParams. */
type QueryLike = { get(name: string): string | null };

/**
 * A record id read from the address (?id=, ?open=), which anyone can craft: the value when it
 * is a UUID, otherwise null. Pages read ids from the query only through this.
 */
export function recordIdParam(searchParams: QueryLike | null | undefined, name: string): string | null {
  const value = searchParams?.get(name) ?? null;
  return isUuid(value) ? value : null;
}

const EVENT_VIEW = /^\/events\/view\/?$/;
const LEGACY_EVENT = /^\/events\/([^/?#]+)(?:\/|$)/;

/**
 * The event the user is looking at, for the assistant's page context: the ?id= of
 * /events/view, or (old address) the <uuid> of /events/<uuid>. Null on every other page and
 * whenever the id is not a UUID.
 */
export function eventIdOnPage(pathname: string | null | undefined, searchParams: QueryLike | null | undefined): string | null {
  if (!pathname) return null;
  if (EVENT_VIEW.test(pathname)) return recordIdParam(searchParams, "id");
  const legacy = LEGACY_EVENT.exec(pathname)?.[1] ?? null;
  return isUuid(legacy) ? legacy : null;
}
