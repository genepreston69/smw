-- =============================================================================
-- Cash Flow: the rolling 13-week cash forecast
--
-- Financials → Cash Flow manages cash the way a court-supervised budget does:
-- a daily, direct-method forecast of what comes into and goes out of the bank
-- accounts, a decision on every bill before it is paid, and each day's actual
-- cash set against the plan. All companies are forecast together.
--
-- Filled by the sync (one 'cash_position' step per nightly run, and the
-- page's Refresh button), through the service-role client only:
--
--   cash_bank_accounts       each bank account's QuickBooks balance
--   cash_open_items          every unpaid invoice and unpaid bill
--   cash_customer_pay_stats  how long each customer has taken to pay
--   cash_forecast_snapshots  the forecast as it stood each morning; the first
--                            one of a week is that week's plan
--
-- Owned by people (admins), and never touched by the sync:
--
--   cash_item_plans          the decision on an open item: the day a bill
--                            will be paid, or a hold; for an invoice, the day
--                            payment is expected, or "don't count on it"
--   cash_forecast_items      cash that never passes through an invoice or a
--                            bill (payroll, debt service, …), entered by hand
--
-- The forecast itself is computed in src/lib/cashFlow.ts from these rows.
-- Actual cash movement comes from the imported ledger (cash_actuals below).
--
-- Apply this before deploying the code that plans the new sync step. (If the
-- order slips, the nightly run starts without it and the page says this
-- migration is missing.)
-- =============================================================================

create table if not exists public.cash_bank_accounts (
  org_id uuid not null references public.organizations (id) default public.default_org_id(),
  realm_id text not null,
  qb_id text not null,
  name text not null,
  -- QuickBooks' book balance when fetched.
  balance numeric(16, 2) not null,
  fetched_at timestamptz not null default now(),
  primary key (org_id, realm_id, qb_id)
);

create table if not exists public.cash_open_items (
  org_id uuid not null references public.organizations (id) default public.default_org_id(),
  realm_id text not null,
  kind text not null check (kind in ('invoice', 'bill')),
  qb_id text not null,
  doc_number text,
  -- The customer (invoice) or vendor (bill).
  party_qb_id text,
  party_name text not null,
  txn_date date not null,
  due_date date,
  total_amount numeric(16, 2) not null,
  -- What is still unpaid; always above zero, since paid items are removed.
  balance numeric(16, 2) not null,
  last_synced_at timestamptz not null default now(),
  primary key (org_id, realm_id, kind, qb_id)
);

create table if not exists public.cash_customer_pay_stats (
  org_id uuid not null references public.organizations (id) default public.default_org_id(),
  realm_id text not null,
  customer_qb_id text not null,
  -- Amount-weighted average days from invoice date to payment.
  avg_days numeric(8, 2) not null,
  payments integer not null,
  amount_paid numeric(16, 2) not null,
  last_synced_at timestamptz not null default now(),
  primary key (org_id, realm_id, customer_qb_id)
);

create table if not exists public.cash_forecast_snapshots (
  org_id uuid not null references public.organizations (id) default public.default_org_id(),
  -- The morning the forecast was taken. One per day: the first sync wins.
  snapshot_date date not null,
  -- The bank balances that morning.
  opening_cash numeric(16, 2) not null,
  -- [{ "date", "receipts", "disbursements" }, …] from snapshot_date on.
  days jsonb not null,
  created_at timestamptz not null default now(),
  primary key (org_id, snapshot_date)
);

create table if not exists public.cash_item_plans (
  org_id uuid not null references public.organizations (id) default public.default_org_id(),
  realm_id text not null,
  kind text not null check (kind in ('invoice', 'bill')),
  qb_id text not null,
  planned_date date,
  hold boolean not null default false,
  note text,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) default auth.uid(),
  primary key (org_id, realm_id, kind, qb_id),
  -- A plan says something: a date, or a hold. No decision = no row.
  constraint cash_item_plans_has_decision check (hold or planned_date is not null)
);

create table if not exists public.cash_forecast_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) default public.default_org_id(),
  name text not null check (length(btrim(name)) between 1 and 120),
  direction text not null check (direction in ('receipt', 'disbursement')),
  category text not null default 'other'
    check (category in ('payroll', 'benefits', 'taxes', 'debt', 'insurance', 'rent', 'capital', 'other')),
  amount numeric(16, 2) not null check (amount > 0),
  frequency text not null
    check (frequency in ('once', 'weekly', 'biweekly', 'monthly', 'quarterly')),
  start_date date not null,
  end_date date,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) default auth.uid(),
  constraint cash_forecast_items_dates check (end_date is null or end_date >= start_date)
);

