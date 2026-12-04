"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useSession } from "./session";

/** Shared lookups used by forms and pickers. Keys are scoped by org. */
export function useLookups() {
  const { orgId } = useSession();
  const enabled = !!orgId;
  const categories = useQuery({ queryKey: ["categories", orgId], queryFn: () => api.categories(), enabled, staleTime: 60_000 });
  const moneyAccounts = useQuery({ queryKey: ["accounts", orgId, "money"], queryFn: () => api.accounts(true), enabled });
  const events = useQuery({ queryKey: ["events", orgId, "lookup"], queryFn: () => api.events(), enabled });
  const clients = useQuery({ queryKey: ["clients", orgId, "lookup"], queryFn: () => api.clients(), enabled });
  const vendors = useQuery({ queryKey: ["vendors", orgId, "lookup"], queryFn: () => api.vendors(), enabled });
  return {
    expenseCategories: (categories.data ?? []).filter((c) => c.kind === "expense"),
    incomeCategories: (categories.data ?? []).filter((c) => c.kind === "income"),
    categories: categories.data ?? [],
    moneyAccounts: (moneyAccounts.data ?? []).filter((a) => a.is_active),
    events: events.data ?? [],
    clients: clients.data ?? [],
    vendors: vendors.data ?? [],
    loading: categories.isLoading || moneyAccounts.isLoading,
  };
}

/** After any financial write, everything derived from the ledger may change. */
export function useInvalidateFinancials() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      ["transactions", "dashboard", "events", "event", "clients", "client", "vendors", "vendor", "reports", "accounts", "categories", "statement", "bills"].map(
        (k) => qc.invalidateQueries({ queryKey: [k] }),
      ),
    );
}
