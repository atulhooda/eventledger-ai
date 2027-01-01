"use client";

import { useQuery } from "@tanstack/react-query";
import { Card, ErrorState, Label, Skeleton, Table, Td, Th } from "@/components/ui";
import { api } from "@/lib/api";
import { cn } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { AiUsageOp } from "@/lib/types";
import { useAiT } from "@/i18n/ai";

/** Costs are stored as integer micro-rupees (1 ₹ = 1,000,000) so small calls don't round to 0. */
function inrMicro(micro: number): string {
  const r = micro / 1_000_000;
  return `₹${r.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: r < 1 ? 4 : 2 })}`;
}

const OP_LABEL: Record<string, string> = {
  "sarvam:stt": "Speech → text (Sarvam)",
  "sarvam:tts": "Text → speech (Sarvam)",
  "sarvam:llm": "AI model (Sarvam)",
  "sarvam:vision": "Bill scanning (Sarvam)",
  "gemini:llm": "AI model (Gemini)",
  "gemini:vision": "Bill scanning (Gemini)",
  "offline:llm": "Basic mode (rules, free)",
  "engageo:turn": "Assistant turns",
  "engageo:action": "Confirmed actions",
};

function volume(o: AiUsageOp): string {
  const bits: string[] = [];
  if (o.audio_seconds) bits.push(`${Math.round(o.audio_seconds / 6) / 10} min audio`);
  if (o.chars) bits.push(`${o.chars.toLocaleString("en-IN")} chars`);
  if (o.input_tokens || o.output_tokens)
    bits.push(`${o.input_tokens.toLocaleString("en-IN")} in / ${o.output_tokens.toLocaleString("en-IN")} out tokens`);
  return bits.join(" · ") || "—";
}

