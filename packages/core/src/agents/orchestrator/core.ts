// ============================================
// Orchestrator Core - Central Coordination Hub
// ============================================
// Implements REQ-007: Multi-Agent Orchestration
// Implements REQ-012: Task Execution Pipeline
// T031: Handle spec workflow handoff callbacks

import { resolve } from "node:path";
import { BUILT_IN_AGENTS } from "../../agent/agent-config.js";
import type { AgentLevel } from "../../agent/level.js";
import { canSpawn } from "../../agent/level.js";
import type { AgentSessionBudget } from "../../agent/loop.js";
import type { ModeRegistry } from "../../agent/mode-registry.js";
import { CONFIG_DEFAULTS } from "../../config/defaults.js";
import type { ImplementationResult, SpecHandoffPacket } from "../../spec/index.js";
import type { PermissionChecker } from "../../tool/index.js";
import { createTaskPacket } from "../protocol/task-packet.js";
import type { SubsessionManager } from "../session/subsession-manager.js";
import { BUILTIN_WORKERS } from "../workers/builtin/index.js";
import { executeWorkerTask, type WorkerExecutionConfig } from "../workers/worker-executor.js";
import type { AggregatedResult, ResultAggregator } from "./aggregator.js";
import { createResultAggregator } from "./aggregator.js";
import type { ApprovalForwarder, ApprovalRequest } from "./approval-forwarder.js";
import { createApprovalForwarder } from "./approval-forwarder.js";
import {
  type OrchestratorCheckpoint,
  OrchestratorCheckpointSchema,
  type OrchestratorPersistence,
  type WorkerCheckpoint,
  type WorkerProgress,
} from "./checkpoint.js";
import type { TaskDecomposer } from "./decomposer.js";
import { createTaskDecomposer } from "./decomposer.js";
import type { TaskRouter } from "./router.js";
import { createTaskRouter } from "./router.js";
import type { TaskChain, TaskChainManager } from "./task-chain.js";
import { createTaskChainManager, MAX_DELEGATION_DEPTH } from "./task-chain.js";

// ============================================
// Helper: Get agent level from mode or worker slug
// ============================================

/**
 * Mode/worker slug to agent name mapping.
 *
 * Maps both:
 * - Mode slugs (code, plan, spec, vibe) → corresponding agent
 * - Worker slugs don't have agents, so they're not listed here
 */
const SLUG_TO_AGENT: Record<string, keyof typeof BUILT_IN_AGENTS> = {
  // Mode slugs → agents
  code: "vibe-agent", // Legacy mode → vibe-agent (level 2)
  vibe: "vibe-agent", // Current mode → vibe-agent (level 2)
  plan: "plan-agent", // Plan mode → plan-agent (level 1)
  spec: "spec-orchestrator", // Spec mode → spec-orchestrator (level 0)
} as const;

/**
 * Worker slugs that are always level 2.
 * These don't have corresponding agents in BUILT_IN_AGENTS.
 */
const WORKER_SLUGS = new Set([
  "coder",
  "qa",
  "writer",
  "analyst",
  "devops",
  "architect",
  "security",
  "researcher",
  "requirements",
  "tasks",
  "validator",
]);

/**
 * Get the agent level for a mode or worker slug.
 *
 * Resolution order:
 * 1. Check if slug maps to a known agent in SLUG_TO_AGENT
 * 2. Check if slug is a known worker (WORKER_SLUGS)
 * 3. Default to worker level (2) for unknown slugs
 *
 * @param slug - Mode slug (code, plan, spec, vibe) or worker slug (coder, qa, etc.)
 * @returns AgentLevel (0=orchestrator, 1=workflow, 2=worker)
 */
function getAgentLevel(slug: string): AgentLevel {
  // Check if slug maps to a known agent
  const agentName = SLUG_TO_AGENT[slug];
  if (agentName && agentName in BUILT_IN_AGENTS) {
    return BUILT_IN_AGENTS[agentName].level;
  }

  // Worker slugs are always level 2
  if (WORKER_SLUGS.has(slug)) {
    return 2 as AgentLevel;
  }

  // Unknown slugs default to worker level (safe fallback)
  return 2 as AgentLevel;
}

// ============================================
// Types and Interfaces
// ============================================

/**
 * Configuration for creating an OrchestratorCore instance.
 *
 * @example
 * ```typescript
 * const config: OrchestratorConfig = {
 *   modeRegistry,
 *   maxConcurrentSubagents: 5,
 *   taskTimeout: 600000, // 10 minutes
 *   onApprovalRequired: async (req) => {
 *     return await promptUser(req);
 *   },
 * };
 * ```
 */
export interface OrchestratorConfig {
  persistence?: OrchestratorPersistence;
  onCheckpoint?: (checkpoint: OrchestratorCheckpoint) => Promise<void>;
  /** Registry containing all registered agent modes */
  modeRegistry: ModeRegistry;
  /** Subsession manager for agent isolation (optional) */
  subsessionManager?: SubsessionManager;
  /** Root subsession whose context and permission scope workers inherit. */
  parentSessionId?: string;
  /** Maximum number of subagents that can run concurrently (default: 3) */
  maxConcurrentSubagents?: number;
  /** Optional explicit task deadline in milliseconds. */
  taskTimeout?: number;
  /** Callback invoked when approval is required from user */
  onApprovalRequired?: (request: ApprovalRequest) => Promise<boolean>;
}

