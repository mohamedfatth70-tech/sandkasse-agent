import type { ToolCall, Usage } from "../providers/types.js";
import type { ToolResult } from "../tools/types.js";

export type AgentEvent =
  | { type: "iteration"; n: number; max: number }
  | { type: "text"; delta: string }
  | { type: "tool_call"; call: ToolCall }
  | { type: "approval_requested"; id: string; tool: string; summary: string }
  | { type: "tool_result"; callId: string; result: ToolResult }
  | { type: "skill_loaded"; name: string; auto: boolean }
  | { type: "context_summarized" }
  | { type: "usage"; usage: Usage; contextTokens: number; budget: number }
  | { type: "final"; text: string }
  | { type: "error"; message: string }
  | { type: "cancelled" }
  | { type: "max_iterations"; max: number };

export type AgentOutcome = "completed" | "cancelled" | "max_iterations" | "error";

export interface RunResult {
  outcome: AgentOutcome;
  finalText: string;
  iterations: number;
}
