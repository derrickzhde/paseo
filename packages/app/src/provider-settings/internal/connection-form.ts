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
