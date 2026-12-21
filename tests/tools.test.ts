import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { executeToolCall } from "../src/tools/registry.js";
import { buildDockerArgs } from "../src/tools/sandbox.js";
import { isSafeRegex } from "../src/tools/file-tools.js";
import { setResolverForTests } from "../src/tools/web-tool.js";
import type { HttpGet } from "../src/tools/http-client.js";
import type { ToolResult } from "../src/tools/types.js";
import { call, fakeSandbox, makeCtx, makeDeps, testConfig, tmpDir } from "./helpers.js";

async function run(dir: string, name: string, args: unknown, over: Parameters<typeof makeCtx>[1] = {}, deps = makeDeps()): Promise<ToolResult> {
  return executeToolCall(call(name, args), makeCtx(dir, over), deps);
}

describe("file tools", () => {
  it("write_file creates, refuses to overwrite by default, and overwrites when asked (with approval)", async () => {
    const dir = tmpDir();
    expect((await run(dir, "write_file", { path: "a/b.txt", content: "one" })).ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, "a/b.txt"), "utf8")).toBe("one");

    const again = await run(dir, "write_file", { path: "a/b.txt", content: "two" });
    expect(again.ok).toBe(false);
    expect(again.error?.code).toBe("EXISTS");
    expect(fs.readFileSync(path.join(dir, "a/b.txt"), "utf8")).toBe("one");

    expect((await run(dir, "write_file", { path: "a/b.txt", content: "two", overwrite: true })).ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, "a/b.txt"), "utf8")).toBe("two");
  });

  it("overwrite is treated as destructive and needs a human even with approvals off", async () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, "f.txt"), "orig");
    let asked = 0;
    const deps = makeDeps({ approvals: { request: async () => (asked++, { approved: false }) } });
    const r = await run(dir, "write_file", { path: "f.txt", content: "x", overwrite: true }, {}, deps);
    expect(asked).toBe(1);
    expect(r.error?.code).toBe("REJECTED");
    expect(fs.readFileSync(path.join(dir, "f.txt"), "utf8")).toBe("orig");
  });

  it("rejects oversize content via validation", async () => {
    const r = await run(tmpDir(), "write_file", { path: "big.txt", content: "x".repeat(1_000_001) });
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("VALIDATION");
  });

  it("read_file returns numbered, untrusted-wrapped content and supports offset/limit", async () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, "f.txt"), "l1\nl2\nl3\nl4");
    const r = await run(dir, "read_file", { path: "f.txt", offset: 2, limit: 2 });
    expect(r.ok).toBe(true);
    const content = (r.data as { content: string }).content;
    expect(content).toContain("2\tl2");
    expect(content).toContain("3\tl3");
    expect(content).not.toContain("l4");
    expect(content).toContain("<untrusted_content");
    expect(r.truncated).toBe(true);
  });

  it("read_file refuses traversal, symlink escapes, binaries and oversized files", async () => {
    const outside = tmpDir("sk-out-");
    fs.writeFileSync(path.join(outside, "s.txt"), "secret");
    const dir = tmpDir();
    fs.symlinkSync(path.join(outside, "s.txt"), path.join(dir, "ln"));
    fs.writeFileSync(path.join(dir, "bin.dat"), Buffer.from([1, 2, 0, 3]));
    fs.writeFileSync(path.join(dir, "big.txt"), "x".repeat(1_100_000));

    expect((await run(dir, "read_file", { path: "../x" })).error?.code).toBe("WORKSPACE");
    expect((await run(dir, "read_file", { path: path.join(outside, "s.txt") })).error?.code).toBe("WORKSPACE");
    expect((await run(dir, "read_file", { path: "ln" })).error?.code).toBe("WORKSPACE");
    expect((await run(dir, "read_file", { path: "bin.dat" })).error?.code).toBe("VALIDATION");
    expect((await run(dir, "read_file", { path: "big.txt" })).error?.code).toBe("TOO_LARGE");
    expect((await run(dir, "read_file", { path: "missing.txt" })).error?.code).toBe("WORKSPACE");
  });

  it("write_file cannot write through a symlinked directory pointing outside", async () => {
    const outside = tmpDir("sk-out-");
    const dir = tmpDir();
    fs.symlinkSync(outside, path.join(dir, "esc"));
    const r = await run(dir, "write_file", { path: "esc/pwn.txt", content: "x" });
    expect(r.error?.code).toBe("WORKSPACE");
    expect(fs.existsSync(path.join(outside, "pwn.txt"))).toBe(false);
  });

  it("edit_file requires an exact, unique match unless replace_all", async () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, "f.ts"), "foo bar foo");
    expect((await run(dir, "edit_file", { path: "f.ts", old_string: "zzz", new_string: "y" })).error?.code).toBe("NO_MATCH");
    expect((await run(dir, "edit_file", { path: "f.ts", old_string: "foo", new_string: "y" })).error?.code).toBe("AMBIGUOUS");
    expect((await run(dir, "edit_file", { path: "f.ts", old_string: "bar", new_string: "baz" })).ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, "f.ts"), "utf8")).toBe("foo baz foo");
    const all = await run(dir, "edit_file", { path: "f.ts", old_string: "foo", new_string: "$&x", replace_all: true });
    expect(all.ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, "f.ts"), "utf8")).toBe("$&x baz $&x");
  });

  it("list_files lists, recurses, and hides protected and dependency dirs", async () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, "src"));
    fs.mkdirSync(path.join(dir, "node_modules/x"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/a.ts"), "a");
    fs.writeFileSync(path.join(dir, ".env"), "SECRET=1");
    fs.writeFileSync(path.join(dir, "node_modules/x/i.js"), "i");
    const r = await run(dir, "list_files", { recursive: true });
    const paths = (r.data as { entries: Array<{ path: string }> }).entries.map((e) => e.path);
    expect(paths).toContain("src/a.ts");
    expect(paths).not.toContain(".env");
    expect(paths.some((p) => p.includes("node_modules/x/i.js"))).toBe(false);
  });

  it("grep_search finds matches, skips symlinks, and rejects catastrophic regexes", async () => {
    const outside = tmpDir("sk-out-");
    fs.writeFileSync(path.join(outside, "s.txt"), "needle outside");
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, "a.ts"), "const needle = 1;\nother");
    fs.symlinkSync(outside, path.join(dir, "linkdir"));
    const r = await run(dir, "grep_search", { pattern: "needle" });
    const text = (r.data as { matches: string }).matches;
    expect(text).toContain("a.ts:1:");
    expect(text).not.toContain("outside");
    expect((await run(dir, "grep_search", { pattern: "(a+)+$" })).error?.code).toBe("VALIDATION");
    expect((await run(dir, "grep_search", { pattern: "(" })).error?.code).toBe("VALIDATION");
    expect(isSafeRegex("foo.*bar")).toBe(true);
  });
});

