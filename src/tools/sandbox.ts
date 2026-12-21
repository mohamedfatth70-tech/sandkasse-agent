import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { Config } from "../config/index.js";

export interface SandboxRequest {
  command: string;
  /** Absolute host path of the workspace root: the ONLY host directory ever mounted. */
  workspaceRoot: string;
  /** Working directory relative to the workspace root. */
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  maxOutputBytes?: number;
}

export interface SandboxResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  durationMs: number;
}

export interface SandboxRunner {
  run(req: SandboxRequest): Promise<SandboxResult>;
}

/** Build the docker CLI args. Exported separately so the hardening flags are unit-testable. */
export function buildDockerArgs(
  cfg: Config["sandbox"],
  req: Pick<SandboxRequest, "command" | "workspaceRoot" | "cwd">,
  containerName: string,
  uid: number | undefined = process.getuid?.(),
  gid: number | undefined = process.getgid?.(),
): string[] {
  const user = uid !== undefined && gid !== undefined && uid !== 0 ? `${uid}:${gid}` : "65534:65534";
  const cwd = req.cwd === "." || req.cwd === "" ? "/workspace" : `/workspace/${req.cwd.replace(/^\/+/, "")}`;
  return [
    "run",
    "--rm",
    "--name",
    containerName,
    "--network",
    cfg.network ? "bridge" : "none",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=64m",
    "--pids-limit",
    String(cfg.pidsLimit),
    "--memory",
    cfg.memory,
    "--memory-swap",
    cfg.memory,
    "--cpus",
    cfg.cpus,
    "--user",
    user,
    "--env",
    "HOME=/tmp",
    "--mount",
    `type=bind,source=${req.workspaceRoot},target=/workspace`,
    "--workdir",
    cwd,
    cfg.image,
    "sh",
    "-c",
    req.command,
  ];
}

export class DockerSandbox implements SandboxRunner {
  constructor(private readonly cfg: Config["sandbox"]) {}

  run(req: SandboxRequest): Promise<SandboxResult> {
    const name = `sandkasse-${randomBytes(6).toString("hex")}`;
    const args = buildDockerArgs(this.cfg, req, name);
    const maxBytes = req.maxOutputBytes ?? 200_000;
    const started = Date.now();

    return new Promise((resolve, reject) => {
      const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      let truncated = false;
      let timedOut = false;
      let settled = false;

      const kill = () => {
        spawn("docker", ["kill", name], { stdio: "ignore" }).on("error", () => {});
        child.kill("SIGKILL");
      };
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, req.timeoutMs);
      const onAbort = () => kill();
      req.signal?.addEventListener("abort", onAbort, { once: true });

      const append = (cur: string, chunk: Buffer): string => {
        if (cur.length >= maxBytes) {
          truncated = true;
          return cur;
        }
        const next = cur + chunk.toString("utf8");
        if (next.length > maxBytes) {
          truncated = true;
          return next.slice(0, maxBytes);
        }
        return next;
      };
      child.stdout.on("data", (c: Buffer) => (stdout = append(stdout, c)));
      child.stderr.on("data", (c: Buffer) => (stderr = append(stderr, c)));

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        req.signal?.removeEventListener("abort", onAbort);
        fn();
      };
      child.on("error", (e) =>
        finish(() => reject(new Error(`Docker is not available (${e.message}). Shell execution is disabled without a sandbox.`))),
      );
      child.on("close", (code) =>
        finish(() => resolve({ exitCode: code, stdout, stderr, timedOut, truncated, durationMs: Date.now() - started })),
      );
    });
  }
}
