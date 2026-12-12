import { Command } from "commander";
import { runLsCommand } from "./ls.js";
import { runModelsCommand } from "./models.js";
import { runDiagnosticCommand } from "./diagnostic.js";
import { withOutput } from "../../output/index.js";
import { addJsonAndDaemonHostOptions } from "../../utils/command-options.js";
import type { ProviderConnection } from "@getpaseo/protocol/messages";
import { runConnectionCommand, testConnectionModels } from "./connection.js";

export function createProviderCommand(): Command {
  const provider = new Command("provider").description("Manage agent providers");

  addJsonAndDaemonHostOptions(
    provider.command("ls").description("List available providers and status"),
  ).action(withOutput(runLsCommand));

  addJsonAndDaemonHostOptions(
    provider
      .command("models")
      .description("List models for a provider")
      .argument("<provider>", "Provider name (claude, codex, opencode)")
      .option("--thinking", "Include thinking option IDs for each model"),
  ).action(withOutput(runModelsCommand));

  addJsonAndDaemonHostOptions(
    provider
      .command("diagnostic")
      .description("Show provider installation, environment, and availability diagnostics")
      .argument("<provider>", "Provider name"),
  ).action(withOutput(runDiagnosticCommand));

  const connection = provider
    .command("connection")
    .description("Manage Claude and Codex connections");
  addJsonAndDaemonHostOptions(
    connection.command("ls").description("List managed connections"),
  ).action(
    withOutput<ProviderConnection, []>((options, command) =>
      runConnectionCommand("list", undefined, options, command),
    ),
  );
  addJsonAndDaemonHostOptions(
    connection
      .command("add")
      .argument("<id>")
      .requiredOption("--provider <provider>", "claude or codex")
      .requiredOption("--label <label>", "Display name in the agent picker")
      .requiredOption("--base-url <url>", "HTTPS API base URL, or HTTP on loopback")
      .option("--auth <auth>", "Claude supports api-key or bearer. Codex uses bearer.")
      .option("--models <models>", "Comma-separated model IDs, default first. Required for Codex.")
      .requiredOption("--key-stdin", "Read a key from piped standard input")
      .option("--allow-private-file"),
  ).action(
    withOutput<ProviderConnection, [string]>((id, options, command) =>
      runConnectionCommand("create", id, options, command),
    ),
  );
  addJsonAndDaemonHostOptions(
    connection
      .command("edit")
      .argument("<id>")
      .option("--label <label>")
      .option("--models <models>"),
  ).action(
    withOutput<ProviderConnection, [string]>((id, options, command) =>
      runConnectionCommand("update", id, options, command),
    ),
  );
  addJsonAndDaemonHostOptions(connection.command("test").argument("<id>")).action(
    withOutput<{ id: string }, [string]>((id, options) => testConnectionModels(id, options)),
  );
  addJsonAndDaemonHostOptions(
    connection
      .command("rotate-key")
      .argument("<id>")
      .requiredOption("--key-stdin")
      .option("--allow-private-file"),
  ).action(
    withOutput<ProviderConnection, [string]>((id, options, command) =>
      runConnectionCommand("rotate", id, options, command),
    ),
  );
  for (const action of ["enable", "disable"] as const)
    addJsonAndDaemonHostOptions(connection.command(action).argument("<id>")).action(
      withOutput<ProviderConnection, [string]>((id, options, command) =>
        runConnectionCommand(action, id, options, command),
      ),
    );
  addJsonAndDaemonHostOptions(connection.command("remove").argument("<id>").option("--yes")).action(
    withOutput<ProviderConnection, [string]>((id, options, command) =>
      runConnectionCommand("remove", id, options, command),
    ),
  );

  return provider;
}
