import { parseArgs, postJson, readLines } from "./http.js";
import type { ChatMessage, ChatRequest, LLMProvider, StreamEvent, ToolCall } from "./types.js";

export interface OpenAIProviderOptions {
  baseUrl: string;
  apiKey?: string;
  name?: string;
}

function toWireMessages(messages: ChatMessage[]): unknown[] {
  return messages.map((m) => {
    switch (m.role) {
      case "assistant":
        return {
          role: "assistant",
          content: m.content || null,
          ...(m.toolCalls?.length
            ? {
                tool_calls: m.toolCalls.map((c) => ({
                  id: c.id,
                  type: "function",
                  function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) },
                })),
              }
            : {}),
        };
      case "tool":
        return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
      default:
        return { role: m.role, content: m.content };
    }
  });
}

/** Works with OpenAI, vLLM, LM Studio, llama.cpp server, LiteLLM, etc. */
export class OpenAICompatibleProvider implements LLMProvider {
  readonly name: string;
  constructor(protected readonly opts: OpenAIProviderOptions) {
    this.name = opts.name ?? "openai-compatible";
  }

  protected extraBody(_req: ChatRequest): Record<string, unknown> {
    return {};
  }

  async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
    const body = {
      model: req.model,
      messages: toWireMessages(req.messages),
      stream: true,
      stream_options: { include_usage: true },
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
      ...(req.tools?.length
        ? {
            tools: req.tools.map((t) => ({
              type: "function",
              function: { name: t.name, description: t.description, parameters: t.parameters },
            })),
            tool_choice: "auto",
          }
        : {}),
      ...this.extraBody(req),
    };
    const headers: Record<string, string> = this.opts.apiKey ? { authorization: `Bearer ${this.opts.apiKey}` } : {};
    const res = await postJson(`${this.opts.baseUrl}/chat/completions`, body, headers, req.signal);

    const partial = new Map<number, { id: string; name: string; args: string }>();
    let finish: "stop" | "tool_calls" | "length" | "error" = "stop";

    for await (const line of readLines(res, req.signal)) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") break;
      let chunk: any;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      if (chunk.usage) {
        yield {
          type: "usage",
          usage: { promptTokens: chunk.usage.prompt_tokens ?? 0, completionTokens: chunk.usage.completion_tokens ?? 0 },
        };
      }
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta ?? {};
      if (typeof delta.content === "string" && delta.content) yield { type: "text", delta: delta.content };
      for (const tc of delta.tool_calls ?? []) {
        const idx: number = tc.index ?? 0;
        const cur = partial.get(idx) ?? { id: "", name: "", args: "" };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        partial.set(idx, cur);
      }
      if (choice.finish_reason) {
        finish = choice.finish_reason === "tool_calls" ? "tool_calls" : choice.finish_reason === "length" ? "length" : "stop";
      }
    }

    let n = 0;
    for (const [, p] of [...partial.entries()].sort((a, b) => a[0] - b[0])) {
      if (!p.name) continue;
      const parsed = parseArgs(p.args);
      const call: ToolCall = {
        id: p.id || `call_${Date.now()}_${n++}`,
        name: p.name,
        arguments: parsed.value,
        ...(parsed.error ? { argumentError: parsed.error } : {}),
      };
      yield { type: "tool_call", call };
    }
    yield { type: "done", finishReason: partial.size > 0 ? "tool_calls" : finish };
  }
}
