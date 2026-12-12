import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { z } from "zod";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";

// Exercise the installed CLIs with isolated homes and a loopback Messages / Responses server.
// Match only the user prompts we sent. No provider logs, transcripts or request bodies are saved.
const userMessage = z.object({
  role: z.literal("user"),
  content: z.union([
    z.string(),
    z.array(z.object({ type: z.enum(["text", "input_text"]), text: z.string() })),
  ]),
});
function fixturePrompts(body: Buffer) {
  const { messages, input } = JSON.parse(body.toString("utf8"));
  const prompts: string[] = [];
  for (const item of messages ?? input ?? []) {
    const parsed = userMessage.safeParse(item);
    if (!parsed.success) continue;
    const content = parsed.data.content;
    prompts.push(
      typeof content === "string" ? content : content.map((part) => part.text).join(" "),
    );
  }
  return prompts.join(" ");
}

function reply(response: ServerResponse, provider: string, model: string, seq: number) {
  const usage = { input_tokens: 10, output_tokens: 2, total_tokens: 12 };
  response.writeHead(200, { "content-type": "text/event-stream" });
  function send(type: string, fields: Record<string, unknown>) {
    response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
  }
  if (provider === "claude") {
    send("message_start", {
      message: {
        id: `msg_${seq}`,
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
    });
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text: "ok" } });
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage });
    send("message_stop", {});
  } else {
    const id = `resp_${seq}`;
    send("response.created", { response: { id } });
    send("response.output_item.done", {
      item: {
        type: "message",
        role: "assistant",
        id: `msg_${seq}`,
        content: [{ type: "output_text", text: "ok" }],
      },
    });
    send("response.completed", { response: { id, usage } });
  }
  response.end();
}

test.each(["claude", "codex"] as const)(
  "a queued %s switch and a reopen use the new credentials and retain the native session",
  async (provider) => {
    const root = await mkdtemp(join(tmpdir(), "paseo-native-switch-"));
    onTestFinished(async () => {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    });
    for (const key of ["HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]) {
      const dir = join(root, key);
      await mkdir(dir);
      vi.stubEnv(key, dir);
    }
    vi.stubEnv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    vi.stubEnv("DISABLE_AUTOUPDATER", "1");
    vi.stubEnv("DISABLE_TELEMETRY", "1");
    const keyFile = join(root, "master");
    await writeFile(keyFile, randomBytes(32), { mode: 0o600 });
    vi.stubEnv("PASEO_PROVIDER_KEY_FILE", keyFile);
    const cwd = join(root, "project");
    await mkdir(cwd);
    const model = provider === "claude" ? "claude-sonnet-4-6" : "gpt-5.4";
    const requests: Array<{ id: string; correctKey: boolean; history: boolean; next: boolean }> =
      [];
    const gate = Promise.withResolvers<void>();
    const endpoint = createServer(async (req, res) => {
      const [, id, version, method] = req.url?.split(/[/?]/) ?? [];
      if (
        req.method !== "POST" ||
        version !== "v1" ||
        method !== (provider === "claude" ? "messages" : "responses") ||
        req.url?.includes("count_tokens")
      ) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [], input_tokens: 10 }));
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const prompts = fixturePrompts(Buffer.concat(chunks));
      const correctKey =
        provider === "claude"
          ? req.headers["x-api-key"] === `fixture-${id}`
          : req.headers.authorization === `Bearer fixture-${id}`;
      requests.push({
        id,
        correctKey,
        history: prompts.includes("paseo-first-turn"),
        next: prompts.includes("paseo-next-turn"),
      });
      await gate.promise;
      reply(res, provider, model, requests.length);
    });
    endpoint.listen(0, "127.0.0.1");
    await once(endpoint, "listening");
    onTestFinished(() => {
      endpoint.close();
      endpoint.closeAllConnections();
    });
    const address = endpoint.address();
    if (!address || typeof address === "string") throw new Error("No loopback endpoint");
    const daemon = await createTestPaseoDaemon({ mcpEnabled: false, pluginsEnabled: false });
    onTestFinished(() => daemon.close());
    const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
    onTestFinished(() => client.close());
    await client.connect();
    const a = `${provider}-first`,
      b = `${provider}-second`;
    for (const id of [a, b])
      await client.manageProviderConnections({
        kind: "create",
        id,
        provider,
        label: id,
        baseUrl: `http://127.0.0.1:${address.port}/${id}`,
        auth: provider === "claude" ? "api-key" : "bearer",
        apiKey: `fixture-${id}`,
        models: [model],
      });
    const modeId = provider === "claude" ? "plan" : "auto";
    const agent = await client.createAgent({
      provider: a,
      cwd,
      model,
      modeId,
      title: "Connection test",
    });
    const current = async () => (await client.fetchAgent(agent.id))?.agent;
    let originalId: string | undefined;
    try {
      await client.sendAgentMessage(agent.id, "paseo-first-turn");
      await expect.poll(() => requests.length, { timeout: 20000 }).toBe(1);
      originalId = (await current())?.persistence?.sessionId;
      expect(originalId).toBeTruthy();
      const receipt = await client.switchAgentProvider(agent.id, {
        provider: b,
        activeTurnBehavior: "queue",
        preserveNativeSession: true,
        text: "paseo-next-turn",
      });
      expect(receipt.deliveryStatus).toBe("queued");
      expect((await current())?.provider).toBe(a);
    } finally {
      gate.resolve();
    }
    await expect.poll(() => requests.length, { timeout: 20000 }).toBe(2);
    expect((await client.waitForFinish(agent.id, 20000)).status).toBe("idle");
    const expected = { provider: b, currentModeId: modeId, persistence: { sessionId: originalId } };
    expect(await current()).toMatchObject(expected);
    await client.refreshAgent(agent.id);
    await client.sendAgentMessage(agent.id, "paseo-final-turn");
    expect((await client.waitForFinish(agent.id, 20000)).status).toBe("idle");
    expect(await current()).toMatchObject(expected);
    expect(requests).toEqual([
      { id: a, correctKey: true, history: true, next: false },
      { id: b, correctKey: true, history: true, next: true },
      { id: b, correctKey: true, history: true, next: true },
    ]);
  },
  90000,
);
