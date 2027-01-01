"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Check, Pencil, Plus, RotateCcw, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { cn } from "@/lib/format";
import { logoFromFile, useOrgLogo } from "@/lib/logo";
import { useInvalidateFinancials } from "@/lib/queries";
import { useCan, useSession } from "@/lib/session";
import type { Account, Category, Lang, Org, Role } from "@/lib/types";
import { LANG_LABELS } from "@/i18n/dict";
import { useEntry } from "@/components/forms/EntryProvider";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Label,
  Money,
  Segmented,
  Select,
  Skeleton,
  useToast,
} from "@/components/ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

function Section({ title, sub, action, children }: { title: string; sub?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <Card className="p-6 sm:p-7">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <Label dot="brand">{title}</Label>
          {sub && <p className="mt-2 max-w-2xl text-[14.5px] text-muted">{sub}</p>}
        </div>
        {action}
      </div>
      {children}
    </Card>
  );
}

function ReadOnlyNote({ children }: { children: ReactNode }) {
  return <div className="mb-5 rounded-xl bg-warn-soft px-4 py-3 text-[14px] font-medium text-warn">{children}</div>;
}

/** Inline rename: shows the name, or an input with save/cancel while editing. */
function RenameRow({ name, onSave, busy }: { name: string; onSave: (n: string) => void; busy?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  if (!editing)
    return (
      <span className="inline-flex items-center gap-2">
        <span className="font-semibold">{name}</span>
        <button
          className="text-faint hover:text-brand"
          aria-label={`Rename ${name}`}
          onClick={() => {
            setValue(name);
            setEditing(true);
          }}
        >
          <Pencil className="size-3.5" />
        </button>
      </span>
    );
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim() && value.trim() !== name) onSave(value.trim());
        setEditing(false);
      }}
    >
      <Input autoFocus className="h-9 w-56" value={value} onChange={(e) => setValue(e.target.value)} />
      <Button type="submit" size="sm" loading={busy} aria-label="Save name">
        <Check className="size-4" />
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)} aria-label="Cancel">
        <X className="size-4" />
      </Button>
    </form>
  );
}

/* ------------------------------------------------------------------ Business */

export function BusinessTab() {
  const { org } = useSession();
  const can = useCan();
  if (!org) return <Skeleton className="h-96" />;
  // Keyed so the form re-seeds whenever the org (or its saved data) changes.
  return (
    <div className="space-y-6">
      <BusinessForm key={`${org.id}:${JSON.stringify(org)}`} org={org} editable={can.manageOrg} />
      <LogoSection editable={can.manageOrg} />
    </div>
  );
}

function LogoSection({ editable }: { editable: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const logo = useOrgLogo();
  const [error, setError] = useState<string | null>(null);
  const done = async (msg: string) => {
    await Promise.all([qc.invalidateQueries({ queryKey: ["me"] }), qc.invalidateQueries({ queryKey: ["org-logo"] })]);
    toast(msg);
  };
  const upload = useMutation({
    mutationFn: async (file: File) => api.putOrgLogo(await logoFromFile(file)),
    onSuccess: () => done("Logo saved"),
    onError: (e) => setError(errText(e)),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteOrgLogo(),
    onSuccess: () => done("Logo removed"),
    onError: (e) => setError(errText(e)),
  });
  return (
    <Section title="Logo" sub="Printed at the top of your quotations, work orders and event statements.">
      {!editable && <ReadOnlyNote>Only the owner can change the logo.</ReadOnlyNote>}
      <div className="flex flex-wrap items-center gap-5">
        <div className="grid h-24 w-64 place-items-center rounded-2xl border border-dashed border-line-strong bg-white p-3">
          {logo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logo} alt="Business logo" className="max-h-full max-w-full object-contain" />
          ) : (
            <span className="text-[13px] text-muted">No logo yet</span>
          )}
        </div>
        {editable && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex h-10 cursor-pointer items-center rounded-xl bg-brand px-4 text-[14px] font-semibold text-white hover:bg-brand-hover">
              {upload.isPending ? "Uploading…" : logo ? "Change logo" : "Upload logo"}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                disabled={upload.isPending}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  setError(null);
                  if (file) upload.mutate(file);
                }}
              />
            </label>
            {logo && (
              <Button variant="ghost" loading={remove.isPending} onClick={() => remove.mutate()}>
                Remove
              </Button>
            )}
          </div>
        )}
      </div>
      <p className="mt-3 text-[13px] text-muted">PNG, JPG or WebP. A wide logo on a white or clear background prints best.</p>
      {error && <p className="mt-2 text-[14px] font-medium text-neg">{error}</p>}
    </Section>
  );
}