/** Per-delegation runtime inherited from the calling agent. */
export interface ExecuteTaskOptions {
  subscribeSteering?: WorkerExecutionConfig["subscribeSteering"];
  executionId?: string;
  parentSessionId?: string;
  resumeId?: string;
  checkpoint?: OrchestratorCheckpoint;
  onCheckpoint?: (checkpoint: OrchestratorCheckpoint) => Promise<void>;
  onProgress?: (progress: WorkerProgress) => void;
  workerCheckpoint?: WorkerCheckpoint;
  onWorkerCheckpoint?: (checkpoint: WorkerCheckpoint) => Promise<void>;
  toolMode?: import("../../agent/code-mode.js").ToolMode;
  commandAllowedTools?: string[];
  sessionBudget?: AgentSessionBudget;
  targetAgent?: string;
  signal?: AbortSignal;
  providerType?: string;
  model?: string;
  maxIterations?: number;
  cwd?: string;
  permissionChecker?: PermissionChecker;
}

/**
 * Options for spawning a subagent.
 *
 * @example
 * ```typescript
 * const options: SpawnOptions = {
 *   taskId: "task-123",
 *   parentTaskId: "parent-456",
 *   timeout: 60000,
 *   priority: 10,
 * };
 * ```
 */
export interface SpawnOptions {
  /** Custom task ID (auto-generated if not provided) */
  taskId?: string;
  /** ID of the parent task in the chain */
  parentTaskId?: string;
  /** Timeout in milliseconds for this specific task */
  timeout?: number;
  /** Priority level for task scheduling (higher = more urgent) */
  priority?: number;
}

/**
 * Handle representing an active or completed subagent.
 *
 * @example
 * ```typescript
 * const handle: SubagentHandle = {
 *   id: "handle-abc123",
 *   agentSlug: "code-worker",
 *   taskId: "task-456",
 *   status: "running",
 *   startedAt: new Date(),
 * };
 * ```
 */
export interface SubagentHandle {
  /** Unique identifier for this handle */
  id: string;
  /** Slug of the agent being executed */
  agentSlug: string;
  /** ID of the task being executed */
  taskId: string;
  /** ID of the subsession for isolation (if subsessionManager is configured) */
  subsessionId?: string;
  /** Current status of the subagent */
  status: "spawning" | "running" | "completed" | "failed" | "cancelled";
  /** Timestamp when the subagent was spawned */
  startedAt: Date;
  /** Timestamp when the subagent completed (if applicable) */
  completedAt?: Date;
  /**
   * Promise that resolves when the subagent reaches a terminal state
   * (completed, failed, or cancelled). Use with Promise.race() for
   * event-based waiting instead of polling.
   */
  completion: Promise<void>;
  /**
   * Internal resolver for the completion promise.
   * Called automatically when status transitions to terminal.
   * @internal
   */
  _resolveCompletion?: () => void;
}

/**
 * Core orchestrator interface for multi-agent coordination.
 *
 * Provides methods for spawning and managing subagents, executing tasks,
 * and accessing the underlying components.
 *
 * @example
 * ```typescript
 * const orchestrator = createOrchestrator(config);
 *
 * // Spawn a subagent
 * const handle = await orchestrator.spawnSubagent(
 *   "code-worker",
 *   "implement login feature"
 * );
 *
 * // Execute a task with full pipeline
 * const result = await orchestrator.executeTask(
 *   "build authentication system",
 *   AgentLevel.orchestrator
 * );
 * ```
 */
export interface OrchestratorCore {
  /**
   * Spawn a subagent to execute a specific task.
   *
   * Validates level hierarchy, creates task chain node, and tracks handle.
   *
   * @param agentSlug - The slug of the agent mode to spawn
   * @param task - The task description for the subagent
   * @param options - Optional spawn configuration
   * @returns Promise resolving to the subagent handle
   * @throws Error if agent not found or level hierarchy violated
   */
  spawnSubagent(agentSlug: string, task: string, options?: SpawnOptions): Promise<SubagentHandle>;

  /**
   * Execute a task through the full orchestration pipeline.
   *
   * Routes the task, decomposes if complex, spawns subagents, and aggregates results.
   *
   * @param task - The task description to execute
   * @param level - The agent level to execute at
   * @returns Promise resolving to aggregated results from all subtasks
   */
  executeTask(
    task: string,
    level: AgentLevel,
    options?: ExecuteTaskOptions
  ): Promise<AggregatedResult<unknown>>;

  /**
   * Cancel all active subagents.
   *
   * Stops all running subagents and cleans up resources.
   *
   * @returns Promise resolving when all subagents are cancelled
   */
  cancelAll(): Promise<void>;
  /** Cancel queued/running work and flush final checkpoints before process exit. */
  shutdown(): Promise<void>;

  /**
   * Cancel a specific subagent by its handle ID.
   *
   * @param handleId - The ID of the subagent handle to cancel
   * @returns Promise resolving to true if cancelled, false if not found
   */
  cancelSubagent(handleId: string): Promise<boolean>;

  /**
   * Get all currently active subagent handles.
   *
   * @returns Array of active subagent handles
   */
  getActiveSubagents(): SubagentHandle[];

  /**
   * Get a task chain by its ID.
   *
   * @param chainId - The ID of the task chain
   * @returns The task chain if found, undefined otherwise
   */
  getTaskChain(chainId: string): TaskChain | undefined;

  /**
   * Handle a spec workflow handoff packet (T031).
   *
   * Receives a handoff packet from the spec workflow, routes to the coder
   * agent for implementation, and calls the callback when complete.
   *
   * @param packet - The spec handoff packet
   * @param onComplete - Callback to invoke when implementation completes
   */
  handleSpecHandoff(
    packet: SpecHandoffPacket,
    onComplete: (result: ImplementationResult) => void
  ): Promise<void>;

  // Component access (readonly)
  /** Task router for determining agent assignment */
  readonly router: TaskRouter;
  /** Task decomposer for breaking down complex tasks */
  readonly decomposer: TaskDecomposer;
  /** Result aggregator for combining subagent outputs */
  readonly aggregator: ResultAggregator<unknown>;
  /** Approval forwarder for handling permission requests */
  readonly approvalForwarder: ApprovalForwarder;
  /** Task chain manager for tracking delegation depth */
  readonly taskChainManager: TaskChainManager;

