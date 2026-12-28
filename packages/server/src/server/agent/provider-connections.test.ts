import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderSnapshotManager } from "./provider-snapshot-manager.js";
import { createTempDirSync, removeTempDirSync } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { ProviderConnections } from "./provider-connections.js";

const create = {
  kind: "create",
  id: "work",
  label: "Work",
  provider: "claude",
  baseUrl: "https://gateway.example.test/anthropic/",
  auth: "api-key",
  apiKey: "fixture-secret-1",
  models: [],
} as const;
const roots: string[] = [];
async function setup() {
  const home = createTempDirSync("paseo-connections-");
  roots.push(home);
  const file = join(home, "key");
  writeFileSync(file, Buffer.alloc(32, 42), { mode: 0o600 });
  vi.stubEnv("PASEO_PROVIDER_KEY_FILE", file);
  return { home, file, store: await ProviderConnections.open(home) };
}
afterEach(() => {
  for (const root of roots.splice(0)) removeTempDirSync(root);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
describe("managed API connections", () => {
  it("does not activate a disabled direct provider or offer a local login for a managed target", async () => {
    const { store } = await setup();
    await store.manage({ ...create, models: ["sonnet"] });
    const manager = new ProviderSnapshotManager({
      logger: createTestLogger(),
      connections: store,
      providerOverrides: { claude: { enabled: false } },
    });
    try {
      const usage = await manager.listUsageProviders();
      expect([...usage.environments, ...usage.hostProviders].map(({ id }) => id)).not.toContain(
        create.id,
      );
      expect((await manager.resolveTargetUsageScope({ provider: create.id })) === null).toBe(true);
      expect((await manager.resolveUsageLaunch(create.id)) === undefined).toBe(true);
      expect(await manager.isProviderActiveForUsage("claude", { forceRefresh: true })).toBe(false);
    } finally {
      await manager.shutdown();
    }
  });

  it("keeps credentials encrypted through reload, rotation and stale edits", async () => {
    const { home, file, store } = await setup();
    const result = await store.manage({ ...create, models: [] });
    expect(JSON.stringify(result)).not.toContain(create.apiKey);
    expect(result.connections[0]?.baseUrl).toBe("https://gateway.example.test/anthropic");
    const path = join(home, "provider-connections.json");
    expect(readFileSync(path, "utf8")).not.toContain(create.apiKey);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    const reopened = await ProviderConnections.open(home);
    expect(reopened.get("work")?.credentials().ANTHROPIC_API_KEY).toBe(create.apiKey);
    const update = {
      kind: "update" as const,
      id: "work",
      label: "Work",
      revision: result.connections[0]!.revision,
      models: [],
      apiKey: "fixture-secret-2",
    };
    await reopened.manage(update);
    await expect(reopened.manage(update)).rejects.toThrow(/changed/i);
    expect(
      (await ProviderConnections.open(home)).get("work")?.credentials().ANTHROPIC_API_KEY,
    ).toBe(update.apiKey);
    writeFileSync(file, Buffer.alloc(32, 1));
    await expect(ProviderConnections.open(home)).rejects.toThrow();
  });
  it.skipIf(process.platform === "darwin" || process.platform === "win32")(
    "requires explicit private-file consent on headless POSIX hosts",
    async () => {
      const { home } = await setup();
      vi.stubEnv("PASEO_PROVIDER_KEY_FILE", undefined);
      vi.stubEnv("DBUS_SESSION_BUS_ADDRESS", undefined);
      const store = await ProviderConnections.open(home);
      expect((await store.manage({ kind: "list" })).storage).toBe("private-file");
      await expect(store.manage({ ...create, models: [] })).rejects.toThrow(/plaintext/);
      const saved = await store.manage({ ...create, models: [], allowPrivateFile: true });
      expect(saved.storage).toBe("private-file");
      await expect(
        store.manage({
          kind: "update",
          id: create.id,
          revision: saved.connections[0]!.revision,
          label: create.label,
          models: [],
          apiKey: "fixture-next",
        }),
      ).rejects.toThrow(/plaintext/);
      expect(
        (await ProviderConnections.open(home)).get(create.id)?.credentials().ANTHROPIC_API_KEY,
      ).toBe(create.apiKey);
    },
  );
  it("requires a unique id and a valid destination, and never retargets an existing key", async () => {
    const { store } = await setup();
    for (const baseUrl of [
      "http://external.example",
      "https://u:p@example.test",
      "https://example.test/?key=bad",
      "https://example.test/#bad",
      "file:///tmp",
    ]) {
      await expect(store.manage({ ...create, baseUrl, models: [] })).rejects.toThrow();
    }
    const {
      connections: [entry],
    } = await store.manage({ ...create, models: [] });
    await expect(store.manage({ ...create, models: [] })).rejects.toThrow();
    await store.manage({ kind: "remove", id: "work", revision: entry!.revision });
    expect(store.get("work")).toBeUndefined();
    await expect(store.manage({ ...create, models: [] })).rejects.toThrow();
  });
  it("probes the configured prefix without redirects or exposing response bodies", async () => {
    const { store } = await setup();
    const mock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ data: [{ id: "one" }] }))
      .mockResolvedValueOnce(new Response(create.apiKey, { status: 401 }));
    vi.stubGlobal("fetch", mock);
    await store.manage({ ...create, models: [] });
    expect((await store.manage({ kind: "test", id: "work" })).modelIds).toEqual(["one"]);
    expect(mock).toHaveBeenCalledWith(
      "https://gateway.example.test/anthropic/v1/models",
      expect.objectContaining({
        redirect: "error",
        headers: expect.objectContaining({ "x-api-key": create.apiKey }),
      }),
    );
    await expect(store.manage({ kind: "test", id: "work" })).rejects.toThrow("HTTP 401");
  });
});
