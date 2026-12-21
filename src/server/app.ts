import { randomBytes, timingSafeEqual } from "node:crypto";
import cors from "@fastify/cors";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { z } from "zod";
import { Agent, createSession, type Session, type SessionOverrides } from "../agent/index.js";
import { PermissionLevel, type Config } from "../config/index.js";
import { createLogger, type Logger } from "../logging/index.js";
import { SkillRegistry } from "../skills/skills.js";
import { ApprovalBroker } from "./approval-broker.js";

export interface ServerOptions {
  config: Config;
  token?: string;
  logger?: Logger;
  /** Test hook: customise sessions (e.g. fake provider/sandbox). */
  sessionOverrides?: (broker: ApprovalBroker) => SessionOverrides;
}

interface Entry {
  session: Session;
  broker: ApprovalBroker;
}

const MessageBody = z.object({ content: z.string().min(1).max(100_000) }).strict();
const DecisionBody = z.object({ approved: z.boolean(), remember: z.boolean().optional(), reason: z.string().max(500).optional() }).strict();
const PermissionsBody = z
  .object({ granted: z.array(PermissionLevel).max(3).optional(), requireApproval: z.boolean().optional() })
  .strict();

export async function buildServer(opts: ServerOptions): Promise<{ app: FastifyInstance; token: string; sessions: Map<string, Entry> }> {
  const { config } = opts;
  const logger = opts.logger ?? createLogger(config.logLevel, "sandkasse-api");
  const token = opts.token ?? randomBytes(32).toString("hex");
  const sessions = new Map<string, Entry>();

  const app = Fastify({ loggerInstance: logger, bodyLimit: 1_000_000 }) as unknown as FastifyInstance;
  await app.register(cors, { origin: true, allowedHeaders: ["authorization", "content-type"], methods: ["GET", "POST", "PUT", "DELETE"] });

  // ---- security hooks: DNS-rebinding defence (Host check) + bearer token
  const allowedHosts = new Set([`127.0.0.1:${config.port}`, `localhost:${config.port}`, "127.0.0.1", "localhost"]);
  app.addHook("onRequest", async (req, reply) => {
    if (req.method === "OPTIONS") return;
    const host = (req.headers.host ?? "").toLowerCase();
    if (!allowedHosts.has(host) && !host.startsWith("127.0.0.1:") && !host.startsWith("localhost:")) {
      return reply.code(403).send({ error: "forbidden_host" });
    }
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
    const given = Buffer.from(m?.[1] ?? "");
    const want = Buffer.from(token);
    if (given.length !== want.length || !timingSafeEqual(given, want)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });

  const getEntry = (id: string): Entry | undefined => sessions.get(id);

  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/config", async () => ({
    provider: config.provider,
    model: config.model,
    workspace: config.workspace,
    contextWindow: config.contextWindow,
    summarizeAt: config.summarizeAt,
    maxIterations: config.maxIterations,
    sandbox: config.sandbox,
    webAllowlist: config.webAllowlist,
  }));

  app.get("/api/skills", async () => {
    const reg = new SkillRegistry(config.skillsDir);
    return { skills: reg.discover().map(({ file: _f, ...m }) => m), errors: reg.errors };
  });

  app.post("/api/sessions", async (_req, reply) => {
    const broker = new ApprovalBroker();
    const session = createSession(config, { approvals: broker, logger, ...(opts.sessionOverrides?.(broker) ?? {}) });
    const id = session.agent.sessionId;
    sessions.set(id, { session, broker });
    return reply.code(201).send({
      id,
      permissions: session.policyController.get(),
      skills: session.skills.list().map(({ file: _f, ...m }) => m),
    });
  });

  app.delete<{ Params: { id: string } }>("/api/sessions/:id", async (req, reply) => {
    const e = getEntry(req.params.id);
    if (!e) return reply.code(404).send({ error: "not_found" });
    e.session.agent.cancel();
    sessions.delete(req.params.id);
    return { ok: true };
  });

  /** Send a message; response is a Server-Sent Events stream of AgentEvents. */
  app.post<{ Params: { id: string } }>("/api/sessions/:id/messages", async (req, reply: FastifyReply) => {
    const e = getEntry(req.params.id);
    if (!e) return reply.code(404).send({ error: "not_found" });
    const body = MessageBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_body", issues: body.error.issues });
    const agent: Agent = e.session.agent;
    if (agent.isRunning) return reply.code(409).send({ error: "agent_busy" });

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "access-control-allow-origin": (req.headers.origin as string | undefined) ?? "*",
    });
    const send = (event: string, data: unknown) => {
      if (!raw.writableEnded) raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const ctl = new AbortController();
    raw.on("close", () => {
      if (!raw.writableEnded) ctl.abort();
    });
    try {
      const result = await agent.run(body.data.content, (ev) => send(ev.type, ev), ctl.signal);
      send("done", result);
    } finally {
      raw.end();
    }
    return reply;
  });

  app.post<{ Params: { id: string } }>("/api/sessions/:id/cancel", async (req, reply) => {
    const e = getEntry(req.params.id);
    if (!e) return reply.code(404).send({ error: "not_found" });
    e.session.agent.cancel();
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>("/api/sessions/:id/approvals", async (req, reply) => {
    const e = getEntry(req.params.id);
    if (!e) return reply.code(404).send({ error: "not_found" });
    return { pending: e.broker.list() };
  });

  app.post<{ Params: { id: string; approvalId: string } }>("/api/sessions/:id/approvals/:approvalId", async (req, reply) => {
    const e = getEntry(req.params.id);
    if (!e) return reply.code(404).send({ error: "not_found" });
    const body = DecisionBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_body" });
    const ok = e.broker.decide(req.params.approvalId, body.data);
    return ok ? { ok: true } : reply.code(404).send({ error: "no_such_approval" });
  });

  app.get<{ Params: { id: string } }>("/api/sessions/:id/permissions", async (req, reply) => {
    const e = getEntry(req.params.id);
    if (!e) return reply.code(404).send({ error: "not_found" });
    return e.session.policyController.get();
  });

  /** Permissions can only be changed by an authenticated human client — never by tools or the model. */
  app.put<{ Params: { id: string } }>("/api/sessions/:id/permissions", async (req, reply) => {
    const e = getEntry(req.params.id);
    if (!e) return reply.code(404).send({ error: "not_found" });
    if (e.session.agent.isRunning) return reply.code(409).send({ error: "agent_busy", message: "Change permissions between runs" });
    const body = PermissionsBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_body" });
    e.session.policyController.set(body.data);
    e.session.audit.record("policy.changed", e.session.agent.sessionId, { by: "human", ...body.data });
    return e.session.policyController.get();
  });

  app.get<{ Params: { id: string } }>("/api/sessions/:id/context", async (req, reply) => {
    const e = getEntry(req.params.id);
    if (!e) return reply.code(404).send({ error: "not_found" });
    return { stats: e.session.agent.context.stats(e.session.agent.systemPrompt()), summary: e.session.agent.context.getSummary() };
  });

  return { app, token, sessions };
}
