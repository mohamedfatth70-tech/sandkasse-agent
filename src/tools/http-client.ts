import http from "node:http";
import https from "node:https";
import type { ValidatedTarget } from "../security/ssrf.js";

export interface HttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  truncated: boolean;
}

/** One request to an already-validated target. Redirects are NOT followed here. */
export type HttpGet = (
  target: ValidatedTarget,
  opts: { timeoutMs: number; maxBytes: number; signal?: AbortSignal },
) => Promise<HttpResponse>;

/**
 * Connects to the pre-validated IP (DNS pinning) while keeping Host/SNI of the original
 * hostname, so a DNS-rebinding answer between validation and connection cannot redirect us.
 */
export const pinnedHttpGet: HttpGet = (target, opts) =>
  new Promise((resolve, reject) => {
    const { url, address, family } = target;
    const mod = url.protocol === "https:" ? https : http;
    const req = mod.request(
      {
        method: "GET",
        host: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: url.pathname + url.search,
        headers: { host: url.host, "user-agent": "sandkasse-agent/0.1", accept: "text/*, application/json, application/xml" },
        lookup: (_h, _o, cb) => (cb as any)(null, address, family),
        timeout: opts.timeoutMs,
        signal: opts.signal,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > opts.maxBytes) {
            truncated = true;
            chunks.push(c.subarray(0, Math.max(0, c.length - (size - opts.maxBytes))));
            res.destroy();
            return;
          }
          chunks.push(c);
        });
        const done = () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks), truncated });
        res.on("end", done);
        res.on("close", done);
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("Request timed out")));
    req.on("error", reject);
    req.end();
  });
