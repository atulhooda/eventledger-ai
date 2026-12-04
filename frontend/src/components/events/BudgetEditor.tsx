"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { fmt } from "@/i18n/dict";
import { formatINR, pct } from "@/lib/format";
import { useLookups } from "@/lib/queries";
import { useSession } from "@/lib/session";
import type { EventDetail } from "@/lib/types";
import { Badge, Button, Card, EmptyState, Label, Money, MoneyInput, ProgressBar, Select, useToast } from "@/components/ui";

type Line = { category_id: string; amount: number | null };

/** Category-wise budget vs actual, with an inline editor for the budget lines. */
export function BudgetSection({ ev, canEdit }: { ev: EventDetail; canEdit: boolean }) {
  const { t } = useSession();
  const L = useLookups();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<Line[] | null>(null);
  const [syncTotal, setSyncTotal] = useState(true);
  const [addCat, setAddCat] = useState("");

  const startEdit = () => {
    setEditing(ev.budgets.filter((b) => b.budget_paise > 0).map((b) => ({ category_id: b.category_id, amount: b.budget_paise })));
    setSyncTotal(true);
    setAddCat("");
  };

  const save = useMutation({
    mutationFn: () =>
      api.putBudgets(
        ev.id,
        (editing ?? []).filter((l) => (l.amount ?? 0) > 0).map((l) => ({ category_id: l.category_id, amount_paise: l.amount ?? 0 })),
        syncTotal,
      ),
    onSuccess: async () => {
      await Promise.all(["event", "events", "dashboard"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      toast(t("budget.saved"));
      setEditing(null);
    },
    onError: (e) => toast(e instanceof Error ? e.message : t("budget.couldNotSave"), "neg"),
  });

  const used = new Set((editing ?? []).map((l) => l.category_id));
  const available = L.expenseCategories.filter((c) => !used.has(c.id));
  const editTotal = (editing ?? []).reduce((a, l) => a + (l.amount ?? 0), 0);
  const catName = (id: string) => L.expenseCategories.find((c) => c.id === id)?.name ?? ev.budgets.find((b) => b.category_id === id)?.category_name ?? "—";

  return (
    <Card className="p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <Label>{t("budget.title")}</Label>
        {canEdit && !editing && (
          <Button size="sm" variant="secondary" onClick={startEdit}>
            {ev.budgets.some((b) => b.budget_paise > 0) ? t("budget.edit") : t("budget.plan")}
          </Button>
        )}
      </div>

      {editing ? (
        <div className="space-y-3">
          {editing.length === 0 && <div className="text-[14.5px] text-muted">{t("budget.addCats")}</div>}
          {editing.map((l, i) => (
            <div key={l.category_id} className="flex items-center gap-3">
              <div className="w-40 shrink-0 truncate text-[15px] font-medium sm:w-48">{catName(l.category_id)}</div>
              <MoneyInput
                className="flex-1"
                value={l.amount}
                onChange={(v) => setEditing((p) => (p ?? []).map((x, j) => (j === i ? { ...x, amount: v } : x)))}
              />
              <button
                type="button"
                aria-label={fmt(t("budget.remove"), { name: catName(l.category_id) })}
                className="rounded-lg p-2 text-muted hover:bg-neg-soft hover:text-neg"
                onClick={() => setEditing((p) => (p ?? []).filter((_, j) => j !== i))}
              >
                <Trash2 className="size-4" />
              </button>
            </div>
          ))}
          {available.length > 0 && (
            <Select
              className="h-10"
              value={addCat}
              onChange={(e) => {
                const id = e.target.value;
                if (id) setEditing((p) => [...(p ?? []), { category_id: id, amount: null }]);
                setAddCat("");
              }}
              aria-label={t("budget.addCatAria")}
            >
              <option value="">{t("budget.addCatOption")}</option>
              {available.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </Select>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <label className="flex items-center gap-2 text-[14px] text-ink-2">
              <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={syncTotal} onChange={(e) => setSyncTotal(e.target.checked)} />
              {t("budget.setTotal")} <span className="font-semibold num">{formatINR(editTotal)}</span>
            </label>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => setEditing(null)}>{t("action.cancel")}</Button>
              <Button loading={save.isPending} onClick={() => save.mutate()}>{t("budget.save")}</Button>
            </div>
          </div>
        </div>
      ) : ev.budgets.length === 0 ? (
        <EmptyState title={t("budget.empty")} sub={t("budget.emptySub")} />
      ) : (
        <ul className="space-y-4">
          {ev.budgets.map((b) => (
            <li key={b.category_id}>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[15px]">
                <span className="flex items-center gap-2 font-medium">
                  {b.category_name}
                  {b.alert === "over" && <Badge tone="neg">{t("budget.over")}</Badge>}
                  {b.alert === "warning" && <Badge tone="warn">{t("budget.nearLimit")}</Badge>}
                  {b.budget_paise === 0 && <Badge>{t("budget.notBudgeted")}</Badge>}
                </span>
                <span className="text-muted num">
                  <Money paise={b.actual_paise} className="font-semibold text-ink" />
                  {b.budget_paise > 0 && (
                    <>
                      {" "}
                      {fmt(t("budget.of"), { budget: formatINR(b.budget_paise), pct: pct(b.used_bp) })}
                    </>
                  )}
                </span>
              </div>
              {b.budget_paise > 0 && <ProgressBar bp={b.used_bp} alert={b.alert} />}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
