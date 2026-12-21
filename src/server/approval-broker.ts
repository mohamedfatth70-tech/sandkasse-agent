import type { ApprovalDecision, ApprovalHandler, ApprovalRequest } from "../security/policy.js";

interface Pending {
  req: ApprovalRequest;
  resolve: (d: ApprovalDecision) => void;
  timer: NodeJS.Timeout;
}

/** Bridges tool approval requests to a human (desktop UI over HTTP). Fail-closed on timeout/cancel. */
export class ApprovalBroker implements ApprovalHandler {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly timeoutMs = 10 * 60_000) {}

  request(req: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision> {
    return new Promise((resolve) => {
      const done = (d: ApprovalDecision) => {
        const p = this.pending.get(req.id);
        if (!p) return;
        clearTimeout(p.timer);
        this.pending.delete(req.id);
        signal?.removeEventListener("abort", onAbort);
        resolve(d);
      };
      const onAbort = () => done({ approved: false, reason: "cancelled" });
      const timer = setTimeout(() => done({ approved: false, reason: "approval timed out" }), this.timeoutMs);
      this.pending.set(req.id, { req, resolve: done, timer });
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  list(): ApprovalRequest[] {
    return [...this.pending.values()].map((p) => p.req);
  }

  decide(id: string, decision: ApprovalDecision): boolean {
    const p = this.pending.get(id);
    if (!p) return false;
    p.resolve(decision);
    return true;
  }
}
