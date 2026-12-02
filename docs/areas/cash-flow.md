# Cash Flow

The rolling 13-week cash forecast under Financials: a daily, direct-method view of cash in and out of the bank, a decision on every bill before it is paid, and each day's actual cash set against the plan. It borrows the discipline of a court-supervised cash budget; nothing about it is a legal filing.

Code: `src/lib/cashFlow.ts` (all forecast and variance logic, pure), `src/lib/cashFlowServer.ts` (loaders and param parsers shared by the pages and the export, and `lockCashForecast`), `syncCashPosition` in `src/lib/quickbooks.ts`, `src/app/(app)/financials/cash-flow/`, `src/app/api/export/cash-flow/`, migration `0046_cash_flow.sql`.

## What it is built from

- **All companies together.** One forecast, plain sums, no intercompany eliminations — like every other Financials report.
- **The sync fills four tables** (service-role writes only; a `cash_position` step in every nightly run, placed after the ledger and balance sheet steps, and the page's *Refresh from QuickBooks* button as a manual run through the same queue):
  - `cash_bank_accounts` — QuickBooks' `CurrentBalance` for every `Bank` account. Their sum is opening cash. It is the book balance, so uncleared checks are already out of it.
  - `cash_open_items` — every Invoice and Bill with `Balance > 0`. A paid item disappears at the next pull (write first, clear second, per company, as `refreshImportWindow` does).
  - `cash_customer_pay_stats` — each customer's amount-weighted average days from invoice date to payment, from Payments applied to Invoices over the last `PAY_HISTORY_MONTHS` (`customerPayStats`).
  - `cash_forecast_snapshots` — the forecast as it stood each morning (see Plan versus actual).
- **People own two tables** (admin RLS; the sync never touches them):
  - `cash_item_plans` — the decision on one open item, keyed by company, kind and QuickBooks id. For a bill: the day it will be paid, or a hold. For an invoice: the day payment is expected, or "don't count on it". No decision means no row; `updated_by` records who decided.
  - `cash_forecast_items` — cash that never appears as an unpaid invoice or bill (payroll, benefits, taxes, debt service), entered once with a frequency.
- QuickBooks stays read-only. Scheduling a bill here pays nothing; the payment is still made in QuickBooks, and the bill leaves the list once that payment is recorded.

## The forecast (`buildForecast`)

- Daily, from today (on the sync's calendar, `localClock`) through the Sunday that ends the thirteenth week. The first weekly column is what is left of this week. The grid has a weekly view and a next-14-days view over the same days.
- **Collections** (`resolveInvoice`), first rule that applies:
  1. marked "don't count" → left out;
  2. a date entered by hand → that date (today, if it has passed);
  3. more than `DOUBTFUL_DAYS_PAST_DUE` (90) days past due → left out, until someone enters a date;
  4. invoice date plus the customer's own average days to pay (needs `MIN_PAYMENTS_FOR_HISTORY` paid invoices), else plus the all-customer average, else the due date;
  5. an estimate that has already passed becomes today plus `OVERDUE_GRACE_DAYS` (7), not today.
- **Vendor bills** (`resolveBill`): on hold → left out; scheduled → the chosen day (today, if it has passed and the bill is still open); otherwise the due date, or today when past due. An undecided bill is therefore never hidden: it shows on its own line, *Vendor bills due, not scheduled*.
- **Hand-entered items** (`occurrences`) land on their own category line; receipts are all *Other receipts*.
- Amounts left out on purpose (doubtful and excluded receivables, held bills) are totalled in `leftOut` and stated under the grid.
- Not netted in this version: vendor credits, credit memos, unapplied customer payments, and credit lines (no borrowing availability).
- The minimum cash balance is a setting (`cash_minimum_balance`, Settings → Business rules; default 0). Any day ending below it is red, and the first such day raises an alert.

## Plan versus actual (`buildVariance`)

- There is **no variance tolerance**: cash is managed daily, so every difference shows.
- The `cash_position` step ends by calling `lockCashForecast`, which stores that morning's forecast in `cash_forecast_snapshots`. One per day; the first call of a day wins (`on conflict do nothing`), so a later refresh never rewrites it.
- **A week's plan is the first snapshot taken in that week** (normally Monday's nightly sync). Later snapshots in the week do not replace it, so a pay date changed on Wednesday shows as variance instead of moving the plan. A week first snapshotted mid-week has no plan for its earlier days.
- **Actual receipts and disbursements** come from the imported ledger through `cash_actuals(p_start, p_end)`: postings to `Bank` accounts, netted per transaction first so a transfer between a company's own bank accounts is neither. Money moved between companies is two transactions and shows on both sides, as booked. It reads `gl_line_facts` scoped to the org and date window and returns one JSON value, per `general-ledger.md`; execute is granted to `service_role` only.
- **Actual ending cash** for a day is the next morning's snapshot `opening_cash` (the bank balance at that sync), not a sum of ledger lines.
- A variance is signed so that positive leaves more cash than planned (`favorable`): receipts above plan, disbursements below it.
- Category-level variance is not attempted: the ledger knows a bank posting's QuickBooks transaction type, not which forecast line it belonged to. The page lists actual activity by transaction type instead.

## Pages

`/financials/cash-flow` (forecast grid, `?view=days`), `/disbursements` and `/collections` (both `OpenItemsTable`: tick rows, apply one decision through `setItemPlans`), `/items` (hand-entered items), `/variance` (`?weeks=2|4|8|13`). All admin-only: `requireAdmin()`, then the service-role client. The Excel export (`/api/export/cash-flow`) uses the same loaders and the same `forecastGrid` / `billRows` / `invoiceRows` layouts, one sheet per view.

Before migration `0046` is applied, every page shows a message naming it, and the nightly sync runs without the cash step (`beginScheduledRun` drops step kinds the database does not know).
