import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { loadAppSettings } from "@/lib/appSettingsServer";
import {
  actualDays,
  actualsByType,
  addDays,
  buildForecast,
  buildVariance,
  snapshotOf,
  weekStart,
  type CashForecast,
  type ForecastSnapshot,
  type ItemPlan,
  type ManualItem,
  type OpenItem,
  type PayStat,
  type VarianceWeek,
} from "@/lib/cashFlow";
import { SYNC_TIMEZONE, localClock } from "@/lib/qbSyncSchedule";
import { createServiceClient } from "@/lib/supabase/service";
import { fetchAllRows } from "@/lib/supabase/fetchAll";

// The Cash Flow pages and the Excel export share these loaders and param
// parsers, so the file always matches the screen. Every `db` here is the
// service-role client: call only after verifying the caller is an admin.

export const CASH_MIGRATION = "0046_cash_flow.sql";

const isMissingRelation = (error: { code?: string } | null) =>
  error?.code === "42P01" || error?.code === "PGRST205" || error?.code === "PGRST202";

export interface BankAccount {
  realmId: string;
  name: string;
  balance: number;
}

export interface LoadedCashFlow {
  today: string;
  forecast: CashForecast;
  bankAccounts: BankAccount[];
  /** When the oldest company's cash position was pulled; null = never. */
  fetchedAt: string | null;
  manualItems: ManualItem[];
  /** Cash is not meant to end a day below this (Settings → Business rules). */
  minimumCash: number;
  /** Company name by QuickBooks realm. */
  companies: Record<string, string>;
  timezone: string;
  /** Set when migration 0046 has not been applied. */
  migrationMissing: boolean;
}

/** `?view=`: weekly columns (the default) or the next two weeks by day. */
export function cashFlowView(
  get: (key: string) => string | null | undefined,
): "weeks" | "days" {
  return get("view") === "days" ? "days" : "weeks";
}

/** `?weeks=`: how many weeks the plan-versus-actual page reports. */
export const VARIANCE_WEEK_CHOICES = [2, 4, 8, 13] as const;

export function cashVarianceWeeks(
  get: (key: string) => string | null | undefined,
): number {
  const n = Number(get("weeks"));
  return (VARIANCE_WEEK_CHOICES as readonly number[]).includes(n) ? n : 2;
}

/**
 * Everything the forecast is built from, and the forecast as of today on the
 * sync's calendar. All companies together.
 */
export async function loadCashFlow(
  db: SupabaseClient,
  today: string = localClock().date,
): Promise<LoadedCashFlow> {
  const empty = (migrationMissing: boolean): LoadedCashFlow => ({
    today,
    forecast: buildForecast({
      today,
      openingCash: 0,
      items: [],
      plans: [],
      stats: [],
      manualItems: [],
    }),
    bankAccounts: [],
    fetchedAt: null,
    manualItems: [],
    minimumCash: 0,
    companies: {},
    timezone: SYNC_TIMEZONE,
    migrationMissing,
  });

  // Read first and alone: it is how a database without the migration shows.
  const bankRes = await db
    .from("cash_bank_accounts")
    .select("realm_id, name, balance, fetched_at")
    .order("realm_id")
    .order("name");
  if (isMissingRelation(bankRes.error)) return empty(true);
  if (bankRes.error) {
    throw new Error(`Could not load the bank balances: ${bankRes.error.message}`);
  }

  const [settings, connRes, itemRows, planRows, statRows, manualRows] = await Promise.all([
    loadAppSettings(db),
    db.from("qb_connection_status").select("realm_id, company_name").order("created_at"),
    fetchAllRows<{
      realm_id: string;
      kind: "invoice" | "bill";
      qb_id: string;
      doc_number: string | null;
      party_qb_id: string | null;
      party_name: string;
      txn_date: string;
      due_date: string | null;
      total_amount: number;
      balance: number;
    }>((from, to) =>
      db
        .from("cash_open_items")
        .select(
          "realm_id, kind, qb_id, doc_number, party_qb_id, party_name, txn_date, due_date, total_amount, balance",
        )
        .order("realm_id")
        .order("kind")
        .order("qb_id")
        .range(from, to),
    ),
    fetchAllRows<{
      realm_id: string;
      kind: "invoice" | "bill";
      qb_id: string;
      planned_date: string | null;
      hold: boolean;
      note: string | null;
    }>((from, to) =>
      db
        .from("cash_item_plans")
        .select("realm_id, kind, qb_id, planned_date, hold, note")
        .order("realm_id")
        .order("kind")
        .order("qb_id")
        .range(from, to),
    ),
    fetchAllRows<{
      realm_id: string;
      customer_qb_id: string;
      avg_days: number;
      payments: number;
      amount_paid: number;
    }>((from, to) =>
      db
        .from("cash_customer_pay_stats")
        .select("realm_id, customer_qb_id, avg_days, payments, amount_paid")
        .order("realm_id")
        .order("customer_qb_id")
        .range(from, to),
    ),
    fetchAllRows<{
      id: string;
      name: string;
      direction: ManualItem["direction"];
      category: ManualItem["category"];
      amount: number;
      frequency: ManualItem["frequency"];
      start_date: string;
      end_date: string | null;
      active: boolean;
    }>((from, to) =>
      db
        .from("cash_forecast_items")
        .select("id, name, direction, category, amount, frequency, start_date, end_date, active")
        .order("direction", { ascending: false })
        .order("name")
        .order("id")
        .range(from, to),
    ),
  ]);
  if (connRes.error) {
    throw new Error(
      `Could not load the connected QuickBooks companies: ${connRes.error.message}`,
    );
  }

  const bankAccounts: BankAccount[] = (bankRes.data ?? []).map((r) => ({
    realmId: r.realm_id as string,
    name: r.name as string,
    balance: Number(r.balance),
  }));
  const items: OpenItem[] = itemRows.map((r) => ({
    realmId: r.realm_id,
    kind: r.kind,
    qbId: r.qb_id,
    docNumber: r.doc_number,
    partyId: r.party_qb_id,
    partyName: r.party_name,
    txnDate: r.txn_date,
    dueDate: r.due_date,
    total: Number(r.total_amount),
    balance: Number(r.balance),
  }));
  const plans: ItemPlan[] = planRows.map((r) => ({
    realmId: r.realm_id,
    kind: r.kind,
    qbId: r.qb_id,
    plannedDate: r.planned_date,
    hold: r.hold,
    note: r.note,
  }));
  const stats: PayStat[] = statRows.map((r) => ({
    realmId: r.realm_id,
    customerId: r.customer_qb_id,
    avgDays: Number(r.avg_days),
    payments: r.payments,
    amountPaid: Number(r.amount_paid),
  }));
  const manualItems: ManualItem[] = manualRows.map((r) => ({
    id: r.id,
    name: r.name,
    direction: r.direction,
    category: r.category,
    amount: Number(r.amount),
    frequency: r.frequency,
    startDate: r.start_date,
    endDate: r.end_date,
    active: r.active,
  }));

  const openingCash = bankAccounts.reduce((s, a) => s + a.balance, 0);
  return {
    today,
    forecast: buildForecast({ today, openingCash, items, plans, stats, manualItems }),
    bankAccounts,
    fetchedAt:
      (bankRes.data ?? []).map((r) => r.fetched_at as string).sort()[0] ?? null,
    manualItems,
    minimumCash: settings.cashMinimumBalance,
    companies: Object.fromEntries(
      ((connRes.data ?? []) as { realm_id: string; company_name: string | null }[]).map(
        (c) => [c.realm_id, c.company_name ?? `Company ${c.realm_id}`],
      ),
    ),
    timezone: SYNC_TIMEZONE,
    migrationMissing: false,
  };
}

