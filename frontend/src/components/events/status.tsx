"use client";

import type { T } from "@/i18n/dict";
import { useSession } from "@/lib/session";
import type { EventStatus } from "@/lib/types";
import { Badge } from "@/components/ui";

export const PIPELINE: EventStatus[] = ["enquiry", "discussion", "quotation_sent", "negotiation"];
export const ACTIVE: EventStatus[] = ["confirmed", "planning", "upcoming", "ongoing"];

/** English labels (kept for CSV/exports). UI should use `statusLabel(t, s)`. */
export const STATUS_LABEL: Record<EventStatus, string> = {
  enquiry: "Enquiry",
  discussion: "Discussion",
  quotation_sent: "Quotation sent",
  negotiation: "Negotiation",
  confirmed: "Confirmed",
  planning: "Planning",
  upcoming: "Upcoming",
  ongoing: "Ongoing",
  completed: "Completed",
  cancelled: "Cancelled",
};

export function statusLabel(t: T, s: EventStatus): string {
  return t(`eventStatus.${s}`);
}

export function statusTone(s: EventStatus): "neutral" | "pos" | "neg" | "warn" | "brand" {
  if (PIPELINE.includes(s)) return "warn";
  if (ACTIVE.includes(s)) return "brand";
  if (s === "completed") return "pos";
  return "neutral";
}

/** Chip colours for the calendar (bg + text classes). */
export function statusChip(s: EventStatus): string {
  if (PIPELINE.includes(s)) return "bg-warn-soft text-warn";
  if (ACTIVE.includes(s)) return "bg-brand text-white";
  if (s === "completed") return "bg-pos-soft text-pos";
  return "bg-black/[0.06] text-muted line-through";
}

export function StatusBadge({ status }: { status: EventStatus }) {
  const { t } = useSession();
  return <Badge tone={statusTone(status)}>{statusLabel(t, status)}</Badge>;
}
