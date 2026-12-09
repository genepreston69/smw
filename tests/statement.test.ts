import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_SETTINGS } from "@/lib/appSettings";
import { NO_CLASS } from "@/lib/budget";
import { statementExportHref } from "@/lib/financials";
import {
  loadStatement,
  parseStatementClasses,
  statementClassesLabel,
  statementState,
  type StatementState,
} from "@/lib/statementServer";

describe("Income Statement class selection (parseStatementClasses)", () => {
  it("keeps every class, trimmed and deduplicated, in class order (no class last)", () => {
    expect(parseStatementClasses(["Marine ", NO_CLASS, "Fabrication", "Marine"])).toEqual([
      "Fabrication",
      "Marine",
      NO_CLASS,
    ]);
  });

  it("reads no class, blanks and 'all' as All classes", () => {
    expect(parseStatementClasses([])).toEqual([]);
    expect(parseStatementClasses(["all"])).toEqual([]);
    expect(parseStatementClasses(["", "  "])).toEqual([]);
    expect(parseStatementClasses(["all", "Marine"])).toEqual(["Marine"]);
  });

  it("drops over-long values", () => {
    expect(parseStatementClasses(["x".repeat(201), "Marine"])).toEqual(["Marine"]);
  });
});

describe("statementState", () => {
  const realms = new Set(["123"]);

  it("reads repeated class params, and a single one as before", () => {
    const many = statementState(new URLSearchParams("class=Marine&class=Fabrication"), realms);
    expect(many.classes).toEqual(["Fabrication", "Marine"]);
    const one = statementState(new URLSearchParams("class=Marine"), realms);
    expect(one.classes).toEqual(["Marine"]);
    expect(statementState(new URLSearchParams(""), realms).classes).toEqual([]);
  });

  it("round-trips through the export link", () => {
    const state = statementState(
      new URLSearchParams("company=123&from=2025-01&to=2025-03&cols=quarter&class=A%20%26%20B&class=Marine"),
      realms,
    );
    const href = statementExportHref(state);
    const back = statementState(new URL(href, "http://x").searchParams, realms);
    expect(back).toEqual(state);
    expect(back.classes).toEqual(["A & B", "Marine"]);
  });
});

describe("statementClassesLabel", () => {
  it("names a few classes and counts many", () => {
    expect(statementClassesLabel([])).toBe("All classes");
    expect(statementClassesLabel(["Marine"])).toBe("Marine");
    expect(statementClassesLabel(["Marine", NO_CLASS])).toBe("Marine, No class assigned");
    expect(statementClassesLabel(["A", "B", "C"])).toBe("3 classes");
    expect(statementClassesLabel(["A", "B", "C"], Infinity)).toBe("A, B, C");
  });
});

describe("loadStatement with several classes", () => {
  // budget_ledger_summary rows: realm, classification, account type,
  // account, month, amount, class ("" = no class).
  const ledger = [
    ["123", "Revenue", "Income", "Sales", "2025-01", 100, "Marine"],
    ["123", "Revenue", "Income", "Sales", "2025-01", 40, "Fabrication"],
    ["123", "Revenue", "Income", "Sales", "2025-01", 7, ""],
    ["123", "Expense", "Expense", "Wages", "2025-01", 30, "Marine"],
    ["123", "Expense", "Expense", "Wages", "2025-01", 10, "Fabrication"],
  ];
  const accounts = [
    { realm_id: "123", name: "Sales", fully_qualified_name: "Sales", classification: "Revenue", account_sub_type: null, category: "Revenue" },
    { realm_id: "123", name: "Wages", fully_qualified_name: "Wages", classification: "Expense", account_sub_type: null, category: "Labor" },
  ];
  // Just enough of the client for loadStatement's two reads.
  const db = {
    rpc: async () => ({ data: { accounts: ledger }, error: null }),
    from: () => ({
      select: () => ({
        in: () => ({
          order: () => ({ range: async () => ({ data: accounts, error: null }) }),
        }),
      }),
    }),
  } as unknown as SupabaseClient;

  const load = (classes: string[]) => {
    const state: StatementState = { company: "123", from: "2025-01", to: "2025-01", cols: "month", classes };
    return loadStatement(db, state, ["123"], DEFAULT_SETTINGS.ebitdaAddBacks);
  };

  it("adds the selected classes together and leaves the rest out", async () => {
    const { statement, classes } = await load(["Marine", NO_CLASS]);
    expect(statement.income.total).toBe(107);
    expect(statement.expenses.total).toBe(30);
    expect(statement.netIncome.total).toBe(77);
    // The picker still lists every class with activity.
    expect(classes).toEqual(["Fabrication", "Marine", NO_CLASS]);
  });

  it("equals All classes when every class is selected", async () => {
    const all = await load([]);
    const every = await load(["Fabrication", "Marine", NO_CLASS]);
    expect(every.statement.netIncome.total).toBe(all.statement.netIncome.total);
    expect(all.statement.income.total).toBe(147);
  });
});
