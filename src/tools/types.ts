import type { z } from "zod";
import type { Config, PermissionLevel } from "../config/index.js";
import type { Logger } from "../logging/index.js";
import type { AuditLog, ToolRisk, Workspace } from "../security/index.js";
import type { SandboxRunner } from "./sandbox.js";
import type { HttpGet } from "./http-client.js";

export interface ToolContext {
  sessionId: string;
  config: Config;
  workspace: Workspace;
  audit: AuditLog;
  logger: Logger;
  signal: AbortSignal;
  sandbox: SandboxRunner;
  http: HttpGet;
}

/** Structured result returned by every tool. */
export interface ToolResult {
  ok: boolean;
  tool: string;
  data?: unknown;
  error?: { code: ToolErrorCode; message: string };
  truncated?: boolean;
  durationMs: number;
}

export type ToolErrorCode =
  | "VALIDATION"
  | "DENIED"
  | "REJECTED"
  | "TIMEOUT"
  | "CANCELLED"
  | "NOT_FOUND"
  | "WORKSPACE"
  | "TOO_LARGE"
  | "EXISTS"
  | "NO_MATCH"
  | "AMBIGUOUS"
  | "SSRF"
  | "SANDBOX"
  | "UNKNOWN_TOOL"
  | "INTERNAL";

export class ToolError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ToolError";
  }
}

export interface ToolOutput {
  data: unknown;
  truncated?: boolean;
}

export interface ToolDefinition<S extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  schema: S;
  permissions: PermissionLevel[];
  timeoutMs: number;
  /** Human-readable one-liner for approval prompts and audit. */
  summarize(args: z.infer<S>): string;
  /** Optional per-call risk classification (e.g. destructive shell commands). */
  risk?(args: z.infer<S>, ctx: ToolContext): ToolRisk;
  execute(args: z.infer<S>, ctx: ToolContext): Promise<ToolOutput>;
}

export const MAX_FILE_BYTES = 1_000_000;
export const MAX_OUTPUT_CHARS = 60_000;
