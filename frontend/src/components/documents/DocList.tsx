"use client";

import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import { docHref } from "@/lib/routes";
import { formatDate, formatINR } from "@/lib/format";
import { useSession } from "@/lib/session";
import { DOC_STATUSES, type DocKind, type DocStatus, type DocSummary } from "@/lib/types";
import { Badge, Button, EmptyState, ErrorState, PageHeader, Pills, Skeleton, Table, Td, Th } from "@/components/ui";

export const DOC_PATH: Record<DocKind, string> = { quotation: "/quotations", work_order: "/work-orders" };

export function StatusPill({ status }: { status: DocStatus }) {
  const { t } = useSession();
  const tone = status === "accepted" ? "pos" : status === "rejected" ? "neg" : status === "sent" ? "brand" : "neutral";
  return <Badge tone={tone}>{t(`doc.status.${status}`)}</Badge>;
}

export function DocList({ kind }: { kind: DocKind }) {
  const { t, orgId } = useSession();
  const router = useRouter();
  const isWO = kind === "work_order";
  const [status, setStatus] = useState<DocStatus | "all">("all");
  const q = useQuery({
    queryKey: ["documents", orgId, kind, status],
    queryFn: () => api.documents({ kind, status: status === "all" ? undefined : status }),
  });
  const base = DOC_PATH[kind];

  return (
    <div>
      <PageHeader
        eyebrow={isWO ? t("doc.wo.eyebrow") : t("doc.q.eyebrow")}
        title={isWO ? t("nav.workOrders") : t("nav.quotations")}
        sub={isWO ? t("doc.wo.sub") : t("doc.q.sub")}
        actions={
          <Button onClick={() => router.push(`${base}/new`)}>
            <Plus className="size-4" /> {isWO ? t("doc.newWorkOrder") : t("doc.newQuotation")}
          </Button>
        }
      />
      <Pills
        className="mb-5"
        value={status}
        onChange={setStatus}
        options={[{ value: "all", label: t("doc.all") }, ...DOC_STATUSES.map((s) => ({ value: s, label: t(`doc.status.${s}`) }))]}
      />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-64" />
      ) : !q.data.length ? (
        <EmptyState
          title={isWO ? t("doc.noneWO") : t("doc.noneQ")}
          sub={isWO ? t("doc.noneSubWO") : t("doc.noneSubQ")}
          action={<Button onClick={() => router.push(`${base}/new`)}>{isWO ? t("doc.newWorkOrder") : t("doc.newQuotation")}</Button>}
        />
      ) : (
        <DocTable docs={q.data} />
      )}
    </div>
  );
}

export function DocTable({ docs, compact }: { docs: DocSummary[]; compact?: boolean }) {
  const { t } = useSession();
  return (
    <Table
      className={compact ? "rounded-none border-x-0 border-b-0 shadow-none" : undefined}
      head={
        <>
          <Th>{t("doc.number")}</Th>
          {!compact && <Th>{t("doc.client")}</Th>}
          {!compact && <Th className="hidden md:table-cell">{t("doc.event")}</Th>}
          {!compact && <Th className="hidden sm:table-cell">{t("doc.date")}</Th>}
          <Th right>{t("doc.total")}</Th>
          <Th right>{t("doc.setStatus")}</Th>
        </>
      }
    >
      {docs.map((d) => {
        const href = docHref(d.kind, d.id);
        return (
          <tr key={d.id} className="hover:bg-card-soft">
            <Td>
              <Link href={href} className="font-semibold text-brand">
                {d.number}
              </Link>
              <div className="max-w-[260px] truncate text-[13px] text-muted">
                {compact ? `${t(`doc.kind.${d.kind}`)} · ${formatDate(d.doc_date)}` : d.title}
              </div>
            </Td>
            {!compact && <Td>{d.client_name ?? "—"}</Td>}
            {!compact && <Td className="hidden md:table-cell">{d.event_name ?? "—"}</Td>}
            {!compact && <Td className="hidden sm:table-cell">{formatDate(d.doc_date, { year: true })}</Td>}
            <Td right className="whitespace-nowrap font-semibold num">
              {formatINR(d.total_paise)}
            </Td>
            <Td right>
              <StatusPill status={d.status} />
            </Td>
          </tr>
        );
      })}
    </Table>
  );
}
