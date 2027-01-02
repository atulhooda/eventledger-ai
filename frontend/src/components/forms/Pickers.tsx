"use client";

import { useMemo, useState } from "react";
import { fmt } from "@/i18n/dict";
import { formatDate } from "@/lib/format";
import { useLookups } from "@/lib/queries";
import { useCan, useSession } from "@/lib/session";
import { SearchSelect, type SearchOption } from "@/components/ui/SearchSelect";
import { PartyFormDialog } from "./PartyFormDialog";

type Common = {
  value: string;
  onChange: (id: string) => void;
  noneLabel?: string;
  className?: string;
  compact?: boolean;
  "aria-label"?: string;
};

/** Search clients or vendors by name, phone, company or city; "+ Add" creates one in place. */
export function PartyPicker({ kind, allowCreate = true, ...p }: Common & { kind: "client" | "vendor"; allowCreate?: boolean }) {
  const { t } = useSession();
  const can = useCan();
  const L = useLookups();
  const [creating, setCreating] = useState<string | null>(null);
  const parties = kind === "client" ? L.clients : L.vendors;
  const options = useMemo<SearchOption[]>(
    () =>
      parties.map((c) => ({
        value: c.id,
        label: c.name,
        hint: [("company" in c ? c.company : null), c.phone, c.city].filter(Boolean).join(" · ") || null,
      })),
    [parties],
  );
  return (
    <>
      <SearchSelect
        {...p}
        options={options}
        placeholder={t(kind === "client" ? "picker.searchClients" : "picker.searchVendors")}
        onCreate={allowCreate && can.manageParties ? (typed) => setCreating(typed) : undefined}
        createLabel={(typed) => fmt(t(kind === "client" ? "picker.addClient" : "picker.addVendor"), { name: typed })}
      />
      {creating != null && (
        <PartyFormDialog
          open
          onOpenChange={(o) => !o && setCreating(null)}
          kind={kind}
          initialName={creating}
          onSaved={(party) => {
            p.onChange(party.id);
            setCreating(null);
          }}
        />
      )}
    </>
  );
}

/** Search events by name, client, city or date. Cancelled events are left out unless selected. */
export function EventPicker({ includeCancelled, ...p }: Common & { includeCancelled?: boolean }) {
  const { t } = useSession();
  const L = useLookups();
  const options = useMemo<SearchOption[]>(
    () =>
      L.events
        .filter((e) => includeCancelled || e.status !== "cancelled" || e.id === p.value)
        .map((e) => ({
          value: e.id,
          label: e.name,
          hint: [e.start_date ? formatDate(e.start_date, { year: true }) : null, e.client_name, e.city].filter(Boolean).join(" · ") || null,
        })),
    [L.events, includeCancelled, p.value],
  );
  return <SearchSelect {...p} options={options} placeholder={t("picker.searchEvents")} />;
}