  /**
   * Register an event handler for orchestrator events.
   *
   * @param event - The event type to listen for
   * @param handler - The handler function to call when event fires
   */
  on(event: OrchestratorEventType, handler: OrchestratorEventHandler): void;

  /**
   * Remove a previously registered event handler.
   *
   * @param event - The event type to unsubscribe from
   * @param handler - The handler function to remove
   */
  off(event: OrchestratorEventType, handler: OrchestratorEventHandler): void;

  /**
   * Clean up all terminal (completed/failed/cancelled) handles.
   *
   * Call during orchestrator shutdown to release resources.
   * Safe to call multiple times.
   */
  cleanupAll(): void;
}

// ============================================
// Event Types
// ============================================

/**
 * Types of events emitted by the orchestrator.
 */
export type OrchestratorEventType =
  | "subagent_spawned"
  | "task_started"
  | "task_progress"
  | "task_completed"
  | "task_failed"
  | "subagent_cancelled";

/**
 * Event payload emitted by the orchestrator.
 *
 * @example
 * ```typescript
 * const event: OrchestratorEvent = {
 *   type: "task_started",
 *   timestamp: new Date(),
 *   data: {
 *     taskId: "task-123",
 *     agentSlug: "code-worker",
 *   },
 * };
 * ```
 */
export interface OrchestratorEvent {
  /** The type of event that occurred */
  type: OrchestratorEventType;
  /** When the event occurred */
  timestamp: Date;
  /** Event-specific data */
  data: {
    taskId?: string;
    agentSlug?: string;
    handleId?: string;
    /** Progress percentage (0-100) for task_progress events */
    progress?: number;
    /** Error that caused task_failed event */
    error?: Error;
    /** Result from completed task */
    result?: unknown;
  };
}

/**
 * Handler function for orchestrator events.
 */
export type OrchestratorEventHandler = (event: OrchestratorEvent) => void;

// ============================================
// Default Values
// ============================================

const DEFAULT_MAX_CONCURRENT_SUBAGENTS = CONFIG_DEFAULTS.limits.maxConcurrentAgents;

// ============================================
// Implementation
// ============================================

/**
 * Generates a unique handle ID.
 */
function generateHandleId(): string {
  return `handle-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
}

/**
 * Generates a unique task ID.
 */
function generateTaskId(): string {
  return `task-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
}

/**
 * Terminal statuses that indicate the subagent has finished execution.
 */
const TERMINAL_STATUSES = new Set<SubagentHandle["status"]>(["completed", "failed", "cancelled"]);

/**
 * Set the status on a SubagentHandle, resolving the completion promise
 * if the status is terminal (completed, failed, or cancelled).
 *
 * @param handle - The handle to update
 * @param status - The new status value
 */
function setHandleStatus(handle: SubagentHandle, status: SubagentHandle["status"]): void {
  handle.status = status;
  if (TERMINAL_STATUSES.has(status) && handle._resolveCompletion) {
    handle._resolveCompletion();
    handle._resolveCompletion = undefined; // Prevent double-resolve
  }
}

/**
 * Create completion promise and resolver for a SubagentHandle.
 * Returns an object with the promise and resolver function.
 */
