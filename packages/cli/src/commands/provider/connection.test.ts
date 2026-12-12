import { beforeEach, describe, expect, it, vi } from "vitest";

const manageProviderConnections = vi.fn();
const close = vi.fn();
const patchDaemonConfig = vi.fn();
vi.mock("../../utils/client.js", () => ({
  connectToDaemon: vi.fn(async () => ({ manageProviderConnections, patchDaemonConfig, close })),
}));
import { Command } from "commander";
import { createProviderCommand } from "./index.js";
import { runConnectionCommand, testConnectionModels } from "./connection.js";

const daemonTarget = { kind: "endpoint" as const, host: "example.test:12345" };
const connection = {
  id: "main",
  label: "Main",
  provider: "claude" as const,
  baseUrl: "https://api.example.test",
  auth: "api-key" as const,
  models: [],
  enabled: true,
  hasApiKey: true,
  revision: "r1",
};

describe("provider connection commands", () => {
  beforeEach(() => {
    manageProviderConnections.mockReset();
    close.mockReset();
    patchDaemonConfig.mockReset();
  });
  it("registers each action on a real Commander command", () => {
    const command = createProviderCommand().commands.find((item) => item.name() === "connection")!;
    expect(command.commands.map((item) => item.name())).toEqual([
      "ls",
      "add",
      "edit",
      "test",
      "rotate-key",
      "enable",
      "disable",
      "remove",
    ]);
  });
  it("returns list rows from the daemon response", async () => {
    manageProviderConnections.mockResolvedValue({ connections: [connection], storage: "keyring" });
    const result = await runConnectionCommand("list", undefined, { daemonTarget }, new Command());
    expect(result).toMatchObject({ type: "list", data: [connection], schema: { idField: "id" } });
    expect(close).toHaveBeenCalledOnce();
  });
  it("uses test model IDs as list rows", async () => {
    manageProviderConnections.mockResolvedValue({
      connections: [connection],
      modelIds: ["m1", "m2"],
      storage: "keyring",
    });
    const result = await testConnectionModels("main", { daemonTarget });
    expect(result).toMatchObject({
      type: "list",
      data: [{ id: "m1" }, { id: "m2" }],
      schema: { idField: "id" },
    });
  });
  it("returns updated connections from the mutation response without refetching", async () => {
    manageProviderConnections
      .mockResolvedValueOnce({ connections: [connection], storage: "keyring" })
      .mockResolvedValueOnce({
        connections: [{ ...connection, label: "Changed" }],
        storage: "keyring",
      });
    const result = await runConnectionCommand(
      "update",
      "main",
      { daemonTarget, label: "Changed" },
      new Command(),
    );
    expect(result.data).toEqual([{ ...connection, label: "Changed" }]);
    expect(manageProviderConnections).toHaveBeenCalledTimes(2);
  });
});
