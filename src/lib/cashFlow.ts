// Cash Flow: the rolling 13-week cash forecast and its plan-versus-actual
// check. Pure and client-safe; the database reads are cashFlowServer.ts and
// the QuickBooks pull is syncCashPosition in quickbooks.ts. See
// docs/areas/cash-flow.md.
//
// The forecast is direct-method and daily: opening cash (QuickBooks' bank
// balances) plus expected receipts less expected disbursements, day by day.
//   * Receipts: every open invoice on the date its customer is expected to
//     pay, from that customer's own payment history.
//   * Disbursements: the open bills someone has chosen to pay, on the date
//     chosen; the bills nobody has decided on, on their due date; and the
//     recurring items entered by hand (payroll, debt service, …) that never
//     pass through accounts payable.
// All dates are `YYYY-MM-DD` strings on the sync's calendar.

/** Weeks the forecast covers, the current week included. */
export const HORIZON_WEEKS = 13;

/** Days shown by the daily view: this week and next. */
export const DAILY_VIEW_DAYS = 14;

/**
 * An invoice already past the date its customer was expected to pay is
 * forecast this many days out, rather than today: it is late, and a late
 * payment rarely arrives the day someone looks.
 */
export const OVERDUE_GRACE_DAYS = 7;

/**
 * An invoice this many days past due is left out of the forecast (and listed
 * as such): cash that old is not cash to plan on. An expected date entered by
 * hand puts it back.
 */
export const DOUBTFUL_DAYS_PAST_DUE = 90;

/** Months of payment history the customer averages are built from. */
export const PAY_HISTORY_MONTHS = 12;

/** Paid invoices a customer needs before its own average is trusted. */
export const MIN_PAYMENTS_FOR_HISTORY = 2;

/** Days to pay assumed for an invoice with no due date and no history. */
export const DEFAULT_TERMS_DAYS = 30;

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const toMs = (date: string) => Date.parse(`${date}T00:00:00Z`);
const fromMs = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const isIsoDate = (s: unknown): s is string =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(toMs(s));

export function addDays(date: string, days: number): string {
  return fromMs(toMs(date) + days * DAY_MS);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((toMs(to) - toMs(from)) / DAY_MS);
}

/** The Monday of the date's week. Weeks run Monday through Sunday. */
export function weekStart(date: string): string {
  const dow = new Date(toMs(date)).getUTCDay();
  return addDays(date, -((dow + 6) % 7));
}

/** The same day of the month `months` later, clamped to the month's end. */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  ).getUTCDate();
  return fromMs(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last)),
  );
}

const later = (a: string, b: string) => (a > b ? a : b);
const round2 = (n: number) => Math.round(n * 100) / 100;

/** "Mon Dec 7". */
export function dayLabel(date: string): string {
  return new Date(toMs(date)).toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

/** "Dec 7". */
export function shortDay(date: string): string {
  return new Date(toMs(date)).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  });
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export type OpenItemKind = "invoice" | "bill";

/** An unpaid invoice (money owed to us) or bill (money we owe). */
export interface OpenItem {
  realmId: string;
  kind: OpenItemKind;
  qbId: string;
  docNumber: string | null;
  /** The customer or vendor. */
  partyId: string | null;
  partyName: string;
  txnDate: string;
  dueDate: string | null;
  total: number;
  /** What is still unpaid. */
  balance: number;
}

/** A person's decision about one open item. */
export interface ItemPlan {
  realmId: string;
  kind: OpenItemKind;
  qbId: string;
  /** Bill: the day it will be paid. Invoice: the day payment is expected. */
  plannedDate: string | null;
  /** Bill: do not pay for now. Invoice: do not count on it. */
  hold: boolean;
  note: string | null;
}

export const itemKey = (i: { realmId: string; kind: OpenItemKind; qbId: string }) =>
  `${i.realmId}|${i.kind}|${i.qbId}`;

