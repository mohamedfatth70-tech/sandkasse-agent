import { randomUUID } from "node:crypto";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { ToolCall, ToolSpec } from "../providers/types.js";
import { detectInjection, type ApprovalHandler, type PolicyEngine } from "../security/index.js";
import { fileTools } from "./file-tools.js";
import { shellExecuteTool } from "./shell-tool.js";
import { ToolError, type ToolContext, type ToolDefinition, type ToolErrorCode, type ToolResult } from "./types.js";
import { webFetchTool } from "./web-tool.js";

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  register(tool: ToolDefinition<any>): this {
    if (this.tools.has(tool.name)) throw new Error(`Duplicate tool name: ${tool.name}`);
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(tool.name)) throw new Error(`Invalid tool name: ${tool.name}`);
    this.tools.set(tool.name, tool);
    return this;
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  list(): ToolDefinition[] {
    return [...this.tools.values()];
  }

  /** Provider-independent tool specs for the model. */
  specs(): ToolSpec[] {
    return this.list().map((t) => {
      const schema = zodToJsonSchema(t.schema, { target: "openApi3", $refStrategy: "none" }) as Record<string, unknown>;
      delete schema["$schema"];
      return { name: t.name, description: t.description, parameters: schema };
    });
  }
}

export function createDefaultRegistry(): ToolRegistry {
  const r = new ToolRegistry();
  for (const t of fileTools) r.register(t);
  r.register(shellExecuteTool);
  r.register(webFetchTool);
  return r;
}

export interface ExecutorDeps {
  registry: ToolRegistry;
  policy: PolicyEngine;
  approvals: ApprovalHandler;
  onApprovalRequested?: (info: { id: string; tool: string; summary: string }) => void;
}

/**
 * The single choke point for every tool invocation:
 *   unknown tool → Zod validation → risk classification → policy → human approval
 *   → execution with timeout/cancellation → audit → structured result.
 * Nothing in here throws; failures become structured results ("error containment").
 */
export async function executeToolCall(call: ToolCall, ctx: ToolContext, deps: ExecutorDeps): Promise<ToolResult> {
  const started = Date.now();
  const fail = (code: ToolErrorCode, message: string): ToolResult => ({
    ok: false,
    tool: call.name,
    error: { code, message },
    durationMs: Date.now() - started,
  });
  const { audit, sessionId } = ctx;

  try {
    audit.record("tool.requested", sessionId, { callId: call.id, arguments: call.arguments }, call.name);

    const tool = deps.registry.get(call.name);
    if (!tool) {
      audit.record("tool.denied", sessionId, { reason: "unknown tool" }, call.name);
      return fail("UNKNOWN_TOOL", `Unknown tool: ${call.name}. Available: ${deps.registry.list().map((t) => t.name).join(", ")}`);
    }
    if (call.argumentError) {
      audit.record("tool.validation_failed", sessionId, { error: call.argumentError }, call.name);
      return fail("VALIDATION", `Could not parse arguments: ${call.argumentError}`);
    }

    // 1. Validate arguments (strict: unknown keys rejected)
    const strict = (tool.schema as any).strict ? (tool.schema as any).strict() : tool.schema;
    const parsed = strict.safeParse(call.arguments);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i: any) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
      audit.record("tool.validation_failed", sessionId, { error: msg }, call.name);
      return fail("VALIDATION", `Invalid arguments: ${msg}`);
    }
    const args = parsed.data;

    const injection = detectInjection(JSON.stringify(args));
    if (injection.length) audit.record("security.violation", sessionId, { kind: "possible_injection_in_args", patterns: injection }, call.name);

    // 2. Risk + policy
    const risk = tool.risk?.(args, ctx) ?? {};
    const decision = deps.policy.authorize(tool.name, tool.permissions, risk);
    if (decision.action === "deny") {
      audit.record("tool.denied", sessionId, { reason: decision.reason }, call.name);
      return fail("DENIED", decision.reason);
    }

    // 3. Human approval
    if (decision.action === "ask") {
      const id = randomUUID();
      const summary = tool.summarize(args);
      audit.record("tool.approval_requested", sessionId, { id, summary, reasons: decision.reasons }, call.name);
      deps.onApprovalRequested?.({ id, tool: tool.name, summary });
      const verdict = await deps.approvals.request(
        {
          id,
          sessionId,
          tool: tool.name,
          permissions: tool.permissions,
          summary,
          args,
          reasons: decision.reasons,
          destructive: decision.destructive,
        },
        ctx.signal,
      );
      if (!verdict.approved) {
        audit.record("tool.rejected", sessionId, { id, reason: verdict.reason }, call.name);
        return fail("REJECTED", `Human rejected this action${verdict.reason ? `: ${verdict.reason}` : ""}`);
      }
      audit.record("tool.approved", sessionId, { id, remember: !!verdict.remember }, call.name);
      if (verdict.remember && !decision.destructive) deps.policy.remember(tool.name);
    }

    // 4. Execute with timeout + cancellation
    if (ctx.signal.aborted) return fail("CANCELLED", "Cancelled before execution");
    const timeoutCtl = new AbortController();
    const onAbort = () => timeoutCtl.abort();
    ctx.signal.addEventListener("abort", onAbort, { once: true });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timeoutCtl.abort();
        reject(new ToolError("TIMEOUT", `Tool exceeded ${tool.timeoutMs}ms`));
      }, tool.timeoutMs);
    });
    try {
      const out = await Promise.race([tool.execute(args, { ...ctx, signal: timeoutCtl.signal }), timeout]);
      const result: ToolResult = { ok: true, tool: tool.name, data: out.data, truncated: out.truncated, durationMs: Date.now() - started };
      audit.record("tool.executed", sessionId, { callId: call.id, durationMs: result.durationMs, truncated: !!out.truncated }, call.name);
      return result;
    } finally {
      clearTimeout(timer);
      ctx.signal.removeEventListener("abort", onAbort);
    }
  } catch (e) {
    if (e instanceof ToolError) {
      audit.record("tool.failed", sessionId, { code: e.code, message: e.message }, call.name);
      return fail(e.code, e.message);
    }
    if (ctx.signal.aborted) return fail("CANCELLED", "Cancelled");
    const err = e as NodeJS.ErrnoException;
    ctx.logger.error({ err, tool: call.name }, "tool crashed");
    audit.record("tool.failed", sessionId, { code: "INTERNAL", message: err.message }, call.name);
    // do not leak host paths / stack traces to the model
    return fail(err.code === "ENOENT" ? "NOT_FOUND" : "INTERNAL", err.code === "ENOENT" ? "File or directory not found" : "Internal tool error");
  }
}
