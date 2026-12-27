import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  manage: vi.fn(),
  vm2apiUsage: true,
  planUsageSources: true,
  usageConnectionLinks: true,
  close: vi.fn(async () => {}),
  read: vi.fn(() => "secret-test-key\n"),
}));
vi.mock("../../utils/client.js", () => ({
  connectToDaemon: vi.fn(async () => ({
    getLastServerInfoMessage: () => ({
      features: {
        managedUsageSources: true,
        vm2apiUsage: mocks.vm2apiUsage,
        planUsageSources: mocks.planUsageSources,
        usageConnectionLinks: mocks.usageConnectionLinks,
      },
    }),
    manageUsageSources: mocks.manage,
    close: mocks.close,
  })),
}));
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  readFileSync: mocks.read,
}));
import { Command } from "commander";
import { addUsageSourceCommand, runUsageSource } from "./source.js";

const daemonTarget = { kind: "endpoint" as const, host: "example.test" };
const source = {
  id: "src1",
  label: "Main",
  template: "sub2api" as const,
  endpoint: "https://api.example.test/v1/usage",
};
describe("usage source CLI", () => {
  beforeEach(() => {
    mocks.manage.mockReset();
    mocks.vm2apiUsage = true;
    mocks.planUsageSources = true;
    mocks.usageConnectionLinks = true;
    mocks.close.mockReset();
    mocks.read.mockClear();
  });
  it("registers list, add and remove on Commander", () => {
    const usage = new Command("usage");
    addUsageSourceCommand(usage);
    expect(usage.commands[0]!.commands.map((item) => item.name())).toEqual([
      "ls",
      "add",
      "remove",
      "link",
      "unlink",
    ]);
  });
  it("adds and returns daemon rows without exposing the key", async () => {
    mocks.manage.mockResolvedValue({ sources: [source], storage: "keyring" });
    const result = await runUsageSource("add", undefined, {
      daemonTarget,
      template: "sub2api",
      baseUrl: "https://api.example.test",
      authorizeUrl: source.endpoint,
      keyStdin: true,
    });
    expect(result.data).toEqual([source]);
    expect(mocks.manage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "add", apiKey: "secret-test-key" }),
    );
    expect(JSON.stringify(result)).not.toContain("secret-test-key");
  });
  it("gates cloud sources before reading keys and sends the ID and secret separately", async () => {
    const options = {
      daemonTarget,
      template: "tencent",
      authorizeUrl: "https://tokenhub.tencentcloudapi.com/",
      keyStdin: true,
    } as const;
    mocks.planUsageSources = false;
    await expect(runUsageSource("add", undefined, options)).rejects.toThrow(/Update/);
    expect(mocks.read).not.toHaveBeenCalled();
    mocks.planUsageSources = true;
    mocks.read.mockReturnValueOnce("test-id\ntest-secret\n");
    mocks.manage.mockResolvedValue({ sources: [] });
    await runUsageSource("add", undefined, options);
    expect(mocks.manage).toHaveBeenCalledWith(
      expect.objectContaining({
        accessKeyId: "test-id",
        apiKey: "test-secret",
        baseUrl: options.authorizeUrl,
      }),
    );
  });
  it("fails authorization before reading stdin", async () => {
    await expect(
      runUsageSource("add", undefined, {
        daemonTarget,
        template: "sub2api",
        baseUrl: "https://api.example.test",
        keyStdin: true,
      }),
    ).rejects.toThrow(source.endpoint);
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it.each([
    [undefined, "/v1/me/quota"],
    ["upstream", "/v1/usage"],
  ] as const)("authorizes the vm2api %s endpoint only", async (mode, suffix) => {
    const baseUrl = "https://api.example.test";
    const authorizedUrl = baseUrl + suffix;
    mocks.manage.mockResolvedValue({ sources: [], storage: "keyring" });
    await runUsageSource("add", undefined, {
      daemonTarget,
      template: "vm2api",
      baseUrl,
      authorizeUrl: authorizedUrl,
      mode,
      keyStdin: true,
    });
    expect(mocks.manage).toHaveBeenCalledWith(
      expect.objectContaining({
        template: "vm2api",
        vm2apiMode: mode ?? "quota",
        authorizedUrl,
      }),
    );
  });

  it("rejects unavailable or mismatched modes and stale consent before reading stdin", async () => {
    const options = {
      daemonTarget,
      template: "vm2api",
      baseUrl: "https://api.example.test",
      authorizeUrl: source.endpoint,
      keyStdin: true,
    } as const;
    await expect(runUsageSource("add", undefined, options)).rejects.toThrow("/v1/me/quota");
    await expect(
      runUsageSource("add", undefined, { ...options, template: "sub2api", mode: "upstream" }),
    ).rejects.toThrow("--mode");
    mocks.vm2apiUsage = false;
    await expect(
      runUsageSource("add", undefined, { ...options, mode: "upstream" }),
    ).rejects.toThrow(/Update .*vm2api/);
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.manage).not.toHaveBeenCalled();
  });

  it("removes and returns response rows", async () => {
    mocks.manage.mockResolvedValue({ sources: [], storage: "keyring" });
    const result = await runUsageSource("remove", "src1", { daemonTarget, yes: true });
    expect(mocks.manage).toHaveBeenCalledWith({ kind: "remove", id: "src1" });
    expect(result.data).toEqual([]);
  });
  it.each([
    ["link", "src1"],
    ["unlink", null],
  ] as const)(
    "%ss a source for a connection and preserves row arrays",
    async (action, sourceId) => {
      mocks.manage.mockResolvedValue({
        sources: [{ ...source, connectionIds: ["conn1"] }],
        storage: "keyring",
      });
      const result = await runUsageSource(action, undefined, {
        daemonTarget,
        connectionId: "conn1",
        sourceId: sourceId ?? undefined,
      });
      expect(mocks.manage).toHaveBeenCalledWith({ kind: "link", connectionId: "conn1", sourceId });
      expect(result.data[0]?.connectionIds).toEqual(["conn1"]);
    },
  );
  it("checks link capability before the RPC", async () => {
    mocks.usageConnectionLinks = false;
    await expect(
      runUsageSource("unlink", undefined, { daemonTarget, connectionId: "conn1" }),
    ).rejects.toThrow(/Update .*host/);
    expect(mocks.manage).not.toHaveBeenCalled();
  });
});
