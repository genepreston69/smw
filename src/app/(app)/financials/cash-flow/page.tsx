import Link from "next/link";
import { Banknote } from "lucide-react";
import { requireAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/service";
import { moneyWhole } from "@/lib/format";
import {
  DOUBTFUL_DAYS_PAST_DUE,
  HORIZON_WEEKS,
  OVERDUE_GRACE_DAYS,
  addDays,
  dayColumns,
  dayLabel,
  forecastGrid,
  summarize,
  weekColumns,
  type GridRow,
} from "@/lib/cashFlow";
import { cashFlowView, loadCashFlow } from "@/lib/cashFlowServer";
import { Alert, Card, EmptyState, StatTile } from "@/components/ui";
import { CashFlowShell } from "./CashFlowShell";

// The rolling 13-week cash forecast, all companies together: opening cash
// (QuickBooks' bank balances) plus expected receipts less expected
// disbursements, by week or by day. See docs/areas/cash-flow.md.
export const maxDuration = 300;

const ROW_CLS: Record<GridRow["kind"], string> = {
  opening: "text-ink-600",
  section: "bg-surface/70 text-[0.68rem] font-semibold uppercase tracking-[0.08em] text-ink-400",
  line: "text-ink-600",
  total: "font-semibold text-ink-900",
  net: "font-semibold text-ink-900",
  ending: "bg-brand-50/60 font-semibold text-ink-900",
  low: "text-ink-600",
};

export default async function CashFlowPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  const sp = await searchParams;
  // Admin-only, like the rest of Financials: verify, then read with the
  // service-role client.
  await requireAdmin();
  const db = createServiceClient();

  const view = cashFlowView((k) => sp[k as keyof typeof sp]);
  const cash = await loadCashFlow(db);
  const { forecast, minimumCash } = cash;
  const hasData = cash.fetchedAt !== null;

  const columns = view === "days" ? dayColumns(forecast) : weekColumns(forecast);
  const rows = forecastGrid(forecast, columns, { showLow: view === "weeks" });
  const summary = summarize(forecast, minimumCash);

  const weekOut = addDays(forecast.today, 6);
  const undecided = forecast.bills.filter(
    (b) => b.status === "unscheduled" && b.date !== null && b.date <= weekOut,
  );
  const undecidedTotal = undecided.reduce((s, b) => s + b.item.balance, 0);
  const { leftOut } = forecast;

  // Cash rows are red below the minimum; flows are red when negative.
  const cellTone = (row: GridRow, value: number) =>
    row.kind === "ending" || row.kind === "low" || row.kind === "opening"
      ? value < minimumCash
        ? "text-bad-600"
        : ""
      : value < 0
        ? "text-bad-600"
        : "";

  return (
    <CashFlowShell
      active="forecast"
      subtitle={`A ${HORIZON_WEEKS}-week forecast of cash in and out of the bank, all companies together, rebuilt every day from QuickBooks and from what you have chosen to pay.`}
      cash={cash}
      exportHref="/api/export/cash-flow"
    >
      {!cash.migrationMissing && !hasData && (
        <Card pad={false}>
          <EmptyState icon={Banknote} title="No cash position yet">
            Use Refresh from QuickBooks to pull the bank balances, the unpaid
            invoices and the unpaid bills. After that the nightly sync keeps
            them current.
          </EmptyState>
        </Card>
      )}

      {hasData && (
        <>
          <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile
              label="Cash today"
              value={moneyWhole(forecast.openingCash)}
              hint={`${cash.bankAccounts.length} bank account${cash.bankAccounts.length === 1 ? "" : "s"}, QuickBooks book balance`}
            />
            <StatTile
              label="Lowest point"
              value={
                <span className={summary.low < minimumCash ? "text-bad-600" : undefined}>
                  {moneyWhole(summary.low)}
                </span>
              }
              hint={`End of ${dayLabel(summary.lowDate)}`}
            />
            <StatTile
              label="Receipts, next 7 days"
              value={moneyWhole(summary.next7Receipts)}
              hint="Expected collections and other receipts"
            />
            <StatTile
              label="Disbursements, next 7 days"
              value={moneyWhole(summary.next7Disbursements)}
              hint="Scheduled, due and recurring"
            />
          </div>

          {summary.firstShortfall && (
            <div className="mb-4">
              <Alert tone="bad">
                Cash is forecast to end {dayLabel(summary.firstShortfall)}{" "}
                {minimumCash > 0
                  ? `below the ${moneyWhole(minimumCash)} minimum`
                  : "overdrawn"}
                . Move or hold disbursements, or pull collections forward,
                before then.
              </Alert>
            </div>
          )}
          {undecided.length > 0 && (
            <div className="mb-4">
              <Alert tone="info">
                {undecided.length} bill{undecided.length === 1 ? "" : "s"}{" "}
                totalling {moneyWhole(undecidedTotal)}{" "}
                {undecided.length === 1 ? "is" : "are"} due within 7 days with
                no decision yet.{" "}
                <Link
                  href="/financials/cash-flow/disbursements"
                  className="font-medium underline"
                >
                  Choose what to pay
                </Link>
                .
              </Alert>
            </div>
          )}

          <div className="mb-3 flex items-center gap-2 text-sm">
            <span className="text-[0.7rem] font-semibold uppercase tracking-[0.08em] text-ink-400">
              Columns
            </span>
            {(
              [
                ["weeks", `${HORIZON_WEEKS} weeks`, "/financials/cash-flow"],
                ["days", "Next 14 days", "/financials/cash-flow?view=days"],
              ] as const
            ).map(([key, label, href]) => (
              <Link
                key={key}
                href={href}
                aria-current={view === key ? "true" : undefined}
                className={`rounded-md border px-3 py-1 ${
                  view === key
                    ? "border-brand-600 bg-brand-50 font-medium text-brand-700"
                    : "border-line bg-white text-ink-600 hover:text-ink-900"
                }`}
              >
                {label}
              </Link>
            ))}
          </div>

          <Card pad={false}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1100px] text-sm">
                <thead className="border-b border-line bg-surface/70 text-right text-[0.68rem] font-semibold uppercase tracking-[0.08em] text-ink-400">
                  <tr>
                    <th className="sticky left-0 z-10 bg-surface px-4 py-2.5 text-left">
                      {view === "days" ? "Day" : "Week"}
                    </th>
                    {columns.map((c) => (
                      <th key={c.key} className="whitespace-nowrap px-3 py-2.5">
                        <div>{c.label}</div>
                        <div className="font-normal normal-case tracking-normal">
                          {c.sublabel}
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/70">
                  {rows.map((row) => (
                    <tr key={row.key} className={ROW_CLS[row.kind]}>
                      <th
                        scope="row"
                        colSpan={row.values ? 1 : columns.length + 1}
                        className={`sticky left-0 z-10 whitespace-nowrap px-4 py-1.5 text-left font-[inherit] ${
                          row.kind === "section"
                            ? "bg-surface"
                            : row.kind === "ending"
                              ? "bg-brand-50"
                              : "bg-white"
                        } ${row.kind === "line" ? "pl-8 font-normal" : ""}`}
                      >
                        {row.label}
                      </th>
                      {row.values?.map((value, i) => (
                        <td
                          key={columns[i].key}
                          className={`whitespace-nowrap px-3 py-1.5 text-right tabular-nums ${cellTone(row, value)}`}
                        >
                          {row.kind === "line" && value === 0 ? "–" : moneyWhole(value)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <p className="mt-3 text-xs text-ink-400">
            Opening cash is the QuickBooks book balance of every bank account,
            all companies added together with no eliminations. Customer
            collections put each unpaid invoice on the day its customer is
            expected to pay, from that customer&rsquo;s own payment history; an
            invoice already past that day is expected within{" "}
            {OVERDUE_GRACE_DAYS} days, and one more than{" "}
            {DOUBTFUL_DAYS_PAST_DUE} days past due is not counted
            {leftOut.doubtfulReceivables > 0 &&
              ` (${moneyWhole(leftOut.doubtfulReceivables)} today)`}
            . Vendor payments scheduled are the bills chosen on the
            Disbursements page, on the day chosen; bills nobody has decided on
            sit on their due date, or today when past due
            {leftOut.heldBills > 0 &&
              `; ${moneyWhole(leftOut.heldBills)} of bills on hold are left out`}
            {leftOut.excludedReceivables > 0 &&
              `; ${moneyWhole(leftOut.excludedReceivables)} of invoices marked not to count are left out`}
            . Everything else, such as payroll and debt service, comes from
            Other cash items. Vendor credits and unapplied customer payments
            are not netted. A cash figure is red when it is below the minimum
            cash balance in Settings ({moneyWhole(minimumCash)}).
          </p>
        </>
      )}
    </CashFlowShell>
  );
}
