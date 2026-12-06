"use client";

import { useQuery } from "@tanstack/react-query";
import { Download, Search } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { downloadCSV, rupees } from "@/lib/csv";
import { vendorHref } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { useEntry } from "@/components/forms/EntryProvider";
import { Stars, vendorCategoryLabel } from "@/components/parties/shared";
import { Badge, Button, EmptyState, ErrorState, Input, Money, PageHeader, Pills, Skeleton, Table, Td, Th } from "@/components/ui";

export default function VendorsPage() {
  const { t, orgId } = useSession();
  const entry = useEntry();
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");
  const [archived, setArchived] = useState(false);

  useEffect(() => {
    const id = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);

  const list = useQuery({
    queryKey: ["vendors", orgId, "list", q, archived],
    queryFn: () => api.vendors({ q: q || undefined, include_inactive: archived }),
    placeholderData: (p) => p,
  });
  const all = useMemo(() => (list.data ?? []).filter((v) => (archived ? !v.is_active : true)), [list.data, archived]);
  const categories = useMemo(() => [...new Set(all.map((v) => v.service_category))].sort(), [all]);

  const rows = useMemo(() => {
    if (filter === "owe") return all.filter((v) => v.payable_paise > 0);
    if (filter === "all") return all;
    return all.filter((v) => v.service_category === filter);
  }, [all, filter]);

  function exportCSV() {
    downloadCSV(
      "vendors",
      ["Name", "Service", "Phone", "City", "GSTIN", "Events", "Total spent (₹)", "To pay (₹)", "Advance given (₹)", "Rating"],
      rows.map((v) => [
        v.name,
        vendorCategoryLabel(v.service_category),
        v.phone,
        v.city,
        v.gstin,
        v.event_count,
        rupees(v.total_spent_paise),
        rupees(v.payable_paise),
        rupees(v.advance_paise),
        v.rating,
      ]),
    );
  }

  return (
    <div>
      <PageHeader
        eyebrow={t("nav.vendors")}
        title={t("page.vendors.title")}
        sub={t("page.vendors.sub")}
        actions={
          <>
            <Button variant="secondary" onClick={exportCSV} disabled={!rows.length}>
              <Download className="size-4" /> {t("action.export")}
            </Button>
            <Button onClick={() => entry.openParty("vendor")}>+ {t("action.addVendor")}</Button>
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input className="pl-10" placeholder={t("common.searchParty")} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-[14px] text-ink-2">
          <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
          {t("vendors.showArchived")}
        </label>
      </div>
      <Pills
        className="mb-6"
        value={filter}
        onChange={setFilter}
        options={[
          { value: "all", label: t("action.all"), count: all.length },
          { value: "owe", label: t("vendors.youOwe"), count: all.filter((v) => v.payable_paise > 0).length },
          ...categories.map((c) => ({ value: c, label: vendorCategoryLabel(c, t), count: all.filter((v) => v.service_category === c).length })),
        ]}
      />

      {list.isError && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
      {list.isLoading && <Skeleton className="h-96" />}
      {list.data &&
        (rows.length === 0 ? (
          <EmptyState
            title={q || filter !== "all" || archived ? t("vendors.noMatch") : t("vendors.empty")}
            sub={t("vendors.emptySub")}
            action={<Button onClick={() => entry.openParty("vendor")}>{t("action.addVendor")}</Button>}
          />
        ) : (
          <Table
            head={
              <>
                <Th>{t("common.vendor")}</Th>
                <Th>{t("common.phone")}</Th>
                <Th right>{t("common.events")}</Th>
                <Th right>{t("vendors.totalSpent")}</Th>
                <Th right>{t("money.toPay")}</Th>
                <Th right>{t("vendors.advanceGiven")}</Th>
                <Th>{t("common.rating")}</Th>
              </>
            }
          >
            {rows.map((v) => (
              <tr key={v.id} className="hover:bg-card-soft">
                <Td>
                  <Link href={vendorHref(v.id)} className="font-semibold text-ink hover:text-brand">
                    {v.name}
                  </Link>
                  {!v.is_active && <Badge className="ml-2">{t("common.archived")}</Badge>}
                  <div className="text-[13.5px] text-muted">
                    {vendorCategoryLabel(v.service_category, t)}
                    {v.city ? ` · ${v.city}` : ""}
                  </div>
                </Td>
                <Td>
                  {v.phone ? (
                    <a href={`tel:${v.phone.replace(/\s/g, "")}`} className="num text-ink-2 hover:text-brand">
                      {v.phone}
                    </a>
                  ) : (
                    <span className="text-faint">—</span>
                  )}
                </Td>
                <Td right className="num">{v.event_count}</Td>
                <Td right>
                  <Money paise={v.total_spent_paise} />
                </Td>
                <Td right>
                  <Money paise={v.payable_paise} tone={v.payable_paise > 0 ? "neg" : "muted"} className="font-semibold" />
                </Td>
                <Td right>
                  <Money paise={v.advance_paise} tone={v.advance_paise > 0 ? undefined : "muted"} />
                </Td>
                <Td>
                  <Stars rating={v.rating} />
                </Td>
              </tr>
            ))}
          </Table>
        ))}
    </div>
  );
}
