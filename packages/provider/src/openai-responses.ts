/** Wire conversion for Responses, shared by the existing OpenAI-compatible adapters. */
import type {
  Response,
  ResponseCreateParamsNonStreaming,
  ResponseInput,
  ResponseStreamEvent,
} from "openai/resources/responses/responses";
import { findModelInfo } from "./models/index.js";
import type { ReasoningEffort } from "./models/types.js";
import { stripSchemaMetaFields } from "./transforms/schema-sanitizer.js";
import type {
  CompletionParams,
  CompletionResult,
  ProviderResponseMetadata,
  StopReason,
  StreamEvent,
} from "./types.js";

export function buildResponsesRequest(
  params: CompletionParams,
  provider: string,
  effort?: ReasoningEffort
): ResponseCreateParamsNonStreaming {
  const input: ResponseInput = [];
  const instructions: string[] = [];
  let inPrefix = provider === "openai";
  for (const message of params.messages) {
    if (inPrefix && message.role === "system" && typeof message.content === "string") {
      instructions.push(message.content);
      continue;
    }
    inPrefix = false;
    const metadata = message.providerMetadata;
    if (
      message.role === "assistant" &&
      metadata?.provider === provider &&
      metadata.model === params.model
    ) {
      for (const item of metadata.replay ?? []) {
        if (item.type === "reasoning") input.push(item as unknown as ResponseInput[number]);
      }
    }
    if (typeof message.content === "string") {
      input.push({ role: message.role, content: message.content });
      continue;
    }
    for (const part of message.content) {
      switch (part.type) {
        case "text":
          input.push({ role: message.role, content: part.text });
          break;
        case "image":
          input.push({
            role: "user",
            content: [
              {
                type: "input_image",
                image_url:
                  part.source.startsWith("http") || part.source.startsWith("data:")
                    ? part.source
                    : `data:${part.mimeType};base64,${part.source}`,
                detail: "auto",
              },
            ],
          });
          break;
        case "document":
          input.push({
            role: "user",
            content: [
              /^https?:\/\//i.test(part.source)
                ? { type: "input_file", file_url: part.source }
                : {
                    type: "input_file",
                    filename: part.filename ?? "attachment.pdf",
                    file_data: part.source.startsWith("data:")
                      ? part.source
                      : `data:application/pdf;base64,${part.source}`,
                  },
            ],
          });
          break;
        case "tool_use":
          input.push({
            type: "function_call",
            call_id: part.id,
            name: part.name,
            arguments: JSON.stringify(part.input),
          });
          break;
        case "tool_result":
          input.push({
            type: "function_call_output",
            call_id: part.toolUseId,
            output: typeof part.content === "string" ? part.content : JSON.stringify(part.content),
          });
          break;
      }
    }
  }
  const modelInfo = findModelInfo(provider, params.model);
  const grokMultiAgent = provider === "xai" && params.model.startsWith("grok-4.20-multi-agent");
  const request: ResponseCreateParamsNonStreaming = {
    model: params.model,
    input,
    ...(instructions.length ? { instructions: instructions.join("\n\n") } : {}),
    ...(provider === "openai" && params.sessionId ? { prompt_cache_key: params.sessionId } : {}),
    store: false,
    include: ["reasoning.encrypted_content"],
    ...(params.tools?.length && !grokMultiAgent && modelInfo?.supportsTools !== false
      ? {
          tools: params.tools.map((tool) => ({
            type: "function" as const,
            name: tool.name,
            description: tool.description,
            parameters: stripSchemaMetaFields(tool.inputSchema),
            strict: false,
          })),
        }
      : {}),
  };
  if (params.maxTokens !== undefined && !grokMultiAgent) {
    request.max_output_tokens = Math.min(
      params.maxTokens,
      modelInfo?.maxOutputTokens ?? params.maxTokens
    );
  }
  // New API effort values are valid wire values even when the installed SDK's
  // generated TypeScript union predates the model (e.g. GPT-6's "max").
  const includeSummary =
    provider === "openai" &&
    modelInfo?.api === "responses" &&
    modelInfo.supportsReasoning &&
    effort !== "none" &&
    params.thinking?.enabled !== false;
  if (effort || includeSummary) {
    Object.assign(request, {
      reasoning: {
        ...(effort ? { effort } : {}),
        ...(includeSummary ? { summary: "auto" } : {}),
      },
    });
  }
  return request;
}

function failedResponse(
  error: { code?: string | null; message: string } | null | undefined
): Error {
  return Object.assign(new Error(error?.message ?? "Responses request failed"), {
    code: error?.code,
  });
}