function BusinessForm({ org, editable }: { org: Org; editable: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({
    name: org.name,
    legal_name: org.legal_name ?? "",
    phone: org.phone ?? "",
    email: org.email ?? "",
    address: org.address ?? "",
    city: org.city ?? "",
    state: org.state ?? "",
    gst_registered: org.gst_registered,
    gstin: org.gstin ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((s) => ({ ...s, [k]: e.target.value }));

  const save = useMutation({
    mutationFn: () => {
      if (f.name.trim().length < 2) throw new Error("Business name is required");
      const gstin = f.gstin.trim().toUpperCase();
      if (f.gst_registered && gstin && !/^[0-9]{2}[A-Z0-9]{13}$/.test(gstin)) throw new Error("GSTIN should be 15 characters, e.g. 27ABCDE1234F1Z5");
      const n = (s: string) => s.trim() || null;
      return api.patchOrg({
        name: f.name.trim(),
        legal_name: n(f.legal_name),
        phone: n(f.phone),
        email: n(f.email),
        address: n(f.address),
        city: n(f.city),
        state: n(f.state),
        gst_registered: f.gst_registered,
        gstin: f.gst_registered ? gstin || null : null,
      });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["me"] });
      toast("Business details saved");
    },
    onError: (e) => setError(errText(e)),
  });

  return (
    <Section title="Business details" sub="Shown on reports and used to identify this business.">
      {!editable && <ReadOnlyNote>Only the owner can change business details.</ReadOnlyNote>}
      <fieldset disabled={!editable} className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Business name" required>
            <Input value={f.name} onChange={set("name")} />
          </Field>
          <Field label="Legal name" hint="As registered, if different">
            <Input value={f.legal_name} onChange={set("legal_name")} />
          </Field>
          <Field label="Phone">
            <Input inputMode="tel" value={f.phone} onChange={set("phone")} />
          </Field>
          <Field label="Email">
            <Input type="email" value={f.email} onChange={set("email")} />
          </Field>
        </div>
        <Field label="Address">
          <Input value={f.address} onChange={set("address")} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="City">
            <Input value={f.city} onChange={set("city")} />
          </Field>
          <Field label="State">
            <Input value={f.state} onChange={set("state")} />
          </Field>
        </div>
        <label className="flex items-center gap-3 text-[15px] font-medium">
          <input
            type="checkbox"
            className="size-4 accent-[var(--color-brand)]"
            checked={f.gst_registered}
            onChange={(e) => setF((s) => ({ ...s, gst_registered: e.target.checked }))}
          />
          This business is registered for GST
        </label>
        {f.gst_registered && (
          <Field label="GSTIN" className="max-w-sm">
            <Input value={f.gstin} onChange={set("gstin")} placeholder="27ABCDE1234F1Z5" className="font-mono uppercase" maxLength={15} />
          </Field>
        )}
        {error && <div className="rounded-xl bg-neg-soft px-4 py-3 text-[14px] font-medium text-neg">{error}</div>}
        {editable && (
          <Button
            loading={save.isPending}
            onClick={() => {
              setError(null);
              save.mutate();
            }}
          >
            Save changes
          </Button>
        )}
      </fieldset>
    </Section>
  );
}

/* ------------------------------------------------------------------ Display */

function Choice({ active, title, sub, onClick }: { active: boolean; title: string; sub: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "rounded-2xl border p-5 text-left transition-colors",
        active ? "border-brand bg-brand-soft" : "border-line bg-card hover:bg-card-soft",
      )}
    >
      <div className="flex items-center justify-between">
        <span className={cn("text-[16px] font-bold", active && "text-brand")}>{title}</span>
        {active && <Check className="size-4 text-brand" />}
      </div>
      <p className="mt-1.5 text-[14px] text-muted">{sub}</p>
    </button>
  );
}

