"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageSquare, Trash2 } from "lucide-react";
import { AssistantPanel } from "@/components/assistant/AssistantPanel";
import { useAssistant } from "@/components/assistant/AssistantProvider";
import { Review } from "@/components/assistant/ResultCards";
import { Card, Label, PageHeader, Skeleton } from "@/components/ui";
import { api } from "@/lib/api";
import { cn } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useAiT, type AiKey } from "@/i18n/ai";

export default function AssistantPage() {
  const t = useAiT();
  const { orgId } = useSession();
  const a = useAssistant();
  const qc = useQueryClient();
  const history = useQuery({ queryKey: ["ai", orgId, "conversations", a.conversationId], queryFn: () => api.ai.conversations() });
  const review = useQuery({ queryKey: ["ai", orgId, "daily-review"], queryFn: () => api.ai.dailyReview(), refetchInterval: 60_000 });

  const remove = async (id: string) => {
    await api.ai.deleteConversation(id);
    if (id === a.conversationId) a.newConversation();
    void qc.invalidateQueries({ queryKey: ["ai", orgId, "conversations"] });
  };

  return (
    <div>
      <PageHeader eyebrow="Engageo AI" title={t("ai.title")} sub={t("ai.sub")} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card className="h-[calc(100vh-260px)] min-h-[560px] overflow-hidden">
          <AssistantPanel variant="page" />
        </Card>
        <div className="space-y-6">
          <Card className="p-5">
            <Label dot="brand">{t("ai.mode.review")}</Label>
            <div className="mt-4">{review.data ? <Review data={review.data} /> : <Skeleton className="h-40" />}</div>
          </Card>
          <Card className="p-5">
            <Label>{t("ai.history")}</Label>
            <ul className="mt-3 space-y-1">
              {(history.data ?? []).length === 0 && <li className="text-[14px] text-muted">{t("ai.history.empty")}</li>}
              {(history.data ?? []).map((c) => (
                <li key={c.id} className="group flex items-center gap-1">
                  <button
                    onClick={() => a.loadConversation(c.id)}
                    className={cn(
                      "flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-2 text-left text-[14px] hover:bg-card-soft",
                      c.id === a.conversationId && "bg-brand-soft text-brand",
                    )}
                  >
                    <MessageSquare className="size-4 shrink-0 text-muted" />
                    <span className="min-w-0 flex-1 truncate">{c.title || t(`ai.mode.${c.mode}` as AiKey)}</span>
                    <span className="shrink-0 text-[11.5px] text-muted">
                      {new Date(c.updated_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
                    </span>
                  </button>
                  <button
                    onClick={() => void remove(c.id)}
                    className="rounded-lg p-1.5 text-faint opacity-0 hover:text-neg group-hover:opacity-100 focus:opacity-100"
                    aria-label={t("ai.delete")}
                    title={t("ai.delete")}
                  >
                    <Trash2 className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
