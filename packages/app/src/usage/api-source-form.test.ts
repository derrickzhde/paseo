import { describe, expect, it } from "vitest";
import type { ManagedUsageSource, ProviderConnection } from "@getpaseo/protocol/messages";
import {
  apiSourceErrorCode,
  apiSourceEndpoint,
  connectionNames,
  initialApiSourceDraft,
  linkedConnections,
  updateApiSourceDraft,
  validateApiSourceDraft,
  type ApiSourceDraft,
} from "./api-source-form";

function connection(id: string, label: string): ProviderConnection {
  return {
    id,
    label,
    provider: "codex",
    baseUrl: "https://api.example",
    auth: "api-key",
    models: [],
    enabled: true,
    hasApiKey: true,
    revision: "1",
  };
}

const source: ManagedUsageSource = {
  id: "src-1",
  label: "Team",
  template: "sub2api",
  connectionIds: ["conn-a"],
  endpoint: "https://usage.example/v1/usage",
};

const draft: ApiSourceDraft = {
  template: "sub2api",
  label: "",
  baseUrl: "https://usage.example",
  apiKey: "secret-test-key",
  authorized: true,
  allowPrivateFile: false,
};

describe("API source form", () => {
  it("previews the protocol endpoint and requires explicit authorization", () => {
    expect(apiSourceEndpoint(draft)).toBe("https://usage.example/v1/usage");
    expect(validateApiSourceDraft({ ...draft, authorized: false })).toEqual({
      authorization: "authorization",
    });
  });

  it("rejects invalid endpoints and non-printable keys", () => {
    expect(validateApiSourceDraft({ ...draft, baseUrl: "http://usage.example" }).baseUrl).toBe(
      "baseUrl",
    );
    expect(validateApiSourceDraft({ ...draft, apiKey: "bad\nkey" }).apiKey).toBe("apiKey");
  });

  it("accepts loopback HTTP and provider templates", () => {
    expect(apiSourceEndpoint({ ...draft, baseUrl: "http://localhost:3000" })).toBe(
      "http://localhost:3000/v1/usage",
    );
    expect(
      apiSourceEndpoint({ ...draft, template: "openrouter", baseUrl: "https://openrouter.ai/api" }),
    ).toBe("https://openrouter.ai/api/v1/credits");
  });

  it("drops authorization when the endpoint changes", () => {
    const next = updateApiSourceDraft(draft, { baseUrl: "https://other.example" });
    expect(next.authorized).toBe(false);
    expect(validateApiSourceDraft(next)).toEqual({ authorization: "authorization" });
  });

  it("drops authorization when the template or key changes", () => {
    expect(updateApiSourceDraft(draft, { template: "codex" }).authorized).toBe(false);
    expect(
      updateApiSourceDraft({ ...draft, allowPrivateFile: true }, { apiKey: "another-key" }),
    ).toMatchObject({ authorized: false, allowPrivateFile: false });
  });

  it("defaults vm2api to quota and clears consent when changing mode or leaving the template", () => {
    const quota = updateApiSourceDraft(draft, { template: "vm2api" });
    expect(quota.vm2apiMode).toBe("quota");
    expect(apiSourceEndpoint(quota)).toBe("https://usage.example/v1/me/quota");
    const upstream = updateApiSourceDraft(
      { ...quota, authorized: true, allowPrivateFile: true },
      { vm2apiMode: "upstream" },
    );
    expect(upstream).toMatchObject({ authorized: false, allowPrivateFile: false });
    expect(apiSourceEndpoint(upstream)).toBe("https://usage.example/v1/usage");
    const other = updateApiSourceDraft({ ...upstream, authorized: true }, { template: "sub2api" });
    expect(other.vm2apiMode).toBeUndefined();
    expect(other.authorized).toBe(false);
    expect(apiSourceEndpoint(other)).toBe(apiSourceEndpoint(upstream));
    expect(updateApiSourceDraft(other, { template: "vm2api" }).vm2apiMode).toBe("quota");
  });

  it("keeps authorization for label edits and for re-authorizing the same endpoint", () => {
    expect(updateApiSourceDraft(draft, { label: "Team" }).authorized).toBe(true);
    expect(
      updateApiSourceDraft({ ...draft, allowPrivateFile: true }, { baseUrl: draft.baseUrl + "/" }),
    ).toMatchObject({ authorized: false, allowPrivateFile: false });
    const unauthorized = updateApiSourceDraft(draft, { authorized: false });
    expect(updateApiSourceDraft(unauthorized, { authorized: true }).authorized).toBe(true);
  });

  it("requires plaintext consent only for private-file storage", () => {
    const unconsented = { ...draft, allowPrivateFile: false };
    expect(validateApiSourceDraft(unconsented, "keyring")).toEqual({});
    expect(validateApiSourceDraft(unconsented, "private-file")).toEqual({
      privateFile: "privateFile",
    });
    expect(validateApiSourceDraft({ ...draft, allowPrivateFile: true }, "private-file")).toEqual(
      {},
    );
  });

  it("prefills the connection base URL on vm2api quota, or sub2api without vm2api", () => {
    expect(initialApiSourceDraft("https://api.example", true)).toMatchObject({
      template: "vm2api",
      vm2apiMode: "quota",
      baseUrl: "https://api.example",
      apiKey: "",
      authorized: false,
    });
    expect(initialApiSourceDraft(null, false)).toMatchObject({
      template: "sub2api",
      vm2apiMode: undefined,
      baseUrl: "",
    });
  });

  it("matches linked connections by ID and names a duplicate label with its ID", () => {
    const connections = [connection("conn-a", "Work"), connection("conn-b", "Work")];
    expect(linkedConnections(source, connections).map((entry) => entry.id)).toEqual(["conn-a"]);
    expect(connectionNames(connections)).toEqual(["Work (conn-a)", "Work (conn-b)"]);
    expect(connectionNames([connection("conn-c", "Home")])).toEqual(["Home"]);
  });

  it("maps only known daemon codes and treats everything else as generic", () => {
    expect(apiSourceErrorCode(new Error("unsupported"))).toBe("unsupported");
    expect(apiSourceErrorCode(new Error("credentials"))).toBe("credentials");
    expect(apiSourceErrorCode(new Error("storage"))).toBe("storage");
    expect(apiSourceErrorCode(new Error("unreachable"))).toBe("unreachable");
    expect(apiSourceErrorCode(new Error("invalid"))).toBe("invalid");
    expect(apiSourceErrorCode(new Error("Bearer sk-leaked"))).toBe("generic");
    expect(apiSourceErrorCode("unsupported")).toBe("generic");
  });
});
