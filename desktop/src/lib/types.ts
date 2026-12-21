/** Wire types shared with the API (mirrors src/agent/types.ts; kept separate so the UI bundle has no Node deps). */
export type PermissionLevel = "READ" | "WRITE" | "EXECUTE";

export interface ToolResult {
  ok: boolean;
  tool: string;
  data?: unknown;
  error?: { code: string; message: string };
  truncated?: boolean;
  durationMs: number;
}

export interface ApprovalRequest {
  id: string;
  tool: string;
  permissions: PermissionLevel[];
  summary: string;
  args: unknown;
  reasons: string[];
  destructive: boolean;
}

export interface SkillMeta {
  name: string;
  description: string;
  version: string;
  tags: string[];
}

export interface Policy {
  granted: PermissionLevel[];
  requireApproval: boolean;
}

export interface ContextStats {
  messages: number;
  estimatedTokens: number;
  budget: number;
  window: number;
  summarizations: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
}

export interface AppConfig {
  provider: string;
  model: string;
  workspace: string;
  contextWindow: number;
  maxIterations: number;
  sandbox: { image: string; memory: string; cpus: string; network: boolean };
  webAllowlist: string[];
}

export type StreamPayload =
  | { event: "iteration"; data: { n: number; max: number } }
  | { event: "text"; data: { delta: string } }
  | { event: "tool_call"; data: { call: { id: string; name: string; arguments: unknown } } }
  | { event: "approval_requested"; data: { id: string; tool: string; summary: string } }
  | { event: "tool_result"; data: { callId: string; result: ToolResult } }
  | { event: "skill_loaded"; data: { name: string; auto: boolean } }
  | { event: "context_summarized"; data: Record<string, never> }
  | { event: "usage"; data: { contextTokens: number; budget: number } }
  | { event: "final"; data: { text: string } }
  | { event: "error"; data: { message: string } }
  | { event: "cancelled"; data: Record<string, never> }
  | { event: "max_iterations"; data: { max: number } }
  | { event: "done"; data: { outcome: string; iterations: number } };

export type ChatItem =
  | { id: string; kind: "user"; text: string }
  | { id: string; kind: "assistant"; text: string }
  | { id: string; kind: "tool"; callId: string; name: string; args: unknown; result?: ToolResult }
  | { id: string; kind: "notice"; tone: "info" | "warn" | "error"; text: string };

declare global {
  interface Window {
    sandkasse?: { getConnection(): Promise<{ baseUrl: string; token: string }> };
  }
}
