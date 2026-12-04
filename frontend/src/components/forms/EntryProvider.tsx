"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import type { EventDetail, EventStatus, Txn, TxnKind, Client, Vendor } from "@/lib/types";
import { TxnDialog, type TxnPreset } from "@/components/transactions/TxnDialog";
import { EventFormDialog } from "./EventFormDialog";
import { PartyFormDialog } from "./PartyFormDialog";

/** One place to open any "add/edit" form from anywhere (quick actions, pages, empty states). */
interface Entry {
  openTxn: (kind?: TxnKind, preset?: TxnPreset) => void;
  editTxn: (t: Txn) => void;
  openEvent: (preset?: { client_id?: string; status?: EventStatus }) => void;
  editEvent: (e: EventDetail) => void;
  openParty: (kind: "client" | "vendor", editing?: Client | Vendor) => void;
}

const Ctx = createContext<Entry | null>(null);

export function EntryProvider({ children }: { children: ReactNode }) {
  // `seq` changes on every open so each dialog remounts with fresh state from its props.
  const [seq, setSeq] = useState(0);
  const bump = useCallback(() => setSeq((n) => n + 1), []);
  const [txn, setTxn] = useState<{ open: boolean; kind: TxnKind; preset?: TxnPreset; editing?: Txn | null }>({
    open: false,
    kind: "expense",
  });
  const [ev, setEv] = useState<{ open: boolean; preset?: { client_id?: string; status?: EventStatus }; editing?: EventDetail | null }>({
    open: false,
  });
  const [party, setParty] = useState<{ open: boolean; kind: "client" | "vendor"; editing?: Client | Vendor | null }>({
    open: false,
    kind: "client",
  });

  const value: Entry = {
    openTxn: useCallback((kind = "expense", preset) => { bump(); setTxn({ open: true, kind, preset, editing: null }); }, [bump]),
    editTxn: useCallback((t) => { bump(); setTxn({ open: true, kind: t.kind, editing: t }); }, [bump]),
    openEvent: useCallback((preset) => { bump(); setEv({ open: true, preset, editing: null }); }, [bump]),
    editEvent: useCallback((e) => { bump(); setEv({ open: true, editing: e }); }, [bump]),
    openParty: useCallback((kind, editing) => { bump(); setParty({ open: true, kind, editing: editing ?? null }); }, [bump]),
  };

  return (
    <Ctx.Provider value={value}>
      {children}
      <TxnDialog
        key={`t${seq}`}
        open={txn.open}
        onOpenChange={(o) => setTxn((s) => ({ ...s, open: o }))}
        initialKind={txn.kind}
        preset={txn.preset}
        editing={txn.editing}
      />
      <EventFormDialog
        key={`e${seq}`}
        open={ev.open}
        onOpenChange={(o) => setEv((s) => ({ ...s, open: o }))}
        preset={ev.preset}
        editing={ev.editing}
      />
      <PartyFormDialog
        key={`p${seq}`}
        open={party.open}
        onOpenChange={(o) => setParty((s) => ({ ...s, open: o }))}
        kind={party.kind}
        editing={party.editing}
      />
    </Ctx.Provider>
  );
}

export function useEntry(): Entry {
  const c = useContext(Ctx);
  if (!c) throw new Error("useEntry outside EntryProvider");
  return c;
}