/** How long one customer has taken to pay, from its paid invoices. */
export interface PayStat {
  realmId: string;
  customerId: string;
  /** Amount-weighted average days from invoice date to payment. */
  avgDays: number;
  /** Invoice payments the average is built from. */
  payments: number;
  amountPaid: number;
}

export const DISBURSEMENT_CATEGORIES = [
  { key: "payroll", label: "Payroll" },
  { key: "benefits", label: "Benefits" },
  { key: "taxes", label: "Taxes" },
  { key: "debt", label: "Debt service" },
  { key: "insurance", label: "Insurance" },
  { key: "rent", label: "Rent and leases" },
  { key: "capital", label: "Capital spending" },
  { key: "other", label: "Other" },
] as const;

export type DisbursementCategory = (typeof DISBURSEMENT_CATEGORIES)[number]["key"];

export const FREQUENCIES = [
  { key: "once", label: "One time" },
  { key: "weekly", label: "Every week" },
  { key: "biweekly", label: "Every two weeks" },
  { key: "monthly", label: "Every month" },
  { key: "quarterly", label: "Every quarter" },
] as const;

export type Frequency = (typeof FREQUENCIES)[number]["key"];

/** Cash that never passes through an invoice or a bill, entered by hand. */
export interface ManualItem {
  id: string;
  name: string;
  direction: "receipt" | "disbursement";
  /** Groups disbursements on the forecast; receipts are all "Other receipts". */
  category: DisbursementCategory;
  amount: number;
  frequency: Frequency;
  /** The first (or only) date it happens. */
  startDate: string;
  /** The last date it can happen; null = no end. */
  endDate: string | null;
  active: boolean;
}

// ---------------------------------------------------------------------------
// Customer payment history
// ---------------------------------------------------------------------------

/**
 * Each customer's amount-weighted average days from invoice date to payment,
 * from payments applied to invoices. A payment whose invoice is not in
 * `invoices` (older than the history window) is skipped.
 */
export function customerPayStats(
  invoices: { id: string; customerId: string | null; txnDate: string }[],
  payments: { txnDate: string; applied: { invoiceId: string; amount: number }[] }[],
): { customerId: string; avgDays: number; payments: number; amountPaid: number }[] {
  const invoiceById = new Map(invoices.map((i) => [i.id, i]));
  const byCustomer = new Map<string, { weighted: number; amount: number; n: number }>();
  for (const p of payments) {
    for (const a of p.applied) {
      const inv = invoiceById.get(a.invoiceId);
      if (!inv?.customerId || !(a.amount > 0)) continue;
      const days = Math.max(0, daysBetween(inv.txnDate, p.txnDate));
      const agg = byCustomer.get(inv.customerId) ?? { weighted: 0, amount: 0, n: 0 };
      agg.weighted += days * a.amount;
      agg.amount += a.amount;
      agg.n += 1;
      byCustomer.set(inv.customerId, agg);
    }
  }
  return [...byCustomer.entries()]
    .map(([customerId, a]) => ({
      customerId,
      avgDays: round2(a.weighted / a.amount),
      payments: a.n,
      amountPaid: round2(a.amount),
    }))
    .sort((a, b) => a.customerId.localeCompare(b.customerId));
}

/** Every customer's history as one amount-weighted average; null with none. */
export function overallAvgDays(stats: PayStat[]): number | null {
  const amount = stats.reduce((s, x) => s + x.amountPaid, 0);
  if (!(amount > 0)) return null;
  return stats.reduce((s, x) => s + x.avgDays * x.amountPaid, 0) / amount;
}

// ---------------------------------------------------------------------------
// When each open item turns into cash
// ---------------------------------------------------------------------------

export type CollectionBasis =
  /** A person entered the expected date. */
  | "override"
  /** This customer's own average days to pay. */
  | "history"
  /** Every customer's average: this one has too little history. */
  | "average"
  /** The invoice's due date: there is no payment history at all. */
  | "terms"
  /** A person said not to count on it. */
  | "excluded"
  /** Too far past due to plan on. */
  | "doubtful";

