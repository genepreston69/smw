import Link from "next/link";
import { Download } from "lucide-react";
import { dateTimeIn } from "@/lib/format";
import type { LoadedCashFlow } from "@/lib/cashFlowServer";
import { Alert, PageHeader, buttonCls } from "@/components/ui";
import { RefreshCashButton } from "./RefreshCashButton";

const TABS = [
  { key: "forecast", label: "Forecast", href: "/financials/cash-flow" },
  { key: "disbursements", label: "Disbursements", href: "/financials/cash-flow/disbursements" },
  { key: "collections", label: "Collections", href: "/financials/cash-flow/collections" },
  { key: "items", label: "Other cash items", href: "/financials/cash-flow/items" },
  { key: "variance", label: "Plan vs. actual", href: "/financials/cash-flow/variance" },
] as const;

export type CashFlowTab = (typeof TABS)[number]["key"];

/** The header, tabs and data-freshness line every Cash Flow page shares. */
export function CashFlowShell({
  active,
  subtitle,
  cash,
  exportHref = "/api/export/cash-flow",
  children,
}: {
  active: CashFlowTab;
  subtitle: string;
  /** A page that doesn't load the forecast inputs passes only the flag. */
  cash:
    | Pick<LoadedCashFlow, "fetchedAt" | "timezone" | "migrationMissing">
    | { migrationMissing: boolean };
  exportHref?: string;
  children: React.ReactNode;
}) {
  const { migrationMissing } = cash;
  return (
    <div>
      <PageHeader
        title="Cash Flow"
        subtitle={subtitle}
        action={
          <div className="flex flex-wrap items-center gap-2">
            {!migrationMissing && <RefreshCashButton />}
            {!migrationMissing && (
              <a href={exportHref} className={buttonCls("secondary")}>
                <Download size={15} strokeWidth={2} />
                Export Excel
              </a>
            )}
          </div>
        }
      />

      <nav
        aria-label="Cash Flow pages"
        className="mb-4 flex flex-wrap items-center gap-1 border-b border-line"
      >
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={t.href}
            aria-current={t.key === active ? "page" : undefined}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
              t.key === active
                ? "border-brand-600 text-ink-900"
                : "border-transparent text-ink-600 hover:text-ink-900"
            }`}
          >
            {t.label}
          </Link>
        ))}
        {"fetchedAt" in cash && !migrationMissing && (
          <span className="ml-auto pb-2 text-xs text-ink-400">
            {cash.fetchedAt
              ? `Bank balances and open items pulled from QuickBooks ${dateTimeIn(cash.fetchedAt, cash.timezone)}.`
              : "Nothing pulled from QuickBooks yet."}
          </span>
        )}
      </nav>

      {migrationMissing && (
        <div className="mb-4">
          <Alert tone="bad">
            Cash Flow needs database migration 0046_cash_flow.sql — apply it in
            Supabase, then use Refresh from QuickBooks.
          </Alert>
        </div>
      )}

      {children}
    </div>
  );
}
