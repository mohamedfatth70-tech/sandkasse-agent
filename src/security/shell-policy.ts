/**
 * Classifies shell commands. This is a *defence-in-depth* layer: the real isolation
 * is the Docker sandbox. The classifier only decides when a human must approve.
 * It errs on the side of "destructive".
 */
export type CommandRisk = "blocked" | "destructive" | "normal";

export interface CommandClassification {
  risk: CommandRisk;
  reasons: string[];
}

const BLOCKED: Array<[RegExp, string]> = [
  [/\bdocker\b/, "invoking docker from the sandbox is not allowed"],
  [/\bsudo\b|\bsu\s+-?\w*\b/, "privilege escalation is not allowed"],
  [/\bchmod\s+[0-7]*[4-7][0-7]{3}\b|\bchmod\s+[ugo]*\+s\b/, "setuid/setgid changes are not allowed"],
  [/\bmount\b|\bumount\b|\bnsenter\b|\bchroot\b/, "namespace/mount manipulation is not allowed"],
  [/\/var\/run\/docker\.sock/, "docker socket access is not allowed"],
  [/:\(\)\s*\{\s*:\|:&\s*\};:/, "fork bomb pattern"],
];

const DESTRUCTIVE: Array<[RegExp, string]> = [
  [/\brm\s+(-[a-zA-Z]*[rRf][a-zA-Z]*|--recursive|--force)\b/, "recursive/forced delete"],
  [/\brm\b/, "file deletion"],
  [/\bmkfs\b|\bdd\s+.*\bof=/, "disk-level write"],
  [/\bgit\s+(push|reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--|branch\s+-D)\b/, "destructive git operation"],
  [/\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/, "pipe-to-shell download"],
  [/\b(curl|wget|nc|ncat|ssh|scp|rsync|ftp)\b/, "network tool"],
  [/\b(npm|pnpm|yarn)\s+(install|i|add|publish)\b|\bpip3?\s+install\b|\bapt(-get)?\s+install\b/, "dependency installation"],
  [/\bchmod\b|\bchown\b/, "permission change"],
  [/>\s*\/(etc|dev|proc|sys|boot)\b/, "write to system path"],
  [/\bkill(all)?\b|\bpkill\b/, "process termination"],
  [/\beval\b|\bbase64\s+(-d|--decode)\b/, "obfuscated/dynamic execution"],
  [/`|\$\(/, "command substitution"],
  [/\bfind\b[^|;&]*(-delete|-exec)\b/, "find with delete/exec"],
  [/\bmv\b|\btruncate\b|\bshred\b/, "move/truncate"],
];

export function classifyCommand(command: string): CommandClassification {
  const reasons: string[] = [];
  for (const [re, why] of BLOCKED) {
    if (re.test(command)) reasons.push(why);
  }
  if (reasons.length) return { risk: "blocked", reasons };
  for (const [re, why] of DESTRUCTIVE) {
    if (re.test(command)) reasons.push(why);
  }
  if (reasons.length) return { risk: "destructive", reasons: [...new Set(reasons)] };
  return { risk: "normal", reasons: [] };
}
