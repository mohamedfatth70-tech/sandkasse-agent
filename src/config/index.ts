import path from "node:path";
import { z } from "zod";

export const PermissionLevel = z.enum(["READ", "WRITE", "EXECUTE"]);
export type PermissionLevel = z.infer<typeof PermissionLevel>;

export const ProviderName = z.enum(["ollama", "vllm", "openai-compatible"]);
export type ProviderName = z.infer<typeof ProviderName>;

const bool = (v: string | undefined, d: boolean): boolean =>
  v === undefined || v === "" ? d : ["1", "true", "yes", "on"].includes(v.toLowerCase());

const list = (v: string | undefined): string[] =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export const ConfigSchema = z.object({
  provider: ProviderName,
  model: z.string().min(1),
  baseUrl: z.string().url().optional(),
  apiKey: z.string().optional(),
  workspace: z.string().min(1),
  grantedPermissions: z.array(PermissionLevel),
  requireApproval: z.boolean(),
  contextWindow: z.number().int().min(1024),
  summarizeAt: z.number().min(0.2).max(0.95),
  maxIterations: z.number().int().min(1).max(200),
  sandbox: z.object({
    image: z.string().min(1),
    memory: z.string().min(1),
    cpus: z.string().min(1),
    network: z.boolean(),
    pidsLimit: z.number().int().min(16),
  }),
  webAllowlist: z.array(z.string()),
  logLevel: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]),
  auditLogPath: z.string(),
  skillsDir: z.string(),
  port: z.number().int().min(1).max(65535),
});
export type Config = z.infer<typeof ConfigSchema>;

export interface CliOverrides {
  provider?: string;
  model?: string;
  baseUrl?: string;
  workspace?: string;
  permissions?: string[];
  port?: number;
  maxIterations?: number;
}

/** Defaults per provider when no base URL is given. */
export const DEFAULT_BASE_URLS: Record<ProviderName, string> = {
  ollama: "http://127.0.0.1:11434",
  vllm: "http://127.0.0.1:8000/v1",
  "openai-compatible": "https://api.openai.com/v1",
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env, cli: CliOverrides = {}): Config {
  const perms = cli.permissions ?? list(env.SANDKASSE_PERMISSIONS ?? "READ").map((p) => p.toUpperCase());
  const cfg = ConfigSchema.parse({
    provider: cli.provider ?? env.SANDKASSE_PROVIDER ?? "ollama",
    model: cli.model ?? env.SANDKASSE_MODEL ?? "qwen2.5-coder:14b",
    baseUrl: cli.baseUrl ?? (env.SANDKASSE_BASE_URL || undefined),
    apiKey: env.SANDKASSE_API_KEY || undefined,
    workspace: path.resolve(cli.workspace ?? env.SANDKASSE_WORKSPACE ?? "./workspace"),
    grantedPermissions: perms,
    requireApproval: bool(env.SANDKASSE_REQUIRE_APPROVAL, true),
    contextWindow: Number(env.SANDKASSE_CONTEXT_WINDOW ?? 32768),
    summarizeAt: Number(env.SANDKASSE_SUMMARIZE_AT ?? 0.75),
    maxIterations: cli.maxIterations ?? Number(env.SANDKASSE_MAX_ITERATIONS ?? 25),
    sandbox: {
      image: env.SANDKASSE_SANDBOX_IMAGE ?? "node:22-slim",
      memory: env.SANDKASSE_SANDBOX_MEMORY ?? "512m",
      cpus: env.SANDKASSE_SANDBOX_CPUS ?? "1",
      network: bool(env.SANDKASSE_SANDBOX_NETWORK, false),
      pidsLimit: Number(env.SANDKASSE_SANDBOX_PIDS ?? 128),
    },
    webAllowlist: list(env.SANDKASSE_WEB_ALLOWLIST).map((h) => h.toLowerCase()),
    logLevel: env.SANDKASSE_LOG_LEVEL ?? "info",
    auditLogPath: path.resolve(env.SANDKASSE_AUDIT_LOG ?? "./.sandkasse/audit.jsonl"),
    skillsDir: path.resolve(env.SANDKASSE_SKILLS_DIR ?? "./skills"),
    port: Number(env.SANDKASSE_PORT ?? 7878),
  });
  return cfg;
}

export function resolveBaseUrl(cfg: Pick<Config, "provider" | "baseUrl">): string {
  return (cfg.baseUrl ?? DEFAULT_BASE_URLS[cfg.provider]).replace(/\/+$/, "");
}
