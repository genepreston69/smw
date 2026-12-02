"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { money } from "@/lib/format";
import {
  DISBURSEMENT_CATEGORIES,
  FREQUENCIES,
  shortDay,
  type DisbursementCategory,
  type Frequency,
  type ManualItem,
} from "@/lib/cashFlow";
import { Table, Th, buttonCls } from "@/components/ui";
import { deleteForecastItem, saveForecastItem } from "../actions";

export interface ItemView extends ManualItem {
  /** The next date it lands in the forecast; null = not within 13 weeks. */
  next: string | null;
  /** What it adds up to over the 13 weeks. */
  horizonTotal: number;
}

interface Draft {
  id?: string;
  name: string;
  direction: ManualItem["direction"];
  category: DisbursementCategory;
  amount: string;
  frequency: Frequency;
  startDate: string;
  endDate: string;
  active: boolean;
}

const fieldCls =
  "w-full rounded-md border border-line bg-white px-3 py-1.5 text-sm text-ink-900";
const labelCls = "mb-1 block text-sm font-medium text-ink-900";

const label = <T extends { key: string; label: string }>(list: readonly T[], key: string) =>
  list.find((x) => x.key === key)?.label ?? key;

/** Cash that never passes through an invoice or a bill, entered by hand. */
export function ItemsPanel({ items, today }: { items: ItemView[]; today: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);

  const blank = (): Draft => ({
    name: "",
    direction: "disbursement",
    category: "payroll",
    amount: "",
    frequency: "biweekly",
    startDate: today,
    endDate: "",
    active: true,
  });
  const edit = (i: ItemView) =>
    setDraft({
      id: i.id,
      name: i.name,
      direction: i.direction,
      category: i.category,
      amount: String(i.amount),
      frequency: i.frequency,
      startDate: i.startDate,
      endDate: i.endDate ?? "",
      active: i.active,
    });
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => (d ? { ...d, [key]: value } : d));

  const run = (work: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
    setError(null);
    startTransition(async () => {
      const result = await work();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setDraft(null);
      router.refresh();
    });
  };

  const save = () => {
    if (!draft) return;
    const amount = Number(draft.amount.replace(/[$,\s]/g, ""));
    if (!Number.isFinite(amount) || amount <= 0) {
      setError("Enter an amount above zero.");
      return;
    }
    run(() =>
      saveForecastItem({
        id: draft.id,
        name: draft.name,
        direction: draft.direction,
        category: draft.category,
        amount,
        frequency: draft.frequency,
        startDate: draft.startDate,
        endDate: draft.endDate || null,
        active: draft.active,
      }),
    );
  };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <p className="text-sm text-ink-600">
          {items.length === 0
            ? "Nothing entered yet."
            : `${items.length} item${items.length === 1 ? "" : "s"}.`}
        </p>
        {!draft && (
          <button
            type="button"
            onClick={() => {
              setError(null);
              setDraft(blank());
            }}
            className={buttonCls("primary", "sm")}
          >
            <Plus size={14} strokeWidth={2} />
            Add item
          </button>
        )}
      </div>

      {draft && (
        <div className="border-b border-line bg-surface/60 px-4 py-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="sm:col-span-2">
              <label htmlFor="cash-item-name" className={labelCls}>
                Name
              </label>
              <input
                id="cash-item-name"
                value={draft.name}
                onChange={(e) => set("name", e.target.value)}
                placeholder="Biweekly payroll"
                className={fieldCls}
              />
            </div>
            <div>
              <label htmlFor="cash-item-direction" className={labelCls}>
                Cash
              </label>
              <select
                id="cash-item-direction"
                value={draft.direction}
                onChange={(e) => set("direction", e.target.value as Draft["direction"])}
                className={fieldCls}
              >
                <option value="disbursement">Going out</option>
                <option value="receipt">Coming in</option>
              </select>
            </div>
            <div>
              <label htmlFor="cash-item-category" className={labelCls}>
                Category
              </label>
              <select
                id="cash-item-category"
                value={draft.direction === "receipt" ? "other" : draft.category}
                disabled={draft.direction === "receipt"}
                onChange={(e) => set("category", e.target.value as DisbursementCategory)}
                className={fieldCls}
              >
                {draft.direction === "receipt" ? (
                  <option value="other">Other receipts</option>
                ) : (
                  DISBURSEMENT_CATEGORIES.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label}
                    </option>
                  ))
                )}
              </select>
            </div>
            <div>
              <label htmlFor="cash-item-amount" className={labelCls}>
                Amount each time
              </label>
              <input
                id="cash-item-amount"
                inputMode="decimal"
                value={draft.amount}
                onChange={(e) => set("amount", e.target.value)}
                className={fieldCls}
              />
            </div>
            <div>
              <label htmlFor="cash-item-frequency" className={labelCls}>
                How often
              </label>
              <select
                id="cash-item-frequency"
                value={draft.frequency}
                onChange={(e) => set("frequency", e.target.value as Frequency)}
                className={fieldCls}
              >
                {FREQUENCIES.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="cash-item-start" className={labelCls}>
                {draft.frequency === "once" ? "Date" : "First date"}
              </label>
              <input
                id="cash-item-start"
                type="date"
                value={draft.startDate}
                onChange={(e) => set("startDate", e.target.value)}
                className={fieldCls}
              />
            </div>
            {draft.frequency !== "once" && (
              <div>
                <label htmlFor="cash-item-end" className={labelCls}>
                  Last date (optional)
                </label>
                <input
                  id="cash-item-end"
                  type="date"
                  value={draft.endDate}
                  min={draft.startDate}
                  onChange={(e) => set("endDate", e.target.value)}
                  className={fieldCls}
                />
              </div>
            )}
          </div>
          <label className="mt-4 flex items-center gap-2 text-sm text-ink-900">
            <input
              type="checkbox"
              checked={draft.active}
              onChange={(e) => set("active", e.target.checked)}
            />
            Include in the forecast
          </label>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button type="button" onClick={save} disabled={pending} className={buttonCls("primary", "sm")}>
              {pending ? "Saving…" : draft.id ? "Save changes" : "Add to forecast"}
            </button>
            <button
              type="button"
              onClick={() => setDraft(null)}
              disabled={pending}
              className={buttonCls("secondary", "sm")}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && (
        <p role="status" className="border-b border-line px-4 py-2 text-sm text-bad-600">
          {error}
        </p>
      )}

      {items.length > 0 && (
        <Table
          minWidth="min-w-[860px]"
          head={
            <tr>
              <Th>Name</Th>
              <Th>Line on the forecast</Th>
              <Th right>Amount</Th>
              <Th>How often</Th>
              <Th>Next</Th>
              <Th right>Over 13 weeks</Th>
              <Th />
            </tr>
          }
        >
          {items.map((i) => (
            <tr key={i.id} className={i.active ? undefined : "text-ink-400"}>
              <td className="px-4 py-1.5 text-ink-900">
                {i.name}
                {!i.active && <span className="ml-2 text-xs text-ink-400">Not included</span>}
              </td>
              <td className="px-4 py-1.5 text-ink-600">
                {i.direction === "receipt"
                  ? "Other receipts"
                  : label(DISBURSEMENT_CATEGORIES, i.category)}
              </td>
              <td className="whitespace-nowrap px-4 py-1.5 text-right tabular-nums text-ink-900">
                {money(i.amount)}
              </td>
              <td className="px-4 py-1.5 text-ink-600">
                {label(FREQUENCIES, i.frequency)}
                {i.endDate && `, through ${shortDay(i.endDate)}`}
              </td>
              <td className="whitespace-nowrap px-4 py-1.5 text-ink-600">
                {i.next ? shortDay(i.next) : "–"}
              </td>
              <td className="whitespace-nowrap px-4 py-1.5 text-right tabular-nums text-ink-900">
                {i.direction === "receipt" ? money(i.horizonTotal) : money(-i.horizonTotal)}
              </td>
              <td className="whitespace-nowrap px-4 py-1.5 text-right">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    edit(i);
                  }}
                  aria-label={`Edit ${i.name}`}
                  className="rounded p-1 text-ink-600 hover:bg-surface hover:text-ink-900"
                >
                  <Pencil size={15} strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    if (window.confirm(`Remove "${i.name}" from the forecast?`)) {
                      run(() => deleteForecastItem(i.id));
                    }
                  }}
                  aria-label={`Delete ${i.name}`}
                  className="ml-1 rounded p-1 text-ink-600 hover:bg-surface hover:text-bad-600"
                >
                  <Trash2 size={15} strokeWidth={1.75} />
                </button>
              </td>
            </tr>
          ))}
        </Table>
      )}
    </div>
  );
}
