"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { money, moneyWhole } from "@/lib/format";
import { shortDay, type ItemRow, type OpenItemKind } from "@/lib/cashFlow";
import { Table, Th, buttonCls } from "@/components/ui";
import { setItemPlans } from "./actions";

const COPY = {
  bill: {
    party: "Vendor",
    forecast: "Pay date",
    dateLabel: "Pay on",
    set: "Schedule payment",
    hold: "Hold",
    clear: "Clear decision",
    noun: "bill",
    empty: "No unpaid bills match.",
  },
  invoice: {
    party: "Customer",
    forecast: "Expected",
    dateLabel: "Expect payment on",
    set: "Set expected date",
    hold: "Don't count",
    clear: "Back to forecast",
    noun: "invoice",
    empty: "No unpaid invoices match.",
  },
} as const;

/**
 * The open bills (what to disburse, and when) or open invoices (when each is
 * expected). Tick rows, then apply one decision to all of them.
 */
export function OpenItemsTable({
  kind,
  rows,
  groups,
  today,
  cashToday,
  showCompany,
}: {
  kind: OpenItemKind;
  rows: ItemRow[];
  groups: readonly { key: string; label: string }[];
  today: string;
  /** Bills only: cash in the bank now, to show what the selection leaves. */
  cashToday?: number;
  showCompany: boolean;
}) {
  const copy = COPY[kind];
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [group, setGroup] = useState("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [date, setDate] = useState(today);
  const [error, setError] = useState<string | null>(null);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (group === "all" || r.group === group) &&
        (!q ||
          r.party.toLowerCase().includes(q) ||
          (r.docNumber ?? "").toLowerCase().includes(q)),
    );
  }, [rows, group, search]);

  // A selection only ever acts on rows still on screen.
  const chosen = visible.filter((r) => selected.has(r.key));
  const chosenTotal = chosen.reduce((s, r) => s + r.balance, 0);
  const visibleTotal = visible.reduce((s, r) => s + r.balance, 0);
  const allChosen = visible.length > 0 && chosen.length === visible.length;

  const toggle = (key: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const toggleAll = () =>
    setSelected(allChosen ? new Set() : new Set(visible.map((r) => r.key)));

  const apply = (action: "set" | "hold" | "clear") => {
    setError(null);
    startTransition(async () => {
      const result = await setItemPlans({
        kind,
        action,
        date: action === "set" ? date : undefined,
        items: chosen.map((r) => ({ realmId: r.realmId, qbId: r.qbId })),
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSelected(new Set());
      router.refresh();
    });
  };

  const count = (key: string) =>
    key === "all" ? rows.length : rows.filter((r) => r.group === key).length;
  const idle = chosen.length === 0 || pending;

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        {[{ key: "all", label: "All" }, ...groups].map((g) => (
          <button
            key={g.key}
            type="button"
            onClick={() => setGroup(g.key)}
            aria-pressed={group === g.key}
            className={`rounded-md border px-3 py-1 text-sm ${
              group === g.key
                ? "border-brand-600 bg-brand-50 font-medium text-brand-700"
                : "border-line bg-white text-ink-600 hover:text-ink-900"
            }`}
          >
            {g.label} <span className="tabular-nums text-ink-400">{count(g.key)}</span>
          </button>
        ))}
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={`Search ${copy.party.toLowerCase()} or number`}
          aria-label={`Search ${copy.party.toLowerCase()} or number`}
          className="ml-auto w-64 rounded-md border border-line bg-white px-3 py-1.5 text-sm text-ink-900"
        />
      </div>

      <div className="flex flex-wrap items-center gap-3 border-b border-line bg-surface/60 px-4 py-3 text-sm">
        <span className="text-ink-900">
          <span className="font-semibold tabular-nums">{chosen.length}</span> selected
          {chosen.length > 0 && (
            <>
              {" · "}
              <span className="font-semibold tabular-nums">{money(chosenTotal)}</span>
            </>
          )}
        </span>
        {kind === "bill" && cashToday !== undefined && chosen.length > 0 && (
          <span className="text-ink-600">
            Cash today {moneyWhole(cashToday)}, leaving{" "}
            <span
              className={`font-semibold tabular-nums ${cashToday - chosenTotal < 0 ? "text-bad-600" : "text-ink-900"}`}
            >
              {moneyWhole(cashToday - chosenTotal)}
            </span>{" "}
            if these were all paid now
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-ink-600">
            {copy.dateLabel}
            <input
              type="date"
              value={date}
              min={today}
              onChange={(e) => setDate(e.target.value)}
              className="rounded-md border border-line bg-white px-2 py-1 text-sm text-ink-900"
            />
          </label>
          <button
            type="button"
            disabled={idle || !date}
            onClick={() => apply("set")}
            className={buttonCls("primary", "sm")}
          >
            {copy.set}
          </button>
          <button
            type="button"
            disabled={idle}
            onClick={() => apply("hold")}
            className={buttonCls("secondary", "sm")}
          >
            {copy.hold}
          </button>
          <button
            type="button"
            disabled={idle}
            onClick={() => apply("clear")}
            className={buttonCls("secondary", "sm")}
          >
            {copy.clear}
          </button>
        </div>
        {error && (
          <p role="status" className="w-full text-sm text-bad-600">
            {error}
          </p>
        )}
      </div>

      <Table
        minWidth="min-w-[900px]"
        head={
          <tr>
            <Th className="w-10">
              <input
                type="checkbox"
                checked={allChosen}
                onChange={toggleAll}
                aria-label={`Select all ${visible.length} shown`}
              />
            </Th>
            <Th>{copy.party}</Th>
            {showCompany && <Th>Company</Th>}
            <Th>Number</Th>
            <Th>Dated</Th>
            <Th>Due</Th>
            <Th right>Balance</Th>
            <Th>{copy.forecast}</Th>
            <Th>Status</Th>
          </tr>
        }
      >
        {visible.map((r) => (
          <tr key={r.key} className={selected.has(r.key) ? "bg-brand-50/50" : undefined}>
            <td className="px-4 py-1.5">
              <input
                type="checkbox"
                checked={selected.has(r.key)}
                onChange={() => toggle(r.key)}
                aria-label={`Select ${r.party} ${r.docNumber ?? ""}`}
              />
            </td>
            <td className="px-4 py-1.5 text-ink-900">{r.party}</td>
            {showCompany && <td className="px-4 py-1.5 text-ink-600">{r.company}</td>}
            <td className="px-4 py-1.5 text-ink-600">{r.docNumber ?? "–"}</td>
            <td className="whitespace-nowrap px-4 py-1.5 text-ink-600">
              {shortDay(r.txnDate)}
            </td>
            <td className="whitespace-nowrap px-4 py-1.5 text-ink-600">
              {r.dueDate ? shortDay(r.dueDate) : "–"}
              {r.daysPastDue > 0 && (
                <span className="ml-1.5 text-xs text-bad-600">
                  {r.daysPastDue}d past due
                </span>
              )}
            </td>
            <td className="whitespace-nowrap px-4 py-1.5 text-right tabular-nums text-ink-900">
              {money(r.balance)}
            </td>
            <td className="whitespace-nowrap px-4 py-1.5 text-ink-900">
              {r.forecastDate ? shortDay(r.forecastDate) : "–"}
            </td>
            <td className="px-4 py-1.5 text-ink-600">{r.status}</td>
          </tr>
        ))}
        {visible.length === 0 && (
          <tr>
            <td colSpan={showCompany ? 9 : 8} className="px-4 py-10 text-center text-ink-600">
              {copy.empty}
            </td>
          </tr>
        )}
        {visible.length > 0 && (
          <tr className="font-semibold text-ink-900">
            <td />
            <td className="px-4 py-2" colSpan={showCompany ? 5 : 4}>
              {visible.length} {copy.noun}
              {visible.length === 1 ? "" : "s"} shown
            </td>
            <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums">
              {money(visibleTotal)}
            </td>
            <td colSpan={2} />
          </tr>
        )}
      </Table>
    </div>
  );
}