describe("tool execution pipeline", () => {
  it("rejects unknown tools and invalid / extra arguments", async () => {
    const dir = tmpDir();
    expect((await run(dir, "rm_rf", {})).error?.code).toBe("UNKNOWN_TOOL");
    expect((await run(dir, "read_file", {})).error?.code).toBe("VALIDATION");
    expect((await run(dir, "read_file", { path: "a", sudo: true })).error?.code).toBe("VALIDATION");
    const r = await executeToolCall({ id: "x", name: "read_file", arguments: {}, argumentError: "bad json" }, makeCtx(dir), makeDeps());
    expect(r.error?.code).toBe("VALIDATION");
  });

  it("denies tools whose permission is not granted and never executes them", async () => {
    const dir = tmpDir();
    const deps = makeDeps({ granted: ["READ"] });
    const r = await run(dir, "write_file", { path: "x.txt", content: "x" }, {}, deps);
    expect(r.error?.code).toBe("DENIED");
    expect(fs.existsSync(path.join(dir, "x.txt"))).toBe(false);
    const sb = fakeSandbox();
    const s = await run(dir, "shell_execute", { command: "ls" }, { sandbox: sb }, deps);
    expect(s.error?.code).toBe("DENIED");
    expect(sb.calls).toHaveLength(0);
  });

  it("asks a human for write operations when approval is required, and honours rejection", async () => {
    const dir = tmpDir();
    const asked: string[] = [];
    const deps = makeDeps({ requireApproval: true, approvals: { request: async (r) => (asked.push(r.summary), { approved: false, reason: "no" }) } });
    const r = await run(dir, "write_file", { path: "x.txt", content: "x" }, {}, deps);
    expect(r.error?.code).toBe("REJECTED");
    expect(asked[0]).toContain("x.txt");
    expect(fs.existsSync(path.join(dir, "x.txt"))).toBe(false);
  });

  it("cancels pending approvals via abort signal (fail closed)", async () => {
    const dir = tmpDir();
    const ctl = new AbortController();
    const deps = makeDeps({
      requireApproval: true,
      approvals: { request: (_r, signal) => new Promise((res) => signal?.addEventListener("abort", () => res({ approved: false, reason: "cancelled" }))) },
    });
    const p = run(dir, "write_file", { path: "x.txt", content: "x" }, { signal: ctl.signal }, deps);
    ctl.abort();
    expect((await p).ok).toBe(false);
    expect(fs.existsSync(path.join(dir, "x.txt"))).toBe(false);
  });

  it("enforces per-tool timeouts", async () => {
    const dir = tmpDir();
    const deps = makeDeps();
    const tool = deps.registry.get("list_files")!;
    const slow = { ...tool, name: "slow_tool", timeoutMs: 30, execute: () => new Promise<never>(() => {}) };
    deps.registry.register(slow);
    const r = await executeToolCall(call("slow_tool", {}), makeCtx(dir), deps);
    expect(r.error?.code).toBe("TIMEOUT");
  });

  it("contains unexpected errors without leaking internals", async () => {
    const dir = tmpDir();
    const deps = makeDeps();
    deps.registry.register({ ...deps.registry.get("list_files")!, name: "boom", execute: async () => { throw new Error("secret /home/user/path"); } });
    const r = await executeToolCall(call("boom", {}), makeCtx(dir), deps);
    expect(r.error?.code).toBe("INTERNAL");
    expect(r.error?.message).not.toContain("/home/user");
  });

  it("writes an audit trail for each stage", async () => {
    const dir = tmpDir();
    const ctx = makeCtx(dir);
    const events: string[] = [];
    ctx.audit.onRecord((r) => events.push(r.event));
    await executeToolCall(call("write_file", { path: "a.txt", content: "x" }), ctx, makeDeps());
    expect(events).toEqual(["tool.requested", "tool.executed"]);
  });

  it("exposes JSON-schema specs for every tool", () => {
    const specs = makeDeps().registry.specs();
    expect(specs.map((s) => s.name).sort()).toEqual(["edit_file", "grep_search", "list_files", "read_file", "shell_execute", "web_fetch", "write_file"]);
    for (const s of specs) expect(s.parameters["type"]).toBe("object");
  });
});

