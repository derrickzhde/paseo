import { z } from "zod";
import { unavailable, windowFromUsedPct, type UsageReport, type UsageWindow } from "./usage.js";

const ApiNumberSchema = z.coerce.number().finite();
const ApiOptionalStringSchema = z.preprocess(
  (value) => (value == null ? undefined : value),
  z.coerce.string().optional(),
);

const MiniMaxModelRemainSchema = z.object({
  model_name: ApiOptionalStringSchema,
  start_time: ApiNumberSchema.optional(),
  end_time: ApiNumberSchema.optional(),
  remains_time: ApiNumberSchema.optional(),
  current_interval_total_count: ApiNumberSchema.optional(),
  current_interval_usage_count: ApiNumberSchema.optional(),
  current_interval_remaining_percent: ApiNumberSchema.optional(),
  current_interval_used_percent: z.union([z.string(), z.number()]).optional(),
  current_weekly_total_count: ApiNumberSchema.optional(),
  current_weekly_usage_count: ApiNumberSchema.optional(),
  current_weekly_remaining_percent: ApiNumberSchema.optional(),
  current_weekly_used_percent: z.union([z.string(), z.number()]).optional(),
  current_interval_status: ApiNumberSchema.optional(),
  current_weekly_status: ApiNumberSchema.optional(),
  weekly_start_time: ApiNumberSchema.optional(),
  weekly_end_time: ApiNumberSchema.optional(),
  weekly_remains_time: ApiNumberSchema.optional(),
  weekly_boost_permille: ApiNumberSchema.optional(),
});

/**
 * MiniMax reports application-level failures inside a 200 response: `base_resp.status_code`
 * is non-zero and `model_remains` comes back as null. An account with no token plan
 * subscription is the common case (status 2062), so both shapes are normal input here.
 */
const MiniMaxBaseRespSchema = z.object({
  status_code: ApiNumberSchema.optional(),
  status_msg: ApiOptionalStringSchema,
});

const MiniMaxQuotaResponseSchema = z.object({
  model_remains: z.array(MiniMaxModelRemainSchema).nullish(),
  base_resp: MiniMaxBaseRespSchema.nullish(),
});

type MiniMaxModelRemain = z.infer<typeof MiniMaxModelRemainSchema>;

function usedPct(model: MiniMaxModelRemain, period: "interval" | "weekly") {
  const reported = model[`current_${period}_used_percent`];
  if (reported !== undefined) {
    const value = String(reported).trim().replace(/%$/, "");
    if (!/^\d+(?:\.\d+)?$/.test(value) || Number(value) > 100)
      throw new Error("Invalid percentage");
    return Number(value);
  }
  const remaining = model[`current_${period}_remaining_percent`];
  if (remaining !== undefined) return Math.max(0, Math.min(100, 100 - remaining));
  const total = model[`current_${period}_total_count`];
  const used = model[`current_${period}_usage_count`];
  if (!total || total <= 0 || used === undefined) return null;
  return Math.max(0, Math.min(100, (used / total) * 100));
}

function quotaWindow(model: MiniMaxModelRemain, period: "interval" | "weekly"): UsageWindow | null {
  const status = model[`current_${period}_status`];
  const pct = status === 3 ? null : usedPct(model, period);
  if (pct === null && status !== 3) return null;
  const name = model.model_name ?? "token-plan";
  const weekly = period === "weekly";
  const end = weekly ? model.weekly_end_time : model.end_time;
  const current = model.current_interval_used_percent !== undefined;
  let label = current ? "5 hours" : "Interval";
  let durationSeconds = current ? 18000 : undefined;
  if (weekly) {
    label = "Weekly";
    durationSeconds = 604800;
  }
  if (status === 3) label += " · Unlimited";
  let tone: UsageWindow["tone"] = "ok";
  if (status === 2) tone = "danger";
  if (status === 3) tone = "default";
  return windowFromUsedPct({
    id: `${period}_${name}`,
    label: `${name} · ${label}`,
    durationSeconds,
    utilizationPct: pct,
    resetsAt: end && end > 0 ? new Date(end).toISOString() : null,
    tone,
  });
}

export function parseMiniMaxUsage(payload: unknown): UsageReport {
  const resp = MiniMaxQuotaResponseSchema.parse(payload);

  const statusCode = resp.base_resp?.status_code;
  if (typeof statusCode === "number" && statusCode !== 0) {
    return unavailable({
      kind: "no_quota",
      detail: resp.base_resp?.status_msg ?? "No active coding plan",
    });
  }

  const models = resp.model_remains ?? [];

  const windows: UsageWindow[] = [];
  for (const model of models) {
    for (const period of ["interval", "weekly"] as const) {
      const window = quotaWindow(model, period);
      if (window) windows.push(window);
    }
  }

  if (windows.length === 0)
    return unavailable({ kind: "no_quota", detail: "No active coding plan" });
  return {
    status: "available",
    planLabel: undefined,
    windows,
    balances: [],
    details: [],
  };
}
