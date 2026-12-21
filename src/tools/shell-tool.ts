import { z } from "zod";
import { classifyCommand } from "../security/shell-policy.js";
import { wrapUntrusted } from "../security/untrusted.js";
import { WorkspaceViolation } from "../security/workspace.js";
import { ToolError, type ToolDefinition } from "./types.js";

const schema = z.object({
  command: z.string().min(1).max(4000),
  cwd: z.string().max(1024).default(".").describe("working directory, relative to the workspace"),
  timeout_seconds: z.number().int().min(1).max(300).default(60),
});

export const shellExecuteTool: ToolDefinition<typeof schema> = {
  name: "shell_execute",
  description:
    "Run a shell command inside an isolated Docker sandbox (no network by default, workspace mounted at /workspace, " +
    "resource limited). Use for running tests, builds and linters. Destructive commands require human approval.",
  schema,
  permissions: ["EXECUTE"],
  timeoutMs: 310_000,
  summarize: (a) => `$ ${a.command}`,
  risk(args) {
    const c = classifyCommand(args.command);
    return c.risk === "blocked"
      ? { blocked: true, reasons: c.reasons }
      : c.risk === "destructive"
        ? { destructive: true, reasons: c.reasons }
        : {};
  },
  async execute(args, ctx) {
    let cwdAbs: string;
    try {
      cwdAbs = ctx.workspace.resolve(args.cwd, { mustExist: true });
    } catch (e) {
      if (e instanceof WorkspaceViolation) throw new ToolError("WORKSPACE", e.message);
      throw e;
    }
    let res;
    try {
      res = await ctx.sandbox.run({
        command: args.command,
        workspaceRoot: ctx.workspace.root,
        cwd: ctx.workspace.relative(cwdAbs),
        timeoutMs: args.timeout_seconds * 1000,
        signal: ctx.signal,
      });
    } catch (e) {
      throw new ToolError("SANDBOX", (e as Error).message);
    }
    if (res.timedOut) throw new ToolError("TIMEOUT", `Command exceeded ${args.timeout_seconds}s and was killed`);
    return {
      data: {
        exitCode: res.exitCode,
        stdout: wrapUntrusted("shell:stdout", res.stdout),
        stderr: wrapUntrusted("shell:stderr", res.stderr),
        durationMs: res.durationMs,
      },
      truncated: res.truncated,
    };
  },
};
