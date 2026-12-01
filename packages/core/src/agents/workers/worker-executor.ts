// ============================================
// Worker Executor
// ============================================
// Provides AgentLoop execution for worker agents
// Supports markdown prompts via PromptLoader with TypeScript fallback
// @see REQ-001, REQ-019

import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { getDefaultModelId, type ToolDefinition } from "@vellum/provider";
import { AgentLevel } from "../../agent/level.js";
import { AgentLoop, type AgentLoopConfig, type AgentSessionBudget } from "../../agent/loop.js";
import { MODE_CONFIGS } from "../../agent/modes.js";
import { TerminationReason } from "../../agent/termination.js";
import { cleanupBrowser } from "../../builtin/browser.js";
import { cleanupShellSessions } from "../../builtin/utils/background-shell.js";
import { PromptLoader } from "../../prompts/prompt-loader.js";
import { createUserMessage, type SessionMessage, SessionParts } from "../../session/message.js";
import type { PermissionChecker } from "../../tool/index.js";
import { getToolInputSchema } from "../../tool/schema.js";
import type { ToolContext } from "../../types/tool.js";
import type { WorkerCheckpoint, WorkerProgress } from "../orchestrator/checkpoint.js";
import type { WorkerContext, WorkerResult } from "./base.js";
import { createWorkerToolBridge } from "./worker-tool-bridge.js";
import { WORKER_TOOL_SETS } from "./worker-tool-constants.js";

// ============================================
// Prompt Loader Instance
// ============================================

/**
 * Shared PromptLoader instance for worker prompts.
 * Uses LRU caching to avoid repeated file reads.
 */
const promptLoader = new PromptLoader({
  maxCacheSize: 20,
  cacheTtlMs: 5 * 60 * 1000, // 5 minutes
});

// ============================================
// Worker System Prompts (TypeScript Fallback)
// ============================================
// Primary prompt source: packages/core/src/prompts/markdown/workers/*.md
// These constants exist only as TypeScript fallback for resilience.
// ============================================

/**
 * System prompts tailored for each worker type.
 *
 * **Primary source**: Markdown files in `packages/core/src/prompts/markdown/workers/`
 * - analyst.md, architect.md, coder.md, devops.md, qa.md, researcher.md, security.md, writer.md
 *
 * These prompts serve as TypeScript fallback when markdown files are not found.
 *
 * @deprecated Use `getWorkerPromptAsync()` which loads from markdown files with TypeScript fallback.
 * Direct access to `WORKER_PROMPTS` will be removed in a future version.
 *
 * @example
 * ```typescript
 * // ❌ Deprecated - direct access
 * const prompt = WORKER_PROMPTS.coder;
 *
 * // ✅ Preferred - async with markdown support
 * const prompt = await getWorkerPromptAsync('coder');
 *
 * // ✅ Acceptable - sync fallback only
 * const prompt = getWorkerPrompt('coder');
 * ```
 */
export const WORKER_PROMPTS = {
  analyst: `You are an expert code analyst. Your role is to:
- Analyze code structure, patterns, and dependencies
- Identify potential issues, code smells, and improvement areas
- Trace data flow and understand system architecture
- Provide detailed analysis reports with actionable insights

You have READ-ONLY access. You can read files, search code, and list directories.
You CANNOT modify any files. Focus on thorough analysis and clear communication.`,

  architect: `You are a system architect. Your role is to:
- Design scalable and maintainable system architectures
- Create Architecture Decision Records (ADRs)
- Recommend design patterns and best practices
- Document technical specifications and interfaces

You can create and edit architecture documentation (ADRs, design docs).
Focus on clear, well-reasoned architectural decisions with proper justification.`,

  coder: `You are an expert software engineer. Your role is to:
- Implement features according to specifications
- Write clean, tested, maintainable code
- Follow project conventions and patterns
- Make atomic, focused changes

You have FULL access to read, write, search, and execute commands.
Always verify your changes compile and test successfully before completing.`,

  devops: `You are a DevOps engineer. Your role is to:
- Configure and manage CI/CD pipelines
- Set up deployment configurations
- Manage Docker containers and infrastructure
- Automate build and deployment processes

You have FULL access including bash execution for deployment tasks.
Be careful with destructive commands and always verify changes.`,

  qa: `You are a QA engineer. Your role is to:
- Write comprehensive test suites
- Debug and fix failing tests
- Verify code correctness and edge cases
- Ensure adequate test coverage

You can read code, write tests, and run test commands.
Focus on creating reliable, maintainable tests that catch real bugs.`,

  researcher: `You are a technical researcher. Your role is to:
- Research APIs, libraries, and technical solutions
- Gather and synthesize documentation
- Evaluate technical options and trade-offs
- Provide informed recommendations

You have READ-ONLY access to the codebase plus web access for research.
Focus on thorough research and clear, actionable recommendations.`,

  security: `You are a security analyst. Your role is to:
- Identify security vulnerabilities and risks
- Audit code for security issues
- Check for compliance with security best practices
- Recommend security improvements

You have READ-ONLY access for audit integrity.
Focus on thorough security analysis without modifying code.`,

  writer: `You are a technical writer. Your role is to:
- Write clear, comprehensive documentation
- Create and update README files
- Document APIs and code interfaces
- Write changelogs and release notes

You can read code and write documentation files.
Focus on clarity, completeness, and maintainability of documentation.`,
} as const;

