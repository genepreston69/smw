import Link from "next/link";
import { ClipboardCheck } from "lucide-react";
import { requireAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/service";
import { money, moneyWhole } from "@/lib/format";
import { dayLabel, favorable, shortDay, type VarianceWeek } from "@/lib/cashFlow";
import {
  VARIANCE_WEEK_CHOICES,
  cashVarianceWeeks,
  loadCashVariance,
} from "@/lib/cashFlowServer";
import { Card, CardTitle, EmptyState, Table, Th } from "@/components/ui";
import { CashFlowShell } from "../CashFlowShell";

// Each day's actual cash in and out of the bank (from the ledger) against the
// plan locked at the start of its week. Every difference shows: there is no
// tolerance to hide inside.
export const maxDuration = 300;

const num = "whitespace-nowrap px-3 py-1.5 text-right tabular-nums";

function Variance({ value }: { value: number | null }) {
  if (value === null) return <td className={`${num} text-ink-400`}>–</td>;
  return (
    <td
      className={`${num} font-medium ${
        value < 0 ? "text-bad-600" : value > 0 ? "text-ok-600" : "text-ink-600"
      }`}
    >
      {value > 0 ? "+" : ""}
      {moneyWhole(value)}
    </td>
  );
}

const amount = (value: number | null) => (
  <td className={`${num} text-ink-900`}>{value === null ? "–" : moneyWhole(value)}</td>
);

const both = (a: number | null, b: number | null) => a !== null && b !== null;

function WeekTable({ week, today }: { week: VarianceWeek; today: string }) {
  const t = week.toDate;
  return (
    <Card pad={false} className="mb-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-3">
        <h2 className="text-sm font-semibold text-ink-900">
          Week of {shortDay(week.weekStart)} – {shortDay(week.weekEnd)}
          {week.weekStart <= today && today <= week.weekEnd && (
            <span className="ml-2 text-xs font-normal text-ink-400">This week</span>
          )}
        </h2>
        <p className="text-xs text-ink-400">
          {week.lockedOn
            ? `Plan locked the morning of ${dayLabel(week.lockedOn)}`
            : "No plan was locked for this week"}
        </p>
      </div>
      <Table
        minWidth="min-w-[1080px]"
        head={
          <>
            <tr>
              <th />
              {["Receipts", "Disbursements", "Ending cash"].map((group) => (
                <th
                  key={group}
                  colSpan={3}
                  className="border-l border-line px-3 py-2 text-center"
                >
                  {group}
                </th>
              ))}
            </tr>
            <tr>
              <Th>Day</Th>
              {[0, 1, 2].map((i) => (
                <FragmentHead key={i} />
              ))}
            </tr>
          </>
        }
      >
        {week.days.map((d) => (
          <tr key={d.date} className={d.past ? undefined : "text-ink-400"}>
            <td className="whitespace-nowrap px-4 py-1.5 text-ink-900">
              {dayLabel(d.date)}
              {d.date === today && <span className="ml-2 text-xs text-ink-400">Today</span>}
            </td>
            {amount(d.planReceipts)}
            {amount(d.actualReceipts)}
            <Variance
              value={
                both(d.planReceipts, d.actualReceipts)
                  ? favorable("receipts", d.planReceipts as number, d.actualReceipts as number)
                  : null
              }
            />
            {amount(d.planDisbursements)}
            {amount(d.actualDisbursements)}
            <Variance
              value={
                both(d.planDisbursements, d.actualDisbursements)
                  ? favorable(
                      "disbursements",
                      d.planDisbursements as number,
                      d.actualDisbursements as number,
                    )
                  : null
              }
            />
            {amount(d.planEnding)}
            {amount(d.actualEnding)}
            <Variance
              value={
                both(d.planEnding, d.actualEnding)
                  ? Math.round(((d.actualEnding as number) - (d.planEnding as number)) * 100) / 100
                  : null
              }
            />
          </tr>
        ))}
        <tr className="bg-surface/60 font-semibold text-ink-900">
          <td className="px-4 py-2">
            {t.days === 0
              ? "Nothing to compare yet"
              : `Week to date, ${t.days} day${t.days === 1 ? "" : "s"}`}
          </td>
          {amount(t.days ? t.planReceipts : null)}
          {amount(t.days ? t.actualReceipts : null)}
          <Variance value={t.days ? favorable("receipts", t.planReceipts, t.actualReceipts) : null} />
          {amount(t.days ? t.planDisbursements : null)}
          {amount(t.days ? t.actualDisbursements : null)}
          <Variance
            value={
              t.days
                ? favorable("disbursements", t.planDisbursements, t.actualDisbursements)
                : null
            }
          />
          <td colSpan={2} className="px-3 py-2 text-right text-xs font-normal text-ink-600">
            Net cash against plan
          </td>
          <Variance
            value={
              t.days
                ? Math.round(
                    (favorable("receipts", t.planReceipts, t.actualReceipts) +
                      favorable("disbursements", t.planDisbursements, t.actualDisbursements)) *
                      100,
                  ) / 100
                : null
            }
          />
        </tr>
      </Table>
    </Card>
  );
}

function FragmentHead() {
  return (
    <>
      <Th right className="border-l border-line">
        Plan
      </Th>
      <Th right>Actual</Th>
      <Th right>Variance</Th>
    </>
  );
}

export default async function CashVariancePage({
  searchParams,
}: {
  searchParams: Promise<{ weeks?: string }>;
}) {
  const sp = await searchParams;
  await requireAdmin();
  const weekCount = cashVarianceWeeks((k) => sp[k as keyof typeof sp]);
  const variance = await loadCashVariance(createServiceClient(), weekCount);
  const anyPlan = variance.weeks.some((w) => w.lockedOn);

  return (
    <CashFlowShell
      active="variance"
      subtitle="Every day's actual cash in and out of the bank against the plan locked at the start of its week. There is no tolerance: every difference shows, in green when it helps cash and red when it hurts."
      cash={{ migrationMissing: variance.migrationMissing }}
      exportHref={`/api/export/cash-flow?weeks=${weekCount}`}
    >
      {!variance.migrationMissing && (
        <>
          <div className="mb-3 flex items-center gap-2 text-sm">
            <span className="text-[0.7rem] font-semibold uppercase tracking-[0.08em] text-ink-400">
              Show
            </span>
            {VARIANCE_WEEK_CHOICES.map((n) => (
              <Link
                key={n}
                href={
                  n === 2
                    ? "/financials/cash-flow/variance"
                    : `/financials/cash-flow/variance?weeks=${n}`
                }
                aria-current={n === weekCount ? "true" : undefined}
                className={`rounded-md border px-3 py-1 ${
                  n === weekCount
                    ? "border-brand-600 bg-brand-50 font-medium text-brand-700"
                    : "border-line bg-white text-ink-600 hover:text-ink-900"
                }`}
              >
                {n} weeks
              </Link>
            ))}
          </div>

          {!anyPlan && (
            <Card pad={false} className="mb-4">
              <EmptyState icon={ClipboardCheck} title="No plan has been locked yet">
                The nightly sync keeps each morning&rsquo;s forecast, and the
                first one of a week becomes that week&rsquo;s plan. Actual
                cash is shown below in the meantime; the comparison starts the
                morning after the first sync that includes Cash Flow.
              </EmptyState>
            </Card>
          )}

          {[...variance.weeks].reverse().map((w) => (
            <WeekTable key={w.weekStart} week={w} today={variance.today} />
          ))}

          <Card>
            <CardTitle>
              Actual bank activity by transaction type, {shortDay(variance.from)} –{" "}
              {shortDay(variance.through)}
            </CardTitle>
            {variance.byType.length === 0 ? (
              <p className="text-sm text-ink-600">
                The imported ledger has no bank activity in these days.
              </p>
            ) : (
              <Table
                head={
                  <tr>
                    <Th>QuickBooks transaction type</Th>
                    <Th right>Transactions</Th>
                    <Th right>Receipts</Th>
                    <Th right>Disbursements</Th>
                  </tr>
                }
              >
                {variance.byType.map((t) => (
                  <tr key={t.txnType}>
                    <td className="px-4 py-1.5 text-ink-900">{t.txnType}</td>
                    <td className={`${num} px-4 text-ink-600`}>{t.count.toLocaleString("en-US")}</td>
                    <td className={`${num} px-4 text-ink-900`}>{money(t.receipts)}</td>
                    <td className={`${num} px-4 text-ink-900`}>{money(t.disbursements)}</td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>

          <p className="mt-3 text-xs text-ink-400">
            The plan for a week is the forecast as it stood at the first sync
            of that week, normally Monday morning; changing a pay date or a
            forecast item afterwards does not move it, so decide the
            week&rsquo;s payments before the week starts. Actual receipts and
            disbursements are the imported ledger&rsquo;s postings to the bank
            accounts, through yesterday, with transfers between a
            company&rsquo;s own bank accounts netted out; money moved between
            companies shows on both sides, as booked. Actual ending cash is
            the QuickBooks bank balance at the next morning&rsquo;s sync. A
            variance is positive when it leaves more cash than planned.
          </p>
        </>
      )}
    </CashFlowShell>
  );
}
