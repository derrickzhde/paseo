import { describe, expect, it, test } from "vitest";
import {
  balanceToneFromRemaining,
  isWrapperLaunch,
  parseKimiUsage,
  parseMiniMaxUsage,
  toneFromUsedPct,
  UsageScopeSchema,
  usedPctOf,
  windowFromUsedPct,
  windowFromReportedDuration,
} from "./usage.js";

test("a session scope reaches a source with the provider instance it belongs to", () => {
  const scope = {
    kind: "session",
    provider: "codex",
    env: {},
    instance: { id: "codex-work", label: "Codex (Work)", dir: "/homes/codex-work" },
  };

  expect(UsageScopeSchema.parse(scope)).toEqual(scope);
});

test("shared usage tones preserve the app threshold contract", () => {
  expect([null, 69.9, 70, 90, 90.1].map(toneFromUsedPct)).toEqual([
    "default",
    "ok",
    "warning",
    "warning",
    "danger",
  ]);
  expect([null, 0, 0.01].map(balanceToneFromRemaining)).toEqual(["default", "danger", "ok"]);
});

test("shared windows retain percentage and reset time", () => {
  expect(windowFromUsedPct({ id: "a", label: "A", utilizationPct: 30 })).toEqual({
    id: "a",
    label: "A",
    usedPct: 30,
    remainingPct: 70,
    resetsAt: null,
  });
  expect(windowFromUsedPct({ id: "b", label: "B", utilizationPct: null })).toEqual({
    id: "b",
    label: "B",
    usedPct: null,
    remainingPct: null,
    resetsAt: null,
  });
  expect(usedPctOf(25, 100)).toBe(25);
  expect(usedPctOf(25, 0)).toBeNull();
});

describe("toneFromUsedPct", () => {
  // Thresholds must match deriveTone in the app's provider-usage/tone.ts, which is what
  // the client applies when a window arrives without a tone.
  it.each([
    [0, "ok"],
    [69.9, "ok"],
    [70, "warning"],
    [90, "warning"],
    [90.1, "danger"],
    [100, "danger"],
    [150, "danger"],
  ])("%s%% used is %s", (usedPct, expected) => {
    expect(toneFromUsedPct(usedPct)).toBe(expected);
  });

  it("is neutral when the percentage is unknown", () => {
    expect(toneFromUsedPct(null)).toBe("default");
    expect(toneFromUsedPct(undefined)).toBe("default");
  });
});

describe("usedPctOf", () => {
  it("computes a percentage of the limit", () => {
    expect(usedPctOf(15.79, 42.5)).toBeCloseTo(37.15, 2);
  });

  it("is unknown when either side is missing", () => {
    expect(usedPctOf(null, 100)).toBeNull();
    expect(usedPctOf(50, null)).toBeNull();
  });

  // A zero limit would divide to Infinity and render as a full red bar.
  it("is unknown when the limit is zero or negative", () => {
    expect(usedPctOf(50, 0)).toBeNull();
    expect(usedPctOf(50, -1)).toBeNull();
  });
});

describe("balanceToneFromRemaining", () => {
  // Kept for balances with no limit, where no percentage can be computed. It only
  // escalates at exhaustion, which is why anything with a limit should use
  // toneFromUsedPct instead.
  it("stays ok until nothing is left", () => {
    expect(balanceToneFromRemaining(0.01)).toBe("ok");
    expect(balanceToneFromRemaining(0)).toBe("danger");
    expect(balanceToneFromRemaining(null)).toBe("default");
  });
});

test.each([
  [18000, "five_hour", "5-hour", "5h"],
  [604800, "weekly", "Weekly", "wk"],
  [7200, "7200s", "2-hour", "2h"],
  [86400, "86400s", "1-day", "1d"],
  [90, "90s", "90-second", "90s"],
  [null, "primary", "Primary limit", ""],
])(
  "duration %s owns the window's identity and both names",
  (durationSeconds, id, label, shortLabel) => {
    const window = windowFromReportedDuration({
      durationSeconds: durationSeconds as number | null,
      unknown: { id: "primary", label: "Primary limit", shortLabel: "" },
      utilizationPct: 11,
    });
    expect(window).toMatchObject({ id, label, shortLabel, usedPct: 11 });
    expect(window.durationSeconds).toBe(durationSeconds ?? undefined);
  },
);

