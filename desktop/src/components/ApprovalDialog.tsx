import { ShieldAlert, ShieldCheck } from "lucide-react";
import { useEffect, useRef } from "react";
import type { ApprovalRequest } from "../lib/types";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

interface Props {
  request: ApprovalRequest;
  onDecide: (approved: boolean, remember: boolean) => void;
}

/** Modal human-in-the-loop prompt. Escape or backdrop click = reject (fail closed). */
export function ApprovalDialog({ request, onDecide }: Props) {
  const rejectRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    rejectRef.current?.focus(); // default focus is the SAFE choice
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onDecide(false, false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDecide, request.id]);

  const Icon = request.destructive ? ShieldAlert : ShieldCheck;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => onDecide(false, false)}>
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="approval-title"
        className="w-full max-w-lg rounded-lg border bg-card p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <Icon className={request.destructive ? "mt-0.5 h-5 w-5 text-destructive" : "mt-0.5 h-5 w-5 text-warn"} />
          <div className="min-w-0 flex-1">
            <h2 id="approval-title" className="text-base font-semibold">
              {request.destructive ? "Destructive action needs your approval" : "Approval required"}
            </h2>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <Badge variant="secondary">{request.tool}</Badge>
              {request.permissions.map((p) => (
                <Badge key={p} variant={p === "READ" ? "outline" : "warn"}>
                  {p}
                </Badge>
              ))}
            </div>
          </div>
        </div>
        <pre className="mt-4 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 font-mono text-xs">{request.summary}</pre>
        {request.reasons.length > 0 && (
          <ul className="mt-3 list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
            {request.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
        <details className="mt-3 text-xs text-muted-foreground">
          <summary className="cursor-pointer">Full arguments</summary>
          <pre className="mt-2 max-h-40 overflow-auto rounded-md bg-muted p-2 font-mono">{JSON.stringify(request.args, null, 2)}</pre>
        </details>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button ref={rejectRef} variant="outline" onClick={() => onDecide(false, false)}>
            Reject
          </Button>
          {!request.destructive && (
            <Button variant="secondary" onClick={() => onDecide(true, true)}>
              Allow for this session
            </Button>
          )}
          <Button variant={request.destructive ? "destructive" : "default"} onClick={() => onDecide(true, false)}>
            Allow once
          </Button>
        </div>
      </div>
    </div>
  );
}