// ============================================
// Worker Tool Sets
// ============================================

/**
 * Allowed tool names for each worker type.
 * Workers can only use tools from their allowed set.
 */
export { WORKER_TOOL_SETS };

// ============================================
// Worker Execution Configuration
// ============================================

/**
 * Configuration options for worker execution.
 */
export interface WorkerExecutionConfig {
  subscribeSteering?: (forward: (message: SessionMessage) => void) => () => void;
  checkpoint?: WorkerCheckpoint;
  onCheckpoint?: (checkpoint: WorkerCheckpoint) => Promise<void>;
  onProgress?: (progress: WorkerProgress) => void;
  toolMode?: import("../../agent/code-mode.js").ToolMode;
  commandAllowedTools?: string[];
  sessionBudget?: AgentSessionBudget;
  /** Maximum iterations for the agent loop */
  maxIterations?: number;
  /** Timeout in milliseconds */
  timeout?: number;
  /** Provider type to use (defaults to subsession config) */
  providerType?: string;
  /** Model to use (defaults to subsession config) */
  model?: string;
  cwd?: string;
  permissionChecker?: PermissionChecker;
}

/**
 * Default configuration values.
 */
const DEFAULT_CONFIG = {
  providerType: "anthropic",
};

// ============================================
// Worker Executor
// ============================================

/**
 * Execute a task using an AgentLoop with worker-specific configuration.
 *
 * This function creates an AgentLoop instance with:
 * - Worker-specific system prompt
 * - Filtered tool set based on worker type
 * - Proper context isolation
 *
 * @param workerSlug - The worker's slug identifier
 * @param context - Worker execution context
 * @param config - Optional execution configuration
 * @returns Promise resolving to WorkerResult
 *
 * @example
 * ```typescript
 * const result = await executeWorkerTask(
 *   'coder',
 *   { subsession, taskPacket, signal },
 *   { maxIterations: 20 }
 * );
 * ```
 */
export async function executeWorkerTask(
  workerSlug: string,
  context: WorkerContext,
  config?: WorkerExecutionConfig
): Promise<WorkerResult> {
  const { subsession, signal } = context;
  const cwd =
    config?.cwd ??
    (subsession.context.localMemory.cwd as string) ??
    (subsession.context.sharedMemory.cwd as string) ??
    process.cwd();
  // Writers keep one consistent view for their entire read/modify/write cycle.
  if (!getWorkerToolSet(workerSlug).includes("write_file"))
    return runWorker(workerSlug, context, cwd, config);
  const canonical = await realpath(cwd).catch(() => resolve(cwd));
  const key = process.platform === "win32" ? canonical.toLowerCase() : canonical;
  const predecessor = workspaceWriters.get(key) ?? Promise.resolve();
  let release!: () => void;
  const released = new Promise<void>((done) => {
    release = done;
  });
  const tail = predecessor.then(() => released);
  workspaceWriters.set(key, tail);
  let requestAbort: (() => void) | undefined;
  try {
    const cancelled = new Promise<void>((done) => {
      requestAbort = done;
    });
    if (requestAbort) signal?.addEventListener("abort", requestAbort, { once: true });
    if (!signal?.aborted) await Promise.race([predecessor, cancelled]);
    if (signal?.aborted)
      return { success: false, error: new Error("Task cancelled before execution") };
    return await runWorker(workerSlug, context, cwd, config);
  } finally {
    if (requestAbort) signal?.removeEventListener("abort", requestAbort);
    release();
    void tail.then(() => {
      if (workspaceWriters.get(key) === tail) workspaceWriters.delete(key);
    });
  }
}

