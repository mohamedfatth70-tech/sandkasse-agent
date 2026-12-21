import { resolveBaseUrl, type Config } from "../config/index.js";
import { OllamaProvider } from "./ollama.js";
import { OpenAICompatibleProvider } from "./openai-compatible.js";
import type { LLMProvider } from "./types.js";
import { VllmProvider } from "./vllm.js";

export * from "./types.js";
export { OllamaProvider, OpenAICompatibleProvider, VllmProvider };

/** The only place that knows about concrete providers. Agent code depends on LLMProvider. */
export function createProvider(cfg: Pick<Config, "provider" | "baseUrl" | "apiKey">): LLMProvider {
  const baseUrl = resolveBaseUrl(cfg);
  switch (cfg.provider) {
    case "ollama":
      return new OllamaProvider({ baseUrl, apiKey: cfg.apiKey });
    case "vllm":
      return new VllmProvider({ baseUrl, apiKey: cfg.apiKey });
    case "openai-compatible":
      return new OpenAICompatibleProvider({ baseUrl, apiKey: cfg.apiKey });
  }
}
