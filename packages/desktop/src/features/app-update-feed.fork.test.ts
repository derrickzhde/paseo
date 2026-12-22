// Fork-owned guard. Upstream does not have this file, so an upstream merge that
// brings its own update feed back fails here instead of shipping silently.
// See "Desktop update feed" in docs/fork-maintenance.md.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AppUpdater } from "electron-updater";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { configureAppUpdateFeed } from "./app-update-feed";
import type { AppReleaseChannel } from "./app-update-types";

const packagesRoot = fileURLToPath(new URL("../../../", import.meta.url));

/** The `publish` block of electron-builder.yml, which electron-builder packages as app-update.yml. */
function packagedUpdateConfig(): string {
  const config = readFileSync(path.join(packagesRoot, "desktop/electron-builder.yml"), "utf8");
  const publish = /^publish:\r?\n((?: {2}.*\r?\n)+)/m.exec(config);
  if (!publish) throw new Error("electron-builder.yml has no publish block");
  return publish[1].replace(/^ {2}/gm, "");
}

function shippedSources(): string[] {
  return ["app", "cli", "desktop", "server"].flatMap((name) =>
    readdirSync(path.join(packagesRoot, name, "src"), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.(test|spec|e2e)\.tsx?$/.test(file))
      .map((file) => path.join(name, "src", file)),
  );
}

let userDataPath = "";

beforeEach(() => {
  userDataPath = mkdtempSync(path.join(os.tmpdir(), "paseo-fork-update-feed-"));
  writeFileSync(path.join(userDataPath, "app-update.yml"), packagedUpdateConfig());
});

afterEach(() => {
  rmSync(userDataPath, { recursive: true, force: true });
});

class RecordingUpdater extends AppUpdater {
  readonly requestedUrls: string[] = [];

  constructor(tag: string) {
    super(null, {
      version: "0.22.4",
      name: "Paseo",
      isPackaged: true,
      appUpdateConfigPath: path.join(userDataPath, "app-update.yml"),
      userDataPath,
      baseCachePath: userDataPath,
      whenReady: () => Promise.resolve(),
      relaunch: () => undefined,
      quit: () => undefined,
      onQuit: () => undefined,
    });
    this.logger = null;
    this.autoDownload = false;
    const version = tag.slice(1);
    Reflect.set(this, "_testOnlyOptions", { platform: "darwin" });
    Reflect.set(this, "httpExecutor", {
      request: async (options: { protocol: string; hostname: string; path: string }) => {
        const url = `${options.protocol}//${options.hostname}${options.path}`;
        this.requestedUrls.push(url);
        if (url.endsWith(".atom")) {
          return `<feed><entry><title>${tag}</title><link href="https://github.com/tag/${tag}"/><content>-</content></entry></feed>`;
        }
        if (url.endsWith("/latest")) return JSON.stringify({ tag_name: tag });
        return `version: ${version}\nfiles:\n  - url: Paseo-${version}-arm64.zip\n    sha512: c2hh\n`;
      },
    });
  }

  protected async doDownloadUpdate({
    updateInfoAndProvider: { info, provider },
  }: {
    updateInfoAndProvider: {
      info: unknown;
      provider: { resolveFiles(info: unknown): { url: URL }[] };
    };
  }): Promise<string[]> {
    return provider.resolveFiles(info).map((file) => file.url.href);
  }

  quitAndInstall(): void {}
}

describe("fork desktop update feed", () => {
  it.each<{ channel: AppReleaseChannel; tag: string; manifest: string }>([
    { channel: "stable", tag: "v0.22.5", manifest: "latest-mac.yml" },
    { channel: "nightly", tag: "v0.22.5-nightly.20261223.1", manifest: "nightly-mac.yml" },
  ])("checks and downloads $channel only from derrickzhde/paseo", async (release) => {
    const updater = new RecordingUpdater(release.tag);
    configureAppUpdateFeed(updater, release.channel);

    const result = await updater.checkForUpdates();
    const downloads = await updater.downloadUpdate(result?.cancellationToken);

    const releases = "https://github.com/derrickzhde/paseo/releases";
    expect(result?.isUpdateAvailable).toBe(true);
    expect(updater.requestedUrls).toContain(
      `${releases}/download/${release.tag}/${release.manifest}`,
    );
    expect(downloads).toEqual([
      `${releases}/download/${release.tag}/Paseo-${release.tag.slice(1)}-arm64.zip`,
    ]);
    for (const url of updater.requestedUrls) {
      expect(url.startsWith(releases)).toBe(true);
    }
  });

  it("names no upstream release source in shipped code", () => {
    const upstreamReleaseSource =
      /getpaseo\/paseo\/releases|owner:\s*["'`]getpaseo["'`]|paseo\.sh\/download/;
    const offenders = shippedSources().filter((file) =>
      upstreamReleaseSource.test(readFileSync(path.join(packagesRoot, file), "utf8")),
    );

    expect(offenders).toEqual([]);
  });
});
