#!/usr/bin/env node
import readline from "node:readline";
import { parseArgs } from "node:util";
import { createSession } from "../agent/session.js";
import type { AgentEvent } from "../agent/types.js";
import { loadConfig, ProviderName, PermissionLevel, type CliOverrides } from "../config/index.js";
import { AuditLog, type ApprovalHandler, type ApprovalRequest } from "../security/index.js";

const HELP = `sandkasse - secure terminal AI coding agent

Usage:
  sandkasse [chat]                 interactive session (default)
  sandkasse run "<instruction>"    run one instruction and exit
  sandkasse serve                  start the local API (used by the desktop app)
  sandkasse skills                 list discovered skills
  sandkasse audit-verify [file]    verify the audit log hash chain

Options:
  --provider <ollama|vllm|openai-compatible>
  --model <name>            --base-url <url>
  --workspace <dir>         --permissions READ,WRITE,EXECUTE
  --max-iterations <n>      --port <n>      --help
`;

const C = { dim: "\x1b[2m", red: "\x1b[31m", green: "\x1b[32m", yellow: "\x1b[33m", cyan: "\x1b[36m", reset: "\x1b[0m" };

function parseCli(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      provider: { type: "string" },
      model: { type: "string" },
      "base-url": { type: "string" },
      workspace: { type: "string" },
      permissions: { type: "string" },
      "max-iterations": { type: "string" },
      port: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const overrides: CliOverrides = {};
  if (values.provider) {
    const p = ProviderName.safeParse(values.provider);
    if (!p.success) throw new Error(`Unknown provider "${values.provider}". Use: ${ProviderName.options.join(", ")}`);
    overrides.provider = p.data;
  }
  if (values.model) overrides.model = values.model;
  if (values["base-url"]) overrides.baseUrl = values["base-url"];
  if (values.workspace) overrides.workspace = values.workspace;
  if (values.permissions) {
    overrides.permissions = values.permissions.split(",").map((s) => PermissionLevel.parse(s.trim().toUpperCase()));
  }
  if (values["max-iterations"]) overrides.maxIterations = Number(values["max-iterations"]);
  if (values.port) overrides.port = Number(values.port);
  return { overrides, positionals, help: !!values.help };
}

class CliApprovals implements ApprovalHandler {
  constructor(private readonly ask: (q: string) => Promise<string>) {}
  async request(req: ApprovalRequest, signal?: AbortSignal) {
    process.stdout.write(
      `\n${C.yellow}⚠ Approval required${C.reset} [${req.permissions.join("+")}]${req.destructive ? ` ${C.red}DESTRUCTIVE${C.reset}` : ""}\n` +
        `  tool:   ${req.tool}\n  action: ${req.summary}\n` +
        (req.reasons.length ? `  why:    ${req.reasons.join("; ")}\n` : ""),
    );
    if (signal?.aborted) return { approved: false, reason: "cancelled" };
    const ans = (await this.ask(`  Allow? [y]es / [n]o${req.destructive ? "" : " / [a]lways this session"}: `)).trim().toLowerCase();
    if (ans === "y" || ans === "yes") return { approved: true };
    if ((ans === "a" || ans === "always") && !req.destructive) return { approved: true, remember: true };
    return { approved: false, reason: "rejected by user" };
  }
}

function render(e: AgentEvent): void {
  switch (e.type) {
    case "text":
      process.stdout.write(e.delta);
      break;
    case "tool_call":
      process.stdout.write(`\n${C.cyan}→ ${e.call.name}${C.reset} ${C.dim}${JSON.stringify(e.call.arguments).slice(0, 200)}${C.reset}\n`);
      break;
    case "tool_result":
      process.stdout.write(
        e.result.ok
          ? `${C.green}✓${C.reset} ${C.dim}${e.result.tool} ${e.result.durationMs}ms${e.result.truncated ? " (truncated)" : ""}${C.reset}\n`
          : `${C.red}✗ ${e.result.tool}: ${e.result.error?.code} ${e.result.error?.message}${C.reset}\n`,
      );
      break;
    case "skill_loaded":
      process.stdout.write(`${C.dim}[skill loaded: ${e.name}]${C.reset}\n`);
      break;
    case "context_summarized":
      process.stdout.write(`${C.dim}[context summarised]${C.reset}\n`);
      break;
    case "max_iterations":
      process.stdout.write(`\n${C.yellow}Reached max iterations (${e.max}).${C.reset}\n`);
      break;
    case "error":
      process.stdout.write(`\n${C.red}Error: ${e.message}${C.reset}\n`);
      break;
    case "cancelled":
      process.stdout.write(`\n${C.yellow}Cancelled.${C.reset}\n`);
      break;
    default:
      break;
  }
}

