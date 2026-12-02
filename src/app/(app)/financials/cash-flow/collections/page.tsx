import { requireAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/service";
import { moneyWhole } from "@/lib/format";
import {
  DOUBTFUL_DAYS_PAST_DUE,
  INVOICE_GROUPS,
  MIN_PAYMENTS_FOR_HISTORY,
  OVERDUE_GRACE_DAYS,
  PAY_HISTORY_MONTHS,
  addDays,
  invoiceRows,
} from "@/lib/cashFlow";
import { loadCashFlow } from "@/lib/cashFlowServer";
import { Card, StatTile } from "@/components/ui";
import { CashFlowShell } from "../CashFlowShell";
import { OpenItemsTable } from "../OpenItemsTable";

// Every unpaid invoice and the day it is forecast to be collected, from the
// customer's own payment history. A date entered here overrides the estimate.
export const maxDuration = 300;

export default async function CashCollectionsPage() {
  await requireAdmin();
  const cash = await loadCashFlow(createServiceClient());
  const { forecast } = cash;
  const rows = invoiceRows(forecast, cash.companies);

  const counted = rows.filter((r) => r.forecastDate !== null);
  const sum = (list: typeof rows) => list.reduce((s, r) => s + r.balance, 0);
  const within = (days: number) =>
    counted.filter((r) => (r.forecastDate as string) <= addDays(forecast.today, days - 1));
  const leftOut = rows.filter((r) => r.forecastDate === null);
  const invoices = (n: number) => `${n} invoice${n === 1 ? "" : "s"}`;

  return (
    <CashFlowShell
      active="collections"
      subtitle="When each unpaid invoice is expected to be collected, forecast from how long that customer has taken to pay. Where you know better, tick the invoice and enter the date."
      cash={cash}
    >
      {!cash.migrationMissing && (
        <>
          <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile
              label="Open receivables"
              value={moneyWhole(sum(rows))}
              hint={`${invoices(rows.length)} unpaid, all companies`}
            />
            <StatTile
              label="Expected within 7 days"
              value={moneyWhole(sum(within(7)))}
              hint={invoices(within(7).length)}
            />
            <StatTile
              label="Expected within 30 days"
              value={moneyWhole(sum(within(30)))}
              hint={invoices(within(30).length)}
            />
            <StatTile
              label="Not counted"
              value={moneyWhole(sum(leftOut))}
              hint={`${invoices(leftOut.length)} left out of the forecast`}
            />
          </div>
          <Card pad={false}>
            <OpenItemsTable
              kind="invoice"
              rows={rows}
              groups={INVOICE_GROUPS}
              today={forecast.today}
              showCompany={Object.keys(cash.companies).length > 1}
            />
          </Card>
          <p className="mt-3 text-xs text-ink-400">
            Each estimate is the invoice date plus the customer&rsquo;s
            average days to pay over the last {PAY_HISTORY_MONTHS} months,
            weighted by amount. A customer with fewer than{" "}
            {MIN_PAYMENTS_FOR_HISTORY} paid invoices uses the average across
            all customers, and with no history at all the invoice&rsquo;s due
            date. An invoice already past its estimate is expected within{" "}
            {OVERDUE_GRACE_DAYS} days. One more than {DOUBTFUL_DAYS_PAST_DUE}{" "}
            days past due is not counted until you enter a date for it.
            Unapplied payments and credit memos are not netted.
          </p>
        </>
      )}
    </CashFlowShell>
  );
}