describe("shell_execute", () => {
  it("runs in the sandbox, wraps output as untrusted, and blocks escalation commands", async () => {
    const dir = tmpDir();
    const sb = fakeSandbox(() => ({ stdout: "hi" }));
    const ok = await run(dir, "shell_execute", { command: "echo hi" }, { sandbox: sb });
    expect(ok.ok).toBe(true);
    expect((ok.data as { stdout: string }).stdout).toContain("<untrusted_content");
    const blocked = await run(dir, "shell_execute", { command: "sudo rm -rf /" }, { sandbox: sb });
    expect(blocked.error?.code).toBe("DENIED");
    expect(sb.calls).toEqual(["echo hi"]);
  });

  it("requires human approval for destructive commands even with approvals disabled", async () => {
    const dir = tmpDir();
    let asked = 0;
    const deps = makeDeps({ approvals: { request: async (r) => (asked++, expect(r.destructive).toBe(true), { approved: false }) } });
    const sb = fakeSandbox();
    const r = await run(dir, "shell_execute", { command: "rm -rf build" }, { sandbox: sb }, deps);
    expect(asked).toBe(1);
    expect(r.error?.code).toBe("REJECTED");
    expect(sb.calls).toHaveLength(0);
  });

  it("rejects cwd outside the workspace", async () => {
    const r = await run(tmpDir(), "shell_execute", { command: "ls", cwd: "../.." });
    expect(r.error?.code).toBe("WORKSPACE");
  });

  it("builds a hardened docker invocation", () => {
    const cfg = testConfig(tmpDir()).sandbox;
    const args = buildDockerArgs(cfg, { command: "ls", workspaceRoot: "/ws", cwd: "sub" }, "name1", 1000, 1000);
    const joined = args.join(" ");
    expect(joined).toContain("--network none");
    expect(joined).toContain("--cap-drop ALL");
    expect(joined).toContain("no-new-privileges");
    expect(joined).toContain("--read-only");
    expect(joined).toContain("--pids-limit");
    expect(joined).toContain("--memory 512m");
    expect(joined).toContain("--cpus 1");
    expect(joined).toContain("--user 1000:1000");
    expect(joined).toContain("source=/ws,target=/workspace");
    expect(joined).toContain("--workdir /workspace/sub");
    expect(joined).not.toContain("--privileged");
    expect(joined).not.toContain("docker.sock");
    expect(args.filter((a) => a === "--mount")).toHaveLength(1); // only the workspace is mounted
  });

  it("never runs the container as root", () => {
    const cfg = testConfig(tmpDir()).sandbox;
    const args = buildDockerArgs(cfg, { command: "ls", workspaceRoot: "/ws", cwd: "." }, "n", 0, 0);
    expect(args[args.indexOf("--user") + 1]).toBe("65534:65534");
  });

  it("enables bridge networking only when explicitly configured", () => {
    const cfg = { ...testConfig(tmpDir()).sandbox, network: true };
    expect(buildDockerArgs(cfg, { command: "ls", workspaceRoot: "/ws", cwd: "." }, "n", 1, 1)).toContain("bridge");
  });
});

