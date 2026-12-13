import type { ProviderConnectionAction } from "@getpaseo/protocol/messages";

export type ConnectionProvider = "claude" | "codex";
export type ConnectionAuth = "api-key" | "bearer";
export type ConnectionStorage = "keyring" | "private-file" | "external";
export type ConnectionField = "label" | "id" | "baseUrl" | "models" | "apiKey" | "privateFile";
export type ConnectionFormErrors = Partial<Record<ConnectionField, true>>;

export interface ConnectionDraft {
  provider: ConnectionProvider;
  auth: ConnectionAuth;
  id: string;
  label: string;
  baseUrl: string;
  models: string;
  apiKey: string;
  allowPrivateFile: boolean;
}

export const CONNECTION_ID_PATTERN = /^[a-z][a-z0-9-]{0,62}$/;

// Only translate known failures. Client or host messages may contain sensitive data.
export function connectionErrorKey(cause: unknown) {
  if (!(cause instanceof Error)) return undefined;
  switch (cause.message) {
    case "Use a local, TLS or protected relay connection to send an API key.":
      return "settings.providerConnections.errors.transport";
    case "Connection changed. Reload and try again.":
    case "API connection not found.":
      return "settings.providerConnections.errors.changed";
    case "Reserved connection ID.":
    case "Provider ID is already in use or retired.":
      return "settings.providerConnections.errors.reserved";
    case "That provider ID is in use by an agent, schedule or host setting.":
      return "settings.providerConnections.errors.inUse";
    case "Could not access API connection storage. Check the host keyring or master key.":
      return "settings.providerConnections.errors.storage";
    case "Check the connection ID, label, models and API key.":
    case "Keep the API key out of connection details.":
      return "settings.providerConnections.errors.invalid";
    default:
      return undefined;
  }
}

export function suggestConnectionId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug) return "";
  return (/^[a-z]/.test(slug) ? slug : `api-${slug}`).slice(0, 63);
}

export function parseConnectionModels(value: string): string[] {
  return [
    ...new Set(
      value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

/** Codex only accepts bearer tokens; Claude defaults to an API key header. */
export function defaultAuthFor(provider: ConnectionProvider): ConnectionAuth {
  return provider === "codex" ? "bearer" : "api-key";
}

function isAllowedBaseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password || /[?#]/.test(value)) return false;
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return url.protocol === "https:" || (url.protocol === "http:" && loopback);
  } catch {
    return false;
  }
}

/** Editing keeps the destination, provider and auth fixed, so only the fields that can change are checked. */
export function validateConnectionForm(
  draft: ConnectionDraft,
  options: { editing: boolean; existingIds: readonly string[]; storage: ConnectionStorage | null },
): ConnectionFormErrors {
  const errors: ConnectionFormErrors = {};
  if (!draft.label.trim()) errors.label = true;
  if (!options.editing) {
    if (!CONNECTION_ID_PATTERN.test(draft.id) || options.existingIds.includes(draft.id)) {
      errors.id = true;
    }
    if (!isAllowedBaseUrl(draft.baseUrl)) errors.baseUrl = true;
    if (!draft.apiKey.trim()) errors.apiKey = true;
  }
  if (draft.provider === "codex" && parseConnectionModels(draft.models).length === 0) {
    errors.models = true;
  }
  const writesKey = !options.editing || draft.apiKey.trim().length > 0;
  if (writesKey && options.storage === "private-file" && !draft.allowPrivateFile) {
    errors.privateFile = true;
  }
  return errors;
}

export function buildCreateAction(draft: ConnectionDraft): ProviderConnectionAction {
  return {
    kind: "create",
    id: draft.id,
    label: draft.label.trim(),
    provider: draft.provider,
    baseUrl: draft.baseUrl.trim(),
    auth: draft.auth,
    models: parseConnectionModels(draft.models),
    apiKey: draft.apiKey.trim(),
    allowPrivateFile: draft.allowPrivateFile,
  };
}

/** A blank key keeps the saved key; a typed key replaces it. */
export function buildUpdateAction(
  draft: ConnectionDraft,
  saved: { id: string; revision: string },
): ProviderConnectionAction {
  const apiKey = draft.apiKey.trim();
  return {
    kind: "update",
    id: saved.id,
    revision: saved.revision,
    label: draft.label.trim(),
    models: parseConnectionModels(draft.models),
    ...(apiKey ? { apiKey, allowPrivateFile: draft.allowPrivateFile } : {}),
  };
}
