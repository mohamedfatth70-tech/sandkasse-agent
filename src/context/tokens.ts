import type { ChatMessage } from "../providers/types.js";

/** Cheap, provider-independent estimate (~3.6 chars/token, biased high so we summarise early). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.6);
}

export function messageTokens(m: ChatMessage): number {
  let n = 4 + estimateTokens(m.content);
  if (m.role === "assistant" && m.toolCalls) {
    for (const c of m.toolCalls) n += estimateTokens(c.name) + estimateTokens(JSON.stringify(c.arguments ?? {})) + 8;
  }
  return n;
}

export function messagesTokens(ms: ChatMessage[]): number {
  return ms.reduce((s, m) => s + messageTokens(m), 0);
}
