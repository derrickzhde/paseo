import type { UsageInput } from "../shared/input.js";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  parseKimiUsage,
  unavailable,
  type UsageAccount,
  type UsageScope,
  type UsageReport,
} from "@getpaseo/plugin/server/usage";

const ApiNumberSchema = z.coerce.number().finite();

const KIMI_CODE_BASE_URL = "https://api.kimi.com/coding/v1";

// The Kimi CLI's official deployments. A login writes its token to a credential
// slot derived from the deployment, so a global (.ai) login never touches
// kimi-code.json. Mirrors resolveKimiCodeOAuthKey in the Kimi CLI.
const KIMI_CODE_DEPLOYMENTS = [
  { oauthHost: "https://auth.kimi.com", baseUrl: KIMI_CODE_BASE_URL },
  { oauthHost: "https://auth.kimi.ai", baseUrl: "https://api.kimi.ai/coding/v1" },
];

function credentialSlot(deployment: { oauthHost: string; baseUrl: string }): string {
  if (deployment.baseUrl === KIMI_CODE_BASE_URL) return "kimi-code";
  const hash = createHash("sha256").update(JSON.stringify(deployment)).digest("hex");
  return `kimi-code-env-${hash.slice(0, 16)}`;
}

const KimiAuthSchema = z
  .object({
    access_token: z.string().nullish(),
    refresh_token: z.string().nullish(),
    expires_at: ApiNumberSchema.nullish(),
    expires_in: ApiNumberSchema.nullish(),
    scope: z.string().nullish(),
    token_type: z.string().nullish(),
  })
  .passthrough();

type KimiAuth = z.infer<typeof KimiAuthSchema>;
type KimiCredentials = KimiAuth & { access_token: string };

export async function fetchUsage(
  input: UsageInput,
  fetchApi: typeof fetch = fetch,
): Promise<UsageReport> {
  async function callUsageApi(token: string): Promise<Response> {
    return fetchApi(`${input.baseUrl ?? KIMI_CODE_BASE_URL}/usages`, {
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    });
  }

  const credentials = await readCredentials(input);
  if (!credentials) throw new Error("Kimi login store no longer exists");
  if (credentials.expires_at != null && credentials.expires_at * 1000 <= Date.now())
    return unavailable({
      kind: "expired",
      expiresAt: new Date(credentials.expires_at * 1000).toISOString(),
      refreshedBy: "kimi",
    });

  const res = await callUsageApi(credentials.access_token);

  if (res.status === 401 || res.status === 403)
    return unavailable({ kind: "rejected", status: res.status });
  if (!res.ok) throw new Error(`Kimi usage API returned ${res.status}`);

  return parseKimiUsage(await res.json());
}

async function readCredentials(input: UsageInput): Promise<KimiCredentials | undefined> {
  if (input.store === "env") {
    const token = process.env[input.locator];
    return token ? { access_token: token } : undefined;
  }
  try {
    const credentials = KimiAuthSchema.parse(JSON.parse(await fs.readFile(input.locator, "utf8")));
    return credentials.access_token
      ? { ...credentials, access_token: credentials.access_token }
      : undefined;
  } catch {
    return undefined;
  }
}
const OPENCODE_KIMI_PROVIDERS = new Set(["kimi-for-coding", "kimi"]);

async function discoverFromEnv(
  env: NodeJS.ProcessEnv,
  { matchHostEnv = false }: { matchHostEnv?: boolean } = {},
): Promise<UsageAccount[]> {
  for (const locator of ["KIMI_TOKEN", "KIMI_API_KEY"]) {
    const value = env[locator];
    if (value && (!matchHostEnv || value === process.env[locator])) {
      const input: UsageInput = { store: "env", locator };
      if (await readCredentials(input)) return [{ key: "default", input }];
    }
  }
  // File stores reflect the host CLI login (matching Host -> Usage).
  const home = matchHostEnv ? env.HOME || env.USERPROFILE || homedir() : homedir();
  const homes = [env.KIMI_CODE_HOME || join(home, ".kimi-code"), join(home, ".kimi")];
  // A login to another deployment leaves the old slot behind with a dead token.
  // Within each home, prefer the latest expiry. Keep the configured home ahead
  // of the legacy fallback, even if that fallback holds a newer token.
  for (const candidateHome of homes) {
    let found: { input: UsageInput; expiresAt: number } | undefined;
    for (const deployment of KIMI_CODE_DEPLOYMENTS) {
      const input: UsageInput = {
        store: "file",
        locator: join(candidateHome, "credentials", `${credentialSlot(deployment)}.json`),
        baseUrl: deployment.baseUrl,
      };
      const credentials = await readCredentials(input);
      if (!credentials) continue;
      const expiresAt = credentials.expires_at ?? Number.POSITIVE_INFINITY;
      if (!found || expiresAt > found.expiresAt) found = { input, expiresAt };
    }
    if (found) return [{ key: "default", input: found.input }];
  }
  return [];
}

export async function discover(): Promise<UsageAccount[]> {
  return discoverFromEnv(process.env);
}

export async function discoverSession(
  scope: Extract<UsageScope, { kind: "session" }>,
): Promise<UsageAccount[]> {
  const modelProvider = scope.model?.includes("/") ? scope.model.split("/", 1)[0] : undefined;
  const matches =
    scope.provider === "kimi" ||
    (scope.provider === "opencode" && OPENCODE_KIMI_PROVIDERS.has(modelProvider ?? ""));
  if (!matches) return [];
  return discoverFromEnv(scope.env, { matchHostEnv: true });
}
