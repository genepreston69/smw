// Shared definitions for the Financials pivot (/financials) and its
// drill-down (/financials/lines). Dimension keys must match the CASE
// branches in the gl_pivot and gl_lines_detail SQL functions
// (migrations 0009 / 0010) — the database does the grouping and filtering,
// these are just the vocabulary.

import type { EbitdaAddBackRules } from "@/lib/appSettings";

export type RowDim =
  | "account"
  | "class"
  | "customer"
  | "vendor"
  | "txn_type"
  | "month";
export type ColDim = "month" | "quarter" | "year" | "class" | "company" | "total";
export type Scope = "pl" | "income" | "expense" | "all";
export type DisplayMode = "amount" | "pct";

export const ROW_DIMS: { key: RowDim; label: string }[] = [
  { key: "account", label: "Account" },
  { key: "class", label: "Class" },
  { key: "customer", label: "Customer" },
  { key: "vendor", label: "Vendor" },
  { key: "txn_type", label: "Transaction type" },
  { key: "month", label: "Month" },
];

export const COL_DIMS: { key: ColDim; label: string }[] = [
  { key: "month", label: "Month" },
  { key: "quarter", label: "Quarter" },
  { key: "year", label: "Year" },
  { key: "class", label: "Class" },
  { key: "company", label: "Company" },
  { key: "total", label: "Total only" },
];

/** Column choices on the Income Statement. Classes are never columns there:
    the statement shows one class at a time, picked from its Class dropdown. */
export type StatementColDim = Exclude<ColDim, "class">;
export const STATEMENT_COL_DIMS = COL_DIMS.filter(
  (d): d is { key: StatementColDim; label: string } => d.key !== "class",
);

export const SCOPES: { key: Scope; label: string }[] = [
  { key: "pl", label: "Net income" },
  { key: "income", label: "Income only" },
  { key: "expense", label: "Expenses only" },
  { key: "all", label: "All accounts" },
];

// Common-size display: every cell as a percent of the same column's total
// revenue (classification = Revenue) instead of dollars.
export const DISPLAY_MODES: { key: DisplayMode; label: string }[] = [
  { key: "amount", label: "Amounts" },
  { key: "pct", label: "% of revenue" },
];

// Which account classifications each scope pulls from the ledger.
export const SCOPE_CLASSIFICATIONS: Record<Scope, string[] | null> = {
  pl: ["Revenue", "Expense"],
  income: ["Revenue"],
  expense: ["Expense"],
  all: null,
};

export const MONTH_PARAM = /^\d{4}-\d{2}$/;

/** Latest month shown anywhere in Financials: the last complete month.
    The current (in-progress) month is always omitted — its partial ledger
    activity would read as a cliff next to complete months. */
export function latestMonth(): string {
  const today = new Date();
  const prev = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
  return `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Cap a YYYY-MM value at latestMonth so the current month can't be reached
    even by hand-editing the URL. */
export function clampMonth(month: string): string {
  const max = latestMonth();
  return month > max ? max : month;
}

export function defaultFrom(): string {
  return `${latestMonth().slice(0, 4)}-01`;
}

export function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${y}`;
}

export function lastDayOfMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export interface FinancialsState {
  company: string; // realm id or "all"
  from: string; // YYYY-MM
  to: string; // YYYY-MM
  rows: RowDim;
  cols: ColDim;
  scope: Scope;
  display: DisplayMode;
}

/** Pivot-page URL for a filter state; defaults are omitted to keep URLs clean. */
export function financialsHref(s: FinancialsState): string {
  const params = new URLSearchParams();
  if (s.company !== "all") params.set("company", s.company);
  if (s.from !== defaultFrom()) params.set("from", s.from);
  if (s.to !== latestMonth()) params.set("to", s.to);
  if (s.rows !== "account") params.set("rows", s.rows);
  if (s.cols !== "month") params.set("cols", s.cols);
  if (s.scope !== "pl") params.set("scope", s.scope);
  if (s.display !== "amount") params.set("display", s.display);
  const q = params.toString();
  return q ? `/financials?${q}` : "/financials";
}

/** Excel export of the pivot; carries the full state so the file matches the screen. */
export function financialsExportHref(s: FinancialsState): string {
  const params = new URLSearchParams({
    company: s.company,
    from: s.from,
    to: s.to,
    rows: s.rows,
    cols: s.cols,
    scope: s.scope,
    display: s.display,
  });
  return `/api/export/financials?${params}`;
}

