import { describe, expect, it } from "vitest";
import {
  DOUBTFUL_DAYS_PAST_DUE,
  HORIZON_WEEKS,
  OVERDUE_GRACE_DAYS,
  actualDays,
  addDays,
  addMonths,
  billRows,
  buildForecast,
  buildVariance,
  customerPayStats,
  dayColumns,
  favorable,
  forecastGrid,
  invoiceRows,
  occurrences,
  snapshotOf,
  summarize,
  weekColumns,
  weekStart,
  type ForecastInput,
  type ItemPlan,
  type ManualItem,
  type OpenItem,
  type PayStat,
} from "@/lib/cashFlow";

// A Wednesday, so the first forecast week is a partial one.
const TODAY = "2026-12-02";

const item = (over: Partial<OpenItem> & Pick<OpenItem, "kind" | "qbId">): OpenItem => ({
  realmId: "r1",
  docNumber: null,
  partyId: "c1",
  partyName: "Acme",
  txnDate: "2026-11-20",
  dueDate: "2026-12-20",
  total: 1000,
  balance: 1000,
  ...over,
});

const plan = (over: Partial<ItemPlan> & Pick<ItemPlan, "kind" | "qbId">): ItemPlan => ({
  realmId: "r1",
  plannedDate: null,
  hold: false,
  note: null,
  ...over,
});

const stat = (over: Partial<PayStat> = {}): PayStat => ({
  realmId: "r1",
  customerId: "c1",
  avgDays: 40,
  payments: 5,
  amountPaid: 10_000,
  ...over,
});

const manual = (over: Partial<ManualItem> = {}): ManualItem => ({
  id: "m1",
  name: "Payroll",
  direction: "disbursement",
  category: "payroll",
  amount: 5000,
  frequency: "biweekly",
  startDate: "2026-12-04",
  endDate: null,
  active: true,
  ...over,
});

const input = (over: Partial<ForecastInput> = {}): ForecastInput => ({
  today: TODAY,
  openingCash: 50_000,
  items: [],
  plans: [],
  stats: [],
  manualItems: [],
  ...over,
});

describe("cash flow dates", () => {
  it("weeks run Monday through Sunday", () => {
    expect(weekStart("2026-12-02")).toBe("2026-11-30");
    expect(weekStart("2026-11-30")).toBe("2026-11-30");
    expect(weekStart("2026-12-06")).toBe("2026-11-30");
  });

  it("a month later keeps the day, clamped to the month's end", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
    expect(addMonths("2026-12-02", -12)).toBe("2025-12-02");
  });
});

describe("customer payment history", () => {
  it("averages days from invoice to payment, weighted by amount", () => {
    const stats = customerPayStats(
      [
        { id: "i1", customerId: "c1", txnDate: "2026-01-01" },
        { id: "i2", customerId: "c1", txnDate: "2026-02-01" },
        { id: "i3", customerId: "c2", txnDate: "2026-03-01" },
      ],
      [
        // 30 days on 1,000 and 60 days on 3,000 → (30,000 + 180,000) / 4,000.
        { txnDate: "2026-01-31", applied: [{ invoiceId: "i1", amount: 1000 }] },
        { txnDate: "2026-04-02", applied: [{ invoiceId: "i2", amount: 3000 }] },
        // An invoice outside the history window is skipped.
        { txnDate: "2026-04-02", applied: [{ invoiceId: "old", amount: 9999 }] },
      ],
    );
    expect(stats).toEqual([
      { customerId: "c1", avgDays: 52.5, payments: 2, amountPaid: 4000 },
    ]);
  });
});

