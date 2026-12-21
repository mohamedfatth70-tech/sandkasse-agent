import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig, resolveBaseUrl } from "../src/config/index.js";
import { OllamaProvider, OpenAICompatibleProvider, VllmProvider, createProvider } from "../src/providers/index.js";
import type { StreamEvent, ToolSpec } from "../src/providers/types.js";
import { buildServer } from "../src/server/app.js";
import { ScriptedProvider, fakeSandbox, say, testConfig, tmpDir, useTool } from "./helpers.js";

const servers: http.Server[] = [];
afterEach(() => {
  while (servers.length) servers.pop()!.close();
});

function mock(handler: (req: http.IncomingMessage, body: any, res: http.ServerResponse) => void): Promise<string> {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", () => handler(req, data ? JSON.parse(data) : {}, res));
    });
    servers.push(s);
    s.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(s.address() as AddressInfo).port}`));
  });
}

async function collect(it: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

const tools: ToolSpec[] = [{ name: "read_file", description: "d", parameters: { type: "object", properties: { path: { type: "string" } } } }];

describe("provider selection", () => {
  it("creates the right provider from config and CLI/env overrides", () => {
    const base = { SANDKASSE_WORKSPACE: "/tmp/ws" } as NodeJS.ProcessEnv;
    expect(createProvider(loadConfig(base, { provider: "ollama" }))).toBeInstanceOf(OllamaProvider);
    expect(createProvider(loadConfig(base, { provider: "vllm" }))).toBeInstanceOf(VllmProvider);
    expect(createProvider(loadConfig(base, { provider: "openai-compatible" }))).toBeInstanceOf(OpenAICompatibleProvider);
    expect(createProvider(loadConfig({ ...base, SANDKASSE_PROVIDER: "vllm" }))).toBeInstanceOf(VllmProvider);
    // CLI flag beats env
    expect(createProvider(loadConfig({ ...base, SANDKASSE_PROVIDER: "vllm" }, { provider: "ollama" }))).toBeInstanceOf(OllamaProvider);
  });
  it("rejects unknown providers and uses sensible default URLs", () => {
    expect(() => loadConfig({ SANDKASSE_PROVIDER: "nope" } as NodeJS.ProcessEnv)).toThrow();
    expect(resolveBaseUrl(loadConfig({} as NodeJS.ProcessEnv, { provider: "ollama" }))).toBe("http://127.0.0.1:11434");
    expect(resolveBaseUrl(loadConfig({ SANDKASSE_BASE_URL: "http://h:1/v1/" } as NodeJS.ProcessEnv, { provider: "vllm" }))).toBe("http://h:1/v1");
  });
});

describe("OpenAI-compatible provider (also vLLM)", () => {
  it("streams text, assembles fragmented tool calls, and reports usage", async () => {
    let seen: any;
    let auth: string | undefined;
    const base = await mock((req, body, res) => {
      seen = body;
      auth = req.headers.authorization;
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      send({ choices: [{ delta: { content: "Hel" } }] });
      send({ choices: [{ delta: { content: "lo" } }] });
      send({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_9", function: { name: "read_file", arguments: '{"pa' } }] } }] });
      send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a.ts"}' } }] } }] });
      send({ choices: [{ delta: {}, finish_reason: "tool_calls" }] });
      send({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 5 } });
      res.end("data: [DONE]\n\n");
    });
    const p = new VllmProvider({ baseUrl: base, apiKey: "k" });
    const events = await collect(
      p.stream({
        model: "m",
        tools,
        messages: [
          { role: "system", content: "s" },
          { role: "user", content: "u" },
          { role: "assistant", content: "", toolCalls: [{ id: "x", name: "read_file", arguments: { path: "q" } }] },
          { role: "tool", toolCallId: "x", name: "read_file", content: "{}" },
        ],
      }),
    );
    expect(events.filter((e) => e.type === "text").map((e) => (e as any).delta).join("")).toBe("Hello");
    const tc = events.find((e) => e.type === "tool_call") as any;
    expect(tc.call).toEqual({ id: "call_9", name: "read_file", arguments: { path: "a.ts" } });
    expect(events.find((e) => e.type === "usage")).toMatchObject({ usage: { promptTokens: 12, completionTokens: 5 } });
    expect(events.at(-1)).toEqual({ type: "done", finishReason: "tool_calls" });
    expect(auth).toBe("Bearer k");
    expect(seen.stream).toBe(true);
    expect(seen.tools[0].function.name).toBe("read_file");
    expect(seen.messages[2].tool_calls[0].function.arguments).toBe('{"path":"q"}');
    expect(seen.messages[3]).toEqual({ role: "tool", tool_call_id: "x", content: "{}" });
  });

  it("flags unparseable tool arguments instead of executing garbage", async () => {
    const base = await mock((_r, _b, res) => {
      res.writeHead(200);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c", function: { name: "read_file", arguments: "{oops" } }] } }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
    const events = await collect(new OpenAICompatibleProvider({ baseUrl: base }).stream({ model: "m", messages: [{ role: "user", content: "x" }] }));
    const tc = events.find((e) => e.type === "tool_call") as any;
    expect(tc.call.argumentError).toMatch(/invalid JSON/);
  });

  it("surfaces HTTP errors as ProviderError", async () => {
    const base = await mock((_r, _b, res) => {
      res.writeHead(500);
      res.end("boom");
    });
    await expect(collect(new OpenAICompatibleProvider({ baseUrl: base }).stream({ model: "m", messages: [] }))).rejects.toThrow(/HTTP 500/);
  });
});

describe("Ollama provider", () => {
  it("streams NDJSON with tool calls and usage, and passes num_ctx", async () => {
    let seen: any;
    const base = await mock((req, body, res) => {
      seen = { url: req.url, body };
      res.writeHead(200);
      res.write(JSON.stringify({ message: { role: "assistant", content: "Hi" }, done: false }) + "\n");
      res.write(JSON.stringify({ message: { role: "assistant", content: "", tool_calls: [{ function: { name: "read_file", arguments: { path: "a" } } }] }, done: false }) + "\n");
      res.end(JSON.stringify({ done: true, done_reason: "stop", prompt_eval_count: 30, eval_count: 7 }) + "\n");
    });
    const events = await collect(new OllamaProvider({ baseUrl: base }).stream({ model: "qwen", tools, contextWindow: 8192, messages: [{ role: "user", content: "x" }] }));
    expect(seen.url).toBe("/api/chat");
    expect(seen.body.options.num_ctx).toBe(8192);
    expect(events.find((e) => e.type === "text")).toEqual({ type: "text", delta: "Hi" });
    expect((events.find((e) => e.type === "tool_call") as any).call).toMatchObject({ name: "read_file", arguments: { path: "a" } });
    expect(events.find((e) => e.type === "usage")).toMatchObject({ usage: { promptTokens: 30, completionTokens: 7 } });
    expect(events.at(-1)).toEqual({ type: "done", finishReason: "tool_calls" });
  });

  it("reports unreachable servers clearly", async () => {
    await expect(collect(new OllamaProvider({ baseUrl: "http://127.0.0.1:1" }).stream({ model: "m", messages: [] }))).rejects.toThrow(/Cannot reach provider/);
  });
});

describe("API server", () => {
  const TOKEN = "t".repeat(64);

  async function server(turns: ConstructorParameters<typeof ScriptedProvider>[0], extra: Record<string, string> = {}) {
    const dir = tmpDir();
    const config = testConfig(dir, { SANDKASSE_PORT: "7878", ...extra });
    const built = await buildServer({
      config,
      token: TOKEN,
      sessionOverrides: (broker) => ({ provider: new ScriptedProvider(turns), sandbox: fakeSandbox(), approvals: broker }),
    });
    await built.app.ready();
    return { ...built, dir };
  }
  const auth = { authorization: `Bearer ${TOKEN}`, host: "127.0.0.1:7878" };

  it("requires the bearer token and a loopback Host header", async () => {
    const { app } = await server([say("x")]);
    expect((await app.inject({ method: "GET", url: "/api/health", headers: { host: "127.0.0.1:7878" } })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/health", headers: { host: "127.0.0.1:7878", authorization: "Bearer wrong" } })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/health", headers: { ...auth, host: "evil.example.com" } })).statusCode).toBe(403); // DNS rebinding
    expect((await app.inject({ method: "GET", url: "/api/health", headers: auth })).statusCode).toBe(200);
  });

  it("does not leak secrets in /api/config", async () => {
    const { app } = await server([say("x")], { SANDKASSE_API_KEY: "sk-very-secret" });
    const res = await app.inject({ method: "GET", url: "/api/config", headers: auth });
    expect(res.body).not.toContain("sk-very-secret");
  });

  it("lists skills", async () => {
    const { app } = await server([say("x")]);
    const res = await app.inject({ method: "GET", url: "/api/skills", headers: auth });
    expect(res.json().skills).toHaveLength(7);
    expect(res.body).not.toContain('"file"');
  });

  it("streams an agent run as SSE and exposes context stats", async () => {
    const { app } = await server([useTool("list_files", {}), say("all done")]);
    const created = (await app.inject({ method: "POST", url: "/api/sessions", headers: auth })).json();
    const res = await app.inject({ method: "POST", url: `/api/sessions/${created.id}/messages`, headers: auth, payload: { content: "list please" } });
    expect(res.headers["content-type"]).toContain("text/event-stream");
    const events = [...res.body.matchAll(/^event: (\w+)$/gm)].map((m) => m[1]);
    expect(events).toEqual(expect.arrayContaining(["iteration", "tool_call", "tool_result", "text", "final", "done"]));
    const ctx = (await app.inject({ method: "GET", url: `/api/sessions/${created.id}/context`, headers: auth })).json();
    expect(ctx.stats.messages).toBeGreaterThan(2);
  });

  it("validates message bodies and unknown sessions", async () => {
    const { app } = await server([say("x")]);
    const created = (await app.inject({ method: "POST", url: "/api/sessions", headers: auth })).json();
    expect((await app.inject({ method: "POST", url: `/api/sessions/${created.id}/messages`, headers: auth, payload: { content: "" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: `/api/sessions/${created.id}/messages`, headers: auth, payload: { content: "x", extra: 1 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/sessions/nope/messages", headers: auth, payload: { content: "x" } })).statusCode).toBe(404);
  });

  it("lets a human change permissions through the API, with validation and audit", async () => {
    const { app } = await server([say("x")], { SANDKASSE_PERMISSIONS: "READ" });
    const created = (await app.inject({ method: "POST", url: "/api/sessions", headers: auth })).json();
    expect(created.permissions.granted).toEqual(["READ"]);
    const bad = await app.inject({ method: "PUT", url: `/api/sessions/${created.id}/permissions`, headers: auth, payload: { granted: ["ROOT"] } });
    expect(bad.statusCode).toBe(400);
    const ok = await app.inject({ method: "PUT", url: `/api/sessions/${created.id}/permissions`, headers: auth, payload: { granted: ["READ", "WRITE"] } });
    expect(ok.json().granted).toEqual(["READ", "WRITE"]);
  });

  it("round-trips a human approval through the broker over HTTP", async () => {
    const { app, dir } = await server([useTool("write_file", { path: "n.txt", content: "hi" }), say("written")], { SANDKASSE_REQUIRE_APPROVAL: "true" });
    const created = (await app.inject({ method: "POST", url: "/api/sessions", headers: auth })).json();
    const run = app.inject({ method: "POST", url: `/api/sessions/${created.id}/messages`, headers: auth, payload: { content: "write n.txt" } });

    let pending: any[] = [];
    for (let i = 0; i < 100 && pending.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 20));
      pending = (await app.inject({ method: "GET", url: `/api/sessions/${created.id}/approvals`, headers: auth })).json().pending;
    }
    expect(pending).toHaveLength(1);
    expect(pending[0].tool).toBe("write_file");
    const fsx = await import("node:fs");
    expect(fsx.existsSync(`${dir}/n.txt`)).toBe(false); // nothing happened before approval

    const decided = await app.inject({ method: "POST", url: `/api/sessions/${created.id}/approvals/${pending[0].id}`, headers: auth, payload: { approved: true } });
    expect(decided.statusCode).toBe(200);
    const res = await run;
    expect(res.body).toContain("event: approval_requested");
    expect(fsx.readFileSync(`${dir}/n.txt`, "utf8")).toBe("hi");
  });
});
