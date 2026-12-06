"use client";

import { useQuery } from "@tanstack/react-query";
import { Download, Search } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { downloadCSV, rupees } from "@/lib/csv";
import { clientHref } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { useEntry } from "@/components/forms/EntryProvider";
import { Badge, Button, EmptyState, ErrorState, Input, Money, PageHeader, Pills, Skeleton, Table, Td, Th } from "@/components/ui";

type Filter = "all" | "owes" | "advance" | "archived";

export default function ClientsPage() {
  const { t, orgId } = useSession();
  const entry = useEntry();
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");

  useEffect(() => {
    const id = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);

  const list = useQuery({
    queryKey: ["clients", orgId, "list", q, filter === "archived"],
    queryFn: () => api.clients({ q: q || undefined, include_inactive: filter === "archived" }),
    placeholderData: (p) => p,
  });

  const all = useMemo(() => list.data ?? [], [list.data]);
  const rows = useMemo(() => {
    if (filter === "owes") return all.filter((c) => c.receivable_paise > 0);
    if (filter === "advance") return all.filter((c) => c.advance_paise > 0);
    if (filter === "archived") return all.filter((c) => !c.is_active);
    return all;
  }, [all, filter]);

  function exportCSV() {
    downloadCSV(
      "clients",
      ["Name", "Company", "Phone", "Email", "City", "Events", "Total business (₹)", "To receive (₹)", "Advance held (₹)"],
      rows.map((c) => [c.name, c.company, c.phone, c.email, c.city, c.event_count, rupees(c.total_business_paise), rupees(c.receivable_paise), rupees(c.advance_paise)]),
    );
  }

  return (
    <div>
      <PageHeader
        eyebrow={t("nav.clients")}
        title={t("page.clients.title")}
        sub={t("page.clients.sub")}
        actions={
          <>
            <Button variant="secondary" onClick={exportCSV} disabled={!rows.length}>
              <Download className="size-4" /> {t("action.export")}
            </Button>
            <Button onClick={() => entry.openParty("client")}>+ {t("action.addClient")}</Button>
          </>
        }
      />

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input className="pl-10" placeholder={t("common.searchParty")} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Pills
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: t("action.all") },
            { value: "owes", label: t("clients.owes"), count: filter === "archived" ? undefined : all.filter((c) => c.receivable_paise > 0).length },
            { value: "advance", label: t("clients.advanceHeld"), count: filter === "archived" ? undefined : all.filter((c) => c.advance_paise > 0).length },
            { value: "archived", label: t("common.archived") },
          ]}
        />
      </div>

      {list.isError && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
      {list.isLoading && <Skeleton className="h-96" />}
      {list.data &&
        (rows.length === 0 ? (
          <EmptyState
            title={q || filter !== "all" ? t("clients.noMatch") : t("clients.empty")}
            sub={t("clients.emptySub")}
            action={<Button onClick={() => entry.openParty("client")}>{t("action.addClient")}</Button>}
          />
        ) : (
          <Table
            head={
              <>
                <Th>{t("common.client")}</Th>
                <Th>{t("common.phone")}</Th>
                <Th right>{t("common.events")}</Th>
                <Th right>{t("clients.totalBusiness")}</Th>
                <Th right>{t("money.toReceive")}</Th>
                <Th right>{t("clients.advanceHeld")}</Th>
              </>
            }
          >
            {rows.map((c) => (
              <tr key={c.id} className="hover:bg-card-soft">
                <Td>
                  <Link href={clientHref(c.id)} className="font-semibold text-ink hover:text-brand">
                    {c.name}
                  </Link>
                  {!c.is_active && <Badge className="ml-2">{t("common.archived")}</Badge>}
                  <div className="text-[13.5px] text-muted">{[c.company, c.city].filter(Boolean).join(" · ") || "—"}</div>
                </Td>
                <Td>
                  {c.phone ? (
                    <a href={`tel:${c.phone.replace(/\s/g, "")}`} className="num text-ink-2 hover:text-brand">
                      {c.phone}
                    </a>
                  ) : (
                    <span className="text-faint">—</span>
                  )}
                </Td>
                <Td right className="num">{c.event_count}</Td>
                <Td right>
                  <Money paise={c.total_business_paise} />
                </Td>
                <Td right>
                  <Money paise={c.receivable_paise} tone={c.receivable_paise > 0 ? "pos" : "muted"} className="font-semibold" />
                </Td>
                <Td right>
                  <Money paise={c.advance_paise} tone={c.advance_paise > 0 ? undefined : "muted"} />
                </Td>
              </tr>
            ))}
          </Table>
        ))}
    </div>
  );
}