describe("when an open invoice is expected", () => {
  const collected = (over: Partial<ForecastInput>) =>
    buildForecast(input(over)).invoices[0];

  it("uses the customer's own history, from the invoice date", () => {
    const r = collected({ items: [item({ kind: "invoice", qbId: "1" })], stats: [stat()] });
    expect(r).toMatchObject({ date: "2026-12-30", basis: "history", days: 40, late: false });
  });

  it("falls back to the all-customer average, then to the due date", () => {
    const thin = stat({ payments: 1 });
    const other = stat({ customerId: "c2", avgDays: 25, payments: 9, amountPaid: 30_000 });
    // (40 × 10,000 + 25 × 30,000) / 40,000 = 28.75 → 29 days.
    expect(
      collected({ items: [item({ kind: "invoice", qbId: "1" })], stats: [thin, other] }),
    ).toMatchObject({ date: "2026-12-19", basis: "average", days: 29 });
    expect(collected({ items: [item({ kind: "invoice", qbId: "1" })] })).toMatchObject({
      date: "2026-12-20",
      basis: "terms",
    });
  });

  it("gives an invoice already past its estimate a grace period, not today", () => {
    const r = collected({
      items: [item({ kind: "invoice", qbId: "1", txnDate: "2026-10-01", dueDate: "2026-10-31" })],
      stats: [stat()],
    });
    expect(r).toMatchObject({ date: addDays(TODAY, OVERDUE_GRACE_DAYS), late: true });
  });

  it("leaves out an invoice far past due until someone enters a date", () => {
    const old = item({ kind: "invoice", qbId: "1", txnDate: "2026-06-01", dueDate: "2026-07-01" });
    expect(DOUBTFUL_DAYS_PAST_DUE).toBe(90);
    const f = buildForecast(input({ items: [old], stats: [stat()] }));
    expect(f.invoices[0]).toMatchObject({ date: null, basis: "doubtful" });
    expect(f.leftOut.doubtfulReceivables).toBe(1000);
    expect(f.days.every((d) => d.receipts === 0)).toBe(true);

    const overridden = collected({
      items: [old],
      plans: [plan({ kind: "invoice", qbId: "1", plannedDate: "2026-12-10" })],
    });
    expect(overridden).toMatchObject({ date: "2026-12-10", basis: "override" });
  });

  it("an invoice marked not to count is out of the forecast", () => {
    const f = buildForecast(
      input({
        items: [item({ kind: "invoice", qbId: "1" })],
        plans: [plan({ kind: "invoice", qbId: "1", hold: true })],
      }),
    );
    expect(f.invoices[0].basis).toBe("excluded");
    expect(f.leftOut.excludedReceivables).toBe(1000);
  });
});

describe("what gets disbursed", () => {
  const bill = item({ kind: "bill", qbId: "b1", partyName: "Steel Co", dueDate: "2026-12-10" });

  it("an undecided bill sits on its due date; past due, on today", () => {
    const f = buildForecast(
      input({ items: [bill, item({ kind: "bill", qbId: "b2", dueDate: "2026-11-15" })] }),
    );
    expect(f.bills.map((b) => [b.status, b.date, b.daysPastDue])).toEqual([
      ["unscheduled", "2026-12-10", 0],
      ["unscheduled", TODAY, 17],
    ]);
    expect(f.days[0].lines.bills_unscheduled).toBe(1000);
  });

  it("a scheduled bill is paid on the day chosen, not the due date", () => {
    const f = buildForecast(
      input({ items: [bill], plans: [plan({ kind: "bill", qbId: "b1", plannedDate: "2026-12-18" })] }),
    );
    const day = f.days.find((d) => d.date === "2026-12-18");
    expect(day?.lines.bills_scheduled).toBe(1000);
    expect(f.days.find((d) => d.date === "2026-12-10")?.disbursements).toBe(0);
  });

  it("a pay date that has passed rolls to today while the bill is still open", () => {
    const f = buildForecast(
      input({ items: [bill], plans: [plan({ kind: "bill", qbId: "b1", plannedDate: "2026-11-28" })] }),
    );
    expect(f.bills[0]).toMatchObject({ status: "scheduled", date: TODAY });
  });

  it("a bill on hold is out of the forecast and reported as left out", () => {
    const f = buildForecast(
      input({ items: [bill], plans: [plan({ kind: "bill", qbId: "b1", hold: true })] }),
    );
    expect(f.days.every((d) => d.disbursements === 0)).toBe(true);
    expect(f.leftOut.heldBills).toBe(1000);
  });

  it("a plan in one company never applies to the same id in another", () => {
    const f = buildForecast(
      input({
        items: [bill, { ...bill, realmId: "r2" }],
        plans: [plan({ kind: "bill", qbId: "b1", hold: true })],
      }),
    );
    expect(f.bills.map((b) => b.status)).toEqual(["hold", "unscheduled"]);
  });
});

