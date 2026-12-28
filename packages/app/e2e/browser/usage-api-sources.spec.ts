import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { expect, test as baseTest } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { seedSidebarFooterPreferences } from "../support/helpers/sidebar-nav-settings";
import { installUsageReportsFixture } from "../support/helpers/usage-reports";
import {
  claudeAndCodexReports,
  openCompactSidebar,
  openUsageFromItem,
  openUsageOptions,
  closeUsageOptions,
  usageModal,
} from "../support/helpers/usage-sidebar-item";

const test = baseTest.extend({
  e2eDaemonEnvironment: [
    async ({ browserName: _browserName }, provide) => {
      const home = await mkdtemp(path.join(tmpdir(), "paseo-test-usage-"));
      const key = path.join(home, "master");
      try {
        await writeFile(key, randomBytes(32), { mode: 0o600 });
        await provide({
          HOME: home,
          CODEX_HOME: path.join(home, "codex"),
          CLAUDE_CONFIG_DIR: path.join(home, "claude"),
          PASEO_PROVIDER_KEY_FILE: key,
        });
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    },
    { scope: "worker" },
  ],
});

test("opens Add API source alongside the source toggles in a direct chat", async ({
  page,
}, testInfo) => {
  const agent = await seedMockAgentWorkspace({ repoPrefix: "usage-direct-", title: "Direct chat" });
  try {
    await seedSidebarFooterPreferences(page, [{ key: "usage", visible: true }]);
    await installUsageReportsFixture(page, { lists: [claudeAndCodexReports()] });
    await openAgentRoute(page, agent);
    await openUsageFromItem(page);
    await openUsageOptions(page);
    await expect(page.getByTestId("usage-options-api-sources")).toHaveCount(0);
    await expect(page.getByTestId("usage-options-connection-links")).toHaveCount(0);
    await expect(page.getByTestId("usage-options-sources")).toContainText("2 of 2");
    await page.getByTestId("usage-options-sources").click();
    await expect(
      page.locator('[data-testid^="usage-source-toggle-"]:visible').first(),
    ).toBeVisible();
    const add = page.getByTestId("usage-add-api-source");
    await expect(add).toBeVisible();
    await expect(add).toHaveAccessibleName("Add API source");
    await page.screenshot({ path: testInfo.outputPath("sources.png"), animations: "disabled" });
    await add.press("Enter");
    await expect(page.getByTestId("usage-api-source-form")).toBeVisible();
    await expect(page.getByText("No API sources yet.")).toHaveCount(0);
  } finally {
    await agent.cleanup();
  }
});

test("hovering an empty Sources list keeps the API source draft", async ({ page }) => {
  await seedSidebarFooterPreferences(page, [{ key: "usage", visible: true }]);
  await gotoAppShell(page);
  await openUsageFromItem(page);
  await openUsageOptions(page);
  const sources = page.getByTestId("usage-options-sources");
  await expect(sources).toHaveText("Sources");
  await page.getByTestId("usage-options-api-sources").click();
  const url = page.getByTestId("usage-api-source-base-url");
  await url.fill("https://gateway.example/unsaved");
  await page.clock.install();
  await sources.hover();
  await page.clock.fastForward(400);
  await expect(url).toHaveValue("https://gateway.example/unsaved");
});

for (const width of [390, 1280]) {
  test(`search and switch plan sources at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({
      colorScheme: width === 390 ? "dark" : "light",
      reducedMotion: "reduce",
    });
    await seedSidebarFooterPreferences(page, [{ key: "usage", visible: true }]);
    await gotoAppShell(page);
    if (width === 390)
      await page
        .getByRole("button", { name: /^(Open menu|打开菜单)$/ })
        .first()
        .click();
    await openUsageFromItem(page);
    await openUsageOptions(page);
    await page.getByTestId("usage-options-api-sources").click();
    const picker = page.getByTestId("usage-api-source-template");
    await picker.press("Enter");
    await page
      .getByPlaceholder(/Search|搜索/)
      .last()
      .fill("MiniMax");
    await expect(page.getByTestId("usage-api-source-minimax-global")).toBeVisible();
    await expect(page.getByTestId("usage-api-source-glm")).toHaveCount(0);
    await page.getByTestId("usage-api-source-minimax").click();
    const consent = page.getByTestId("usage-api-source-authorize");
    await expect(consent).toContainText(
      "api.minimax.cn/backend/account/token_plan/remains_percent",
    );
    await expect(page.getByTestId("usage-api-source-base-url")).toHaveCount(0);
    const key = page.getByTestId("usage-api-source-key");
    await key.fill("fixture-key");
    await consent.click();
    expect(await consent.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("plan.png") });
    await picker.click();
    await page.getByTestId("usage-api-source-tencent").click();
    await expect(key).toHaveValue("");
    await expect(page.getByTestId("usage-api-source-save")).toBeDisabled();
    await expect(page.getByTestId("usage-api-source-id")).toHaveAttribute("type", "password");
    await expect(consent).toContainText("DescribeTokenPlanPersonalPackage");
    expect(await consent.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("cloud.png") });
    await picker.click();
    await page.getByTestId("usage-api-source-baidu").click();
    await expect(page.getByTestId("usage-baidu-console")).toBeVisible();
    await expect(key).toHaveCount(0);
    await expect(consent).toHaveCount(0);
  });
}
async function checkConnectionLinks(
  page: Page,
  account: string,
  baseUrl: string,
  width: number,
  screenshotPath: string,
) {
  const client = await connectDaemonClient<DaemonClient>({ clientIdPrefix: "usage-links" });
  const id = "usage-test-" + width;
  try {
    const { connections } = await client.manageProviderConnections({
      kind: "create",
      provider: "codex",
      id,
      label: `Test ${width}`,
      baseUrl,
      auth: "bearer",
      apiKey: "fixture-launch-only",
      models: ["gpt-5.4"],
    });
    const state = await client.manageUsageSources({ kind: "list" });
    const source = state.sources.find((item) => item.label === account)!;
    await openUsageOptions(page);
    await page.getByTestId("usage-options-connection-links").click();
    const row = page.getByTestId(`usage-link-connection-${id}`);
    await expect(row).toContainText("No usage source linked");
    await row.click();
    await expect(page.getByTestId(`usage-link-source-${source.id}`)).toBeVisible();
    await page.screenshot({ path: screenshotPath });
    await page.getByTestId(`usage-link-source-${source.id}`).click();
    await expect(row).toContainText(account);
    expect(
      (await client.manageUsageSources({ kind: "list" })).sources.find(
        (item) => item.id === source.id,
      )?.connectionIds,
    ).toEqual([id]);
    await row.click();
    await page.getByTestId("usage-link-unlink").click();
    await expect(row).toContainText("No usage source linked");
    await closeUsageOptions(page);
    const connection = connections.find((item) => item.id === id)!;
    await client.manageProviderConnections({ kind: "remove", id, revision: connection.revision });
  } finally {
    await client.close();
  }
}

for (const { width, mode } of [
  { width: 1280, mode: "sub2api" },
  { width: 390, mode: "sub2api" },
  { width: 1280, mode: "quota" },
  { width: 390, mode: "quota" },
  { width: 1280, mode: "upstream" },
  { width: 390, mode: "upstream" },
] as const) {
  test(`add, refresh and remove the ${mode} usage source at ${width}px`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(100_000);
    const calls: string[] = [];
    const server = createServer((req, res) => {
      calls.push(req.url ?? "");
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url === "/first/v1/usage") {
        res.end(JSON.stringify({ error: req.headers.authorization }));
        return;
      }
      const spent = calls.length === 2 ? 3 : 6;
      if (req.url === "/team/v1/me/quota") {
        res.end(
          JSON.stringify({
            object: "api_key_quota",
            usd: { limit: 20, used: 4, remaining: 16 },
            windows: {
              "5h": { used: spent, limit: 10, remaining: 10 - spent },
              "7d": { used: 8, limit: 20, remaining: 12 },
            },
          }),
        );
        return;
      }
      if (mode === "upstream") {
        res.end(
          JSON.stringify({
            unit: "percent_used",
            five_hour: {
              utilization: spent * 10,
              resets_at: new Date(Date.now() + 7_200_000).toISOString(),
            },
            seven_day: {
              utilization: 40,
              resets_at: new Date(Date.now() + 345_600_000).toISOString(),
            },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          mode: "quota_limited",
          rate_limits: [
            { window: "5h", used: spent, limit: 10 },
            { window: "7d", used: 4, limit: 10 },
          ],
          quota: { unit: "USD", used: 4, limit: 20, remaining: 16 },
        }),
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    const base = `http://127.0.0.1:${address.port}`;
    const account = `Gateway ${mode} ${width}`;
    try {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({
        reducedMotion: "reduce",
        colorScheme: width === 390 ? "dark" : "light",
      });
      await seedSidebarFooterPreferences(page, [{ key: "usage", visible: true }]);
      await gotoAppShell(page);
      if (width === 390) await openCompactSidebar(page);
      await openUsageFromItem(page);
      const manage = async () => {
        await openUsageOptions(page);
        await page.getByTestId("usage-options-api-sources").click();
      };
      if (mode === "sub2api") {
        await openUsageOptions(page);
        const sources = page.getByTestId("usage-options-sources");
        await expect(sources).toHaveText("Sources");
        await sources.click();
        await page.getByTestId("usage-add-api-source").click();
      } else {
        await manage();
      }
      const url = page.getByTestId("usage-api-source-base-url");
      const key = page.getByTestId("usage-api-source-key");
      const save = page.getByTestId("usage-api-source-save");
      const authorize = page.getByTestId("usage-api-source-authorize");
      await page.getByTestId("usage-api-source-label").fill(account);
      await url.fill(base + "/first");
      await expect(key).toHaveAttribute("type", "password");
      await key.fill("fixture-example-only");
      await expect(save).toBeDisabled();
      await authorize.click();
      await expect(save).toBeEnabled();
      expect(calls).toEqual([]);
      await save.click();
      const problem = page.getByTestId("usage-api-source-error");
      await expect(problem).toContainText("supported usage response");
      await expect(problem).not.toContainText("fixture-example-only");
      await url.fill(base + "/team");
      await expect(save).toBeDisabled();
      await expect(authorize).toContainText(base + "/team/v1/usage");
      expect(calls).toEqual(["/first/v1/usage"]);
      if (mode !== "sub2api") {
        await page.getByTestId("usage-api-source-template").click();
        await page.getByTestId("usage-api-source-vm2api").click();
        await expect(authorize).toContainText(base + "/team/v1/me/quota");
        await expect(page.getByText(/Recommended\. Shows 5-hour/)).toBeAttached();
        await url.fill(base + "/api/panel");
        await expect(authorize).toHaveCount(0);
        await expect(save).toBeDisabled();
        await url.fill(base + "/team");
        await authorize.click();
        await expect(save).toBeEnabled();
        await page.getByTestId("usage-api-source-upstream").click();
        await expect(save).toBeDisabled();
        await expect(authorize).toContainText(base + "/team/v1/usage");
        await expect(page.getByText(/account can change on refresh/)).toBeAttached();
        if (mode === "quota") {
          await page.getByTestId("usage-api-source-quota").click();
          await expect(authorize).toContainText(base + "/team/v1/me/quota");
        }
        await page.getByTestId("usage-api-source-template").scrollIntoViewIfNeeded();
        await page.screenshot({ path: testInfo.outputPath("mode.png") });
      }
      await authorize.press("Space");
      await expect(save).toBeEnabled();
      await page.screenshot({ path: testInfo.outputPath("authorize.png") });
      await save.click();
      await expect(key).toHaveValue("");
      if (mode === "sub2api") {
        await expect(page.getByTestId("usage-api-source-success")).toContainText(
          "API source added",
        );
        await expect(page.getByRole("button", { name: "Remove", exact: true })).toHaveCount(0);
      } else {
        await expect(page.getByText(account, { exact: true }).first()).toBeAttached();
      }
      await closeUsageOptions(page);
      const card = usageModal(page)
        .locator('[data-testid^="usage-report-managed."]')
        .filter({ hasText: account });
      await expect(card).toBeVisible();
      await expect(card).toContainText("30%");
      await expect(card).toContainText("40%");
      if (mode === "upstream") {
        await expect(card).toContainText("vm2api");
        await expect(card).not.toContainText("$");
        await expect(card).toContainText(/resets/i);
      } else {
        await expect(card).toContainText("$");
        if (mode === "quota") {
          await expect(card).toContainText("$3.00 / $10.00");
          await expect(card).toContainText("$8.00 / $20.00");
          await expect(card).toContainText("$16.00");
        }
      }
      await page.screenshot({ path: testInfo.outputPath("report.png") });
      const route = mode === "quota" ? "/team/v1/me/quota" : "/team/v1/usage";
      expect(calls).toEqual(["/first/v1/usage", route]);
      await card.getByTestId("usage-refresh").click();
      await expect(card).toContainText("60%");
      if (mode === "quota")
        await checkConnectionLinks(page, account, base, width, testInfo.outputPath("links.png"));
      await manage();
      await expect(key).toHaveValue("");
      page.once("dialog", (dialog) => void dialog.accept());
      await page.getByRole("button", { name: "Remove", exact: true }).click();
      await expect(page.getByRole("button", { name: "Remove", exact: true })).toHaveCount(0);
      await closeUsageOptions(page);
      await expect(card).toHaveCount(0);
      expect(calls).toEqual(["/first/v1/usage", route, route]);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
}
