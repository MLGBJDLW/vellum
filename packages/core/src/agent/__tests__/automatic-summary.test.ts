import { expect, it, vi } from "vitest";
import {
  createAssistantMessage,
  createUserMessage,
  LLM,
  SessionParts,
} from "../../session/index.js";
import { AgentLoop } from "../loop.js";
import { MODE_CONFIGS } from "../modes.js";

it("uses the selected provider and the same budget for an automatic summary and the main answer", async () => {
  const stream = vi.spyOn(LLM, "stream").mockImplementation(async function* (req) {
    const summarizing = req.system?.includes("structured summary") === true;
    yield {
      type: "text",
      content: summarizing ? "Earlier work established file locations." : "Ready.",
    };
    yield { type: "usage", inputTokens: summarizing ? 3200 : 400, outputTokens: 4 };
    yield { type: "done", stopReason: "end_turn" };
  });
  const sessionBudget = { beforeRequest: vi.fn(async () => undefined), recordUsage: vi.fn() };
  const loop = new AgentLoop({
    sessionId: "summary-test",
    mode: MODE_CONFIGS.code,
    cwd: process.cwd(),
    providerType: "deepseek",
    model: "fixture",
    sessionBudget,
    enableEvidencePack: false,
    contextManagement: {
      enabled: true,
      configOverrides: {
        contextWindow: 32_000,
        recentCount: 2,
        thresholds: { warning: 0.5, critical: 0.6, overflow: 0.99 },
      },
    },
  });
  try {
    loop.addMessage(createUserMessage([SessionParts.text("Keep this exact instruction.")]));
    for (let i = 0; i < 12; i++)
      loop.addMessage(createAssistantMessage([SessionParts.text(`Prior work ${i}: `.repeat(700))]));
    await loop.run();
    expect(stream).toHaveBeenCalledTimes(2);
    const [summary, answer] = stream.mock.calls;
    expect(summary?.[0]).toMatchObject({
      providerType: "deepseek",
      model: "fixture",
      sessionId: "summary-test",
    });
    expect(JSON.stringify(summary?.[0].messages)).not.toContain("Keep this exact instruction.");
    expect(JSON.stringify(answer?.[0].messages)).toContain("Keep this exact instruction.");
    expect(JSON.stringify(answer?.[0].messages)).toContain(
      "Earlier work established file locations."
    );
    expect(sessionBudget.beforeRequest).toHaveBeenCalledTimes(2);
    expect(sessionBudget.recordUsage).toHaveBeenCalledTimes(2);
    expect(
      loop.getMessages().filter((msg) => msg.metadata.extra?._contextArchived).length
    ).toBeGreaterThan(0);
  } finally {
    stream.mockRestore();
  }
});
