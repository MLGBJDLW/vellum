import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { emptyTokenUsage } from "./pricing.js";
import { EvalRunner } from "./runner.js";

it("grades actual agent output and fails trials when no agent ran", async () => {
  const tasksDir = await mkdtemp(join(tmpdir(), "vellum-eval-test-"));
  try {
    await writeFile(
      join(tasksDir, "task.json"),
      JSON.stringify({
        id: "answer",
        name: "Output check",
        category: "search:explain",
        difficulty: "easy",
        description: "",
        prompt: "Answer with OK.",
        files: [{ path: "ready.txt", content: "ready" }],
        expected: {
          files: [{ path: "ready.txt", match: "exact", content: "ready" }],
          stdout: ["OK"],
        },
      })
    );
    const missing = await new EvalRunner({ tasksDir }).runTask("answer", { runs: 1 });
    expect(missing.pass).toBe(false);
    expect(missing.errors.join(" ")).toContain("No agent executor");
    let success = true;
    const runner = new EvalRunner({
      tasksDir,
      agentExecutor: {
        execute: async () => ({
          success,
          stdout: "Answer: OK",
          turns: 1,
          toolCalls: 0,
          tokenUsage: emptyTokenUsage(),
          errors: [],
          durationMs: 1,
        }),
      },
    });
    expect((await runner.runTask("answer", { runs: 1 })).pass).toBe(true);
    success = false;
    expect((await runner.runTask("answer", { runs: 1 })).pass).toBe(false);
  } finally {
    await rm(tasksDir, { recursive: true, force: true });
  }
});
