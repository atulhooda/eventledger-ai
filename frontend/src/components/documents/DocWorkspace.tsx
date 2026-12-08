"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ClipboardList, Copy, Pencil, Printer, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import { docHref } from "@/lib/routes";
import { fmt } from "@/i18n/dict";
import { useCan, useSession } from "@/lib/session";
import { DOC_STATUSES, type ClientDoc, type DocKind, type DocStatus } from "@/lib/types";
import { Button, Card, Dialog, ErrorState, Select, Skeleton, useToast } from "@/components/ui";
import { DOC_PATH, StatusPill } from "./DocList";
import { DocEditor } from "./DocEditor";
import { DocPaper } from "./DocPaper";

export function DocWorkspace({ id, kind }: { id: string; kind: DocKind }) {
  const { t, orgId } = useSession();
  const can = useCan();
  const router = useRouter();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [applyEvent, setApplyEvent] = useState(true);

  const q = useQuery({ queryKey: ["documents", orgId, "one", id], queryFn: () => api.document(id) });
  const refresh = () =>
    Promise.all(["documents", "event", "events", "dashboard"].map((k) => qc.invalidateQueries({ queryKey: [k] })));

  const status = useMutation({
    mutationFn: (s: DocStatus) => api.setDocumentStatus(id, s, kind === "quotation" && applyEvent && can.manageEvents),
    onSuccess: async (d) => {
      await refresh();
      toast(fmt(t("doc.statusChanged"), { status: t(`doc.status.${d.status}`) }));
    },
    onError: (e) => toast(e instanceof Error ? e.message : t("common.couldNotSave"), "neg"),
  });
  const dup = useMutation({
    mutationFn: (k?: DocKind) => api.duplicateDocument(id, k),
    onSuccess: async (d) => {
      await refresh();
      router.push(docHref(d.kind, d.id));
    },
    onError: (e) => toast(e instanceof Error ? e.message : t("common.couldNotSave"), "neg"),
  });
  const del = useMutation({
    mutationFn: () => api.deleteDocument(id),
    onSuccess: async () => {
      await refresh();
      toast(t("doc.deleted"));
      router.push(DOC_PATH[kind]);
    },
    onError: (e) => toast(e instanceof Error ? e.message : t("common.couldNotDelete"), "neg"),
  });

  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-[600px]" />;
  const doc: ClientDoc = q.data;
  const locked = doc.status === "accepted" || doc.status === "rejected";

  if (editing) {
    return (
      <DocEditor
        kind={doc.kind}
        initial={doc}
        onCancel={() => setEditing(false)}
        onSaved={async () => {
          await refresh();
          setEditing(false);
        }}
      />
    );
  }

  return (
    <div>
      <div className="no-print mb-5 flex flex-wrap items-center justify-between gap-3">
        <Link href={DOC_PATH[doc.kind]} className="inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink">
          <ArrowLeft className="size-4" /> {t("doc.back")}
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => window.print()}>
            <Printer className="size-4" /> {t("doc.print")}
          </Button>
          {can.writeTxn && (
            <>
              <Button variant="secondary" size="sm" disabled={locked} title={locked ? t("doc.locked") : undefined} onClick={() => setEditing(true)}>
                <Pencil className="size-4" /> {t("doc.edit")}
              </Button>
              <Button variant="secondary" size="sm" loading={dup.isPending} onClick={() => dup.mutate(undefined)}>
                <Copy className="size-4" /> {t("doc.duplicate")}
              </Button>
              {doc.kind === "quotation" && (
                <Button size="sm" loading={dup.isPending} onClick={() => dup.mutate("work_order")}>
                  <ClipboardList className="size-4" /> {t("doc.toWorkOrder")}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                disabled={doc.status === "accepted"}
                title={doc.status === "accepted" ? t("doc.locked") : undefined}
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 className="size-4 text-neg" />
              </Button>
            </>
          )}
        </div>
      </div>

      {can.writeTxn && (
        <Card className="no-print mb-5 flex flex-wrap items-center gap-x-4 gap-y-2 p-4">
          <span className="text-[13px] font-semibold text-ink-2">{t("doc.setStatus")}</span>
          <StatusPill status={doc.status} />
          <Select
            className="h-9 w-auto min-w-[150px]"
            value={doc.status}
            disabled={status.isPending}
            onChange={(e) => status.mutate(e.target.value as DocStatus)}
          >
            {DOC_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`doc.status.${s}`)}
              </option>
            ))}
          </Select>
          {doc.kind === "quotation" && doc.event_id && can.manageEvents && (
            <label className="flex items-center gap-2 text-[13px] text-ink-2">
              <input type="checkbox" checked={applyEvent} onChange={(e) => setApplyEvent(e.target.checked)} />
              {t("doc.applyEvent")}
            </label>
          )}
          {locked && <span className="text-[13px] text-muted">{t("doc.locked")}</span>}
        </Card>
      )}

      <DocPaper doc={doc} />

      <Dialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={fmt(t("doc.deleteTitle"), { number: doc.number })}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
              {t("doc.keep")}
            </Button>
            <Button variant="danger" loading={del.isPending} onClick={() => del.mutate()}>
              {t("doc.delete")}
            </Button>
          </>
        }
      >
        <p className="text-[14px] text-ink-2">{t("doc.deleteBody")}</p>
      </Dialog>
    </div>
  );
}
