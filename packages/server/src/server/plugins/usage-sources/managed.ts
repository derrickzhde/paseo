import { randomUUID } from "node:crypto";
import pLimit from "p-limit";
import { z } from "zod";
import {
  usageSourceEndpoint,
  UsageSourceTemplateSchema,
  Vm2apiUsageModeSchema,
  type ManagedUsageSource,
  type ManageUsageSourcesAction,
  type UsageReport,
} from "@getpaseo/protocol/messages";
import { isUsagePlan, usageCloudAction, usagePlans } from "@getpaseo/protocol/usage-plans";
import { usageRequest } from "./plan-request.js";
import { ProviderConnectionVault } from "../../agent/provider-connection-vault.js";
import { parseUsageResponse } from "./api-templates.js";
import type { UsageSourceRegistry } from "./index.js";

const recordSchema = z
  .object({
    id: z.string().uuid(),
    label: z.string().trim().min(1).max(256),
    template: UsageSourceTemplateSchema,
    vm2apiMode: Vm2apiUsageModeSchema.optional(),
    connectionIds: z.array(z.string()).optional(),
    endpoint: z.string().max(2048),
    accessKeyId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,256}$/)
      .optional(),
    apiKey: z.string().regex(/^[!-~]{1,8192}$/),
  })
  .refine(
    ({ label, endpoint, apiKey, template, vm2apiMode, accessKeyId }) =>
      !!usageCloudAction(template) === !!accessKeyId &&
      (!accessKeyId || !label.includes(accessKeyId)) &&
      usageSourceEndpoint(template, endpoint, vm2apiMode) === endpoint &&
      !label.includes(apiKey) &&
      !endpoint.includes(apiKey),
  );
type Account = z.infer<typeof recordSchema>;
type Add = Extract<ManageUsageSourcesAction, { kind: "add" }>;
const labels = { sub2api: "Sub2API", codex: "Codex-compatible", openrouter: "OpenRouter" };
const errors = {
  disabled: "Usage is off on this host.",
  credentials: "The usage endpoint rejected the API key.",
  unreachable: "Cannot reach the authorized usage endpoint.",
  unsupported: "Usage response does not match the selected template.",
  invalid: "Invalid usage source.",
  connection: "Choose an existing managed API connection.",
  authorization: "Authorize the exact usage endpoint before sending the key.",
  storage: "Check usage source storage on the host.",
  missing: "Usage source no longer exists.",
};
export class UsageSourceError extends Error {
  constructor(readonly code: keyof typeof errors) {
    super(errors[code]);
  }
}