/** Excel export of the category income statement; carries the full state so the file matches the screen. */
export function statementExportHref(s: {
  company: string;
  from: string;
  to: string;
  cols: StatementColDim;
  /** QuickBooks classes, one `class` param each; empty for All classes. */
  classes: readonly string[];
}): string {
  const params = new URLSearchParams({
    company: s.company,
    from: s.from,
    to: s.to,
    cols: s.cols,
  });
  for (const c of s.classes) params.append("class", c);
  return `/api/export/statement?${params}`;
}

/** Drill-down URL for one pivot cell (null key = no filter on that axis). */
export function linesHref(
  s: FinancialsState,
  rowKey: string | null,
  colKey: string | null,
  page?: number,
): string {
  const params = new URLSearchParams({
    company: s.company,
    from: s.from,
    to: s.to,
    rows: s.rows,
    cols: s.cols,
    scope: s.scope,
    display: s.display,
  });
  if (rowKey !== null) params.set("rowkey", rowKey);
  if (colKey !== null) params.set("colkey", colKey);
  if (page && page > 1) params.set("page", String(page));
  return `/financials/lines?${params}`;
}

/* ---------------------------------------------------------------------------
   Pivot assembly. The Financials page and the Excel export
   (src/app/api/export/financials/) must lay out identical tables from the
   gl_pivot cells, so the assembly lives here.
--------------------------------------------------------------------------- */

/** One aggregated cell from the gl_pivot SQL function. */
export interface PivotCell {
  classification: string | null;
  account_type: string | null;
  row_key: string;
  col_key: string;
  amount: number | string;
  line_count: number;
}

export interface PivotDisplayRow {
  key: string;
  classification: string;
  accountType: string;
  cells: Map<string, number>;
  total: number;
}

export interface PivotTotals {
  bycol: Map<string, number>;
  total: number;
}

export interface PivotSection {
  label: string;
  rows: PivotDisplayRow[];
  /** Section subtotal; only present on the sectioned account view. */
  subtotal: PivotTotals | null;
}

export interface PivotTable {
  colKeys: string[];
  /** True when rows are accounts grouped into statement sections. */
  sectioned: boolean;
  sections: PivotSection[];
  grand: PivotTotals;
  /** Income minus Expenses per column; only on the account view under pl. */
  netIncome: PivotTotals | null;
  /** Label for the bottom summary row shown when netIncome is null. */
  totalLabel: string;
}

// Statement section order and display names for the account row dimension.
const ACCOUNT_SECTIONS: { classification: string; label: string }[] = [
  { classification: "Revenue", label: "Income" },
  { classification: "Expense", label: "Expenses" },
  { classification: "Asset", label: "Assets" },
  { classification: "Liability", label: "Liabilities" },
  { classification: "Equity", label: "Equity" },
  { classification: "", label: "Other" },
];

export function pivotColLabel(
  colDim: ColDim,
  key: string,
  companyByRealm?: ReadonlyMap<string, string>,
): string {
  if (colDim === "month") return monthLabel(key);
  if (colDim === "company") return companyByRealm?.get(key) ?? key;
  if (colDim === "total") return "Amount";
  return key;
}

