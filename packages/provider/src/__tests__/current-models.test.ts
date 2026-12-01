import { afterEach, describe, expect, it, vi } from "vitest";
import { AnthropicProvider } from "../anthropic.js";
import { DeepSeekProvider } from "../deepseek.js";
import { DoubaoProvider } from "../doubao.js";
import { GoogleProvider } from "../google.js";
import { GroqProvider } from "../groq.js";
import { MistralProvider } from "../mistral.js";
import {
  DEFAULT_MODEL_IDS,
  getModelReplacement,
  getProviderModels,
  isRetiredModel,
  MODEL_CATALOG,
} from "../models/catalog.js";
import { normalizeDiscoveredModels, updateDiscoveredModels } from "../models/discovery.js";
import { calculateCost, getModelInfo } from "../models/index.js";
import { modelInfoSchema } from "../models/types.js";
import { OpenAIProvider } from "../openai.js";
import { buildResponsesRequest, mapResponsesStream } from "../openai-responses.js";
import { anthropicTransform } from "../transforms/anthropic.js";
import { googleTransform } from "../transforms/google.js";
import { openaiTransform } from "../transforms/openai.js";
import type { CompletionMessage, CompletionParams, ProviderResponseMetadata } from "../types.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const responseBody = {
  id: "resp_test",
  object: "response",
  created_at: 1,
  status: "completed",
  model: "gpt-6.1-sol",
  output: [
    { type: "reasoning", id: "rs_test", summary: [], encrypted_content: "opaque-reasoning" },
    {
      type: "function_call",
      id: "fc_test",
      call_id: "call_test",
      name: "lookup",
      arguments: '{"query":"weather"}',
    },
  ],
  usage: {
    input_tokens: 12,
    output_tokens: 8,
    total_tokens: 20,
    input_tokens_details: { cached_tokens: 5, cache_write_tokens: 2 },
    output_tokens_details: { reasoning_tokens: 3 },
  },
};

