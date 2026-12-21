# Requirements checklist

Status legend: ✅ implemented and verified by automated tests · 🟡 implemented, verified only in part · ❌ not done

## 1. Foundation
✅ TypeScript, Node LTS, Fastify, Zod, Pino, Vitest. Verified by `package.json` and 133 tests.

✅ Electron, React, Vite, Tailwind, shadcn-style UI, Lucide. In `desktop/`. Typechecks and builds; UI driven in Chromium. Electron window launched manually on macOS (Node 22, model `qwen3.5:4b`); not covered by automated tests.

🟡 Providers: Ollama, vLLM, OpenAI-compatible; env + `--provider`. In `src/providers`; tested against local HTTP mocks. **Never run against a real model server.**

## 2. Agent loop
✅ Streaming, tools, multi-step, cancel, max iterations. See `src/agent/agent.ts` and `tests/agent.test.ts`.

✅ Provider-independent tool-call format. See `src/providers/types.ts`.

## 3. Tools
✅ Tool registry (name, description, Zod schema, handler, permissions, timeout, audit, errors). See `src/tools/registry.ts`.

✅ read_file, write_file, edit_file, list_files, grep_search. See `src/tools/file-tools.ts` and `tests/tools.test.ts`.

✅ web_fetch: allowlist, SSRF, redirects, DNS pinning, size/time limits. See `src/security/ssrf.ts` and `src/tools/web-tool.ts`.

## 4. Security
✅ Security layers 1-10. See README "Security model".

✅ READ / WRITE / EXECUTE, configurable, human approval, model cannot change policy. See `src/security/policy.ts`; agent and server tests.

✅ Untrusted-content handling. See `src/security/untrusted.ts`.

## 5. Context
✅ Context tracking, budget, auto-summarise preserving required categories. See `src/context/` and `tests/context-skills.test.ts`. Summaries by a real model not tested.

## 6. Skills
✅ Discovery, index, selection, on-demand load, validation, 7 skills. See `src/skills/` and `skills/*.md`.

## 7. Desktop UI
✅ Chat, streaming, approvals, permissions, context, skills.

## 8. Logging
✅ Audit log (hash-chained JSONL) and structured logging. See `src/security/audit.ts` and `sandkasse audit-verify`.

## 9. Architecture
✅ Modular architecture. See `src/*` modules.

## 10. Testing
✅ Tests incl. security tests. Run with `npm test`.

## Other
✅ Fastify API with bearer token, Host check, SSE. See `src/server/`.
