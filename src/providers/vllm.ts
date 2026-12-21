import { OpenAICompatibleProvider, type OpenAIProviderOptions } from "./openai-compatible.js";

/**
 * vLLM exposes an OpenAI-compatible server. Tool calling requires the server to be
 * started with `--enable-auto-tool-choice --tool-call-parser <parser>`.
 */
export class VllmProvider extends OpenAICompatibleProvider {
  constructor(opts: Omit<OpenAIProviderOptions, "name">) {
    super({ ...opts, name: "vllm" });
  }
}