async function main(): Promise<number> {
  const { overrides, positionals, help } = parseCli(process.argv.slice(2));
  const cmd = positionals[0] ?? "chat";
  if (help || cmd === "help") {
    process.stdout.write(HELP);
    return 0;
  }
  const config = loadConfig(process.env, overrides);

  if (cmd === "audit-verify") {
    const res = AuditLog.verifyChain(positionals[1] ?? config.auditLogPath);
    process.stdout.write(res.ok ? "Audit chain OK\n" : `Audit chain BROKEN at seq ${res.brokenAt}\n`);
    return res.ok ? 0 : 2;
  }
  if (cmd === "skills") {
    const { SkillRegistry } = await import("../skills/skills.js");
    const reg = new SkillRegistry(config.skillsDir);
    for (const s of reg.discover()) process.stdout.write(`${s.name}@${s.version}  [${s.tags.join(", ")}]\n  ${s.description}\n`);
    for (const e of reg.errors) process.stdout.write(`${C.red}invalid: ${e.file}: ${e.error}${C.reset}\n`);
    return 0;
  }
  if (cmd === "serve") {
    const { startServer } = await import("../server/main.js");
    const { token, config: c } = await startServer(process.env, overrides.port);
    process.stdout.write(`Sandkasse API listening on http://127.0.0.1:${c.port}\nBearer token: ${token}\n`);
    return await new Promise<number>(() => {});
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q: string) => new Promise<string>((res) => rl.question(q, res));
  const session = createSession(config, { approvals: new CliApprovals(ask) });
  const { agent } = session;

  process.on("SIGINT", () => {
    if (agent.isRunning) agent.cancel();
    else {
      rl.close();
      process.exit(130);
    }
  });

  process.stdout.write(
    `${C.dim}provider=${config.provider} model=${config.model} workspace=${config.workspace}\n` +
      `permissions=${session.policyController.get().granted.join(",") || "none"} approval=${config.requireApproval ? "on" : "off"}${C.reset}\n`,
  );

  if (cmd === "run") {
    const instruction = positionals.slice(1).join(" ").trim();
    if (!instruction) throw new Error('Usage: sandkasse run "<instruction>"');
    const r = await agent.run(instruction, render);
    process.stdout.write("\n");
    rl.close();
    return r.outcome === "completed" ? 0 : 1;
  }

  process.stdout.write(`Type your instruction. /help for commands, Ctrl+C cancels a running task.\n`);
  for (;;) {
    const line = (await ask(`\n${C.green}you>${C.reset} `)).trim();
    if (!line) continue;
    if (line === "/exit" || line === "/quit") break;
    if (line === "/help") {
      process.stdout.write("/skills  /context  /permissions  /exit\n");
      continue;
    }
    if (line === "/skills") {
      for (const s of session.skills.list()) process.stdout.write(`  ${s.name} - ${s.description}\n`);
      continue;
    }
    if (line === "/permissions") {
      process.stdout.write(`  ${JSON.stringify(session.policyController.get())}\n  (change at start with --permissions; the model cannot change them)\n`);
      continue;
    }
    if (line === "/context") {
      const s = agent.context.stats(agent.systemPrompt());
      process.stdout.write(`  ~${s.estimatedTokens}/${s.budget} tokens (window ${s.window}), ${s.messages} messages, ${s.summarizations} summaries\n`);
      continue;
    }
    await agent.run(line, render);
    process.stdout.write("\n");
  }
  rl.close();
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    process.stderr.write(`${C.red}${(e as Error).message}${C.reset}\n`);
    process.exit(1);
  },
);
