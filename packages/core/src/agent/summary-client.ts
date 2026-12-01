import { streamWithAbort, type TokenUsage } from "@vellum/provider";
import type { ContextMessage } from "../context/types.js";
import { LLM } from "../session/llm.js";

/** Use a plain transcript to handle arbitrary historical tool pairs and provider switches. */
export async function summarizeHistory(
  messages: ContextMessage[],
  prompt: string,
  request: { providerType: string; model: string; sessionId: string; signal: AbortSignal },
  onUsage: (usage: TokenUsage) => void
): Promise<string> {
  const transcript = JSON.stringify(
    messages.map(({ role, content }) => ({ role, content })),
    (_key, value: unknown) =>
      value && typeof value === "object" && "type" in value && value.type === "image"
        ? "[image]"
        : value
  );
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(120_000)]);
  const stream = LLM.stream({
    providerType: request.providerType,
    model: request.model,
    sessionId: request.sessionId,
    messages: [{ role: "user", content: transcript }],
    system: prompt,
    maxTokens: 4096,
    abortSignal: signal,
  });
  let text = "";
  let complete = false;
  for await (const event of streamWithAbort(stream, signal)) {
    if (event.type === "text") text += event.content;
    if (event.type === "error") throw new Error(event.message);
    if (event.type === "usage") onUsage(event);
    if (event.type === "done" || event.type === "end")
      complete = event.stopReason === "end_turn" || event.stopReason === "stop_sequence";
    if (text.length > 65_536) throw new Error("Summary exceeded its output budget.");
  }
  signal.throwIfAborted();
  if (!complete || !text.trim())
    throw new Error("Provider returned an incomplete context summary.");
  return text.trim();
}