describe("parseKimiUsage", () => {
  it("keeps legacy coding usage window ids and labels", () => {
    expect(
      parseKimiUsage({
        usage: {
          limit: "100",
          remaining: "74",
          resetTime: "2026-02-11T17:32:50Z",
        },
      }),
    ).toMatchObject({
      status: "available",
      windows: [
        {
          id: "coding_usage",
          label: "Usage limit",
          usedPct: 26,
          remainingPct: 74,
          resetsAt: "2026-02-11T17:32:50Z",
        },
      ],
    });
  });

  it("parses usages.limit_5h and limit_7d ratios as percents", () => {
    expect(
      parseKimiUsage({
        usages: {
          limit_5h: { used_ratio: 0.08, reset_time: "2026-02-11T17:32:50Z" },
          limit_7d: { usedRatio: 0.19, resetTime: "2026-02-18T00:00:00Z" },
        },
      }),
    ).toMatchObject({
      status: "available",
      windows: [
        {
          id: "limit_5h",
          label: "5-hour limit",
          usedPct: 8,
          remainingPct: 92,
          resetsAt: "2026-02-11T17:32:50Z",
        },
        {
          id: "limit_7d",
          label: "7-day limit",
          usedPct: 19,
          remainingPct: 81,
          resetsAt: "2026-02-18T00:00:00Z",
        },
      ],
    });
  });

  it("parses camelCase limit5h and limit7d", () => {
    expect(
      parseKimiUsage({
        limit5h: { usedRatio: 0.5, resetTime: "2026-03-01T00:00:00Z" },
        limit7d: { used_ratio: 0.25, reset_time: "2026-03-08T00:00:00Z" },
      }),
    ).toMatchObject({
      status: "available",
      windows: [
        { id: "limit_5h", usedPct: 50, resetsAt: "2026-03-01T00:00:00Z" },
        { id: "limit_7d", usedPct: 25, resetsAt: "2026-03-08T00:00:00Z" },
      ],
    });
  });

  it("uses monthly quotas only when reported, skipping invalid ratios", () => {
    expect(
      parseKimiUsage({
        usages: {
          month_total: { used_ratio: 0.125 },
          limit_7d: { used_ratio: "" },
          limit_5h: { usedRatio: 10 },
        },
      }),
    ).toMatchObject({ windows: [{ id: "month_total", usedPct: 12.5 }] });
  });
  it("does not return a successful empty report for an unrecognized payload", () => {
    expect(parseKimiUsage({ unexpected: true })).toEqual({
      status: "error",
      error: "Unrecognized Kimi usage response",
    });
  });
});

describe("parseMiniMaxUsage", () => {
  it("keeps legacy remaining-percent windows", () => {
    expect(
      parseMiniMaxUsage({
        model_remains: [
          {
            model_name: "MiniMax-M2.7",
            end_time: Date.parse("2026-06-19T05:00:00.000Z"),
            weekly_end_time: Date.parse("2026-06-26T00:00:00.000Z"),
            current_interval_remaining_percent: 75,
            current_weekly_remaining_percent: 76,
          },
        ],
      }),
    ).toMatchObject({
      status: "available",
      windows: [
        {
          id: "interval_MiniMax-M2.7",
          label: "MiniMax-M2.7 · Interval",
          usedPct: 25,
          resetsAt: "2026-06-19T05:00:00.000Z",
        },
        {
          id: "weekly_MiniMax-M2.7",
          label: "MiniMax-M2.7 · Weekly",
          usedPct: 24,
          resetsAt: "2026-06-26T00:00:00.000Z",
        },
      ],
    });
  });

  it("parses M Plan used-percent strings and unix millisecond resets", () => {
    expect(
      parseMiniMaxUsage({
        model_remains: [
          {
            model_name: "MiniMax-M2",
            current_interval_used_percent: "8%",
            current_weekly_used_percent: "19%",
            current_interval_status: 1,
            current_weekly_status: 1,
            end_time: Date.parse("2026-06-19T05:00:00.000Z"),
            weekly_end_time: Date.parse("2026-06-26T00:00:00.000Z"),
          },
        ],
      }),
    ).toMatchObject({
      status: "available",
      windows: [
        {
          id: "interval_MiniMax-M2",
          usedPct: 8,
          remainingPct: 92,
          resetsAt: "2026-06-19T05:00:00.000Z",
          tone: "ok",
        },
        {
          id: "weekly_MiniMax-M2",
          usedPct: 19,
          remainingPct: 81,
          resetsAt: "2026-06-26T00:00:00.000Z",
          tone: "ok",
        },
      ],
    });
  });

  it("omits a bogus percent on unlimited windows and allows a missing interval", () => {
    expect(
      parseMiniMaxUsage({
        model_remains: [
          {
            model_name: "MiniMax-M2",
            current_weekly_status: 3,
            current_weekly_remaining_percent: 0,
            current_weekly_used_percent: "100%",
            weekly_end_time: Date.parse("2026-06-26T00:00:00.000Z"),
          },
        ],
      }),
    ).toMatchObject({
      status: "available",
      windows: [
        {
          id: "weekly_MiniMax-M2",
          usedPct: null,
          remainingPct: null,
          resetsAt: "2026-06-26T00:00:00.000Z",
          tone: "default",
        },
      ],
    });
  });

  it("keeps no-quota semantics for an empty token plan", () => {
    expect(parseMiniMaxUsage({ model_remains: null })).toEqual({
      status: "unavailable",
      problem: { kind: "no_quota", detail: "No active coding plan" },
    });
  });
});

