import { randomBytes } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test as base } from "../support/fixtures";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { seedWorkspace } from "../support/helpers/seed-client";
import { openCommandCenter } from "../support/helpers/command-center";
import { gotoWorkspace, clickNewChat } from "../support/helpers/launcher";
import { waitForDraftComposer } from "../support/helpers/command-center-agent-controls";
import {
  openModelPicker,
  closeModelPicker,
  selectModelRow,
} from "../support/helpers/agent-profiles";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { getServerId } from "../support/helpers/server-id";
import { openSettingsHost, expectHostProvidersCard } from "../support/helpers/settings";

// Keep fixture keys out of the developer's OS keyring.
const test = base.extend({
  e2eDaemonEnvironment: [
    async ({ browserName: _browserName }, provide) => {
      const root = await mkdtemp(path.join(tmpdir(), "paseo-e2e-connection-"));
      const keyFile = path.join(root, "master");
      try {
        await writeFile(keyFile, randomBytes(32), { mode: 0o600 });
        await provide({
          HOME: root,
          CLAUDE_CONFIG_DIR: path.join(root, "claude"),
          CODEX_HOME: path.join(root, "codex"),
          PASEO_PROVIDER_KEY_FILE: keyFile,
        });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    { scope: "worker" },
  ],
});

for (const width of [1280, 390]) {
  test(`manage a provider connection without redisplaying its key at ${width}px`, async ({
    page,
  }, testInfo) => {
    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHost(page, getServerId());
    await expectHostProvidersCard(page, getServerId());
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({
      reducedMotion: "reduce",
      colorScheme: width === 390 ? "dark" : "light",
    });
    await expect(page.getByTestId("provider-connections-open")).toHaveCount(0);
    await page.getByTestId("provider-list-add-row").click();
    await page.getByTestId("provider-connections-open").click();
    await page.getByTestId("provider-connections-add").click();
    const form = page.getByTestId("provider-connections-form");
    const id = `work-${width}`;
    const connectionId = form.getByLabel("Connection ID", { exact: true });
    const label = form.getByLabel("Label", { exact: true });
    await label.fill(`Work ${width}`);
    await expect(connectionId).toHaveValue(id);
    await connectionId.fill("claude");
    await form.getByLabel("Base URL", { exact: true }).fill("http://127.0.0.1:9");
    await form.getByLabel("Models", { exact: true }).fill("test-model");
    const key = form.getByLabel("API key or token", { exact: true });
    await expect(key).toHaveAttribute("type", "password");
    await page.screenshot({ path: testInfo.outputPath("add.png") });
    await key.fill("fixture-only-token");
    // A built-in provider reserves this ID even when no managed connections exist.
    await page.getByTestId("provider-connection-save").click();
    await expect(page.getByTestId("provider-connections-error")).toContainText(
      "Choose a different connection ID",
    );
    await connectionId.fill(id);
    await page.getByTestId("provider-connection-save").click();
    const row = page.getByTestId(`provider-connection-${id}`);
    const details = page.getByTestId("provider-connection-details");
    await expect(details).toBeVisible();
    await expect(page.getByTestId(`provider-row-${id}`)).toHaveCount(0);
    await expect(page.getByTestId("provider-connection-usage")).toContainText("Not linked");
    await page.screenshot({ path: testInfo.outputPath("details.png") });
    await page.getByTestId("provider-connection-usage").click();
    await page.getByTestId("usage-account-add").click();
    await expect(page.getByTestId("usage-api-source-form")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByTestId("usage-account-skip").click();
    await page.getByTestId("provider-connection-edit").click();
    await expect(key).toHaveCount(0);
    await label.fill(`Updated ${width}`);
    await page.getByTestId("provider-connection-save").click();
    await expect(details).toBeVisible();
    await page.getByTestId("provider-connection-edit").click();
    await page.getByTestId("provider-connection-replace").click();
    await expect(key).toHaveValue("");
    await expect(label).toHaveValue(`Updated ${width}`);
    await key.fill("fixture-replacement-token");
    await page.getByTestId("provider-connection-save").click();
    await expect(details).toBeVisible();
    await expect(page.getByText("fixture-replacement-token")).toHaveCount(0);
    await page.getByTestId("sheet-header-back").last().click();
    await expect(row).toContainText(`Updated ${width}`);
    await page.screenshot({ path: testInfo.outputPath("list.png") });
    await row.click();
    await page.getByTestId("provider-connection-test").click();
    await expect(page.getByTestId("provider-connections-error")).toBeVisible();
    page.once("dialog", (dialog) => {
      expect(dialog.message()).toContain(`Updated ${width}`);
      void dialog.accept();
    });
    await page.getByTestId("provider-connection-remove").click();
    await expect(form).toBeHidden();
    await expect(page.getByTestId(`provider-row-${id}`)).toHaveCount(0);
    await expect(row).toHaveCount(0);
    await expect(page.getByTestId("provider-connections-notice")).toBeVisible();
  });
}

test("only explicit connection launches use the gateway and leave ordinary drafts alone", async ({
  page,
}, info) => {
  const workspace = await seedWorkspace({ repoPrefix: "connection-draft", git: false });
  const client = await connectDaemonClient<DaemonClient>({ clientIdPrefix: "draft-isolation" });
  const id = "studio-test";
  const trigger = page.getByTestId("combined-model-selector").filter({ visible: true }).first();
  const preferences = () =>
    page.evaluate(() => localStorage.getItem("@paseo:create-agent-preferences"));
  try {
    await client.manageProviderConnections({
      kind: "create",
      provider: "codex",
      id,
      label: "Studio",
      baseUrl: "http://127.0.0.1:9/v1",
      auth: "bearer",
      apiKey: "test-launch",
      models: ["gpt-5.4", "gpt-5.3-codex"],
    });
    await gotoWorkspace(page, workspace.workspaceId);
    await clickNewChat(page);
    await waitForDraftComposer(page);
    await expect(trigger).toBeVisible();
    await openModelPicker(page);
    await expect(page.getByTestId("model-provider-" + id)).toHaveCount(0);
    await expect(page.getByTestId("model-row-" + id + "-gpt-5.4")).toHaveCount(0);
    await closeModelPicker(page);
    const before = await preferences();
    const initial = await trigger.innerText();
    const panel = await openCommandCenter(page);
    const action = panel.getByText(/Use API connection · Studio/);
    await expect(action).toHaveCount(0);
    await panel.getByTestId("command-center-input").fill("Use API connection");
    await action.click({ timeout: 12000 });
    await expect(trigger).toContainText("Studio");
    await expect(trigger).toContainText("gpt-5.4");
    await page.screenshot({ path: info.outputPath("draft.png") });
    await openModelPicker(page);
    await expect(page.getByTestId("model-provider-mock")).toHaveCount(0);
    await selectModelRow(page, { provider: id, modelId: "gpt-5.3-codex" });
    await expect(trigger).toContainText("gpt-5.3-codex");
    await clickNewChat(page);
    await waitForDraftComposer(page);
    await expect(trigger).toHaveText(initial);
    expect(await preferences()).toBe(before);
    await openSettings(page);
    await openSettingsHost(page, getServerId());
    await expectHostProvidersCard(page, getServerId());
    await page.getByTestId("provider-list-add-row").click();
    await page.getByTestId("provider-connections-open").click();
    await page.getByTestId("provider-connection-" + id).click();
    await page.getByTestId("provider-connection-launch").click();
    await expect(trigger).toContainText("Studio");
    expect(await preferences()).toBe(before);
  } finally {
    await client.close();
    await workspace.cleanup();
  }
});
