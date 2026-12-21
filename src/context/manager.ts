import { collectText, type ChatMessage, type LLMProvider } from "../providers/types.js";
import type { AuditLog } from "../security/audit.js";
import {
  SUMMARY_PROMPT,
  emptySummary,
  extractiveSummary,
  mergeSummaries,
  parseSummaryJson,
  renderSummary,
  transcriptForSummary,
  type Summary,
} from "./summary.js";
import { estimateTokens, messageTokens, messagesTokens } from "./tokens.js";

export interface ContextOptions {
  contextWindow: number;
  /** Fraction of the window at which summarisation starts (e.g. 0.75). */
  summarizeAt: number;
  /** Tokens reserved for the model's reply. */
  reserveForOutput?: number;
  /** Fraction of the window kept verbatim after summarising (recent turns + tool results). */
  keepRecentFraction?: number;
}

export interface ContextStats {
  messages: number;
  estimatedTokens: number;
  budget: number;
  window: number;
  summarizations: number;
  lastReportedPromptTokens: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
}

/**
 * Owns conversation history. The system prompt is rebuilt on every request so that
 *  (1) pinned security constraints and the rolling summary are always present, and
 *  (2) loaded skills can be added/removed without touching history.
 */
export class ContextManager {
  private history: ChatMessage[] = [];
  private summary: Summary = emptySummary();
  private summarizations = 0;
  private lastPrompt = 0;
  private totalPrompt = 0;
  private totalCompletion = 0;
  private readonly opts: Required<ContextOptions>;

  constructor(
    opts: ContextOptions,
    private readonly audit?: AuditLog,
    private readonly sessionId = "n/a",
  ) {
    this.opts = { reserveForOutput: 2048, keepRecentFraction: 0.35, ...opts };
  }

  get budget(): number {
    return Math.floor(this.opts.contextWindow * this.opts.summarizeAt);
  }

  add(m: ChatMessage): void {
    if (m.role === "system") throw new Error("System prompt is managed by ContextManager.build()");
    this.history.push(m);
  }

  messages(): readonly ChatMessage[] {
    return this.history;
  }

  getSummary(): Summary {
    return this.summary;
  }

  recordUsage(prompt: number, completion: number): void {
    this.lastPrompt = prompt;
    this.totalPrompt += prompt;
    this.totalCompletion += completion;
  }

  /** Deterministic bookkeeping that does not rely on the model remembering. */
  noteFileModified(path: string): void {
    this.summary = mergeSummaries(this.summary, { ...emptySummary(), filesModified: [path] });
  }
  pinSecurityConstraint(text: string): void {
    this.summary = mergeSummaries(this.summary, { ...emptySummary(), securityConstraints: [text] });
  }
  noteIssue(text: string): void {
    this.summary = mergeSummaries(this.summary, { ...emptySummary(), errorsAndIssues: [text.slice(0, 300)] });
  }

  /** Build the final message list: system prompt (+ memory) followed by history. */
  build(systemPrompt: string): ChatMessage[] {
    const memory = this.hasSummary() ? "\n\n" + renderSummary(this.summary) : "";
    return [{ role: "system", content: systemPrompt + memory }, ...this.history];
  }

  estimate(systemPrompt: string): number {
    const memory = this.hasSummary() ? renderSummary(this.summary) : "";
    const est = estimateTokens(systemPrompt) + estimateTokens(memory) + messagesTokens(this.history);
    // trust the provider's real count if it is higher than our estimate
    return Math.max(est, this.lastPrompt);
  }

  needsSummarization(systemPrompt: string): boolean {
    return this.estimate(systemPrompt) > this.budget && this.history.length > 4;
  }

  stats(systemPrompt: string): ContextStats {
    return {
      messages: this.history.length,
      estimatedTokens: this.estimate(systemPrompt),
      budget: this.budget,
      window: this.opts.contextWindow,
      summarizations: this.summarizations,
      lastReportedPromptTokens: this.lastPrompt,
      totalPromptTokens: this.totalPrompt,
      totalCompletionTokens: this.totalCompletion,
    };
  }

  private hasSummary(): boolean {
    const s = this.summary;
    return !!(s.objectives.length || s.decisions.length || s.filesModified.length || s.outstandingTasks.length || s.errorsAndIssues.length || s.securityConstraints.length || s.notes);
  }

  /**
   * Choose where to cut. Keeps the most recent turns (up to keepRecentFraction of the window)
   * and never starts the kept section with a tool message (that would orphan it from its call).
   */
  private cutIndex(): number {
    const keepBudget = Math.floor(this.opts.contextWindow * this.opts.keepRecentFraction);
    let acc = 0;
    let idx = this.history.length;
    while (idx > 0) {
      const t = messageTokens(this.history[idx - 1]!);
      if (acc + t > keepBudget && idx < this.history.length) break;
      acc += t;
      idx--;
    }
    // Always keep at least the last user turn and what follows
    while (idx < this.history.length && this.history[idx]!.role === "tool") idx--;
    if (idx < 0) idx = 0;
    // Move the cut back to the nearest user message so a turn stays whole when possible
    let u = idx;
    while (u > 0 && this.history[u]!.role !== "user") u--;
    if (this.history[u]?.role === "user" && u > 0) idx = u;
    return Math.max(0, idx);
  }

  /** Summarise older messages if over budget. Safe to call every iteration. */
  async maybeSummarize(provider: LLMProvider, model: string, systemPrompt: string, signal?: AbortSignal): Promise<boolean> {
    if (!this.needsSummarization(systemPrompt)) return false;
    const cut = this.cutIndex();
    if (cut <= 0) return false;
    const old = this.history.slice(0, cut);
    const kept = this.history.slice(cut);

    let fresh: Summary | null = null;
    let method: "model" | "extractive" = "model";
    try {
      const text = await collectText(provider, {
        model,
        temperature: 0,
        signal,
        contextWindow: this.opts.contextWindow,
        messages: [
          { role: "system", content: SUMMARY_PROMPT },
          {
            role: "user",
            content:
              (this.hasSummary() ? `Existing memory (keep and extend):\n${JSON.stringify(this.summary)}\n\n` : "") +
              `Conversation segment to compress:\n\n${transcriptForSummary(old)}`,
          },
        ],
      });
      fresh = parseSummaryJson(text);
    } catch {
      fresh = null;
    }
    if (!fresh) {
      method = "extractive";
      fresh = extractiveSummary(old);
    }
    const before = this.estimate(systemPrompt);
    this.summary = mergeSummaries(this.summary, fresh);
    this.history = kept;
    this.lastPrompt = 0;
    this.summarizations++;
    this.audit?.record("context.summarized", this.sessionId, {
      method,
      messagesCompressed: old.length,
      messagesKept: kept.length,
      tokensBefore: before,
      tokensAfter: this.estimate(systemPrompt),
    });
    return true;
  }

  clear(): void {
    this.history = [];
    this.summary = emptySummary();
    this.lastPrompt = 0;
  }
}
