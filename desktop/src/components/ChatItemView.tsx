import { AlertTriangle, Bot, CheckCircle2, ChevronDown, Info, Loader2, Terminal, User, XCircle } from "lucide-react";
import { useState } from "react";
import type { ChatItem } from "../lib/types";
import { cn } from "../lib/utils";
import { Badge } from "./ui/badge";

export function ChatItemView({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case "user":
      return (
        <div className="flex gap-3">
          <User className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />
          <p className="whitespace-pre-wrap break-words text-sm">{item.text}</p>
        </div>
      );
    case "assistant":
      return (
        <div className="flex gap-3">
          <Bot className="mt-1 h-4 w-4 shrink-0 text-primary" />
          {/* Model output is untrusted: rendered as plain text, never as HTML. */}
          <p className="min-w-0 whitespace-pre-wrap break-words text-sm leading-relaxed">{item.text}</p>
        </div>
      );
    case "notice": {
      const Icon = item.tone === "error" ? XCircle : item.tone === "warn" ? AlertTriangle : Info;
      return (
        <div className={cn("flex items-center gap-2 text-xs", item.tone === "error" ? "text-destructive" : item.tone === "warn" ? "text-warn" : "text-muted-foreground")}>
          <Icon className="h-3.5 w-3.5" /> {item.text}
        </div>
      );
    }
    case "tool":
      return <ToolCard item={item} />;
  }
}

function ToolCard({ item }: { item: Extract<ChatItem, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  const r = item.result;
  return (
    <div className="ml-7 rounded-md border bg-muted/40 text-xs">
      <button className="flex w-full items-center gap-2 px-3 py-2 text-left" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <Terminal className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="font-mono font-medium">{item.name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">{JSON.stringify(item.args)}</span>
        {!r ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
        ) : r.ok ? (
          <CheckCircle2 className="h-3.5 w-3.5 text-ok" />
        ) : (
          <Badge variant={r.error?.code === "REJECTED" || r.error?.code === "DENIED" ? "warn" : "destructive"}>{r.error?.code}</Badge>
        )}
        <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")} />
      </button>
      {open && r && (
        <pre className="max-h-72 overflow-auto border-t px-3 py-2 font-mono text-[11px] leading-snug">
          {r.ok ? JSON.stringify(r.data, null, 2) : `${r.error?.code}: ${r.error?.message}`}
          {r.truncated ? "\n[truncated]" : ""}
        </pre>
      )}
    </div>
  );
}
