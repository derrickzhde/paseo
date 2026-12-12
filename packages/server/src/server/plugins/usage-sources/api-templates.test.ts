import { describe, it, expect } from "vitest";
import { usageSourceEndpoint } from "@getpaseo/protocol/messages";
import { parseUsageResponse } from "./api-templates.js";
describe("API usage templates", () => {
  it("preserves path prefixes, appends the selected route once, and rejects unsafe destinations", () => {
    expect(usageSourceEndpoint("sub2api", "https://example.test/prefix/v1/")).toBe(
      "https://example.test/prefix/v1/usage",
    );
    expect(usageSourceEndpoint("codex", "https://example.test/backend-api/wham/usage")).toBe(
      "https://example.test/backend-api/wham/usage",
    );
    expect(usageSourceEndpoint("openrouter", "https://openrouter.ai/api/v1")).toBe(
      "https://openrouter.ai/api/v1/credits",
    );
    for (const url of [
      "https://user:password@example.test",
      "http://example.test",
      "https://example.test?key=value",
      "https://example.test/#key",
      "file:///local",
    ])
      expect(usageSourceEndpoint("codex", url)).toBeNull();
  });
  it("maps key quota separately from timed Sub2API limits", () => {
    const date = "2026-12-10T00:00:00Z";
    expect(
      parseUsageResponse("sub2api", {
        mode: "quota_limited",
        rate_limits: [
          { window: "5h", limit: 40, used: 10, reset_at: date },
          { window: "7d", limit: 80, used: 72 },
        ],
        quota: { limit: 200, remaining: 125, used: 75, unit: "USD" },
      }),
    ).toMatchObject({
      windows: [
        { id: "five_hour", durationSeconds: 18000, usedPct: 25, remainingPct: 75, resetsAt: date },
        { id: "weekly", durationSeconds: 604800, usedPct: 90 },
      ],
      balances: [{ unit: "usd", limit: 200, remaining: 125, used: 75 }],
    });
  });
  it("never labels a subscription cap as wallet funds", () => {
    expect(
      parseUsageResponse("sub2api", {
        mode: "unrestricted",
        unit: "USD",
        remaining: 1,
        subscription: { weekly_limit_usd: 50, weekly_usage_usd: 10 },
      }),
    ).toMatchObject({ windows: [{ id: "weekly", usedPct: 20 }], balances: [] });
    expect(
      parseUsageResponse("sub2api", { mode: "unrestricted", unit: "USD", balance: 0 }),
    ).toMatchObject({ windows: [], balances: [{ id: "wallet", remaining: 0 }] });
  });
  it("uses reported durations instead of guessing the period from slot order", () => {
    const response = parseUsageResponse("codex", {
      rate_limit: {
        primary_window: { limit_window_seconds: 604800, used_percent: 2 },
        secondary_window: { limit_window_seconds: 18000, used_percent: 3, reset_at: 1800000000 },
      },
      credits: { balance: "12.5" },
    });
    if (response.status !== "available") throw new Error("Expected an available Codex report.");
    expect(response.windows).toMatchObject([
      { id: "weekly", usedPct: 2 },
      { id: "five_hour", usedPct: 3, resetsAt: new Date(1800000000000).toISOString() },
    ]);
    expect(response.balances).toMatchObject([{ unit: "credits", remaining: 12.5 }]);
    expect(() =>
      parseUsageResponse("codex", { rate_limit: { primary_window: { used_percent: 5 } } }),
    ).toThrow();
  });
  it("derives only the selected vm2api URL, including when pasting an endpoint", () => {
    const base = "https://example.test/proxy";
    for (const suffix of ["", "/v1/", "/v1/usage", "/v1/me/quota/"]) {
      expect(usageSourceEndpoint("vm2api", base + suffix)).toBe(base + "/v1/me/quota");
      expect(usageSourceEndpoint("vm2api", base + suffix, "upstream")).toBe(base + "/v1/usage");
    }
    for (const path of ["/api/panel", "/api/panel/vms", "/api%2Fpanel/vms", "/admin/keys"]) {
      expect(usageSourceEndpoint("vm2api", base + path)).toBeNull();
      expect(usageSourceEndpoint("vm2api", base + path, "upstream")).toBeNull();
    }
    expect(usageSourceEndpoint("sub2api", base, "quota")).toBeNull();
    expect(usageSourceEndpoint("vm2api", base + "?platform=claude", "upstream")).toBeNull();
  });

  it("keeps vm2api key overage, window spend and USD allowance separate", () => {
    const date = "2026-12-18T04:00:00Z";
    const report = parseUsageResponse("vm2api", {
      object: "api_key_quota",
      accepting: false,
      key: { name: "private" },
      blocked_by: { message: "private" },
      usd: { limit: 30, used: 21.7, remaining: 8.3 },
      windows: {
        "5h": { used: 5.1, limit: 5, remaining: 0, reset_at: date },
        "1d": { used: 6.2, limit: null, remaining: null },
        "7d": { used: 18.4, limit: 50, remaining: 31.6, reset_at: null },
      },
    });
    expect(report).toMatchObject({
      status: "available",
      windows: [
        {
          id: "five_hour",
          durationSeconds: 18000,
          usedPct: 102,
          remainingPct: 0,
          resetsAt: date,
          tone: "danger",
        },
        { id: "weekly", durationSeconds: 604800, usedPct: 36.8, resetsAt: null },
      ],
      balances: [{ unit: "usd", used: 21.7, limit: 30, remaining: 8.3 }],
      details: [{ value: "$5.10 / $5.00" }, { value: "$18.40 / $50.00" }, { value: "$8.30" }],
    });
    expect(JSON.stringify(report)).not.toContain("private");
  });

  it("distinguishes uncapped spend from a fresh zero-usage window", () => {
    const uncapped = { used: 2, limit: null, remaining: null };
    expect(() =>
      parseUsageResponse("vm2api", {
        object: "api_key_quota",
        usd: { ...uncapped, remaining: 0 },
        windows: { "5h": uncapped, "7d": uncapped },
      }),
    ).toThrow();
    expect(
      parseUsageResponse(
        "vm2api",
        {
          object: "api_key_quota",
          usd: uncapped,
          windows: { "5h": uncapped, "7d": { limit: 50, used: 0, remaining: 50, reset_at: null } },
        },
        "quota",
      ),
    ).toMatchObject({
      windows: [
        { usedPct: null, remainingPct: null },
        { usedPct: 0, remainingPct: 100, resetsAt: null },
      ],
      balances: [{ remaining: null, limit: null, used: 2, tone: "default" }],
      details: [{ value: "$2.00 / uncapped" }, { value: "$0.00 / $50.00" }],
    });
  });

  it("uses upstream percentages verbatim and normalizes both numeric reset formats without exposing gateway fields", () => {
    const report = parseUsageResponse(
      "vm2api",
      {
        unit: "percent_used",
        five_hour: { utilization: 0.5, resets_at: 1_800_000_000, status: "private" },
        seven_day: { utilization: 80, resets_at: "1800100000000" },
        credits: { balance: 10 },
      },
      "upstream",
    );
    expect(report).toMatchObject({
      windows: [
        { id: "five_hour", usedPct: 0.5, resetsAt: new Date(1_800_000_000_000).toISOString() },
        { id: "weekly", usedPct: 80, resetsAt: new Date(1_800_100_000_000).toISOString() },
      ],
      balances: [],
    });
    expect(JSON.stringify(report)).not.toContain("private");
  });

  it("preserves missing upstream data and rejects wrong-mode and malformed payloads", () => {
    const empty = { unit: "percent_used", five_hour: null, seven_day: null };
    const date = "2026-12-18T04:00:00Z";
    expect(parseUsageResponse("vm2api", empty, "upstream")).toMatchObject({
      status: "unavailable",
      problem: { kind: "no_quota" },
    });
    expect(
      parseUsageResponse(
        "vm2api",
        { ...empty, seven_day: { utilization: null, resets_at: date } },
        "upstream",
      ),
    ).toMatchObject({
      windows: [{ id: "weekly", usedPct: null, resetsAt: date }],
      balances: [],
    });
    expect(() => parseUsageResponse("vm2api", empty)).toThrow();
    for (const payload of [
      { object: "api_key_quota" },
      { ...empty, unit: "fraction" },
      { ...empty, five_hour: { utilization: 101 } },
      { ...empty, seven_day: { utilization: 20, resets_at: "private" } },
    ])
      expect(() => parseUsageResponse("vm2api", payload, "upstream")).toThrow();
  });

  it("keeps OpenRouter credit data in USD without inventing windows", () => {
    expect(
      parseUsageResponse("openrouter", { data: { total_credits: 10, total_usage: 4.5 } }),
    ).toMatchObject({
      windows: [],
      balances: [{ unit: "usd", limit: 10, remaining: 5.5, used: 4.5 }],
    });
    for (const template of ["openrouter", "codex", "sub2api"] as const)
      expect(() => parseUsageResponse(template, { data: { balance: 20 } })).toThrow();
  });
});
