import { OctagonX, Send } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApprovalDialog } from "./components/ApprovalDialog";
import { ChatItemView } from "./components/ChatItemView";
import { Sidebar } from "./components/Sidebar";
import { Button } from "./components/ui/button";
import { Textarea } from "./components/ui/textarea";
import { Api, connect } from "./lib/api";
import type { AppConfig, ApprovalRequest, ChatItem, ContextStats, Policy, SkillMeta, StreamPayload } from "./lib/types";

let uid = 0;
const nid = () => `i${++uid}`;

export default function App() {
  const [api, setApi] = useState<Api | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [skills, setSkills] = useState<SkillMeta[]>([]);
  const [loadedSkills, setLoadedSkills] = useState<string[]>([]);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [fatal, setFatal] = useState<string | null>(null);
  const [pending, setPending] = useState<ApprovalRequest[]>([]);
  const [usage, setUsage] = useState<{ contextTokens: number; budget: number } | null>(null);
  const [ctx, setCtx] = useState<ContextStats | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const streamingId = useRef<string | null>(null);

  // ---- connect + create session
  useEffect(() => {
    (async () => {
      try {
        const a = await connect();
        const [cfg, s] = await Promise.all([a.config(), a.createSession()]);
        setApi(a);
        setConfig(cfg);
        setSessionId(s.id);
        setPolicy(s.permissions);
        setSkills(s.skills);
      } catch (e) {
        setFatal((e as Error).message);
      }
    })();
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [items, pending]);

  const refreshCtx = useCallback(async () => {
    if (api && sessionId) setCtx((await api.context(sessionId).catch(() => null))?.stats ?? null);
  }, [api, sessionId]);

  const onEvent = useCallback(
    (p: StreamPayload) => {
      switch (p.event) {
        case "text": {
          const delta = p.data.delta;
          // Decide synchronously: state updaters run later (and twice in StrictMode), so they must stay pure.
          const existing = streamingId.current;
          if (existing) {
            setItems((prev) => prev.map((it) => (it.id === existing && it.kind === "assistant" ? { ...it, text: it.text + delta } : it)));
          } else {
            const id = nid();
            streamingId.current = id;
            setItems((prev) => [...prev, { id, kind: "assistant", text: delta }]);
          }
          break;
        }
        case "tool_call":
          streamingId.current = null;
          setItems((prev) => [...prev, { id: nid(), kind: "tool", callId: p.data.call.id, name: p.data.call.name, args: p.data.call.arguments }]);
          break;
        case "tool_result":
          setItems((prev) => prev.map((it) => (it.kind === "tool" && it.callId === p.data.callId ? { ...it, result: p.data.result } : it)));
          break;
        case "approval_requested":
          if (api && sessionId) api.approvals(sessionId).then((r) => setPending(r.pending)).catch(() => {});
          break;
        case "skill_loaded":
          setLoadedSkills((s) => (s.includes(p.data.name) ? s : [...s, p.data.name]));
          setItems((prev) => [...prev, { id: nid(), kind: "notice", tone: "info", text: `Skill loaded: ${p.data.name}` }]);
          break;
        case "context_summarized":
          setItems((prev) => [...prev, { id: nid(), kind: "notice", tone: "info", text: "Older context was summarised to stay within the window." }]);
          break;
        case "usage":
          setUsage({ contextTokens: p.data.contextTokens, budget: p.data.budget });
          break;
        case "max_iterations":
          setItems((prev) => [...prev, { id: nid(), kind: "notice", tone: "warn", text: `Stopped at the ${p.data.max}-iteration limit.` }]);
          break;
        case "error":
          setItems((prev) => [...prev, { id: nid(), kind: "notice", tone: "error", text: p.data.message }]);
          break;
        case "cancelled":
          setItems((prev) => [...prev, { id: nid(), kind: "notice", tone: "warn", text: "Cancelled." }]);
          break;
        default:
          break;
      }
    },
    [api, sessionId],
  );

  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || !api || !sessionId || busy) return;
    setInput("");
    setBusy(true);
    streamingId.current = null;
    setItems((prev) => [...prev, { id: nid(), kind: "user", text }]);
    const ctl = new AbortController();
    abortRef.current = ctl;
    try {
      for await (const ev of api.send(sessionId, text, ctl.signal)) onEvent(ev);
    } catch (e) {
      if (!ctl.signal.aborted) setItems((prev) => [...prev, { id: nid(), kind: "notice", tone: "error", text: (e as Error).message }]);
    } finally {
      setBusy(false);
      setPending([]);
      abortRef.current = null;
      streamingId.current = null;
      void refreshCtx();
    }
  }, [api, busy, input, onEvent, refreshCtx, sessionId]);

  const cancel = useCallback(() => {
    if (api && sessionId) void api.cancel(sessionId);
  }, [api, sessionId]);

  const decide = useCallback(
    (req: ApprovalRequest, approved: boolean, remember: boolean) => {
      if (!api || !sessionId) return;
      setPending((p) => p.filter((x) => x.id !== req.id));
      void api.decide(sessionId, req.id, approved, remember).catch(() => {});
    },
    [api, sessionId],
  );

  const changePolicy = useCallback(
    async (p: Partial<Policy>) => {
      if (!api || !sessionId) return;
      try {
        setPolicy(await api.setPermissions(sessionId, p));
      } catch (e) {
        setItems((prev) => [...prev, { id: nid(), kind: "notice", tone: "error", text: `Could not change permissions: ${(e as Error).message}` }]);
      }
    },
    [api, sessionId],
  );

  const current = pending[0];
  const empty = items.length === 0;
  const hint = useMemo(
    () => ["Review the code in this workspace", "Do a security audit of src/", "Investigate why the tests fail", "Write unit tests for the parser"],
    [],
  );

  if (fatal)
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="max-w-md rounded-lg border border-destructive/50 bg-card p-5">
          <h1 className="font-semibold text-destructive">Cannot start Sandkasse</h1>
          <p className="mt-2 text-sm text-muted-foreground">{fatal}</p>
        </div>
      </div>
    );

  return (
    <div className="flex h-full">
      <Sidebar config={config} policy={policy} skills={skills} loadedSkills={loadedSkills} stats={usage} ctx={ctx} busy={busy} onPolicy={changePolicy} />
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="flex-1 overflow-y-auto px-6 py-5">
          <div className="mx-auto flex max-w-3xl flex-col gap-4">
            {empty && (
              <div className="mt-16 text-center">
                <h1 className="text-xl font-semibold">What should we work on?</h1>
                <p className="mt-1 text-sm text-muted-foreground">The agent works only inside your workspace. Writes and commands ask for approval.</p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  {hint.map((h) => (
                    <Button key={h} variant="outline" size="sm" onClick={() => setInput(h)}>
                      {h}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            {items.map((it) => (
              <ChatItemView key={it.id} item={it} />
            ))}
            {busy && !current && <div className="ml-7 text-xs text-muted-foreground">working…</div>}
            <div ref={bottomRef} />
          </div>
        </div>
        <div className="border-t p-4">
          <div className="mx-auto flex max-w-3xl items-end gap-2">
            <Textarea
              value={input}
              disabled={!api || busy}
              rows={2}
              placeholder={api ? "Ask the agent… (Enter to send, Shift+Enter for newline)" : "Connecting…"}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            {busy ? (
              <Button variant="destructive" onClick={cancel} aria-label="Cancel run">
                <OctagonX className="h-4 w-4" /> Stop
              </Button>
            ) : (
              <Button onClick={() => void send()} disabled={!input.trim() || !api} aria-label="Send">
                <Send className="h-4 w-4" /> Send
              </Button>
            )}
          </div>
        </div>
      </main>
      {current && <ApprovalDialog request={current} onDecide={(a, r) => decide(current, a, r)} />}
    </div>
  );
}
