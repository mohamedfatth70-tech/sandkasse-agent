import type { AppConfig, ApprovalRequest, ContextStats, Policy, SkillMeta, StreamPayload } from "./types";

export class Api {
  constructor(
    private readonly base: string,
    private readonly token: string,
  ) {}

  /** content-type is only sent with a body: Fastify rejects an empty body declared as JSON. */
  private headers(hasBody: boolean): Record<string, string> {
    return { authorization: `Bearer ${this.token}`, ...(hasBody ? { "content-type": "application/json" } : {}) };
  }

  async json<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(this.base + path, { ...init, headers: this.headers(init.body != null) });
    if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path} → ${res.status}`);
    return (await res.json()) as T;
  }

  config = () => this.json<AppConfig>("/api/config");
  createSession = () => this.json<{ id: string; permissions: Policy; skills: SkillMeta[] }>("/api/sessions", { method: "POST" });
  cancel = (id: string) => this.json<{ ok: boolean }>(`/api/sessions/${id}/cancel`, { method: "POST" });
  approvals = (id: string) => this.json<{ pending: ApprovalRequest[] }>(`/api/sessions/${id}/approvals`);
  decide = (id: string, approvalId: string, approved: boolean, remember = false) =>
    this.json(`/api/sessions/${id}/approvals/${approvalId}`, { method: "POST", body: JSON.stringify({ approved, remember }) });
  setPermissions = (id: string, p: Partial<Policy>) => this.json<Policy>(`/api/sessions/${id}/permissions`, { method: "PUT", body: JSON.stringify(p) });
  context = (id: string) => this.json<{ stats: ContextStats }>(`/api/sessions/${id}/context`);

  /** POST + Server-Sent Events over fetch (EventSource cannot POST or send auth headers). */
  async *send(id: string, content: string, signal: AbortSignal): AsyncGenerator<StreamPayload> {
    const res = await fetch(`${this.base}/api/sessions/${id}/messages`, {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify({ content }),
      signal,
    });
    if (!res.ok || !res.body) throw new Error(res.status === 409 ? "The agent is busy" : `Request failed (${res.status})`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const event = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (event && data) yield { event, data: JSON.parse(data) } as StreamPayload;
      }
    }
  }
}

export async function connect(): Promise<Api> {
  if (window.sandkasse) {
    const { baseUrl, token } = await window.sandkasse.getConnection();
    return new Api(baseUrl, token);
  }
  // Browser dev mode: pass ?token=...&base=... printed by `npm run dev:server`
  const q = new URLSearchParams(location.search);
  const token = q.get("token");
  if (!token) throw new Error("No connection: run inside the desktop app or open with ?token=...&base=http://127.0.0.1:7878");
  return new Api(q.get("base") ?? "http://127.0.0.1:7878", token);
}