create index if not exists cash_forecast_items_org on public.cash_forecast_items (org_id);

-- Admin-only, like the ledger (migration 0014).
alter table public.cash_bank_accounts enable row level security;
alter table public.cash_open_items enable row level security;
alter table public.cash_customer_pay_stats enable row level security;
alter table public.cash_forecast_snapshots enable row level security;
alter table public.cash_item_plans enable row level security;
alter table public.cash_forecast_items enable row level security;

drop policy if exists cash_bank_accounts_select on public.cash_bank_accounts;
create policy cash_bank_accounts_select on public.cash_bank_accounts
  for select to authenticated using ((select public.is_admin()));

drop policy if exists cash_open_items_select on public.cash_open_items;
create policy cash_open_items_select on public.cash_open_items
  for select to authenticated using ((select public.is_admin()));

drop policy if exists cash_customer_pay_stats_select on public.cash_customer_pay_stats;
create policy cash_customer_pay_stats_select on public.cash_customer_pay_stats
  for select to authenticated using ((select public.is_admin()));

drop policy if exists cash_forecast_snapshots_select on public.cash_forecast_snapshots;
create policy cash_forecast_snapshots_select on public.cash_forecast_snapshots
  for select to authenticated using ((select public.is_admin()));

-- The two tables people own: admins read and write them.
drop policy if exists cash_item_plans_all on public.cash_item_plans;
create policy cash_item_plans_all on public.cash_item_plans
  for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists cash_forecast_items_all on public.cash_forecast_items;
create policy cash_forecast_items_all on public.cash_forecast_items
  for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

revoke all on public.cash_bank_accounts, public.cash_open_items,
  public.cash_customer_pay_stats, public.cash_forecast_snapshots,
  public.cash_item_plans, public.cash_forecast_items from anon;

-- The sync's tables are written through the service-role client only.
revoke insert, update, delete, truncate on public.cash_bank_accounts,
  public.cash_open_items, public.cash_customer_pay_stats,
  public.cash_forecast_snapshots from authenticated;

-- What the bank accounts actually did, from the imported ledger: one row per
-- day and QuickBooks transaction type, as
--   [date, txn_type, receipts, disbursements, transactions].
--
-- A transaction is netted across the bank accounts it touches first, so a
-- transfer between two of a company's own bank accounts (one transaction, two
-- bank lines that cancel) is neither a receipt nor a disbursement. Money moved
-- between companies is two transactions, one in each set of books, and shows
-- on both sides as booked — there are no eliminations anywhere in Financials.
--
-- Scoped to the org and the date window so gl_lines_date_idx range-scans, and
-- returned as one JSON value (see docs/areas/general-ledger.md).
create or replace function public.cash_actuals(
  p_start date,
  p_end date
) returns jsonb
language sql
stable
set search_path = public
as $$
  with lines as materialized (
    select f.realm_id,
           f.txn_date,
           coalesce(nullif(f.txn_type, ''), '(no type)') as txn_type,
           -- A line the report linked to no transaction stands alone.
           coalesce(f.qb_txn_id, f.id::text) as txn_key,
           f.amount
    from public.gl_line_facts f
    where f.org_id = (select public.default_org_id())
      and f.txn_date >= p_start
      and f.txn_date <= p_end
      and f.account_type = 'Bank'
  ),
  txns as (
    select realm_id, txn_date, txn_type, txn_key, sum(amount) as net
    from lines
    group by 1, 2, 3, 4
    having sum(amount) <> 0
  ),
  days as (
    select txn_date,
           txn_type,
           coalesce(sum(net) filter (where net > 0), 0) as receipts,
           coalesce(-sum(net) filter (where net < 0), 0) as disbursements,
           count(*) as txn_count
    from txns
    group by 1, 2
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_array(
        to_char(txn_date, 'YYYY-MM-DD'), txn_type, receipts, disbursements, txn_count)
      order by txn_date, txn_type),
    '[]'::jsonb)
  from days;
$$;

revoke all on function public.cash_actuals(date, date) from anon, authenticated, public;
grant execute on function public.cash_actuals(date, date) to service_role;

-- The new step kind.
alter table public.qb_sync_steps
  drop constraint if exists qb_sync_steps_kind_check;

alter table public.qb_sync_steps
  add constraint qb_sync_steps_kind_check
  check (kind in ('customers_jobs', 'job_costs', 'general_ledger', 'benefit_allocation', 'balance_sheet', 'cash_position'));

insert into public.schema_migrations (filename)
values ('0046_cash_flow.sql') on conflict do nothing;