export interface ResolvedInvoice {
  item: OpenItem;
  plan: ItemPlan | null;
  /** The day it is forecast to be collected; null = not in the forecast. */
  date: string | null;
  basis: CollectionBasis;
  /** Days to pay the estimate used (history and average only). */
  days: number | null;
  /** The estimated date has already passed, so `date` is the grace date. */
  late: boolean;
}

export function resolveInvoice(
  item: OpenItem,
  ctx: {
    today: string;
    plan: ItemPlan | null;
    stat: PayStat | null;
    overallDays: number | null;
  },
): ResolvedInvoice {
  const { today, plan } = ctx;
  const base = { item, plan, days: null, late: false };
  if (plan?.hold) return { ...base, date: null, basis: "excluded" };
  if (plan?.plannedDate) {
    return { ...base, date: later(plan.plannedDate, today), basis: "override" };
  }
  const due = item.dueDate ?? addDays(item.txnDate, DEFAULT_TERMS_DAYS);
  if (daysBetween(due, today) > DOUBTFUL_DAYS_PAST_DUE) {
    return { ...base, date: null, basis: "doubtful" };
  }

  let basis: CollectionBasis = "terms";
  let days: number | null = null;
  let estimate = due;
  if (ctx.stat && ctx.stat.payments >= MIN_PAYMENTS_FOR_HISTORY) {
    basis = "history";
    days = Math.round(ctx.stat.avgDays);
  } else if (ctx.overallDays !== null) {
    basis = "average";
    days = Math.round(ctx.overallDays);
  }
  if (days !== null) estimate = addDays(item.txnDate, days);

  const late = estimate < today;
  return {
    ...base,
    date: late ? addDays(today, OVERDUE_GRACE_DAYS) : estimate,
    basis,
    days,
    late,
  };
}

export type BillStatus =
  /** Someone chose a day to pay it. */
  | "scheduled"
  /** Nobody has decided: it sits in the forecast on its due date. */
  | "unscheduled"
  /** Someone chose not to pay it for now: it is out of the forecast. */
  | "hold";

export interface ResolvedBill {
  item: OpenItem;
  plan: ItemPlan | null;
  /** The day it leaves the bank in the forecast; null = on hold. */
  date: string | null;
  status: BillStatus;
  /** Days past its due date as of today (0 when not yet due). */
  daysPastDue: number;
}

export function resolveBill(
  item: OpenItem,
  ctx: { today: string; plan: ItemPlan | null },
): ResolvedBill {
  const { today, plan } = ctx;
  const due = item.dueDate ?? item.txnDate;
  const base = { item, plan, daysPastDue: Math.max(0, daysBetween(due, today)) };
  if (plan?.hold) return { ...base, date: null, status: "hold" };
  // A pay date that has passed while the bill is still open rolls to today:
  // the check has not been recorded in QuickBooks yet.
  if (plan?.plannedDate) {
    return { ...base, date: later(plan.plannedDate, today), status: "scheduled" };
  }
  return { ...base, date: later(due, today), status: "unscheduled" };
}