export function DisplayTab() {
  const { prefs, setPrefs, t } = useSession();
  return (
    <div className="space-y-6">
      <Section title="Language" sub="Menus and labels. Your entries stay in whatever language you typed them.">
        <Segmented
          value={prefs.lang}
          onChange={(lang: Lang) => setPrefs({ lang })}
          options={(Object.keys(LANG_LABELS) as Lang[]).map((l) => ({ value: l, label: LANG_LABELS[l] }))}
        />
      </Section>
      <Section title="Mode">
        <div className="grid gap-4 sm:grid-cols-2">
          <Choice
            active={prefs.mode === "simple"}
            title={t("mode.simple")}
            sub="Plain words — money in, money out, profit, money to receive and pay. Best for day-to-day use."
            onClick={() => setPrefs({ mode: "simple" })}
          />
          <Choice
            active={prefs.mode === "advanced"}
            title={t("mode.advanced")}
            sub="Adds accounting views — profit & loss, balance sheet, trial balance and account ledgers."
            onClick={() => setPrefs({ mode: "advanced" })}
          />
        </div>
      </Section>
      <Section title="Theme">
        <Segmented
          value={prefs.theme}
          onChange={(theme) => setPrefs({ theme })}
          options={[
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
        />
      </Section>
    </div>
  );
}

/* ------------------------------------------------------------------ Cash & bank */

export function MoneyAccountsTab() {
  const { orgId } = useSession();
  const can = useCan();
  const entry = useEntry();
  const toast = useToast();
  const invalidate = useInvalidateFinancials();
  const q = useQuery({ queryKey: ["accounts", orgId, "money", "settings"], queryFn: () => api.accounts(true) });
  const [adding, setAdding] = useState(false);

  const patch = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Partial<Account> }) => api.patchAccount(id, body),
    onSuccess: async (a, v) => {
      await invalidate();
      toast(v.body.is_active === false ? `${a.name} archived` : v.body.is_active ? `${a.name} restored` : "Account updated");
    },
    onError: (e) => toast(errText(e), "neg"),
  });

  if (!can.manageAccounts)
    return (
      <Section title="Cash & bank accounts">
        <EmptyState title="Only the owner or accountant can manage cash and bank accounts" />
      </Section>
    );

  return (
    <Section
      title="Cash & bank accounts"
      sub="Every payment comes out of, or goes into, one of these. Opening balances set your starting position."
      action={
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => entry.openTxn("opening_balance", {})}>
            Set opening balance
          </Button>
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus className="size-4" /> Add account
          </Button>
        </div>
      }
    >
      {adding && <AddMoneyAccount onDone={() => setAdding(false)} />}
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-40" />
      ) : q.data.length === 0 ? (
        <EmptyState title="No accounts yet" />
      ) : (
        <ul className="divide-y divide-line">
          {q.data.map((a) => {
            const system = a.system_key != null;
            return (
              <li key={a.id} className={cn("flex flex-wrap items-center justify-between gap-3 py-4", !a.is_active && "opacity-60")}>
                <div>
                  {system ? (
                    <span className="font-semibold">{a.name}</span>
                  ) : (
                    <RenameRow name={a.name} busy={patch.isPending} onSave={(name) => patch.mutate({ id: a.id, body: { name } })} />
                  )}
                  <div className="mt-0.5 flex items-center gap-2 text-[13px] text-muted">
                    <span>{a.subtype === "cash" ? "Cash" : "Bank"}</span>
                    {a.bank_name && <span>· {a.bank_name}</span>}
                    {a.account_number_last4 && <span className="font-mono">· ••{a.account_number_last4}</span>}
                    {system && <Badge>Built-in</Badge>}
                    {!a.is_active && <Badge tone="warn">Archived</Badge>}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <Money paise={a.balance_paise} className="text-[16px] font-bold" tone={a.balance_paise < 0 ? "neg" : undefined} />
                  {!system &&
                    (a.is_active ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          if (a.balance_paise !== 0 && !confirm(`${a.name} still has a balance. Archive it anyway? It will be hidden from new entries.`)) return;
                          patch.mutate({ id: a.id, body: { is_active: false } });
                        }}
                      >
                        <Archive className="size-4" /> Archive
                      </Button>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => patch.mutate({ id: a.id, body: { is_active: true } })}>
                        <RotateCcw className="size-4" /> Restore
                      </Button>
                    ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

function AddMoneyAccount({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidateFinancials();
  const [name, setName] = useState("");
  const [subtype, setSubtype] = useState<"bank" | "cash">("bank");
  const [bank, setBank] = useState("");
  const [last4, setLast4] = useState("");
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => {
      if (name.trim().length < 2) throw new Error("Give the account a name, e.g. “HDFC Current”");
      if (last4 && last4.length !== 4) throw new Error("Enter exactly the last 4 digits");
      return api.addMoneyAccount({
        name: name.trim(),
        subtype,
        bank_name: subtype === "bank" ? bank.trim() || null : null,
        account_number_last4: subtype === "bank" ? last4 || null : null,
      });
    },
    onSuccess: async (a) => {
      await invalidate();
      toast(`${a.name} added`);
      onDone();
    },
    onError: (e) => setError(errText(e)),
  });
  return (
    <div className="mb-5 rounded-2xl border border-line bg-card-soft p-5">
      <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
        <Field label="Account name" required>
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. HDFC Current" />
        </Field>
        <Field label="Type">
          <Segmented
            value={subtype}
            onChange={setSubtype}
            options={[
              { value: "bank", label: "Bank" },
              { value: "cash", label: "Cash" },
            ]}
          />
        </Field>
      </div>
      {subtype === "bank" && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Bank name">
            <Input value={bank} onChange={(e) => setBank(e.target.value)} placeholder="e.g. HDFC Bank" />
          </Field>
          <Field label="Last 4 digits of account number" hint="Only the last 4 — never share full numbers, passwords or PINs">
            <Input inputMode="numeric" maxLength={4} value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, ""))} className="font-mono" />
          </Field>
        </div>
      )}
      {error && <div className="mt-4 rounded-xl bg-neg-soft px-4 py-3 text-[14px] font-medium text-neg">{error}</div>}
      <div className="mt-4 flex gap-2">
        <Button loading={add.isPending} onClick={() => add.mutate()}>
          Add account
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ Categories */

export function CategoriesSettingsTab() {
  const { orgId } = useSession();
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [kind, setKind] = useState<"expense" | "income">("expense");
  const [newName, setNewName] = useState("");
  const q = useQuery({ queryKey: ["categories", orgId, "all"], queryFn: () => api.categories(undefined, true) });
  const refresh = () => qc.invalidateQueries({ queryKey: ["categories"] });

  const add = useMutation({
    mutationFn: () => {
      if (newName.trim().length < 2) throw new Error("Enter a category name");
      return api.addCategory({ name: newName.trim(), kind });
    },
    onSuccess: async (c) => {
      await refresh();
      setNewName("");
      toast(`“${c.name}” added`);
    },
    onError: (e) => toast(errText(e), "neg"),
  });
  const patch = useMutation({
    mutationFn: ({ id, body }: { id: string; body: { name?: string; is_active?: boolean } }) => api.patchCategory(id, body),
    onSuccess: async (c, v) => {
      await refresh();
      toast(v.body.is_active === false ? `“${c.name}” archived` : v.body.is_active ? `“${c.name}” restored` : "Category renamed");
    },
    onError: (e) => toast(errText(e), "neg"),
  });

  const rows = (q.data ?? []).filter((c) => c.kind === kind).sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.name.localeCompare(b.name));
  const editable = can.manageAccounts;

  return (
    <Section
      title="Categories"
      sub="Used to group spending and income in reports. Archived categories stay on old entries but can't be picked for new ones."
      action={
        <Segmented
          value={kind}
          onChange={setKind}
          options={[
            { value: "expense", label: "Expenses" },
            { value: "income", label: "Income" },
          ]}
        />
      }
    >
      {editable && (
        <form
          className="mb-5 flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <Input className="max-w-sm" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={kind === "expense" ? "New expense category, e.g. Mehendi artist" : "New income category"} />
          <Button type="submit" loading={add.isPending}>
            <Plus className="size-4" /> Add
          </Button>
        </form>
      )}
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-40" />
      ) : rows.length === 0 ? (
        <EmptyState title="No categories yet" />
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((c: Category) => (
            <li key={c.id} className={cn("flex flex-wrap items-center justify-between gap-3 py-3", !c.is_active && "opacity-60")}>
              <div className="flex items-center gap-2">
                {editable ? (
                  <RenameRow name={c.name} busy={patch.isPending} onSave={(name) => patch.mutate({ id: c.id, body: { name } })} />
                ) : (
                  <span className="font-semibold">{c.name}</span>
                )}
                {c.is_default ? <Badge>Default</Badge> : <Badge tone="brand">Custom</Badge>}
                {!c.is_active && <Badge tone="warn">Archived</Badge>}
              </div>
              {editable &&
                (c.is_active ? (
                  <Button size="sm" variant="ghost" onClick={() => patch.mutate({ id: c.id, body: { is_active: false } })}>
                    <Archive className="size-4" /> Archive
                  </Button>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => patch.mutate({ id: c.id, body: { is_active: true } })}>
                    <RotateCcw className="size-4" /> Restore
                  </Button>
                ))}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ Team */

const ROLE_HELP: Record<Role, string> = {
  owner: "Everything, including business details and the team.",
  accountant: "All entries, undoing entries, accounting reports and bank accounts. Cannot change events or the team.",
  manager: "Events, clients, vendors and day-to-day entries. Cannot undo entries or see accounting reports.",
};

export function TeamTab() {
  const { orgId, me } = useSession();
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("manager");
  const q = useQuery({ queryKey: ["members", orgId], queryFn: api.members, enabled: can.manageOrg });

  const add = useMutation({
    mutationFn: () => {
      if (!/^\S+@\S+\.\S+$/.test(email.trim())) throw new Error("Enter a valid email address");
      return api.addMember({ email: email.trim().toLowerCase(), role });
    },
    onSuccess: async (m) => {
      await qc.invalidateQueries({ queryKey: ["members"] });
      setEmail("");
      toast(`${m.email} added as ${m.role}`);
    },
    onError: (e) => toast(errText(e), "neg"),
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api.removeMember(userId),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["members"] });
      toast("Removed from this business");
    },
    onError: (e) => toast(errText(e), "neg"),
  });

  if (!can.manageOrg)
    return (
      <Section title="Team">
        <EmptyState title="Only the owner can manage the team" />
      </Section>
    );

  return (
    <div className="space-y-6">
      <Section title="Add a team member" sub="They sign in with this email. Nobody here can move money — the app only records what happened.">
        <form
          className="grid gap-4 sm:grid-cols-[1fr_200px_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <Field label="Email">
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
          </Field>
          <Field label="Role">
            <Select value={role} onChange={(e) => setRole(e.target.value as Role)}>
              <option value="manager">Manager</option>
              <option value="accountant">Accountant</option>
              <option value="owner">Owner</option>
            </Select>
          </Field>
          <Button type="submit" loading={add.isPending}>
            <Plus className="size-4" /> Add
          </Button>
        </form>
        <ul className="mt-5 space-y-1.5 text-[14px] text-muted">
          {(Object.keys(ROLE_HELP) as Role[]).map((r) => (
            <li key={r}>
              <span className="font-semibold capitalize text-ink-2">{r}:</span> {ROLE_HELP[r]}
            </li>
          ))}
        </ul>
      </Section>
      <Section title="People with access">
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data ? (
          <Skeleton className="h-32" />
        ) : (
          <ul className="divide-y divide-line">
            {q.data.map((m) => {
              const self = m.user_id === me?.id;
              return (
                <li key={m.user_id} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                  <div>
                    <div className="font-semibold">
                      {m.full_name || m.email} {self && <span className="text-[13px] font-normal text-muted">(you)</span>}
                    </div>
                    {m.full_name && <div className="text-[13px] text-muted">{m.email}</div>}
                  </div>
                  <div className="flex items-center gap-3">
                    <Badge tone={m.role === "owner" ? "brand" : "neutral"}>{m.role}</Badge>
                    {!self && (
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={remove.isPending && remove.variables === m.user_id}
                        onClick={() => {
                          if (confirm(`Remove ${m.email} from this business?`)) remove.mutate(m.user_id);
                        }}
                      >
                        <Trash2 className="size-4" /> Remove
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </div>
  );
}

/* ------------------------------------------------------------------ Businesses */

export function BusinessesTab() {
  const { me, orgId, selectOrg } = useSession();
  const toast = useToast();
  if (!me) return <Skeleton className="h-40" />;
  return (
    <Section
      title="Your businesses"
      sub="Each business keeps completely separate books."
      action={
        <Link href="/setup">
          <Button size="sm" variant="secondary">
            <Plus className="size-4" /> Add a business
          </Button>
        </Link>
      }
    >
      <ul className="divide-y divide-line">
        {me.memberships.map(({ org, role }) => {
          const current = org.id === orgId;
          return (
            <li key={org.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[16px] font-semibold">{org.name}</span>
                <Badge>{role}</Badge>
                {org.is_demo && <Badge tone="warn">Demo data</Badge>}
                {current && <Badge tone="pos">Current</Badge>}
              </div>
              {!current && (
                <Button
                  size="sm"
                  variant="dark"
                  onClick={() => {
                    selectOrg(org.id);
                    toast(`Switched to ${org.name}`);
                  }}
                >
                  Switch
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
