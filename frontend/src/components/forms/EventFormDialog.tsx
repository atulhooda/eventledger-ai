"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import { fmt } from "@/i18n/dict";
import { useLookups } from "@/lib/queries";
import { eventHref } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { EVENT_STATUSES, EVENT_TYPES, type EventDetail, type EventStatus, type EventType } from "@/lib/types";
import { Button, Dialog, Field, Input, MoneyInput, Select, Textarea, useToast } from "@/components/ui";

export function EventFormDialog({
  open,
  onOpenChange,
  editing,
  preset,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  editing?: EventDetail | null;
  preset?: { client_id?: string; status?: EventStatus };
}) {
  const { t } = useSession();
  const L = useLookups();
  const qc = useQueryClient();
  const toast = useToast();
  const router = useRouter();
  const e = editing;
  const [name, setName] = useState(e?.name ?? "");
  const [type, setType] = useState<EventType>(e?.event_type ?? "wedding");
  const [status, setStatus] = useState<EventStatus>(e?.status ?? preset?.status ?? "confirmed");
  const [clientId, setClientId] = useState(e?.client_id ?? preset?.client_id ?? "");
  const [newClient, setNewClient] = useState("");
  const [start, setStart] = useState(e?.start_date ?? "");
  const [end, setEnd] = useState(e?.end_date ?? "");
  const [venue, setVenue] = useState(e?.venue ?? "");
  const [city, setCity] = useState(e?.city ?? "");
  const [guests, setGuests] = useState(e?.guest_count ? String(e.guest_count) : "");
  const [contract, setContract] = useState<number | null>(e?.contract_value_paise || null);
  const [budget, setBudget] = useState<number | null>(e?.budget_paise || null);
  const [notes, setNotes] = useState(e?.notes ?? "");
  const [aliases, setAliases] = useState((e?.aliases ?? []).join(", "));
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      if (name.trim().length < 2) throw new Error(t("eventForm.nameRequired"));
      let cid = clientId || null;
      if (clientId === "__new") {
        if (!newClient.trim()) throw new Error(t("eventForm.newClientRequired"));
        cid = (await api.createClient({ name: newClient.trim() })).id;
      }
      const body = {
        name: name.trim(),
        event_type: type,
        status,
        client_id: cid,
        start_date: start || null,
        end_date: end || null,
        venue: venue.trim() || null,
        city: city.trim() || null,
        guest_count: guests ? Number(guests) : null,
        contract_value_paise: contract ?? 0,
        budget_paise: budget ?? 0,
        notes: notes.trim() || null,
        aliases: aliases
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      };
      return editing ? api.patchEvent(editing.id, body) : api.createEvent(body);
    },
    onSuccess: async (ev) => {
      await Promise.all(["events", "event", "dashboard", "clients"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      toast(editing ? t("eventForm.updated") : fmt(t("eventForm.created"), { name: ev.name }));
      onOpenChange(false);
      if (!editing) router.push(eventHref(ev.id));
    },
    onError: (e) => setError(e instanceof Error ? e.message : t("common.couldNotSave")),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? t("eventForm.editTitle") : t("action.createEvent")}
      description={editing ? undefined : t("eventForm.desc")}
      footer={
        <Button loading={save.isPending} onClick={() => save.mutate()}>
          {editing ? t("common.saveChanges") : t("action.createEvent")}
        </Button>
      }
    >
      <div className="space-y-5">
        <Field label={t("eventForm.name")} required>
          <Input autoFocus value={name} onChange={(ev) => setName(ev.target.value)} placeholder={t("eventForm.namePh")} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("common.type")}>
            <Select value={type} onChange={(e) => setType(e.target.value as EventType)}>
              {EVENT_TYPES.map((et) => (
                <option key={et} value={et}>{t(`eventType.${et}`)}</option>
              ))}
            </Select>
          </Field>
          <Field label={t("common.status")}>
            <Select value={status} onChange={(e) => setStatus(e.target.value as EventStatus)}>
              {EVENT_STATUSES.map((s) => (
                <option key={s} value={s}>{t(`eventStatus.${s}`)}</option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label={t("common.client")}>
          <Select value={clientId} onChange={(e) => setClientId(e.target.value)}>
            <option value="">{t("events.noClientYet")}</option>
            <option value="__new">{t("eventForm.newClient")}</option>
            {L.clients.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </Select>
          {clientId === "__new" && (
            <Input className="mt-2" placeholder={t("eventForm.clientName")} value={newClient} onChange={(e) => setNewClient(e.target.value)} />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("event.contractValue")} hint={t("eventForm.contractHint")}>
            <MoneyInput value={contract} onChange={setContract} />
          </Field>
          <Field label={t("eventForm.budget")} hint={t("eventForm.budgetHint")}>
            <MoneyInput value={budget} onChange={setBudget} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("eventForm.start")}>
            <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field label={t("eventForm.end")}>
            <Input type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t("common.venue")} className="sm:col-span-2">
            <Input value={venue} onChange={(e) => setVenue(e.target.value)} />
          </Field>
          <Field label={t("common.guests")}>
            <Input inputMode="numeric" value={guests} onChange={(e) => setGuests(e.target.value.replace(/\D/g, ""))} />
          </Field>
        </div>
        <Field label={t("common.city")}>
          <Input value={city} onChange={(e) => setCity(e.target.value)} />
        </Field>
        <Field label={t("eventForm.aliases")} hint={t("eventForm.aliasesHint")}>
          <Input value={aliases} onChange={(e) => setAliases(e.target.value)} />
        </Field>
        <Field label={t("common.notes")}>
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        {error && <div className="rounded-xl bg-neg-soft px-4 py-3 text-[14px] font-medium text-neg">{error}</div>}
      </div>
    </Dialog>
  );
}
