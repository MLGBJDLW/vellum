// ============================================
// LLM Thinking Capability Tests
// ============================================

import type {
  CompletionParams,
  LLMProvider,
  ProviderRegistry,
  StreamEvent,
} from "@vellum/provider";
import { describe, expect, it } from "vitest";
import { LLM } from "../llm.js";
import { createUserMessage, SessionParts, toModelMessages } from "../message.js";

type CapturedParams = {
  thinking?: {
    enabled?: boolean;
    reasoningEffort?: string;
  };
  extraBody?: Record<string, unknown>;
};

function createMockProvider(onParams: (params: CompletionParams) => void): LLMProvider {
  return {
    async initialize() {
      return;
    },
    isInitialized() {
      return true;
    },
    async complete() {
      throw new Error("Not implemented");
    },
    async *stream(params: CompletionParams): AsyncIterable<StreamEvent> {
      onParams(params);
      yield { type: "done", stopReason: "end_turn" };
    },
    async countTokens() {
      return 0;
    },
    async listModels() {
      return [];
    },
    async validateCredential() {
      return { valid: true };
    },
  };
}

describe("LLM.stream thinking gating", () => {
  it("preserves attached PDFs and images when replaying a conversation on different models", async () => {
    const messages = toModelMessages([
      createUserMessage([
        SessionParts.file("data:application/pdf;base64,JVBERg==", "report.pdf", "application/pdf"),
        SessionParts.file("data:image/png;base64,cG5n", "chart.png"),
      ]),
    ]);
    const requests: CompletionParams[] = [];
    const provider = createMockProvider((params) => requests.push(params));
    LLM.initialize({ get: async () => provider } as unknown as ProviderRegistry);
    for (const [providerType, model] of [
      ["anthropic", "claude-sonnet-5-5"],
      ["deepseek", "deepseek-v4-pro"],
    ] as const) {
      for await (const _ of LLM.stream({ providerType, model, messages })) {
        /* consume stream */
      }
    }
    expect(requests[0]?.messages[0]?.content).toMatchObject([
      { type: "document", filename: "report.pdf" },
      { type: "image", mimeType: "image/png" },
    ]);
    expect(requests[1]?.messages[0]?.content).toMatchObject([
      { type: "text", text: expect.stringContaining("report.pdf") },
      { type: "text", text: expect.stringContaining("Image omitted") },
    ]);
    expect(messages[0]?.content).toEqual(requests[0]?.messages[0]?.content);
  });
  it.each([undefined, "none"] as const)(
    "preserves the user's opt-out on a toggle-only model (effort=%s)",
    async (reasoningEffort) => {
      let captured: CompletionParams | undefined;
      const provider = createMockProvider((params) => {
        captured = params;
      });
      LLM.initialize({ get: async () => provider } as unknown as ProviderRegistry);
      for await (const _ of LLM.stream({
        providerType: "minimax",
        model: "MiniMax-M3",
        messages: [{ role: "user", content: "Hello" }],
        thinking: { enabled: true, reasoningEffort },
      })) {
        /* consume */
      }
      expect(captured?.thinking?.enabled).toBe(true);
      expect(captured?.thinking?.reasoningEffort).toBe(reasoningEffort);
    }
  );

  it("should disable thinking for models without reasoning support", async () => {
    let captured: CapturedParams | null = null;
    const provider = createMockProvider((params) => {
      captured = params as CapturedParams;
    });

    const registry = {
      async get() {
        return provider;
      },
    } as unknown as ProviderRegistry;

    LLM.initialize(registry);

    const stream = LLM.stream({
      providerType: "openai",
      model: "gpt-4o",
      messages: [{ role: "user", content: "Hello" }],
      thinking: { enabled: true, budgetTokens: 1000, reasoningEffort: "high" },
    });

    for await (const _ of stream) {
      // consume stream
    }

    expect((captured as { thinking?: unknown } | null)?.thinking).toBeUndefined();
  });

  it("should pass reasoning effort for supported models", async () => {
    let captured: CapturedParams | null = null;
    const provider = createMockProvider((params) => {
      captured = params as CapturedParams;
    });

    const registry = {
      async get() {
        return provider;
      },
    } as unknown as ProviderRegistry;

    LLM.initialize(registry);

    const stream = LLM.stream({
      providerType: "openai",
      model: "o3",
      messages: [{ role: "user", content: "Hi" }],
      thinking: { enabled: true, reasoningEffort: "high" },
      extraBody: { trace_id: "abc" },
    });

    for await (const _ of stream) {
      // consume stream
    }

    const thinking = (
      captured as { thinking?: { enabled?: boolean; reasoningEffort?: string } } | null
    )?.thinking;
    expect(thinking?.enabled).toBe(true);
    expect(thinking?.reasoningEffort).toBe("high");
    expect((captured as CapturedParams | null)?.extraBody).toEqual({ trace_id: "abc" });
  });

  it("should omit reasoning effort when model does not declare supported efforts", async () => {
    let captured: CapturedParams | null = null;
    const provider = createMockProvider((params) => {
      captured = params as CapturedParams;
    });

    const registry = {
      async get() {
        return provider;
      },
    } as unknown as ProviderRegistry;

    LLM.initialize(registry);

    const stream = LLM.stream({
      providerType: "qwen",
      model: "qwen-plus",
      messages: [{ role: "user", content: "Hi" }],
      thinking: { enabled: true, reasoningEffort: "high" },
    });

    for await (const _ of stream) {
      // consume stream
    }

    const thinking = (
      captured as { thinking?: { enabled?: boolean; reasoningEffort?: string } } | null
    )?.thinking;
    expect(thinking?.enabled).toBe(true);
    expect(thinking?.reasoningEffort).toBeUndefined();
  });

  it.each(["gpt-6.1-sol", "account-owned-chat"])(
    "forwards cancellation and an explicit output budget for %s",
    async (model) => {
      let captured: CompletionParams | undefined;
      const provider = createMockProvider((params) => {
        captured = params;
      });
      LLM.initialize({ get: async () => provider } as unknown as ProviderRegistry);
      const controller = new AbortController();
      for await (const _ of LLM.stream({
        providerType: "openai",
        model,
        messages: [{ role: "user", content: "Continue" }],
        maxTokens: 100_000,
        abortSignal: controller.signal,
      })) {
        expect(captured?.abortSignal?.aborted).toBe(false);
        controller.abort("user cancellation");
        expect(captured?.abortSignal?.reason).toBe("user cancellation");
        break;
      }
      expect(captured?.maxTokens).toBe(100_000);
    }
  );

  it("preserves tool and output limits for a manually selected historical vision model", async () => {
    let captured: CompletionParams | undefined;
    const provider = createMockProvider((params) => {
      captured = params;
    });
    LLM.initialize({ get: async () => provider } as unknown as ProviderRegistry);
    for await (const _ of LLM.stream({
      providerType: "yi",
      model: "yi-vision",
      messages: [{ role: "user", content: "Hello" }],
      tools: [{ name: "read_file", description: "Read", inputSchema: {} }],
    })) {
      /* consume */
    }
    expect(captured?.tools).toBeUndefined();
    expect(captured?.maxTokens).toBe(4096);
  });
});
