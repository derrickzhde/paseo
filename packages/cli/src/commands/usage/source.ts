import { readFileSync } from "node:fs";
import { Option, type Command } from "commander";
import {
  usageSourceEndpoint,
  UsageSourceTemplateSchema,
  Vm2apiUsageModeSchema,
  type Vm2apiUsageMode,
  type ManageUsageSourcesAction,
  type ManagedUsageSource,
  type UsageSourceTemplate,
} from "@getpaseo/protocol/messages";
import { isUsagePlan, usagePlans, usageCloudAction } from "@getpaseo/protocol/usage-plans";
import { connectToDaemon } from "../../utils/client.js";
import { addJsonAndDaemonHostOptions } from "../../utils/command-options.js";
import {
  withOutput,
  type CommandOptions,
  type ListResult,
  type OutputSchema,
} from "../../output/index.js";

interface Options extends CommandOptions {
  template?: UsageSourceTemplate;
  mode?: Vm2apiUsageMode;
  baseUrl?: string;
  keyStdin?: boolean;
  authorizeUrl?: string;
  label?: string;
  allowPrivateFile?: boolean;
  yes?: boolean;
  connectionId?: string;
  sourceId?: string;
}
const schema: OutputSchema<ManagedUsageSource> = {
  idField: "id",
  columns: [
    { header: "ID", field: "id" },
    { header: "LABEL", field: "label" },
    { header: "TEMPLATE", field: "template" },
    { header: "MODE", field: "vm2apiMode" },
    { header: "ENDPOINT", field: "endpoint" },
    { header: "CONNECTION IDS", field: "connectionIds" },
  ],
};
const result = (sources: ManagedUsageSource[]): ListResult<ManagedUsageSource> => ({
  type: "list",
  data: sources,
  schema,
});

function readCredentials(template: UsageSourceTemplate) {
  const input = readFileSync(0, "utf8").trim();
  const cloud = usageCloudAction(template);
  const [accessKeyId, apiKey, extra] = cloud ? input.split(/\r?\n/) : [undefined, input];
  if (
    cloud &&
    (!accessKeyId || !/^[A-Za-z0-9_-]{1,256}$/.test(accessKeyId) || !apiKey || extra !== undefined)
  )
    throw new Error("Pipe the access key ID and secret on separate lines.");
  if (!apiKey || !/^[!-~]{1,8192}$/.test(apiKey))
    throw new Error("Provide a single API key without spaces.");
  return { accessKeyId, apiKey };
}
function addRequest(
  options: Options,
  features: { planUsageSources?: boolean; vm2apiUsage?: boolean },
): ManageUsageSourcesAction {
  if (!options.template) throw new Error("Add requires --template.");
  if (isUsagePlan(options.template) && features.planUsageSources !== true)
    throw new Error("Update the Paseo host to add plan usage sources.");
  if (options.template === "vm2api" && features.vm2apiUsage !== true)
    throw new Error("Update the Paseo host to add vm2api usage sources.");
  const baseUrl =
    options.baseUrl ??
    (isUsagePlan(options.template) ? usagePlans[options.template].endpoint : undefined);
  if (!baseUrl) throw new Error("Gateway templates require --base-url.");
  if (options.mode && options.template !== "vm2api")
    throw new Error("--mode is only available with --template vm2api.");
  const vm2apiMode = options.template === "vm2api" ? (options.mode ?? "quota") : undefined;
  const endpoint = usageSourceEndpoint(options.template, baseUrl, vm2apiMode);
  if (!endpoint)
    throw new Error("Use HTTPS or loopback HTTP without credentials, query or fragment.");
  if (options.authorizeUrl !== endpoint)
    throw new Error(
      `To authorize this usage request now and on manual refresh, specify --authorize-url ${endpoint}`,
    );
  if (!options.keyStdin || process.stdin.isTTY)
    throw new Error("Pipe a key through stdin with --key-stdin.");
  const { accessKeyId, apiKey } = readCredentials(options.template);
  return {
    kind: "add",
    template: options.template,
    vm2apiMode,
    baseUrl,
    accessKeyId,
    authorizedUrl: endpoint,
    apiKey,
    label: options.label,
    allowPrivateFile: options.allowPrivateFile,
  };
}

