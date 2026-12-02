import { requireAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/service";
import { moneyWhole } from "@/lib/format";
import { BILL_GROUPS, addDays, billRows } from "@/lib/cashFlow";
import { loadCashFlow } from "@/lib/cashFlowServer";
import { Card, StatTile } from "@/components/ui";
import { CashFlowShell } from "../CashFlowShell";
import { OpenItemsTable } from "../OpenItemsTable";

// Every unpaid bill, and the decision on each: the day it will be paid, a
// hold, or nothing yet. The choices are the forecast's vendor payments.
export const maxDuration = 300;

export default async function CashDisbursementsPage() {
  await requireAdmin();
  const cash = await loadCashFlow(createServiceClient());
  const { forecast } = cash;
  const rows = billRows(forecast, cash.companies);

  const total = (group: string) =>
    rows.filter((r) => r.group === group).reduce((s, r) => s + r.balance, 0);
  const bills = (n: number) => `${n} bill${n === 1 ? "" : "s"}`;
  const weekOut = addDays(forecast.today, 6);
  const dueSoon = rows.filter(
    (r) => r.group === "unscheduled" && (r.forecastDate ?? "9999") <= weekOut,
  );

  return (
    <CashFlowShell
      active="disbursements"
      subtitle="Choose what gets paid and when. Tick bills, pick a pay date and schedule them, or put them on hold. Nothing is paid from here: the choices drive the forecast, and the payments are still made in QuickBooks."
      cash={cash}
    >
      {!cash.migrationMissing && (
        <>
          <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile
              label="Cash today"
              value={moneyWhole(forecast.openingCash)}
              hint="QuickBooks book balance, all companies"
            />
            <StatTile
              label="Scheduled to pay"
              value={moneyWhole(total("scheduled"))}
              hint={`${bills(rows.filter((r) => r.group === "scheduled").length)} with a pay date`}
            />
            <StatTile
              label="Due within 7 days, undecided"
              value={moneyWhole(dueSoon.reduce((s, r) => s + r.balance, 0))}
              hint={`${bills(dueSoon.length)}, past due included`}
            />
            <StatTile
              label="On hold"
              value={moneyWhole(total("hold"))}
              hint="Left out of the forecast"
            />
          </div>
          <Card pad={false}>
            <OpenItemsTable
              kind="bill"
              rows={rows}
              groups={BILL_GROUPS}
              today={forecast.today}
              cashToday={forecast.openingCash}
              showCompany={Object.keys(cash.companies).length > 1}
            />
          </Card>
          <p className="mt-3 text-xs text-ink-400">
            These are the bills QuickBooks shows as unpaid as of the last
            pull. A bill with no decision stays in the forecast on its due
            date, or today when it is past due, so an obligation is never
            hidden by not deciding. A scheduled bill leaves this list once its
            payment is recorded in QuickBooks; if its pay date passes first,
            it rolls to today. Vendor credits are not netted against bills.
          </p>
        </>
      )}
    </CashFlowShell>
  );
}