export function buildPivot(
  cells: PivotCell[],
  rowDim: RowDim,
  scope: Scope,
): PivotTable {
  const colKeys = [...new Set(cells.map((c) => c.col_key))].sort();

  // Net-income sign: on the account view every account shows its natural
  // amount; on every other row dimension, expense activity counts against
  // the slice so the Net income scope reads as profit contribution.
  const signed = (c: PivotCell): number => {
    const amount = Number(c.amount);
    if (rowDim === "account" || scope !== "pl") return amount;
    return c.classification === "Expense" ? -amount : amount;
  };

  const rowByKey = new Map<string, PivotDisplayRow>();
  for (const c of cells) {
    // Off the account view the same row key can span several account
    // classifications; fold them into one display row.
    const mapKey =
      rowDim === "account" ? `${c.classification}|${c.row_key}` : c.row_key;
    let row = rowByKey.get(mapKey);
    if (!row) {
      row = {
        key: c.row_key,
        classification: c.classification ?? "",
        accountType: c.account_type ?? "",
        cells: new Map(),
        total: 0,
      };
      rowByKey.set(mapKey, row);
    }
    const v = signed(c);
    row.cells.set(c.col_key, (row.cells.get(c.col_key) ?? 0) + v);
    row.total += v;
  }
  const allRows = [...rowByKey.values()];

  const sums = (rows: PivotDisplayRow[]): PivotTotals => {
    const bycol = new Map<string, number>();
    let total = 0;
    for (const r of rows) {
      for (const [k, v] of r.cells) bycol.set(k, (bycol.get(k) ?? 0) + v);
      total += r.total;
    }
    return { bycol, total };
  };

  // Account view: statement sections with subtotals (and a Net income line
  // under the P&L scope). Other dimensions: one flat list, largest first.
  const sectioned = rowDim === "account";
  const sections: PivotSection[] = sectioned
    ? ACCOUNT_SECTIONS.filter((s) =>
        allRows.some((r) => (r.classification || "") === s.classification),
      ).map((s) => {
        const rows = allRows
          .filter((r) => (r.classification || "") === s.classification)
          .sort(
            (a, b) =>
              a.accountType.localeCompare(b.accountType) ||
              a.key.localeCompare(b.key),
          );
        return { label: s.label, rows, subtotal: sums(rows) };
      })
    : [
        {
          label: SCOPES.find((s) => s.key === scope)!.label,
          rows: allRows.sort((a, b) => b.total - a.total),
          subtotal: null,
        },
      ];

  // Natural amounts make net income = income - expenses on the account view.
  let netIncome: PivotTotals | null = null;
  if (sectioned && scope === "pl") {
    const revenue = sums(allRows.filter((r) => r.classification === "Revenue"));
    const bycol = new Map(revenue.bycol);
    let total = revenue.total;
    for (const r of allRows.filter((r) => r.classification === "Expense")) {
      for (const [k, v] of r.cells) bycol.set(k, (bycol.get(k) ?? 0) - v);
      total -= r.total;
    }
    netIncome = { bycol, total };
  }

  return {
    colKeys,
    sectioned,
    sections,
    grand: sums(allRows),
    netIncome,
    totalLabel: !sectioned && scope === "pl" ? "Net income" : "Total",
  };
}

/** Total revenue per column from a pivot slice — the % of revenue denominators. */
export function revenueByCol(cells: PivotCell[]): PivotTotals {
  const bycol = new Map<string, number>();
  let total = 0;
  for (const c of cells) {
    if (c.classification !== "Revenue") continue;
    const v = Number(c.amount);
    bycol.set(c.col_key, (bycol.get(c.col_key) ?? 0) + v);
    total += v;
  }
  return { bycol, total };
}

/* ---------------------------------------------------------------------------
   Income statement assembly for /financials/ratios. Buckets gl_pivot account
   cells (Revenue + Expense classifications) into statement lines by QuickBooks
   account type — Other Income / Cost of Goods Sold / Other Expense split out,
   everything else is operating revenue or operating expense — and derives the
   subtotals. Ratios divide by totalRevenue (all Revenue activity, other
   income included) so the net margin here always matches Net income ÷ revenue
   on the common-size Financials view.
--------------------------------------------------------------------------- */

export interface IncomeStatement {
  colKeys: string[];
  revenue: PivotTotals; // operating revenue (Revenue minus Other Income types)
  otherIncome: PivotTotals;
  totalRevenue: PivotTotals; // revenue + otherIncome; the ratio denominator
  cogs: PivotTotals;
  grossProfit: PivotTotals; // revenue - cogs
  opex: PivotTotals; // Expense classification, plain Expense account type
  operatingIncome: PivotTotals; // grossProfit - opex
  otherExpense: PivotTotals;
  netIncome: PivotTotals; // operatingIncome + otherIncome - otherExpense
}

