# Sandkasse-agent

A security-first coding agent for open-weight models (Ollama, vLLM, any OpenAI-compatible server), with a terminal CLI and an Electron desktop UI.

## Quick start
```bash
npm install
cp .env.example .env            # edit provider/model/workspace
export $(grep -v '^#' .env | xargs)
npm run dev:cli -- --provider ollama --workspace ./workspace --permissions READ,WRITE,EXECUTE
npm run dev:cli -- run "do a security audit of this repo"
npm run desktop                 # builds UI + Electron main, launches the app
npm test && npm run typecheck
```
`shell_execute` needs a running Docker daemon; without one it fails closed.

## Security model (defence in depth)
1. **Input validation**: strict Zod schemas, unknown keys rejected, env/config validated.
2. **Tool-call validation**: every call goes through one executor (`executeToolCall`).
3. **Permissions**: READ / WRITE / EXECUTE; denied calls never execute.
4. **Workspace isolation**: realpath-before-check, traversal and symlink escape blocked, `.git`/`.env`/audit dir protected, size limits, no silent overwrite.
5. **Shell sandbox**: Docker with `--cap-drop ALL`, `no-new-privileges`, read-only rootfs, non-root user, pids/memory/CPU limits, only the workspace mounted.
6. **Network**: sandbox has no network by default; `web_fetch` is allowlist-only, blocks private/loopback/metadata IPs, pins DNS, re-validates every redirect.
7. **Resource limits**: per-tool timeouts, output caps, iteration limit, per-step tool-call cap.
8. **Audit**: append-only hash-chained JSONL; secrets redacted; `sandkasse audit-verify`.
9. **Human approval**: required for WRITE/EXECUTE by default; destructive actions *always* ask; fail-closed on timeout/cancel.
10. **Error containment**: failures become structured results; internals are not leaked to the model.

The model has no tool that touches policy; `PolicyController` is reachable only by the CLI/desktop host. Skills are guidance and are rejected if they try to weaken security.
