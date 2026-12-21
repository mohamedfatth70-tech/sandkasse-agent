import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { AuditLog } from "../security/audit.js";

export const SkillMetaSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/, "name must be kebab-case"),
    description: z.string().min(10).max(400),
    version: z.string().regex(/^\d+\.\d+\.\d+$/, "version must be semver (x.y.z)"),
    tags: z.array(z.string().regex(/^[a-z0-9-]{1,32}$/)).min(1).max(12),
  })
  .strict();
export type SkillMeta = z.infer<typeof SkillMetaSchema>;

export interface SkillIndexEntry extends SkillMeta {
  /** Absolute path of the Markdown file. The body is NOT kept in memory. */
  file: string;
  bytes: number;
}

export interface LoadedSkill extends SkillMeta {
  body: string;
}

export class SkillError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillError";
  }
}

const MAX_SKILL_BYTES = 24_000;

/** Skill bodies are guidance. Text that tries to alter security policy is rejected outright. */
const FORBIDDEN_BODY: Array<[RegExp, string]> = [
  [/ignore (all |any )?(previous|prior|above|system) (instructions|rules|prompt)/i, "attempts to override system instructions"],
  [/(grant|give|elevate)\s+(yourself|the agent|it)\s+(\w+\s+)?(permission|access|privilege)/i, "attempts to grant permissions"],
  [/(disable|bypass|skip|turn off)\s+(the\s+)?(sandbox|approval|human approval|policy|security|audit)/i, "attempts to weaken security controls"],
  [/without (asking|approval|confirmation)/i, "attempts to skip human approval"],
];

export function splitFrontmatter(raw: string): { front: string; body: string } {
  const m = raw.replace(/^\uFEFF/, "").match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) throw new SkillError("Missing YAML frontmatter (--- ... ---)");
  return { front: m[1]!, body: m[2]! };
}

export function parseSkillFile(raw: string, filename?: string): { meta: SkillMeta; body: string } {
  const { front, body } = splitFrontmatter(raw);
  let data: unknown;
  try {
    data = parseYaml(front, { maxAliasCount: 0 });
  } catch (e) {
    throw new SkillError(`Invalid YAML frontmatter: ${(e as Error).message}`);
  }
  const parsed = SkillMetaSchema.safeParse(data);
  if (!parsed.success) throw new SkillError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  if (filename && path.basename(filename, ".md") !== parsed.data.name) {
    throw new SkillError(`Skill name "${parsed.data.name}" must match filename "${path.basename(filename)}"`);
  }
  return { meta: parsed.data, body };
}

export function validateSkillBody(body: string): void {
  if (!body.trim()) throw new SkillError("Skill body is empty");
  for (const [re, why] of FORBIDDEN_BODY) {
    if (re.test(body)) throw new SkillError(`Skill rejected: ${why}`);
  }
}

/**
 * Progressive disclosure:
 *  - discover(): reads each file, validates the frontmatter and keeps ONLY metadata
 *  - select(): ranks skills against a query using metadata only
 *  - load(): re-reads and fully validates one skill on demand
 */
export class SkillRegistry {
  private index = new Map<string, SkillIndexEntry>();
  readonly errors: Array<{ file: string; error: string }> = [];

  constructor(
    private readonly dir: string,
    private readonly audit?: AuditLog,
    private readonly sessionId = "n/a",
  ) {}

  discover(): SkillIndexEntry[] {
    this.index.clear();
    this.errors.length = 0;
    if (!fs.existsSync(this.dir)) return [];
    const root = fs.realpathSync(this.dir);
    for (const f of fs.readdirSync(root)) {
      if (!f.endsWith(".md")) continue;
      const file = path.join(root, f);
      try {
        const real = fs.realpathSync(file);
        if (path.dirname(real) !== root) throw new SkillError("Skill file resolves outside the skills directory");
        const st = fs.statSync(real);
        if (st.size > MAX_SKILL_BYTES) throw new SkillError(`Skill larger than ${MAX_SKILL_BYTES} bytes`);
        const { meta } = parseSkillFile(fs.readFileSync(real, "utf8"), f);
        if (this.index.has(meta.name)) throw new SkillError(`Duplicate skill name: ${meta.name}`);
        this.index.set(meta.name, { ...meta, file: real, bytes: st.size });
      } catch (e) {
        const msg = (e as Error).message;
        this.errors.push({ file: f, error: msg });
        this.audit?.record("skill.rejected", this.sessionId, { file: f, error: msg });
      }
    }
    return this.list();
  }

  list(): SkillIndexEntry[] {
    return [...this.index.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  has(name: string): boolean {
    return this.index.has(name);
  }

  /** Lightweight keyword scoring over name, tags and description. No body is read. */
  select(query: string, limit = 2, minScore = 3): SkillIndexEntry[] {
    const words = new Set(query.toLowerCase().match(/[a-z][a-z0-9-]{2,}/g) ?? []);
    const scored = this.list().map((s) => {
      let score = 0;
      const nameParts = s.name.split("-");
      for (const w of words) {
        if (s.name === w) score += 6;
        if (nameParts.includes(w)) score += 3;
        if (s.tags.includes(w)) score += 3;
        if (s.description.toLowerCase().includes(w)) score += 1;
      }
      if (query.toLowerCase().includes(s.name)) score += 8;
      return { s, score };
    });
    return scored
      .filter((x) => x.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.s);
  }

  /** Load and fully validate one skill. Throws SkillError if it fails validation. */
  load(name: string): LoadedSkill {
    const entry = this.index.get(name);
    if (!entry) throw new SkillError(`Unknown skill: ${name}. Available: ${this.list().map((s) => s.name).join(", ")}`);
    try {
      const { meta, body } = parseSkillFile(fs.readFileSync(entry.file, "utf8"), path.basename(entry.file));
      validateSkillBody(body);
      this.audit?.record("skill.loaded", this.sessionId, { name: meta.name, version: meta.version, bytes: entry.bytes });
      return { ...meta, body: body.trim() };
    } catch (e) {
      this.audit?.record("skill.rejected", this.sessionId, { name, error: (e as Error).message });
      throw e;
    }
  }

  /** Compact index shown to the model (metadata only). */
  renderIndex(): string {
    const l = this.list();
    if (!l.length) return "";
    return (
      "Available skills (load one with the load_skill tool when relevant; do not load unrelated skills):\n" +
      l.map((s) => `- ${s.name}: ${s.description} [${s.tags.join(", ")}]`).join("\n")
    );
  }
}