function createCompletionPromise(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void; // Definite assignment - Promise executor runs synchronously
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * Internal implementation of OrchestratorCore.
 */
class OrchestratorCoreImpl implements OrchestratorCore {
  readonly router: TaskRouter;
  readonly decomposer: TaskDecomposer;
  readonly aggregator: ResultAggregator<unknown>;
  readonly approvalForwarder: ApprovalForwarder;
  readonly taskChainManager: TaskChainManager;

  private readonly handles = new Map<string, SubagentHandle>();
  private readonly executions = new Set<string>();
  private readonly pendingExecutions = new Set<Promise<AggregatedResult<unknown>>>();
  private readonly executionControllers = new Set<AbortController>();
  private stopping = false;
  private readonly runningWorkers = new Set<string>();
  private readonly taskToChain = new Map<string, string>(); // taskId -> chainId
  private readonly taskDeadlines = new Map<string, number>(); // taskId -> deadline timestamp
  private readonly deadlineTimers = new Map<string, NodeJS.Timeout>(); // taskId -> deadline timer
  private readonly maxConcurrent: number;
  private readonly defaultTaskTimeout?: number;
  private readonly taskControllers = new Map<string, AbortController>();
  private readonly eventListeners = new Map<OrchestratorEventType, Set<OrchestratorEventHandler>>();
  private readonly subsessionManager?: SubsessionManager;

  constructor(private readonly config: OrchestratorConfig) {
    // Initialize all components
    this.router = createTaskRouter(config.modeRegistry);
    this.decomposer = createTaskDecomposer();
    this.aggregator = createResultAggregator<unknown>();
    this.approvalForwarder = createApprovalForwarder(
      config.onApprovalRequired ?? (() => Promise.resolve(false))
    );
    this.taskChainManager = createTaskChainManager();
    this.subsessionManager = config.subsessionManager;

    // Apply defaults
    this.maxConcurrent = config.maxConcurrentSubagents ?? DEFAULT_MAX_CONCURRENT_SUBAGENTS;
    if (!Number.isInteger(this.maxConcurrent) || this.maxConcurrent < 1) {
      throw new Error("maxConcurrentSubagents must be a positive integer");
    }
    this.defaultTaskTimeout = config.taskTimeout;
  }

  /**
   * Emit an event to all registered handlers.
   */
  private emit(event: OrchestratorEvent): void {
    const handlers = this.eventListeners.get(event.type);
    if (handlers) {
      for (const handler of handlers) {
        try {
          handler(event);
        } catch {
          // Swallow handler errors to prevent disrupting orchestration
        }
      }
    }
  }

  /**
   * Enforce deadline for a task. Called by setTimeout when deadline passes.
   * Cancels the task if it's still running or spawning.
   */
  private enforceDeadline(taskId: string): void {
    // Clean up the timer reference
    this.deadlineTimers.delete(taskId);

    // Find handle by taskId
    let targetHandle: SubagentHandle | undefined;
    for (const handle of this.handles.values()) {
      if (handle.taskId === taskId) {
        targetHandle = handle;
        break;
      }
    }

    if (!targetHandle) {
      return; // Task already cleaned up
    }

    // Only cancel if still active
    if (targetHandle.status === "running" || targetHandle.status === "spawning") {
      this.taskControllers.get(targetHandle.id)?.abort(new Error("Task exceeded deadline"));
      if (this.runningWorkers.has(targetHandle.id)) targetHandle.status = "cancelled";
      else setHandleStatus(targetHandle, "cancelled");
      targetHandle.completedAt = new Date();

      // Update chain status
      const chainId = this.taskToChain.get(taskId);
      if (chainId) {
        this.taskChainManager.updateStatus(chainId, taskId, "failed");
      }

      // Emit timeout event
      this.emit({
        type: "task_failed",
        timestamp: new Date(),
        data: {
          taskId,
          agentSlug: targetHandle.agentSlug,
          handleId: targetHandle.id,
          error: new Error("Task exceeded deadline"),
        },
      });

      // Cleanup the handle
      this.cleanup(targetHandle.id);
    }
  }

  on(event: OrchestratorEventType, handler: OrchestratorEventHandler): void {
    let handlers = this.eventListeners.get(event);
    if (!handlers) {
      handlers = new Set();
      this.eventListeners.set(event, handlers);
    }
    handlers.add(handler);
  }

  off(event: OrchestratorEventType, handler: OrchestratorEventHandler): void {
    const handlers = this.eventListeners.get(event);
    if (handlers) {
      handlers.delete(handler);
    }
  }

  /**
   * Clean up resources for a completed/failed/cancelled handle.
   * Removes entries from handles, taskToChain, and taskDeadlines maps.
   * Safe to call with non-existent handleId.
   */
  private cleanup(handleId: string): void {
    const handle = this.handles.get(handleId);
    if (!handle || this.runningWorkers.has(handleId)) {
      return;
    }

    // Only cleanup terminal statuses
    if (
      handle.status !== "completed" &&
      handle.status !== "failed" &&
      handle.status !== "cancelled"
    ) {
      return;
    }

    const taskId = handle.taskId;
    const chainId = this.taskToChain.get(taskId);

    // Clear deadline timer if exists (prevent timer leak)
    const timer = this.deadlineTimers.get(taskId);
    if (timer) {
      clearTimeout(timer);
      this.deadlineTimers.delete(taskId);
    }

    // Remove from all maps (safe - Map.delete handles missing keys)
    this.handles.delete(handleId);
    this.taskToChain.delete(taskId);
    this.taskDeadlines.delete(taskId);
    this.taskControllers.delete(handleId);
    if (handle.subsessionId) {
      this.subsessionManager?.terminate(handle.subsessionId);
      this.subsessionManager?.forget?.(handle.subsessionId);
    }
    if (chainId && !Array.from(this.taskToChain.values()).includes(chainId)) {
      this.taskChainManager.deleteChain(chainId);
    }
  }

  /**
   * Clean up all terminal handles. Call during orchestrator shutdown.
   */
  cleanupAll(): void {
    // Clear all deadline timers first to prevent leaks
    for (const timer of this.deadlineTimers.values()) {
      clearTimeout(timer);
    }
    this.deadlineTimers.clear();

    const terminalHandleIds: string[] = [];

    for (const [handleId, handle] of this.handles) {
      if (
        handle.status === "completed" ||
        handle.status === "failed" ||
        handle.status === "cancelled"
      ) {
        terminalHandleIds.push(handleId);
      }
    }

    for (const handleId of terminalHandleIds) {
      this.cleanup(handleId);
    }
  }

  async spawnSubagent(
    agentSlug: string,
    _task: string,
    options?: SpawnOptions
  ): Promise<SubagentHandle> {
    // Note: _task is available for future use in task execution/logging

    // Check concurrent limit before spawning (Issue #8)
    const activeCount = this.capacityHandles().length;

    if (activeCount >= this.maxConcurrent) {
      throw new Error(
        `Concurrent subagent limit exceeded: ${activeCount}/${this.maxConcurrent} subagents active. ` +
          `Cannot spawn "${agentSlug}" until a slot becomes available.`
      );
    }

    // Validate agent exists
    const targetMode = this.config.modeRegistry.get(agentSlug);
    if (!targetMode && !BUILTIN_WORKERS.some((worker) => worker.slug === agentSlug)) {
      throw new Error(`Agent "${agentSlug}" not found in mode registry`);
    }

    // Generate IDs
    const taskId = options?.taskId ?? generateTaskId();
    const handleId = generateHandleId();

    // Handle task chain creation/addition
    let chainId: string;

    if (options?.parentTaskId) {
      // Find existing chain for parent
      const existingChainId = this.taskToChain.get(options.parentTaskId);
      if (!existingChainId) {
        throw new Error(`Parent task "${options.parentTaskId}" not found in any chain`);
      }

      // Validate level hierarchy
      const chain = this.taskChainManager.getChain(existingChainId);
      if (!chain) {
        throw new Error(`Chain "${existingChainId}" not found`);
      }

      const parentNode = chain.nodes.get(options.parentTaskId);
      if (!parentNode) {
        throw new Error(`Parent task node not found in chain`);
      }

      // Get levels from agent config lookup
      const parentLevel = getAgentLevel(parentNode.agentSlug);
      const targetLevel = getAgentLevel(agentSlug);

      if (!canSpawn(parentLevel, targetLevel)) {
        throw new Error(
          `Level hierarchy violation: ${parentNode.agentSlug} (level ${parentLevel}) ` +
            `cannot spawn ${agentSlug} (level ${targetLevel})`
        );
      }

      // Add to existing chain
      const newNode = this.taskChainManager.addTask(
        existingChainId,
        taskId,
        options.parentTaskId,
        agentSlug
      );

      if (!newNode) {
        throw new Error(
          `Cannot add task to chain: maximum delegation depth (${MAX_DELEGATION_DEPTH}) exceeded`
        );
      }

      chainId = existingChainId;
    } else {
      // Create new chain
      const chain = this.taskChainManager.createTaskChain(taskId, agentSlug);
      chainId = chain.chainId;
    }

    // Track task -> chain mapping
    this.taskToChain.set(taskId, chainId);

    // Calculate and track deadline
    const timeout = options?.timeout ?? this.defaultTaskTimeout;
    if (timeout !== undefined && Number.isFinite(timeout) && timeout > 0) {
      this.taskDeadlines.set(taskId, Date.now() + timeout);
      const timer = setTimeout(() => this.enforceDeadline(taskId), timeout);
      this.deadlineTimers.set(taskId, timer);
    }

    // Create subsession for isolation if manager is configured
    let subsessionId: string | undefined;
    if (this.subsessionManager) {
      const parentHandle = options?.parentTaskId
        ? Array.from(this.handles.values()).find((handle) => handle.taskId === options.parentTaskId)
        : undefined;
      const subsession = this.subsessionManager.create({
        parentId: parentHandle?.subsessionId ?? this.config.parentSessionId,
        agentSlug,
        level: getAgentLevel(agentSlug),
      });
      subsessionId = subsession.id;
    }
    this.taskControllers.set(handleId, new AbortController());

    // Create completion promise for event-based waiting (Issue #5 fix)
    const { promise: completion, resolve: resolveCompletion } = createCompletionPromise();

    // Create handle
    const handle: SubagentHandle = {
      id: handleId,
      agentSlug,
      taskId,
      subsessionId,
      status: "spawning",
      startedAt: new Date(),
      completion,
      _resolveCompletion: resolveCompletion,
    };

    this.handles.set(handleId, handle);

    // Update status to running
    handle.status = "running";
    this.taskChainManager.updateStatus(chainId, taskId, "running");

    // Emit subagent_spawned event
    this.emit({
      type: "subagent_spawned",
      timestamp: new Date(),
      data: {
        taskId,
        agentSlug,
        handleId,
      },
    });

    return handle;
  }

  private capacityHandles(): SubagentHandle[] {
    return Array.from(this.handles.values()).filter(
      (h) => this.runningWorkers.has(h.id) || !TERMINAL_STATUSES.has(h.status)
    );
  }

  private async waitForSlot(signal?: AbortSignal): Promise<void> {
    while (this.capacityHandles().length >= this.maxConcurrent) {
      signal?.throwIfAborted();
      await new Promise<void>((done, reject) => {
        const clean = () => signal?.removeEventListener("abort", abort);
        const abort = () => {
          clean();
          reject(signal?.reason ?? new Error("Delegation cancelled"));
        };
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) {
          abort();
          return;
        }
        void Promise.race(this.capacityHandles().map((h) => h.completion)).then(() => {
          clean();
          done();
        });
      });
    }
    signal?.throwIfAborted();
  }

  async executeTask(
    task: string,
    level: AgentLevel,
    options: ExecuteTaskOptions = {}
  ): Promise<AggregatedResult<unknown>> {
    if (this.stopping) throw new Error("Orchestrator is shutting down");
    const invocation = new AbortController();
    const abortInvocation = () => invocation.abort(options.signal?.reason);
    options.signal?.addEventListener("abort", abortInvocation, { once: true });
    if (options.signal?.aborted) abortInvocation();
    this.executionControllers.add(invocation);
    const execution = (async () => {
      const id =
        options.resumeId ?? options.checkpoint?.id ?? options.executionId ?? generateTaskId();
      const release = await this.config.persistence?.acquire?.(id);
      try {
        invocation.signal.throwIfAborted();
        return await this.executePlan(task, level, {
          ...options,
          executionId: id,
          signal: invocation.signal,
        });
      } finally {
        await release?.();
      }
    })();
    this.pendingExecutions.add(execution);
    try {
      return await execution;
    } finally {
      this.pendingExecutions.delete(execution);
      this.executionControllers.delete(invocation);
      options.signal?.removeEventListener("abort", abortInvocation);
    }
  }

  private async executePlan(
    task: string,
    level: AgentLevel,
    options: ExecuteTaskOptions
  ): Promise<AggregatedResult<unknown>> {
    if (this.stopping) throw new Error("Orchestrator is shutting down");
    options.signal?.throwIfAborted();
    const loaded =
      options.checkpoint ??
      (options.resumeId ? await this.config.persistence?.load(options.resumeId) : undefined);
    options.signal?.throwIfAborted();
    if (options.resumeId && !loaded) throw new Error(`No checkpoint found for ${options.resumeId}`);
    let checkpoint: OrchestratorCheckpoint;
    if (loaded) {
      checkpoint = OrchestratorCheckpointSchema.parse(structuredClone(loaded));
      if (options.cwd && checkpoint.cwd && resolve(options.cwd) !== resolve(checkpoint.cwd))
        throw new Error("Cannot resume a delegation from a different workspace");
      if (
        (options.providerType &&
          checkpoint.providerType &&
          options.providerType !== checkpoint.providerType) ||
        (options.model && checkpoint.model && options.model !== checkpoint.model)
      ) {
        for (const entry of checkpoint.tasks)
          for (const message of entry.checkpoint?.messages ?? [])
            delete message.metadata.providerMetadata;
      }
    } else {
      const id = options.executionId ?? generateTaskId();
      const route = (description: string) =>
        this.router.route(description, level).selectedAgent ||
        (level === 2
          ? (BUILTIN_WORKERS.find((worker) => worker.canHandle(description))?.slug ?? "coder")
          : "");
      const analysis = this.decomposer.analyze(task);
      const plan =
        options.targetAgent || !analysis.shouldDecompose
          ? undefined
          : this.decomposer.decompose(task);
      checkpoint = {
        version: 1,
        id,
        task,
        level,
        status: "running",
        updatedAt: Date.now(),
        tasks: plan
          ? plan.subtasks.map((e) => ({
              id: `${id}-${e.id}`,
              task: e.description,
              dependsOn: e.dependencies.dependsOn.map((dependency) => `${id}-${dependency}`),
              agent: e.suggestedAgent || route(e.description),
              status: "pending",
            }))
          : [{ id, task, agent: options.targetAgent ?? route(task), status: "pending" }],
        groups: plan ? plan.canParallelize.map((g) => g.map((e) => `${id}-${e}`)) : [[id]],
      };
    }
    if (this.executions.has(checkpoint.id))
      throw new Error(`Delegation ${checkpoint.id} is already running`);
    this.executions.add(checkpoint.id);
    const controller = new AbortController();
    this.executionControllers.add(controller);
    const onAbort = () => controller.abort(options.signal?.reason);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    checkpoint.parentSessionId = options.parentSessionId ?? checkpoint.parentSessionId;
    checkpoint.providerType = options.providerType ?? checkpoint.providerType;
    checkpoint.model = options.model ?? checkpoint.model;
    checkpoint.cwd = options.cwd ?? checkpoint.cwd;
    checkpoint.maxIterations = options.maxIterations ?? checkpoint.maxIterations;
    checkpoint.status = "running";
    let saveQueue = Promise.resolve();
    const persist = (): Promise<void> => {
      checkpoint.updatedAt = Date.now();
      if (!this.config.persistence && !this.config.onCheckpoint && !options.onCheckpoint)
        return Promise.resolve();
      const snapshot = structuredClone(checkpoint);
      saveQueue = saveQueue.then(async () => {
        await this.config.persistence?.save(snapshot);
        await this.config.onCheckpoint?.(snapshot);
        await options.onCheckpoint?.(snapshot);
      });
      return saveQueue;
    };
    const aggregator = createResultAggregator<unknown>();
    this.emit({ type: "task_started", timestamp: new Date(), data: { taskId: checkpoint.id } });
    try {
      await persist();
      for (const group of checkpoint.groups) {
        controller.signal.throwIfAborted();
        const work = group.map(async (id) => {
          const entry = checkpoint.tasks.find((candidate) => candidate.id === id);
          if (!entry) throw new Error(`Checkpoint references unknown task ${id}`);
          const progress = (update: WorkerProgress) =>
            options.onProgress?.({ ...update, id: entry.id, agent: entry.agent, task: entry.task });
          if (entry.status === "completed" && entry.result) {
            aggregator.addResult({
              taskId: id,
              agentSlug: entry.agent,
              ...entry.result,
              error: entry.result.error ? new Error(entry.result.error) : undefined,
              startedAt: new Date(entry.result.startedAt),
              completedAt: new Date(entry.result.completedAt),
            });
            progress({
              status: "completed",
              iterations: entry.checkpoint?.iterations,
              tokensUsed: entry.checkpoint?.tokensUsed,
            });
            return;
          }
          progress({ status: "queued" });
          let handle: SubagentHandle | undefined;
          while (!handle) {
            await this.waitForSlot(controller.signal);
            if (this.capacityHandles().length >= this.maxConcurrent) continue;
            if (!entry.agent) break;
            handle = await this.spawnSubagent(entry.agent, entry.task, { taskId: entry.id });
          }
          const upstream = (
            entry.dependsOn ?? checkpoint.groups.slice(0, checkpoint.groups.indexOf(group)).flat()
          )
            .map((dependency) => checkpoint.tasks.find((candidate) => candidate.id === dependency))
            .filter((candidate) => candidate?.result?.status === "success")
            .map(
              (candidate) => `${candidate?.agent}: ${JSON.stringify(candidate?.result?.data) ?? ""}`
            );
          const instructions = [
            entry.task,
            ...(loaded ? [`Continuation: ${task}`] : []),
            ...(upstream.length ? ["Results from prerequisite tasks:", ...upstream] : []),
          ].join("\n\n");
          let result: { success: boolean; output?: unknown; error?: Error };
          try {
            entry.status = "running";
            await persist();
            progress({ status: "running" });
            result = handle
              ? await this.runWorkerTask(handle, instructions, {
                  ...options,
                  signal: controller.signal,
                  providerType: checkpoint.providerType,
                  model: checkpoint.model,
                  cwd: checkpoint.cwd,
                  maxIterations: checkpoint.maxIterations,
                  workerCheckpoint: entry.checkpoint,
                  onProgress: progress,
                  onWorkerCheckpoint: async (workerCheckpoint) => {
                    entry.checkpoint = workerCheckpoint;
                    await persist();
                  },
                })
              : {
                  success: false,
                  error: new Error(`No agent found to handle task at level ${level}`),
                };
          } finally {
            if (handle) {
              if (!TERMINAL_STATUSES.has(handle.status)) setHandleStatus(handle, "failed");
              this.cleanup(handle.id);
            }
          }
          entry.status =
            controller.signal.aborted || handle?.status === "cancelled"
              ? "cancelled"
              : result.success
                ? "completed"
                : "failed";
          const startedAt = handle?.startedAt ?? new Date();
          const completedAt = handle?.completedAt ?? new Date();
          entry.result = {
            status: result.success ? "success" : "failure",
            data: result.output,
            error: result.error?.message,
            startedAt: startedAt.getTime(),
            completedAt: completedAt.getTime(),
          };
          aggregator.addResult({
            taskId: id,
            agentSlug: entry.agent,
            ...entry.result,
            error: result.error,
            startedAt,
            completedAt,
          });
          await persist();
          progress({ status: entry.status, error: entry.result.error });
        });
        const settled = await Promise.allSettled(
          work.map(async (promise) => {
            try {
              await promise;
            } catch (error) {
              controller.abort(error);
              throw error;
            }
          })
        );
        const rejected = settled.find((entry) => entry.status === "rejected");
        if (rejected?.status === "rejected") throw rejected.reason;
        this.emit({
          type: "task_progress",
          timestamp: new Date(),
          data: {
            taskId: checkpoint.id,
            progress: Math.round(
              ((checkpoint.groups.indexOf(group) + 1) / checkpoint.groups.length) * 100
            ),
          },
        });
        // Later groups depend on this group's receipts. Leave them pending for resume.
        if (
          checkpoint.tasks.some((entry) => group.includes(entry.id) && entry.status !== "completed")
        )
          break;
      }
      const aggregated = aggregator.aggregate();
      checkpoint.status = controller.signal.aborted
        ? "cancelled"
        : aggregated.overallStatus === "success"
          ? "completed"
          : "failed";
      await persist();
      this.emit({
        type: checkpoint.status === "completed" ? "task_completed" : "task_failed",
        timestamp: new Date(),
        data: { taskId: checkpoint.id, result: aggregated },
      });
      return aggregated;
    } catch (error) {
      checkpoint.status = options.signal?.aborted ? "cancelled" : "failed";
      for (const entry of checkpoint.tasks)
        if (entry.status === "running") entry.status = "cancelled";
      await persist().catch(() => undefined);
      this.emit({
        type: "task_failed",
        timestamp: new Date(),
        data: {
          taskId: checkpoint.id,
          error: error instanceof Error ? error : new Error(String(error)),
        },
      });
      throw error;
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
      this.executions.delete(checkpoint.id);
      this.executionControllers.delete(controller);
    }
  }

  async cancelAll(): Promise<void> {
    for (const controller of this.executionControllers)
      controller.abort(new Error("All subagents cancelled"));
    const activeHandles = this.getActiveSubagents();

    for (const handle of activeHandles) {
      await this.cancelSubagent(handle.id);
    }
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    await this.cancelAll();
    await Promise.allSettled(this.pendingExecutions);
    this.cleanupAll();
  }

  async cancelSubagent(handleId: string): Promise<boolean> {
    const handle = this.handles.get(handleId);
    if (!handle) {
      return false;
    }

    // Only cancel if still active
    if (handle.status === "spawning" || handle.status === "running") {
      this.taskControllers.get(handleId)?.abort(new Error("Subagent cancelled"));
      if (this.runningWorkers.has(handleId)) handle.status = "cancelled";
      else setHandleStatus(handle, "cancelled");
      handle.completedAt = new Date();

      // Update chain status
      const chainId = this.taskToChain.get(handle.taskId);
      if (chainId) {
        this.taskChainManager.updateStatus(chainId, handle.taskId, "failed");
      }

      // Emit subagent_cancelled event
      this.emit({
        type: "subagent_cancelled",
        timestamp: new Date(),
        data: {
          taskId: handle.taskId,
          agentSlug: handle.agentSlug,
          handleId: handle.id,
        },
      });

      // Cleanup cancelled handle (Issue #6: memory leak prevention)
      this.cleanup(handleId);

      return true;
    }

    return false;
  }

  getActiveSubagents(): SubagentHandle[] {
    return Array.from(this.handles.values()).filter(
      (h) => h.status === "spawning" || h.status === "running"
    );
  }

  getTaskChain(chainId: string): TaskChain | undefined {
    return this.taskChainManager.getChain(chainId);
  }

  /**
   * Execute a worker task using the worker executor.
   *
   * This method is used by executeTask to actually run spawned subagents.
   * It mirrors the execution logic in handleSpecHandoff but is reusable
   * for any task execution path.
   *
   * @param handle - The subagent handle from spawnSubagent
   * @param taskDescription - Description of the task to execute
   * @returns Promise resolving to execution result with success/failure status
   */
  private async runWorkerTask(
    handle: SubagentHandle,
    taskDescription: string,
    options: ExecuteTaskOptions = {}
  ): Promise<{ success: boolean; output?: unknown; error?: Error }> {
    // Execute actual task using worker executor if subsession manager is available
    if (this.subsessionManager && handle.subsessionId) {
      const subsession = this.subsessionManager.get(handle.subsessionId);
      if (subsession) {
        // Create task packet for the worker
        const taskPacket = createTaskPacket(
          taskDescription,
          { kind: "builtin", slug: handle.agentSlug },
          "orchestrator",
          {
            context: {
              chainId: this.taskToChain.get(handle.taskId),
            },
          }
        );

        // Configure worker execution
        const execConfig: WorkerExecutionConfig = {
          subscribeSteering: options.subscribeSteering,
          checkpoint: options.workerCheckpoint,
          onCheckpoint: options.onWorkerCheckpoint,
          onProgress: options.onProgress,
          maxIterations: options.maxIterations,
          timeout: this.defaultTaskTimeout,
          providerType: options.providerType,
          model: options.model,
          cwd: options.cwd,
          permissionChecker: options.permissionChecker,
          toolMode: options.toolMode,
          commandAllowedTools: options.commandAllowedTools,
          sessionBudget: options.sessionBudget,
        };
        const controller = this.taskControllers.get(handle.id) ?? new AbortController();
        const onAbort = () => controller.abort(options.signal?.reason);
        options.signal?.addEventListener("abort", onAbort, { once: true });
        if (options.signal?.aborted) onAbort();

        try {
          this.runningWorkers.add(handle.id);
          // Execute the worker task
          const workerResult = await executeWorkerTask(
            handle.agentSlug,
            {
              subsession,
              taskPacket,
              signal: controller.signal,
            },
            execConfig
          );

          // Update handle based on result
          const cancelled = controller.signal.aborted || handle.status === "cancelled";
          if (cancelled) {
            setHandleStatus(handle, "cancelled");
          } else if (workerResult.success) {
            setHandleStatus(handle, "completed");
          } else {
            setHandleStatus(handle, "failed");
          }

          handle.completedAt = new Date();
          const chainId = this.taskToChain.get(handle.taskId);
          if (chainId) {
            this.taskChainManager.updateStatus(
              chainId,
              handle.taskId,
              workerResult.success && !cancelled ? "completed" : "failed"
            );
          }

          return {
            success: workerResult.success && !cancelled,
            output: workerResult.data,
            error: workerResult.error,
          };
        } catch (error) {
          setHandleStatus(handle, controller.signal.aborted ? "cancelled" : "failed");
          handle.completedAt = new Date();
          const chainId = this.taskToChain.get(handle.taskId);
          if (chainId) {
            this.taskChainManager.updateStatus(chainId, handle.taskId, "failed");
          }

          return {
            success: false,
            error: error instanceof Error ? error : new Error(String(error)),
          };
        } finally {
          this.runningWorkers.delete(handle.id);
          options.signal?.removeEventListener("abort", onAbort);
        }
      }
    }

    // A missing runtime is a failure, never fabricated successful work.
    setHandleStatus(handle, "failed");
    handle.completedAt = new Date();
    const chainId = this.taskToChain.get(handle.taskId);
    if (chainId) {
      this.taskChainManager.updateStatus(chainId, handle.taskId, "failed");
    }

    return {
      success: false,
      error: new Error("No subsession runtime configured for worker execution"),
    };
  }

  /**
   * Handle a spec workflow handoff packet (T031).
   *
   * Routes tasks from the spec workflow to the coder agent for implementation,
   * then calls the callback to allow the spec workflow to resume.
   *
   * @param packet - The spec handoff packet containing implementation tasks
   * @param onComplete - Callback to invoke when implementation completes
   */
  async handleSpecHandoff(
    packet: SpecHandoffPacket,
    onComplete: (result: ImplementationResult) => void
  ): Promise<void> {
    const { workflowId, tasksFile, callback } = packet;

    // Emit event for handoff receipt
    this.emit({
      type: "task_started",
      timestamp: new Date(),
      data: {
        taskId: `spec-impl-${workflowId}`,
        agentSlug: "coder",
      },
    });

    try {
      // Route to coder agent for implementation
      const taskDescription = `Implement tasks from ${tasksFile}`;
      const handle = await this.spawnSubagent("coder", taskDescription, {
        taskId: `spec-impl-${workflowId}`,
      });

      const execution = await this.runWorkerTask(handle, taskDescription);
      if (!execution.success) {
        this.cleanup(handle.id);
        throw execution.error ?? new Error("Worker execution failed");
      }

      handle.completedAt = new Date();

      const chainId = this.taskToChain.get(handle.taskId);
      if (chainId) {
        this.taskChainManager.updateStatus(chainId, handle.taskId, "completed");
      }

      // Call the callback to resume spec workflow
      const result: ImplementationResult = {
        success: true,
        completedTasks: [handle.taskId],
      };

      this.emit({
        type: "task_completed",
        timestamp: new Date(),
        data: {
          taskId: handle.taskId,
          agentSlug: handle.agentSlug,
          handleId: handle.id,
          result,
        },
      });

      // Cleanup completed handle (Issue #6: memory leak prevention)
      this.cleanup(handle.id);

      // Verify callback target is spec before invoking
      if (callback.returnTo === "spec") {
        onComplete(result);
      }
    } catch (error) {
      const errorResult: ImplementationResult = {
        success: false,
        completedTasks: [],
        failedTasks: [`spec-impl-${workflowId}`],
        error: error instanceof Error ? error.message : String(error),
      };

      this.emit({
        type: "task_failed",
        timestamp: new Date(),
        data: {
          taskId: `spec-impl-${workflowId}`,
          error: error instanceof Error ? error : new Error(String(error)),
        },
      });

      if (callback.returnTo === "spec") {
        onComplete(errorResult);
      }
    }
  }
}

// ============================================
// Factory Function
// ============================================

/**
 * Create a new OrchestratorCore instance.
 *
 * This is the main entry point for creating an orchestrator that coordinates
 * multi-agent task execution.
 *
 * @param config - Configuration for the orchestrator
 * @returns A fully initialized OrchestratorCore instance
 *
 * @example
 * ```typescript
 * const registry = createModeRegistry();
 * // ... register modes ...
 *
 * const orchestrator = createOrchestrator({
 *   modeRegistry: registry,
 *   maxConcurrentSubagents: 5,
 *   taskTimeout: 600000,
 *   onApprovalRequired: async (request) => {
 *     console.log(`Approval needed: ${request.tool}`);
 *     return true;
 *   },
 * });
 *
 * // Use the orchestrator
 * const result = await orchestrator.executeTask(
 *   "build user dashboard",
 *   AgentLevel.orchestrator
 * );
 * ```
 */
export function createOrchestrator(config: OrchestratorConfig): OrchestratorCore {
  return new OrchestratorCoreImpl(config);
}