export function buildIncomeStatement(cells: PivotCell[]): IncomeStatement {
  const colKeys = [...new Set(cells.map((c) => c.col_key))].sort();
  const make = (): PivotTotals => ({ bycol: new Map(), total: 0 });
  const revenue = make();
  const otherIncome = make();
  const cogs = make();
  const opex = make();
  const otherExpense = make();

  for (const c of cells) {
    let bucket: PivotTotals;
    const type = c.account_type ?? "";
    if (c.classification === "Revenue") {
      bucket = type === "Other Income" ? otherIncome : revenue;
    } else if (c.classification === "Expense") {
      bucket =
        type === "Cost of Goods Sold"
          ? cogs
          : type === "Other Expense"
            ? otherExpense
            : opex;
    } else {
      continue;
    }
    const v = Number(c.amount);
    bucket.bycol.set(c.col_key, (bucket.bycol.get(c.col_key) ?? 0) + v);
    bucket.total += v;
  }

  const merge = (parts: [PivotTotals, 1 | -1][]): PivotTotals => {
    const out = make();
    for (const [t, sign] of parts) {
      for (const [k, v] of t.bycol)
        out.bycol.set(k, (out.bycol.get(k) ?? 0) + sign * v);
      out.total += sign * t.total;
    }
    return out;
  };

  const grossProfit = merge([
    [revenue, 1],
    [cogs, -1],
  ]);
  const operatingIncome = merge([
    [grossProfit, 1],
    [opex, -1],
  ]);
  const netIncome = merge([
    [operatingIncome, 1],
    [otherIncome, 1],
    [otherExpense, -1],
  ]);
  const totalRevenue = merge([
    [revenue, 1],
    [otherIncome, 1],
  ]);

  return {
    colKeys,
    revenue,
    otherIncome,
    totalRevenue,
    cogs,
    grossProfit,
    opex,
    operatingIncome,
    otherExpense,
    netIncome,
  };
}

/* ---------------------------------------------------------------------------
   Category-grouped income statement for /financials/statement. Groups
   account-level gl_pivot cells (Revenue + Expense classifications) by the
   admin-assigned Category on gl_accounts (edited on the Chart of Accounts
   page), one expandable group per category. Every amount is the account's
   own ledger activity — no reclassifications between categories and no
   adjustments below Net income — so the statement ties to the QuickBooks
   Profit and Loss. Everything is plain JSON — records, not Maps — because
   the built statement crosses the server → client boundary into the
   collapsible table component.
--------------------------------------------------------------------------- */

export const UNCATEGORIZED = "Uncategorized";

// Expense categories treated as direct costs: they render between Income and
// the operating expense categories, and Gross profit = income − direct costs.
// Matched on the normalized category name so "Direct Costs", "direct cost",
// or a COGS-style label all work.
const DIRECT_COST_CATEGORIES = new Set([
  "direct costs",
  "direct cost",
  "direct labor",
  "cost of goods sold",
  "cost of sales",
  "cogs",
]);

/** Lowercase, collapse whitespace, and fold "&" to "and" so user-typed
    category labels match regardless of spacing/ampersand style. */
const normalizeLabel = (label: string): string =>
  label
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\s+/g, " ")
    .trim();

export function isDirectCostCategory(label: string): boolean {
  return DIRECT_COST_CATEGORIES.has(normalizeLabel(label));
}

/* ---------------------------------------------------------------------------
   EBITDA: Net income with interest, income taxes, depreciation and
   amortization added back. An expense account is an add-back when its
   QuickBooks detail type (AccountSubType, synced into
   gl_accounts.account_sub_type) says so, or — for accounts set up with a
   generic detail type — when its name does. Only Expense-classified accounts
   qualify, so interest income and accumulated depreciation never count.
   QuickBooks' "Taxes Paid" detail type is deliberately absent: payroll,
   property and sales taxes are operating costs, and only income taxes are
   added back.
--------------------------------------------------------------------------- */

export type EbitdaKind = "interest" | "taxes" | "depreciation" | "amortization";

/** The add-back lines below Net income, in EBITDA order. */
export const EBITDA_ADD_BACKS: { kind: EbitdaKind; label: string }[] = [
  { kind: "interest", label: "Interest" },
  { kind: "taxes", label: "Income taxes" },
  { kind: "depreciation", label: "Depreciation" },
  { kind: "amortization", label: "Amortization" },
];

const EBITDA_SUB_TYPES = new Map<string, EbitdaKind>([
  ["InterestPaid", "interest"],
  ["FinanceCosts", "interest"],
  ["BorrowingCost", "interest"],
  ["MortgageInterest", "interest"],
  ["VehicleLoanInterest", "interest"],
  ["IncomeTaxExpense", "taxes"],
  ["IncomeTaxOtherExpense", "taxes"],
  ["DeferredTaxExpense", "taxes"],
  ["Depreciation", "depreciation"],
  ["Amortization", "amortization"],
  ["AmortizationExpense", "amortization"],
]);

// Checked in order, so "Depreciation & Amortization" counts as depreciation.
const EBITDA_NAME_PATTERNS: [RegExp, EbitdaKind][] = [
  [/\bdepreciation\b/i, "depreciation"],
  [/\bamorti[sz]ation\b/i, "amortization"],
  [/\binterest\b/i, "interest"],
  [/\bincome tax(es)?\b/i, "taxes"],
];

