import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addSendOptions, buildNoWaitResult, runSendCommand } from "./send.js";

const agentId = "11111111-1111-4111-8111-111111111111";

describe("send --connection", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("rejects actions that could interrupt a running native session", async () => {
    vi.stubEnv("PASEO_AGENT_ID", undefined);
    const command = addSendOptions(new Command()).parse(
      ["agent", "continue", "--connection", "work", "--behavior", "interrupt"],
      { from: "user" },
    );
    await expect(
      runSendCommand(agentId, "continue", command.opts(), command),
    ).rejects.toMatchObject({ code: "INVALID_SWITCH_BEHAVIOR" });
  });
  it("does not present another agent's message as a user switch", async () => {
    vi.stubEnv("PASEO_AGENT_ID", "sender");
    const command = addSendOptions(new Command()).parse(
      ["agent", "continue", "--connection", "work"],
      { from: "user" },
    );
    await expect(
      runSendCommand(agentId, "continue", command.opts(), command),
    ).rejects.toMatchObject({ code: "AGENT_CONNECTION_SWITCH" });
  });
});

describe("runSendCommand prompt sources", () => {
  const daemonTarget = { kind: "endpoint" as const, host: "example.test:12345" };

  it.each([
    { prompt: "hello", options: { prompt: "again" } },
    { prompt: "hello", options: { promptFile: "prompt.txt" } },
    { prompt: undefined, options: { prompt: "hello", promptFile: "prompt.txt" } },
  ])("rejects more than one: $prompt $options", async ({ prompt, options }) => {
    await expect(
      runSendCommand(agentId, prompt, { ...options, daemonTarget }, new Command()),
    ).rejects.toMatchObject({ code: "CONFLICTING_PROMPT_INPUT" });
  });
});

describe("buildNoWaitResult", () => {
  it("reports the behavior the host applied to an agent's message", () => {
    expect(
      buildNoWaitResult(agentId, {
        deliveryStatus: "queued",
        activeTurnBehavior: "steer",
        guidance: "The agent is idle, so your message starts a turn now.",
      }),
    ).toEqual({
      agentId,
      status: "queued",
      activeTurnBehavior: "steer",
      message: "The agent is idle, so your message starts a turn now.",
    });
  });

  it("reports dispatched disposition and post-attempt guidance when not queued", () => {
    expect(
      buildNoWaitResult(agentId, {
        disposition: "steered",
        activeTurnBehavior: "steer",
        guidance:
          "Steered the running turn. The agent reads your message at its next step and keeps working.",
      }),
    ).toEqual({
      agentId,
      status: "sent",
      disposition: "steered",
      activeTurnBehavior: "steer",
      message:
        "Steered the running turn. The agent reads your message at its next step and keeps working.",
    });
  });

  it("leaves the behavior out when the host does not report one", () => {
    expect(buildNoWaitResult(agentId, {})).toEqual({
      agentId,
      status: "sent",
      message: "Message sent, not waiting for completion",
    });
  });
});
