import type { PermissionLevel } from "../config/index.js";

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  tool: string;
  permissions: PermissionLevel[];
  summary: string;
  args: unknown;
  /** Why a human is being asked (e.g. "destructive command: rm"). */
  reasons: string[];
  destructive: boolean;
}

export type ApprovalDecision = { approved: boolean; remember?: boolean; reason?: string };

/** Implemented by the CLI (stdin prompt) and the desktop UI (dialog). Never by the model. */
export interface ApprovalHandler {
  request(req: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision>;
}

/** Fail-closed handler used when no human is available. */
export const denyAllApprovals: ApprovalHandler = {
  async request() {
    return { approved: false, reason: "No approval handler configured (fail-closed)" };
  },
};

export type PolicyDecision =
  | { action: "allow" }
  | { action: "ask"; reasons: string[]; destructive: boolean }
  | { action: "deny"; reason: string };

export interface ToolRisk {
  /** Set by a tool's own risk check (e.g. shell command classification). */
  destructive?: boolean;
  blocked?: boolean;
  reasons?: string[];
}

export interface PolicyState {
  granted: PermissionLevel[];
  requireApproval: boolean;
}

/**
 * The security policy. It is owned by the host process (CLI / desktop main process).
 * No tool and no model output has a reference to the mutators: the agent only sees
 * `authorize()`. Permission changes are only possible through `PolicyController`, which
 * is handed to the human-facing layer exclusively.
 */
export class PolicyEngine {
  private granted: Set<PermissionLevel>;
  private requireApproval: boolean;
  private readonly remembered = new Set<string>();

  constructor(state: PolicyState) {
    this.granted = new Set(state.granted);
    this.requireApproval = state.requireApproval;
  }

  snapshot(): PolicyState {
    return { granted: [...this.granted], requireApproval: this.requireApproval };
  }

  authorize(tool: string, required: PermissionLevel[], risk: ToolRisk = {}): PolicyDecision {
    if (risk.blocked) return { action: "deny", reason: `Blocked by policy: ${(risk.reasons ?? []).join("; ") || "unsafe request"}` };
    for (const p of required) {
      if (!this.granted.has(p)) return { action: "deny", reason: `Permission ${p} is not granted for this session` };
    }
    const sensitive = required.some((p) => p === "WRITE" || p === "EXECUTE");
    const destructive = !!risk.destructive;
    // Destructive operations ALWAYS require a human, even if "remembered" or approvals are off.
    if (destructive) return { action: "ask", reasons: risk.reasons ?? ["potentially destructive"], destructive: true };
    if (sensitive && this.requireApproval && !this.remembered.has(tool)) {
      return { action: "ask", reasons: [`${required.join("+")} operation`], destructive: false };
    }
    return { action: "allow" };
  }

  remember(tool: string): void {
    this.remembered.add(tool);
  }

  /** @internal only reachable through PolicyController */
  _set(state: Partial<PolicyState>): void {
    if (state.granted) this.granted = new Set(state.granted);
    if (state.requireApproval !== undefined) this.requireApproval = state.requireApproval;
    this.remembered.clear();
  }
}

/** Human-facing handle for changing permissions. Never passed into the agent or tools. */
export class PolicyController {
  constructor(private readonly engine: PolicyEngine) {}
  get(): PolicyState {
    return this.engine.snapshot();
  }
  set(state: Partial<PolicyState>): void {
    this.engine._set(state);
  }
}
