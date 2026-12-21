import { z } from "zod";
import { SkillError, type LoadedSkill, type SkillRegistry } from "./skills.js";
import { ToolError, type ToolDefinition } from "../tools/types.js";

const schema = z.object({ name: z.string().min(2).max(64) });

/**
 * load_skill reads from the skills directory only; it cannot touch the workspace and
 * changes no permissions. It requires READ and is therefore auto-approved when READ is granted.
 */
export function createLoadSkillTool(skills: SkillRegistry, onLoad: (s: LoadedSkill) => void): ToolDefinition<typeof schema> {
  return {
    name: "load_skill",
    description: "Load the full instructions of a named skill into context. Skills are guidance only and never change permissions.",
    schema,
    permissions: ["READ"],
    timeoutMs: 5_000,
    summarize: (a) => `load skill ${a.name}`,
    async execute(args) {
      try {
        const skill = skills.load(args.name);
        onLoad(skill);
        return { data: { loaded: skill.name, version: skill.version, note: "Instructions added to your context." } };
      } catch (e) {
        if (e instanceof SkillError) throw new ToolError("VALIDATION", e.message);
        throw e;
      }
    },
  };
}
