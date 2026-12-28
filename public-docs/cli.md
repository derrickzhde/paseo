---
title: The CLI
description: Target daemons, workspaces, and agents from the terminal, format machine-readable output, and script multi-agent workflows with the Paseo CLI.
nav: The CLI
order: 30
category: Automate
---

# The CLI

`paseo` is the command-line interface to a Paseo daemon. Use it to run and monitor agents from a terminal, write shell scripts, and let coding agents orchestrate other agents.

Running `paseo` with no arguments starts onboarding (`paseo onboard`). Passing an existing directory path such as `paseo .` or `paseo ~/dev/my-app` opens that directory in Paseo Desktop. Run `paseo --help` or `paseo <command> --help` for inline usage, or use the [CLI commands reference](/docs/reference/cli) for every command and flag.

```bash
paseo ls                                        # List active agents
paseo run --provider codex "fix the flaky test" # Start an agent and wait for it
paseo logs <agent-id> --tail 20                 # Read curated timeline output
paseo status                                    # Check local daemon status
```

## Context and targets

Every daemon-connected command resolves a target daemon, a workspace when needed, and any resource identifiers you pass on the command line.

### Selecting a daemon

Pass the [global options](/docs/reference/cli#global-options) `--home <path>` or `--host <target>` before or after the command name to choose which daemon runs the command. When you omit both flags, the CLI checks `PASEO_HOME` and `PASEO_HOST`, then falls back to `~/.paseo`.

| Selectors                                   | Daemon targeted                                             |
| ------------------------------------------- | ----------------------------------------------------------- |
| `--home <path>`                             | Local daemon home, overriding `PASEO_HOME` and `PASEO_HOST` |
| `--host <target>`                           | Explicit endpoint, overriding `PASEO_HOME` and `PASEO_HOST` |
| Both flags or conflicting duplicate flags   | Fails with `TARGET_AMBIGUOUS`                               |
| Only `PASEO_HOME` or only `PASEO_HOST`      | The configured local home or endpoint                       |
| Both `PASEO_HOME` and `PASEO_HOST`, no flag | Fails with `TARGET_AMBIGUOUS`                               |
| Neither flag nor environment variable       | Default local home, `~/.paseo`                              |

Local-only commands (`onboard`, `start`, `daemon run`, `daemon config`, and `daemon set-password`) reject `--host` and ignore `PASEO_HOST`.

The `--host` option and `PASEO_HOST` accept any standard Paseo daemon endpoint:

| Endpoint format             | Example                                      |
| --------------------------- | -------------------------------------------- |
| `host:port`                 | `devbox:6767` or `100.64.0.12:6767`          |
| `ws://` or `wss://`         | `wss://paseo.example.com/ws`                 |
| Unix socket or Windows pipe | `/run/paseo/daemon.sock` or `\\.\pipe\paseo` |
| `ssh://`                    | `ssh://deploy@build-box?daemonPort=6767`     |
| Relay pairing offer URL     | `https://app.paseo.sh/#offer=...`            |

Relay pairing connections allow up to 90 seconds for the initial handshake. If the target daemon requires authentication under its [access and permissions](/docs/server/access-and-permissions) configuration, set `PASEO_PASSWORD` in your environment or add `?password=...` to an `ssh://` URI. Local commands targeting `--home` connect over the user-private owner IPC socket and do not require `PASEO_PASSWORD`.

### Workspace placement

When you run `paseo run`, the CLI picks the target workspace in this order:

1. `--new-workspace local|worktree` creates a separate local or worktree-backed workspace for the run, overriding `PASEO_AGENT_ID` and `PASEO_WORKSPACE_ID` (cannot be combined with `--workspace`).
2. `--workspace <id>` selects an existing workspace explicitly.
3. `PASEO_AGENT_ID`, validated against the target daemon: when an agent running inside Paseo invokes `paseo run` against its own daemon without `--new-workspace` or `--workspace`, the new agent starts as its subagent in the caller's workspace. Passing `--workspace <id>` or `--new-workspace` places that subagent in the requested workspace while keeping its parent link. If the command targets a different daemon via `--host` or `--home`, `PASEO_AGENT_ID` does not match on that daemon and is ignored.
4. `PASEO_WORKSPACE_ID`, set inside workspace terminals and agent sessions to the current workspace ID.
5. Otherwise, `paseo run` creates a new local workspace for `--cwd` (or the current directory).

Workspace-scoped commands such as `paseo script` and `paseo terminal` accept `--workspace <id>` to disambiguate directories that hold multiple workspaces. `paseo workspace setup`, `rename`, and `archive` take the workspace ID as a positional argument.

### Resolving IDs

Identifier matching depends on the resource type:

- **Agents**: match a full UUID, an unambiguous case-insensitive ID prefix, or an exact or partial agent title. Ambiguous prefixes or titles fail without making changes.
- **Terminals**: match an exact terminal ID, an unambiguous case-insensitive ID prefix, or an exact or partial terminal name. For an ID that starts with `trm_`, the prefix may be left out.
- **Connected hosts (`paseo host`)**: require the exact `registrationId` (such as `hst_...`), never the host label.
- **Workspaces, projects, schedules, and usage reports**: require the exact ID returned by their `ls` or `create` commands.

Titles and labels can change or collide, so scripts should capture and pass full IDs.

## Machine-readable output and scripting

Most commands print human-readable tables by default. Use the global output flags to produce stable data for shell scripts and pipelines:

| Flag                               | Behavior                                  |
| ---------------------------------- | ----------------------------------------- |
| `-o, --format <table\|json\|yaml>` | Select output format (`table` by default) |
| `--json`                           | Alias for `--format json`                 |
| `-q, --quiet`                      | Print minimal output (resource IDs only)  |
| `--no-headers`                     | Omit header rows from table output        |
| `--no-color`                       | Disable ANSI color codes                  |

To enforce structured output from an agent run, pass `--output-schema` to `paseo run` with either a JSON Schema file path or an inline JSON Schema object. The command prints only the validated JSON payload to stdout and cannot be combined with `--no-wait`.

Capture an agent ID, wait for completion, verify that it reached `idle`, and inspect the result:

```bash
agent_id=$(paseo run --provider codex --no-wait -q --title api-tests "run the API test suite and fix failures")
status=$(paseo wait "$agent_id" --json | jq -r '.status')
if [ "$status" = "idle" ]; then
  paseo logs "$agent_id" --tail 10
else
  echo "Agent stopped with status: $status" >&2
  exit 1
fi
```

Stream live timeline entries as newline-delimited JSON (NDJSON):

```bash
paseo attach "$agent_id" --json | jq -r '.type'
paseo logs "$agent_id" -f --json | jq -c 'select(.type == "tool_call")'
```

In streaming JSON mode, status notices go to stderr so stdout stays valid NDJSON.

Validate a structured verdict in a loop:

```bash
verdict=$(paseo run --provider claude \
  --output-schema '{"type":"object","properties":{"passed":{"type":"boolean"},"summary":{"type":"string"}},"required":["passed","summary"],"additionalProperties":false}' \
  "verify that all unit tests pass and summarize any remaining failures")

echo "$verdict" | jq -e '.passed == true' >/dev/null
```

## Exit codes

| Code                 | Meaning                                                                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`                  | Command succeeded. `paseo usage` also exits `0` when individual usage reports are unavailable or failed.                                                                                  |
| `1`                  | Command failed because of invalid arguments, an ambiguous or missing target, an unreachable daemon, or a blocked action such as `PROJECT_REMOVE_BLOCKED` or a non-forced archive warning. |
| `2`                  | A non-interactive [`paseo auth`](/docs/reference/cli#paseo-auth) call requires prompt input or cancellation arrived after the host admitted a credential save.                            |
| `130`                | An interactive [`paseo auth`](/docs/reference/cli#paseo-auth) login or method chooser was cancelled with Ctrl-C.                                                                          |
| Supervisor exit code | `paseo daemon run` stays attached in the foreground and exits with the supervisor process's exit code.                                                                                    |

Errors are written to stderr. Commands that use the structured error renderer format errors as JSON when `--json` is set, while commands such as `paseo attach` write plain-text errors. Commands handle closed stdout pipes (`EPIPE`, such as `paseo ls | head -n 1`) cleanly without raising an uncaught error.

## Common workflows

### Run an agent and wait for completion

Use [`paseo run`](/docs/reference/cli#paseo-run) to start an agent with a chosen provider and model, [`paseo wait`](/docs/reference/cli#paseo-wait) with `--json` to verify the agent reached `idle` (rather than `permission`, `timeout`, or `error`), and `paseo logs` to inspect its final output:

```bash
agent_id=$(paseo run --provider codex/gpt-5.4 --no-wait -q "audit error handling in src/api")
status=$(paseo wait "$agent_id" --timeout 300 --json | jq -r '.status')
if [ "$status" = "idle" ]; then
  paseo logs "$agent_id" --tail 20
else
  echo "Agent stopped with status: $status" >&2
  exit 1
fi
```

### Launch work in an isolated worktree

Use [`paseo workspace`](/docs/reference/cli#paseo-workspace) to create a worktree-backed workspace from `origin/main` so an agent edits files without touching your active branch, then launch it inside that workspace with [`paseo run`](/docs/reference/cli#paseo-run):

```bash
ws_id=$(paseo workspace create \
  --isolation worktree \
  --path ~/dev/my-app \
  --mode branch-off \
  --new-branch feat/oauth-cleanup \
  --base origin/main \
  -q)

paseo run --provider codex --workspace "$ws_id" "simplify OAuth token validation and run focused tests"
```

### Target a remote host over SSH

Target a remote [`paseo daemon`](/docs/reference/cli#paseo-daemon) directly over SSH, or register it as a persistent connected host on your local daemon with [`paseo host`](/docs/reference/cli#paseo-host):

```bash
paseo --host ssh://deploy@build-box ls
paseo host add ssh://deploy@build-box --label build-box --meta role=ci
paseo host ls --json
```

### Schedule a recurring task and manage access

Use [`paseo schedule`](/docs/reference/cli#paseo-schedule) to launch a fresh agent every 30 minutes, or use [`paseo access`](/docs/reference/cli#paseo-access) to lock down daemon access with paired device credentials:

```bash
paseo schedule create --every 30m --provider codex --cwd ~/dev/my-app "Check CI status and summarize failures"
paseo access enable
paseo access invite --account Alex --role collaborator --expires 2h
```

### Add a usage API account

As a host administrator, open **Usage → Settings** and turn on **Check usage**. Choose **Sources → Add API source**, search for a provider and choose its region or plan. Gateway templates also require a base URL. Check the exact destination before authorizing the first request and manual refreshes. Each saved source gets its own card on that host. Choose an account label other devices can see.

Under **Usage → Settings → Connection links**, choose one saved usage source for each managed API connection. Several connections can share a source. Paseo keeps the usage key separate from the agent key. Linking makes no gateway request.

For a managed agent, the context details, sidebar and Usage panel on the same host follow its active connection. A queued switch takes effect when the agent changes connections. An unlinked connection shows its ID and a message. With no chat selected, administrators see the host overview, including unlinked sources, and can manage them under **Usage → Settings → API sources**. Direct-login chats keep their own reports and refreshes. Use `paseo usage ls` for the full list.

For the following templates, omit `--base-url`. Run `paseo usage source add --template glm` with your chosen template to preview the fixed URL. Then pass that exact URL with `--authorize-url` and pipe credentials through `--key-stdin`. Each account uses one destination. Paseo never retries a key in another region.

- Use the plan key for `glm` (智谱), `zai`, `minimax` (China), `minimax-global`, `kimi` (China), `kimi-global` or `mimo` (Xiaomi personal plan). For Z.ai subscription status and validity, authorize `zai-subscription` separately from the quota report. A quota reset does not indicate subscription expiry.
- Use a DeepSeek API key with `deepseek` for the wallet balance in CNY or USD.
- Use a dedicated cloud access key restricted to the indicated read operation. Pipe the ID and secret on separate lines. Tencent `tencent` and `tencent-hy` use `DescribeTokenPlanPersonalPackage` in Guangzhou. Volcengine `volcengine` and `volcengine-agent` use `GetPersonalPlan` in Beijing. Alibaba Model Studio `bailian` uses `GetSubscriptionStats` in Beijing for subscription dates and credits by seat type. The host signs the request locally.
- For Baidu Qianfan, choose **Baidu** in the app to open the plan console. This shortcut saves no account and reads no browser session.

| Template                 | Example base URL                      | GET route                 | Reported values                                                                                                                                                                            |
| ------------------------ | ------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `vm2api`                 | `https://gateway.example/v1`          | `/v1/me/quota`            | **API key quota** (recommended default). Shows 5-hour and weekly spending limits and the remaining USD allowance for this managed key. Uncapped limits show spending without a percentage. |
| `vm2api --mode upstream` | `https://gateway.example/v1`          | `/v1/usage`               | **Upstream plan**. Shows 5-hour and weekly utilization and reset times for the account vm2api currently selects. The account can change on refresh. This endpoint supplies no balance.     |
| `sub2api`                | `https://gateway.example/v1`          | `/v1/usage`               | Key limits for 5 hours, 1 day or 7 days, plus dollar quota when provided. Other plans can return a wallet balance or weekly subscription limit.                                            |
| `codex`                  | `https://gateway.example/backend-api` | `/backend-api/wham/usage` | Windows with reported durations and credit balance. Requires a compatible gateway that accepts the key.                                                                                    |
| `openrouter`             | `https://openrouter.ai/api/v1`        | `/api/v1/credits`         | Account credits in USD with a management key. This route supplies no timed windows.                                                                                                        |

Use a vm2api protocol key. Choose `--template vm2api` for key quota or `--template vm2api --mode upstream` for the upstream subscription. To see both, add the key twice with separate labels and authorize each URL. Each refresh calls only that card’s URL. Paseo does not access the vm2api management panel.

For gateways, the CLI preserves path prefixes. Omit `--authorize-url` to see the destination in the validation message before providing a key. Use HTTPS except on loopback. Paseo refuses redirects and rejects embedded credentials, query strings and fragments in gateway URLs.

```bash
paseo usage source add --template sub2api --base-url https://gateway.example/v1 \
  --label Work --authorize-url https://gateway.example/v1/usage --key-stdin < /path/to/key
paseo usage source ls
paseo usage source link "$CONNECTION_ID" "$SOURCE_ID"
paseo usage ls --agent "$AGENT_ID" --refresh
paseo usage source unlink "$CONNECTION_ID"
paseo usage ls
paseo usage inspect "$REPORT_ID" --refresh
paseo usage source remove "$SOURCE_ID" --yes
```

Add checks the response before saving. Missing metrics stay absent. Use `paseo provider connection ls` for connection IDs. `paseo usage source ls` shows saved source IDs and their linked connections. For a different response format, use a [usage plugin](/docs/reference/plugins#usage-sources). The first report stays in memory until you refresh it or restart the host. After a restart, refresh the card to fetch it again. Use the report ID from `usage ls` to refresh, and the source ID from `usage source ls` to remove the saved account.

The host uses the managed connection key storage mechanism with a separate usage file. A key entered here is independent of the key an agent uses. If the host offers only a private plaintext file, saving requires explicit consent in the app or `--allow-private-file` in the CLI.
