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
import { ProviderConnectionVault } from "../../agent/provider-connection-vault.js";
import { parseUsageResponse } from "./api-templates.js";
import type { UsageSourceRegistry } from "./index.js";

const recordSchema = z
  .object({
    id: z.string().uuid(),
    label: z.string().trim().min(1).max(256),
    template: UsageSourceTemplateSchema,
    vm2apiMode: Vm2apiUsageModeSchema.optional(),
    endpoint: z.string().max(2048),
    apiKey: z.string().regex(/^[!-~]{1,8192}$/),
  })
  .refine(
    ({ label, endpoint, apiKey, template, vm2apiMode }) =>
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
  const response = await fetch(account.endpoint, {
    headers: { Authorization: `Bearer ${account.apiKey}`, Accept: "application/json" },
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
    return parseUsageResponse(
      account.template,
      JSON.parse(Buffer.concat(chunks).toString("utf8")),
      account.vm2apiMode,
    );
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
  });
  if (!parsed.success) throw new UsageSourceError("invalid");
  return parsed.data;
}

export class ManagedUsageSources {
  private readonly serialize = pLimit(1);
  private constructor(
    private readonly vault: ProviderConnectionVault,
    private readonly registry: UsageSourceRegistry,
    private readonly enabled: () => boolean,
    private accounts: Account[],
  ) {}
  static async open(home: string, registry: UsageSourceRegistry, enabled: () => boolean) {
    const vault = new ProviderConnectionVault(home, "usage-sources.json");
    const accounts = z.array(recordSchema).parse((await vault.read()) ?? []);
    const sources = new ManagedUsageSources(vault, registry, enabled, accounts);
    for (const account of accounts) sources.register(account);
    return sources;
  }

  private register(account: Account, initial?: UsageReport) {
    this.registry.registerManualAccount(
      `managed.${account.id}`,
      account.template === "vm2api"
        ? `vm2api · ${account.vm2apiMode === "upstream" ? "Upstream plan" : "API key quota"}`
        : labels[account.template],
      account.label,
      async () => {
        if (!this.enabled()) return { status: "error", error: errors.disabled };
        if (!this.accounts.includes(account)) return { status: "error", error: errors.missing };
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

  private list() {
    const sources: ManagedUsageSource[] = this.accounts.map(
      ({ id, label, template, vm2apiMode, endpoint }) => ({
        id,
        label,
        template,
        vm2apiMode,
        endpoint,
      }),
    );
    return { storage: this.vault.storage, sources };
  }

  async manage(action: ManageUsageSourcesAction) {
    if (action.kind === "list") return this.list();
    return this.serialize(async () => {
      if (action.kind === "add") {
        const account = makeAccount(action, this.vault.storage);
        if (!this.enabled()) throw new UsageSourceError("disabled");
        if (
          this.accounts.some(
            (item) => item.endpoint === account.endpoint && item.apiKey === account.apiKey,
          )
        )
          throw new UsageSourceError("invalid");
        const initial = await readReport(account);
        const next = [...this.accounts, account];
        await this.vault.write(next);
        this.accounts = next;
        this.register(account, initial);
      } else {
        const next = this.accounts.filter((account) => account.id !== action.id);
        if (next.length === this.accounts.length) throw new UsageSourceError("missing");
        await this.vault.write(next);
        this.accounts = next;
        this.registry.unregister(`managed.${action.id}`);
      }
      return this.list();
    });
  }
}