function mockJson(body: unknown) {
  const fetch = vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("current provider contracts", () => {
  it("lifts only leading OpenAI instructions and scopes the cache key to its transport", () => {
    const params: CompletionParams = {
      sessionId: "conversation-1",
      model: "gpt-6.2-sol",
      messages: [
        { role: "system", content: "Policy" },
        { role: "system", content: "Tools" },
        { role: "user", content: "Hello" },
        { role: "system", content: "Mid-turn guidance" },
      ],
    };
    expect(buildResponsesRequest(params, "openai")).toMatchObject({
      instructions: "Policy\n\nTools",
      input: params.messages.slice(2),
      prompt_cache_key: "conversation-1",
    });
    expect(buildResponsesRequest(params, "xai")).not.toHaveProperty("prompt_cache_key");
  });

  it("never executes partial tool calls on incomplete Responses, streamed or not", async () => {
    const incomplete = {
      ...responseBody,
      model: "gpt-5.5-pro",
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      usage: undefined,
    };
    mockJson(incomplete);
    const provider = new OpenAIProvider();
    await provider.initialize({ apiKey: "fixture" });
    const events = [];
    for await (const event of provider.stream({
      model: "gpt-5.5-pro",
      messages: [{ role: "user", content: "Find it" }],
    }))
      events.push(event);
    expect(
      events.some((event) => event.type === "toolCall" || event.type === "tool_call_end")
    ).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "done", stopReason: "max_tokens" });
    expect(events.some((event) => event.type === "usage")).toBe(false);

    const partial = {
      type: "function_call",
      id: "fc_test",
      call_id: "call_test",
      name: "lookup",
      arguments: '{"query":',
      status: "incomplete",
    };
    async function* stream() {
      yield { type: "response.output_item.done", item: partial, output_index: 0 };
      yield { type: "response.incomplete", response: { ...incomplete, output: [partial] } };
    }
    const streamed = [];
    for await (const event of mapResponsesStream(
      stream() as Parameters<typeof mapResponsesStream>[0],
      "openai",
      "gpt-6.1-sol"
    ))
      streamed.push(event);
    expect(streamed.at(-1)).toMatchObject({ type: "done", stopReason: "max_tokens" });
    expect(
      streamed.some((event) => event.type === "toolCall" || event.type === "tool_call_end")
    ).toBe(false);
  });

  it("retries a summary-specific denial before output, remembers it, and preserves effort", async () => {
    const requests: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      requests.push(body);
      return body.reasoning?.summary
        ? Response.json(
            {
              error: {
                message: "Your organization must be verified to use reasoning summaries.",
                param: "reasoning.summary",
                code: "unsupported_parameter",
              },
            },
            { status: 403 }
          )
        : Response.json(responseBody);
    });
    const provider = new OpenAIProvider();
    await provider.initialize({ apiKey: "fixture" });
    const params: CompletionParams = {
      model: "gpt-6.1-sol",
      messages: [{ role: "user", content: "Inspect" }],
      thinking: { enabled: true, reasoningEffort: "high" },
    };
    await provider.complete(params);
    await provider.complete(params);
    expect(requests.map((body) => body.reasoning)).toEqual([
      { effort: "high", summary: "auto" },
      { effort: "high" },
      { effort: "high" },
    ]);

    const denied = vi.fn(async () =>
      Response.json({ error: { message: "Model access denied" } }, { status: 403 })
    );
    vi.stubGlobal("fetch", denied);
    await provider.initialize({ apiKey: "another-fixture" });
    await expect(provider.complete(params)).rejects.toThrow(/access denied/i);
    expect(denied).toHaveBeenCalledTimes(1);
  });

  it("rejects a persisted retired Groq route before any network request", async () => {
    const fetch = mockJson({});
    const provider = new GroqProvider();
    await provider.initialize({ apiKey: "fixture" });
    const params = {
      model: "groq/compound",
      messages: [{ role: "user" as const, content: "Hello" }],
    };
    await expect(provider.complete(params)).rejects.toMatchObject({
      retryable: false,
      message: expect.stringContaining("Select an available model with /model"),
    });
    await expect(provider.stream(params)[Symbol.asyncIterator]().next()).rejects.toMatchObject({
      retryable: false,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("opts in to public reasoning summaries only for supported direct OpenAI reasoning", () => {
    const params = {
      model: "gpt-6.1-sol",
      messages: [{ role: "user" as const, content: "Inspect" }],
    };
    expect(buildResponsesRequest(params, "openai").reasoning).toEqual({ summary: "auto" });
    expect(buildResponsesRequest(params, "openai")).not.toHaveProperty("max_output_tokens");
    expect(
      buildResponsesRequest({ ...params, maxTokens: 200_000 }, "openai").max_output_tokens
    ).toBe(128_000);
    expect(
      buildResponsesRequest({ ...params, model: "account-model", maxTokens: 200_000 }, "openai")
        .max_output_tokens
    ).toBe(200_000);
    expect(
      buildResponsesRequest({ ...params, model: "gpt-6.1-terra" }, "openai", "none").reasoning
    ).toEqual({ effort: "none" });
    expect(
      buildResponsesRequest({ ...params, thinking: { enabled: false } }, "openai").reasoning
    ).toBeUndefined();
    expect(
      buildResponsesRequest({ ...params, model: "custom-model" }, "openai").reasoning
    ).toBeUndefined();
    expect(
      buildResponsesRequest({ ...params, model: "grok-4.7" }, "xai", "high").reasoning
    ).toEqual({ effort: "high" });
  });

  it("uses non-streaming Responses for models without streaming and preserves tool replay", async () => {
    const fetch = mockJson({
      ...responseBody,
      model: "gpt-5.5-pro",
      output: responseBody.output.map((item) =>
        item.type === "reasoning"
          ? { ...item, summary: [{ type: "summary_text", text: "Checking weather sources" }] }
          : item
      ),
    });
    const provider = new OpenAIProvider();
    await provider.initialize({ apiKey: "fixture" });
    const events = [];
    for await (const event of provider.stream({
      model: "gpt-5.5-pro",
      messages: [{ role: "user", content: "Look it up" }],
    }))
      events.push(event);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/responses");
    expect(JSON.parse(String(init.body)).stream).not.toBe(true);
    expect(events.find((event) => event.type === "provider_metadata")).toMatchObject({
      metadata: {
        provider: "openai",
        model: "gpt-5.5-pro",
        replay: [{ type: "reasoning", encrypted_content: "opaque-reasoning" }],
      },
    });
    expect(events.find((event) => event.type === "tool_call_delta")).toMatchObject({
      id: "call_test",
      arguments: '{"query":"weather"}',
    });
    expect(events.find((event) => event.type === "usage")).toMatchObject({
      inputTokens: 12,
      outputTokens: 8,
    });
    expect(events.find((event) => event.type === "reasoning")).toMatchObject({
      content: "Checking weather sources",
    });
    expect(events.at(-1)).toMatchObject({ type: "done", stopReason: "tool_use" });
  });

  it.each([false, true])(
    "omits removed Claude sampling fields for legacy budget thinking (%s)",
    async (enabled) => {
      const fetch = mockJson({
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "claude-haiku-4-5-20251001",
        content: [{ type: "text", text: "Done" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
      const provider = new AnthropicProvider();
      await provider.initialize({ apiKey: "fixture" });
      await provider.complete({
        model: "claude-haiku-4-5-20251001",
        messages: [{ role: "user", content: "Hello" }],
        temperature: 0.5,
        topP: 0.8,
        maxTokens: 4096,
        thinking: { enabled, budgetTokens: 1024 },
      });
      const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
      const body = JSON.parse(String(init.body));
      expect(new Headers(init.headers).get("anthropic-version")).toBe("2026-10-21");
      expect(body).not.toHaveProperty("temperature");
      expect(body).not.toHaveProperty("top_p");
      if (enabled) expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 1024 });
    }
  );

  it.each([true, false])(
    "sends the Doubao thinking toggle at the request root (%s)",
    async (enabled) => {
      const fetch = mockJson({
        choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Done" } }],
      });
      const provider = new DoubaoProvider();
      await provider.initialize({ apiKey: "fixture" });
      await provider.complete({
        model: "doubao-seed-2-1-pro-260915",
        messages: [{ role: "user", content: "Hello" }],
        thinking: { enabled },
      });
      const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
      expect(JSON.parse(String(init.body)).thinking).toEqual({
        type: enabled ? "enabled" : "disabled",
      });
    }
  );

  it.each([
    [() => new OpenAIProvider(), "gpt-6.1-sol"],
    [() => new AnthropicProvider(), "claude-sonnet-5-5"],
  ] as const)(
    "allows SDK default reasoning time and preserves request cancellation (%s)",
    async (create, model) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const { promise: started, resolve: signalReady } = deferred<AbortSignal>();
      vi.stubGlobal(
        "fetch",
        vi.fn(
          (_url, init: RequestInit) =>
            new Promise((_resolve, reject) => {
              const signal = init.signal as AbortSignal;
              signalReady(signal);
              signal.addEventListener(
                "abort",
                () => reject(new DOMException("Aborted", "AbortError")),
                { once: true }
              );
            })
        )
      );
      const provider = create();
      await provider.initialize({ apiKey: "fixture" });
      const pending = provider
        .complete({
          model,
          messages: [{ role: "user", content: "Reason" }],
          abortSignal: controller.signal,
        })
        .catch((error: unknown) => error);
      const signal = await started;
      await vi.advanceTimersByTimeAsync(60_001);
      const abortedAtOneMinute = signal.aborted;
      controller.abort();
      await pending;
      expect(abortedAtOneMinute).toBe(false);
      expect(signal.aborted).toBe(true);
    }
  );

  it.each([
    [() => new OpenAIProvider(), "gpt-6.1-sol"],
    [() => new AnthropicProvider(), "claude-sonnet-5-5"],
  ] as const)("keeps explicit provider timeouts (%s)", async (create, model) => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const { promise: started, resolve: signalReady } = deferred<AbortSignal>();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            const signal = init.signal as AbortSignal;
            signalReady(signal);
            signal.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted", "AbortError")),
              { once: true }
            );
          })
      )
    );
    const provider = create();
    await provider.initialize({ apiKey: "fixture", timeout: 120_000 });
    const pending = provider
      .complete({
        model,
        messages: [{ role: "user", content: "Reason" }],
        abortSignal: controller.signal,
      })
      .catch((error: unknown) => error);
    const signal = await started;
    await vi.advanceTimersByTimeAsync(120_001);
    const timedOut = signal.aborted;
    controller.abort();
    await vi.runAllTimersAsync();
    await pending;
    expect(timedOut).toBe(true);
  });

  it.each([
    ["openai/gpt-oss-120b", { include_reasoning: true }],
    ["qwen/qwen3.8-27b", { reasoning_format: "parsed" }],
  ])("uses the supported Groq reasoning control for %s", async (model, format) => {
    const fetch = mockJson({
      choices: [
        {
          finish_reason: "stop",
          message: { role: "assistant", content: "Done", reasoning: "Work" },
        },
      ],
    });
    const provider = new GroqProvider();
    await provider.initialize({ apiKey: "fixture" });
    const result = await provider.complete({
      model,
      messages: [{ role: "user", content: "Go" }],
      thinking: { enabled: true, reasoningEffort: "high" },
    });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({ ...format, reasoning_effort: "high" });
    expect(result.thinking).toBe("Work");
    const replay = openaiTransform.transformMessages(
      [{ role: "assistant", content: "Done", providerMetadata: result.providerMetadata }],
      { provider: "groq", modelId: model }
    ).data[0];
    expect(replay).not.toHaveProperty("reasoning_content");
  });

  it("normalizes Mistral thinking chunks and replays them in the native content shape", async () => {
    const thinking = { type: "thinking", thinking: [{ type: "text", text: "Inspect the files." }] };
    const fetch = mockJson({
      id: "mistral-fixture",
      model: "mistral-medium-3-5",
      choices: [
        {
          finish_reason: "stop",
          message: { role: "assistant", content: [thinking, { type: "text", text: "Done" }] },
        },
      ],
      usage: { prompt_tokens: 2, completion_tokens: 3 },
    });
    const provider = new MistralProvider();
    await provider.initialize({ apiKey: "fixture" });
    const result = await provider.complete({
      model: "mistral-medium-3-5",
      messages: [{ role: "user", content: "Inspect" }],
      thinking: { enabled: true, reasoningEffort: "high" },
    });
    expect(result).toMatchObject({
      content: "Done",
      thinking: "Inspect the files.",
      providerMetadata: { replay: [thinking] },
    });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).reasoning_effort).toBe("high");
    const replayed = openaiTransform.transformMessages(
      [{ role: "assistant", content: result.content, providerMetadata: result.providerMetadata }],
      { provider: "mistral", modelId: "mistral-medium-3-5" }
    ).data[0];
    expect(replayed).toMatchObject({ content: [thinking, { type: "text", text: "Done" }] });
    expect(replayed).not.toHaveProperty("reasoning_content");
  });

  it("keeps mixed Mistral stream chunks out of displayed text objects", async () => {
    const thinking = { type: "thinking", thinking: [{ type: "text", text: "Inspect." }] };
    const chunks = [
      {
        choices: [
          {
            delta: { content: [thinking, { type: "text", text: "Result:" }] },
            finish_reason: null,
          },
        ],
      },
      { choices: [{ delta: { content: " done" }, finish_reason: "stop" }] },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") +
              "data: [DONE]\n\n",
            { headers: { "content-type": "text/event-stream" } }
          )
      )
    );
    const provider = new MistralProvider();
    await provider.initialize({ apiKey: "fixture" });
    const events = [];
    for await (const event of provider.stream({
      model: "mistral-medium-3-5",
      messages: [{ role: "user", content: "Inspect" }],
    }))
      events.push(event);
    expect(
      events
        .filter((event) => event.type === "text")
        .map((event) => event.content)
        .join("")
    ).toBe("Result: done");
    expect(events.find((event) => event.type === "reasoning")).toMatchObject({
      content: "Inspect.",
    });
    expect(events.find((event) => event.type === "provider_metadata")).toMatchObject({
      metadata: { replay: [thinking] },
    });
  });

  it.each(["gpt-6.2-sol", "gpt-6.2-astra"])(
    "routes %s tools through Responses and preserves tool IDs, usage and opaque reasoning",
    async (model) => {
      const fetch = mockJson(responseBody);
      const provider = new OpenAIProvider();
      await provider.initialize({ apiKey: "sk-test-fixture" });
      const params: CompletionParams = {
        model,
        messages: [{ role: "user", content: "Find the weather" }],
        tools: [
          {
            name: "lookup",
            description: "Look up weather",
            inputSchema: { type: "object", properties: { query: { type: "string" } } },
          },
        ],
        temperature: 0.5,
        maxTokens: 65_536,
        thinking: { enabled: true, reasoningEffort: "max" },
      };
      const result = await provider.complete(params);
      const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
      const body = JSON.parse(String(init.body));
      expect(url).toContain("/responses");
      expect(body).toMatchObject({
        model: params.model,
        store: false,
        max_output_tokens: 65_536,
        reasoning: { effort: "max", summary: "auto" },
        tools: [{ type: "function", name: "lookup" }],
      });
      expect(body).not.toHaveProperty("temperature");
      expect(body).not.toHaveProperty("max_tokens");
      expect(result).toMatchObject({
        stopReason: "tool_use",
        toolCalls: [{ id: "call_test", name: "lookup", input: { query: "weather" } }],
        usage: {
          inputTokens: 12,
          outputTokens: 8,
          cacheReadTokens: 5,
          cacheWriteTokens: 2,
          thinkingTokens: 3,
        },
      });
      const followUp = buildResponsesRequest(
        {
          ...params,
          messages: [
            {
              role: "assistant",
              content: [
                { type: "tool_use", id: "call_test", name: "lookup", input: { query: "weather" } },
              ],
              providerMetadata: result.providerMetadata,
            },
            {
              role: "user",
              content: [{ type: "tool_result", toolUseId: "call_test", content: "Sunny" }],
            },
          ],
        },
        "openai",
        "max"
      );
      expect(followUp.input).toEqual([
        responseBody.output[0],
        {
          type: "function_call",
          call_id: "call_test",
          name: "lookup",
          arguments: '{"query":"weather"}',
        },
        { type: "function_call_output", call_id: "call_test", output: "Sunny" },
      ]);
    }
  );

  it("streams Responses tool events exactly once and rejects interrupted streams", async () => {
    const events = [
      {
        type: "response.output_item.added",
        output_index: 1,
        item: { ...responseBody.output[1], arguments: "" },
      },
      {
        type: "response.function_call_arguments.delta",
        item_id: "fc_test",
        output_index: 1,
        delta: '{"query":"weather"}',
      },
      { type: "response.output_item.done", output_index: 1, item: responseBody.output[1] },
      { type: "response.completed", response: responseBody },
    ];
    async function* stream() {
      for (const event of events) yield event;
    }
    const results = [];
    for await (const event of mapResponsesStream(
      stream() as Parameters<typeof mapResponsesStream>[0],
      "openai",
      "gpt-6.1-sol"
    ))
      results.push(event);
    expect(results.filter((event) => event.type === "toolCall")).toHaveLength(1);
    expect(results.find((event) => event.type === "provider_metadata")).toMatchObject({
      metadata: { replay: [responseBody.output[0]] },
    });
    expect(results.at(-1)).toEqual({ type: "done", stopReason: "tool_use" });
    async function* interrupted() {
      yield { type: "response.output_text.delta", delta: "Partial" };
    }
    await expect(async () => {
      for await (const _ of mapResponsesStream(
        interrupted() as Parameters<typeof mapResponsesStream>[0],
        "openai",
        "gpt-6.1-sol"
      )) {
        /* consume */
      }
    }).rejects.toThrow("without a completion event");
  });

  it.each(["claude-opus-4-7", "claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2"])(
    "uses adaptive thinking without invalid sampling or manual budget on %s",
    async (model) => {
      const fetch = mockJson({
        id: "msg_test",
        model,
        role: "assistant",
        type: "message",
        content: [{ type: "text", text: "Done" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
      const provider = new AnthropicProvider();
      await provider.initialize({ apiKey: "sk-ant-api03-fixture" });
      await provider.complete({
        model,
        messages: [
          { role: "system", content: "First" },
          { role: "system", content: [{ type: "text", text: "Second" }] },
          { role: "user", content: "Hello" },
        ],
        tools: [
          {
            name: "lookup",
            description: "Lookup",
            inputSchema: { type: "object", properties: {} },
          },
        ],
        temperature: 0.2,
        topP: 0.8,
        thinking: { enabled: true, reasoningEffort: "xhigh", budgetTokens: 10_000 },
      });
      const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
      const body = JSON.parse(String(init.body));
      expect(body).toMatchObject({
        system: [{ type: "text", text: "First\n\nSecond", cache_control: { type: "ephemeral" } }],
        tools: [expect.objectContaining({ cache_control: { type: "ephemeral" } })],
        thinking: { type: "adaptive", display: "summarized" },
        output_config: { effort: "xhigh" },
      });
      expect(body).not.toHaveProperty("temperature");
      expect(body).not.toHaveProperty("top_p");
      expect(body.thinking).not.toHaveProperty("budget_tokens");
    }
  );

  it("sends DeepSeek thinking at the JSON root and retains assistant reasoning for tool continuation", async () => {
    const fetch = mockJson({
      id: "chat_test",
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: null,
            reasoning_content: "provider-reasoning",
            tool_calls: [
              { type: "function", id: "call_test", function: { name: "lookup", arguments: "{}" } },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 2, completion_tokens: 4 },
    });
    const provider = new DeepSeekProvider();
    await provider.initialize({ apiKey: "sk-test-fixture" });
    const result = await provider.complete({
      model: "deepseek-flash",
      messages: [{ role: "user", content: "Look up" }],
      thinking: { enabled: true, reasoningEffort: "high" },
    });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.thinking).toEqual({ type: "enabled" });
    expect(body).not.toHaveProperty("extra_body");
    const transformed = openaiTransform.transformMessages(
      [
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "call_test", name: "lookup", input: {} }],
          providerMetadata: result.providerMetadata,
        },
      ],
      { provider: "deepseek", modelId: "deepseek-flash" }
    );
    expect(transformed.data[0]).toMatchObject({ reasoning_content: "provider-reasoning" });
  });

  it("preserves signed provider blocks only for their original provider and model", () => {
    const metadata: ProviderResponseMetadata = {
      provider: "anthropic",
      model: "claude-opus-5-5",
      replay: [{ type: "thinking", thinking: "", signature: "signed" }],
    };
    const message = { role: "assistant" as const, content: "Done", providerMetadata: metadata };
    expect(
      anthropicTransform.transformMessages([message], {
        provider: "anthropic",
        modelId: metadata.model,
      }).data[0]?.content
    ).toEqual([
      { type: "thinking", thinking: "", signature: "signed" },
      { type: "text", text: "Done" },
    ]);
    expect(
      anthropicTransform.transformMessages([message], {
        provider: "anthropic",
        modelId: "claude-sonnet-5-5",
      }).data[0]?.content
    ).toBe("Done");
    const part = { functionCall: { name: "lookup", args: {} }, thoughtSignature: "signed-google" };
    const googleMessage = {
      role: "assistant" as const,
      content: [{ type: "tool_use" as const, id: "call_test", name: "lookup", input: {} }],
      providerMetadata: { provider: "google", model: "gemini-4-argon", replay: [part] },
    };
    expect(
      googleTransform.transformMessages([googleMessage], {
        provider: "google",
        modelId: "gemini-4-argon",
      }).data[0]?.parts
    ).toEqual([part]);
    expect(
      googleTransform.transformMessages([googleMessage], {
        provider: "google",
        modelId: "gemini-3.8-flash",
      }).data[0]?.parts
    ).not.toEqual([part]);
  });

  it.each([
    ["gemini-4-argon", "high", "HIGH"],
    ["gemini-4-carbon", "xhigh", "MEDIUM"],
    ["gemini-4-hydrogen", "xhigh", "XHIGH"],
    ["gemini-4-neon", "xhigh", "XHIGH"],
    ["gemini-3.1-pro-preview-customtools", "medium", "MEDIUM"],
    ["gemini-robotics-er-2-preview", "medium", "MEDIUM"],
    ["gemma-4-26b-a4b-it", "minimal", "MINIMAL"],
    ["gemma-4-31b-it", "high", "HIGH"],
  ] as const)("configures supported thinking levels for %s", async (model, effort, wireLevel) => {
    const fetch = mockJson({
      candidates: [{ content: { role: "model", parts: [{ text: "Done" }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
    });
    const provider = new GoogleProvider();
    await provider.initialize({ apiKey: "AIzaSyFixtureKey123" });
    await provider.complete({
      model,
      maxTokens: model === "gemini-4-neon" ? 100_000 : undefined,
      messages: [{ role: "user", content: "Hi" }],
      thinking: { enabled: true, reasoningEffort: effort },
    });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    const generation = JSON.parse(String(init.body)).generationConfig;
    expect(generation.maxOutputTokens).toBe(model === "gemini-4-neon" ? 65_536 : undefined);
    expect(generation.thinkingConfig).toMatchObject({
      thinkingLevel: wireLevel,
    });
  });
});

describe("audited model catalog", () => {
  it("migrates December Gemini aliases and uses current standard rates", () => {
    for (const [oldId, id] of [
      ["gemini-2.5-pro", "gemini-3.8-flash"],
      ["gemini-2.5-flash", "gemini-3.5-flash-lite"],
    ] as const) {
      expect(getModelReplacement("google", oldId)).toBe(id);
      expect(getModelInfo("google", oldId)).toEqual(getModelInfo("google", id));
      expect(normalizeDiscoveredModels("google", [{ name: oldId }])).toEqual([]);
    }
    expect(isRetiredModel("google", "gemini-2.5-flash-lite")).toBe(false);
    for (const model of ["gemini-4-carbon", "gemini-4-argon"])
      expect(getModelInfo("google", model)).toMatchObject({
        inputPrice: 4,
        outputPrice: 20,
        cacheReadsPrice: 0.2,
      });
  });

  it("keeps parallel tool results in one turn, before the next human message", () => {
    const history: CompletionMessage[] = [
      { role: "user", content: "Look up both" },
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "a", name: "first", input: {} },
          { type: "tool_use", id: "b", name: "second", input: {} },
        ],
      },
      { role: "user", content: [{ type: "tool_result", toolUseId: "a", content: "one" }] },
      { role: "user", content: [{ type: "tool_result", toolUseId: "b", content: "two" }] },
      { role: "user", content: "Summarize both" },
    ];
    const claude = anthropicTransform.transformMessages(history, {
      provider: "anthropic",
      enableCaching: true,
    }).data;
    expect(claude).toHaveLength(4);
    expect(claude[2]?.content).toEqual([
      { type: "tool_result", tool_use_id: "a", content: "one" },
      {
        type: "tool_result",
        tool_use_id: "b",
        content: "two",
        cache_control: { type: "ephemeral" },
      },
    ]);
    const gemini = googleTransform.transformMessages(history, { provider: "google" }).data;
    expect(gemini).toHaveLength(4);
    expect(gemini[2]?.parts).toMatchObject([
      { functionResponse: { name: "first" } },
      { functionResponse: { name: "second" } },
    ]);
    expect(history[2]?.content).toHaveLength(1);
  });
  it("keeps conversational aliases and excludes unsupported Google and OpenAI media routes", () => {
    expect(
      normalizeDiscoveredModels("openai", [
        { id: "chat-latest" },
        { id: "gpt-rosalind-research" },
        { id: "chatgpt-image-latest" },
        { id: "o3-pro" },
      ]).map(({ id, api, deprecated }) => ({ id, api, deprecated }))
    ).toEqual([
      { id: "chat-latest", api: "responses", deprecated: false },
      { id: "gpt-rosalind-research", api: "responses", deprecated: false },
      { id: "o3-pro", api: "responses", deprecated: true },
    ]);
    const records = [
      "gemini-4-hydrogen",
      "gemini-3.8-flash-tts",
      "gemini-3.1-flash-image",
      "gemini-nano-banana-2.1",
      "gemini-decision-1",
      "genie-4",
      "gemini-robotics-er-2-streaming-preview",
      "gemini-robotics-er-1.6-preview",
    ].map((id) => ({
      name: `models/${id}`,
      supportedActions: ["generateContent"],
    }));
    expect(normalizeDiscoveredModels("google", records).map((model) => model.id)).toEqual([
      "gemini-4-hydrogen",
    ]);
    expect(
      normalizeDiscoveredModels("google", [
        { name: "models/gemini-4-neon", outputTokenLimit: 1_048_576 },
        { name: "models/gemini-4-carbon", outputTokenLimit: 32_768 },
      ]).map((model) => model.maxOutputTokens)
    ).toEqual([65_536, 32_768]);
  });

  it("applies the Grok multi-agent transport restrictions even for its rolling alias", () => {
    const request = buildResponsesRequest(
      {
        model: "grok-4.20-multi-agent-latest",
        messages: [{ role: "user", content: "Compare these results" }],
        maxTokens: 8192,
        tools: [
          {
            name: "lookup",
            description: "Search",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      },
      "xai"
    );
    expect(request).not.toHaveProperty("tools");
    expect(request).not.toHaveProperty("max_output_tokens");
    expect(getModelInfo("xai", "grok-4.20-multi-agent-latest")).toMatchObject({
      api: "responses",
      supportsTools: false,
    });
  });

  it("keeps account-owned fine-tunes selectable without borrowing base-model prices or lifecycle", () => {
    const id = "ft:gpt-4.1-2025-04-14:organization:custom:id";
    const models = normalizeDiscoveredModels("openai", [
      { id },
      { id: "ft:gpt-4o-audio-preview:organization:custom:id" },
      { id: "ft:whisper-1:organization:custom:id" },
      { id: "ft:gpt-4.1-2025-04-14:organization:retired:id", lifecycle: "retired" },
    ]);
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ id, name: id, supportsTools: true, deprecated: false });
    expect(models[0]?.inputPrice).toBeUndefined();
    expect(models[0]?.outputPrice).toBeUndefined();
    expect(models[0]?.aliases).toBeUndefined();
    expect(models[0]?.contextWindow).toBe(getModelInfo("openai", "gpt-4.1").contextWindow);
  });

  it("keeps missing gateway prices unknown while accepting explicitly free models", () => {
    const [unknown, free] = normalizeDiscoveredModels("openrouter", [
      { id: "vendor/unknown", pricing: { prompt: "", completion: "  ", input_cache_read: " " } },
      { id: "vendor/free", pricing: { prompt: "0", completion: 0 } },
    ]);
    expect(unknown?.inputPrice).toBeUndefined();
    expect(unknown?.outputPrice).toBeUndefined();
    expect(unknown?.supportsPromptCache).toBe(false);
    expect(free).toMatchObject({ inputPrice: 0, outputPrice: 0 });
  });

  it("preserves OpenRouter's per-field override order and excludes clock-based discounts from context tiers", () => {
    const [model] = normalizeDiscoveredModels("openrouter", [
      {
        id: "router/tiered",
        context_length: 1_000_000,
        pricing: {
          prompt: "0.000002",
          completion: "0.000010",
          input_cache_read: "0.0000001",
          overrides: [
            { min_prompt_tokens: 400000, prompt: "0.000006", completion: "0.000020" },
            { min_prompt_tokens: 272000, prompt: "0.000004", input_cache_read: "0.0000002" },
            { min_prompt_tokens: 100000, utc_start: 0, utc_end: 400, completion: "0" },
          ],
        },
      },
    ]);
    expect(model?.tiers).toMatchObject([
      { contextWindow: 272000, inputPrice: 2, outputPrice: 10, cacheReadsPrice: 0.1 },
      { contextWindow: 400000, inputPrice: 4, outputPrice: 10, cacheReadsPrice: 0.2 },
      { contextWindow: 1000000, inputPrice: 4, outputPrice: 20, cacheReadsPrice: 0.2 },
    ]);
    const id = "openai/gpt-6.2-sol";
    expect(normalizeDiscoveredModels("openrouter", [{ id }])[0]?.tiers).toHaveLength(2);
    const [flat] = normalizeDiscoveredModels("openrouter", [
      { id, pricing: { prompt: "0", completion: "0" } },
    ]);
    expect(flat).toMatchObject({ inputPrice: 0, outputPrice: 0, supportsPromptCache: false });
    expect(flat?.tiers).toBeUndefined();
    expect(flat?.cacheReadsPrice).toBeUndefined();
    expect(flat?.cacheWritesPrice).toBeUndefined();
  });

  it("uses xAI discovery metadata and excludes sparse media generation routes", () => {
    const models = normalizeDiscoveredModels("xai", [
      {
        id: "grok-discovery-fixture",
        input_modalities: ["text", "image"],
        output_modalities: ["text"],
        prompt_text_token_price: 12500,
        completion_text_token_price: 25000,
        cached_prompt_text_token_price: 2000,
        image_price: null,
        capabilities: {
          reasoning_effort: ["low", "high"],
          default_reasoning_effort: "high",
        },
      },
      { id: "grok-imagine-image" },
      { id: "grok-imagine-video" },
      { id: "grok-2-image-1212" },
      { id: "future-image", image_price: 200000000 },
      { id: "future-video", output_modalities: ["video"] },
    ]);
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      supportsVision: true,
      supportsReasoning: true,
      reasoningEfforts: ["low", "high"],
      defaultReasoningEffort: "high",
      inputPrice: 1.25,
      outputPrice: 2.5,
      cacheReadsPrice: 0.2,
    });
  });

  it("uses the Qwen Long HTTP limit and does not advertise unsupported tools", () => {
    expect(getModelInfo("qwen", "qwen-long")).toMatchObject({
      contextWindow: 1_000_000,
      supportsTools: false,
    });
  });

  it("excludes shut-down routes without migrating still-callable deprecated models", () => {
    expect(
      normalizeDiscoveredModels("openai", [
        { id: "gpt-5.2-codex" },
        { id: "o4-mini-2025-04-16" },
        { id: "gpt-4o-2024-05-13" },
        { id: "gpt-4.1-nano-2025-04-14" },
        { id: "o1-2024-12-17" },
        { id: "o1-pro-2025-03-19" },
        { id: "gpt-4-turbo-2024-04-09" },
        { id: "gpt-3.5-turbo-0125" },
        { id: "gpt-5.3-chat-latest" },
        { id: "gpt-5.3-codex" },
        { id: "gpt-6.1-sol" },
      ]).map((model) => model.id)
    ).toEqual(["gpt-5.3-codex", "gpt-6.1-sol"]);
    expect(getModelReplacement("openai", "gpt-5.2-codex")).toBe("gpt-5.6-sol");
    expect(getModelReplacement("openai", "gpt-5.3-codex")).toBeUndefined();
    expect(getModelInfo("openai", "gpt-5.3-codex").deprecated).toBe(true);
    expect(getProviderModels("openai").some((model) => model.id === "gpt-5.3-codex")).toBe(false);
    expect(isRetiredModel("groq", "groq/compound")).toBe(true);
    expect(
      normalizeDiscoveredModels("groq", [{ id: "groq/compound" }, { id: "groq/compound-mini" }])
    ).toEqual([]);
    expect(getModelReplacement("qwen", "qwen4-max-preview")).toBe("qwen4-max");
    expect(getModelReplacement("doubao", "glm-5-1-260428")).toBe("doubao-seed-evolving");
    expect(normalizeDiscoveredModels("anthropic", [{ id: "claude-sonnet-4-5" }])).toEqual([]);
    expect(getModelInfo("anthropic", "claude-sonnet-4-5").contextWindow).toBe(200_000);
    expect(getProviderModels("zhipu").some((model) => model.id === "glm-5.4")).toBe(false);
    expect(normalizeDiscoveredModels("zhipu", [{ id: "glm-5.4" }])[0]).toMatchObject({
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      supportsVision: true,
    });
    expect(isRetiredModel("openrouter", "openai/gpt-5.2-codex")).toBe(false);
    expect(isRetiredModel("openai", "gpt-4o-2024-08-06")).toBe(false);
  });

  it("excludes gateway routes whose declared transport cannot serve interactive chat", () => {
    expect(
      normalizeDiscoveredModels("openrouter", [
        { id: "vendor/chat", endpoints: ["/api/v1/chat/completions"] },
        { id: "vendor/future-batch-name", endpoints: ["/api/v1/batches"] },
        { id: "vendor/image", endpoints: ["/api/v1/images/generations"] },
        { id: "vendor/sparse" },
      ]).map((model) => model.id)
    ).toEqual(["vendor/chat", "vendor/sparse"]);
  });

  it("retains known lifecycle and capacity through sparse discovery and honors explicit reactivation", () => {
    expect(normalizeDiscoveredModels("openai", [{ id: "gpt-5.5-pro" }])[0]).toMatchObject({
      supportsStreaming: false,
      api: "responses",
    });
    const previous = MODEL_CATALOG.get("openai");
    try {
      updateDiscoveredModels(
        "openai",
        normalizeDiscoveredModels("openai", [{ id: "gpt-6.1-sol" }])
      );
      const snapshot = normalizeDiscoveredModels("openai", [{ id: "gpt-5.5-pro-2026-04-23" }]);
      updateDiscoveredModels("openai", snapshot);
      expect(getModelInfo("openai", "gpt-5.5-pro-2026-04-23")).toMatchObject({
        supportsStreaming: false,
        api: "responses",
        contextWindow: 1050000,
      });
    } finally {
      if (previous) updateDiscoveredModels("openai", previous);
    }
    const models = normalizeDiscoveredModels("openai", [{ id: "gpt-4o" }]);
    expect(models[0]).toMatchObject({
      deprecated: true,
      contextWindow: 128000,
      supportsTools: true,
    });
    expect(
      normalizeDiscoveredModels("openai", [{ id: "gpt-4o", lifecycle: "active" }])[0]
    ).toMatchObject({ deprecated: false, contextWindow: 128000 });
    expect(
      normalizeDiscoveredModels("anthropic", [{ id: "claude-fixture", deprecated: true }])[0]
        ?.deprecated
    ).toBe(true);
    expect(
      normalizeDiscoveredModels("google", [{ name: "models/gemini-3.7-flash" }])[0]
    ).toMatchObject({ contextWindow: 1048576, supportsTools: true, supportsReasoning: true });
  });

  it("includes published text routes with their provider-specific limits", () => {
    expect(getModelReplacement("mistral", "ministral-3-14b-2512")).toBe("ministral-14b-2512");
    expect(getModelInfo("mistral", "ministral-14b-latest")).toMatchObject({
      id: "ministral-14b-2512",
      contextWindow: 256000,
    });
    expect(getModelInfo("openai", "gpt-5.5")).toMatchObject({
      api: "responses",
      contextWindow: 1050000,
    });
    expect(getModelInfo("openai", "gpt-5.4-pro")).toMatchObject({
      inputPrice: 30,
      outputPrice: 180,
      contextWindow: 1050000,
      reasoningEfforts: ["medium", "high", "xhigh"],
    });
    expect(getModelInfo("anthropic", "claude-opus-5")).toMatchObject({
      thinkingMode: "adaptive",
      maxOutputTokens: 128000,
    });
    expect(getModelInfo("doubao", "deepseek-v4-1-flash-261017")).toMatchObject({
      supportsVision: true,
      maxOutputTokens: 393216,
    });
    expect(getModelInfo("qwen", "mindlab/macaron-v1.1-coding-venti")).toMatchObject({
      contextWindow: 1_048_576,
      maxOutputTokens: 131_072,
      supportsTools: true,
      supportsVision: true,
    });
    expect(getModelInfo("qwen", "mindlab/macaron-v1.1-venti").supportsVision).toBe(false);
    expect(calculateCost("minimax", "MiniMax-M3", 512_001, 1_000)).toBeCloseTo(0.3096006);
  });

  it("marks missing discovery capacity as an internal fallback", () => {
    expect(
      normalizeDiscoveredModels("lmstudio", [{ id: "unknown-context-model", type: "llm" }])[0]
    ).toMatchObject({ contextWindowKnown: false });
    expect(
      normalizeDiscoveredModels("lmstudio", [
        { id: "known-context-model", type: "llm", max_context_length: 65536 },
      ])[0]
    ).toMatchObject({ contextWindow: 65536, contextWindowKnown: true });
  });
  it.each([
    ["anthropic", () => new AnthropicProvider()],
    ["openai", () => new OpenAIProvider()],
    ["google", () => new GoogleProvider()],
    ["groq", () => new GroqProvider()],
  ] as const)("uses refreshed %s models in both adapter listing APIs", async (provider, create) => {
    const previous = MODEL_CATALOG.get(provider);
    if (!previous) throw new Error(`Missing catalog for ${provider}`);
    const instance = create();
    try {
      const models = normalizeDiscoveredModels(provider, [
        { id: "gpt-7-fixture", context_window: 262144 },
      ]);
      updateDiscoveredModels(provider, models);
      expect(instance.listModels()).toEqual(["gpt-7-fixture"]);
      expect(await instance.listModelsAsync()).toEqual(models);
      expect(getModelInfo(provider, "gpt-7-fixture").contextWindow).toBe(262144);
    } finally {
      updateDiscoveredModels(provider, previous);
    }
  });

  it("honors authoritative discovery capabilities and excludes non-chat model routes", () => {
    const models = normalizeDiscoveredModels("groq", [
      {
        id: "openai/gpt-oss-120b",
        context_window: 131072,
        max_completion_tokens: 65536,
        capabilities: { function_calling: false, vision: false },
      },
      { id: "whisper-large-v3" },
      { id: "canopylabs/orpheus-v1-english" },
      { id: "meta-llama/llama-prompt-guard-2-22m" },
      { id: "vendor/embedding", capabilities: { completion_chat: false } },
    ]);
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      contextWindow: 131072,
      maxOutputTokens: 65536,
      supportsTools: false,
    });
  });

  it("uses provider lifecycle and reasoning metadata for newly discovered models", () => {
    const local = normalizeDiscoveredModels("lmstudio", [
      {
        key: "local-reasoner",
        type: "llm",
        capabilities: {
          reasoning: { allowed_options: ["low", "medium", "high"], default: "medium" },
        },
      },
    ]);
    expect(local[0]).toMatchObject({
      supportsReasoning: true,
      requiresThinking: true,
      reasoningEfforts: ["low", "medium", "high"],
      defaultReasoningEffort: "medium",
    });
    const discovered = normalizeDiscoveredModels("openai", [
      {
        id: "gpt-7-fixture",
        reasoning: { supported_efforts: ["low", "high"], default_effort: "high" },
      },
    ]);
    expect(discovered[0]).toMatchObject({
      supportsReasoning: true,
      reasoningEfforts: ["low", "high"],
    });
    const claude = normalizeDiscoveredModels("anthropic", [
      { id: "claude-fixture-retired", lifecycle: "retired" },
      {
        id: "claude-fixture-new",
        lifecycle: "active",
        max_input_tokens: 1000000,
        capabilities: {
          thinking: {
            supported: true,
            types: { adaptive: { supported: true }, disabled: { supported: false } },
          },
          effort: {
            supported: true,
            low: { supported: true },
            high: { supported: true },
            max: { supported: false },
          },
        },
      },
    ]);
    expect(claude).toHaveLength(1);
    expect(claude[0]).toMatchObject({
      thinkingMode: "adaptive",
      requiresThinking: true,
      reasoningEfforts: ["low", "high"],
    });
    const routed = normalizeDiscoveredModels("openrouter", [
      { id: "vendor/new:batch", architecture: { output_modalities: ["text"] } },
      {
        id: "vendor/new",
        supported_parameters: ["tools", "reasoning_effort"],
        reasoning: {
          mandatory: true,
          supported_efforts: ["low", "max", "not-a-wire-effort"],
          default_effort: "max",
        },
        pricing: { prompt: "0.0000001", input_cache_read: "0.00000005" },
      },
    ]);
    expect(routed).toHaveLength(1);
    expect(routed[0]).toMatchObject({
      supportsReasoning: true,
      supportsSampling: false,
      requiresThinking: true,
      reasoningEfforts: ["low", "max"],
      defaultReasoningEffort: "max",
      inputPrice: 0.1,
      cacheReadsPrice: 0.05,
    });
  });

  it("keeps defaults valid, model IDs unique per provider, and retired IDs out of picker lists", () => {
    for (const [provider, models] of MODEL_CATALOG) {
      expect(new Set(models.map((model) => model.id)).size).toBe(models.length);
      for (const model of models) expect(modelInfoSchema.safeParse(model).success).toBe(true);
      if (!["ollama", "lmstudio"].includes(provider))
        expect(
          getProviderModels(provider).some((model) => model.id === DEFAULT_MODEL_IDS[provider])
        ).toBe(true);
    }
    expect(getProviderModels("anthropic").map((model) => model.id)).toContain("claude-opus-4-7");
    expect(getProviderModels("anthropic").map((model) => model.id)).not.toContain(
      "claude-3-5-sonnet-20241022"
    );
    expect(getProviderModels("deepseek").map((model) => model.id)).not.toContain("deepseek-v4");
    expect(getModelInfo("openai", "gpt-6").name).toBe("Unknown Model");
  });

  it("discovers fresh text models without fabricated pricing and replaces one provider atomically", () => {
    const previous = MODEL_CATALOG.get("openrouter");
    try {
      const models = normalizeDiscoveredModels("openrouter", [
        {
          id: "vendor/new-model",
          name: "New",
          context_length: 200_000,
          supported_parameters: ["tools", "reasoning"],
          architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
        },
        { id: "vendor/image", architecture: { output_modalities: ["image"] } },
        { id: "vendor/retired", active: false },
      ]);
      updateDiscoveredModels("openrouter", models);
      expect(getProviderModels("openrouter")).toHaveLength(1);
      expect(models[0]).toMatchObject({
        id: "vendor/new-model",
        supportsTools: true,
        supportsVision: true,
      });
      expect(calculateCost("openrouter", "vendor/new-model", 100, 100)).toBeUndefined();
      updateDiscoveredModels("openrouter", []);
      expect(getProviderModels("openrouter")).toHaveLength(0);
      expect(() => updateDiscoveredModels("openai", [])).toThrow("No chat models");
    } finally {
      if (previous) updateDiscoveredModels("openrouter", previous);
    }
  });
});