describe("hand-entered items", () => {
  it("repeat on their schedule inside the window", () => {
    expect(occurrences(manual(), TODAY, "2027-01-03")).toEqual([
      "2026-12-04",
      "2026-12-18",
      "2027-01-01",
    ]);
    expect(
      occurrences(manual({ frequency: "monthly", startDate: "2026-10-31" }), TODAY, "2027-03-01"),
    ).toEqual(["2026-12-31", "2027-01-31", "2027-02-28"]);
    expect(occurrences(manual({ frequency: "once", startDate: "2026-11-01" }), TODAY, "2027-03-01")).toEqual([]);
    expect(occurrences(manual({ endDate: "2026-12-10" }), TODAY, "2027-03-01")).toEqual(["2026-12-04"]);
    expect(occurrences(manual({ active: false }), TODAY, "2027-03-01")).toEqual([]);
  });

  it("land on their own line: receipts together, disbursements by category", () => {
    const f = buildForecast(
      input({
        manualItems: [
          manual(),
          manual({ id: "m2", direction: "receipt", category: "other", amount: 700, frequency: "once", startDate: "2026-12-04" }),
        ],
      }),
    );
    const day = f.days.find((d) => d.date === "2026-12-04");
    expect(day).toMatchObject({
      lines: { payroll: 5000, other_receipts: 700 },
      receipts: 700,
      disbursements: 5000,
      net: -4300,
    });
  });
});

describe("the forecast", () => {
  const f = buildForecast(
    input({
      items: [
        item({ kind: "invoice", qbId: "1" }),
        item({ kind: "bill", qbId: "b1", dueDate: "2026-12-10", balance: 60_000, total: 60_000 }),
      ],
      stats: [stat()],
      manualItems: [manual()],
    }),
  );

  it("covers thirteen calendar weeks, starting today", () => {
    expect(f.days[0].date).toBe(TODAY);
    expect(f.end).toBe("2027-02-28");
    const weeks = weekColumns(f);
    expect(weeks).toHaveLength(HORIZON_WEEKS);
    // The first week is what is left of this one: Wednesday through Sunday.
    expect([weeks[0].start, weeks[0].end]).toEqual([TODAY, "2026-12-06"]);
    expect([weeks[12].start, weeks[12].end]).toEqual(["2027-02-22", "2027-02-28"]);
  });

  it("rolls cash forward day by day, and week columns tie to the days", () => {
    for (const [i, d] of f.days.entries()) {
      expect(d.opening).toBe(i === 0 ? 50_000 : f.days[i - 1].ending);
      expect(d.ending).toBeCloseTo(d.opening + d.receipts - d.disbursements, 2);
    }
    const weeks = weekColumns(f);
    expect(weeks[0].opening).toBe(50_000);
    weeks.forEach((w, i) => {
      if (i > 0) expect(w.opening).toBe(weeks[i - 1].ending);
      expect(w.ending).toBeCloseTo(w.opening + w.net, 2);
    });
    expect(weeks[12].ending).toBe(f.days[f.days.length - 1].ending);
    expect(dayColumns(f)).toHaveLength(14);
    expect(dayColumns(f)[0].label).toBe("Today");
  });

  it("finds the lowest point and the first day under the minimum", () => {
    // 50,000 − 5,000 payroll (Dec 4) − 60,000 bill (Dec 10) = −15,000.
    const s = summarize(f, 0);
    expect(s.firstShortfall).toBe("2026-12-10");
    expect(s.low).toBeLessThan(0);
    expect(summarize(f, 46_000).firstShortfall).toBe("2026-12-04");
    expect(s.next7Disbursements).toBe(5000);
    // The week's low is the worst day in it, not its last day.
    const week2 = weekColumns(f)[1];
    expect(week2.low).toBe(-15_000);
  });

  it("the grid shows the three core lines always and other lines only when used", () => {
    const keys = forecastGrid(f, weekColumns(f), { showLow: true }).map((r) => r.key);
    expect(keys).toEqual([
      "opening",
      "receipts-head",
      "collections",
      "receipts",
      "disbursements-head",
      "bills_scheduled",
      "bills_unscheduled",
      "payroll",
      "disbursements",
      "net",
      "ending",
      "low",
    ]);
  });

  it("the decision lists carry every open item exactly once", () => {
    const companies = { r1: "SMW" };
    expect(billRows(f, companies).map((r) => [r.party, r.group, r.forecastDate])).toEqual([
      ["Acme", "unscheduled", "2026-12-10"],
    ]);
    expect(invoiceRows(f, companies)[0]).toMatchObject({
      company: "SMW",
      group: "forecast",
      forecastDate: "2026-12-30",
      status: "This customer pays in about 40 days",
    });
  });
});