// Discard gateway error bodies and unrecognized fields. Never return a caller-controlled
// string (including an echoed Authorization header) in a report or an error.
async function readReport(account: Account) {
  const request = usageRequest(account);
  const response = await fetch(account.endpoint, {
    ...request,
    headers: { ...request.headers, Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw new UsageSourceError("unreachable");
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new UsageSourceError(
      response.status === 401 || response.status === 403 ? "credentials" : "unreachable",
    );
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 512 * 1024) throw new UsageSourceError("unsupported");
      chunks.push(value);
    }
    const report = parseUsageResponse(
      account.template,
      JSON.parse(Buffer.concat(chunks).toString("utf8")),
      account.vm2apiMode,
    );
    if (isUsagePlan(account.template)) {
      const data = JSON.stringify(report);
      if (
        data.includes(account.apiKey) ||
        (account.accessKeyId && data.includes(account.accessKeyId))
      )
        throw new Error("Invalid report");
    }
    return report;
  } catch {
    throw new UsageSourceError("unsupported");
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function makeAccount(action: Add, storage: ProviderConnectionVault["storage"]): Account {
  const endpoint = usageSourceEndpoint(action.template, action.baseUrl, action.vm2apiMode);
  if (!endpoint || (action.label && action.label.trim().length > 100))
    throw new UsageSourceError("invalid");
  if (endpoint !== action.authorizedUrl) throw new UsageSourceError("authorization");
  if (storage === "private-file" && action.allowPrivateFile !== true)
    throw new UsageSourceError("storage");
  const parsed = recordSchema.safeParse({
    id: randomUUID(),
    label: action.label?.trim() || new URL(endpoint).host,
    endpoint,
    template: action.template,
    vm2apiMode: action.vm2apiMode ?? (action.template === "vm2api" ? "quota" : undefined),
    apiKey: action.apiKey,
    accessKeyId: action.accessKeyId,
  });
  if (!parsed.success) throw new UsageSourceError("invalid");
  return parsed.data;
}

function sourceName(account: Account) {
  if (account.template === "vm2api")
    return `vm2api · ${account.vm2apiMode === "upstream" ? "Upstream plan" : "API key quota"}`;
  return isUsagePlan(account.template)
    ? usagePlans[account.template].label
    : labels[account.template];
}

export class ManagedUsageSources {
  private readonly serialize = pLimit(1);
  private readonly linkListeners = new Set<() => void>();
  private constructor(
    private readonly vault: ProviderConnectionVault,
    private readonly registry: UsageSourceRegistry,
    private readonly enabled: () => boolean,
    private accounts: Account[],
    private readonly hasConnection: (id: string) => boolean,
  ) {}
  static async open(
    home: string,
    registry: UsageSourceRegistry,
    enabled: () => boolean,
    hasConnection: (id: string) => boolean,
  ) {
    const vault = new ProviderConnectionVault(home, "usage-sources.json");
    const accounts = z.array(recordSchema).parse((await vault.read()) ?? []);
    const links = accounts.flatMap((account) => account.connectionIds ?? []);
    if (new Set(links).size !== links.length) throw new UsageSourceError("storage");
    const sources = new ManagedUsageSources(vault, registry, enabled, accounts, hasConnection);
    for (const account of accounts) sources.register(account);
    return sources;
  }

  private register(account: Account, initial?: UsageReport) {
    this.registry.registerManualAccount(
      `managed.${account.id}`,
      sourceName(account),
      account.label,
      async () => {
        if (!this.enabled()) return { status: "error", error: errors.disabled };
        if (!this.accounts.some((current) => current.id === account.id))
          return { status: "error", error: errors.missing };
        try {
          return await readReport(account);
        } catch (error) {
          return {
            status: "error",
            error: error instanceof UsageSourceError ? error.message : errors.unreachable,
          };
        }
      },
      initial,
    );
  }

  // A link only chooses a previously authorized manual report. Never forward a
  // launch credential to a usage endpoint or infer account identity from a URL.
  reportIdFor(connectionId: string): string | undefined {
    if (!this.hasConnection(connectionId)) return undefined;
    const source = this.accounts.find((account) => account.connectionIds?.includes(connectionId));
    return source ? `managed.${source.id}:account` : undefined;
  }

  // Only announce that associations changed. The mapping stays on the admin RPC.
  subscribeLinks(listener: () => void): () => void {
    this.linkListeners.add(listener);
    return () => this.linkListeners.delete(listener);
  }

  private async link(connectionId: string, sourceId: string | null) {
    if (!this.hasConnection(connectionId)) throw new UsageSourceError("connection");
    if (sourceId !== null && !this.accounts.some((account) => account.id === sourceId))
      throw new UsageSourceError("missing");
    const next = this.accounts.map((account) => {
      const ids = account.connectionIds ?? [];
      const shouldLink = account.id === sourceId;
      if (ids.includes(connectionId) === shouldLink) return account;
      const connectionIds = shouldLink
        ? [...ids, connectionId]
        : ids.filter((id) => id !== connectionId);
      return { ...account, connectionIds };
    });
    await this.vault.write(next);
    this.accounts = next;
  }

  private list() {
    const sources: ManagedUsageSource[] = this.accounts.map(
      ({ id, label, template, vm2apiMode, endpoint, connectionIds }) => ({
        id,
        label,
        template,
        vm2apiMode,
        endpoint,
        connectionIds: connectionIds?.filter(this.hasConnection),
      }),
    );
    return { storage: this.vault.storage, sources };
  }

  async manage(action: ManageUsageSourcesAction) {
    if (action.kind === "list") return this.list();
    return this.serialize(async () => {
      if (action.kind === "link") {
        await this.link(action.connectionId, action.sourceId);
      } else if (action.kind === "add") {
        const account = makeAccount(action, this.vault.storage);
        if (!this.enabled()) throw new UsageSourceError("disabled");
        if (
          this.accounts.some(
            (item) =>
              item.endpoint === account.endpoint &&
              item.apiKey === account.apiKey &&
              (!account.accessKeyId ||
                (item.template === account.template && item.accessKeyId === account.accessKeyId)),
          )
        )
          throw new UsageSourceError("invalid");
        const initial = await readReport(account);
        const next = [...this.accounts, account];
        await this.vault.write(next);
        this.accounts = next;
        this.register(account, initial);
        return { ...this.list(), addedSourceId: account.id };
      } else {
        const next = this.accounts.filter((account) => account.id !== action.id);
        if (next.length === this.accounts.length) throw new UsageSourceError("missing");
        await this.vault.write(next);
        this.accounts = next;
        this.registry.unregister(`managed.${action.id}`);
      }
      for (const listener of this.linkListeners) {
        try {
          listener();
        } catch {
          // A disconnected observer cannot undo a committed vault write.
          this.linkListeners.delete(listener);
        }
      }
      return this.list();
    });
  }
}
