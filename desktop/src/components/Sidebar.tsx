import { BookOpen, Box, Cpu, FolderLock, Gauge, Lock } from "lucide-react";
import type { AppConfig, ContextStats, PermissionLevel, Policy, SkillMeta } from "../lib/types";
import { cn } from "../lib/utils";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Switch } from "./ui/switch";

interface Props {
  config: AppConfig | null;
  policy: Policy | null;
  skills: SkillMeta[];
  loadedSkills: string[];
  stats: { contextTokens: number; budget: number } | null;
  ctx: ContextStats | null;
  busy: boolean;
  onPolicy: (p: Partial<Policy>) => void;
}

const LEVELS: Array<{ level: PermissionLevel; hint: string }> = [
  { level: "READ", hint: "read, search, list" },
  { level: "WRITE", hint: "create & edit files" },
  { level: "EXECUTE", hint: "run in Docker sandbox" },
];

export function Sidebar({ config, policy, skills, loadedSkills, stats, ctx, busy, onPolicy }: Props) {
  const used = stats?.contextTokens ?? ctx?.estimatedTokens ?? 0;
  const budget = stats?.budget ?? ctx?.budget ?? config?.contextWindow ?? 1;
  const pct = Math.min(100, Math.round((used / Math.max(1, budget)) * 100));

  const toggle = (level: PermissionLevel, on: boolean) => {
    if (!policy) return;
    const set = new Set(policy.granted);
    on ? set.add(level) : set.delete(level);
    onPolicy({ granted: [...set] });
  };

  return (
    <aside className="flex h-full w-72 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-card/40 p-3">
      <div className="flex items-center gap-2 px-1 pt-1">
        <Box className="h-5 w-5 text-primary" />
        <span className="font-semibold tracking-tight">Sandkasse</span>
        <Badge variant="outline" className="ml-auto">
          agent
        </Badge>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2">
            <Cpu className="h-4 w-4" /> Model
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-1 text-xs text-muted-foreground">
          <div className="flex justify-between">
            <span>Provider</span>
            <span className="font-mono text-foreground">{config?.provider ?? "…"}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span>Model</span>
            <span className="truncate font-mono text-foreground">{config?.model ?? "…"}</span>
          </div>
          <div className="flex items-start gap-1 pt-1">
            <FolderLock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-all font-mono">{config?.workspace ?? "…"}</span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2">
            <Lock className="h-4 w-4" /> Permissions
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {LEVELS.map(({ level, hint }) => (
            <label key={level} className="flex items-center justify-between gap-2 text-xs">
              <span>
                <span className="block font-medium">{level}</span>
                <span className="text-muted-foreground">{hint}</span>
              </span>
              <Switch aria-label={level} disabled={busy || !policy} checked={!!policy?.granted.includes(level)} onCheckedChange={(v) => toggle(level, v)} />
            </label>
          ))}
          <label className="flex items-center justify-between gap-2 border-t pt-3 text-xs">
            <span>
              <span className="block font-medium">Ask before write / execute</span>
              <span className="text-muted-foreground">destructive actions always ask</span>
            </span>
            <Switch aria-label="Require approval" disabled={busy || !policy} checked={!!policy?.requireApproval} onCheckedChange={(v) => onPolicy({ requireApproval: v })} />
          </label>
          {busy && <p className="text-[11px] text-muted-foreground">Locked while the agent is running.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2">
            <Gauge className="h-4 w-4" /> Context
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-xs text-muted-foreground">
          <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className={cn("h-full transition-all", pct > 85 ? "bg-warn" : "bg-primary")} style={{ width: `${pct}%` }} />
          </div>
          <div className="flex justify-between">
            <span>
              ~{used.toLocaleString()} / {budget.toLocaleString()} tokens
            </span>
            <span>{ctx?.summarizations ?? 0} summaries</span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2">
            <BookOpen className="h-4 w-4" /> Skills
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-1.5">
          {skills.map((s) => (
            <div key={s.name} title={s.description} className="flex items-center justify-between text-xs">
              <span className="font-mono">{s.name}</span>
              {loadedSkills.includes(s.name) ? <Badge>loaded</Badge> : <span className="text-muted-foreground">v{s.version}</span>}
            </div>
          ))}
          {skills.length === 0 && <p className="text-xs text-muted-foreground">No skills found.</p>}
          <p className="pt-1 text-[11px] text-muted-foreground">Only metadata is in context until a skill is needed.</p>
        </CardContent>
      </Card>
    </aside>
  );
}
