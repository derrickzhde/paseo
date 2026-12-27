// These hosts are the authorized usage destinations, independent of the model inference URL.
const glmQuota = "/api/monitor/usage/quota/limit";
const minimaxQuota = "/backend/account/token_plan/remains_percent";
const arkPlan =
  "https://ark.cn-beijing.volcengineapi.com/?Action=GetPersonalPlan&Version=2024-01-01";
const tokenHub = "https://tokenhub.tencentcloudapi.com/";

export const usagePlans = {
  glm: { label: "GLM Coding Plan · 智谱 (CN)", endpoint: "https://open.bigmodel.cn" + glmQuota },
  zai: { label: "GLM Coding Plan · Z.ai", endpoint: "https://api.z.ai" + glmQuota },
  "zai-subscription": {
    label: "Z.ai · Subscription",
    endpoint: "https://api.z.ai/api/biz/subscription/list",
  },
  minimax: { label: "MiniMax M Plan (CN)", endpoint: "https://api.minimax.cn" + minimaxQuota },
  "minimax-global": {
    label: "MiniMax M Plan (Global)",
    endpoint: "https://api.minimax.io" + minimaxQuota,
  },
  kimi: { label: "Kimi Code (CN)", endpoint: "https://api.kimi.com/coding/v1/usages" },
  "kimi-global": { label: "Kimi Code (Global)", endpoint: "https://api.kimi.ai/coding/v1/usages" },
  mimo: {
    label: "Xiaomi MiMo · 小米 Token Plan",
    endpoint: "https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan",
  },
  deepseek: { label: "DeepSeek", endpoint: "https://api.deepseek.com/user/balance" },
  tencent: {
    label: "Tencent · 腾讯云 Token Plan",
    endpoint: tokenHub,
    action: "DescribeTokenPlanPersonalPackage",
  },
  "tencent-hy": {
    label: "Tencent · 腾讯云 Hy Token Plan",
    endpoint: tokenHub,
    action: "DescribeTokenPlanPersonalPackage",
  },
  volcengine: {
    label: "Volcengine · 火山方舟 Coding Plan",
    endpoint: arkPlan,
    action: "GetPersonalPlan",
  },
  "volcengine-agent": {
    label: "Volcengine · 火山方舟 Agent Plan",
    endpoint: arkPlan,
    action: "GetPersonalPlan",
  },
  bailian: {
    label: "Alibaba · 阿里云百炼 Token Plan",
    endpoint: "https://modelstudio.cn-beijing.aliyuncs.com/tokenplan/subscription/stats",
    action: "GetSubscriptionStats",
  },
} as const;
export type UsagePlan = keyof typeof usagePlans;
export const usagePlanIds = Object.keys(usagePlans) as UsagePlan[];

export function isUsagePlan(template: string): template is UsagePlan {
  return Object.hasOwn(usagePlans, template);
}

export function usageCloudAction(template: string): string | undefined {
  if (!isUsagePlan(template)) return undefined;
  const plan = usagePlans[template];
  return "action" in plan ? plan.action : undefined;
}
