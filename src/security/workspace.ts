import fs from "node:fs";
import path from "node:path";

export class WorkspaceViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceViolation";
  }
}

/** Paths inside the workspace that tools may never touch, even though they are in bounds. */
const PROTECTED_NAMES = new Set([".git", ".sandkasse", ".env", ".ssh", ".aws", ".gnupg"]);

/**
 * Confines all file access to a single workspace root.
 *  - rejects NUL bytes and absolute paths outside the root
 *  - resolves symlinks (realpath) BEFORE the containment check, including for
 *    not-yet-existing files (the deepest existing ancestor is resolved)
 *  - blocks protected names such as .git internals, .env and the audit directory
 */
export class Workspace {
  readonly root: string;

  constructor(root: string) {
    fs.mkdirSync(root, { recursive: true });
    this.root = fs.realpathSync(root);
  }

  private within(p: string): boolean {
    const rel = path.relative(this.root, p);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  }

  /** Resolve a user/model supplied path to a safe absolute path. Throws on violation. */
  resolve(input: string, opts: { mustExist?: boolean } = {}): string {
    if (typeof input !== "string" || input.length === 0) throw new WorkspaceViolation("Path must be a non-empty string");
    if (input.includes("\0")) throw new WorkspaceViolation("Path contains a NUL byte");
    const lexical = path.resolve(this.root, input);
    if (!this.within(lexical)) throw new WorkspaceViolation(`Path escapes workspace: ${input}`);

    // Resolve symlinks of the deepest existing ancestor
    let probe = lexical;
    const tail: string[] = [];
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      tail.unshift(path.basename(probe));
      probe = parent;
    }
    let real: string;
    try {
      real = fs.realpathSync(probe);
    } catch {
      throw new WorkspaceViolation(`Cannot resolve path: ${input}`);
    }
    const finalPath = path.join(real, ...tail);
    if (!this.within(finalPath)) throw new WorkspaceViolation(`Symlink resolves outside workspace: ${input}`);

    const rel = path.relative(this.root, finalPath);
    for (const seg of rel.split(path.sep)) {
      if (PROTECTED_NAMES.has(seg)) throw new WorkspaceViolation(`Access to protected path blocked: ${seg}`);
    }
    if (opts.mustExist && !fs.existsSync(finalPath)) throw new WorkspaceViolation(`Path does not exist: ${input}`);
    return finalPath;
  }

  relative(abs: string): string {
    return path.relative(this.root, abs) || ".";
  }

  isProtectedName(name: string): boolean {
    return PROTECTED_NAMES.has(name);
  }
}
