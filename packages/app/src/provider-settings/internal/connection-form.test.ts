import { describe, expect, it } from "vitest";
import {
  buildCreateAction,
  buildUpdateAction,
  parseConnectionModels,
  validateConnectionForm,
  type ConnectionDraft,
} from "./connection-form";

const created: ConnectionDraft = {
  provider: "codex",
  auth: "bearer",
  id: "my-api",
  label: "My API",
  baseUrl: "https://api.example.com",
  models: "model-a",
  apiKey: "sk-test",
  allowPrivateFile: false,
};
const create = { editing: false, existingIds: [], storage: "keyring" as const };

describe("provider connection form", () => {
  it("normalizes model lists", () =>
    expect(parseConnectionModels(" a, b, a ,, ")).toEqual(["a", "b"]));

  it("accepts a valid create and rejects bad ID, URL, duplicate ID and missing key", () => {
    expect(validateConnectionForm(created, create)).toEqual({});
    expect(validateConnectionForm({ ...created, id: "Bad_ID" }, create)).toHaveProperty("id");
    expect(validateConnectionForm(created, { ...create, existingIds: ["my-api"] })).toHaveProperty(
      "id",
    );
    expect(
      validateConnectionForm({ ...created, baseUrl: "http://api.example.com" }, create),
    ).toHaveProperty("baseUrl");
    expect(
      validateConnectionForm({ ...created, baseUrl: "http://localhost:1234" }, create),
    ).toEqual({});
    expect(validateConnectionForm({ ...created, apiKey: "  " }, create)).toHaveProperty("apiKey");
  });

  it("requires Codex models but not Claude models", () => {
    expect(validateConnectionForm({ ...created, models: "" }, create)).toHaveProperty("models");
    expect(
      validateConnectionForm(
        { ...created, provider: "claude", auth: "api-key", models: "" },
        create,
      ),
    ).toEqual({});
  });

  it("requires explicit private-file opt-in when that is where the key would be stored", () => {
    const privateFile = { ...create, storage: "private-file" as const };
    expect(validateConnectionForm(created, privateFile)).toHaveProperty("privateFile");
    expect(validateConnectionForm({ ...created, allowPrivateFile: true }, privateFile)).toEqual({});
  });

  it("edit ignores fixed fields and checks the key only when one is typed", () => {
    const edit = { editing: true, existingIds: [], storage: "private-file" as const };
    const draft = { ...created, id: "Changed ID", baseUrl: "", apiKey: "" };
    expect(validateConnectionForm(draft, edit)).toEqual({});
    expect(validateConnectionForm({ ...draft, apiKey: "new" }, edit)).toHaveProperty("privateFile");
  });

  it("builds create and update actions, keeping the saved key on a blank edit", () => {
    expect(buildCreateAction({ ...created, label: " My API ", models: "a, a,b" })).toEqual({
      kind: "create",
      id: "my-api",
      label: "My API",
      provider: "codex",
      baseUrl: "https://api.example.com",
      auth: "bearer",
      models: ["a", "b"],
      apiKey: "sk-test",
      allowPrivateFile: false,
    });
    expect(
      buildUpdateAction({ ...created, apiKey: "" }, { id: "my-api", revision: "r1" }),
    ).not.toHaveProperty("apiKey");
    expect(
      buildUpdateAction(
        { ...created, apiKey: "new", allowPrivateFile: true },
        {
          id: "my-api",
          revision: "r1",
        },
      ),
    ).toMatchObject({ kind: "update", revision: "r1", apiKey: "new", allowPrivateFile: true });
  });
});
