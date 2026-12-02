import { requireAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/service";
import { occurrences } from "@/lib/cashFlow";
import { loadCashFlow } from "@/lib/cashFlowServer";
import { Card } from "@/components/ui";
import { CashFlowShell } from "../CashFlowShell";
import { ItemsPanel, type ItemView } from "./ItemsPanel";

// Cash that never shows up as an unpaid invoice or bill — payroll, benefits,
// taxes, debt service — so it has to be entered by hand to be in the forecast.
export default async function CashItemsPage() {
  await requireAdmin();
  const cash = await loadCashFlow(createServiceClient());
  const { forecast } = cash;

  const items: ItemView[] = cash.manualItems.map((m) => {
    const dates = occurrences(m, forecast.today, forecast.end);
    return {
      ...m,
      next: dates[0] ?? null,
      horizonTotal: Math.round(dates.length * m.amount * 100) / 100,
    };
  });

  return (
    <CashFlowShell
      active="items"
      subtitle="Cash that never appears as an unpaid invoice or bill: payroll, benefits, taxes, debt service, rent. Enter each once with how often it repeats, and the forecast carries it forward."
      cash={cash}
    >
      {!cash.migrationMissing && (
        <>
          <Card pad={false}>
            <ItemsPanel items={items} today={forecast.today} />
          </Card>
          <p className="mt-3 text-xs text-ink-400">
            A monthly or quarterly item repeats on the same day of the month
            as its first date (the last day, in a shorter month). Don&rsquo;t
            enter anything that is already an unpaid bill or invoice in
            QuickBooks, or it will be counted twice.
          </p>
        </>
      )}
    </CashFlowShell>
  );
}
