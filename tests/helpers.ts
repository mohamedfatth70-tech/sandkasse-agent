import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, type Config } from "../src/config/index.js";
import { createLogger } from "../src/logging/index.js";
import type { ChatRequest, LLMProvider, StreamEvent, ToolCall } from "../src/providers/types.js";
import { AuditLog, PolicyEngine, Workspace, type ApprovalHandler } from "../src/security/index.js";
import type { HttpGet } from "../src/tools/http-client.js";
import { createDefaultRegistry } from "../src/tools/registry.js";
import type { SandboxRunner } from "../src/tools/sandbox.js";
import type { ToolContext } from "../src/tools/types.js";

export function tmpDir(prefix = "sk-"): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export function testConfig(workspace: string, extra: Record<string, string> = {}): Config {
  return loadConfig(
    {
      SANDKASSE_WORKSPACE: workspace,
      SANDKASSE_AUDIT_LOG: path.join(tmpDir("sk-audit-"), "audit.jsonl"),
      SANDKASSE_SKILLS_DIR: path.resolve("skills"),
      SANDKASSE_LOG_LEVEL: "silent",
      SANDKASSE_PERMISSIONS: "READ,WRITE,EXECUTE",
      ...extra,
    } as NodeJS.ProcessEnv,
    {},
  );
}

export const fakeSandbox = (impl?: (cmd: string) => { stdout?: string; stderr?: string; exitCode?: number }): SandboxRunner & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    async run(req) {
      calls.push(req.command);
      const r = impl?.(req.command) ?? {};
      return { exitCode: r.exitCode ?? 0, stdout: r.stdout ?? "ok\n", stderr: r.stderr ?? "", timedOut: false, truncated: false, durationMs: 1 };
    },
  };
};

export const noHttp: HttpGet = async () => {
  throw new Error("http should not be called");
};

export function makeCtx(workspaceDir: string, over: Partial<ToolContext> = {}): ToolContext {
  const config = testConfig(workspaceDir);
  return {
    sessionId: "test",
    config,
    workspace: new Workspace(workspaceDir),
    audit: new AuditLog(null),
    logger: createLogger("silent"),
    signal: new AbortController().signal,
    sandbox: fakeSandbox(),
    http: noHttp,
    ...over,
  };
}

export function makeDeps(opts: { granted?: Array<"READ" | "WRITE" | "EXECUTE">; requireApproval?: boolean; approvals?: ApprovalHandler } = {}) {
  return {
    registry: createDefaultRegistry(),
    policy: new PolicyEngine({ granted: opts.granted ?? ["READ", "WRITE", "EXECUTE"], requireApproval: opts.requireApproval ?? false }),
    approvals: opts.approvals ?? { request: async () => ({ approved: true }) },
  };
}

export const call = (name: string, args: unknown, id = "c1"): ToolCall => ({ id, name, arguments: args });

/** Scripted provider: each entry is the list of events for one model turn. */
export class ScriptedProvider implements LLMProvider {
  readonly name = "scripted";
  readonly requests: ChatRequest[] = [];
  constructor(private readonly turns: Array<StreamEvent[] | ((req: ChatRequest) => StreamEvent[])>) {}
  async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
    this.requests.push(req);
    const turn = this.turns[Math.min(this.requests.length - 1, this.turns.length - 1)]!;
    const events = typeof turn === "function" ? turn(req) : turn;
    for (const e of events) {
      if (req.signal?.aborted) return;
      yield e;
    }
  }
}

export const say = (text: string): StreamEvent[] => [{ type: "text", delta: text }, { type: "done", finishReason: "stop" }];
export const useTool = (name: string, args: unknown, id = "call_1", text = ""): StreamEvent[] => [
  ...(text ? [{ type: "text", delta: text } as StreamEvent] : []),
  { type: "tool_call", call: { id, name, arguments: args } },
  { type: "done", finishReason: "tool_calls" },
];
