import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/supabase/fetchAll";
import {
  MONTH_PARAM,
  STATEMENT_COL_DIMS,
  buildCategoryStatement,
  clampMonth,
  defaultFrom,
  ebitdaAddBackMatcher,
  lastDayOfMonth,
  latestMonth,
  type CategoryStatement,
  type EbitdaKind,
  type PivotCell,
  type StatementColDim,
} from "@/lib/financials";
import { NO_CLASS, sortClasses } from "@/lib/budget";
import type { EbitdaAddBackRules } from "@/lib/appSettings";

// Income Statement data loading shared by /financials/statement and its Excel
// export (/api/export/statement), so the file always matches the screen.
// Callers verify the admin role first and pass the service-role client (same
// access pattern as every Financials read — see migrations 0014/0015).
//
// The statement shows any set of QuickBooks classes added together (or All
// classes). The ledger is read once as account × month × class cells through
// budget_ledger_summary (migrations 0027/0034/0035: one org-scoped,
// index-range-scanned JSON row), then the chosen classes are kept and months
// are rolled into the chosen columns here. A set of classes is the plain sum
// of its classes' cells, and All classes the sum of every class, so the class
// statements always add up to it exactly.

export interface StatementState {
  company: string; // realm id or "all"
  from: string; // YYYY-MM
  to: string; // YYYY-MM
  cols: StatementColDim;
  /** QuickBooks classes as gl_pivot keys them (NO_CLASS when none), in
      sortClasses order; empty = All classes. */
  classes: string[];
}

/** Most classes one statement URL can carry — far more than any company
    has, so it only bounds a hand-made URL. */
export const MAX_STATEMENT_CLASSES = 200;

/** The `class` params (repeated, one per class) → the selected classes:
    trimmed, deduplicated, in sortClasses order. Blank, over-long and "all"
    values are dropped, so no class (or only "all") means All classes. */
export function parseStatementClasses(values: readonly string[]): string[] {
  const picked = new Set<string>();
  for (const v of values) {
    const c = v.trim();
    if (c && c !== "all" && c.length <= 200) picked.add(c);
  }
  return sortClasses(picked).slice(0, MAX_STATEMENT_CLASSES);
}

/** How one class reads on screen and in the export. */
export const statementClassLabel = (c: string): string =>
  c === NO_CLASS ? "No class assigned" : c;

/** A class selection in a few words: "All classes", the class names when
    there are at most `maxNamed`, otherwise "N classes". */
export function statementClassesLabel(classes: readonly string[], maxNamed = 2): string {
  if (classes.length === 0) return "All classes";
  if (classes.length <= maxNamed) return classes.map(statementClassLabel).join(", ");
  return `${classes.length} classes`;
}

/** Page/export params → state; anything invalid falls back to the defaults. */
export function statementState(
  params: URLSearchParams,
  validRealms: ReadonlySet<string>,
): StatementState {
  const company = params.get("company");
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const cols = params.get("cols");
  return {
    company: company && validRealms.has(company) ? company : "all",
    // The in-progress month is omitted app-wide: params are clamped to the
    // last complete month.
    from: MONTH_PARAM.test(from) ? clampMonth(from) : defaultFrom(),
    to: MONTH_PARAM.test(to) ? clampMonth(to) : latestMonth(),
    cols: STATEMENT_COL_DIMS.some((d) => d.key === cols)
      ? (cols as StatementColDim)
      : "month",
    classes: parseStatementClasses(params.getAll("class")),
  };
}

/** Column key for a ledger month under the chosen column layout — the same
    keys gl_pivot produces, so pivotColLabel labels them unchanged. */
function colKeyFor(cols: StatementColDim, month: string, realm: string): string {
  switch (cols) {
    case "month":
      return month;
    case "quarter":
      return `${month.slice(0, 4)}-Q${Math.ceil(Number(month.slice(5, 7)) / 3)}`;
    case "year":
      return month.slice(0, 4);
    case "company":
      return realm;
    case "total":
      return "total";
  }
}

export interface LoadedStatement {
  statement: CategoryStatement;
  /** Every class with activity in the selection, sorted (NO_CLASS last). */
  classes: string[];
  /** Ledger cells behind the statement (0 = nothing to show). */
  cellCount: number;
}

export async function loadStatement(
  db: SupabaseClient,
  state: StatementState,
  /** Every connected company, in display order. */
  allRealms: string[],
  /** Which accounts EBITDA adds back (settings.ebitdaAddBacks). */
  ebitdaRules: EbitdaAddBackRules,
): Promise<LoadedStatement> {
  const { company, from, to, cols } = state;
  const selected = state.classes.length > 0 ? new Set(state.classes) : null;
  const realms = company === "all" ? allRealms : [company];
  if (realms.length === 0) {
    return {
      statement: buildCategoryStatement([], new Map(), new Map()),
      classes: [],
      cellCount: 0,
    };
  }

  const [summaryRes, accountRows] = await Promise.all([
    db.rpc("budget_ledger_summary", {
      p_start: `${from}-01`,
      p_end: lastDayOfMonth(to),
      p_realm_ids: realms,
      p_customers: false,
    }),
    fetchAllRows((fromRow, toRow) =>
      db
        .from("gl_accounts")
        .select("realm_id, name, fully_qualified_name, classification, account_sub_type, category")
        .in("classification", ["Revenue", "Expense"])
        .order("id")
        .range(fromRow, toRow),
    ) as Promise<
      {
        realm_id: string;
        name: string;
        fully_qualified_name: string | null;
        classification: string;
        account_sub_type: string | null;
        category: string | null;
      }[]
    >,
  ]);
  if (summaryRes.error) throw new Error(summaryRes.error.message);
  const summary = (summaryRes.data ?? { accounts: [] }) as {
    accounts: [string, string, string | null, string, string, number | string, string?][];
  };

  const classSet = new Set<string>();
  const cells: PivotCell[] = [];
  for (const [realm, classification, accountType, account, month, amount, rawCls] of summary.accounts) {
    const cellCls = rawCls || NO_CLASS;
    classSet.add(cellCls);
    if (selected !== null && !selected.has(cellCls)) continue;
    // buildCategoryStatement sums cells that share an account and column, so
    // the selected classes (and companies) fold together with no separate
    // merge step.
    cells.push({
      classification,
      account_type: accountType,
      row_key: account,
      col_key: colKeyFor(cols, month, realm),
      amount,
      line_count: 0,
    });
  }

  // The ledger's account key is the account's full name, merged across
  // companies under "All companies" — map name → category the same way,
  // first assigned category winning if realms ever disagree.
  // EBITDA add-backs are keyed the same way: an expense account counts when
  // any company's copy of it is an add-back under the admin's rule.
  const addBackKind = ebitdaAddBackMatcher(ebitdaRules);
  const categoryByAccount = new Map<string, string>();
  const addBackByAccount = new Map<string, EbitdaKind>();
  for (const a of accountRows) {
    if (company !== "all" && a.realm_id !== company) continue;
    const key = a.fully_qualified_name ?? a.name;
    if (a.category && !categoryByAccount.has(key)) categoryByAccount.set(key, a.category);
    if (a.classification === "Expense" && !addBackByAccount.has(key)) {
      const kind = addBackKind({ name: key, subType: a.account_sub_type });
      if (kind) addBackByAccount.set(key, kind);
    }
  }

  return {
    statement: buildCategoryStatement(cells, categoryByAccount, addBackByAccount),
    classes: sortClasses(classSet),
    cellCount: cells.length,
  };
}