describe("plan versus actual", () => {
  const monday = "2026-11-30";
  const lock = {
    snapshotDate: monday,
    openingCash: 10_000,
    days: [
      { date: "2026-11-30", receipts: 1000, disbursements: 400 },
      { date: "2026-12-01", receipts: 0, disbursements: 2000 },
      { date: "2026-12-02", receipts: 500, disbursements: 0 },
    ],
  };
  const tuesday = {
    snapshotDate: "2026-12-01",
    openingCash: 10_900,
    // A re-forecast later in the week does not replace the plan.
    days: [{ date: "2026-12-01", receipts: 9999, disbursements: 9999 }],
  };

  it("measures each past day against the week's first snapshot", () => {
    const [week] = buildVariance({
      today: TODAY,
      weeks: [monday],
      snapshots: [tuesday, lock],
      actuals: [{ date: "2026-11-30", receipts: 1300, disbursements: 400 }],
    });
    expect(week.lockedOn).toBe(monday);
    expect(week.days[0]).toMatchObject({
      past: true,
      planReceipts: 1000,
      actualReceipts: 1300,
      planEnding: 10_600,
      // Tuesday morning's bank balance is Monday's actual ending cash.
      actualEnding: 10_900,
    });
    // A past day with no ledger activity is an actual of zero, not a blank.
    expect(week.days[1]).toMatchObject({ planDisbursements: 2000, actualDisbursements: 0, planEnding: 8600 });
    // Today and later have a plan but no actual yet.
    expect(week.days[2]).toMatchObject({ past: false, planReceipts: 500, actualReceipts: null });
    expect(week.toDate).toEqual({
      planReceipts: 1000,
      actualReceipts: 1300,
      planDisbursements: 2400,
      actualDisbursements: 400,
      days: 2,
    });
  });

  it("a week locked mid-week has no plan for the days before the lock", () => {
    const [week] = buildVariance({
      today: TODAY,
      weeks: [monday],
      snapshots: [tuesday],
      actuals: [],
    });
    expect(week.lockedOn).toBe("2026-12-01");
    expect(week.days[0].planReceipts).toBeNull();
    expect(week.days[1].planReceipts).toBe(9999);
    expect(week.toDate.days).toBe(1);
  });

  it("a week with no snapshot has no plan at all", () => {
    const [week] = buildVariance({ today: TODAY, weeks: ["2026-11-23"], snapshots: [lock], actuals: [] });
    expect(week.lockedOn).toBeNull();
    expect(week.toDate.days).toBe(0);
  });

  it("a variance is positive when it leaves more cash than planned", () => {
    expect(favorable("receipts", 1000, 1300)).toBe(300);
    expect(favorable("receipts", 1000, 600)).toBe(-400);
    expect(favorable("disbursements", 2000, 1500)).toBe(500);
    expect(favorable("disbursements", 2000, 2600)).toBe(-600);
  });

  it("a snapshot keeps the day totals of the forecast it was taken from", () => {
    const f = buildForecast(input({ manualItems: [manual()] }));
    const s = snapshotOf(f);
    expect(s).toMatchObject({ snapshotDate: TODAY, openingCash: 50_000 });
    expect(s.days).toHaveLength(f.days.length);
    expect(s.days.find((d) => d.date === "2026-12-04")).toEqual({
      date: "2026-12-04",
      receipts: 0,
      disbursements: 5000,
    });
  });

  it("ledger rows by type add up to one total per day", () => {
    expect(
      actualDays([
        ["2026-12-01", "Deposit", 500, 0, 2],
        ["2026-12-01", "Bill Payment (Check)", 0, 300.25, 1],
        ["2026-11-30", "Deposit", 100, 0, 1],
      ]),
    ).toEqual([
      { date: "2026-11-30", receipts: 100, disbursements: 0 },
      { date: "2026-12-01", receipts: 500, disbursements: 300.25 },
    ]);
  });
});