/** Which EBITDA add-back an Expense account is, or null when it is none.
    The detail type wins; the name decides only when the detail type doesn't. */
export function ebitdaAddBackKind(account: {
  /** Account full name. */
  name: string;
  /** QuickBooks AccountSubType (gl_accounts.account_sub_type). */
  subType: string | null;
}): EbitdaKind | null {
  const bySubType = account.subType ? EBITDA_SUB_TYPES.get(account.subType) : undefined;
  if (bySubType) return bySubType;
  for (const [pattern, kind] of EBITDA_NAME_PATTERNS) {
    if (pattern.test(account.name)) return kind;
  }
  return null;
}

/** The admin's EBITDA rule (Settings → Business rules) as a classifier for
    Expense accounts. An account number listed there decides first —
    checking the account's own number, then each parent's up its
    "Parent:Sub" path, so a sub-account's own listing beats its parent's and
    an unlisted sub-account follows its parent. Only when nothing in the path
    is listed does the automatic search (ebitdaAddBackKind) apply, and only
    when it is switched on. */
export function ebitdaAddBackMatcher(
  rules: EbitdaAddBackRules,
): (account: { name: string; subType: string | null }) => EbitdaKind | null {
  const listed = new Map<string, EbitdaKind | "exclude">();
  for (const { kind } of EBITDA_ADD_BACKS) {
    for (const a of rules[kind]) listed.set(a.number, kind);
  }
  for (const a of rules.exclude) listed.set(a.number, "exclude");

  return (account) => {
    for (const segment of account.name.split(":").reverse()) {
      const number = /^\s*(\d+)(?!\d)/.exec(segment)?.[1];
      const hit = number === undefined ? undefined : listed.get(number);
      if (hit) return hit === "exclude" ? null : hit;
    }
    return rules.automatic ? ebitdaAddBackKind(account) : null;
  };
}

export interface StatementTotals {
  cells: Record<string, number>;
  total: number;
}

export interface StatementLine extends StatementTotals {
  /** Account full name (gl_pivot account row key). */
  key: string;
}

export interface StatementGroup extends StatementTotals {
  /** Category label; UNCATEGORIZED for accounts with none assigned. */
  label: string;
  rows: StatementLine[];
}

export interface StatementSection extends StatementTotals {
  label: string;
  groups: StatementGroup[];
}

export interface CategoryStatement {
  colKeys: string[];
  income: StatementSection;
  /** Expense categories matching isDirectCostCategory; empty when none. */
  directCosts: StatementSection;
  /** income − directCosts. Null when no direct-cost category is assigned —
      showing income as "gross profit" would be misleading. */
  grossProfit: StatementTotals | null;
  /** The remaining (operating) expense categories. */
  expenses: StatementSection;
  /** income − directCosts − expenses, per column and overall. */
  netIncome: StatementTotals;
  /** The EBITDA bridge below Net income; null when the caller passed no
      add-back accounts (the Budget page). */
  ebitda: EbitdaBridge | null;
}

export interface EbitdaBridge {
  /** One group per EBITDA_ADD_BACKS kind, always all four and in that order;
      each lists its expense accounts (none = nothing added back). */
  addBacks: StatementSection;
  /** netIncome + addBacks. */
  total: StatementTotals;
}

