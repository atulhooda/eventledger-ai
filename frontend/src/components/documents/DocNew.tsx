"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { docHref, recordIdParam } from "@/lib/routes";
import { useSession } from "@/lib/session";
import type { DocKind } from "@/lib/types";
import { PageHeader, Skeleton } from "@/components/ui";
import { DOC_PATH } from "./DocList";
import { DocEditor } from "./DocEditor";

function Inner({ kind }: { kind: DocKind }) {
  const { t } = useSession();
  const router = useRouter();
  const sp = useSearchParams();
  const isWO = kind === "work_order";
  const preset = {
    event_id: recordIdParam(sp, "event_id") ?? undefined,
    client_id: recordIdParam(sp, "client_id") ?? undefined,
  };
  return (
    <div>
      <Link
        href={DOC_PATH[kind]}
        className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink"
      >
        <ArrowLeft className="size-4" /> {t("doc.back")}
      </Link>
      <PageHeader
        eyebrow={isWO ? t("doc.wo.eyebrow") : t("doc.q.eyebrow")}
        title={isWO ? t("doc.newWorkOrder") : t("doc.newQuotation")}
        sub={isWO ? t("doc.wo.sub") : t("doc.q.sub")}
      />
      <DocEditor
        kind={kind}
        preset={preset}
        onCancel={() => router.push(DOC_PATH[kind])}
        onSaved={(d) => router.replace(docHref(d.kind, d.id))}
      />
    </div>
  );
}

export function DocNew({ kind }: { kind: DocKind }) {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <Inner kind={kind} />
    </Suspense>
  );
}
