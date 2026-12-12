import { readFileSync } from "node:fs";
import type { Command } from "commander";
import { connectToDaemon } from "../../utils/client.js";
import type { ProviderConnection } from "@getpaseo/protocol/messages";
import type { CommandOptions, ListResult, OutputSchema } from "../../output/index.js";

const schema: OutputSchema<ProviderConnection> = {
  idField: "id",
  columns: [
    { header: "ID", field: "id" },
    { header: "LABEL", field: "label" },
    { header: "PROVIDER", field: "provider" },
    { header: "URL", field: "baseUrl" },
    { header: "AUTH", field: "auth" },
    { header: "MODELS", field: (row) => row.models.join(", ") },
    { header: "ENABLED", field: (row) => (row.enabled ? "yes" : "no") },
    { header: "KEY", field: (row) => (row.hasApiKey ? "set" : "none") },
  ],
};
const modelSchema: OutputSchema<{ id: string }> = {
  idField: "id",
  columns: [{ header: "MODEL ID", field: "id" }],
};

export interface ConnectionOptions extends CommandOptions {
  provider?: "claude" | "codex";
  label?: string;
  baseUrl?: string;
  auth?: "api-key" | "bearer";
  models?: string;
  keyStdin?: boolean;
  allowPrivateFile?: boolean;
  yes?: boolean;
}
function readKey(options: ConnectionOptions): string {
  if (!options.keyStdin || process.stdin.isTTY)
    throw new Error(
      "Read keys through piped stdin with --key-stdin; interactive input is not accepted.",
    );
  const key = readFileSync(0, "utf8").replace(/\r?\n$/, "");
  if (!key) throw new Error("The key from stdin is empty.");
  return key;
}
function models(value?: string): string[] {
  return (
    value
      ?.split(",")
      .map((item) => item.trim())
      .filter(Boolean) ?? []
  );
}
function validateCreate(
  id: string,
  provider: "claude" | "codex",
  baseUrl: string,
  selected: string[],
): void {
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(id))
    throw new Error("Connection ID must be a lowercase slug (1–63 characters).");
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("Base URL must be a valid HTTPS or loopback HTTP URL.");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    throw new Error("Base URL must use HTTPS, or HTTP on loopback.");
  if (provider === "codex" && selected.length === 0)
    throw new Error("Codex connections require at least one model.");
}
const listResult = (connections: ProviderConnection[]): ListResult<ProviderConnection> => ({
  type: "list",
  data: connections,
  schema,
});

export async function testConnectionModels(
  id: string,
  options: ConnectionOptions,
): Promise<ListResult<{ id: string }>> {
  const client = await connectToDaemon({ target: options.daemonTarget });
  try {
    const response = await client.manageProviderConnections({ kind: "test", id });
    return {
      type: "list",
      data: (response.modelIds ?? []).map((model) => ({ id: model })),
      schema: modelSchema,
    };
  } finally {
    await client.close();
  }
}

export async function runConnectionCommand(
  action: "list" | "create" | "update" | "remove" | "enable" | "disable" | "rotate",
  id: string | undefined,
  options: ConnectionOptions,
  _command: Command,
): Promise<ListResult<ProviderConnection>> {
  const client = await connectToDaemon({ target: options.daemonTarget });
  try {
    const list = () => client.manageProviderConnections({ kind: "list" });
    if (action === "list") return listResult((await list()).connections);
    if (action === "create") {
      if (!id || !options.provider || !options.label || !options.baseUrl)
        throw new Error("add requires id, --provider, --label, and --base-url.");
      const selected = models(options.models);
      validateCreate(id, options.provider, options.baseUrl, selected);
      const response = await client.manageProviderConnections({
        kind: "create",
        id,
        provider: options.provider,
        label: options.label,
        baseUrl: options.baseUrl,
        auth: options.auth ?? (options.provider === "claude" ? "api-key" : "bearer"),
        models: selected,
        apiKey: readKey(options),
        allowPrivateFile: options.allowPrivateFile,
      });
      return listResult(response.connections);
    }
    if (!id) throw new Error("Connection ID is required.");
    const current = (await list()).connections.find((item) => item.id === id);
    if (!current) throw new Error(`No provider connection found: ${id}`);
    let response;
    if (action === "update" || action === "rotate") {
      const key =
        action === "rotate"
          ? { apiKey: readKey(options), allowPrivateFile: options.allowPrivateFile }
          : {};
      response = await client.manageProviderConnections({
        kind: "update",
        id,
        revision: current.revision,
        label: options.label ?? current.label,
        models: options.models === undefined ? current.models : models(options.models),
        ...key,
      });
    } else if (action === "remove") {
      if (!options.yes) throw new Error("Removal requires --yes.");
      response = await client.manageProviderConnections({
        kind: "remove",
        id,
        revision: current.revision,
      });
    } else {
      await client.patchDaemonConfig({ providers: { [id]: { enabled: action === "enable" } } });
      response = await list();
    }
    return listResult(response.connections);
  } finally {
    await client.close();
  }
}