/** The dates a hand-entered item happens on, within [from, to]. */
export function occurrences(item: ManualItem, from: string, to: string): string[] {
  if (!item.active) return [];
  const last = item.endDate && item.endDate < to ? item.endDate : to;
  const out: string[] = [];
  for (let k = 0; k < 2000; k++) {
    const date =
      item.frequency === "once"
        ? item.startDate
        : item.frequency === "weekly"
          ? addDays(item.startDate, 7 * k)
          : item.frequency === "biweekly"
            ? addDays(item.startDate, 14 * k)
            : addMonths(item.startDate, (item.frequency === "monthly" ? 1 : 3) * k);
    if (date > last) break;
    if (date >= from) out.push(date);
    if (item.frequency === "once") break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// The forecast
// ---------------------------------------------------------------------------

export type ForecastLineKey =
  | "collections"
  | "other_receipts"
  | "bills_scheduled"
  | "bills_unscheduled"
  | DisbursementCategory;

export const FORECAST_ROWS: {
  key: ForecastLineKey;
  label: string;
  side: "receipts" | "disbursements";
}[] = [
  { key: "collections", label: "Customer collections", side: "receipts" },
  { key: "other_receipts", label: "Other receipts", side: "receipts" },
  { key: "bills_scheduled", label: "Vendor payments scheduled", side: "disbursements" },
  { key: "bills_unscheduled", label: "Vendor bills due, not scheduled", side: "disbursements" },
  ...DISBURSEMENT_CATEGORIES.map((c) => ({
    key: c.key as ForecastLineKey,
    label: c.label,
    side: "disbursements" as const,
  })),
];

const RECEIPT_KEYS = new Set<ForecastLineKey>(
  FORECAST_ROWS.filter((r) => r.side === "receipts").map((r) => r.key),
);

export type ForecastLines = Partial<Record<ForecastLineKey, number>>;

export interface ForecastDay {
  date: string;
  lines: ForecastLines;
  receipts: number;
  disbursements: number;
  net: number;
  opening: number;
  ending: number;
}

export interface CashForecast {
  today: string;
  /** The last day forecast: the Sunday that ends the thirteenth week. */
  end: string;
  openingCash: number;
  days: ForecastDay[];
  invoices: ResolvedInvoice[];
  bills: ResolvedBill[];
  /** Open balances that are deliberately not in the forecast. */
  leftOut: {
    doubtfulReceivables: number;
    excludedReceivables: number;
    heldBills: number;
  };
}

export interface ForecastInput {
  today: string;
  openingCash: number;
  items: OpenItem[];
  plans: ItemPlan[];
  stats: PayStat[];
  manualItems: ManualItem[];
}

export function buildForecast(input: ForecastInput): CashForecast {
  const { today } = input;
  const end = addDays(weekStart(today), HORIZON_WEEKS * 7 - 1);
  const planByKey = new Map(input.plans.map((p) => [itemKey(p), p]));
  const statByKey = new Map(
    input.stats.map((s) => [`${s.realmId}|${s.customerId}`, s]),
  );
  const overallDays = overallAvgDays(input.stats);

  const invoices: ResolvedInvoice[] = [];
  const bills: ResolvedBill[] = [];
  for (const item of input.items) {
    if (!(item.balance > 0)) continue;
    const plan = planByKey.get(itemKey(item)) ?? null;
    if (item.kind === "invoice") {
      const stat = item.partyId
        ? (statByKey.get(`${item.realmId}|${item.partyId}`) ?? null)
        : null;
      invoices.push(resolveInvoice(item, { today, plan, stat, overallDays }));
    } else {
      bills.push(resolveBill(item, { today, plan }));
    }
  }

  const byDate = new Map<string, ForecastLines>();
  const add = (date: string | null, key: ForecastLineKey, amount: number) => {
    if (!date || date > end) return;
    const lines = byDate.get(date) ?? {};
    lines[key] = (lines[key] ?? 0) + amount;
    byDate.set(date, lines);
  };
  for (const r of invoices) add(r.date, "collections", r.item.balance);
  for (const r of bills) {
    add(
      r.date,
      r.status === "scheduled" ? "bills_scheduled" : "bills_unscheduled",
      r.item.balance,
    );
  }
  for (const m of input.manualItems) {
    const key: ForecastLineKey =
      m.direction === "receipt" ? "other_receipts" : m.category;
    for (const date of occurrences(m, today, end)) add(date, key, m.amount);
  }

  const days: ForecastDay[] = [];
  let cash = round2(input.openingCash);
  for (let date = today; date <= end; date = addDays(date, 1)) {
    const lines = byDate.get(date) ?? {};
    let receipts = 0;
    let disbursements = 0;
    for (const [key, amount] of Object.entries(lines) as [ForecastLineKey, number][]) {
      lines[key] = round2(amount);
      if (RECEIPT_KEYS.has(key)) receipts += amount;
      else disbursements += amount;
    }
    receipts = round2(receipts);
    disbursements = round2(disbursements);
    const net = round2(receipts - disbursements);
    const opening = cash;
    cash = round2(cash + net);
    days.push({ date, lines, receipts, disbursements, net, opening, ending: cash });
  }

  const sum = (rows: { item: OpenItem }[]) =>
    round2(rows.reduce((s, r) => s + r.item.balance, 0));
  return {
    today,
    end,
    openingCash: round2(input.openingCash),
    days,
    invoices,
    bills,
    leftOut: {
      doubtfulReceivables: sum(invoices.filter((r) => r.basis === "doubtful")),
      excludedReceivables: sum(invoices.filter((r) => r.basis === "excluded")),
      heldBills: sum(bills.filter((r) => r.status === "hold")),
    },
  };
}

/** One column of the forecast grid: a day, or a week of days. */
export interface ForecastColumn {
  key: string;
  label: string;
  sublabel: string;
  start: string;
  end: string;
  lines: ForecastLines;
  receipts: number;
  disbursements: number;
  net: number;
  opening: number;
  ending: number;
  /** The lowest end-of-day cash inside the column. */
  low: number;
}

function column(days: ForecastDay[], label: string, sublabel: string): ForecastColumn {
  const lines: ForecastLines = {};
  for (const d of days) {
    for (const [key, amount] of Object.entries(d.lines) as [ForecastLineKey, number][]) {
      lines[key] = round2((lines[key] ?? 0) + amount);
    }
  }
  const total = (pick: (d: ForecastDay) => number) =>
    round2(days.reduce((s, d) => s + pick(d), 0));
  return {
    key: days[0].date,
    label,
    sublabel,
    start: days[0].date,
    end: days[days.length - 1].date,
    lines,
    receipts: total((d) => d.receipts),
    disbursements: total((d) => d.disbursements),
    net: total((d) => d.net),
    opening: days[0].opening,
    ending: days[days.length - 1].ending,
    low: Math.min(...days.map((d) => d.ending)),
  };
}

/** Thirteen weekly columns. The first is what is left of this week. */
export function weekColumns(forecast: CashForecast): ForecastColumn[] {
  const byWeek = new Map<string, ForecastDay[]>();
  for (const d of forecast.days) {
    const w = weekStart(d.date);
    byWeek.set(w, [...(byWeek.get(w) ?? []), d]);
  }
  return [...byWeek.values()].map((days, i) =>
    column(
      days,
      `Week ${i + 1}`,
      days.length === 1
        ? shortDay(days[0].date)
        : `${shortDay(days[0].date)} – ${shortDay(days[days.length - 1].date)}`,
    ),
  );
}

/** One column per day for the next two weeks. */
export function dayColumns(forecast: CashForecast): ForecastColumn[] {
  return forecast.days.slice(0, DAILY_VIEW_DAYS).map((d) => {
    const [weekday, ...rest] = dayLabel(d.date).split(" ");
    return column([d], d.date === forecast.today ? "Today" : weekday.replace(",", ""), rest.join(" "));
  });
}

export interface ForecastSummary {
  /** The lowest end-of-day cash in the horizon, and the day it happens. */
  low: number;
  lowDate: string;
  /** The first day cash ends below the minimum; null if it never does. */
  firstShortfall: string | null;
  next7Receipts: number;
  next7Disbursements: number;
}

export function summarize(forecast: CashForecast, minimumCash: number): ForecastSummary {
  let low = forecast.days[0];
  for (const d of forecast.days) if (d.ending < low.ending) low = d;
  const week = forecast.days.slice(0, 7);
  return {
    low: low.ending,
    lowDate: low.date,
    firstShortfall: forecast.days.find((d) => d.ending < minimumCash)?.date ?? null,
    next7Receipts: round2(week.reduce((s, d) => s + d.receipts, 0)),
    next7Disbursements: round2(week.reduce((s, d) => s + d.disbursements, 0)),
  };
}

// ---------------------------------------------------------------------------
// Plan versus actual
// ---------------------------------------------------------------------------

/**
 * The forecast as it stood on one morning, kept by the nightly sync. The
 * first one of a week is that week's plan: later changes show up as variance
 * instead of quietly rewriting what was committed to.
 */
export interface ForecastSnapshot {
  snapshotDate: string;
  /** QuickBooks' bank balances that morning. */
  openingCash: number;
  days: { date: string; receipts: number; disbursements: number }[];
}

export function snapshotOf(forecast: CashForecast): ForecastSnapshot {
  return {
    snapshotDate: forecast.today,
    openingCash: forecast.openingCash,
    days: forecast.days.map((d) => ({
      date: d.date,
      receipts: d.receipts,
      disbursements: d.disbursements,
    })),
  };
}

/** What the bank accounts actually did on one day, from the ledger. */
export interface ActualDay {
  date: string;
  receipts: number;
  disbursements: number;
}

export interface VarianceDay {
  date: string;
  /** Before today, so the ledger has (or should have) its actuals. */
  past: boolean;
  /** Null when the week's plan was locked after this day, or never. */
  planReceipts: number | null;
  planDisbursements: number | null;
  planEnding: number | null;
  /** Null for today and later. */
  actualReceipts: number | null;
  actualDisbursements: number | null;
  /** The next morning's bank balance; null when that morning has no snapshot. */
  actualEnding: number | null;
}

export interface VarianceTotals {
  planReceipts: number;
  actualReceipts: number;
  planDisbursements: number;
  actualDisbursements: number;
  /** Days in the totals: past days that have a plan. */
  days: number;
}

export interface VarianceWeek {
  weekStart: string;
  weekEnd: string;
  /** The morning this week's plan was locked; null = no plan. */
  lockedOn: string | null;
  days: VarianceDay[];
  toDate: VarianceTotals;
}

/** Actual less plan, signed so that positive is good for cash. */
export function favorable(
  kind: "receipts" | "disbursements",
  plan: number,
  actual: number,
): number {
  return round2(kind === "receipts" ? actual - plan : plan - actual);
}

export function buildVariance(input: {
  today: string;
  /** Mondays of the weeks to report, in order. */
  weeks: string[];
  snapshots: ForecastSnapshot[];
  actuals: ActualDay[];
}): VarianceWeek[] {
  const { today } = input;
  const snapshots = [...input.snapshots].sort((a, b) =>
    a.snapshotDate.localeCompare(b.snapshotDate),
  );
  const snapshotByDate = new Map(snapshots.map((s) => [s.snapshotDate, s]));
  const actualByDate = new Map(input.actuals.map((a) => [a.date, a]));

  return input.weeks.map((start) => {
    const end = addDays(start, 6);
    const lock =
      snapshots.find((s) => s.snapshotDate >= start && s.snapshotDate <= end) ?? null;
    const planByDate = new Map((lock?.days ?? []).map((d) => [d.date, d]));

    const toDate: VarianceTotals = {
      planReceipts: 0,
      actualReceipts: 0,
      planDisbursements: 0,
      actualDisbursements: 0,
      days: 0,
    };
    let planCash = lock?.openingCash ?? 0;
    const days: VarianceDay[] = [];
    for (let date = start; date <= end; date = addDays(date, 1)) {
      const past = date < today;
      const plan = lock && date >= lock.snapshotDate ? (planByDate.get(date) ?? null) : null;
      if (plan) planCash = round2(planCash + plan.receipts - plan.disbursements);
      const actual = past
        ? (actualByDate.get(date) ?? { date, receipts: 0, disbursements: 0 })
        : null;
      if (plan && actual) {
        toDate.planReceipts += plan.receipts;
        toDate.actualReceipts += actual.receipts;
        toDate.planDisbursements += plan.disbursements;
        toDate.actualDisbursements += actual.disbursements;
        toDate.days += 1;
      }
      days.push({
        date,
        past,
        planReceipts: plan?.receipts ?? null,
        planDisbursements: plan?.disbursements ?? null,
        planEnding: plan ? planCash : null,
        actualReceipts: actual?.receipts ?? null,
        actualDisbursements: actual?.disbursements ?? null,
        actualEnding: snapshotByDate.get(addDays(date, 1))?.openingCash ?? null,
      });
    }
    for (const k of [
      "planReceipts",
      "actualReceipts",
      "planDisbursements",
      "actualDisbursements",
    ] as const) {
      toDate[k] = round2(toDate[k]);
    }
    return { weekStart: start, weekEnd: end, lockedOn: lock?.snapshotDate ?? null, days, toDate };
  });
}

/** The ledger's bank activity (cash_actuals rows) as one total per day. */
export function actualDays(
  rows: [date: string, txnType: string, receipts: number, disbursements: number, count: number][],
): ActualDay[] {
  const byDate = new Map<string, ActualDay>();
  for (const [date, , receipts, disbursements] of rows) {
    const d = byDate.get(date) ?? { date, receipts: 0, disbursements: 0 };
    d.receipts = round2(d.receipts + Number(receipts));
    d.disbursements = round2(d.disbursements + Number(disbursements));
    byDate.set(date, d);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** The same activity by QuickBooks transaction type, largest first. */
export function actualsByType(
  rows: [date: string, txnType: string, receipts: number, disbursements: number, count: number][],
  from: string,
  to: string,
): { txnType: string; receipts: number; disbursements: number; count: number }[] {
  const byType = new Map<string, { txnType: string; receipts: number; disbursements: number; count: number }>();
  for (const [date, txnType, receipts, disbursements, count] of rows) {
    if (date < from || date > to) continue;
    const t = byType.get(txnType) ?? { txnType, receipts: 0, disbursements: 0, count: 0 };
    t.receipts = round2(t.receipts + Number(receipts));
    t.disbursements = round2(t.disbursements + Number(disbursements));
    t.count += Number(count);
    byType.set(txnType, t);
  }
  return [...byType.values()].sort(
    (a, b) => b.receipts + b.disbursements - (a.receipts + a.disbursements),
  );
}

// ---------------------------------------------------------------------------
// What the page and the Excel export both lay out
// ---------------------------------------------------------------------------

export interface GridRow {
  key: string;
  label: string;
  kind: "opening" | "section" | "line" | "total" | "net" | "ending" | "low";
  /** One per column; null for a section heading. */
  values: number[] | null;
}

/** Lines shown even when the whole horizon has nothing on them. */
const ALWAYS_SHOWN = new Set<ForecastLineKey>([
  "collections",
  "bills_scheduled",
  "bills_unscheduled",
]);

/** The forecast grid, top to bottom, for a set of columns. */
export function forecastGrid(
  forecast: CashForecast,
  columns: ForecastColumn[],
  opts: { showLow: boolean },
): GridRow[] {
  const used = new Set<ForecastLineKey>(ALWAYS_SHOWN);
  for (const d of forecast.days) {
    for (const [key, amount] of Object.entries(d.lines) as [ForecastLineKey, number][]) {
      if (amount !== 0) used.add(key);
    }
  }
  const lines = (side: "receipts" | "disbursements"): GridRow[] =>
    FORECAST_ROWS.filter((r) => r.side === side && used.has(r.key)).map((r) => ({
      key: r.key,
      label: r.label,
      kind: "line",
      values: columns.map((c) => c.lines[r.key] ?? 0),
    }));
  const row = (
    key: string,
    label: string,
    kind: GridRow["kind"],
    pick: (c: ForecastColumn) => number,
  ): GridRow => ({ key, label, kind, values: columns.map(pick) });

  return [
    row("opening", "Opening cash", "opening", (c) => c.opening),
    { key: "receipts-head", label: "Receipts", kind: "section", values: null },
    ...lines("receipts"),
    row("receipts", "Total receipts", "total", (c) => c.receipts),
    { key: "disbursements-head", label: "Disbursements", kind: "section", values: null },
    ...lines("disbursements"),
    row("disbursements", "Total disbursements", "total", (c) => c.disbursements),
    row("net", "Net cash flow", "net", (c) => c.net),
    row("ending", "Ending cash", "ending", (c) => c.ending),
    ...(opts.showLow
      ? [row("low", "Lowest day in the week", "low", (c) => c.low)]
      : []),
  ];
}

/** One open bill or invoice as the decision lists show it. */
export interface ItemRow {
  key: string;
  realmId: string;
  qbId: string;
  company: string;
  party: string;
  docNumber: string | null;
  txnDate: string;
  dueDate: string | null;
  balance: number;
  /** The day it is in the forecast; null = left out. */
  forecastDate: string | null;
  /** The filter it falls under. */
  group: string;
  status: string;
  /** Bills: days past due today. */
  daysPastDue: number;
}

export const BILL_GROUPS = [
  { key: "unscheduled", label: "Not scheduled" },
  { key: "scheduled", label: "Scheduled" },
  { key: "hold", label: "On hold" },
] as const;

export const INVOICE_GROUPS = [
  { key: "forecast", label: "Forecast from history" },
  { key: "override", label: "Date entered by hand" },
  { key: "left_out", label: "Not counted" },
] as const;

const companyOf = (companies: Record<string, string>, realmId: string) =>
  companies[realmId] ?? `Company ${realmId}`;

/** Open bills, soonest due first. */
export function billRows(
  forecast: CashForecast,
  companies: Record<string, string>,
): ItemRow[] {
  return forecast.bills
    .map((r) => ({
      key: itemKey(r.item),
      realmId: r.item.realmId,
      qbId: r.item.qbId,
      company: companyOf(companies, r.item.realmId),
      party: r.item.partyName,
      docNumber: r.item.docNumber,
      txnDate: r.item.txnDate,
      dueDate: r.item.dueDate,
      balance: r.item.balance,
      forecastDate: r.date,
      group: r.status,
      status:
        r.status === "scheduled"
          ? `Pay ${shortDay(r.date as string)}`
          : r.status === "hold"
            ? "On hold"
            : "Not scheduled",
      daysPastDue: r.daysPastDue,
    }))
    .sort(
      (a, b) =>
        (a.dueDate ?? a.txnDate).localeCompare(b.dueDate ?? b.txnDate) ||
        a.party.localeCompare(b.party) ||
        a.key.localeCompare(b.key),
    );
}

const COLLECTION_STATUS: Record<CollectionBasis, (r: ResolvedInvoice) => string> = {
  override: () => "Date entered by hand",
  history: (r) => `This customer pays in about ${r.days} days`,
  average: (r) => `Customers pay in about ${r.days} days on average`,
  terms: () => "Due date (no payment history)",
  excluded: () => "Not counted",
  doubtful: () => `Over ${DOUBTFUL_DAYS_PAST_DUE} days past due, not counted`,
};

/** Open invoices, soonest expected first; the ones left out last. */
export function invoiceRows(
  forecast: CashForecast,
  companies: Record<string, string>,
): ItemRow[] {
  return forecast.invoices
    .map((r) => {
      const due = r.item.dueDate ?? r.item.txnDate;
      return {
        key: itemKey(r.item),
        realmId: r.item.realmId,
        qbId: r.item.qbId,
        company: companyOf(companies, r.item.realmId),
        party: r.item.partyName,
        docNumber: r.item.docNumber,
        txnDate: r.item.txnDate,
        dueDate: r.item.dueDate,
        balance: r.item.balance,
        forecastDate: r.date,
        group:
          r.date === null ? "left_out" : r.basis === "override" ? "override" : "forecast",
        status: `${COLLECTION_STATUS[r.basis](r)}${r.late ? "; already late" : ""}`,
        daysPastDue: Math.max(0, daysBetween(due, forecast.today)),
      };
    })
    .sort(
      (a, b) =>
        (a.forecastDate ?? "9999").localeCompare(b.forecastDate ?? "9999") ||
        a.party.localeCompare(b.party) ||
        a.key.localeCompare(b.key),
    );
}
