import { appendFileSync, readFileSync } from "node:fs";
import { isMainModule } from "./is-main-module.mjs";
import { parseReleaseVersion } from "./release-version-utils.mjs";
import { getNativeReleaseVersion } from "../packages/app/native-release-version.js";

const owner = "changsha-huanhui-yingchen-network-technology-coltd";
const projectId = "da350ba0-4719-4262-8674-a01eb9449336";
const bundleId = "com.halocloudnet.paseo";

// Read only the iOS meter behind eas account:usage and signing metadata. The
// preflight runs without installing dependencies or downloading private keys.
export const checkQuery = `
  query TestFlightPreflight($project: String!, $date: DateTime!, $bundle: String!, $build: String!) {
    meActor { __typename }
    app {
      byId(appId: $project) {
        slug
        ownerAccount {
          name
          viewerUserPermission { role }
          usageMetrics {
            byBillingPeriod(date: $date, service: BUILDS) {
              billingPeriod { start end }
              planMetrics {
                serviceMetric metricType
                platformBreakdown { ios { value limit } }
              }
            }
          }
        }
        iosAppCredentials {
          appleAppIdentifier { bundleIdentifier }
          appStoreConnectApiKeyForSubmissions { appleTeam { id } }
          iosAppBuildCredentialsList(filter: { iosDistributionType: APP_STORE }) {
            distributionCertificate { validityNotBefore validityNotAfter appleTeam { id } }
            provisioningProfile {
              expiration status appleTeam { id }
              appleAppIdentifier { bundleIdentifier }
            }
          }
        }
        builds(limit: 1, offset: 0, filter: {
          platform: IOS, appIdentifier: $bundle, appBuildVersion: $build
        }) { status }
      }
    }
  }
`;

function isCurrent(start, end, now) {
  return Date.parse(start) <= now && now < Date.parse(end);
}

function verifyCredentials(credentials, now) {
  const app = credentials?.find((entry) => entry.appleAppIdentifier.bundleIdentifier === bundleId);
  const signing = app?.iosAppBuildCredentialsList?.[0];
  const certificate = signing?.distributionCertificate;
  const profile = signing?.provisioningProfile;
  const team = certificate?.appleTeam?.id;
  if (!team || !isCurrent(certificate.validityNotBefore, certificate.validityNotAfter, now)) {
    throw new Error("Check the Expo-managed Apple Distribution certificate.");
  }
  if (
    profile?.status !== "active" ||
    profile.appleTeam?.id !== team ||
    profile.appleAppIdentifier?.bundleIdentifier !== bundleId ||
    !(now < Date.parse(profile.expiration))
  ) {
    throw new Error("Check the production App Store provisioning profile.");
  }
  if (app.appStoreConnectApiKeyForSubmissions?.appleTeam?.id !== team) {
    throw new Error("Check the App Store Connect key assigned to EAS Submit.");
  }
}

export function checkAccess(data, now) {
  const app = data?.app?.byId;
  const account = app?.ownerAccount;
  if (
    !data?.meActor ||
    app?.slug !== "voice-mobile" ||
    account?.name !== owner ||
    !account.viewerUserPermission?.role
  ) {
    throw new Error("Check EXPO_TOKEN access to the fork's Expo organization and project.");
  }
  verifyCredentials(app.iosAppCredentials, now);
  return iosAllowance(account.usageMetrics?.byBillingPeriod, now);
}

function iosAllowance(usage, now) {
  const period = usage?.billingPeriod;
  if (!period || !isCurrent(period.start, period.end, now)) {
    throw new Error("Expo did not return current billing data.");
  }
  const metric = usage.planMetrics?.find(
    (item) => item.serviceMetric === "BUILDS" && item.metricType === "BUILD",
  );
  const ios = metric?.platformBreakdown?.ios;
  if (
    !Number.isSafeInteger(ios?.value) ||
    ios.value < 0 ||
    !Number.isSafeInteger(ios.limit) ||
    ios.limit < 0
  ) {
    throw new Error("Expo did not return a usable iOS build allowance.");
  }
  return { used: ios.value, limit: ios.limit };
}

export function iosRelease(version, ref) {
  const { appVersion, iosBuildNumber } = getNativeReleaseVersion(version);
  const { isBeta, betaNumber } = parseReleaseVersion(version);
  const canonical = isBeta ? `${appVersion}-beta.${betaNumber}` : appVersion;
  if (ref !== `refs/tags/v${canonical}` || version !== canonical) {
    throw new Error("The release tag must match the canonical app package version.");
  }
  return {
    version: appVersion,
    build: iosBuildNumber,
    workflow: isBeta ? "release-ios-beta.yml" : "release-ios.yml",
  };
}

export function selectBackend(mode, quota, builds) {
  if (!Array.isArray(builds) || builds.length > 0) {
    throw new Error("Cannot confirm an unused iOS build number. Inspect EAS before retrying.");
  }
  if (mode === "github") return "github";
  if (mode === "auto") return quota.used >= quota.limit ? "github" : "eas";
  if (mode === "eas" && quota.used < quota.limit) return "eas";
  throw new Error("Unsupported build choice or no included iOS builds left for EAS.");
}

export function checkVariables(build, now) {
  return { project: projectId, date: new Date(now).toISOString(), bundle: bundleId, build };
}

async function readExpo(build, now) {
  const token = process.env.EXPO_TOKEN;
  if (!token) throw new Error("The EXPO_TOKEN secret is missing.");
  const response = await fetch("https://api.expo.dev/graphql", {
    method: "POST",
    redirect: "error",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query: checkQuery, variables: checkVariables(build, now) }),
    signal: AbortSignal.timeout(30_000),
  }).catch(() => null);
  const result = response?.ok && (await response.json().catch(() => null));
  if (!result?.data || result.errors?.length) {
    throw new Error("Expo preflight failed. Check authentication, usage and credential access.");
  }
  return result.data;
}

async function main() {
  const mode = process.env.IOS_MODE ?? "validate";
  const { version } = JSON.parse(
    readFileSync(new URL("../packages/app/package.json", import.meta.url)),
  );
  const release = mode === "validate" ? null : iosRelease(version, process.env.GITHUB_REF);
  const now = Date.now();
  const data = await readExpo(
    release?.build ?? getNativeReleaseVersion(version).iosBuildNumber,
    now,
  );
  const quota = checkAccess(data, now);
  console.log(
    "Authenticated. Fork organization, project, signing and EAS Submit metadata verified.",
  );
  console.log(`Current iOS build usage: ${quota.used}/${quota.limit}`);
  if (!release) return;

  const backend = selectBackend(mode, quota, data.app.byId.builds);
  console.log(`TestFlight ${release.version} (${release.build}) via ${backend}`);
  for (const [key, value] of Object.entries({ ...release, backend, bundle: bundleId })) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  }
}

if (isMainModule(import.meta.url)) await main();
