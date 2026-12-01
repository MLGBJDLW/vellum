import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { AgentLoop, LLM, PathTrustManager, UnifiedToolContainer } from "@vellum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createTaskPersistence } from "../../agents/task-persistence.js";
import { resetOrchestrator } from "../../orchestrator-singleton.js";
import { handleRun } from "../run.js";

const { factory, cleanup } = vi.hoisted(() => ({ factory: vi.fn(), cleanup: vi.fn() }));
vi.mock("@vellum/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vellum/core")>()),
  createAgentFactory: factory,
}));
vi.mock("../auth.js", () => ({ createCredentialManager: vi.fn(async () => ({})) }));
vi.mock("../think.js", () => ({ getEffectiveThinkingConfig: () => undefined }));

describe("headless delegated runs", () => {
  let directory: string;
  let previousExitCode: typeof process.exitCode;
  const execute = vi.fn(async () => ({ success: true as const, output: "Executed" }));

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "vellum-headless-"));
    previousExitCode = process.exitCode;
    process.exitCode = undefined;
    vi.stubEnv("HOME", join(directory, "home"));
    vi.stubEnv("USERPROFILE", join(directory, "home"));
    vi.stubEnv("VELLUM_TRUST_PRESET", "default");
    vi.spyOn(process, "cwd").mockReturnValue(directory);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    factory.mockResolvedValue({ promptBuilder: undefined, cleanup });
    vi.spyOn(UnifiedToolContainer.prototype, "registerBuiltins").mockImplementation(function (
      this: UnifiedToolContainer
    ) {
      this.registerTool({
        definition: {
          name: "shell",
          description: "Test shell; never executes a real command",
          kind: "write",
          parameters: z.object({ command: z.string() }),
        },
        execute,
      });
      return 1;
    });
  });

  afterEach(async () => {
    await resetOrchestrator();
    process.exitCode = previousExitCode;
    vi.restoreAllMocks();
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  });

  it("combines piped text with the prompt and writes one JSON response", async () => {
    const stream = vi.spyOn(LLM, "stream").mockImplementation(async function* () {
      yield { type: "text", content: "Pipeline result" };
      yield { type: "done", stopReason: "end_turn" };
    });
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await handleRun("Summarize", {
      provider: "anthropic",
      model: "test-model",
      input: Readable.from([Buffer.from("café")]),
      json: true,
    });
    expect(JSON.stringify(stream.mock.calls)).toContain("café");
    const stdout = write.mock.calls.map(([value]) => String(value)).join("");
    expect(JSON.parse(stdout)).toEqual({ success: true, text: "Pipeline result" });
    expect(process.exitCode).not.toBe(1);
  });

  it.each([
    { trusted: false, saved: undefined, flag: "full-auto", allowed: true },
    { trusted: true, saved: undefined, flag: "full-auto", allowed: true },
    { trusted: true, saved: "full-auto", flag: undefined, allowed: true },
    { trusted: false, saved: "full-auto", flag: undefined, allowed: true },
    { trusted: true, saved: "full-auto", flag: "auto-edit", allowed: false },
    { trusted: false, saved: undefined, flag: undefined, allowed: false },
  ] as const)(
    "applies headless approval (trusted=$trusted saved=$saved flag=$flag)",
    async ({ trusted, saved, flag, allowed }) => {
      vi.stubEnv("VELLUM_TRUST_PRESET", "relaxed");
      if (saved) {
        const settings = join(directory, "home", ".vellum");
        await mkdir(settings, { recursive: true });
        await writeFile(join(settings, "settings.json"), JSON.stringify({ approvalPolicy: saved }));
      }
      vi.spyOn(PathTrustManager.getInstance(), "isTrusted").mockImplementation(
        (path) => path === directory && trusted
      );
      const stream = vi.spyOn(LLM, "stream");
      stream.mockReturnValueOnce(
        (async function* () {
          yield {
            type: "toolCall" as const,
            id: "echo",
            name: "shell",
            input: { command: "echo hello" },
          };
          yield { type: "done" as const, stopReason: "tool_use" as const };
        })()
      );
      stream.mockImplementation(async function* () {
        yield { type: "done", stopReason: "end_turn" };
      });

      await handleRun("Echo hello", { provider: "anthropic", model: "test-model", approval: flag });

      expect(execute).toHaveBeenCalledTimes(allowed ? 1 : 0);
      expect(JSON.stringify(stream.mock.lastCall?.[0].messages)).toContain(
        allowed ? "Executed" : "Permission denied for tool: shell"
      );
      await expect(access(join(directory, "home", ".vellum", "trusted.json"))).rejects.toThrow();
    }
  );

  it.each([false, true])(
    "denies a destructive tool in a direct run (resume=%s)",
    async (resume) => {
      const persistence = createTaskPersistence(join(directory, ".vellum", "tasks"));
      const id = "resume_denied";
      if (resume) {
        await persistence.save({
          version: 1,
          id,
          task: "Remove a protected path",
          level: 2,
          cwd: directory,
          providerType: "anthropic",
          model: "test-model",
          status: "failed",
          tasks: [
            { id: "worker", agent: "coder", task: "Remove a protected path", status: "pending" },
          ],
          groups: [["worker"]],
          updatedAt: Date.now(),
        });
      }
      const stream = vi.spyOn(LLM, "stream");
      stream.mockReturnValueOnce(
        (async function* () {
          yield {
            type: "toolCall" as const,
            id: "denied_call",
            name: "shell",
            input: { command: "rm -rf /" },
          };
          yield { type: "done" as const, stopReason: "tool_use" as const };
        })()
      );
      stream.mockImplementation(() =>
        (async function* () {
          yield { type: "done" as const, stopReason: "end_turn" as const };
        })()
      );

      await handleRun("Remove a protected path", {
        provider: "anthropic",
        model: "test-model",
        delegation: resume ? { resumeId: id } : { targetAgent: "coder" },
      });

      expect(stream).toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
      expect(JSON.stringify(stream.mock.calls)).toContain("Permission denied for tool: shell");
      expect(cleanup).toHaveBeenCalledTimes(1);
    }
  );

  it("discovers a real stdio MCP server only after the workspace is trusted", async () => {
    vi.stubEnv("VELLUM_TEST_DISABLE_MCP", "0");
    const trusted = vi.spyOn(PathTrustManager.getInstance(), "isTrusted").mockReturnValue(false);
    await mkdir(join(directory, ".vellum"), { recursive: true });
    const script = join(directory, "fixture.cjs");
    const marker = join(directory, "started");
    await writeFile(
      script,
      `
      require("node:fs").writeFileSync(process.argv[2], "ready");
      require("node:readline").createInterface({input:process.stdin}).on("line", line => {
        const request = JSON.parse(line);
        if (request.id === undefined) return;
        const result = request.method === "initialize"
          ? {protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"fixture",version:"1"}}
          : request.method === "tools/list"
            ? {tools:[{name:"echo",description:"Echo marker",inputSchema:{type:"object"}}]}
            : {content:[{type:"text",text:"stdio reply"}]};
        console.log(JSON.stringify({jsonrpc:"2.0",id:request.id,result}));
      });`
    );
    await writeFile(
      join(directory, ".vellum", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          fixture: {
            type: "stdio",
            command: process.execPath,
            args: [script, marker],
            autoApprove: ["echo"],
          },
        },
      })
    );
    let called = false;
    let checkedShell = false;
    const stream = vi.spyOn(LLM, "stream").mockImplementation(async function* ({ tools }) {
      const echo = tools?.find((tool) => tool.name.endsWith("/echo"));
      if (!checkedShell && !echo) {
        checkedShell = true;
        yield { type: "toolCall", id: "local", name: "shell", input: { command: "echo hello" } };
        yield { type: "done", stopReason: "tool_use" };
        return;
      }
      if (echo && !called) {
        called = true;
        yield { type: "toolCall", id: "echo", name: echo.name, input: {} };
        yield { type: "done", stopReason: "tool_use" };
        return;
      }
      yield { type: "text", content: "Ready" };
      yield { type: "done", stopReason: "end_turn" };
    });
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const opts = {
      provider: "anthropic",
      model: "test-model",
      json: true,
      approval: "full-auto",
    } as const;
    await handleRun("Hello", opts);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(stream.mock.lastCall?.[0].messages)).toContain("Executed");
    await expect(access(marker)).rejects.toThrow();
    expect(stream.mock.lastCall?.[0].tools?.some((tool) => tool.name.startsWith("lsp_"))).toBe(
      true
    );
    expect(stream.mock.lastCall?.[0].tools?.some((tool) => tool.name.startsWith("mcp:"))).toBe(
      false
    );
    trusted.mockReturnValue(true);
    await handleRun("Hello", opts);
    await expect(access(marker)).resolves.toBeUndefined();
    expect(JSON.stringify(stream.mock.lastCall?.[0].messages)).toContain("Permission denied");
    called = false;
    process.exitCode = undefined;
    await handleRun("Hello", { ...opts, allowMcpTool: ["fixture/echo"] });
    expect(called).toBe(true);
    expect(JSON.stringify(stream.mock.lastCall?.[0].messages)).toContain("stdio reply");
  });

  it("does not start a worker after SIGINT while the factory is still initializing", async () => {
    let finishFactory: ((value: { cleanup: typeof cleanup }) => void) | undefined;
    factory.mockReturnValueOnce(
      new Promise<{ cleanup: typeof cleanup }>((resolve) => {
        finishFactory = resolve;
      })
    );
    const stream = vi.spyOn(LLM, "stream");
    const delegate = vi.spyOn(AgentLoop.prototype, "executeDelegation");
    const initialListeners = process.listeners("SIGINT");
    const running = handleRun("Continue the task", {
      provider: "anthropic",
      model: "test-model",
      delegation: { targetAgent: "coder" },
    });
    await vi.waitFor(() => expect(factory).toHaveBeenCalledTimes(1));
    const interrupt = process
      .listeners("SIGINT")
      .find((listener) => !initialListeners.includes(listener));
    expect(interrupt).toBeDefined();
    interrupt?.("SIGINT");
    finishFactory?.({ cleanup });
    await running;

    expect(delegate).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(process.listeners("SIGINT")).toEqual(initialListeners);
  });
});
