import type { Readable } from "node:stream";
import {
  AgentLoop,
  type ApprovalPolicy,
  BUILTIN_CODING_MODES,
  createDefaultPermissionChecker,
  createModeManager,
  createToolRegistry,
  LLM,
  PathTrustManager,
  TerminationReason,
  TrustPresetManager,
} from "@vellum/core";
import { createOAuthCredentialAdapter, type McpConnection, type McpHub } from "@vellum/mcp";
import { createId } from "@vellum/shared";
import { createCliMcpHub } from "../mcp-runtime.js";
import { WorkspaceRuntime } from "../workspace-runtime.js";
import { getSavedApprovalPolicy } from "./permissions.js";
import { getEffectiveThinkingConfig } from "./think.js";

export interface RunOptions {
  model: string;
  provider: string;
  approval?: ApprovalPolicy;
  allowMcpTool?: string[];
  json?: boolean;
  outputFormat?: "text" | "json" | "stream-json";
  input?: Readable;
  toolMode?: "traditional" | "code";
  timeout?: number;
  delegation?: { targetAgent?: string; context?: string; resumeId?: string };
}

export async function handleRun(prompt: string, options: RunOptions): Promise<void> {
  const format = options.json ? "json" : (options.outputFormat ?? "text");
  const output: string[] = [];

  let agentLoop: AgentLoop | undefined;
  let cleanup: (() => Promise<void>) | undefined;
  let mcp: McpHub | undefined;
  let stopped: string | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let readingInput = false;
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  let toolCalls = 0;
  const shutdown = new AbortController();
  const onInterrupt = () => {
    shutdown.abort();
    stopped = "Interrupted; subagent progress is available with vellum resume.";
    if (readingInput) options.input?.destroy(new Error("Input interrupted"));
    agentLoop?.cancel("CLI interrupted");
  };
  process.once("SIGINT", onInterrupt);
  process.once("SIGTERM", onInterrupt);

  try {
    if (options.timeout !== undefined) {
      deadline = setTimeout(onInterrupt, options.timeout);
      deadline.unref();
    }
    if (options.input) {
      readingInput = true;
      options.input.setEncoding("utf8");
      const chunks: string[] = [];
      for await (const chunk of options.input) chunks.push(String(chunk));
      readingInput = false;
      const piped = chunks.join("");
      if (piped) prompt = prompt ? `${prompt}\n\n${piped}` : piped;
    }
    if (!prompt.trim()) throw new Error("Provide a prompt or pipe input to vellum run.");
    const { createCredentialManager } = await import("./auth.js");
    const credentialManager = await createCredentialManager();

    const { ProviderRegistry } = await import("@vellum/provider");
    const providerRegistry = new ProviderRegistry({ credentialManager });
    LLM.initialize(providerRegistry);

    const modeConfig = BUILTIN_CODING_MODES.orch;

    // Non-interactive commands must not fall back to the executor's allow-all
    // mode. The default checker denies requests that require an absent UI.
    const grants = new Map<string, McpConnection>();
    const permissionChecker = createDefaultPermissionChecker({
      askHandler: async (info, context) => {
        const tool = info.metadata?.toolName;
        const connection = typeof tool === "string" ? grants.get(tool) : undefined;
        if (
          connection &&
          !shutdown.signal.aborted &&
          !context.signal.aborted &&
          mcp?.getConnection(connection.server.name) === connection
        )
          return "once";
        return "reject";
      },
      trustManager: new TrustPresetManager({
        workspacePath: process.cwd(),
        isWorkspaceTrusted: (path) => PathTrustManager.getInstance().isTrusted(path),
        approvalPolicy: options.approval ?? getSavedApprovalPolicy(),
      }),
    });
    const runtime = new WorkspaceRuntime({
      getMode: () => "orch",
      getRole: () => "orchestrator",
      getPermissionChecker: () => permissionChecker,
    });
    const workspace = await runtime.prepare(process.cwd(), { allowLspFailure: true });
    // This single-shot command owns its prepared services without publishing global UI state.
    cleanup = workspace.dispose;
    if (!stopped && process.env.VELLUM_TEST_DISABLE_MCP !== "1") {
      mcp = createCliMcpHub(process.cwd(), {
        toolRegistry: createToolRegistry(),
        signal: shutdown.signal,
        toolExecutor: workspace.toolExecutor,
        credentialManager: createOAuthCredentialAdapter(credentialManager),
      });
      if (mcp) {
        try {
          await mcp.initialize();
        } catch (error) {
          console.error(
            "[MCP] Initialization failed:",
            error instanceof Error ? error.message : String(error)
          );
          await mcp.dispose();
          mcp = undefined;
        }
      }
    }

    for (const allow of options.allowMcpTool ?? []) {
      const parts = allow.split("/");
      const [serverName, tool] = parts;
      const connection = serverName && mcp?.getConnection(serverName);
      if (
        parts.length !== 2 ||
        !tool ||
        !connection ||
        connection.server.statusInfo.status !== "connected" ||
        !connection.server.tools?.some((candidate) => candidate.name === tool)
      )
        throw new Error(
          `MCP tool unavailable: ${allow}. Use a connected server/tool name and trust the workspace for local servers.`
        );
      // Pin each grant to the connection approved at startup. A replacement server
      // with the same display name must be approved in a new invocation.
      grants.set(`mcp:${connection.server.uid}/${tool}`, connection);
    }

    agentLoop = new AgentLoop({
      parallelToolExecution: "reads",
      sessionId: createId(),
      mode: modeConfig,
      modeManager: createModeManager({ initialMode: "orch" }),
      toolMode: options.toolMode,
      providerType: options.provider,
      model: options.model,
      cwd: process.cwd(),
      projectRoot: workspace.projectRoot,
      interactive: false,
      permissionChecker,
      orchestrator: workspace.orchestrator,
      promptBuilder: workspace.promptBuilder,
      getThinkingConfig: getEffectiveThinkingConfig,
      tools: workspace.tools,
      includeMcpTools: true,
      toolExecutor: workspace.toolExecutor,
      enableAgentsIntegration: true,
      enableSkillsIntegration: true,
      contextManagement: { enabled: true },
    });

    if (format === "stream-json") {
      agentLoop.on("usage", (sample) => {
        usage.inputTokens += sample.inputTokens;
        usage.outputTokens += sample.outputTokens;
        usage.cacheReadTokens += sample.cacheReadTokens ?? 0;
        usage.cacheWriteTokens += sample.cacheWriteTokens ?? 0;
      });
      agentLoop.on("toolStart", () => {
        toolCalls++;
      });
    }

    // Listen for assistant text output
    agentLoop.on("modelFallback", (provider, model) => {
      console.error(`Provider unavailable. Continuing with ${provider}/${model}.`);
    });

    agentLoop.on("text", (text: string) => {
      if (format === "stream-json")
        process.stdout.write(`${JSON.stringify({ type: "text", text })}\n`);
      else if (format === "json") output.push(text);
      else process.stdout.write(text);
    });

    agentLoop.on("terminated", (reason) => {
      if (reason !== TerminationReason.NATURAL_STOP && reason !== TerminationReason.TEXT_ONLY)
        stopped = reason;
    });
    agentLoop.on("error", (error) => {
      stopped = error.message;
    });

    if (stopped) {
      agentLoop.cancel("CLI interrupted during initialization");
      throw new Error(stopped);
    }

    if (options.delegation) {
      const delegationId = options.delegation.resumeId ?? `delegate_${createId()}`;
      console.error(`Task ID: ${delegationId}`);
      agentLoop.on("subagentText", (id, agent, text) => {
        if (format === "stream-json")
          process.stdout.write(`${JSON.stringify({ type: "text", id, agent, text })}\n`);
        else if (format === "text") process.stdout.write(text);
      });
      const receipt = await agentLoop.executeDelegation({
        type: "delegate_agent",
        task: prompt,
        delegationId,
        ...options.delegation,
      });
      if (!receipt) throw new Error("The worker did not return a delegation receipt.");
      if (format === "text") console.log(`\n${receipt}`);
      else if (format === "json") output.push(receipt);
      else
        process.stdout.write(
          `${JSON.stringify({ type: "delegation", id: delegationId, receipt })}\n`
        );
      let succeeded = false;
      try {
        succeeded = JSON.parse(receipt).status === "success";
      } catch {
        // Plain-text failures from the parent are never successful executions.
      }
      if (!succeeded) stopped ??= "Delegated task did not complete successfully.";
      if (stopped) {
        console.error(`Resume saved work with: vellum resume ${delegationId}`);
        process.exitCode = 1;
      }
      return;
    }

    // Add user message and run
    agentLoop.addMessage({
      id: createId(),
      role: "user",
      parts: [{ type: "text", text: prompt }],
      metadata: { createdAt: Date.now() },
    });

    await agentLoop.run();

    if (stopped) {
      console.error(`\n[Agent stopped: ${stopped}]`);
      process.exitCode = 1;
    } else if (format === "text") {
      process.stdout.write("\n");
    }
  } catch (error) {
    stopped = error instanceof Error ? error.message : String(error);
    console.error("[CLI] Failed to run agent:", stopped);
    process.exitCode = 1;
  } finally {
    // Closing the loop emits a cancellation event even after normal completion.
    const failure = stopped;
    const turns = agentLoop?.getIterationCount() ?? 0;
    if (deadline) clearTimeout(deadline);
    process.removeListener("SIGINT", onInterrupt);
    process.removeListener("SIGTERM", onInterrupt);
    await agentLoop?.cancel("CLI session closed", { closeSession: true });
    shutdown.abort();
    await mcp?.dispose();
    agentLoop?.removeAllListeners();
    await cleanup?.();
    if (format !== "text") {
      const result = {
        ...(format === "stream-json"
          ? { type: "result", turns, toolCalls, tokenUsage: usage }
          : { text: output.join("") }),
        success: !failure,
        ...(failure && { error: failure }),
      };
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
  }
}
