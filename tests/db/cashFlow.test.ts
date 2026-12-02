import { expect, it } from "vitest";
import { createUser, describeDb, num } from "./db";

// Migration 0046: the tables behind Financials → Cash Flow, and cash_actuals,
// the one definition of what the bank accounts actually did each day.
describeDb("cash flow (0046)", (db) => {
  const as = async (uid: string, sql: string) => {
    await db().query("begin");
    try {
      await db().query("set local role authenticated");
      await db().query("select set_config('request.jwt.claim.sub', $1, true)", [uid]);
      return await db().query(sql);
    } finally {
      await db().query("rollback");
    }
  };

  it("cash_actuals nets a transfer between a company's own bank accounts to nothing", async () => {
    const org = (await db().query("select public.default_org_id() as id")).rows[0].id;
    const current = "33333333-3333-3333-3333-333333333333";
    const stale = "44444444-4444-4444-4444-444444444444";
    await db().query(
      `insert into gl_accounts (realm_id, qb_id, name, fully_qualified_name, classification, account_type) values
         ('cash', 'b1', 'Operating', 'Operating', 'Asset', 'Bank'),
         ('cash', 'b2', 'Payroll', 'Payroll', 'Asset', 'Bank'),
         ('cash', 'ar', 'Accounts Receivable', 'Accounts Receivable', 'Asset', 'Accounts Receivable')`);
    await db().query(
      "insert into gl_sync_state (org_id, realm_id, current_sync_id) values ($1, 'cash', $2)", [org, current]);
    await db().query(
      `insert into gl_lines (realm_id, account_qb_id, account_name, txn_date, txn_type, qb_txn_id, amount, sync_id) values
         -- A customer deposit, and the receivable it clears (not a bank line).
         ('cash', 'b1', 'Operating', '2026-11-30', 'Deposit', 't1', 1500, $1),
         ('cash', 'ar', 'Accounts Receivable', '2026-11-30', 'Deposit', 't1', -1500, $1),
         -- Operating → Payroll: one transaction, two bank lines that cancel.
         ('cash', 'b1', 'Operating', '2026-11-30', 'Transfer', 't2', -4000, $1),
         ('cash', 'b2', 'Payroll', '2026-11-30', 'Transfer', 't2', 4000, $1),
         -- Two vendor checks on one day, and a refund the next.
         ('cash', 'b1', 'Operating', '2026-11-30', 'Bill Payment (Check)', 't3', -600.25, $1),
         ('cash', 'b1', 'Operating', '2026-11-30', 'Bill Payment (Check)', 't4', -99.75, $1),
         ('cash', 'b2', 'Payroll', '2026-12-01', null, null, 20, $1),
         -- Outside the window, and from a superseded sync: neither counts.
         ('cash', 'b1', 'Operating', '2026-12-05', 'Deposit', 't5', 777, $1),
         ('cash', 'b1', 'Operating', '2026-11-30', 'Deposit', 't6', 999, $2)`, [current, stale]);

    const rows = (await db().query(
      "select public.cash_actuals('2026-11-30', '2026-12-01') as rows")).rows[0].rows as unknown[][];
    expect(rows.map(([d, t, r, x, n]) => [d, t, num(r), num(x), num(n)])).toEqual([
      ["2026-11-30", "Bill Payment (Check)", 0, 700, 2],
      ["2026-11-30", "Deposit", 1500, 0, 1],
      ["2026-12-01", "(no type)", 20, 0, 1],
    ]);
  });

  it("only the service role can call cash_actuals", async () => {
    const admin = (await db().query("select id from profiles where role = 'admin' limit 1")).rows[0].id;
    await expect(
      as(admin, "select public.cash_actuals('2026-11-30', '2026-12-01')"),
    ).rejects.toThrow(/permission denied/);
  });

  it("the sync's tables are admin-only to read and not writable through the API", async () => {
    await db().query("truncate cash_open_items, cash_bank_accounts, cash_forecast_snapshots");
    await db().query(
      `insert into cash_open_items (realm_id, kind, qb_id, party_name, txn_date, total_amount, balance)
       values ('cash', 'bill', 'b1', 'Steel Co', '2026-11-20', 100, 100)`);
    const admin = (await db().query("select id from profiles where role = 'admin' limit 1")).rows[0].id;
    const user = await createUser(db(), "cash-user@superiormarineinc.com");

    const read = "select qb_id from cash_open_items";
    expect((await as(user, read)).rows).toEqual([]);
    expect((await as(admin, read)).rows).toEqual([{ qb_id: "b1" }]);
    for (const table of ["cash_open_items", "cash_bank_accounts", "cash_customer_pay_stats", "cash_forecast_snapshots"]) {
      await expect(as(admin, `delete from ${table}`)).rejects.toThrow(/permission denied/);
    }
  });

  it("only an admin can decide what to pay, and a decision has to say something", async () => {
    await db().query("truncate cash_item_plans");
    const admin = (await db().query("select id from profiles where role = 'admin' limit 1")).rows[0].id;
    const user = await createUser(db(), "cash-user2@superiormarineinc.com");
    const schedule =
      "insert into cash_item_plans (realm_id, kind, qb_id, planned_date) values ('cash', 'bill', 'b1', '2026-12-18') returning updated_by";
    await expect(as(user, schedule)).rejects.toThrow(/row-level security/);
    // Who decided is recorded.
    expect((await as(admin, schedule)).rows).toEqual([{ updated_by: admin }]);
    await expect(
      as(admin, "insert into cash_item_plans (realm_id, kind, qb_id) values ('cash', 'bill', 'b2')"),
    ).rejects.toThrow(/cash_item_plans_has_decision/);

    const item =
      "insert into cash_forecast_items (name, direction, category, amount, frequency, start_date) values ('Payroll', 'disbursement', 'payroll', 5000, 'biweekly', '2026-12-04') returning name";
    await expect(as(user, item)).rejects.toThrow(/row-level security/);
    expect((await as(admin, item)).rows).toEqual([{ name: "Payroll" }]);
  });

  it("the first forecast kept for a day is the one that stays", async () => {
    await db().query("truncate cash_forecast_snapshots");
    const keep = (cash: number) =>
      db().query(
        `insert into cash_forecast_snapshots (snapshot_date, opening_cash, days)
         values ('2026-11-30', $1, '[]') on conflict (org_id, snapshot_date) do nothing`, [cash]);
    await keep(10_000);
    await keep(99_999);
    const { rows } = await db().query("select opening_cash from cash_forecast_snapshots");
    expect(rows.map((r) => num(r.opening_cash))).toEqual([10_000]);
  });

  it("the sync queue accepts the cash position step", async () => {
    await db().query("truncate qb_sync_runs cascade");
    const id = (await db().query(
      "select public.begin_qb_sync_run(current_date, 'America/New_York', $1, 'manual') as id",
      [JSON.stringify([{ kind: "cash_position", realm_id: null, label: "Cash position" }])],
    )).rows[0].id;
    expect(id).not.toBeNull();
  });
});
