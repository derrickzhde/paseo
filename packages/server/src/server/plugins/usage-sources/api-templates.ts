import { z } from "zod";
import { isUsagePlan } from "@getpaseo/protocol/usage-plans";
import { parsePlanReport } from "./plan-report.js";
import {
  balanceToneFromRemaining,
  toneFromUsedPct,
  usedPctOf,
  windowFromReportedDuration,
} from "@getpaseo/plugin/server/usage";
import type {
  ProviderUsageBalance,
  ProviderUsageWindow,
  UsageReport,
  UsageSourceTemplate,
  Vm2apiUsageMode,
} from "@getpaseo/protocol/messages";

type Available = Extract<UsageReport, { status: "available" }>;
const seconds = { "5h": 18_000, "1d": 86_400, "7d": 604_800 };
const amount = z.number().finite();
const count = amount.nonnegative();

function window(durationSeconds: number, usedPct: number | null, resetsAt?: string | null) {
  return windowFromReportedDuration({
    durationSeconds,
    unknown: { id: "unknown", label: "Limit", shortLabel: "" },
    summary: true,
    utilizationPct: usedPct,
    resetsAt,
    tone: toneFromUsedPct(usedPct),
  });
}
function available(windows: ProviderUsageWindow[], balances: ProviderUsageBalance[]): Available {
  if (!windows.length && !balances.length) throw new Error("No recognized usage data.");
  if (new Set(windows.map((item) => item.id)).size !== windows.length)
    throw new Error("Duplicate window.");
  return { status: "available", windows, balances };
}

function balance(
  id: string,
  label: string,
  unit: "usd" | "credits",
  remaining: number | null,
  limit?: number | null,
  used?: number,
): ProviderUsageBalance {
  const pct = usedPctOf(used, limit);
  return {
    id,
    label,
    unit,
    remaining,
    limit,
    used,
    tone: pct == null ? balanceToneFromRemaining(remaining) : toneFromUsedPct(pct),
  };
}

// Sub2API GatewayHandler.Usage returns separate key-quota, wallet and subscription shapes.
// The subscription's top-level remaining is the minimum of several caps, never wallet credit.
const sub2api = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("quota_limited"),
    quota: z
      .object({ unit: z.literal("USD"), used: count, remaining: amount, limit: count })
      .optional(),
    rate_limits: z
      .array(
        z.object({
          window: z.enum(["5h", "1d", "7d"]),
          used: count,
          limit: amount.positive(),
          reset_at: z.string().datetime({ offset: true }).nullish(),
        }),
      )
      .optional(),
  }),
  z.object({
    mode: z.literal("unrestricted"),
    unit: z.literal("USD"),
    balance: amount.optional(),
    subscription: z
      .object({ weekly_usage_usd: count, weekly_limit_usd: count.nullish() })
      .optional(),
  }),
]);

function sub2apiReport(body: unknown) {
  const data = sub2api.parse(body);
  const windows: ProviderUsageWindow[] = [];
  const balances: ProviderUsageBalance[] = [];
  if (data.mode === "quota_limited") {
    for (const rate of data.rate_limits ?? [])
      windows.push(window(seconds[rate.window], (100 * rate.used) / rate.limit, rate.reset_at));
    const quota = data.quota;
    if (quota)
      balances.push(balance("quota", "Key quota", "usd", quota.remaining, quota.limit, quota.used));
  } else {
    const sub = data.subscription;
    if (sub?.weekly_limit_usd)
      windows.push(window(seconds["7d"], (100 * sub.weekly_usage_usd) / sub.weekly_limit_usd));
    if (data.balance !== undefined)
      balances.push(balance("wallet", "Balance", "usd", data.balance));
  }
  return available(windows, balances);
}

// Mirror the built-in Codex source. The primary and secondary slots do not imply a duration.
const codexWindow = z
  .object({
    used_percent: count,
    limit_window_seconds: amount.int().positive().nullish(),
    reset_at: amount.int().nullish(),
  })
  .nullish();