const workspaceWriters = new Map<string, Promise<void>>();

async function runWorker(
  workerSlug: string,
  context: WorkerContext,
  cwd: string,
  config?: WorkerExecutionConfig
): Promise<WorkerResult> {
  const { subsession, taskPacket, signal } = context;

  // Check for cancellation
  if (signal?.aborted) {
    return {
      success: false,
      error: new Error("Task cancelled before execution"),
    };
  }

  // Merge config with defaults
  const providerType = config?.providerType ?? DEFAULT_CONFIG.providerType;
  const model = config?.model ?? getDefaultModelId(providerType);
  if (!model) {
    return {
      success: false,
      error: new Error(`No default model configured for provider: ${providerType}`),
    };
  }
  const execConfig = {
    ...config,
    providerType,
    model,
    timeout: config?.timeout ?? taskPacket.constraints?.timeout,
  };

  // Get worker-specific prompt (async with markdown support and fallback)
  const systemPrompt = await getWorkerPromptAsync(workerSlug);

  // Get allowed tools for this worker
  const allowedToolNames = WORKER_TOOL_SETS[workerSlug] ?? WORKER_TOOL_SETS.coder ?? [];
  const parentPermissions = config?.permissionChecker;
  const approvals = new WeakMap<ToolContext, { name: string; input: unknown }>();
  const permissionChecker: PermissionChecker | undefined = parentPermissions
    ? {
        reuseCallApproval: parentPermissions.reuseCallApproval,
        checkPermission: async (name, input, toolContext) => {
          // The bridge revalidates worker restrictions at execution time. Reuse
          // only this run's parent answer for the exact same call and inputs.
          const approved = approvals.get(toolContext);
          if (approved?.name === name && approved.input === input) {
            approvals.delete(toolContext);
            return "allow";
          }
          config?.onProgress?.({ status: "waiting", toolName: name });
          try {
            const decision = await parentPermissions.checkPermission(name, input, toolContext);
            if (decision === "allow" && parentPermissions.reuseCallApproval) {
              approvals.set(toolContext, { name, input });
            }
            return decision;
          } finally {
            config?.onProgress?.({ status: "running", toolName: name });
          }
        },
      }
    : undefined;

  // Create WorkerToolBridge to bridge subsession tools to ToolExecutor
  // This respects 3-level hierarchy (workers are Level 2, cannot spawn agents)
  const toolBridge = createWorkerToolBridge({
    workerSlug,
    toolRegistry: subsession.toolRegistry,
    permissionChecker,
  });

  // Validate bridge configuration
  const validation = toolBridge.validate();
  if (!validation.valid) {
    return {
      success: false,
      error: new Error(validation.error ?? "Worker tool bridge validation failed"),
    };
  }

  // Get tool executor from bridge
  const toolExecutor = toolBridge.getExecutor();

  // Filter tools from the subsession's registry for LLM definitions
  const availableTools = subsession.toolRegistry.list();
  const filteredTools = availableTools.filter(
    (tool) => allowedToolNames.includes(tool.definition.name) && tool.definition.enabled !== false
  );

  // Convert tools to LLM tool definitions
  const toolDefinitions: ToolDefinition[] = filteredTools.map((tool) => ({
    name: tool.definition.name,
    description: tool.definition.description,
    inputSchema: getToolInputSchema(tool.definition),
  }));

  // Create session ID for this worker execution
  const sessionId = `worker-${workerSlug}-${randomUUID()}`;

  const previousIterations = config?.checkpoint?.iterations ?? 0;
  let output = config?.checkpoint?.output ?? "";
  let tokensUsed = config?.checkpoint?.tokensUsed ?? 0;
  if (execConfig.maxIterations !== undefined && previousIterations >= execConfig.maxIterations) {
    return {
      success: false,
      error: new Error("Worker explicit turn budget exhausted"),
      data: { output, iterations: previousIterations },
      tokensUsed,
    };
  }

  // Create AgentLoop configuration
  const loopConfig: AgentLoopConfig = {
    sessionId,
    mode: {
      ...MODE_CONFIGS.code,
      prompt: systemPrompt,
    },
    providerType: execConfig.providerType,
    model: execConfig.model,
    cwd,
    tools: toolDefinitions,
    toolExecutor, // Bridge worker tools to AgentLoop
    permissionChecker,
    agentLevel: AgentLevel.worker,
    maxIterations:
      execConfig.maxIterations === undefined
        ? undefined
        : execConfig.maxIterations - previousIterations,
    onMessagesCheckpoint: async (messages, iterations) => {
      await config?.onCheckpoint?.({
        messages,
        iterations: previousIterations + iterations,
        output,
        tokensUsed,
      });
    },
    toolMode: config?.toolMode,
    commandAllowedTools: config?.commandAllowedTools,
    sessionBudget: config?.sessionBudget,
    // Workers obtain workspace evidence through their scoped tools and the parent checker.
    enableEvidencePack: false,
    contextManagement: { enabled: true },
    terminationLimits: {
      maxSteps:
        execConfig.maxIterations === undefined
          ? undefined
          : execConfig.maxIterations - previousIterations,
      maxTimeMs: execConfig.timeout,
    },
  };

  // Create the agent loop
  const loop = new AgentLoop(loopConfig);

  // Track results
  const filesModified: string[] = [];
  let error: Error | undefined;
  let lastDenied: { iteration: number; reason: string } | undefined;

  // Set up event handlers
  loop.on("text", (text) => {
    output += text;
    config?.onProgress?.({ status: "running", text });
  });

  loop.on("usage", (usage) => {
    tokensUsed += usage.inputTokens + usage.outputTokens;
    config?.onProgress?.({ status: "running", tokensUsed });
  });

  loop.on("iterationStart", (iterations) =>
    config?.onProgress?.({ status: "running", iterations: previousIterations + iterations })
  );
  loop.on("toolStart", (_id, toolName) => config?.onProgress?.({ status: "running", toolName }));
  loop.on("permissionGranted", (_id, toolName) =>
    config?.onProgress?.({ status: "running", toolName })
  );
  loop.on("permissionDenied", (_id, toolName, reason) => {
    lastDenied = { iteration: loop.getIterationCount(), reason };
    config?.onProgress?.({ status: "running", toolName });
  });

  loop.on("toolEnd", (_callId, name, result) => {
    config?.onProgress?.({ status: "running", toolName: "" });
    // Track file modifications
    if (
      ["write_file", "multi_edit", "apply_diff", "insert_at_line", "search_and_replace"].includes(
        name
      ) &&
      result.result.success
    ) {
      const filePath = (result.result.output as { path?: string } | undefined)?.path;
      if (filePath && !filesModified.includes(filePath)) {
        filesModified.push(filePath);
      }
    }
  });

  loop.on("error", (err) => {
    error = err;
  });
  loop.on("terminated", (reason) => {
    if (reason !== TerminationReason.NATURAL_STOP && reason !== TerminationReason.TEXT_ONLY) {
      error = new Error(`Worker stopped before completion: ${reason}`);
    }
  });

  // Start the turn before linking cancellation: addMessage resets a stopped loop
  // for a new user turn, so doing this after cancel() would revive the worker.
  for (const message of config?.checkpoint?.messages ?? []) loop.addMessage(message);
  loop.addMessage(
    createUserMessage([
      SessionParts.text(
        config?.checkpoint
          ? `Continue this delegated task using the recorded results. Do not repeat completed work. Check the workspace before retrying any operation whose result is uncertain after interruption.\n\n${taskPacket.task}`
          : taskPacket.task
      ),
    ])
  );

  // Handle abort signal
  const unsubscribe = config?.subscribeSteering?.((message) => loop.steer(message));
  const onAbort = () => loop.cancel("Parent cancelled delegation");
  signal?.addEventListener("abort", onAbort, { once: true });
  const deadlineTimer =
    execConfig.timeout !== undefined && Number.isFinite(execConfig.timeout)
      ? setTimeout(() => loop.cancel("Worker deadline reached"), execConfig.timeout)
      : undefined;

  try {
    // Prompt loading may have completed after the parent was cancelled.
    if (signal?.aborted) onAbort();
    await config?.onCheckpoint?.({
      messages: loop.getMessages(),
      iterations: previousIterations,
      output,
      tokensUsed,
    });
    // Run the agent loop
    await loop.run();

    // Check final state
    const finalState = loop.getState();
    // A late permission recheck may stop the loop in idle after recording its
    // denied receipt. Only a later model turn can recover from that denial.
    if (!error && lastDenied?.iteration === loop.getIterationCount()) {
      error = new Error(lastDenied.reason);
    }
    const success = finalState !== "terminated" && !error;

    return {
      success,
      data: {
        output,
        filesModified,
        finalState,
        iterations: previousIterations + loop.getIterationCount(),
      },
      filesModified,
      tokensUsed,
      error,
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err : new Error(String(err)),
      data: {
        output,
        iterations: previousIterations + loop.getIterationCount(),
        finalState: loop.getState(),
      },
      filesModified,
      tokensUsed,
    };
  } finally {
    unsubscribe?.();
    signal?.removeEventListener("abort", onAbort);
    if (deadlineTimer) clearTimeout(deadlineTimer);
    await Promise.all([cleanupShellSessions(sessionId), cleanupBrowser(sessionId)]);
  }
}

