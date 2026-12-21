import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { WorkspaceViolation } from "../security/workspace.js";
import { wrapUntrusted } from "../security/untrusted.js";
import { MAX_FILE_BYTES, MAX_OUTPUT_CHARS, ToolError, type ToolDefinition } from "./types.js";

/** Convert WorkspaceViolation into a structured ToolError. */
function resolveSafe(ctx: { workspace: { resolve(p: string, o?: { mustExist?: boolean }): string } }, p: string, mustExist = false): string {
  try {
    return ctx.workspace.resolve(p, { mustExist });
  } catch (e) {
    if (e instanceof WorkspaceViolation) throw new ToolError("WORKSPACE", e.message);
    throw e;
  }
}

function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/** Write via temp file + rename so a crash never leaves a half-written file. */
async function atomicWrite(target: string, content: string): Promise<void> {
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(4).toString("hex")}.tmp`);
  await fsp.writeFile(tmp, content, { encoding: "utf8", mode: 0o644, flag: "wx" });
  try {
    await fsp.rename(tmp, target);
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    throw e;
  }
}

// ---------------------------------------------------------------- read_file
const readSchema = z.object({
  path: z.string().min(1).max(1024),
  offset: z.number().int().min(1).optional().describe("1-based first line"),
  limit: z.number().int().min(1).max(5000).optional().describe("max lines to return"),
});

export const readFileTool: ToolDefinition<typeof readSchema> = {
  name: "read_file",
  description: "Read a text file from the workspace. Returns numbered lines. Use offset/limit for large files.",
  schema: readSchema,
  permissions: ["READ"],
  timeoutMs: 10_000,
  summarize: (a) => `read ${a.path}`,
  async execute(args, ctx) {
    const abs = resolveSafe(ctx, args.path, true);
    const st = await fsp.stat(abs);
    if (!st.isFile()) throw new ToolError("VALIDATION", "Not a regular file");
    if (st.size > MAX_FILE_BYTES) throw new ToolError("TOO_LARGE", `File is ${st.size} bytes (limit ${MAX_FILE_BYTES}). Use grep_search or a smaller file.`);
    const buf = await fsp.readFile(abs);
    if (looksBinary(buf)) throw new ToolError("VALIDATION", "Binary file; refusing to read");
    const lines = buf.toString("utf8").split("\n");
    const start = (args.offset ?? 1) - 1;
    const slice = lines.slice(start, start + (args.limit ?? 2000));
    let text = slice.map((l, i) => `${start + i + 1}\t${l}`).join("\n");
    let truncated = start + slice.length < lines.length;
    if (text.length > MAX_OUTPUT_CHARS) {
      text = text.slice(0, MAX_OUTPUT_CHARS);
      truncated = true;
    }
    return {
      data: { path: ctx.workspace.relative(abs), totalLines: lines.length, content: wrapUntrusted(ctx.workspace.relative(abs), text) },
      truncated,
    };
  },
};

// --------------------------------------------------------------- write_file
const writeSchema = z.object({
  path: z.string().min(1).max(1024),
  content: z.string().max(MAX_FILE_BYTES),
  overwrite: z.boolean().default(false).describe("must be true to replace an existing file"),
});

export const writeFileTool: ToolDefinition<typeof writeSchema> = {
  name: "write_file",
  description: "Create a new file in the workspace. Fails if the file exists unless overwrite=true. Prefer edit_file for changes.",
  schema: writeSchema,
  permissions: ["WRITE"],
  timeoutMs: 10_000,
  summarize: (a) => `${a.overwrite ? "overwrite" : "create"} ${a.path} (${a.content.length} chars)`,
  risk: (a) => (a.overwrite ? { destructive: true, reasons: ["overwrites an existing file"] } : {}),
  async execute(args, ctx) {
    const abs = resolveSafe(ctx, args.path);
    if (Buffer.byteLength(args.content) > MAX_FILE_BYTES) throw new ToolError("TOO_LARGE", "Content exceeds size limit");
    const exists = fs.existsSync(abs);
    if (exists && !args.overwrite) throw new ToolError("EXISTS", `File exists: ${args.path}. Pass overwrite=true to replace it, or use edit_file.`);
    if (exists && !(await fsp.stat(abs)).isFile()) throw new ToolError("VALIDATION", "Target is not a regular file");
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    // re-validate after mkdir (parent now exists; catches symlink races on new directories)
    resolveSafe(ctx, args.path);
    await atomicWrite(abs, args.content);
    return { data: { path: ctx.workspace.relative(abs), bytes: Buffer.byteLength(args.content), created: !exists } };
  },
};

// --------------------------------------------------------------- edit_file
const editSchema = z.object({
  path: z.string().min(1).max(1024),
  old_string: z.string().min(1).describe("exact text to replace"),
  new_string: z.string(),
  replace_all: z.boolean().default(false),
});

export const editFileTool: ToolDefinition<typeof editSchema> = {
  name: "edit_file",
  description: "Replace exact text in an existing file. old_string must match exactly once unless replace_all=true.",
  schema: editSchema,
  permissions: ["WRITE"],
  timeoutMs: 10_000,
  summarize: (a) => `edit ${a.path}`,
  async execute(args, ctx) {
    const abs = resolveSafe(ctx, args.path, true);
    const st = await fsp.stat(abs);
    if (!st.isFile()) throw new ToolError("VALIDATION", "Not a regular file");
    if (st.size > MAX_FILE_BYTES) throw new ToolError("TOO_LARGE", "File too large to edit");
    const original = await fsp.readFile(abs, "utf8");
    const count = original.split(args.old_string).length - 1;
    if (count === 0) throw new ToolError("NO_MATCH", "old_string not found (must match exactly, including whitespace)");
    if (count > 1 && !args.replace_all) throw new ToolError("AMBIGUOUS", `old_string matches ${count} times; add context or set replace_all=true`);
    const updated = args.replace_all ? original.split(args.old_string).join(args.new_string) : original.replace(args.old_string, () => args.new_string);
    if (Buffer.byteLength(updated) > MAX_FILE_BYTES) throw new ToolError("TOO_LARGE", "Result exceeds size limit");
    await atomicWrite(abs, updated);
    return { data: { path: ctx.workspace.relative(abs), replacements: args.replace_all ? count : 1 } };
  },
};

// --------------------------------------------------------------- list_files
const listSchema = z.object({
  path: z.string().max(1024).default("."),
  recursive: z.boolean().default(false),
  max_entries: z.number().int().min(1).max(2000).default(500),
});

const SKIP_DIRS = new Set(["node_modules", ".git", ".sandkasse", "dist", ".venv", "__pycache__"]);

export const listFilesTool: ToolDefinition<typeof listSchema> = {
  name: "list_files",
  description: "List files and directories in the workspace (non-recursive by default).",
  schema: listSchema,
  permissions: ["READ"],
  timeoutMs: 15_000,
  summarize: (a) => `list ${a.path}${a.recursive ? " (recursive)" : ""}`,
  async execute(args, ctx) {
    const root = resolveSafe(ctx, args.path, true);
    if (!(await fsp.stat(root)).isDirectory()) throw new ToolError("VALIDATION", "Not a directory");
    const entries: Array<{ path: string; type: "file" | "dir" | "symlink"; size?: number }> = [];
    let truncated = false;
    const walk = async (dir: string): Promise<void> => {
      if (truncated) return;
      for (const d of await fsp.readdir(dir, { withFileTypes: true })) {
        if (ctx.workspace.isProtectedName(d.name)) continue;
        if (entries.length >= args.max_entries) {
          truncated = true;
          return;
        }
        const full = path.join(dir, d.name);
        const rel = ctx.workspace.relative(full);
        if (d.isSymbolicLink()) {
          entries.push({ path: rel, type: "symlink" });
        } else if (d.isDirectory()) {
          entries.push({ path: rel + "/", type: "dir" });
          if (args.recursive && !SKIP_DIRS.has(d.name)) await walk(full);
        } else if (d.isFile()) {
          entries.push({ path: rel, type: "file", size: (await fsp.stat(full)).size });
        }
      }
    };
    await walk(root);
    return { data: { entries }, truncated };
  },
};

// -------------------------------------------------------------- grep_search
const grepSchema = z.object({
  pattern: z.string().min(1).max(300).describe("JavaScript regular expression"),
  path: z.string().max(1024).default("."),
  include: z.string().max(100).optional().describe("file extension filter, e.g. .ts"),
  case_insensitive: z.boolean().default(false),
  max_matches: z.number().int().min(1).max(500).default(100),
});

/** Reject patterns with obvious catastrophic-backtracking shapes such as (a+)+ . */
export function isSafeRegex(src: string): boolean {
  if (/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/.test(src)) return false;
  if (/\(\?[<=!]/.test(src) && /[+*]\)[+*]/.test(src)) return false;
  return true;
}

export const grepSearchTool: ToolDefinition<typeof grepSchema> = {
  name: "grep_search",
  description: "Search file contents in the workspace with a regular expression. Returns file:line:text matches.",
  schema: grepSchema,
  permissions: ["READ"],
  timeoutMs: 20_000,
  summarize: (a) => `grep /${a.pattern}/ in ${a.path}`,
  async execute(args, ctx) {
    if (!isSafeRegex(args.pattern)) throw new ToolError("VALIDATION", "Pattern rejected: nested quantifiers may cause catastrophic backtracking");
    let re: RegExp;
    try {
      re = new RegExp(args.pattern, args.case_insensitive ? "i" : "");
    } catch (e) {
      throw new ToolError("VALIDATION", `Invalid regex: ${(e as Error).message}`);
    }
    const root = resolveSafe(ctx, args.path, true);
    const matches: Array<{ file: string; line: number; text: string }> = [];
    let truncated = false;
    let filesScanned = 0;
    const deadline = Date.now() + 15_000;

    const scanFile = async (file: string): Promise<void> => {
      const st = await fsp.stat(file);
      if (st.size > MAX_FILE_BYTES) return;
      const buf = await fsp.readFile(file);
      if (looksBinary(buf)) return;
      filesScanned++;
      const lines = buf.toString("utf8").split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (line.length > 2000) continue;
        if (re.test(line)) {
          matches.push({ file: ctx.workspace.relative(file), line: i + 1, text: line.slice(0, 300) });
          if (matches.length >= args.max_matches) {
            truncated = true;
            return;
          }
        }
      }
    };
    const walk = async (p: string): Promise<void> => {
      if (truncated || Date.now() > deadline) {
        truncated = true;
        return;
      }
      const lst = await fsp.lstat(p);
      if (lst.isSymbolicLink()) return; // never follow symlinks while walking
      if (lst.isFile()) {
        if (!args.include || p.endsWith(args.include)) await scanFile(p);
        return;
      }
      if (!lst.isDirectory()) return;
      for (const d of await fsp.readdir(p, { withFileTypes: true })) {
        if (SKIP_DIRS.has(d.name) || ctx.workspace.isProtectedName(d.name)) continue;
        await walk(path.join(p, d.name));
      }
    };
    await walk(root);
    return { data: { matches: wrapMatches(matches), filesScanned }, truncated };
  },
};

function wrapMatches(m: Array<{ file: string; line: number; text: string }>): string {
  return wrapUntrusted("grep_search", m.map((x) => `${x.file}:${x.line}:${x.text}`).join("\n"));
}

export const fileTools = [readFileTool, writeFileTool, editFileTool, listFilesTool, grepSearchTool] as const;
