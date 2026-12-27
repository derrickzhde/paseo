import { z } from "zod";
import {
  balanceToneFromRemaining,
  parseKimiUsage,
  parseMiniMaxUsage,
  toneFromUsedPct,
  windowFromUsedPct,
} from "@getpaseo/plugin/server/usage";
import type { UsageReport, ProviderUsageWindow } from "@getpaseo/protocol/messages";
import type { UsagePlan } from "@getpaseo/protocol/usage-plans";

const number = z
  .union([z.number(), z.string().regex(/^-?\d+(?:\.\d+)?$/)])
  .transform(Number)
  .pipe(z.number().finite());
const count = number.pipe(z.number().nonnegative());
const timestamp = z
  .number()
  .int()
  .positive()
  .transform((ms) => new Date(ms).toISOString());
const instant = z.iso.datetime({ offset: true });
const glm = z.object({
  success: z.literal(true).optional(),
  code: z.union([z.literal(200), z.literal(0)]).optional(),
  data: z.object({
    level: z.string().optional(),
    limits: z.array(
      z.object({
        type: z.string(),
        unit: z.number(),
        number: z.number().optional(),
        percentage: count.pipe(z.number().max(100)),
        nextResetTime: timestamp.nullish(),
      }),
    ),
  }),
});
function glmPeriod({ type, unit, number: length }: z.infer<typeof glm>["data"]["limits"][number]) {
  if (type === "TOKENS_LIMIT" && unit === 3 && length === 5)
    return { id: "five_hour", label: "5 hours", shortLabel: "5h", durationSeconds: 18000 };
  if (type === "TOKENS_LIMIT" && unit === 6)
    return { id: "weekly", label: "Weekly", shortLabel: "wk", durationSeconds: 604800 };
  if (type === "TIME_LIMIT" && unit === 5 && length === 1)
    return { id: "mcp_monthly", label: "MCP · Monthly", shortLabel: "MCP" };
  return null;
}
function glmReport(body: unknown): UsageReport {
  const { limits, level } = glm.parse(body).data;
  const windows: ProviderUsageWindow[] = [];
  for (const limit of limits) {
    const { percentage, nextResetTime } = limit;
    const period = glmPeriod(limit);
    if (period)
      windows.push(
        windowFromUsedPct({
          ...period,
          summary: period.id !== "mcp_monthly",
          utilizationPct: percentage,
          resetsAt: nextResetTime,
          tone: toneFromUsedPct(percentage),
        }),
      );
  }
  const tier = level?.replace(/^GLM[_ -]?CODING[_ -]?/i, "");
  return {
    status: "available",
    planLabel: tier && /^(lite|pro|max|ultra)$/i.test(tier) ? tier : undefined,
    windows,
  };
}

const subscription = z.object({
  data: z
    .array(
      z.object({
        productName: z
          .string()
          .regex(/^GLM Coding (Lite|Pro|Max|Ultra)$/i)
          .optional(),
        status: z.enum(["VALID", "EXPIRED", "INVALID", "ACTIVE", "INACTIVE"]).optional(),
        valid: z
          .string()
          .regex(/^[\d :T.+Z-]{10,64}$/)
          .optional(),
      }),
    )
    .min(1),
});
const mimo = z.object({
  object: z.literal("token_plan"),
  plan_code: z.string().regex(/^[a-z0-9_-]{1,32}$/i),
  period: z.object({ end_at: z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/) }),
  quota: z.object({ total_credits: count, used_credits: count, remaining_credits: count }),
  auto_renew: z.boolean().optional(),
});
const deepseek = z.object({
  balance_infos: z
    .array(z.object({ currency: z.enum(["CNY", "USD"]), total_balance: number }))
    .min(1),
});
const tencent = z.object({
  Response: z.object({
    PackageStatus: z.enum([
      "active",
      "processing",
      "failed",
      "isolated",
      "destroyed",
      "used_up",
      "stopped",
      "unpurchased",
    ]),
    TotalCredits: count.nullish(),
    TotalUsed: count.nullish(),
    ExpireTime: z
      .union([instant, z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/), z.literal("")])
      .nullish(),
    AutoRenewFlag: z.union([z.literal(0), z.literal(1)]).nullish(),
  }),
});
const ark = z.object({
  Result: z.object({
    PlanType: z.enum(["Small", "Medium", "Large", "Max", "Lite", "Pro"]),
    Status: z.enum(["Running", "Expired"]),
    EndTime: instant,
    AutoRenew: z.boolean().optional(),
  }),
});
const bailian = z.object({
  Success: z.literal(true),
  Data: z.object({
    SubscriptionEndTime: timestamp,
    Items: z.array(
      z.object({
        SeatType: z.enum(["standard", "pro", "max"]),
        SeatCredits: count,
        SeatRemainingCredits: count,
        SeatRefreshTime: timestamp.optional(),
      }),
    ),
  }),
});
function details(status?: string, expiry?: string | null, renew?: boolean) {
  return [
    ...(status ? [{ id: "plan_status", label: "Status", value: status }] : []),
    ...(expiry ? [{ id: "plan_expiry", label: "Expires", value: expiry }] : []),
    ...(renew !== undefined
      ? [{ id: "plan_renew", label: "Auto-renew", value: renew ? "On" : "Off" }]
      : []),
  ];
}