describe("isWrapperLaunch", () => {
  const isolatingFlags = ["--settings", "--bare", "-c", "-p"];

  it("returns false for missing or empty launches and for the stock binary with harmless flags", () => {
    expect(isWrapperLaunch({ launch: undefined, expectedBinary: "claude", isolatingFlags })).toBe(
      false,
    );
    expect(
      isWrapperLaunch({
        launch: { command: "   ", args: [] },
        expectedBinary: "claude",
        isolatingFlags,
      }),
    ).toBe(false);
    expect(
      isWrapperLaunch({
        launch: { command: "claude", args: ["--chrome"] },
        expectedBinary: "claude",
        isolatingFlags,
      }),
    ).toBe(false);
    expect(
      isWrapperLaunch({
        launch: {
          command: "C:\\Users\\alice\\.local\\bin\\claude.exe",
          args: ["--chrome", "-C", "dir"],
        },
        expectedBinary: "claude",
        isolatingFlags,
      }),
    ).toBe(false);
    expect(
      isWrapperLaunch({
        launch: {
          command: "/opt/claude-nightly/claude",
          args: ["--settings-extra", "--", "--bare"],
        },
        expectedBinary: "claude",
        isolatingFlags,
      }),
    ).toBe(false);
  });

  it("returns true for renamed binaries and isolating long or short flags before --", () => {
    expect(
      isWrapperLaunch({
        launch: { command: "/opt/homebrew/bin/teamclaude", args: [] },
        expectedBinary: "claude",
      }),
    ).toBe(true);
    expect(
      isWrapperLaunch({
        launch: { command: "claude-proxy-wrapper.cmd", args: [] },
        expectedBinary: "claude",
        isolatingFlags,
      }),
    ).toBe(true);
    expect(
      isWrapperLaunch({
        launch: { command: "claude", args: ["--settings", "/tmp/alt.json"] },
        expectedBinary: "claude",
        isolatingFlags,
      }),
    ).toBe(true);
    expect(
      isWrapperLaunch({
        launch: { command: "claude", args: ["--settings=/tmp/alt.json"] },
        expectedBinary: "claude",
        isolatingFlags,
      }),
    ).toBe(true);
    expect(
      isWrapperLaunch({
        launch: { command: "claude", args: ["--chrome", "--bare"] },
        expectedBinary: "claude",
        isolatingFlags,
      }),
    ).toBe(true);
    expect(
      isWrapperLaunch({
        launch: { command: "codex", args: ["-c", "model_provider=azure"] },
        expectedBinary: "codex",
        isolatingFlags,
      }),
    ).toBe(true);
    expect(
      isWrapperLaunch({
        launch: { command: "codex", args: ["-cmodel_provider=azure"] },
        expectedBinary: "codex",
        isolatingFlags,
      }),
    ).toBe(true);
    expect(
      isWrapperLaunch({
        launch: { command: "codex", args: ["-pwork"] },
        expectedBinary: "codex",
        isolatingFlags,
      }),
    ).toBe(true);
  });
});