export interface LoadedCashVariance {
  today: string;
  /** Oldest first; the last is the current week. */
  weeks: VarianceWeek[];
  /** Actual bank activity over the reported days, by transaction type. */
  byType: ReturnType<typeof actualsByType>;
  from: string;
  /** Yesterday: the last day the ledger can have. */
  through: string;
  migrationMissing: boolean;
}

/** Each day's actual cash against the plan locked at the start of its week. */
export async function loadCashVariance(
  db: SupabaseClient,
  weekCount: number,
  today: string = localClock().date,
): Promise<LoadedCashVariance> {
  const thisWeek = weekStart(today);
  const weeks = Array.from({ length: weekCount }, (_, i) =>
    addDays(thisWeek, -7 * (weekCount - 1 - i)),
  );
  const from = weeks[0];
  const through = addDays(today, -1);
  const base = { today, from, through };

  const [snapRes, actualRes] = await Promise.all([
    db
      .from("cash_forecast_snapshots")
      .select("snapshot_date, opening_cash, days")
      .gte("snapshot_date", from)
      .lte("snapshot_date", today)
      .order("snapshot_date"),
    db.rpc("cash_actuals", { p_start: from, p_end: through }),
  ]);
  if (isMissingRelation(snapRes.error) || isMissingRelation(actualRes.error)) {
    return { ...base, weeks: [], byType: [], migrationMissing: true };
  }
  if (snapRes.error) {
    throw new Error(`Could not load the locked forecasts: ${snapRes.error.message}`);
  }
  if (actualRes.error) {
    throw new Error(`Could not load actual cash activity: ${actualRes.error.message}`);
  }

  const snapshots: ForecastSnapshot[] = (snapRes.data ?? []).map((r) => ({
    snapshotDate: r.snapshot_date as string,
    openingCash: Number(r.opening_cash),
    days: ((r.days ?? []) as ForecastSnapshot["days"]).map((d) => ({
      date: d.date,
      receipts: Number(d.receipts),
      disbursements: Number(d.disbursements),
    })),
  }));
  const rows = (actualRes.data ?? []) as Parameters<typeof actualDays>[0];

  return {
    ...base,
    weeks: buildVariance({ today, weeks, snapshots, actuals: actualDays(rows) }),
    byType: actualsByType(rows, from, through),
    migrationMissing: false,
  };
}

/**
 * Keep today's forecast as the record of what was planned this morning. The
 * first call of a day wins — a later refresh never rewrites it — and the
 * first one of a week is that week's plan on the plan-versus-actual page.
 * Returns whether this call stored it.
 */
export async function lockCashForecast(
  today: string = localClock().date,
): Promise<boolean> {
  const db = createServiceClient();
  const loaded = await loadCashFlow(db, today);
  if (loaded.migrationMissing) {
    throw new Error(`Cash Flow needs database migration ${CASH_MIGRATION} — apply it in Supabase.`);
  }
  const snapshot = snapshotOf(loaded.forecast);
  const { data, error } = await db
    .from("cash_forecast_snapshots")
    .upsert(
      {
        snapshot_date: snapshot.snapshotDate,
        opening_cash: snapshot.openingCash,
        days: snapshot.days,
      },
      { onConflict: "org_id,snapshot_date", ignoreDuplicates: true },
    )
    .select("snapshot_date");
  if (error) throw new Error(`Could not store today's forecast: ${error.message}`);
  return (data ?? []).length > 0;
}