const codex = z.object({
  rate_limit: z.object({ primary_window: codexWindow, secondary_window: codexWindow }).nullish(),
  credits: z
    .object({ balance: z.union([amount, z.string().regex(/^-?\d+(?:\.\d+)?$/)]).nullish() })
    .nullish(),
});
function codexReport(body: unknown) {
  const data = codex.parse(body);
  const windows: ProviderUsageWindow[] = [];
  const balances: ProviderUsageBalance[] = [];
  for (const entry of [data.rate_limit?.primary_window, data.rate_limit?.secondary_window]) {
    if (!entry?.limit_window_seconds) continue;
    windows.push(
      window(
        entry.limit_window_seconds,
        entry.used_percent,
        entry.reset_at == null ? null : new Date(entry.reset_at * 1000).toISOString(),
      ),
    );
  }
  if (data.credits?.balance != null)
    balances.push(
      balance("credits", "Credits", "credits", amount.parse(Number(data.credits.balance))),
    );
  return available(windows, balances);
}

// vm2api's total key allowance is independent of its rolling spending limits.
const spend = z
  .object({
    limit: amount.positive().nullable(),
    used: count,
    remaining: count.nullable(),
  })
  .refine(({ limit, remaining }) => (limit === null) === (remaining === null));
const spendWindow = spend.safeExtend({ reset_at: z.iso.datetime({ offset: true }).nullish() });
const vm2apiQuota = z.object({
  object: z.literal("api_key_quota"),
  usd: spend,
  windows: z.object({ "5h": spendWindow, "7d": spendWindow }),
});
const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
});

function vm2apiQuotaReport(body: unknown): Available {
  const { usd, windows } = vm2apiQuota.parse(body);
  const periods = ["5h", "7d"] as const;
  const report = available(
    periods.map((period) => {
      const { used, limit, reset_at } = windows[period];
      return window(seconds[period], usedPctOf(used, limit), reset_at);
    }),
    [
      balance(
        "quota",
        usd.limit == null ? "Key spend (uncapped)" : "Key allowance",
        "usd",
        usd.remaining,
        usd.limit,
        usd.used,
      ),
    ],
  );
  // The standard meters show percentages and used/limit. Keep the dollar caps and amount left visible too.
  report.details = periods.map((period) => {
    const { used, limit } = windows[period];
    return {
      id: `spend_${period}`,
      label: period === "5h" ? "5-hour spend" : "Weekly spend",
      value: `${dollars.format(used)} / ${limit === null ? "uncapped" : dollars.format(limit)}`,
    };
  });
  if (usd.remaining !== null) {
    report.details.push({
      id: "allowance_left",
      label: "Allowance left",
      value: dollars.format(usd.remaining),
    });
  }
  return report;
}

// Upstream percentages are already in 0–100 units. vm2api forwards ISO dates or Unix seconds/ms.
const resetTime = z.union([
  z.iso.datetime({ offset: true }),
  z.union([amount, z.string().regex(/^\d+(?:\.\d+)?$/)]).transform((value) => {
    const timestamp = amount.positive().parse(Number(value));
    return new Date(timestamp < 10_000_000_000 ? timestamp * 1000 : timestamp).toISOString();
  }),
]);
const upstreamWindow = z
  .object({
    utilization: count.max(100).nullable(),
    resets_at: resetTime.nullish(),
  })
  .nullable();
const vm2apiUpstream = z.object({
  unit: z.literal("percent_used"),
  five_hour: upstreamWindow,
  seven_day: upstreamWindow,
});

function vm2apiUpstreamReport(body: unknown): UsageReport {
  const data = vm2apiUpstream.parse(body);
  const windows: ProviderUsageWindow[] = [];
  for (const [period, entry] of [
    ["5h", data.five_hour],
    ["7d", data.seven_day],
  ] as const) {
    if (entry && (entry.utilization !== null || entry.resets_at != null)) {
      windows.push(window(seconds[period], entry.utilization, entry.resets_at));
    }
  }
  if (!windows.length)
    return {
      status: "unavailable",
      problem: { kind: "no_quota", detail: "vm2api reported no upstream usage windows." },
    };
  return available(windows, []);
}

const openRouter = z.object({ data: z.object({ total_credits: count, total_usage: count }) });
export function parseUsageResponse(
  template: UsageSourceTemplate,
  body: unknown,
  vm2apiMode?: Vm2apiUsageMode,
): UsageReport {
  if (isUsagePlan(template)) return parsePlanReport(template, body);
  switch (template) {
    case "vm2api":
      return vm2apiMode === "upstream" ? vm2apiUpstreamReport(body) : vm2apiQuotaReport(body);
    case "sub2api":
      return sub2apiReport(body);
    case "codex":
      return codexReport(body);
    case "openrouter": {
      const { total_credits: total, total_usage: used } = openRouter.parse(body).data;
      return available([], [balance("credits", "Credits", "usd", total - used, total, used)]);
    }
  }
}