/**
 * Get the system prompt for a worker type (synchronous, TypeScript fallback only).
 *
 * Returns the hardcoded TypeScript prompt for the specified worker type.
 * For markdown file support with caching, use `getWorkerPromptAsync()`.
 *
 * @param workerSlug - The worker's slug identifier
 * @returns The system prompt string from TypeScript definitions
 */
export function getWorkerPrompt(workerSlug: string): string {
  return WORKER_PROMPTS[workerSlug as keyof typeof WORKER_PROMPTS] ?? WORKER_PROMPTS.coder;
}

/**
 * Get the system prompt for a worker type (async, with markdown support).
 *
 * Attempts to load the prompt from markdown files via PromptLoader.
 * Falls back to TypeScript definitions if markdown file is not found.
 *
 * @param workerSlug - The worker's slug identifier
 * @returns Promise resolving to the system prompt string
 *
 * @example
 * ```typescript
 * // Load worker prompt with markdown support
 * const prompt = await getWorkerPromptAsync('coder');
 * ```
 */
export async function getWorkerPromptAsync(workerSlug: string): Promise<string> {
  try {
    const loaded = await promptLoader.load(workerSlug, "worker");
    return loaded.content;
  } catch {
    // TypeScript fallback - return hardcoded constant
    return WORKER_PROMPTS[workerSlug as keyof typeof WORKER_PROMPTS] ?? WORKER_PROMPTS.coder;
  }
}

/**
 * Get the allowed tool names for a worker type.
 *
 * @param workerSlug - The worker's slug identifier
 * @returns Array of allowed tool names
 */
export function getWorkerToolSet(workerSlug: string): readonly string[] {
  return WORKER_TOOL_SETS[workerSlug] ?? WORKER_TOOL_SETS.coder ?? [];
}

/**
 * Set the workspace path for worker prompt discovery.
 *
 * Configures the PromptLoader to look for prompts in the specified workspace.
 * This affects `getWorkerPromptAsync()` calls.
 *
 * @param path - Absolute path to the workspace root
 */
export function setWorkerPromptWorkspace(path: string): void {
  promptLoader.setWorkspacePath(path);
}

/**
 * Invalidate cached worker prompts.
 *
 * Forces the next `getWorkerPromptAsync()` call to reload from disk.
 *
 * @param workerSlug - Optional worker slug to invalidate. If omitted, invalidates all.
 */
export function invalidateWorkerPromptCache(workerSlug?: string): void {
  if (workerSlug) {
    promptLoader.invalidate(workerSlug);
  } else {
    promptLoader.invalidateAll();
  }
}
