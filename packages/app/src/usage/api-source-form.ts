import {
  usageSourceEndpoint,
  type ManagedUsageSource,
  type ProviderConnection,
  type UsageSourceTemplate,
  type Vm2apiUsageMode,
} from "@getpaseo/protocol/messages";

export type ApiSourceStorage = "keyring" | "external" | "private-file";

export interface ApiSourceDraft {
  template: UsageSourceTemplate;
  vm2apiMode?: Vm2apiUsageMode;
  label: string;
  baseUrl: string;
  apiKey: string;
  authorized: boolean;
  allowPrivateFile: boolean;
}

export type ApiSourceField = "label" | "baseUrl" | "apiKey" | "authorization" | "privateFile";

export type ApiSourceErrorCode =
  | "unsupported"
  | "disabled"
  | "credentials"
  | "storage"
  | "unreachable"
  | "invalid"
  | "generic";

export const EMPTY_API_SOURCE_DRAFT: ApiSourceDraft = {
  template: "sub2api",
  label: "",
  baseUrl: "",
  apiKey: "",
  authorized: false,
  allowPrivateFile: false,
};

export function apiSourceEndpoint(draft: ApiSourceDraft): string | null {
  return usageSourceEndpoint(draft.template, draft.baseUrl.trim(), draft.vm2apiMode);
}

/** A new account starts from the connection's base URL, on vm2api quota when the host supports it. */
export function initialApiSourceDraft(
  baseUrl: string | null,
  vm2apiSupported: boolean,
): ApiSourceDraft {
  return {
    ...EMPTY_API_SOURCE_DRAFT,
    template: vm2apiSupported ? "vm2api" : "sub2api",
    vm2apiMode: vm2apiSupported ? "quota" : undefined,
    baseUrl: baseUrl ?? "",
  };
}

/** Links are matched by connection ID only, never by label. */
export function linkedConnections(
  source: ManagedUsageSource,
  connections: readonly ProviderConnection[],
): ProviderConnection[] {
  return connections.filter((connection) => source.connectionIds?.includes(connection.id));
}

/** Adds the ID to a connection name only when two connections share that name. */
export function connectionNames(connections: readonly ProviderConnection[]): string[] {
  return connections.map((connection) =>
    connections.filter((other) => other.label === connection.label).length > 1
      ? `${connection.label} (${connection.id})`
      : connection.label,
  );
}

/** Applies a patch. Changing the template, endpoint or key drops the authorization for the old one. */
export function updateApiSourceDraft(
  draft: ApiSourceDraft,
  patch: Partial<ApiSourceDraft>,
): ApiSourceDraft {
  const next = { ...draft, ...patch };
  if (next.template !== draft.template)
    next.vm2apiMode = next.template === "vm2api" ? "quota" : undefined;
  const retarget =
    next.template !== draft.template ||
    next.vm2apiMode !== draft.vm2apiMode ||
    next.apiKey !== draft.apiKey ||
    next.baseUrl !== draft.baseUrl;
  return retarget ? { ...next, authorized: false, allowPrivateFile: false } : next;
}

export function validateApiSourceDraft(
  draft: ApiSourceDraft,
  storage: ApiSourceStorage | null = null,
): Partial<Record<ApiSourceField, string>> {
  const errors: Partial<Record<ApiSourceField, string>> = {};
  const endpoint = apiSourceEndpoint(draft);
  if (draft.label.trim().length > 100) errors.label = "label";
  if (!endpoint) errors.baseUrl = "baseUrl";
  if (!/^[!-~]{1,8192}$/.test(draft.apiKey.trim())) errors.apiKey = "apiKey";
  if (endpoint && !draft.authorized) errors.authorization = "authorization";
  if (storage === "private-file" && !draft.allowPrivateFile) errors.privateFile = "privateFile";
  return errors;
}

const KNOWN_ERROR_CODES: readonly ApiSourceErrorCode[] = [
  "unsupported",
  "disabled",
  "credentials",
  "storage",
  "unreachable",
  "invalid",
];

/** Maps a daemon error to a fixed code. The raw message is never shown. */
export function apiSourceErrorCode(error: unknown): ApiSourceErrorCode {
  const code = error instanceof Error ? error.message : "";
  return KNOWN_ERROR_CODES.find((known) => known === code) ?? "generic";
}