export function buildCategoryStatement(
  cells: PivotCell[],
  categoryByAccount: ReadonlyMap<string, string>,
  /** Expense account → its EBITDA add-back (see ebitdaAddBackKind). Omit to
      leave EBITDA off the statement. */
  addBackByAccount?: ReadonlyMap<string, EbitdaKind>,
): CategoryStatement {
  const colKeys = [...new Set(cells.map((c) => c.col_key))].sort();

  // classification → category → account → line
  const byClass = new Map<string, Map<string, Map<string, StatementLine>>>([
    ["Revenue", new Map()],
    ["Expense", new Map()],
  ]);
  for (const c of cells) {
    const groups = byClass.get(c.classification ?? "");
    if (!groups) continue;
    const category = categoryByAccount.get(c.row_key) ?? UNCATEGORIZED;
    let group = groups.get(category);
    if (!group) {
      group = new Map();
      groups.set(category, group);
    }
    let line = group.get(c.row_key);
    if (!line) {
      line = { key: c.row_key, cells: {}, total: 0 };
      group.set(c.row_key, line);
    }
    const v = Number(c.amount);
    line.cells[c.col_key] = (line.cells[c.col_key] ?? 0) + v;
    line.total += v;
  }

  const sum = (parts: StatementTotals[]): StatementTotals => {
    const out: StatementTotals = { cells: {}, total: 0 };
    for (const p of parts) {
      for (const [k, v] of Object.entries(p.cells))
        out.cells[k] = (out.cells[k] ?? 0) + v;
      out.total += p.total;
    }
    return out;
  };

  // Largest total first, Uncategorized always last.
  const byTotalDesc = (a: StatementGroup, b: StatementGroup): number => {
    if (a.label === UNCATEGORIZED) return 1;
    if (b.label === UNCATEGORIZED) return -1;
    return b.total - a.total;
  };

  const buildGroups = (classification: string): StatementGroup[] =>
    [...byClass.get(classification)!.entries()]
      .map(([category, lines]): StatementGroup => {
        const rows = [...lines.values()].sort((a, b) => b.total - a.total);
        return { label: category, rows, ...sum(rows) };
      })
      .sort(byTotalDesc);

  const section = (label: string, groups: StatementGroup[]): StatementSection =>
    ({ label, groups, ...sum(groups) });

  const combine = (
    a: StatementTotals,
    b: StatementTotals,
    sign: 1 | -1,
  ): StatementTotals => ({
    cells: Object.fromEntries(
      colKeys.map((k) => [k, (a.cells[k] ?? 0) + sign * (b.cells[k] ?? 0)]),
    ),
    total: a.total + sign * b.total,
  });
  const subtract = (a: StatementTotals, b: StatementTotals) => combine(a, b, -1);

  const expenseGroups = buildGroups("Expense");
  const directGroups = expenseGroups.filter((g) => isDirectCostCategory(g.label));
  const opexGroups = expenseGroups.filter((g) => !isDirectCostCategory(g.label));

  const income = section("Income", buildGroups("Revenue"));
  const directCosts = section("Direct Costs", directGroups);
  const expenses = section(
    directCosts.groups.length > 0 ? "Operating Expenses" : "Expenses",
    opexGroups,
  );
  const grossProfit =
    directCosts.groups.length > 0 ? subtract(income, directCosts) : null;
  const netIncome = subtract(subtract(income, directCosts), expenses);

  // EBITDA adds the add-back accounts' own natural-signed expense back to
  // net income: the same line objects as in their categories, so every
  // add-back ties to the account's row above.
  let ebitda: EbitdaBridge | null = null;
  if (addBackByAccount) {
    const expenseLines = expenseGroups.flatMap((g) => g.rows);
    const addBacks = section(
      "Add back",
      EBITDA_ADD_BACKS.map(({ kind, label }): StatementGroup => {
        const rows = expenseLines
          .filter((r) => addBackByAccount.get(r.key) === kind)
          .sort((a, b) => b.total - a.total);
        return { label, rows, ...sum(rows) };
      }),
    );
    ebitda = { addBacks, total: combine(netIncome, addBacks, 1) };
  }
  return { colKeys, income, directCosts, grossProfit, expenses, netIncome, ebitda };
}

/** Validate raw search params into a FinancialsState (bad values → defaults). */
export function resolveFinancialsState(
  sp: {
    company?: string;
    from?: string;
    to?: string;
    rows?: string;
    cols?: string;
    scope?: string;
    display?: string;
  },
  validRealms: ReadonlySet<string>,
): FinancialsState {
  return {
    company: sp.company && validRealms.has(sp.company) ? sp.company : "all",
    from: MONTH_PARAM.test(sp.from ?? "") ? clampMonth(sp.from!) : defaultFrom(),
    to: MONTH_PARAM.test(sp.to ?? "") ? clampMonth(sp.to!) : latestMonth(),
    rows: ROW_DIMS.some((d) => d.key === sp.rows)
      ? (sp.rows as RowDim)
      : "account",
    cols: COL_DIMS.some((d) => d.key === sp.cols)
      ? (sp.cols as ColDim)
      : "month",
    scope: SCOPES.some((s) => s.key === sp.scope) ? (sp.scope as Scope) : "pl",
    display: DISPLAY_MODES.some((d) => d.key === sp.display)
      ? (sp.display as DisplayMode)
      : "amount",
  };
}