export function AiUsageTab() {
  const t = useAiT();
  const { orgId } = useSession();
  const usage = useQuery({ queryKey: ["ai", orgId, "usage"], queryFn: () => api.ai.usage() });
  const status = useQuery({ queryKey: ["ai", orgId, "status"], queryFn: () => api.ai.status() });

  if (usage.error) return <ErrorState error={usage.error} onRetry={() => void usage.refetch()} />;
  const u = usage.data;
  const s = status.data;
  const maxDay = Math.max(1, ...(u?.daily ?? []).map((d) => d.cost_micro_inr));

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[20px] font-bold tracking-tight">{t("ai.usage.title")}</h2>
        <p className="mt-1 text-[14.5px] text-muted">{t("ai.usage.sub")}</p>
      </div>

      <Card className="p-5">
        <Label>{t("ai.usage.status")}</Label>
        {s ? (
          <dl className="mt-3 grid gap-3 text-[14px] sm:grid-cols-3">
            <div>
              <dt className="text-muted">{t("ai.usage.model")}</dt>
              <dd className={cn("font-semibold", s.llm === "offline" && "text-warn")}>
                {s.llm !== "offline" ? s.llm_model : t("ai.usage.basic")}
              </dd>
            </div>
            <div>
              <dt className="text-muted">{t("ai.usage.speech")}</dt>
              <dd className={cn("font-semibold", !s.speech && "text-warn")}>
                {s.speech ? `${t("ai.usage.on")} · ${s.stt_model} / ${s.tts_model}` : t("ai.usage.off")}
              </dd>
            </div>
            <div>
              <dt className="text-muted">{t("ai.scan")}</dt>
              <dd className={cn("font-semibold", !s.receipts && "text-warn")}>{s.receipts ? t("ai.usage.on") : t("ai.usage.off")}</dd>
            </div>
          </dl>
        ) : (
          <Skeleton className="mt-3 h-12" />
        )}
      </Card>

      {!u ? (
        <Skeleton className="h-64" />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
            {[
              [t("ai.usage.cost"), inrMicro(u.estimated_cost_micro_inr)],
              [t("ai.usage.sessions"), u.voice_sessions.toLocaleString("en-IN")],
              [t("ai.usage.turns"), u.turns.toLocaleString("en-IN")],
              [t("ai.usage.latency"), u.avg_turn_latency_ms ? `${(u.avg_turn_latency_ms / 1000).toFixed(1)} s` : "—"],
              [t("ai.usage.saved"), u.actions_saved.toLocaleString("en-IN")],
              [t("ai.usage.failed"), u.actions_failed.toLocaleString("en-IN")],
            ].map(([label, value]) => (
              <Card key={label} className="p-5">
                <Label>{label}</Label>
                <div className="mt-3 text-[26px] font-extrabold tracking-tight num">{value}</div>
              </Card>
            ))}
          </div>

          {u.operations.length === 0 ? (
            <Card className="p-6 text-[14.5px] text-muted">{t("ai.usage.empty")}</Card>
          ) : (
            <Card className="overflow-hidden">
              <Table
                head={
                  <>
                    <Th>{t("ai.usage.op")}</Th>
                    <Th right>{t("ai.usage.requests")}</Th>
                    <Th right>{t("ai.usage.failed")}</Th>
                    <Th>{t("ai.usage.volume")}</Th>
                    <Th right>{t("ai.usage.avgLatency")}</Th>
                    <Th right>{t("ai.usage.cost")}</Th>
                  </>
                }
              >
                {u.operations.map((o) => (
                  <tr key={`${o.provider}:${o.operation}`}>
                    <Td className="font-medium">{OP_LABEL[`${o.provider}:${o.operation}`] ?? `${o.provider} · ${o.operation}`}</Td>
                    <Td right>{o.requests.toLocaleString("en-IN")}</Td>
                    <Td right className={cn(o.failed > 0 && "text-neg")}>
                      {o.failed}
                    </Td>
                    <Td className="text-muted">{volume(o)}</Td>
                    <Td right>{o.avg_latency_ms ? `${o.avg_latency_ms.toLocaleString("en-IN")} ms` : "—"}</Td>
                    <Td right>{o.cost_micro_inr ? inrMicro(o.cost_micro_inr) : "—"}</Td>
                  </tr>
                ))}
              </Table>
            </Card>
          )}

          {u.daily.length > 0 && (
            <Card className="p-5">
              <Label>{t("ai.usage.cost")}</Label>
              <div className="mt-4 flex h-32 items-end gap-1" role="img" aria-label={t("ai.usage.cost")}>
                {u.daily.map((d) => (
                  <div
                    key={d.date}
                    title={`${d.date}: ${inrMicro(d.cost_micro_inr)} · ${d.requests}`}
                    className="min-w-1 flex-1 rounded-t bg-brand"
                    style={{ height: `${Math.max(2, (d.cost_micro_inr / maxDay) * 100)}%` }}
                  />
                ))}
              </div>
            </Card>
          )}

          <Card className="p-5">
            <Label>{t("ai.usage.pricing")}</Label>
            <dl className="mt-3 grid gap-x-6 gap-y-1.5 text-[13.5px] sm:grid-cols-2">
              <div className="flex justify-between gap-2">
                <dt className="text-muted">Sarvam STT</dt>
                <dd className="num">₹{u.pricing.sarvam_stt_inr_per_min} / min</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted">Sarvam TTS</dt>
                <dd className="num">₹{u.pricing.sarvam_tts_inr_per_1k_chars} / 1k chars</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted">Sarvam AI model input</dt>
                <dd className="num">₹{u.pricing.sarvam_llm_input_inr_per_1m} / 1M tokens</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted">Sarvam AI model output</dt>
                <dd className="num">₹{u.pricing.sarvam_llm_output_inr_per_1m} / 1M tokens</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted">Gemini input</dt>
                <dd className="num">${u.pricing.gemini_input_usd_per_1m} / 1M tokens</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted">Gemini output</dt>
                <dd className="num">${u.pricing.gemini_output_usd_per_1m} / 1M tokens</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted">USD → INR</dt>
                <dd className="num">{u.pricing.usd_to_inr}</dd>
              </div>
            </dl>
            <p className="mt-3 text-[12.5px] text-muted">PRICE_* and USD_TO_INR in the backend environment.</p>
          </Card>
        </>
      )}
    </div>
  );
}
