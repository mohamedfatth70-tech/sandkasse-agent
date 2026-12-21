import { parseArgs, postJson, readLines } from "./http.js";
import type { ChatMessage, ChatRequest, LLMProvider, StreamEvent } from "./types.js";

function toWire(messages: ChatMessage[]): unknown[] {
  return messages.map((m) => {
    switch (m.role) {
      case "assistant":
        return {
          role: "assistant",
          content: m.content,
          ...(m.toolCalls?.length
            ? { tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.arguments ?? {} } })) }
            : {}),
        };
      case "tool":
        return { role: "tool", tool_name: m.name, content: m.content };
      default:
        return { role: m.role, content: m.content };
    }
  });
}

/** Native Ollama /api/chat (NDJSON streaming). */
export class OllamaProvider implements LLMProvider {
  readonly name = "ollama";
  constructor(private readonly opts: { baseUrl: string; apiKey?: string }) {}

  async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
    const body = {
      model: req.model,
      messages: toWire(req.messages),
      stream: true,
      ...(req.tools?.length
        ? { tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) }
        : {}),
      options: {
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        ...(req.contextWindow ? { num_ctx: req.contextWindow } : {}),
        ...(req.maxTokens ? { num_predict: req.maxTokens } : {}),
      },
    };
    const headers: Record<string, string> = this.opts.apiKey ? { authorization: `Bearer ${this.opts.apiKey}` } : {};
    const res = await postJson(`${this.opts.baseUrl}/api/chat`, body, headers, req.signal);

    let sawTool = false;
    let n = 0;
    let doneReason: "stop" | "length" = "stop";
    for await (const line of readLines(res, req.signal)) {
      if (!line.trim()) continue;
      let chunk: any;
      try {
        chunk = JSON.parse(line);
      } catch {
        continue;
      }
      if (chunk.error) throw new Error(`Ollama error: ${chunk.error}`);
      const msg = chunk.message;
      if (msg?.content) yield { type: "text", delta: msg.content };
      for (const tc of msg?.tool_calls ?? []) {
        const parsed = parseArgs(tc.function?.arguments);
        sawTool = true;
        yield {
          type: "tool_call",
          call: {
            id: tc.id ?? `call_${Date.now()}_${n++}`,
            name: tc.function?.name ?? "",
            arguments: parsed.value,
            ...(parsed.error ? { argumentError: parsed.error } : {}),
          },
        };
      }
      if (chunk.done) {
        if (chunk.done_reason === "length") doneReason = "length";
        yield {
          type: "usage",
          usage: { promptTokens: chunk.prompt_eval_count ?? 0, completionTokens: chunk.eval_count ?? 0 },
        };
      }
    }
    yield { type: "done", finishReason: sawTool ? "tool_calls" : doneReason };
  }
}
