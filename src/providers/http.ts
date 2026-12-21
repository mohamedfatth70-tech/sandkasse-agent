import { ProviderError } from "./types.js";

/** Yield complete lines from a streaming fetch Response body. */
export async function* readLines(res: Response, signal?: AbortSignal): AsyncGenerator<string> {
  if (!res.body) throw new ProviderError("Empty response body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      if (signal?.aborted) return;
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf("\n")) >= 0) {
        yield buf.slice(0, idx).replace(/\r$/, "");
        buf = buf.slice(idx + 1);
      }
    }
    buf += decoder.decode();
    if (buf.trim()) yield buf;
  } finally {
    reader.releaseLock();
  }
}

export async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ProviderError(`Cannot reach provider at ${url}: ${(e as Error).message}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new ProviderError(`Provider returned HTTP ${res.status}: ${text.slice(0, 500)}`, res.status);
  }
  return res;
}

export function parseArgs(raw: unknown): { value: unknown; error?: string } {
  if (raw === undefined || raw === null || raw === "") return { value: {} };
  if (typeof raw === "object") return { value: raw };
  if (typeof raw !== "string") return { value: {}, error: "arguments have unexpected type" };
  try {
    return { value: JSON.parse(raw) };
  } catch (e) {
    return { value: {}, error: `invalid JSON arguments: ${(e as Error).message}` };
  }
}
