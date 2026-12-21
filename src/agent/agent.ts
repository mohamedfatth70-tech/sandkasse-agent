import { randomUUID } from "node:crypto";
import type { Config } from "../config/index.js";
import { ContextManager } from "../context/manager.js";
import type { Logger } from "../logging/index.js";
import type { LLMProvider, ToolCall } from "../providers/types.js";
import type { ApprovalHandler, AuditLog, PolicyEngine, Workspace } from "../security/index.js";
import type { LoadedSkill, SkillRegistry } from "../skills/skills.js";
import { createLoadSkillTool } from "../skills/load-skill-tool.js";
import { executeToolCall, type ToolRegistry } from "../tools/registry.js";
import type { SandboxRunner } from "../tools/sandbox.js";
import type { HttpGet } from "../tools/http-client.js";
import { MAX_OUTPUT_CHARS, type ToolContext, type ToolResult } from "../tools/types.js";
import { buildSystemPrompt } from "./prompt.js";
import type { AgentEvent, RunResult } from "./types.js";

export interface AgentDeps {
  config: Config;
  provider: LLMProvider;
  registry: ToolRegistry;
  policy: PolicyEngine;
  approvals: ApprovalHandler;
  workspace: Workspace;
  audit: AuditLog;
  logger: Logger;
  sandbox: SandboxRunner;
  http: HttpGet;
  skills: SkillRegistry;
  sessionId?: string;
}

const MAX_TOOL_CALLS_PER_TURN = 8;
const MAX_LOADED_SKILLS = 3;
const MAX_MODEL_RETRIES = 1;

/** Serialise a tool result for the model, bounded in size. */
export function serializeToolResult(r: ToolResult): string {
  const s = JSON.stringify(r);
  if (s.length <= MAX_OUTPUT_CHARS) return s;
  return JSON.stringify({ ok: r.ok, tool: r.tool, truncated: true, note: "result truncated", partial: s.slice(0, MAX_OUTPUT_CHARS) });
}

export class Agent {
  readonly sessionId: string;
  readonly context: ContextManager;
  private readonly loadedSkills = new Map<string, LoadedSkill>();
  private running = false;
  private abort: AbortController | null = null;

