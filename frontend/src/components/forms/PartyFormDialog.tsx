"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import { titleCase } from "@/lib/format";
import { VENDOR_CATEGORIES, type Client, type Vendor, type VendorCategory } from "@/lib/types";
import { Button, Dialog, Field, Input, Select, Textarea, useToast } from "@/components/ui";

type Kind = "client" | "vendor";

const CLIENT_FIELDS = ["name", "phone", "email", "company", "city", "address", "gstin", "source", "notes"] as const;
const VENDOR_FIELDS = [
  "name",
  "phone",
  "email",
  "city",
  "address",
  "gstin",
  "pan",
  "upi_id",
  "bank_account_name",
  "bank_account_number",
  "bank_ifsc",
  "agreed_rates",
  "performance_notes",
] as const;

export function PartyFormDialog({
  open,
  onOpenChange,
  kind,
  editing,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  kind: Kind;
  editing?: Client | Vendor | null;
  onSaved?: (p: Client | Vendor) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const init = (editing ?? {}) as Record<string, unknown>;
  const [v, setV] = useState<Record<string, string>>(() =>
    Object.fromEntries((kind === "client" ? CLIENT_FIELDS : VENDOR_FIELDS).map((f) => [f, (init[f] as string) ?? ""])),
  );
  const [category, setCategory] = useState<VendorCategory>((init.service_category as VendorCategory) ?? "other");
  const [rating, setRating] = useState(init.rating ? String(init.rating) : "");
  const [aliases, setAliases] = useState(((init.aliases as string[]) ?? []).join(", "));
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (k: string, val: string) => setV((p) => ({ ...p, [k]: val }));

  const save = useMutation({
    mutationFn: async () => {
      if (!v.name?.trim()) throw new Error("Name is required");
      const body: Record<string, unknown> = { ...v, aliases: aliases.split(",").map((s) => s.trim()).filter(Boolean) };
      if (kind === "vendor") {
        body.service_category = category;
        body.rating = rating ? Number(rating) : null;
      }
      if (kind === "client") {
        return editing ? api.patchClient(editing.id, body) : api.createClient(body as unknown as Client);
      }
      return editing ? api.patchVendor(editing.id, body) : api.createVendor(body as unknown as Vendor);
    },
    onSuccess: async (p) => {
      await Promise.all(
        (kind === "client" ? ["clients", "client"] : ["vendors", "vendor"]).map((k) => qc.invalidateQueries({ queryKey: [k] })),
      );
      toast(editing ? "Saved" : `${kind === "client" ? "Client" : "Vendor"} “${p.name}” added`);
      onSaved?.(p);
      onOpenChange(false);
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Could not save"),
  });

  const label = kind === "client" ? "client" : "vendor";
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? `Edit ${label}` : `Add ${label}`}
      description={editing ? undefined : "Name and phone are enough to start."}
      footer={
        <Button loading={save.isPending} onClick={() => save.mutate()}>
          {editing ? "Save changes" : `Add ${label}`}
        </Button>
      }
    >
      <div className="space-y-5">
        <Field label="Name" required>
          <Input autoFocus value={v.name ?? ""} onChange={(e) => set("name", e.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Phone">
            <Input inputMode="tel" value={v.phone ?? ""} onChange={(e) => set("phone", e.target.value)} />
          </Field>
          {kind === "vendor" ? (
            <Field label="Service">
              <Select value={category} onChange={(e) => setCategory(e.target.value as VendorCategory)}>
                {VENDOR_CATEGORIES.map((c) => (
                  <option key={c} value={c}>{titleCase(c === "dj_sound" ? "DJ / sound" : c)}</option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label="Company">
              <Input value={v.company ?? ""} onChange={(e) => set("company", e.target.value)} />
            </Field>
          )}
        </div>
        <button type="button" className="text-[14px] font-semibold text-brand" onClick={() => setMore((m) => !m)}>
          {more ? "Fewer details" : "More details"}
        </button>
        {more && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Email">
              <Input type="email" value={v.email ?? ""} onChange={(e) => set("email", e.target.value)} />
            </Field>
            <Field label="City">
              <Input value={v.city ?? ""} onChange={(e) => set("city", e.target.value)} />
            </Field>
            <Field label="Address" className="sm:col-span-2">
              <Input value={v.address ?? ""} onChange={(e) => set("address", e.target.value)} />
            </Field>
            <Field label="GSTIN">
              <Input value={v.gstin ?? ""} maxLength={15} onChange={(e) => set("gstin", e.target.value.toUpperCase())} />
            </Field>
            {kind === "client" ? (
              <Field label="How they found you">
                <Input value={v.source ?? ""} onChange={(e) => set("source", e.target.value)} placeholder="Referral, Instagram…" />
              </Field>
            ) : (
              <>
                <Field label="PAN">
                  <Input value={v.pan ?? ""} maxLength={10} onChange={(e) => set("pan", e.target.value.toUpperCase())} />
                </Field>
                <Field label="UPI ID">
                  <Input value={v.upi_id ?? ""} onChange={(e) => set("upi_id", e.target.value)} />
                </Field>
                <Field label="Rating">
                  <Select value={rating} onChange={(e) => setRating(e.target.value)}>
                    <option value="">Not rated</option>
                    {[5, 4, 3, 2, 1].map((r) => (
                      <option key={r} value={r}>{"★".repeat(r)}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Bank account name">
                  <Input value={v.bank_account_name ?? ""} onChange={(e) => set("bank_account_name", e.target.value)} />
                </Field>
                <Field label="Account number">
                  <Input value={v.bank_account_number ?? ""} onChange={(e) => set("bank_account_number", e.target.value)} />
                </Field>
                <Field label="IFSC">
                  <Input value={v.bank_ifsc ?? ""} maxLength={11} onChange={(e) => set("bank_ifsc", e.target.value.toUpperCase())} />
                </Field>
                <Field label="Agreed rates" className="sm:col-span-2">
                  <Textarea value={v.agreed_rates ?? ""} onChange={(e) => set("agreed_rates", e.target.value)} />
                </Field>
                <Field label="Performance notes" className="sm:col-span-2">
                  <Textarea value={v.performance_notes ?? ""} onChange={(e) => set("performance_notes", e.target.value)} />
                </Field>
              </>
            )}
            <Field label="Other names / nicknames" hint="Comma-separated" className="sm:col-span-2">
              <Input value={aliases} onChange={(e) => setAliases(e.target.value)} />
            </Field>
            {kind === "client" && (
              <Field label="Notes" className="sm:col-span-2">
                <Textarea value={v.notes ?? ""} onChange={(e) => set("notes", e.target.value)} />
              </Field>
            )}
          </div>
        )}
        {error && <div className="rounded-xl bg-neg-soft px-4 py-3 text-[14px] font-medium text-neg">{error}</div>}
      </div>
    </Dialog>
  );
}