function stopReason(response: Response): StopReason {
  if (response.status === "failed") throw failedResponse(response.error);
  if (response.status === "incomplete") {
    return response.incomplete_details?.reason === "max_output_tokens"
      ? "max_tokens"
      : "content_filter";
  }
  if (response.status !== "completed") {
    throw new Error(
      `Responses request ended without completion (${response.status ?? "unknown status"})`
    );
  }
  if (response.output.some((item) => item.type === "function_call")) return "tool_use";
  return "end_turn";
}

export function normalizeResponsesResult(
  response: Response,
  provider: string,
  model: string
): CompletionResult {
  const reason = stopReason(response);
  const toolCalls = response.output.flatMap((item) => {
    // A truncated call may contain valid JSON but still be missing arguments or
    // sibling calls. Release the validated batch only after a completed turn.
    if (reason !== "tool_use" || item.type !== "function_call") return [];
    if (item.status && item.status !== "completed")
      throw new Error(`Unfinished tool call ${item.name} in completed response`);
    const input: unknown = JSON.parse(item.arguments);
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new Error(`Invalid arguments for tool ${item.name}`);
    return [{ id: item.call_id, name: item.name, input: input as Record<string, unknown> }];
  });
  const metadata: ProviderResponseMetadata = {
    provider,
    model,
    replay: response.output
      .filter((item) => item.type === "reasoning")
      .map((item) => ({ ...item })),
  };
  const thinking = response.output
    .flatMap((item) =>
      item.type === "reasoning" ? (item.summary ?? []).map((summary) => summary.text) : []
    )
    .join("\n");
  return {
    content:
      response.output_text ??
      response.output
        .flatMap((item) =>
          item.type === "message"
            ? item.content.flatMap((part) => (part.type === "output_text" ? [part.text] : []))
            : []
        )
        .join(""),
    usage: {
      inputTokens: response.usage?.input_tokens ?? 0,
      outputTokens: response.usage?.output_tokens ?? 0,
      cacheReadTokens: response.usage?.input_tokens_details?.cached_tokens,
      cacheWriteTokens: response.usage?.input_tokens_details?.cache_write_tokens,
      thinkingTokens: response.usage?.output_tokens_details?.reasoning_tokens,
    },
    ...(!response.usage ? { usageReported: false } : {}),
    stopReason: reason,
    ...(thinking ? { thinking } : {}),
    ...(toolCalls.length ? { toolCalls } : {}),
    providerMetadata: metadata,
  };
}

export async function* mapResponsesStream(
  stream: AsyncIterable<ResponseStreamEvent>,
  provider: string,
  model: string
): AsyncIterable<StreamEvent> {
  const calls = new Map<string, { id: string; name: string; index: number }>();
  for await (const event of stream) {
    switch (event.type) {
      case "response.output_text.delta":
        yield { type: "text", content: event.delta };
        break;
      case "response.reasoning_summary_text.delta":
        yield { type: "reasoning", content: event.delta };
        break;
      case "response.output_item.added":
        if (event.item.type === "function_call") {
          const call = { id: event.item.call_id, name: event.item.name, index: event.output_index };
          calls.set(event.item.id ?? call.id, call);
          yield { type: "tool_call_start", ...call };
        }
        break;
      case "response.function_call_arguments.delta": {
        const call = calls.get(event.item_id);
        if (call) {
          yield { type: "tool_call_delta", id: call.id, index: call.index, arguments: event.delta };
        }
        break;
      }
      case "response.completed":
      case "response.incomplete": {
        const result = normalizeResponsesResult(event.response, provider, model);
        if (result.providerMetadata)
          yield { type: "provider_metadata", metadata: result.providerMetadata };
        // Only release executable calls after the provider confirms a complete
        // response. A dropped/failed stream must not trigger partial actions.
        if (event.type === "response.completed") {
          for (const tool of result.toolCalls ?? []) {
            const call = [...calls.values()].find((entry) => entry.id === tool.id);
            if (call) yield { type: "tool_call_end", id: tool.id, index: call.index };
            yield { type: "toolCall", ...tool };
          }
        }
        if (event.response.usage) yield { type: "usage", ...result.usage };
        yield { type: "end", stopReason: result.stopReason };
        yield { type: "done", stopReason: result.stopReason };
        return;
      }
      case "response.failed":
        throw failedResponse(event.response.error);
      case "error":
        throw failedResponse(event);
    }
  }
  throw new Error("Responses stream ended without a completion event");
}
