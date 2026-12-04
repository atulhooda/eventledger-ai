"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { fmt } from "@/i18n/dict";
import { cn, daysFromToday, formatDate } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { Task } from "@/lib/types";
import { Button, Card, Input, Label, useToast } from "@/components/ui";

export function TaskList({ eventId, tasks, canEdit }: { eventId: string; tasks: Task[]; canEdit: boolean }) {
  const { t: tr } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [who, setWho] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["event"] });
  const onError = (e: unknown) => toast(e instanceof Error ? e.message : tr("tasks.couldNotUpdate"), "neg");

  const add = useMutation({
    mutationFn: () => api.addTask(eventId, { title: title.trim(), due_date: due || null, assignee_name: who.trim() || null }),
    onSuccess: async () => {
      setTitle("");
      setDue("");
      setWho("");
      await refresh();
    },
    onError,
  });
  const toggle = useMutation({
    mutationFn: (t: Task) => api.patchTask(t.id, { is_done: !t.is_done }),
    onSuccess: refresh,
    onError,
  });
  const remove = useMutation({ mutationFn: (id: string) => api.deleteTask(id), onSuccess: refresh, onError });

  const done = tasks.filter((t) => t.is_done).length;

  return (
    <Card className="p-6">
      <div className="mb-4 flex items-center justify-between">
        <Label>{tr("tasks.title")}</Label>
        {tasks.length > 0 && (
          <span className="font-mono text-[12px] text-muted">
            {fmt(tr("tasks.done"), { done, total: tasks.length })}
          </span>
        )}
      </div>
      {tasks.length === 0 && <div className="mb-4 text-[14.5px] text-muted">{tr("tasks.empty")}</div>}
      <ul className="divide-y divide-line">
        {tasks.map((t) => {
          const overdue = !t.is_done && t.due_date && daysFromToday(t.due_date) < 0;
          return (
            <li key={t.id} className="group flex items-start gap-3 py-2.5">
              <input
                type="checkbox"
                className="mt-1 size-4 accent-[var(--brand)]"
                checked={t.is_done}
                disabled={!canEdit || toggle.isPending}
                onChange={() => toggle.mutate(t)}
                aria-label={t.title}
              />
              <div className="min-w-0 flex-1">
                <div className={cn("text-[15px]", t.is_done && "text-muted line-through")}>{t.title}</div>
                {(t.due_date || t.assignee_name) && (
                  <div className={cn("text-[13px]", overdue ? "text-neg" : "text-muted")}>
                    {t.due_date && fmt(tr(overdue ? "tasks.overdue" : "tasks.due"), { date: formatDate(t.due_date) })}
                    {t.due_date && t.assignee_name && " · "}
                    {t.assignee_name}
                  </div>
                )}
              </div>
              {canEdit && (
                <button
                  className="rounded-lg p-1.5 text-faint opacity-0 hover:text-neg group-hover:opacity-100 focus:opacity-100"
                  aria-label={fmt(tr("tasks.delete"), { title: t.title })}
                  onClick={() => remove.mutate(t.id)}
                >
                  <Trash2 className="size-4" />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {canEdit && (
        <form
          className="mt-4 space-y-2 border-t border-line pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) add.mutate();
          }}
        >
          <Input placeholder={tr("tasks.placeholder")} value={title} onChange={(e) => setTitle(e.target.value)} />
          <div className="flex gap-2">
            <Input type="date" className="h-10" value={due} onChange={(e) => setDue(e.target.value)} aria-label={tr("tasks.dueAria")} />
            <Input className="h-10" placeholder={tr("tasks.who")} value={who} onChange={(e) => setWho(e.target.value)} />
            <Button type="submit" disabled={!title.trim()} loading={add.isPending}>
              {tr("common.add")}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
