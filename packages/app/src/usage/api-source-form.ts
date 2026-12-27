import {
  usageSourceEndpoint,
  type UsageSourceTemplate,
  type Vm2apiUsageMode,
} from "@getpaseo/protocol/messages";

import { isUsagePlan, usageCloudAction, usagePlans } from "@getpaseo/protocol/usage-plans";

export type ApiSourceStorage = "keyring" | "external" | "private-file";

export interface ApiSourceDraft {
  template: UsageSourceTemplate | "baidu";
  accessKeyId?: string;
  vm2apiMode?: Vm2apiUsageMode;
  label: string;
  baseUrl: string;
  apiKey: string;
  authorized: boolean;
  allowPrivateFile: boolean;
}

export type ApiSourceField =
  | "accessKeyId"
  | "label"
  | "baseUrl"
  | "apiKey"
  | "authorization"
  | "privateFile";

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
  if (draft.template === "baidu") return null;
  return usageSourceEndpoint(draft.template, draft.baseUrl.trim(), draft.vm2apiMode);
}

/** Applies a patch. Changing the template, endpoint or key drops the authorization for the old one. */
export function updateApiSourceDraft(
  draft: ApiSourceDraft,
  patch: Partial<ApiSourceDraft>,
): ApiSourceDraft {
  const next = { ...draft, ...patch };
  if (next.template !== draft.template) {
    next.vm2apiMode = next.template === "vm2api" ? "quota" : undefined;
    if (isUsagePlan(next.template) || isUsagePlan(draft.template) || next.template === "baidu") {
      next.baseUrl = isUsagePlan(next.template) ? usagePlans[next.template].endpoint : "";
      next.apiKey = "";
      next.accessKeyId = undefined;
    }
  }
  const retarget =
    next.template !== draft.template ||
    next.vm2apiMode !== draft.vm2apiMode ||
    next.accessKeyId !== draft.accessKeyId ||
    next.apiKey !== draft.apiKey ||
    apiSourceEndpoint(next) !== apiSourceEndpoint(draft);
  return retarget ? { ...next, authorized: false, allowPrivateFile: false } : next;
}

export function validateApiSourceDraft(
  draft: ApiSourceDraft,
  storage: ApiSourceStorage | null = null,
): Partial<Record<ApiSourceField, string>> {
  const errors: Partial<Record<ApiSourceField, string>> = {};
  const endpoint = apiSourceEndpoint(draft);
  if (draft.label.trim().length > 100) errors.label = "label";
  if (
    usageCloudAction(draft.template) &&
    !/^[A-Za-z0-9_-]{1,256}$/.test(draft.accessKeyId?.trim() ?? "")
  )
    errors.accessKeyId = "accessKeyId";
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