function readPlan(template: UsagePlan, body: unknown): UsageReport {
  switch (template) {
    case "glm":
    case "zai":
      return glmReport(body);
    case "zai-subscription": {
      const { data } = subscription.parse(body);
      const sub = data.find((s) => s.status === "VALID" || s.status === "ACTIVE") ?? data[0]!;
      return {
        status: "available",
        windows: [],
        planLabel: sub.productName,
        details: [
          ...details(sub.status),
          ...(sub.valid ? [{ id: "plan_valid", label: "Validity", value: sub.valid }] : []),
        ],
      };
    }
    case "kimi":
    case "kimi-global":
      return parseKimiUsage(body);
    case "minimax":
    case "minimax-global":
      return parseMiniMaxUsage(body);
    case "mimo": {
      const { plan_code, period, quota, auto_renew } = mimo.parse(body);
      const resetsAt = instant.parse(period.end_at.replace(" ", "T") + "Z");
      return {
        status: "available",
        planLabel: plan_code,
        windows: [],
        details: details(undefined, undefined, auto_renew),
        balances: [
          {
            id: "credits",
            label: "Credits",
            unit: "credits",
            used: quota.used_credits,
            remaining: quota.remaining_credits,
            limit: quota.total_credits,
            resetsAt,
          },
        ],
      };
    }
    case "deepseek":
      return {
        status: "available",
        windows: [],
        balances: deepseek.parse(body).balance_infos.map(({ currency, total_balance }) => ({
          id: currency,
          label: "Balance · " + currency,
          unit: currency === "CNY" ? "cny" : "usd",
          remaining: total_balance,
          tone: balanceToneFromRemaining(total_balance),
        })),
      };
    case "tencent":
    case "tencent-hy": {
      const { PackageStatus, TotalCredits, TotalUsed, ExpireTime, AutoRenewFlag } =
        tencent.parse(body).Response;
      return {
        status: "available",
        windows: [],
        details: details(
          PackageStatus,
          ExpireTime,
          AutoRenewFlag == null ? undefined : AutoRenewFlag === 1,
        ),
        balances:
          TotalCredits != null && TotalUsed != null
            ? [
                {
                  id: "credits",
                  label: "Credits",
                  unit: "credits",
                  used: TotalUsed,
                  limit: TotalCredits,
                  remaining: Math.max(0, TotalCredits - TotalUsed),
                },
              ]
            : [],
      };
    }
    case "volcengine":
    case "volcengine-agent": {
      const { PlanType, Status, EndTime, AutoRenew } = ark.parse(body).Result;
      return {
        status: "available",
        planLabel: PlanType,
        windows: [],
        details: details(Status, EndTime, AutoRenew),
      };
    }
    case "bailian": {
      const { Items, SubscriptionEndTime } = bailian.parse(body).Data;
      return {
        status: "available",
        windows: [],
        details: details(undefined, SubscriptionEndTime),
        balances: Items.map(({ SeatType, SeatCredits, SeatRemainingCredits, SeatRefreshTime }) => ({
          id: SeatType,
          label: SeatType + " · Credits",
          unit: "credits",
          used: Math.max(0, SeatCredits - SeatRemainingCredits),
          limit: SeatCredits,
          remaining: SeatRemainingCredits,
          resetsAt: SeatRefreshTime,
        })),
      };
    }
  }
}

export function parsePlanReport(template: UsagePlan, body: unknown): UsageReport {
  const report = readPlan(template, body);
  if (
    report.status !== "available" ||
    (!report.windows.length &&
      !report.balances?.length &&
      !report.details?.length &&
      !report.planLabel)
  )
    throw new Error("Missing plan data");
  for (const rows of [report.windows, report.balances ?? []]) {
    if (new Set(rows.map((row) => row.id)).size !== rows.length) throw new Error("Duplicate quota");
  }
  return report;
}
