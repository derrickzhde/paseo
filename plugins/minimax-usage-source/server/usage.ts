import type { UsageInput } from "../shared/input.js";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  parseMiniMaxUsage,
  unavailable,
  type UsageAccount,
  type UsageScope,
  type UsageReport,
} from "@getpaseo/plugin/server/usage";

const ApiOptionalStringSchema = z.preprocess(
  (value) => (value == null ? undefined : value),
  z.coerce.string().optional(),
);

const MINIMAX_GLOBAL_BASE_URL = "https://api.minimax.io";
const MINIMAX_CN_BASE_URL = "https://api.minimaxi.com";

const MiniMaxCredentialsSchema = z.object({
  access_token: z.string().optional(),
  refresh_token: z.string().optional(),
  expires_at: ApiOptionalStringSchema,
  resource_url: ApiOptionalStringSchema,
});

const MiniMaxConfigSchema = z.object({
  api_key: z.string().optional(),
  region: z.string().optional(),
  base_url: ApiOptionalStringSchema,
  oauth: MiniMaxCredentialsSchema.optional(),
});

interface MiniMaxResolvedAuth {
  token: string;
  baseUrl: string;
}

function resolveBaseUrl(input: { baseUrl?: string; region?: string }): string {
  const explicit = input.baseUrl;
  if (explicit && explicit.startsWith("http")) return explicit;
  if (input.region === "cn") return MINIMAX_CN_BASE_URL;
  return MINIMAX_GLOBAL_BASE_URL;
}

export async function fetchUsage(
  input: UsageInput,
  fetchApi: typeof fetch = fetch,
): Promise<UsageReport> {
  const auth = await readAuth(input);
  if (!auth) throw new Error("MiniMax login store no longer exists");
  if (auth.expiresAt && Date.parse(auth.expiresAt) <= Date.now())
    return unavailable({ kind: "expired", expiresAt: new Date(auth.expiresAt).toISOString() });

  const res = await fetchApi(`${auth.baseUrl}/v1/token_plan/remains`, {
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${auth.token}`,
      Accept: "application/json",
    },
  });

  if (res.status === 401 || res.status === 403)
    return unavailable({ kind: "rejected", status: res.status });
  if (!res.ok) throw new Error(`MiniMax usage API returned ${res.status}`);

  return parseMiniMaxUsage(await res.json());
}

async function readAuth(
  input: UsageInput,
): Promise<(MiniMaxResolvedAuth & { expiresAt?: string }) | undefined> {
  if (input.store === "env") {
    const token = process.env[input.locator];
    return token
      ? { token, baseUrl: resolveBaseUrl({ baseUrl: process.env.MINIMAX_BASE_URL }) }
      : undefined;
  }
  try {
    const raw: unknown = JSON.parse(await fs.readFile(input.locator, "utf8"));
    if (input.store === "credentials") {
      const credentials = MiniMaxCredentialsSchema.parse(raw);
      return credentials.access_token
        ? {
            token: credentials.access_token,
            baseUrl: resolveBaseUrl({ baseUrl: credentials.resource_url }),
            expiresAt: credentials.expires_at ?? undefined,
          }
        : undefined;
    }
    const config = MiniMaxConfigSchema.parse(raw);
    if (config.api_key)
      return {
        token: config.api_key,
        baseUrl: resolveBaseUrl({ baseUrl: config.base_url, region: config.region }),
      };
    return config.oauth?.access_token
      ? {
          token: config.oauth.access_token,
          baseUrl: resolveBaseUrl({
            baseUrl: config.oauth.resource_url ?? config.base_url,
            region: config.region,
          }),
          expiresAt: config.oauth.expires_at ?? undefined,
        }
      : undefined;
  } catch {
    return undefined;
  }
}
const OPENCODE_MINIMAX_PROVIDERS = new Set([
  "minimax",
  "minimax-cn",
  "minimax-coding-plan",
  "minimax-cn-coding-plan",
]);

async function discoverFromEnv(
  env: NodeJS.ProcessEnv,
  { matchHostEnv = false }: { matchHostEnv?: boolean } = {},
): Promise<UsageAccount[]> {
  const home = matchHostEnv ? env.HOME || env.USERPROFILE || homedir() : homedir();
  const candidates: UsageInput[] = [];
  if (
    !matchHostEnv ||
    (env.MINIMAX_API_KEY && env.MINIMAX_API_KEY === process.env.MINIMAX_API_KEY)
  ) {
    candidates.push({ store: "env", locator: "MINIMAX_API_KEY" });
  }
  // File stores reflect the host CLI login (matching Host -> Usage).
  candidates.push(
    { store: "credentials", locator: join(home, ".mmx", "credentials.json") },
    { store: "config", locator: join(home, ".mmx", "config.json") },
  );
  const accounts: UsageAccount[] = [];
  for (const input of candidates)
    if (await readAuth(input)) accounts.push({ key: "default", input });
  return accounts;
}

export async function discover(): Promise<UsageAccount[]> {
  return discoverFromEnv(process.env);
}

export async function discoverSession(
  scope: Extract<UsageScope, { kind: "session" }>,
): Promise<UsageAccount[]> {
  const modelProvider = scope.model?.includes("/") ? scope.model.split("/", 1)[0] : undefined;
  const matches =
    scope.provider === "minimax" ||
    (scope.provider === "opencode" && OPENCODE_MINIMAX_PROVIDERS.has(modelProvider ?? ""));
  if (!matches) return [];
  return discoverFromEnv(scope.env, { matchHostEnv: true });
}