  constructor(private readonly deps: AgentDeps) {
    this.sessionId = deps.sessionId ?? randomUUID();
    this.context = new ContextManager(
      { contextWindow: deps.config.contextWindow, summarizeAt: deps.config.summarizeAt },
      deps.audit,
      this.sessionId,
    );
    if (!deps.registry.get("load_skill")) {
      deps.registry.register(createLoadSkillTool(deps.skills, (s) => this.addSkill(s)));
    }
    deps.audit.record("session.start", this.sessionId, {
      provider: deps.provider.name,
      model: deps.config.model,
      workspace: deps.workspace.root,
      permissions: deps.policy.snapshot(),
    });
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Cancel the in-flight run (model stream, tool execution and pending approvals). */
  cancel(): void {
    this.abort?.abort();
  }

  private addSkill(s: LoadedSkill): void {
    if (this.loadedSkills.size >= MAX_LOADED_SKILLS && !this.loadedSkills.has(s.name)) {
      const oldest = this.loadedSkills.keys().next().value as string;
      this.loadedSkills.delete(oldest);
    }
    this.loadedSkills.set(s.name, s);
  }

  systemPrompt(): string {
    return buildSystemPrompt({
      workspaceName: this.deps.workspace.root.split(/[\\/]/).pop() ?? "workspace",
      policy: this.deps.policy.snapshot(),
      toolNames: this.deps.registry.list().map((t) => t.name),
      skillIndex: this.deps.skills.renderIndex(),
      loadedSkills: [...this.loadedSkills.values()],
      sandboxNetwork: this.deps.config.sandbox.network,
    });
  }

  async run(userInput: string, emit: (e: AgentEvent) => void = () => {}, externalSignal?: AbortSignal): Promise<RunResult> {
    if (this.running) throw new Error("Agent is already running");
    this.running = true;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    const onExternal = () => this.abort?.abort();
    externalSignal?.addEventListener("abort", onExternal, { once: true });

    const { config, provider, registry, policy, approvals, workspace, audit, logger, sandbox, http } = this.deps;
    const max = config.maxIterations;
    let finalText = "";
    let iterations = 0;

    try {
      this.context.add({ role: "user", content: userInput });

      // Progressive disclosure: auto-load only strongly matching skills; the model can load others.
      for (const s of this.deps.skills.select(userInput, 1, 6)) {
        if (this.loadedSkills.has(s.name)) continue;
        try {
          this.addSkill(this.deps.skills.load(s.name));
          emit({ type: "skill_loaded", name: s.name, auto: true });
        } catch (e) {
          logger.warn({ skill: s.name, err: (e as Error).message }, "skill rejected");
        }
      }

      const ctx: ToolContext = { sessionId: this.sessionId, config, workspace, audit, logger, signal, sandbox, http };

      for (iterations = 1; iterations <= max; iterations++) {
        if (signal.aborted) {
          emit({ type: "cancelled" });
          return { outcome: "cancelled", finalText, iterations: iterations - 1 };
        }
        emit({ type: "iteration", n: iterations, max });

        if (await this.context.maybeSummarize(provider, config.model, this.systemPrompt(), signal)) {
          emit({ type: "context_summarized" });
        }

        // ---- model inference with streaming
        let text = "";
        const calls: ToolCall[] = [];
        let attempt = 0;
        for (;;) {
          try {
            text = "";
            calls.length = 0;
            for await (const ev of provider.stream({
              model: config.model,
              messages: this.context.build(this.systemPrompt()),
              tools: registry.specs(),
              temperature: 0.2,
              contextWindow: config.contextWindow,
              signal,
            })) {
              if (signal.aborted) break;
              if (ev.type === "text") {
                text += ev.delta;
                emit({ type: "text", delta: ev.delta });
              } else if (ev.type === "tool_call") {
                calls.push(ev.call);
              } else if (ev.type === "usage") {
                this.context.recordUsage(ev.usage.promptTokens, ev.usage.completionTokens);
                emit({
                  type: "usage",
                  usage: ev.usage,
                  contextTokens: this.context.estimate(this.systemPrompt()),
                  budget: this.context.budget,
                });
              }
            }
            break;
          } catch (e) {
            if (signal.aborted) break;
            // retry once only if nothing has been streamed to the user yet
            if (attempt++ < MAX_MODEL_RETRIES && text === "" && calls.length === 0) continue;
            throw e;
          }
        }
        if (signal.aborted) {
          emit({ type: "cancelled" });
          return { outcome: "cancelled", finalText: text, iterations };
        }

        // make call ids unique and non-empty (providers differ)
        const seen = new Set<string>();
        const bounded = calls.slice(0, MAX_TOOL_CALLS_PER_TURN).map((c) => {
          let id = c.id && !seen.has(c.id) ? c.id : `call_${randomUUID().slice(0, 8)}`;
          seen.add(id);
          return { ...c, id };
        });
        this.context.add({ role: "assistant", content: text, ...(bounded.length ? { toolCalls: bounded } : {}) });

        if (bounded.length === 0) {
          finalText = text;
          emit({ type: "final", text });
          return { outcome: "completed", finalText, iterations };
        }

        // ---- tool execution (sequential: approvals must be answered one at a time)
        for (const call of bounded) {
          emit({ type: "tool_call", call });
          const result = await executeToolCall(call, ctx, {
            registry,
            policy,
            approvals,
            onApprovalRequested: (i) => emit({ type: "approval_requested", ...i }),
          });
          this.afterTool(call, result);
          emit({ type: "tool_result", callId: call.id, result });
          this.context.add({ role: "tool", toolCallId: call.id, name: call.name, content: serializeToolResult(result) });
          // keep going on abort: remaining calls resolve instantly as CANCELLED so history stays well-formed
        }
        if (signal.aborted) {
          emit({ type: "cancelled" });
          return { outcome: "cancelled", finalText, iterations };
        }
        if (calls.length > MAX_TOOL_CALLS_PER_TURN) {
          // every dropped call still needs to be acknowledged so the model knows it did not run
          this.context.add({
            role: "user",
            content: `System notice: only ${MAX_TOOL_CALLS_PER_TURN} tool calls are executed per step; ${calls.length - MAX_TOOL_CALLS_PER_TURN} were not run. Re-issue them if still needed.`,
          });
        }
      }

      const msg = `Stopped after reaching the maximum of ${max} iterations. Ask me to continue if you want to proceed.`;
      emit({ type: "max_iterations", max });
      emit({ type: "final", text: msg });
      return { outcome: "max_iterations", finalText: msg, iterations: max };
    } catch (e) {
      if (signal.aborted) {
        emit({ type: "cancelled" });
        return { outcome: "cancelled", finalText, iterations };
      }
      const message = (e as Error).message;
      logger.error({ err: e }, "agent run failed");
      emit({ type: "error", message });
      return { outcome: "error", finalText: message, iterations };
    } finally {
      externalSignal?.removeEventListener("abort", onExternal);
      this.running = false;
      this.abort = null;
    }
  }

  /** Deterministic bookkeeping so key facts survive summarisation. */
  private afterTool(call: ToolCall, r: ToolResult): void {
    const args = (call.arguments ?? {}) as { path?: unknown };
    if (r.ok && (call.name === "write_file" || call.name === "edit_file") && typeof args.path === "string") {
      this.context.noteFileModified(args.path);
    }
    if (!r.ok) {
      if (r.error?.code === "REJECTED") this.context.pinSecurityConstraint(`Human rejected ${call.name} ${JSON.stringify(call.arguments).slice(0, 120)}`);
      else if (r.error?.code === "DENIED") this.context.pinSecurityConstraint(`Denied by policy: ${r.error.message}`.slice(0, 200));
      else this.context.noteIssue(`${call.name} failed: ${r.error?.code} ${r.error?.message}`);
    }
  }
}