function sourceError(error: unknown) {
  const messages: Record<string, string> = {
    unsupported:
      "The response does not match the chosen usage template. Check the gateway and URL.",
    disabled: "Turn on Check usage on the host before adding a source.",
    credentials: "The usage endpoint rejected the key.",
    unreachable: "Cannot reach the usage endpoint. Check the URL. Redirects are refused.",
    invalid: "Check the label and key. The same endpoint and key cannot be added twice.",
    connection: "Choose an existing managed API connection ID.",
    storage: "Check the host credential store. Plaintext fallback requires --allow-private-file.",
    missing: "Usage source no longer exists.",
    authorization: "Authorize the exact usage endpoint.",
  };
  if (error instanceof Error && Object.hasOwn(messages, error.message))
    return new Error(messages[error.message]);
  return error;
}

export async function runUsageSource(
  action: "list" | "add" | "remove" | "link" | "unlink",
  id: string | undefined,
  options: Options,
): Promise<ListResult<ManagedUsageSource>> {
  const client = await connectToDaemon({ target: options.daemonTarget });
  try {
    const features = client.getLastServerInfoMessage()?.features;
    if (features?.managedUsageSources !== true)
      throw new Error("Use an updated host and an administrator account to manage usage sources.");
    if ((action === "link" || action === "unlink") && features.usageConnectionLinks !== true)
      throw new Error("Update the Paseo host to link usage sources to connections.");
    let request: ManageUsageSourcesAction;
    if (action === "remove") {
      if (!id || !options.yes) throw new Error("Remove requires a source ID and --yes.");
      request = { kind: "remove", id };
    } else if (action === "link" || action === "unlink") {
      if (!options.connectionId) throw new Error("A connection ID is required.");
      const sourceId = action === "unlink" ? null : options.sourceId;
      if (sourceId === undefined || sourceId === "") throw new Error("Link requires a source ID.");
      request = { kind: "link", connectionId: options.connectionId, sourceId };
    } else request = action === "list" ? { kind: "list" } : addRequest(options, features);
    const response = await client.manageUsageSources(request).catch((error) => {
      throw sourceError(error);
    });
    return result(response.sources);
  } finally {
    await client.close().catch(() => {});
  }
}

export function addUsageSourceCommand(usage: Command): void {
  const source = usage.command("source").description("Manage usage sources");
  const common = addJsonAndDaemonHostOptions;
  common(source.command("ls").description("List managed usage sources")).action(
    withOutput((options: Options, _command: Command) => runUsageSource("list", undefined, options)),
  );
  const add = common(
    source
      .command("add")
      .description("Add a managed usage source")
      .addOption(
        new Option("--template <template>")
          .choices(UsageSourceTemplateSchema.options)
          .makeOptionMandatory(),
      )
      .addOption(
        new Option("--mode <mode>", "vm2api report (default and recommended: quota)").choices(
          Vm2apiUsageModeSchema.options,
        ),
      )
      .option("--base-url <url>", "Required for gateways. Plan templates use fixed endpoints.")
      .option("--key-stdin", "Read the API key or cloud ID and secret (two lines) from stdin")
      .option(
        "--authorize-url <exact-endpoint>",
        "Allow this exact usage URL now and on manual refresh. Omit to preview.",
      )
      .option("--label <name>", "Account name shown on the card")
      .option(
        "--allow-private-file",
        "Allow owner-only plaintext storage if no keyring is available",
      ),
  );
  add.action(
    withOutput((options: Options, _command: Command) => runUsageSource("add", undefined, options)),
  );
  const remove = source.command("remove");
  remove.description("Remove a managed usage source");
  remove.arguments("<id>");
  remove.requiredOption("--yes");
  common(remove).action(
    withOutput((id: string, options: Options, _command: Command) =>
      runUsageSource("remove", id, options),
    ),
  );
  const link = source.command("link").description("Link a usage source to a connection");
  link.arguments("<connection-id> <source-id>");
  common(link).action(
    withOutput((connectionId: string, sourceId: string, options: Options, _command: Command) =>
      runUsageSource("link", undefined, { ...options, connectionId, sourceId }),
    ),
  );
  const unlink = source.command("unlink").description("Unlink a usage source from a connection");
  unlink.arguments("<connection-id>");
  common(unlink).action(
    withOutput((connectionId: string, options: Options, _command: Command) =>
      runUsageSource("unlink", undefined, { ...options, connectionId }),
    ),
  );
}
