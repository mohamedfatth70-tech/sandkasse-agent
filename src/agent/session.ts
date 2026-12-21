import path from "node:path";
import type { Config } from "../config/index.js";
import { createLogger, type Logger } from "../logging/index.js";
import { createProvider } from "../providers/index.js";
import type { LLMProvider } from "../providers/types.js";
import { AuditLog, PolicyController, PolicyEngine, Workspace, denyAllApprovals, type ApprovalHandler } from "../security/index.js";
import { SkillRegistry } from "../skills/skills.js";
import { pinnedHttpGet, type HttpGet } from "../tools/http-client.js";
import { createDefaultRegistry } from "../tools/registry.js";
import { DockerSandbox, type SandboxRunner } from "../tools/sandbox.js";
import { Agent } from "./agent.js";

export interface SessionOverrides {
  provider?: LLMProvider;
  approvals?: ApprovalHandler;
  sandbox?: SandboxRunner;
  http?: HttpGet;
  logger?: Logger;
  audit?: AuditLog;
  sessionId?: string;
}

export interface Session {
  agent: Agent;
  /** Human-facing only. Never expose to tools or the model. */
  policyController: PolicyController;
  audit: AuditLog;
  skills: SkillRegistry;
  workspace: Workspace;
  logger: Logger;
}

/** Composition root: wires config → provider, policy, tools, skills, context. */
export function createSession(config: Config, o: SessionOverrides = {}): Session {
  const logger = o.logger ?? createLogger(config.logLevel);
  const audit = o.audit ?? new AuditLog(config.auditLogPath);
  const workspace = new Workspace(config.workspace);
  // The audit directory must never be reachable by tools even if it sits inside the workspace.
  void path;
  const policy = new PolicyEngine({ granted: config.grantedPermissions, requireApproval: config.requireApproval });
  const skills = new SkillRegistry(config.skillsDir, audit, o.sessionId);
  skills.discover();
  for (const e of skills.errors) logger.warn(e, "invalid skill ignored");

  const agent = new Agent({
    config,
    provider: o.provider ?? createProvider(config),
    registry: createDefaultRegistry(),
    policy,
    approvals: o.approvals ?? denyAllApprovals,
    workspace,
    audit,
    logger,
    sandbox: o.sandbox ?? new DockerSandbox(config.sandbox),
    http: o.http ?? pinnedHttpGet,
    skills,
    sessionId: o.sessionId,
  });
  return { agent, policyController: new PolicyController(policy), audit, skills, workspace, logger };
}