describe("web_fetch", () => {
  const html = (body: string, status = 200, headers: Record<string, string> = {}) => ({
    status,
    headers: { "content-type": "text/html", ...headers },
    body: Buffer.from(body),
    truncated: false,
  });

  it("is disabled when the allowlist is empty", async () => {
    const r = await run(tmpDir(), "web_fetch", { url: "https://docs.example.com" });
    expect(r.error?.code).toBe("SSRF");
  });

  it("fetches allowlisted public hosts and wraps content as untrusted", async () => {
    setResolverForTests(async () => ["93.184.216.34"]);
    try {
      const dir = tmpDir();
      const http: HttpGet = async (t) => (expect(t.address).toBe("93.184.216.34"), html("<p>hello</p>"));
      const ctx = makeCtx(dir, { http });
      ctx.config.webAllowlist = ["docs.example.com"];
      const r = await executeToolCall(call("web_fetch", { url: "https://docs.example.com/a" }), ctx, makeDeps());
      expect(r.ok).toBe(true);
      expect((r.data as { content: string }).content).toContain("<untrusted_content");
    } finally {
      setResolverForTests(undefined);
    }
  });

  it("re-validates every redirect hop (redirect to metadata IP / non-allowlisted host is blocked)", async () => {
    setResolverForTests(async () => ["93.184.216.34"]);
    try {
      for (const location of ["http://169.254.169.254/latest/meta-data", "https://evil.com/x", "http://localhost:8080/"]) {
        const ctx = makeCtx(tmpDir(), { http: async () => html("", 302, { location }) });
        ctx.config.webAllowlist = ["docs.example.com", "169.254.169.254", "localhost"];
        const r = await executeToolCall(call("web_fetch", { url: "https://docs.example.com/a" }), ctx, makeDeps());
        expect(r.error?.code, location).toBe("SSRF");
      }
    } finally {
      setResolverForTests(undefined);
    }
  });

  it("limits redirects and rejects binary content types", async () => {
    setResolverForTests(async () => ["93.184.216.34"]);
    try {
      const loop = makeCtx(tmpDir(), { http: async () => html("", 302, { location: "https://docs.example.com/next" }) });
      loop.config.webAllowlist = ["docs.example.com"];
      expect((await executeToolCall(call("web_fetch", { url: "https://docs.example.com/" }), loop, makeDeps())).error?.message).toContain("redirects");

      const bin = makeCtx(tmpDir(), { http: async () => ({ ...html("x"), headers: { "content-type": "application/octet-stream" } }) });
      bin.config.webAllowlist = ["docs.example.com"];
      expect((await executeToolCall(call("web_fetch", { url: "https://docs.example.com/" }), bin, makeDeps())).error?.code).toBe("VALIDATION");
    } finally {
      setResolverForTests(undefined);
    }
  });
});
