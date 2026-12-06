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
export const clientHref = (id: string) => detailHref("clients", id);
export const vendorHref = (id: string) => detailHref("vendors", id);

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
