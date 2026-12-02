"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { DISBURSEMENT_CATEGORIES, FREQUENCIES, isIsoDate } from "@/lib/cashFlow";
import {
  SyncBusyError,
  localClock,
  planCashPositionSteps,
  runManualSync,
} from "@/lib/qbSyncSchedule";

type ActionResult = { ok: true } | { ok: false; error: string };

const MIGRATION_MESSAGE =
  "Cash Flow needs database migration 0046 (cash flow) — apply it in Supabase, then try again.";

const isMissingRelation = (error: { code?: string }) =>
  error.code === "42P01" || error.code === "PGRST205";

const issueText = (error: z.ZodError) => {
  const issue = error.issues[0];
  return issue ? `${issue.path.join(" › ") || "Input"}: ${issue.message}` : "Invalid input";
};

const refresh = () => revalidatePath("/financials/cash-flow", "layout");

/**
 * Pull bank balances and open invoices and bills from QuickBooks now, for
 * every connected company. Goes through the sync queue as a manual run, so it
 * can't overlap the nightly sync (each rotates the QuickBooks refresh token).
 */
export async function refreshCashPosition(): Promise<ActionResult> {
  const { profile } = await requireUser();
  if (profile.role !== "admin") {
    return { ok: false, error: "Only admins can refresh the cash position" };
  }
  try {
    const steps = await planCashPositionSteps();
    if (steps.length === 0) return { ok: false, error: "QuickBooks is not connected" };
    await runManualSync(steps);
    refresh();
    return { ok: true };
  } catch (e) {
    if (e instanceof SyncBusyError) return { ok: false, error: e.message };
    const message = e instanceof Error ? e.message : "Refresh failed";
    return {
      ok: false,
      error: /qb_sync_steps_kind_check/.test(message) ? MIGRATION_MESSAGE : message,
    };
  }
}

const isoDate = z.string().refine(isIsoDate, "Enter a date");

const plansSchema = z.object({
  kind: z.enum(["invoice", "bill"]),
  // set: pay (or expect payment) on `date`. hold: leave it out of the
  // forecast. clear: no decision — back to the due date or the estimate.
  action: z.enum(["set", "hold", "clear"]),
  date: isoDate.optional(),
  items: z
    .array(z.object({ realmId: z.string().min(1), qbId: z.string().min(1) }))
    .min(1, "Select at least one")
    .max(2000),
});

/**
 * Record a decision on the selected open bills or invoices. For a bill this
 * is the choice of what to disburse: the day it will be paid, or a hold.
 */
export async function setItemPlans(
  input: z.input<typeof plansSchema>,
): Promise<ActionResult> {
  const { supabase, profile } = await requireUser();
  if (profile.role !== "admin") {
    return { ok: false, error: "Only admins can change the cash plan" };
  }
  const parsed = plansSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: issueText(parsed.error) };
  const d = parsed.data;

  if (d.action === "clear") {
    const byRealm = new Map<string, string[]>();
    for (const i of d.items) {
      byRealm.set(i.realmId, [...(byRealm.get(i.realmId) ?? []), i.qbId]);
    }
    for (const [realmId, ids] of byRealm) {
      // Chunked: the ids travel in the URL.
      for (let i = 0; i < ids.length; i += 200) {
        const { error } = await supabase
          .from("cash_item_plans")
          .delete()
          .eq("kind", d.kind)
          .eq("realm_id", realmId)
          .in("qb_id", ids.slice(i, i + 200));
        if (error) {
          return { ok: false, error: isMissingRelation(error) ? MIGRATION_MESSAGE : error.message };
        }
      }
    }
    refresh();
    return { ok: true };
  }

  if (d.action === "set") {
    if (!d.date) return { ok: false, error: "Pick a date" };
    if (d.date < localClock().date) {
      return { ok: false, error: "Pick today or a later date" };
    }
  }
  // One statement, so the selection is saved whole or not at all.
  const { error } = await supabase.from("cash_item_plans").upsert(
    d.items.map((i) => ({
      realm_id: i.realmId,
      kind: d.kind,
      qb_id: i.qbId,
      planned_date: d.action === "set" ? d.date : null,
      hold: d.action === "hold",
      updated_at: new Date().toISOString(),
      updated_by: profile.id,
    })),
    { onConflict: "org_id,realm_id,kind,qb_id" },
  );
  if (error) {
    return { ok: false, error: isMissingRelation(error) ? MIGRATION_MESSAGE : error.message };
  }
  refresh();
  return { ok: true };
}

const itemSchema = z
  .object({
    id: z.string().uuid().optional(),
    name: z.string().trim().min(1, "Give it a name").max(120),
    direction: z.enum(["receipt", "disbursement"]),
    category: z.enum(DISBURSEMENT_CATEGORIES.map((c) => c.key) as [string, ...string[]]),
    amount: z.number().positive("Enter an amount above zero").max(1_000_000_000),
    frequency: z.enum(FREQUENCIES.map((f) => f.key) as [string, ...string[]]),
    startDate: isoDate,
    endDate: isoDate.nullable(),
    active: z.boolean(),
  })
  .refine((v) => !v.endDate || v.endDate >= v.startDate, {
    message: "The last date can't be before the first",
    path: ["endDate"],
  });

/** Add or change a hand-entered forecast item (payroll, debt service, …). */
export async function saveForecastItem(
  input: z.input<typeof itemSchema>,
): Promise<ActionResult> {
  const { supabase, profile } = await requireUser();
  if (profile.role !== "admin") {
    return { ok: false, error: "Only admins can change the cash plan" };
  }
  const parsed = itemSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: issueText(parsed.error) };
  const d = parsed.data;

  const row = {
    name: d.name,
    direction: d.direction,
    // Receipts are one line on the forecast; categories group disbursements.
    category: d.direction === "receipt" ? "other" : d.category,
    amount: d.amount,
    frequency: d.frequency,
    start_date: d.startDate,
    end_date: d.frequency === "once" ? null : d.endDate,
    active: d.active,
    updated_at: new Date().toISOString(),
    updated_by: profile.id,
  };
  const { error } = d.id
    ? await supabase.from("cash_forecast_items").update(row).eq("id", d.id)
    : await supabase.from("cash_forecast_items").insert(row);
  if (error) {
    return { ok: false, error: isMissingRelation(error) ? MIGRATION_MESSAGE : error.message };
  }
  refresh();
  return { ok: true };
}

export async function deleteForecastItem(id: string): Promise<ActionResult> {
  const { supabase, profile } = await requireUser();
  if (profile.role !== "admin") {
    return { ok: false, error: "Only admins can change the cash plan" };
  }
  if (!z.string().uuid().safeParse(id).success) return { ok: false, error: "Invalid item" };
  const { error } = await supabase.from("cash_forecast_items").delete().eq("id", id);
  if (error) {
    return { ok: false, error: isMissingRelation(error) ? MIGRATION_MESSAGE : error.message };
  }
  refresh();
  return { ok: true };
}
