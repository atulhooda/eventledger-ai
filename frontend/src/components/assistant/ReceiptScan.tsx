"use client";

import { Camera, FileUp, Loader2, ScanLine } from "lucide-react";
import { useRef, useState } from "react";
import { Button, Dialog, Select } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { useLookups } from "@/lib/queries";
import type { AiReceiptResult } from "@/lib/types";
import { useAiT } from "@/i18n/ai";
import { useAssistant } from "./AssistantProvider";
import { DraftCard } from "./DraftCard";

export async function openDocument(id: string) {
  // Opened through the API (authenticated), never from a public URL.
  const win = window.open("", "_blank");
  try {
    const blob = await api.ai.documentFile(id);
    const url = URL.createObjectURL(blob);
    if (win) win.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch {
    win?.close();
  }
}

export function ReceiptScanButton({ variant = "secondary" }: { variant?: "secondary" | "ghost" }) {
  const t = useAiT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} size="sm" onClick={() => setOpen(true)}>
        <ScanLine className="size-4" /> {t("ai.scan")}
      </Button>
      {open && <ReceiptScanDialog open={open} onOpenChange={setOpen} />}
    </>
  );
}

export function ReceiptScanDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useAiT();
  const a = useAssistant();
  const lk = useLookups();
  // Follows the event on screen (which can resolve after this mounts) until the user picks one.
  const [picked, setPicked] = useState<string | null>(null);
  const eventId = picked ?? a.pageEventId ?? "";
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<AiReceiptResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const available = a.status?.receipts ?? false;

  const upload = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    setErr(null);
    setResult(null);
    try {
      setResult(await api.ai.scanReceipt(f, eventId || null));
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : t("ai.err.generic"));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
      if (camRef.current) camRef.current.value = "";
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("ai.scan.title")} description={t("ai.scan.sub")}>
      {!available ? (
        <p className="rounded-xl bg-warn-soft px-4 py-3 text-[14px] text-warn">{t("ai.scan.unavailable")}</p>
      ) : (
        <div className="space-y-4">
          <label className="block">
            <span className="mb-1.5 block text-[14px] font-medium text-ink">{t("ai.scan.event")}</span>
            <Select value={eventId} onChange={(e) => setPicked(e.target.value)}>
              <option value="">{t("ai.f.none")}</option>
              {lk.events.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.name}
                </option>
              ))}
            </Select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <Button variant="secondary" size="lg" onClick={() => fileRef.current?.click()} disabled={busy}>
              <FileUp className="size-5" /> {t("ai.scan.pick")}
            </Button>
            <Button variant="secondary" size="lg" onClick={() => camRef.current?.click()} disabled={busy}>
              <Camera className="size-5" /> {t("ai.scan.camera")}
            </Button>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf"
            className="hidden"
            onChange={(e) => void upload(e.target.files?.[0])}
          />
          <input
            ref={camRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => void upload(e.target.files?.[0])}
          />
          {busy && (
            <div className="flex items-center gap-2 rounded-xl bg-brand-soft px-4 py-3 text-[14px] font-medium text-brand">
              <Loader2 className="size-4 animate-spin" /> {t("ai.scan.reading")}
            </div>
          )}
          {err && <p className="rounded-xl bg-neg-soft px-4 py-3 text-[14px] text-neg">{err}</p>}
          {result && (
            <div className="space-y-3">
              {result.document.duplicate && (
                <p className="rounded-xl bg-warn-soft px-4 py-3 text-[14px] text-warn">{t("ai.scan.duplicate")}</p>
              )}
              <DraftCard draft={result.draft} />
              <button onClick={() => void openDocument(result.document.id)} className="text-[13.5px] font-semibold text-brand hover:underline">
                {t("ai.scan.original")} · {result.document.filename}
              </button>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
