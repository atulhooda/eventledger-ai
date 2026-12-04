"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import { titleCase } from "@/lib/format";
import { useLookups } from "@/lib/queries";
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
      if (name.trim().length < 2) throw new Error("Give the event a name");
      let cid = clientId || null;
      if (clientId === "__new") {
        if (!newClient.trim()) throw new Error("Enter the new client's name");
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
      toast(editing ? "Event updated" : `Event “${ev.name}” created`);
      onOpenChange(false);
      if (!editing) router.push(`/events/${ev.id}`);
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Could not save"),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? "Edit event" : "Create event"}
      description={editing ? undefined : "Only the name is needed now — add the rest whenever you like."}
      footer={
        <Button loading={save.isPending} onClick={() => save.mutate()}>
          {editing ? "Save changes" : "Create event"}
        </Button>
      }
    >
      <div className="space-y-5">
        <Field label="Event name" required>
          <Input autoFocus value={name} onChange={(ev) => setName(ev.target.value)} placeholder="e.g. Sharma Wedding" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Type">
            <Select value={type} onChange={(e) => setType(e.target.value as EventType)}>
              {EVENT_TYPES.map((t) => (
                <option key={t} value={t}>{titleCase(t)}</option>
              ))}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value as EventStatus)}>
              {EVENT_STATUSES.map((s) => (
                <option key={s} value={s}>{titleCase(s)}</option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Client">
          <Select value={clientId} onChange={(e) => setClientId(e.target.value)}>
            <option value="">No client yet</option>
            <option value="__new">+ New client…</option>
            {L.clients.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </Select>
          {clientId === "__new" && (
            <Input className="mt-2" placeholder="Client name" value={newClient} onChange={(e) => setNewClient(e.target.value)} />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Contract value" hint="What the client will pay you in total">
            <MoneyInput value={contract} onChange={setContract} />
          </Field>
          <Field label="Spending budget" hint="What you plan to spend on vendors">
            <MoneyInput value={budget} onChange={setBudget} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Start date">
            <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field label="End date">
            <Input type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Venue" className="sm:col-span-2">
            <Input value={venue} onChange={(e) => setVenue(e.target.value)} />
          </Field>
          <Field label="Guests">
            <Input inputMode="numeric" value={guests} onChange={(e) => setGuests(e.target.value.replace(/\D/g, ""))} />
          </Field>
        </div>
        <Field label="City">
          <Input value={city} onChange={(e) => setCity(e.target.value)} />
        </Field>
        <Field label="Other names for this event" hint="Comma-separated nicknames, e.g. “Sharma ki shaadi” — helps search and the voice assistant">
          <Input value={aliases} onChange={(e) => setAliases(e.target.value)} />
        </Field>
        <Field label="Notes">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        {error && <div className="rounded-xl bg-neg-soft px-4 py-3 text-[14px] font-medium text-neg">{error}</div>}
      </div>
    </Dialog>
  );
}
