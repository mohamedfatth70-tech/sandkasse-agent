/** Provider-independent message / tool-call model. Agent core only ever sees these types. */

export interface ToolCall {
  id: string;
  name: string;
  /** Parsed JSON arguments. Always UNTRUSTED until validated by the tool's Zod schema. */
  arguments: unknown;
  /** Set when the provider returned unparseable argument JSON. */
  argumentError?: string;
}

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; content: string; toolCallId: string; name: string };

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the tool arguments. */
  parameters: Record<string, unknown>;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
}

export type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; call: ToolCall }
  | { type: "usage"; usage: Usage }
  | { type: "done"; finishReason: "stop" | "tool_calls" | "length" | "error" | "cancelled" };

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  temperature?: number;
  maxTokens?: number;
  contextWindow?: number;
  signal?: AbortSignal;
}

export interface LLMProvider {
  readonly name: string;
  stream(req: ChatRequest): AsyncIterable<StreamEvent>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

/** Collect a stream into a single text answer (used for summarisation). */
export async function collectText(provider: LLMProvider, req: ChatRequest): Promise<string> {
  let out = "";
  for await (const ev of provider.stream({ ...req, tools: undefined })) {
    if (ev.type === "text") out += ev.delta;
  }
  return out;
}
