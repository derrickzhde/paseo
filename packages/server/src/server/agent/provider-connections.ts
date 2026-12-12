import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ProviderConnection, ProviderConnectionAction } from "@getpaseo/protocol/messages";
import { ProviderConnectionVault } from "./provider-connection-vault.js";

const recordSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/),
  revision: z.string().uuid(),
  label: z.string().trim().min(1).max(100),
  baseUrl: z.string().max(2048),
  auth: z.enum(["api-key", "bearer"]),
  provider: z.enum(["claude", "codex"]),
  apiKey: z.string().regex(/^[!-~]{1,8192}$/),
  models: z.array(z.string().trim().min(1).max(200)).max(500),
});
const stateSchema = z.object({ records: z.array(recordSchema), retired: z.array(z.string()) });
type StoredConnection = z.infer<typeof recordSchema>;
type State = z.infer<typeof stateSchema>;
type Operation = Extract<ProviderConnectionAction, { kind: "create" | "update" }>;

export class ConnectionError extends Error {}

function normalizeBaseUrl(input: string) {
  const invalid = new ConnectionError(
    "Use HTTPS or loopback HTTP, without credentials, query or fragment.",
  );
  if (!URL.canParse(input) || /[?#]/.test(input)) throw invalid;
  const url = new URL(input);
  const local =
    url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.username || url.password || (!local && url.protocol !== "https:")) throw invalid;
  return url.href.replace(/\/+$/, "");
}

function validate(record: StoredConnection) {
  const parsed = recordSchema.safeParse(record);
  if (!parsed.success)
    throw new ConnectionError("Check the connection ID, label, models and API key.");
  const value = parsed.data;
  value.baseUrl = normalizeBaseUrl(value.baseUrl);
  if (Object.hasOwn(Object.prototype, value.id))
    throw new ConnectionError("Reserved connection ID.");
  if (value.provider === "codex" && (value.auth !== "bearer" || !value.models.length))
    throw new ConnectionError("Codex requires bearer authentication and at least one model.");
  value.models = [...new Set(value.models)];
  if (
    [value.id, value.baseUrl, value.label, ...value.models].some((text) =>
      text.includes(value.apiKey),
    )
  )
    throw new ConnectionError("Keep the API key out of connection details.");
  return value;
}

function publicConnection(record: StoredConnection, enabled: boolean): ProviderConnection {
  const { apiKey: _, ...fields } = record;
  return { ...fields, enabled, hasApiKey: true };
}

async function testModels(record: StoredConnection) {
  const base = record.baseUrl.replace(/\/v1$/, "");
  const headers: Record<string, string> =
    record.auth === "api-key"
      ? { "x-api-key": record.apiKey }
      : { authorization: `Bearer ${record.apiKey}` };
  if (record.provider === "claude") headers["anthropic-version"] = "2023-06-01";
  try {
    const response = await fetch(`${base}/v1/models`, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ConnectionError(`Model listing returned HTTP ${response.status}.`);
    }
    const models = z
      .object({ data: z.array(z.object({ id: z.string().min(1).max(200) })) })
      .parse(await response.json());
    return models.data.map((model) => model.id).filter((id) => !id.includes(record.apiKey));
  } catch (error) {
    if (error instanceof ConnectionError) throw error;
    throw new ConnectionError("Cannot list models. Check the endpoint and its /v1/models support.");
  }
}

interface RegistryUpdate {
  isEnabled(id: string): boolean;
  isReserved(id: string): boolean;
  apply(): void;
}

export class ProviderConnections {
  private constructor(
    private readonly vault: ProviderConnectionVault,
    private state: State,
  ) {}
  static async open(home: string) {
    const vault = new ProviderConnectionVault(home);
    const stored = await vault.read();
    const state = stored === null ? { records: [], retired: [] } : stateSchema.parse(stored);
    state.records = state.records.map(validate);
    return new ProviderConnections(vault, state);
  }
  // A stable resolver keeps unchanged providers in the same registry generation.
  private readonly resolvers = new WeakMap<StoredConnection, () => Record<string, string>>();
  get(id: string) {
    const record = this.state.records.find((entry) => entry.id === id);
    if (!record) return;
    let credentials = this.resolvers.get(record);
    if (!credentials) {
      const claudeKey = record.auth === "api-key" ? "ANTHROPIC_API_KEY" : "ANTHROPIC_AUTH_TOKEN";
      const variable = record.provider === "codex" ? "OPENAI_API_KEY" : claudeKey;
      credentials = () => ({ [variable]: record.apiKey });
      this.resolvers.set(record, credentials);
    }
    return { ...publicConnection(record, true), credentials };
  }

  ids() {
    return this.state.records.map((entry) => entry.id);
  }
  retired(id: string) {
    return this.state.retired.includes(id);
  }

  async manage(action: ProviderConnectionAction, registry?: RegistryUpdate) {
    let modelIds: string[] | undefined;
    if (action.kind === "test") {
      modelIds = await testModels(this.require(action.id));
    } else if (action.kind !== "list") {
      const next = this.change(action, registry);
      await this.vault.write(next);
      this.state = next;
      registry?.apply();
    }
    return {
      storage: this.vault.storage,
      connections: this.state.records.map((record) =>
        publicConnection(record, registry?.isEnabled(record.id) ?? true),
      ),
      modelIds,
    };
  }

  private require(id: string) {
    const record = this.state.records.find((entry) => entry.id === id);
    if (!record) throw new ConnectionError("API connection not found.");
    return record;
  }

  private change(
    action: Operation | Extract<ProviderConnectionAction, { kind: "remove" }>,
    registry?: RegistryUpdate,
  ): State {
    const { records, retired } = this.state;
    const id = action.id;
    if (action.kind !== "create" && this.require(id).revision !== action.revision)
      throw new ConnectionError("Connection changed. Reload and try again.");
    if (action.kind === "remove")
      return { records: records.filter((record) => record.id !== id), retired: [...retired, id] };
    if (
      action.apiKey !== undefined &&
      this.vault.storage === "private-file" &&
      !action.allowPrivateFile
    )
      throw new ConnectionError(
        "Confirm owner-only plaintext file storage on this host or configure a keyring.",
      );
    const revision = randomUUID();
    if (action.kind === "create") {
      if (this.get(id) || retired.includes(id) || registry?.isReserved(id))
        throw new ConnectionError("Provider ID is already in use or retired.");
      return { records: [...records, validate({ ...action, revision })], retired };
    }
    const record = this.require(id);
    const updated = validate({
      ...record,
      revision,
      label: action.label,
      models: action.models,
      apiKey: action.apiKey ?? record.apiKey,
    });
    return { records: records.map((item) => (item === record ? updated : item)), retired };
  }
}
