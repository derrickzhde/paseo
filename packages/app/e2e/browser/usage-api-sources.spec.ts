import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { expect, test as baseTest } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { openSettingsHost, expectHostProvidersCard } from "../support/helpers/settings";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import { parseWsJsonFrame } from "../support/helpers/ws-frames";
import { getServerId } from "../support/helpers/server-id";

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
      if (req.url?.startsWith("/first/")) {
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
    const client = await connectDaemonClient<DaemonClient>({ clientIdPrefix: "usage-links" });
    const id = "test-" + mode + "-" + width;
    const back = () => page.getByTestId("sheet-header-back").last().click();
    try {
      await client.manageProviderConnections({
        kind: "create",
        provider: "codex",
        id,
        label: `Work ${width}`,
        baseUrl: base,
        auth: "bearer",
        apiKey: "fixture-launch-only",
        models: ["gpt-5.4"],
      });
      // Fail only the first link. The successful Add must never be replayed by Retry.
      const exerciseRetry = mode === "quota" && width === 1280;
      if (exerciseRetry) {
        let failed = false;
        await page.routeWebSocket(daemonWsRoutePattern(), (socket) => {
          const host = socket.connectToServer();
          socket.onMessage((frame) => {
            const envelope = parseWsJsonFrame(frame) as {
              type?: string;
              message?: { type?: string; requestId?: string; action?: { kind?: string } };
            } | null;
            const request = envelope?.message;
            if (
              !failed &&
              envelope?.type === "session" &&
              request?.type === "usage.sources.manage.request" &&
              request.action?.kind === "link"
            ) {
              failed = true;
              socket.send(
                JSON.stringify({
                  type: "session",
                  message: {
                    type: "usage.sources.manage.response",
                    payload: { requestId: request.requestId, error: "storage", result: null },
                  },
                }),
              );
            } else host.send(frame);
          });
        });
      }
      await gotoAppShell(page);
      await openSettings(page);
      await openSettingsHost(page, getServerId());
      await expectHostProvidersCard(page, getServerId());
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({
        reducedMotion: "reduce",
        colorScheme: width === 390 ? "dark" : "light",
      });
      await page.getByTestId("provider-list-add-row").click();
      await page.getByTestId("provider-connections-open").click();
      await page.getByTestId(`provider-connection-${id}`).click();
      const usage = page.getByTestId("provider-connection-usage");
      await usage.click();
      await page.getByTestId("usage-account-add").click();
      const url = page.getByTestId("usage-api-source-base-url");
      const key = page.getByTestId("usage-api-source-key");
      const save = page.getByTestId("usage-api-source-save");
      const authorize = page.getByTestId("usage-api-source-authorize");
      await expect(url).toHaveValue(base);
      await expect(key).toHaveValue("");
      await expect(authorize).toContainText(base + "/v1/me/quota");
      if (mode === "sub2api") await page.getByText("Sub2API", { exact: true }).last().click();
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
      await expect(authorize).toContainText(
        base + (mode === "sub2api" ? "/team/v1/usage" : "/team/v1/me/quota"),
      );
      expect(calls).toEqual([mode === "sub2api" ? "/first/v1/usage" : "/first/v1/me/quota"]);
      if (mode !== "sub2api") {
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
      await expect(key).toHaveCount(0);
      if (exerciseRetry) {
        await expect(page.getByTestId("usage-api-source-error")).toContainText("saved account");
        await page.getByTestId("usage-account-retry-link").click();
      }
      await expect(usage).toContainText(account);
      const state = await client.manageUsageSources({ kind: "list" });
      const source = state.sources.find((s) => s.label === account)!;
      expect(source.connectionIds).toEqual([id]);
      await page.getByTestId("provider-connection-report").click();
      const card = page.getByTestId(`usage-report-managed.${source.id}:account`);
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
      expect(calls).toEqual([mode === "sub2api" ? "/first/v1/usage" : "/first/v1/me/quota", route]);
      await card.getByTestId("usage-refresh").click();
      await expect(card).toContainText("60%");
      await back();
      await usage.click();
      await page.getByTestId("usage-account-unlink").click();
      await expect(page.getByTestId("usage-account-unlink")).toBeHidden();
      await page.getByTestId(`usage-account-${source.id}`).click();
      await page.screenshot({ path: testInfo.outputPath("link.png") });
      await page.getByTestId("usage-account-link").click();
      await expect(usage).toContainText(account);
      await back();
      await page.getByTestId("provider-usage-accounts").click();
      await expect(page.getByTestId(`usage-account-${source.id}`)).toContainText(`Work ${width}`);
      page.once("dialog", (dialog) => {
        expect(dialog.message()).toContain(`Work ${width}`);
        void dialog.accept();
      });
      await page.getByTestId(`usage-account-remove-${source.id}`).click();
      await expect(page.getByTestId(`usage-account-${source.id}`)).toHaveCount(0);
      await back();
      await page.getByTestId(`provider-connection-${id}`).click();
      await expect(usage).toContainText("Not linked");
      expect(calls).toEqual([
        mode === "sub2api" ? "/first/v1/usage" : "/first/v1/me/quota",
        route,
        route,
      ]);
    } finally {
      await client.close();
      server.close();
      server.closeAllConnections();
    }
  });
}
