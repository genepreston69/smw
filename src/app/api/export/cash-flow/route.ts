import ExcelJS from "exceljs";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import {
  billRows,
  dayColumns,
  dayLabel,
  favorable,
  forecastGrid,
  invoiceRows,
  weekColumns,
  type CashForecast,
  type ForecastColumn,
  type ItemRow,
} from "@/lib/cashFlow";
import {
  CASH_MIGRATION,
  cashVarianceWeeks,
  loadCashFlow,
  loadCashVariance,
} from "@/lib/cashFlowServer";

// Excel export of Cash Flow: the same loadCashFlow / loadCashVariance reads
// and the same forecastGrid / billRows / invoiceRows layouts as the pages, so
// the file always matches the screen. One sheet per page view.
export const maxDuration = 300;

const MONEY = "#,##0.00;[Red]-#,##0.00";

export async function GET(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Admin-only, like the ledger; fails closed.
  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();
  if (profile?.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const db = createServiceClient();
  const sp = new URL(request.url).searchParams;
  const cash = await loadCashFlow(db);
  const variance = await loadCashVariance(
    db,
    cashVarianceWeeks((k) => sp.get(k)),
    cash.today,
  );
  if (cash.migrationMissing || variance.migrationMissing) {
    return NextResponse.json(
      { error: `Cash Flow needs database migration ${CASH_MIGRATION}` },
      { status: 503 },
    );
  }
  const { forecast } = cash;

  const workbook = new ExcelJS.Workbook();

  const gridSheet = (
    name: string,
    title: string,
    columns: ForecastColumn[],
    showLow: boolean,
  ) => {
    const ws = workbook.addWorksheet(name);
    ws.addRow([title]).font = { bold: true, size: 13 };
    ws.addRow([
      `As of ${dayLabel(forecast.today)} · all companies, no eliminations · minimum cash ${cash.minimumCash.toLocaleString("en-US")}`,
    ]);
    ws.addRow([]);
    ws.addRow(["", ...columns.map((c) => c.label)]).font = { bold: true };
    ws.addRow(["", ...columns.map((c) => c.sublabel)]);
    ws.views = [{ state: "frozen", xSplit: 1, ySplit: 5 }];
    ws.getColumn(1).width = 34;
    columns.forEach((_, i) => {
      const col = ws.getColumn(2 + i);
      col.width = 16;
      col.numFmt = MONEY;
    });
    for (const r of forecastGrid(forecast, columns, { showLow })) {
      const row = ws.addRow([r.label, ...(r.values ?? [])]);
      if (r.kind === "line") row.getCell(1).alignment = { indent: 2 };
      else row.font = { bold: r.kind !== "opening" && r.kind !== "low" };
    }
  };
  gridSheet("13 weeks", "Cash Flow forecast by week", weekColumns(forecast), true);
  gridSheet("Next 14 days", "Cash Flow forecast by day", dayColumns(forecast), false);

  const pva = workbook.addWorksheet("Plan vs actual");
  pva.addRow(["Plan vs. actual"]).font = { bold: true, size: 13 };
  pva.addRow([
    "Actual bank activity from the ledger against the plan locked at the start of each week. A positive variance leaves more cash than planned.",
  ]);
  pva.addRow([]);
  pva.addRow([
    "Week of",
    "Day",
    "Plan locked",
    "Receipts plan",
    "Receipts actual",
    "Receipts variance",
    "Disbursements plan",
    "Disbursements actual",
    "Disbursements variance",
    "Ending cash plan",
    "Ending cash actual",
    "Ending cash variance",
  ]).font = { bold: true };
  pva.views = [{ state: "frozen", ySplit: 4 }];
  [12, 16, 12].forEach((w, i) => (pva.getColumn(i + 1).width = w));
  for (let c = 4; c <= 12; c++) {
    pva.getColumn(c).width = 20;
    pva.getColumn(c).numFmt = MONEY;
  }
  const diff = (plan: number | null, actual: number | null, kind?: "receipts" | "disbursements") =>
    plan === null || actual === null
      ? null
      : kind
        ? favorable(kind, plan, actual)
        : Math.round((actual - plan) * 100) / 100;
  for (const w of variance.weeks) {
    for (const d of w.days) {
      pva.addRow([
        w.weekStart,
        dayLabel(d.date),
        w.lockedOn ?? "No plan",
        d.planReceipts,
        d.actualReceipts,
        diff(d.planReceipts, d.actualReceipts, "receipts"),
        d.planDisbursements,
        d.actualDisbursements,
        diff(d.planDisbursements, d.actualDisbursements, "disbursements"),
        d.planEnding,
        d.actualEnding,
        diff(d.planEnding, d.actualEnding),
      ]);
    }
    const t = w.toDate;
    if (t.days > 0) {
      pva.addRow([
        w.weekStart,
        `Week to date (${t.days} days)`,
        w.lockedOn ?? "",
        t.planReceipts,
        t.actualReceipts,
        favorable("receipts", t.planReceipts, t.actualReceipts),
        t.planDisbursements,
        t.actualDisbursements,
        favorable("disbursements", t.planDisbursements, t.actualDisbursements),
      ]).font = { bold: true };
    }
  }

  const itemSheet = (
    name: string,
    party: string,
    dateHead: string,
    rows: ItemRow[],
  ) => {
    const ws = workbook.addWorksheet(name);
    ws.addRow([
      party,
      "Company",
      "Number",
      "Dated",
      "Due",
      "Days past due",
      "Balance",
      dateHead,
      "Status",
    ]).font = { bold: true };
    ws.views = [{ state: "frozen", ySplit: 1 }];
    [34, 26, 14, 12, 12, 14, 16, 14, 44].forEach((w, i) => (ws.getColumn(i + 1).width = w));
    ws.getColumn(7).numFmt = MONEY;
    for (const r of rows) {
      ws.addRow([
        r.party,
        r.company,
        r.docNumber,
        r.txnDate,
        r.dueDate,
        r.daysPastDue || null,
        r.balance,
        r.forecastDate,
        r.status,
      ]);
    }
  };
  itemSheet("Open bills", "Vendor", "Pay date", billRows(forecast, cash.companies));
  itemSheet("Open invoices", "Customer", "Expected", invoiceRows(forecast, cash.companies));

  const buffer = await workbook.xlsx.writeBuffer();
  return new Response(Buffer.from(buffer), {
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="cash-flow-${fileDate(forecast)}.xlsx"`,
    },
  });
}

const fileDate = (forecast: CashForecast) => forecast.today;
