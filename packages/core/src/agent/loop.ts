// ============================================
// Agent Loop Core
// ============================================

import { EventEmitter } from "node:events";
import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
  type ReasoningEffort,
  type StreamEvent,
  streamWithAbort,
  type ToolDefinition,
} from "@vellum/provider";
import type { TokenUsage } from "@vellum/shared";
import type { DelegationUpdate } from "../agents/orchestrator/checkpoint.js";
import type { OrchestratorCore } from "../agents/orchestrator/core.js";
import type { SubsessionManager } from "../agents/session/subsession-manager.js";
import type { UserPromptSignal } from "../builtin/ask-followup.js";
import type { AttemptCompletionOutput } from "../builtin/attempt-completion.js";
import { cleanupBrowser } from "../builtin/browser.js";
import type { DelegateAgentSignal } from "../builtin/delegate-agent.js";
import { SessionAgentsIntegration } from "../context/agents/session-integration.js";
import { type EvidencePack, EvidencePackSystem } from "../context/evidence/index.js";
import type { CostService } from "../cost/service.js";
import type { CostLimitsConfig } from "../cost/types-limits.js";
import { ErrorCode, VellumError } from "../errors/index.js";
import type { LLMLogger } from "../logger/llm-logger.js";
import type { Logger } from "../logger/logger.js";
import { DefaultPermissionChecker } from "../permission/checker.js";
import type { TrustPreset } from "../permission/types.js";
import type { PromptBuilder } from "../prompts/prompt-builder.js";
import {
  createAssistantMessage,
  createToolResultMessage,
  createUserMessage,
  LLM,
  type LLMStreamEvent,
  type SessionMessage,
  type SessionMessageMetadata,
  SessionParts,
  toModelMessages,
} from "../session/index.js";
import type { SessionImagePart } from "../session/message.js";
import { RetryAbortedError } from "../session/retry.js";
import type { SkillManager, SkillManagerOptions } from "../skill/manager.js";
import type { SkillConfig, SkillLoaded } from "../skill/types.js";
import { PauseSignal } from "../streaming/pause-signal.js";
import {
  StreamProcessor,
  type StreamProcessorConfig,
  type StreamProcessorHooks,
} from "../streaming/processor.js";
import type { TelemetryInstrumentor } from "../telemetry/instrumentor.js";
import {
  type ExecutionResult,
  type PermissionChecker,
  type PermissionDecision,
  PermissionDeniedError,
  ToolExecutor,
  ToolNotFoundError,
} from "../tool/index.js";
import { getToolsForMode, isToolAllowedForMode } from "../tool/mode-filter.js";
import { getToolInputSchema } from "../tool/schema.js";
import type { ToolContext } from "../types/tool.js";
import { splitToolImages } from "../vision/tool-images.js";
import { CancellationToken } from "./cancellation.js";
import { codeModeSurface, runCodeCell, type ToolMode } from "./code-mode.js";
import {
  type ContextIntegration,
  type ContextManageResult,
  type ContextManagerConfig,
  createContextIntegrationFromLoopConfig,
} from "./context-integration.js";
import { AgentContextManager } from "./context-manager.js";
import type { CostLimitIntegration } from "./cost-limit-integration.js";
import { AgentCostManager } from "./cost-manager.js";
import type { AgentLevel } from "./level.js";
import type { LLMLoopVerifier } from "./llm-loop-verifier.js";
import type { CombinedLoopResult } from "./loop-detection.js";
import { SimpleActivityTracker } from "./mode-switching.js";
import type { ModeConfig } from "./modes.js";
import { buildEnvironmentInfo, fromPromptBuilder } from "./prompt.js";
import { AgentRetryManager } from "./retry-manager.js";
import { AgentSkillsIntegration } from "./skills-integration.js";
import type { AgentState, StateContext } from "./state.js";
import { createStateContext, isValidTransition } from "./state.js";
import { AgentStreamHandler } from "./stream-handler.js";
import type {
  StreamingLoopConfig,
  StreamingLoopDetector,
  StreamingLoopResult,
} from "./streaming-loop-detector.js";
import { summarizeHistory } from "./summary-client.js";
import {
  type TerminationChecker,
  type TerminationContext,
  type TerminationLimits,
  TerminationReason,
  type TerminationResult,
} from "./termination.js";
import { AgentTerminationManager } from "./termination-manager.js";

/**
 * Configuration for the AgentLoop.
 */
export interface AgentUsageSource {
  providerType: string;
  model: string;
}

/** Delegated requests use the original session's budget and usage owners. */
export interface AgentSessionBudget {
  beforeRequest(signal: AbortSignal): Promise<TerminationReason | undefined>;
  recordUsage(usage: TokenUsage, source: AgentUsageSource): void;
}

export interface AgentLoopConfig {
  /** Prepare replacement project services without changing the live workspace. */
  prepareWorkspace?: (cwd: string) => Promise<{
    projectRoot?: string;
    promptBuilder: PromptBuilder;
    tools: ToolDefinition[];
    toolExecutor: ToolExecutor;
    orchestrator: OrchestratorCore;
    /** Commit must preserve the previous runtime if it fails. */
    commit: () => Promise<void>;
    /** Dispose an uncommitted replacement. */
    dispose: () => Promise<void>;
  }>;
  /** Persist receipt-complete history before advancing to another model turn. */
  onMessagesCheckpoint?: (messages: SessionMessage[], iterations: number) => Promise<void>;
  /** Session identifier */
  sessionId: string;
  /** Mode configuration */
  mode: ModeConfig;
  /** Provider type (e.g., 'anthropic', 'openai') */
  providerType: string;
  /** Model identifier */
  model: string;
  /** Current working directory */
  cwd: string;
  /** Project root directory */
  projectRoot?: string;
  /** Model-facing tool interface. Defaults to traditional function calls. */
  toolMode?: ToolMode;
  /** Inherited ceiling when a plugin command delegates work. */
  commandAllowedTools?: string[];
  /** Available tools for the agent */
  tools?: ToolDefinition[];
  /** Include workspace MCP tools as servers connect and disconnect. */
  includeMcpTools?: boolean;
  /** Tool executor for running tools (T014) */
  toolExecutor?: ToolExecutor;
  /** Permission checker for tool authorization (T015) */
  permissionChecker?: PermissionChecker;
  /** Enable extended thinking */
  thinking?: {
    enabled: boolean;
    budgetTokens?: number;
  };
  /**
   * Dynamic thinking config getter for runtime thinking state.
   * If provided, this is called at each LLM.stream() to get the effective
   * thinking configuration, enabling runtime toggling via /think command.
   * Falls back to static `thinking` config if not provided.
   *
   * @param modeExtendedThinking - The mode's extendedThinking setting
   * @returns Effective thinking config for the LLM call
   */
  getThinkingConfig?: (modeExtendedThinking?: boolean) => {
    enabled: boolean;
    budgetTokens?: number;
    reasoningEffort?: ReasoningEffort;
  };
  /** Maximum retry attempts for transient failures */
  maxRetries?: number;
  /** Timeout for individual operations in milliseconds */
  operationTimeout?: number;
  /** Termination limits for the agent loop (T021) */
  terminationLimits?: TerminationLimits;
  /** Logger instance for state transitions and debug output (T041) */
  logger?: Logger;
  /** LLM Logger for recording LLM requests/responses (T041) */
  llmLogger?: LLMLogger;
  /** Telemetry instrumentor for OpenTelemetry tracing (T042) */
  telemetryInstrumentor?: TelemetryInstrumentor;
  /** StreamProcessor configuration for unified stream handling (T042) */
  streamProcessor?: StreamProcessorConfig;
  /** StreamProcessor hooks for lifecycle events (T042) */
  streamProcessorHooks?: StreamProcessorHooks;
  /** Enable StreamProcessor for unified stream handling (T042) - defaults to false for backward compatibility */
  useStreamProcessor?: boolean;
  /** Subsession manager for spawning subagents (T048) */
  subsessionManager?: SubsessionManager;
  /** Orchestrator core for task delegation (T048) */
  orchestrator?: OrchestratorCore;
  /** Parent session ID if running in a subsession (T048) */
  parentSessionId?: string;
  sessionBudget?: AgentSessionBudget;
  /** Agent level for hierarchy constraints (T048) */
  agentLevel?: AgentLevel;
  /** Whether the session is interactive (enables interactive-only tools like ask_followup_question) */
  interactive?: boolean;
  /** Evidence Pack System for intelligent context gathering */
  evidencePackSystem?: EvidencePackSystem;
  /** Enable evidence pack system (default: true, set to false to disable) */
  enableEvidencePack?: boolean;
  /** Working set paths for evidence gathering */
  evidenceWorkingSet?: string[];
  /** Enable AGENTS.md protocol integration (optional, defaults to false) */
  enableAgentsIntegration?: boolean;
  /** Enable Skills System integration (T053) */
  enableSkillsIntegration?: boolean;
  /** Skill manager options for Skills System (T053) */
  skillManagerOptions?: SkillManagerOptions;
  /** Skill configuration for permissions and limits (T053) */
  skillConfig?: SkillConfig;
  /** Optional PromptBuilder for new prompt system (T029) */
  promptBuilder?: PromptBuilder;
  /** ModeManager for coding mode integration (T057) */
  modeManager?: import("./mode-manager.js").ModeManager;
  /**
   * Context management configuration (T403).
   * Enables automatic context window management with sliding window and compression.
   */
  contextManagement?: ContextManagerConfig["contextManagement"];
  /**
   * Maximum iterations for the agentic loop (T058).
   * When the agent executes tools, it will automatically re-invoke the LLM
   * to continue reasoning until:
   * - The LLM returns a text-only response (no tool calls)
   * - This limit is reached
   * - Cancellation is requested
   * - Permission is blocked
   * Omit to continue until completion, cancellation, or a progress/resource guard fires.
   */
  maxIterations?: number;
  /**
   * Enable automatic continuation after tool execution (T058).
   * When true, the agent will re-invoke the LLM after each tool execution
   * to continue reasoning. When false, the agent stops after first response.
   * @default true
   */
  continueAfterTools?: boolean;
  /**
   * Cost limits configuration for guardrails (Phase 35+).
   * When configured, tracks cost/requests and can pause for approval.
   */
  costLimits?: CostLimitsConfig;
  /**
   * CostService instance for cost tracking (Phase 35+).
   * Required if costLimits is configured.
   */
  costService?: CostService;
  /**
   * Enable parallel tool execution (T075).
   * When true, multiple tool calls are executed concurrently.
   * Note: Tools requiring user permission (ask) will still block.
   * @default false
   */
  parallelToolExecution?: boolean | "reads";
  /**
   * Maximum number of tools to execute concurrently (T075).
   * Only applies when parallelToolExecution is true.
   * @default 5
   */
  maxToolConcurrency?: number;
  /**
   * LLM-based loop verification configuration (T041).
   * When enabled, uses an LLM to verify borderline loop detections.
   */
  llmLoopVerification?: {
    /**
     * Enable LLM-based loop verification.
     * @default false
     */
    enabled: boolean;
    /**
     * Confidence threshold for trusting LLM verification results.
     * @default 0.9
     */
    confidenceThreshold?: number;
    /**
     * Number of turns between LLM verification checks.
     * @default 30
     */
    checkIntervalTurns?: number;
    /**
     * Maximum messages to include in verification analysis.
     * @default 20
     */
    maxHistoryMessages?: number;
  };
  /**
   * Streaming loop detection configuration.
   * Detects loops during streaming, not just after turn completion.
   */
  streamingLoopDetection?: {
    /**
     * Enable streaming loop detection.
     * @default false
     */
    enabled: boolean;
    /**
     * Configuration options for the streaming loop detector.
     */
    config?: StreamingLoopConfig;
    /**
     * Interrupt the stream when a loop is detected.
     * When true, aborts the stream and adds partial response to history.
     * @default false
     */
    interruptOnDetection?: boolean;
  };
}

/**
 * Events emitted by the AgentLoop.
 */
export interface AgentLoopEvents {
  modelFallback: [provider: string, model: string];
  workspaceChanged: [cwd: string];
  /** Emitted when state changes */
  stateChange: [from: AgentState, to: AgentState, context: StateContext];
  /** Emitted when an error occurs */
  error: [error: Error];
  /** Emitted when a message is received */
  message: [content: string];
  /** Emitted when the loop completes */
  complete: [];
  /** Emitted when text is streamed from LLM */
  text: [text: string];
  /** Emitted when thinking/reasoning is streamed from LLM */
  thinking: [text: string];
  /** Emitted when a tool call is received */
  toolCall: [id: string, name: string, input: Record<string, unknown>];
  /** Emitted when token usage is reported */
  usage: [usage: TokenUsage, source?: AgentUsageSource];
  /** Emitted when a tool execution starts (T014) */
  toolStart: [callId: string, name: string, input: Record<string, unknown>];
  /** Emitted when a tool execution completes (T014) */
  toolEnd: [callId: string, name: string, result: ExecutionResult];
  /** Emitted when permission is required for a tool (T015) */
  permissionRequired: [callId: string, name: string, input: Record<string, unknown>];
  /** Emitted when permission is granted (T015) */
  permissionGranted: [callId: string, name: string];
  /** Emitted when permission is denied (T015) */
  permissionDenied: [callId: string, name: string, reason: string];
  /** Emitted when the loop is terminated with reason (T021) */
  terminated: [reason: TerminationReason, result: TerminationResult];
  /** Emitted when loop detection finds a potential issue (T021) */
  loopDetected: [result: CombinedLoopResult];
  /** Emitted when streaming loop detection finds a potential issue during streaming */
  "streaming:loopDetected": [result: StreamingLoopResult];
  /** Emitted when a retry is attempted (T025) */
  retry: [attempt: number, error: Error, delay: number];
  /** Emitted when all retries are exhausted (T025) */
  retryExhausted: [error: Error, attempts: number];
  /** Emitted when agentic loop starts a new iteration (T058) */
  iterationStart: [iteration: number, maxIterations: number];
  /** Emitted when agentic loop continues after tool execution (T058) */
  iterationContinue: [iteration: number, toolCallCount: number];
  /** Steering is delivered only after the current response/tool receipts are committed. */
  steeringApplied: [messages: SessionMessage[]];
  steeringChanged: [count: number];
  /** Emitted when agentic loop reaches max iterations (T058) */
  maxIterationsReached: [iteration: number, maxIterations: number];
  /** Emitted when delegation to a subagent starts (T059) */
  delegationStart: [delegationId: string, agent: string, task: string];
  /** Emitted when delegation to a subagent completes (T059) */
  delegationComplete: [delegationId: string, agent: string, result: string];
  delegationUpdate: [update: DelegationUpdate];
  /** Emitted when text is streamed from a subagent (T059) */
  subagentText: [delegationId: string, agent: string, chunk: string];
  /** Emitted when a subagent executes a tool (T059) */
  subagentTool: [delegationId: string, agent: string, toolName: string];
  /** Emitted when context management modifies the message history (T403) */
  contextManaged: [result: ContextManageResult];
  /** Emitted when user input is required (GAP 1 fix - ask_followup_question) */
  "userPrompt:required": [prompt: { question: string; suggestions?: string[] }];
  /** Emitted when user responds to a prompt (GAP 1 fix - ask_followup_question) */
  "userPrompt:response": [response: string];
  /** Emitted when agent attempts completion (GAP 2 fix - attempt_completion) */
  "completion:attempted": [
    completion: { result: string; verified: boolean; verificationPassed?: boolean },
  ];
  /** Emitted when approaching a cost/request limit (Phase 35+) */
  "cost:warning": [
    event: { type: "cost" | "requests"; current: number; limit: number; percentUsed: number },
  ];
  /** Emitted when a cost/request limit is reached (Phase 35+) */
  "cost:limitReached": [
    event: { type: "cost" | "requests"; current: number; limit: number; requiresApproval: boolean },
  ];
  /** Emitted when awaiting user approval to continue past limit (Phase 35+) */
  "cost:awaitingApproval": [
    limits: {
      costUsed: number;
      costLimit?: number;
      requestsUsed: number;
      requestLimit?: number;
      percentUsed: number;
    },
  ];
  /** Emitted when auto-approval status changes (Phase 35+) */
  "autoApproval:statusChange": [
    status: {
      consecutiveRequests: number;
      requestLimit: number;
      consecutiveCost: number;
      costLimit: number;
      requestPercentUsed: number;
      costPercentUsed: number;
      limitReached: boolean;
      limitType?: "requests" | "cost";
    },
  ];
}

/**
 * Result of a single tool call execution (T075).
 * @internal
 */
interface SingleToolCallResult {
  images?: SessionImagePart[];
  id: string;
  name: string;
  result: string;
  isError: boolean;
  permissionBlocked: boolean;
  textOutput?: boolean;
}

/**
 * AgentLoop orchestrates the agent execution cycle.
 *
 * The loop manages:
 * - State machine transitions
 * - LLM streaming
 * - Tool execution with cancellation
 * - Error recovery and retries
 *
 * @example
 * ```typescript
 * const loop = new AgentLoop({
 *   sessionId: "session-123",
 *   mode: MODE_CONFIGS.code,
 * });
 *
 * loop.on("stateChange", (from, to, context) => {
 *   console.log(`State: ${from} -> ${to}`);
 * });
 *
 * await loop.run();
 * ```
 */
export class AgentLoop extends EventEmitter<AgentLoopEvents> {
  private readonly config: AgentLoopConfig;
  private state: AgentState;
  private context: StateContext;
  private cancellation: CancellationToken;
  private messages: SessionMessage[] = [];
  private readonly delegations = new Map<string, DelegationUpdate>();
  private abortController: AbortController | null = null;
  private lastTurnUsage: TokenUsage | null = null;

  /** Tool executor instance (T014) */
  private toolExecutor: ToolExecutor;

  /** Pending tool calls awaiting permission (T015) */
  private pendingPermission: {
    callId: string;
    name: string;
    input: Record<string, unknown>;
    resolve: (granted: boolean) => void;
  } | null = null;

  /** Termination manager for loop detection and termination logic (Step 5 refactor) */
  private readonly terminationManager: AgentTerminationManager;

  /** Retry manager for error handling and backoff (Step 6 refactor) */
  private readonly retryManager: AgentRetryManager;

  /** Logger instance for state transitions (T041) */
  private readonly logger?: Logger;

  /** LLM Logger for request/response logging (T041) */
  private readonly llmLogger?: LLMLogger;

  /** Telemetry instrumentor for OpenTelemetry tracing (T042) */
  private readonly telemetryInstrumentor?: TelemetryInstrumentor;

  /** Current LLM request ID for correlation (T041) */
  private currentRequestId?: string;

  /** Timer for LLM request duration tracking (T041) */
  private llmRequestStartTime?: number;

  /** StreamProcessor for unified stream handling (T042) */
  private readonly streamProcessor?: StreamProcessor;

  /** Whether to use StreamProcessor (T042) */
  private readonly useStreamProcessor: boolean;

  /** AGENTS.md integration for tool filtering and prompt sections */
  private agentsIntegration?: SessionAgentsIntegration;

  /** Skills integration for loading, matching, and prompt building (T053) */
  private readonly skillsIntegration: AgentSkillsIntegration;
  private workspaceSwitchPending = false;
  private agentsInitialization?: Promise<void>;

  /** ModeManager for coding mode integration (T057) */
  private readonly modeManager?: import("./mode-manager.js").ModeManager;

  /** Current iteration count for the agentic loop (T058) */
  private iterationCount = 0;
  private activeRun: Promise<void> | undefined;
  private commandTools?: Set<string>;
  private pendingSteering: SessionMessage[] = [];
  private streamRequestActive = false;
  private steeringInterrupted = false;
  private nextIterationRequested = false;
  private lastTruncatedText = "";
  private interactionQueue: Promise<void> = Promise.resolve();
  private costApprovalDenied = false;
  private requestBudgetQueue: Promise<void> = Promise.resolve();
  private budgetStopReason?: TerminationReason;

  /** Pending user prompt awaiting response (GAP 1 fix) */
  private pendingUserPrompt: {
    question: string;
    suggestions?: string[];
    resolve: (response: string) => void;
  } | null = null;

  /** Stream handler for processing LLM streams (Step 7 refactor) */
  private readonly streamHandler: AgentStreamHandler;

  /** Pause signal for controlling stream flow */
  private readonly pauseSignal: PauseSignal;

  /** Flag to signal completion was attempted (GAP 2 fix) */
  private completionAttempted = false;

  /** Maximum iterations allowed for the agentic loop (T058) */
  private readonly maxIterations: number;

  /** Whether to continue after tool execution (T058) */
  private readonly continueAfterTools: boolean;

  /** Context integration for automatic context management (T403) */
  private contextIntegration?: ContextIntegration;

  /** Context manager for public context operations (T403) */
  private readonly contextManager: AgentContextManager;

  /** Cost manager for guardrails (Phase 35+) */
  private readonly costManager: AgentCostManager;

  /** Evidence Pack System for intelligent context gathering */
  private evidencePackSystem?: EvidencePackSystem;
  private evidenceCache?: { user: SessionMessage; system: EvidencePackSystem; section: string };

  constructor(config: AgentLoopConfig) {
    super();
    this.config = config;
    this.logger = config.logger;
    this.state = "idle";
    this.context = createStateContext(config.sessionId);
    this.cancellation = new CancellationToken();

    // Initialize agentic loop settings (T058)
    this.maxIterations = config.maxIterations ?? Number.POSITIVE_INFINITY;
    if (this.maxIterations <= 0 || Number.isNaN(this.maxIterations)) {
      throw new Error("maxIterations must be a positive number");
    }
    if (
      config.maxToolConcurrency !== undefined &&
      (!Number.isInteger(config.maxToolConcurrency) || config.maxToolConcurrency < 1)
    ) {
      throw new Error("maxToolConcurrency must be a positive integer");
    }
    this.continueAfterTools = config.continueAfterTools ?? true;

    // Initialize tool executor (T014)
    this.toolExecutor =
      config.toolExecutor ??
      new ToolExecutor({
        permissionChecker: config.permissionChecker,
      });

    // Initialize termination manager (Step 5 refactor - extracted from AgentLoop)
    this.terminationManager = new AgentTerminationManager(
      {
        terminationLimits: config.terminationLimits,
        llmLoopVerification: config.llmLoopVerification,
        streamingLoopDetection: config.streamingLoopDetection,
      },
      {
        logger: this.logger,
        getMessages: () => this.messages,
        isCancelled: () => this.cancellation.isCancelled,
        emitTerminated: (reason, result) => this.emit("terminated", reason, result),
        emitLoopDetected: (result) => this.emit("loopDetected", result),
        emitStreamingLoopDetected: (result) => this.emit("streaming:loopDetected", result),
      }
    );

    // Initialize retry manager (Step 6 refactor - extracted from AgentLoop)
    this.retryManager = new AgentRetryManager({
      config: {
        maxRetries: config.maxRetries ?? 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
      },
      logger: this.logger,
      getCancellationToken: () => this.cancellation,
      emitRetryAttempt: (attempt, error, delay) => this.emit("retry", attempt, error, delay),
      emitRetryExhausted: (error, attempts) => this.emit("retryExhausted", error, attempts),
    });

    // Initialize logger and telemetry (T041, T042)
    this.llmLogger = config.llmLogger;
    this.telemetryInstrumentor = config.telemetryInstrumentor;

    // Initialize StreamProcessor for unified stream handling (T042)
    this.useStreamProcessor = config.useStreamProcessor ?? false;
    if (this.useStreamProcessor) {
      this.streamProcessor = new StreamProcessor(config.streamProcessor);
      if (config.streamProcessorHooks) {
        this.streamProcessor.setHooks(config.streamProcessorHooks);
      }
      // Note: UI events are handled by streamHandler.handleUiEvent()
    }

    // Initialize pause signal for stream flow control
    this.pauseSignal = new PauseSignal();

    // Initialize stream handler (Step 7 refactor - extracted from AgentLoop)
    this.streamHandler = new AgentStreamHandler(
      { useStreamProcessor: this.useStreamProcessor },
      {
        streamProcessor: this.streamProcessor,
        logger: this.logger,
        isCancelled: () => this.cancellation.isCancelled,
        isPaused: () => this.pauseSignal.isPaused(),
        waitForResume: () => this.pauseSignal.waitIfPaused(),
        emitText: (text) => this.emit("text", text),
        emitThinking: (text) => this.emit("thinking", text),
        emitToolCall: (id, name, input) => this.emit("toolCall", id, name, input),
        emitError: (err) => this.emit("error", err),
        recordUsage: (usage) => this.recordUsage(usage),
        checkStreamingLoop: (event) => {
          const detector = this.terminationManager.getStreamingLoopDetector();
          if (!detector) return { detected: false };
          const result = detector.addAndCheck(event);
          if (result.detected) {
            this.emit("streaming:loopDetected", result);
            this.logger?.warn("Streaming loop detected", {
              type: result.type,
              evidence: result.evidence,
              confidence: result.confidence,
            });
            const interrupt = this.terminationManager.shouldInterruptOnStreamingLoop();
            if (interrupt) this.abortController?.abort();
            return { detected: interrupt, result };
          }
          return { detected: false };
        },
      }
    );

    // Wire up StreamProcessor UI events to stream handler
    if (this.streamProcessor) {
      this.streamProcessor.setUiHandler((event) => this.streamHandler.handleUiEvent(event));
    }

    // Initialize AGENTS.md integration if enabled
    if (config.enableAgentsIntegration && config.cwd) {
      this.agentsIntegration = new SessionAgentsIntegration({
        allowAllIfNoConfig: true, // Don't break existing behavior if no AGENTS.md found
      });
      this.agentsIntegration.on("error", (error) => {
        this.logger?.warn("AGENTS.md watcher error", { error });
      });
      // Initialize asynchronously - errors are logged but don't fail construction
      this.agentsInitialization = this.agentsIntegration
        .initialize(config.cwd)
        .then(() => {
          this.logger?.debug("AGENTS.md integration initialized", {
            hasConfig: this.agentsIntegration?.getConfig() !== null,
          });
        })
        .catch((error) => {
          this.logger?.warn("Failed to initialize AGENTS.md integration", { error });
          // Clear integration on failure to avoid partial state
          this.agentsIntegration = undefined;
        });
    }

    // Initialize Skills System integration (T053)
    this.skillsIntegration = new AgentSkillsIntegration(
      {
        enabled: config.enableSkillsIntegration ?? false,
        cwd: config.cwd,
        skillManagerOptions: config.skillManagerOptions,
        skillConfig: config.skillConfig,
        providerType: config.providerType,
        model: config.model,
        modeName: config.mode?.name,
      },
      {
        logger: this.logger,
        getMessages: () => this.messages,
      }
    );

    // Initialize skills asynchronously if enabled
    if (config.enableSkillsIntegration && config.cwd) {
      this.skillsIntegration.initialize().catch((error) => {
        this.logger?.warn("Failed to initialize Skills System", { error });
      });
    }

    // Initialize Evidence Pack System (enabled by default)
    if (config.enableEvidencePack !== false) {
      this.evidencePackSystem =
        config.evidencePackSystem ??
        new EvidencePackSystem({
          workspaceRoot: config.cwd || process.cwd(),
          contextWindow: 128000, // Default context window size
          tokenBudget: 4000, // Reserve budget for evidence
        });
    }

    // Initialize ModeManager integration if provided (T057)
    this.modeManager = config.modeManager;
    if (this.modeManager) {
      // Listen for mode changes to update internal state
      this.modeManager.on("mode-changed", (event) => {
        if (!this.activeRun)
          this.config.mode = this.modeManager?.getModeConfig(event.currentMode) ?? this.config.mode;
        this.logger?.debug("Mode changed via ModeManager", {
          previousMode: event.previousMode,
          currentMode: event.currentMode,
        });
      });
    }

    // Initialize Context Management integration if enabled (T403)
    if (config.contextManagement?.enabled) {
      this.contextIntegration = createContextIntegrationFromLoopConfig(
        config.model,
        {
          ...config.contextManagement,
          compressionClient: config.contextManagement.compressionClient ?? {
            summarize: async (messages, prompt) => {
              const signal = this.abortController?.signal ?? this.cancellation.signal;
              const budget = this.config.sessionBudget;
              const stop = await (budget
                ? budget.beforeRequest(signal)
                : this.reserveSessionRequest(signal));
              if (stop) {
                this.recordBudgetStop(stop);
                throw new Error(`Context summary stopped: ${stop}`);
              }
              const { providerType, model, sessionId } = this.config;
              return summarizeHistory(
                messages,
                prompt,
                { providerType, model, sessionId, signal },
                (usage) => {
                  if (budget) budget.recordUsage(usage, { providerType, model });
                  else this.recordDelegatedUsage(usage, { providerType, model });
                }
              );
            },
          },
        },
        this.logger,
        config.providerType
      );
      this.logger?.debug("Context management integration initialized", {
        model: config.model,
        enabled: true,
      });
    }

    // Initialize context manager for public API (T403)
    this.contextManager = new AgentContextManager({
      contextIntegration: this.contextIntegration,
      logger: this.logger,
      getMessages: () => this.messages,
      setMessages: (messages) => {
        this.messages = messages;
      },
      emitContextManaged: (result) => this.emit("contextManaged", result),
    });

    // Initialize Cost Manager (Phase 35+)
    this.costManager = new AgentCostManager(
      {
        integrationConfig:
          config.costLimits && config.costService
            ? {
                costService: config.costService,
                limits: config.costLimits,
                providerType: config.providerType,
                model: config.model,
                logger: this.logger,
              }
            : undefined,
        logger: this.logger,
      },
      {
        onCostWarning: (event) => this.emit("cost:warning", event),
        onCostLimitReached: (event) => this.emit("cost:limitReached", event),
        onCostAwaitingApproval: (limits) => this.emit("cost:awaitingApproval", limits),
      }
    );

    // Note: LLM Loop Verifier is lazy-initialized when first needed
    // via setLLMLoopVerifier() method, as it requires an LLMProvider instance.
    // The config.llmLoopVerification settings are stored for later use.
  }

  /**
   * Returns the current agent state.
   */
  getState(): AgentState {
    return this.state;
  }

  /**
   * Returns the current state context.
   */
  getContext(): StateContext {
    return this.context;
  }

  /**
   * Returns the cancellation token.
   */
  getCancellationToken(): CancellationToken {
    return this.cancellation;
  }

  /**
   * Returns the loop configuration.
   */
  getConfig(): AgentLoopConfig {
    return this.config;
  }

  /** Update an idle runtime; a different session ID starts an isolated conversation. */
  updateRuntimeConfig(
    update: Partial<
      Pick<
        AgentLoopConfig,
        "providerType" | "model" | "mode" | "promptBuilder" | "sessionId" | "toolMode"
      >
    >
  ): void {
    if (this.activeRun || !["idle", "terminated", "recovering"].includes(this.state)) {
      throw new Error(
        "Cannot change the assistant configuration while a task is running. Stop or finish the current task first."
      );
    }
    const providerType = update.providerType ?? this.config.providerType;
    const model = update.model ?? this.config.model;
    if (!providerType.trim() || !model.trim())
      throw new Error("Provider and model must not be empty");
    if (update.sessionId !== undefined && update.sessionId !== this.config.sessionId) {
      this.replaceSession(update.sessionId, []);
    }
    this.applyModel(providerType, model);
    Object.assign(this.config, update, { providerType, model });
    if (update.sessionId) this.context.sessionId = update.sessionId;
  }

  getWorkingDirectory(): string {
    return this.config.cwd;
  }

  getRuntimeSessionId(): string {
    return this.config.sessionId;
  }

  /** Replace an idle conversation atomically; changing its ID alone must never retain history. */
  replaceSession(sessionId: string, messages: readonly SessionMessage[]): void {
    if (!sessionId.trim()) throw new Error("Session ID must not be empty");
    if (this.activeRun || !["idle", "terminated", "recovering"].includes(this.state)) {
      throw new Error("Finish or stop the current task before switching sessions");
    }
    this.clearDelegations();
    if (this.config.sessionId !== sessionId) {
      void cleanupBrowser(this.config.sessionId);
      if (this.config.permissionChecker instanceof DefaultPermissionChecker)
        this.config.permissionChecker.sessionManager.clear();
    }
    this.config.sessionId = sessionId;
    this.messages = [...messages];
    this.pendingSteering = [];
    this.context = createStateContext(sessionId);
    this.cancellation = new CancellationToken();
    this.abortController = null;
    this.lastTurnUsage = null;
    this.currentRequestId = undefined;
    this.llmRequestStartTime = undefined;
    this.streamRequestActive = false;
    this.steeringInterrupted = false;
    this.nextIterationRequested = false;
    this.lastTruncatedText = "";
    this.completionAttempted = false;
    this.budgetStopReason = undefined;
    this.costApprovalDenied = false;
    this.pauseSignal.reset();
    this.streamHandler.resetState();
    this.streamProcessor?.reset();
    this.contextIntegration?.reset();
    this.contextIntegration?.updateModel?.(this.config.model, this.config.providerType);
    this.skillsIntegration.setActiveSkills([]);
    this.resetIterationCount();
    this.resetTerminationTracking();
    this.resetRetryCounter();
    this.resetAutoApprovalCounters();
    // Preserve cumulative cost/request guardrails; a session switch cannot bypass them.
    if (this.state !== "idle") this.transitionTo("idle");
    this.emit("steeringChanged", 0);
  }

  /** Called only by an isolated parent tool invocation, after normal permission checks. */
  private async switchWorkspace(path: string, signal: AbortSignal): Promise<string> {
    if (!this.config.prepareWorkspace)
      throw new Error("This runtime does not support workspace switching");
    if (this.config.parentSessionId || (this.config.agentLevel ?? 0) > 0)
      throw new Error("Only the primary agent can switch workspaces");
    if (this.workspaceSwitchPending) throw new Error("A workspace switch is already in progress");
    if (
      this.getDelegations().some((entry) => ["queued", "running", "waiting"].includes(entry.status))
    )
      throw new Error("Finish or stop delegated work before switching workspaces");
    this.workspaceSwitchPending = true;
    let replacement:
      | Awaited<ReturnType<NonNullable<AgentLoopConfig["prepareWorkspace"]>>>
      | undefined;
    let agents: SessionAgentsIntegration | undefined;
    let committed = false;
    try {
      const cwd = await realpath(resolve(this.config.cwd, path));
      if (!(await stat(cwd)).isDirectory())
        throw new Error("Workspace must be an existing directory");
      if (cwd === this.config.cwd) return cwd;
      await this.agentsInitialization;
      if (this.config.enableAgentsIntegration) {
        agents = new SessionAgentsIntegration({ allowAllIfNoConfig: true });
        agents.on("error", (error) => this.logger?.warn("AGENTS.md watcher error", { error }));
        await agents.initialize(cwd);
      }
      replacement = await this.config.prepareWorkspace(cwd);
      if (this.cancellation.isCancelled || signal.aborted)
        throw new Error("Workspace switch cancelled");
      await replacement.commit();
      committed = true;
      const oldAgents = this.agentsIntegration;
      this.agentsIntegration = agents;
      if (this.config.permissionChecker instanceof DefaultPermissionChecker)
        this.config.permissionChecker.sessionManager.clear();
      this.config.cwd = cwd;
      this.config.projectRoot = replacement.projectRoot ?? cwd;
      this.config.promptBuilder = replacement.promptBuilder;
      this.config.tools = replacement.tools;
      this.config.orchestrator = replacement.orchestrator;
      this.config.toolExecutor = replacement.toolExecutor;
      this.toolExecutor = replacement.toolExecutor;
      this.delegations.clear();
      if (this.config.enableEvidencePack !== false) {
        this.evidencePackSystem = new EvidencePackSystem({
          workspaceRoot: cwd,
          contextWindow: 128000,
          tokenBudget: 4000,
        });
      }
      // Wait for the previous skill initialization before publishing the new project manager.
      await this.skillsIntegration
        .setWorkspace(cwd)
        .catch((error) => this.logger?.warn("Failed to reload workspace skills", { error }));
      await oldAgents
        ?.dispose()
        .catch((error) =>
          this.logger?.warn("Failed to dispose previous project watcher", { error })
        );
      this.emit("workspaceChanged", cwd);
      return cwd;
    } finally {
      if (!committed) {
        await agents?.dispose().catch(() => {});
        await replacement?.dispose().catch(() => {});
      }
      this.workspaceSwitchPending = false;
    }
  }

  private applyModel(providerType: string, model: string): void {
    if (this.config.model === model && this.config.providerType === providerType) return;
    this.contextIntegration?.updateModel?.(model, providerType);
    this.costManager.getIntegration()?.setModel(providerType, model);
    Object.assign(this.config, { providerType, model });
  }

  setModel(providerType: string, model: string): void {
    this.updateRuntimeConfig({ providerType, model });
  }

  /**
   * Returns the conversation messages.
   */
  getMessages(): SessionMessage[] {
    return [...this.messages, ...this.pendingSteering];
  }

  getDelegations(): readonly DelegationUpdate[] {
    return Array.from(this.delegations.values(), (update) => ({ ...update }));
  }

  clearDelegations(): void {
    if (
      Array.from(this.delegations.values()).some((entry) =>
        ["queued", "running", "waiting"].includes(entry.status)
      )
    ) {
      throw new Error("Cannot switch sessions while delegated work is running");
    }
    this.delegations.clear();
  }

  private updateDelegation(update: DelegationUpdate): void {
    this.delegations.set(update.id, update);
    // Keep active work, but do not retain an unbounded UI transcript.
    const terminal = Array.from(this.delegations.values()).filter((entry) =>
      ["completed", "failed", "cancelled", "interrupted"].includes(entry.status)
    );
    for (const entry of terminal.slice(0, Math.max(0, terminal.length - 100))) {
      this.delegations.delete(entry.id);
    }
    this.emit("delegationUpdate", { ...update });
  }

  /** Queue an instruction without interrupting an in-flight tool or resetting task budgets. */
  steer(message: SessionMessage): void {
    if (message.role !== "user") throw new Error("Steering requires a user message");
    if (this.state === "shutdown") throw new Error("Cannot steer a shutdown agent");
    this.pendingSteering.push(this.withCommandScope(message));
    if (this.streamRequestActive && !this.cancellation.isCancelled) {
      this.steeringInterrupted = true;
      this.abortController?.abort();
      if (this.pauseSignal.isPaused()) this.resume();
    }
    this.emit("steeringChanged", this.pendingSteering.length);
  }

  private withCommandScope(message: SessionMessage): SessionMessage {
    if (!this.commandTools) return message;
    return {
      ...message,
      metadata: {
        ...message.metadata,
        extra: { ...message.metadata.extra, commandAllowedTools: [...this.commandTools] },
      },
    };
  }

  getPendingSteeringCount(): number {
    return this.pendingSteering.length;
  }

  private applySteering(count = this.pendingSteering.length): void {
    if (this.pendingSteering.length === 0 || count === 0) return;
    const messages = this.pendingSteering.splice(0, count);
    this.messages.push(...messages);
    this.completionAttempted = false;
    this.resetAutoApprovalCounters();
    this.emit("steeringApplied", messages);
    this.emit("steeringChanged", this.pendingSteering.length);
  }

  private finishSteeredResponse(): void {
    const partial = this.streamHandler.getState();
    const parts: import("../session/index.js").SessionMessagePart[] = [];
    if (partial.accumulatedReasoning.trim())
      parts.push(SessionParts.reasoning(partial.accumulatedReasoning));
    if (partial.accumulatedText.trim()) parts.push(SessionParts.text(partial.accumulatedText));
    // Incomplete provider replay metadata must not resurrect undispatched tool calls.
    if (parts.length > 0) this.messages.push(createAssistantMessage(parts));
    this.steeringInterrupted = false;
    this.transitionTo("idle");
    this.nextIterationRequested = true;
  }

  /**
   * Adds a message to the conversation.
   *
   * If this is a user message, resets auto-approval counters to ensure
   * the user stays engaged with the agent's actions (safety measure).
   */
  addMessage(message: SessionMessage, options?: { steeringBefore?: number }): void {
    if (message.role === "user" && !this.activeRun) this.applySteering(options?.steeringBefore);
    this.messages.push(message);

    // Reset auto-approval counters on user message for safety
    if (message.role === "user") {
      this.resetAutoApprovalCounters();
      if (!this.activeRun && this.state !== "shutdown") {
        this.budgetStopReason = undefined;
        this.resetIterationCount();
        this.resetTerminationTracking();
        this.resetRetryCounter();
        if (this.cancellation.isCancelled) this.cancellation = new CancellationToken();
        if (this.state !== "idle") this.transitionTo("idle");
      }
    }
  }

  /**
   * Resets auto-approval counters on user interaction.
   *
   * This is a safety measure to ensure the user stays engaged with
   * the agent's autonomous actions. Called automatically when a user
   * message is added.
   *
   * @example
   * ```typescript
   * // Manual reset (if needed)
   * loop.resetAutoApprovalCounters();
   * ```
   */
  resetAutoApprovalCounters(): void {
    const checker = this.config.permissionChecker;
    if (checker instanceof DefaultPermissionChecker) {
      const handler = checker.autoApprovalHandler;
      handler.resetOnUserMessage();

      // Emit status update
      const state = handler.getState();
      this.emit("autoApproval:statusChange", {
        consecutiveRequests: state.consecutiveRequests,
        requestLimit: state.requestLimit,
        consecutiveCost: state.consecutiveCost,
        costLimit: state.costLimit,
        requestPercentUsed: state.requestPercentUsed,
        costPercentUsed: state.costPercentUsed,
        limitReached: state.requestLimitReached || state.costLimitReached,
        limitType: state.requestLimitReached
          ? "requests"
          : state.costLimitReached
            ? "cost"
            : undefined,
      });

      this.logger?.debug("Auto-approval counters reset on user interaction", state);
    }
  }

  /**
   * Gets the current auto-approval status.
   *
   * @returns Auto-approval state or null if not using DefaultPermissionChecker
   */
  getAutoApprovalStatus(): import("../permission/auto-approval.js").AutoApprovalState | null {
    const checker = this.config.permissionChecker;
    if (checker instanceof DefaultPermissionChecker) {
      return checker.autoApprovalHandler.getState();
    }
    return null;
  }

  /**
   * Manually compact/condense the context (T403).
   *
   * This can be triggered via /condense command to force context
   * window optimization without waiting for automatic triggers.
   *
   * @returns Result of the context management operation, or null if not enabled
   */
  async compactContext(): Promise<ContextManageResult | null> {
    return this.contextManager.compactContext();
  }

  /**
   * Get the current context state (T403).
   *
   * @returns Current context state or null if context management is disabled
   */
  getContextState(): import("../context/types.js").ContextState | null {
    return this.contextManager.getContextState();
  }

  /**
   * Check if context management is enabled (T403).
   *
   * @returns true if context management is enabled and active
   */
  isContextManagementEnabled(): boolean {
    return this.contextManager.isContextManagementEnabled();
  }

  /**
   * Gets the ModeManager instance if configured (T057).
   *
   * @returns The ModeManager instance or undefined
   */
  getModeManager(): import("./mode-manager.js").ModeManager | undefined {
    return this.modeManager;
  }

  /**
   * Get tools filtered by current coding mode (T057).
   *
   * If a ModeManager is configured, filters the available tools
   * to only those allowed for the current mode.
   * Falls back to all configured tools if no ModeManager.
   *
   * @returns Filtered tool definitions for current mode
   */
  private getFilteredTools(): ToolDefinition[] | undefined {
    // No tools configured, return undefined
    if (!this.config.tools) {
      return undefined;
    }

    const currentMode =
      this.modeManager?.getCurrentMode() ??
      ("codingMode" in this.config.mode ? this.config.mode.codingMode : undefined);
    const tools = this.config.includeMcpTools
      ? [
          ...this.config.tools.filter((tool) => !tool.name.startsWith("mcp:")),
          ...this.toolExecutor
            .listTools()
            .filter(({ definition }) => definition.kind === "mcp" && definition.enabled !== false)
            .map(({ definition }) => ({
              name: definition.name,
              description: definition.description,
              inputSchema: getToolInputSchema(definition),
            })),
        ]
      : this.config.tools;
    const configuredTools = tools.filter(
      (tool) =>
        (!this.commandTools || this.commandTools.has(tool.name)) &&
        (tool.name !== "switch_workspace" ||
          (!!this.config.prepareWorkspace &&
            !this.config.parentSessionId &&
            (this.config.agentLevel ?? 0) === 0)) &&
        (tool.name !== "attempt_completion" || currentMode === "orch") &&
        (tool.name !== "bash" || process.platform !== "win32") &&
        (tool.name !== "ask_followup_question" || this.config.interactive === true)
    );

    // No ModeManager, use the configured workflow and tools.
    if (!this.modeManager) {
      return configuredTools;
    }

    // Get current mode and allowed tools
    const managedMode = this.modeManager.getCurrentMode();
    const interactive = this.config.interactive ?? false;
    const allowedToolNames = new Set(getToolsForMode(managedMode, { interactive }));

    // Filter tools by allowed names and session capabilities
    const filtered = configuredTools.filter(
      (tool) =>
        allowedToolNames.has(tool.name) ||
        (tool.name.startsWith("mcp:") && isToolAllowedForMode(tool.name, managedMode).allowed)
    );

    return filtered;
  }

  /**
   * Get the effective thinking configuration for LLM calls.
   *
   * Uses the dynamic `getThinkingConfig` callback if provided,
   * falling back to the static `thinking` config.
   *
   * This enables runtime toggling of thinking mode via /think command,
   * merging global state with mode's extendedThinking setting.
   *
   * @returns Effective thinking config for LLM.stream()
   * @private
   */
  private getEffectiveThinkingConfig():
    | {
        enabled: boolean;
        budgetTokens?: number;
      }
    | undefined {
    // Use dynamic getter if provided (enables runtime /think toggling)
    if (this.config.getThinkingConfig) {
      const modeExtendedThinking = this.config.mode.extendedThinking;
      return this.config.getThinkingConfig(modeExtendedThinking);
    }

    // Fall back to static config
    return this.config.thinking;
  }

  /**
   * Processes a user message through the ModeManager handler (T057).
   *
   * If a ModeManager is configured, this method delegates message processing
   * to the active mode's handler, enabling mode-specific behavior.
   *
   * @param content - The user message content
   * @returns Handler result or undefined if no ModeManager configured
   */
  async processUserMessage(
    content: string
  ): Promise<import("./mode-handlers/types.js").HandlerResult | undefined> {
    if (!this.modeManager) {
      return undefined;
    }

    const message: import("./mode-handlers/types.js").UserMessage = {
      content,
      timestamp: Date.now(),
    };

    const result = await this.modeManager.processMessage(message);

    this.logger?.debug("Processed message through ModeManager", {
      mode: this.modeManager.getCurrentMode(),
      shouldContinue: result.shouldContinue,
      requiresCheckpoint: result.requiresCheckpoint,
    });

    return result;
  }

  /**
   * Updates the termination context with new token usage (T021).
   * Delegates to TerminationManager.
   */
  updateTokenUsage(usage: TokenUsage): void {
    this.terminationManager.recordTokenUsage(usage);
  }

  private normalizeUsage(usage: TokenUsage): TokenUsage {
    const normalized: TokenUsage = {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
    };

    if (usage.thinkingTokens !== undefined) {
      normalized.thinkingTokens = usage.thinkingTokens;
    }
    if (usage.cacheReadTokens !== undefined) {
      normalized.cacheReadTokens = usage.cacheReadTokens;
    }
    if (usage.cacheWriteTokens !== undefined) {
      normalized.cacheWriteTokens = usage.cacheWriteTokens;
    }

    return normalized;
  }

  private recordUsage(rawUsage: TokenUsage): void {
    const usage = this.normalizeUsage(rawUsage);

    this.lastTurnUsage = usage;
    this.updateTokenUsage(usage);

    // Emit usage statistics (including thinkingTokens for extended thinking models)
    this.emit("usage", usage);

    // Track usage with cost manager (Phase 35+)
    if (this.config.sessionBudget) {
      this.config.sessionBudget.recordUsage(usage, {
        providerType: this.config.providerType,
        model: this.config.model,
      });
    } else {
      this.costManager.trackUsage(usage, undefined, true);
    }
  }

  private recordDelegatedUsage(usage: TokenUsage, source: AgentUsageSource): void {
    this.terminationManager.recordTokenUsage(usage, false);
    this.costManager.trackUsage(usage, source, true);
    this.emit("usage", usage, source);
  }

  private recordBudgetStop(reason: TerminationReason): void {
    if (this.budgetStopReason === reason) return;
    this.budgetStopReason = reason;
    this.emit("terminated", reason, {
      shouldTerminate: true,
      reason,
      metadata: { stepsExecuted: this.iterationCount },
    });
  }

  /** Serialize check/reserve, including approvals, without a second usage counter. */
  private reserveSessionRequest(signal: AbortSignal): Promise<TerminationReason | undefined> {
    const request = this.requestBudgetQueue.then(async () => {
      if (signal.aborted || this.cancellation.isCancelled) return TerminationReason.CANCELLED;
      if (this.budgetStopReason) return this.budgetStopReason;
      const resources = this.terminationManager.checkResourceLimits();
      if (resources.shouldTerminate && resources.reason) {
        this.recordBudgetStop(resources.reason);
        return resources.reason;
      }
      const integration = this.costManager.getIntegration();
      if (integration?.shouldPauseForApproval()) {
        const onAbort = () => integration.denyApproval();
        signal.addEventListener("abort", onAbort, { once: true });
        const unregister = this.cancellation.onCancel(onAbort);
        let approved = false;
        try {
          approved =
            !this.costApprovalDenied &&
            this.listenerCount("cost:awaitingApproval") > 0 &&
            (await integration.waitForApproval());
        } finally {
          unregister();
          signal.removeEventListener("abort", onAbort);
        }
        if (signal.aborted || this.cancellation.isCancelled) return TerminationReason.CANCELLED;
        if (!approved || this.costApprovalDenied) {
          this.recordBudgetStop(TerminationReason.COST_LIMIT);
          return TerminationReason.COST_LIMIT;
        }
      }
      // Other workers can consume tokens, or the deadline can pass, during approval.
      // Extending a dollar/request limit must not override those independent limits.
      const currentResources = this.terminationManager.checkResourceLimits();
      if (currentResources.shouldTerminate && currentResources.reason) {
        this.recordBudgetStop(currentResources.reason);
        return currentResources.reason;
      }
      integration?.startRequest();
      return undefined;
    });
    this.requestBudgetQueue = request.then(
      () => undefined,
      () => undefined
    );
    return request;
  }

  private buildAssistantMetadata(): Partial<Omit<SessionMessageMetadata, "createdAt">> {
    const metadata: Partial<Omit<SessionMessageMetadata, "createdAt">> = {
      model: this.config.model,
      provider: this.config.providerType,
      providerMetadata: this.streamHandler.getState().providerMetadata,
    };

    if (this.lastTurnUsage) {
      const tokens: NonNullable<SessionMessageMetadata["tokens"]> = {
        input: this.lastTurnUsage.inputTokens,
        output: this.lastTurnUsage.outputTokens,
      };

      if (this.lastTurnUsage.thinkingTokens !== undefined) {
        tokens.reasoning = this.lastTurnUsage.thinkingTokens;
      }
      if (this.lastTurnUsage.cacheReadTokens !== undefined) {
        tokens.cacheRead = this.lastTurnUsage.cacheReadTokens;
      }
      if (this.lastTurnUsage.cacheWriteTokens !== undefined) {
        tokens.cacheWrite = this.lastTurnUsage.cacheWriteTokens;
      }

      metadata.tokens = tokens;
    }

    return metadata;
  }

  /**
   * Records a tool call for loop detection (T021).
   * Delegates to TerminationManager.
   */
  recordToolCall(id: string, name: string, input: Record<string, unknown>): void {
    this.terminationManager.recordToolCall(id, name, input);
  }

  /**
   * Records tool execution for termination tracking.
   * Delegates to TerminationManager.
   */
  recordToolExecution(tool: { id: string; name: string; input: Record<string, unknown> }): void {
    this.terminationManager.recordToolExecution(tool);
  }

  /**
   * Records an LLM response for stuck detection (T021).
   * Delegates to TerminationManager.
   */
  recordResponse(text: string): void {
    this.terminationManager.recordResponse(text);
  }

  /**
   * Records a stuck state from an assistant message.
   * Delegates to TerminationManager.
   */
  recordStuckState(assistantMessage: string): void {
    this.terminationManager.recordStuckState(assistantMessage);
  }

  /**
   * Records token usage for loop detection.
   * Delegates to TerminationManager.
   */
  recordTokenUsage(tokens: TokenUsage): void {
    this.terminationManager.recordTokenUsage(tokens);
  }

  /**
   * Gets the last assistant token usage.
   * Delegates to TerminationManager.
   */
  getLastAssistantTokens(): TokenUsage | undefined {
    return this.terminationManager.getLastAssistantTokens();
  }

  /**
   * Gets the current loop state.
   * Delegates to TerminationManager.
   */
  getLoopState(): CombinedLoopResult | undefined {
    return this.terminationManager.getLoopState();
  }

  /**
   * Checks termination conditions and emits event if triggered (T021).
   * Delegates to TerminationManager.
   *
   * @returns TerminationResult indicating whether to terminate
   */
  checkTermination(): TerminationResult {
    return this.terminationManager.checkTermination();
  }

  /**
   * Synchronous termination check.
   * Delegates to TerminationManager.
   *
   * @returns TerminationResult indicating whether to terminate
   */
  checkTerminationSync(): TerminationResult {
    return this.terminationManager.checkTerminationSync();
  }

  /**
   * Async termination check with optional LLM verification.
   * Delegates to TerminationManager.
   *
   * @returns Promise resolving to TerminationResult
   */
  async checkTerminationWithVerification(): Promise<TerminationResult> {
    return this.terminationManager.checkTerminationWithVerification();
  }

  /**
   * Runs loop detection and emits event if detected (T021).
   * Delegates to TerminationManager.
   *
   * @returns CombinedLoopResult from loop detection
   */
  checkLoopDetection(): CombinedLoopResult {
    return this.terminationManager.checkLoopDetection();
  }

  /**
   * Runs enhanced loop detection with LLM verification for borderline cases (T041).
   * Delegates to TerminationManager.
   *
   * @returns Promise resolving to CombinedLoopResult with optional LLM verification
   */
  async checkLoopDetectionAsync(): Promise<CombinedLoopResult> {
    return this.terminationManager.checkLoopDetectionAsync();
  }

  /**
   * Sets the LLM loop verifier instance for borderline case verification (T041).
   * Delegates to TerminationManager.
   *
   * @param verifier - LLMLoopVerifier instance
   */
  setLLMLoopVerifier(verifier: LLMLoopVerifier): void {
    this.terminationManager.setLLMLoopVerifier(verifier);
    this.logger?.debug("LLM loop verifier set via AgentLoop", {
      config: verifier.getConfig(),
    });
  }

  /**
   * Gets the LLM loop verifier instance if set.
   * Delegates to TerminationManager.
   */
  getLLMLoopVerifier(): LLMLoopVerifier | undefined {
    return this.terminationManager.getLLMLoopVerifier();
  }

  /**
   * Gets the streaming loop detector instance if enabled.
   * Delegates to TerminationManager.
   */
  getStreamingLoopDetector(): StreamingLoopDetector | undefined {
    return this.terminationManager.getStreamingLoopDetector();
  }

  /**
   * Gets the underlying termination checker instance.
   * Delegates to TerminationManager.
   */
  getTerminationChecker(): TerminationChecker {
    return this.terminationManager.getTerminationChecker();
  }

  /**
   * Resets the termination context for a new run (T021).
   * Delegates to TerminationManager.
   */
  resetTerminationTracking(): void {
    this.lastTruncatedText = "";
    this.terminationManager.resetTerminationTracking();
    // GAP 2 FIX: Reset completion state as well
    this.completionAttempted = false;
  }

  /**
   * Legacy alias for resetTerminationTracking.
   * @deprecated Use resetTerminationTracking() instead.
   */
  resetTerminationContext(): void {
    this.resetTerminationTracking();
  }

  /**
   * Gets the current termination context (T021).
   * Delegates to TerminationManager.
   */
  getTerminationContext(): TerminationContext {
    return this.terminationManager.getTerminationContext();
  }

  /**
   * Transitions to a new state with validation.
   * Logs state transitions via Logger (T041).
   *
   * @param to - Target state
   * @returns true if transition was successful
   */
  private transitionTo(to: AgentState): boolean {
    if (!isValidTransition(this.state, to)) {
      this.logger?.debug(`Invalid state transition attempted: ${this.state} -> ${to}`);
      return false;
    }

    const from = this.state;
    const transitionTime = Date.now();
    const durationInState = transitionTime - (this.context.enteredAt ?? transitionTime);

    this.state = to;
    this.context.enteredAt = transitionTime;

    // Log state transition (T041)
    this.logger?.debug(`State transition: ${from} -> ${to}`, {
      sessionId: this.config.sessionId,
      from,
      to,
      durationInPreviousStateMs: durationInState,
      stepCount: this.terminationManager.getStepCount(),
    });

    this.emit("stateChange", from, to, this.context);
    return true;
  }

  /**
   * Builds the system prompt for a run, combining base prompt with AGENTS.md and skills.
   */
  private async buildSystemPromptForRun(): Promise<string> {
    let systemPrompt: string;

    if (this.config.promptBuilder) {
      const result = fromPromptBuilder(this.config.promptBuilder);
      systemPrompt = result.prompt;
      this.logger?.debug("Using PromptBuilder for system prompt", {
        layerCount: this.config.promptBuilder.getLayers().length,
        promptSize: systemPrompt.length,
      });
    } else {
      // No promptBuilder provided - use mode prompt as base
      systemPrompt = this.config.mode.prompt ?? "";
      this.logger?.debug("Using mode prompt as system prompt (no PromptBuilder)", {
        promptSize: systemPrompt.length,
      });
    }

    // Always send the executor's actual environment, including for custom prompts
    // and delegated agents, before the first model request.
    systemPrompt += `\n\n${buildEnvironmentInfo({ cwd: this.config.cwd })}`;

    // The first request must observe the same project instructions as later turns.
    await this.agentsInitialization;
    if (this.agentsIntegration?.getState() === "ready") {
      const agentsSections = this.agentsIntegration.getSystemPromptStrings();
      if (agentsSections.length > 0) {
        systemPrompt += `\n\n${agentsSections.join("\n\n")}`;
        this.logger?.debug("Added AGENTS.md sections to system prompt", {
          sectionCount: agentsSections.length,
        });
      }
    }

    // Match and load skills via skills integration (T053)
    try {
      const skillPrompt = await this.skillsIntegration.matchAndBuildPrompt();
      if (skillPrompt) {
        systemPrompt += `\n\n## Active Skills\n\n${skillPrompt}`;
      }
    } catch (error) {
      this.logger?.warn("Failed to match skills", { error });
    }

    // Build and inject evidence pack if available
    if (this.evidencePackSystem && !this.commandTools) {
      try {
        let user: SessionMessage | undefined;
        for (let i = this.messages.length - 1; i >= 0; i--) {
          const message = this.messages[i];
          if (message?.role === "user") {
            user = message;
            break;
          }
        }
        const text = user?.parts.find((part) => part.type === "text");
        if (user && text?.type === "text" && text.text) {
          const system = this.evidencePackSystem;
          if (this.evidenceCache?.user !== user || this.evidenceCache.system !== system) {
            const pack = await system.build({
              userMessage: text.text,
              workingSet: this.config.evidenceWorkingSet,
            });
            this.evidenceCache = {
              user,
              system,
              section: pack.evidence.length ? this.formatEvidenceSection(pack) : "",
            };
          }
          systemPrompt += this.evidenceCache.section;
        }
      } catch (error) {
        this.logger?.warn?.("Failed to build evidence pack", { error });
      }
    }

    return systemPrompt;
  }

  /**
   * Format evidence pack as a system prompt section
   */
  private formatEvidenceSection(pack: EvidencePack): string {
    const sections: string[] = ["\n\n<relevant_context>"];

    // Add project summary if available
    if (pack.summary?.goal) {
      sections.push(`## Goal\n${pack.summary.goal}`);
    }

    // Add evidence items (limit to top 10 for context window)
    if (pack.evidence.length > 0) {
      sections.push("## Related Code");
      const topEvidence = pack.evidence.slice(0, 10);
      for (const e of topEvidence) {
        const header = e.range ? `${e.path}:${e.range[0]}-${e.range[1]}` : e.path;
        sections.push(`### ${header} (${e.provider})\n\`\`\`\n${e.content}\n\`\`\``);
      }
    }

    sections.push("</relevant_context>");
    return sections.join("\n\n");
  }

  /**
   * Processes the LLM stream and collects tool calls.
   * Delegates to AgentStreamHandler for stream processing (Step 7 refactor).
   */
  private async processStreamResponse(
    stream: AsyncIterable<StreamEvent>,
    pendingToolCalls: Array<{ id: string; name: string; input: Record<string, unknown> }>
  ): Promise<{ interrupted: boolean }> {
    // Reset streaming loop detector at start of new stream
    this.terminationManager.getStreamingLoopDetector()?.reset();

    // Delegate to stream handler
    const result = await this.streamHandler.processStream(stream as AsyncIterable<LLMStreamEvent>);

    // Copy pending tool calls from result
    for (const toolCall of result.pendingToolCalls) {
      pendingToolCalls.push(toolCall);
    }

    return { interrupted: result.interrupted };
  }

  /**
   * Handles errors during run with classification and retry logic.
   * @returns true if error was handled (retried or terminated), false if should rethrow
   */
  private async handleRunError(error: unknown): Promise<boolean> {
    if (this.cancellation.isCancelled) {
      const partial = this.streamHandler.getState();
      const parts: import("../session/index.js").SessionMessagePart[] = [];
      if (partial.accumulatedReasoning.trim())
        parts.push(SessionParts.reasoning(partial.accumulatedReasoning));
      if (partial.accumulatedText.trim()) parts.push(SessionParts.text(partial.accumulatedText));
      if (parts.length > 0)
        this.messages.push(createAssistantMessage(parts, this.buildAssistantMetadata()));
      this.transitionTo("terminated");
      return true;
    }
    const err = error instanceof Error ? error : new Error(String(error));
    const durationMs = this.llmRequestStartTime ? Date.now() - this.llmRequestStartTime : 0;

    this.llmLogger?.logRequestError({
      provider: this.config.providerType,
      model: this.config.model,
      requestId: this.currentRequestId ?? "unknown",
      durationMs,
      error: err,
    });

    this.logger?.error("LLM stream error", {
      requestId: this.currentRequestId,
      error: err.message,
      durationMs,
    });

    if (error instanceof RetryAbortedError) {
      this.logger?.debug("Retry aborted, terminating");
      this.transitionTo("terminated");
      return true;
    }

    // A fallback transfers the conversation only to the operator's explicit route.
    // Do not replay a turn that has already produced visible output or tool calls.
    if (
      this.streamRequestActive &&
      err instanceof VellumError &&
      err.retryabilityOverride === true &&
      err.context?.providerCode &&
      (err.code === ErrorCode.SERVICE_UNAVAILABLE ||
        err.code === ErrorCode.TIMEOUT ||
        err.code === ErrorCode.RATE_LIMITED)
    ) {
      const fallback = this.retryManager.getFallbackModel();
      const partial = this.streamHandler.getState();
      if (
        fallback &&
        !partial.hasText &&
        !partial.hasThinking &&
        !partial.hasToolCalls &&
        (fallback.providerType !== this.config.providerType || fallback.model !== this.config.model)
      ) {
        this.applyModel(fallback.providerType, fallback.model);
        this.retryManager.resetRetryCounter();
        this.emit("modelFallback", fallback.providerType, fallback.model);
        this.transitionTo("recovering");
        this.nextIterationRequested = true;
        return true;
      }
    }

    // Delegate retry decision to RetryManager (Step 6 refactor)
    const result = this.retryManager.handleError(err);

    if (result.isFatal) {
      this.emit("error", err);
      if (this.state !== "terminated" && this.state !== "shutdown") {
        this.transitionTo("recovering");
      }
      return false; // Signal to rethrow
    }

    if (result.shouldRetry && result.delay !== undefined) {
      this.transitionTo("recovering");

      try {
        await this.retryManager.waitForRetry(result.delay);
        this.nextIterationRequested = true;
        return true;
      } catch (retryError) {
        if (retryError instanceof RetryAbortedError) {
          this.transitionTo("terminated");
          return true;
        }
        throw retryError;
      }
    }

    // Non-retryable or retries exhausted
    this.emit("error", err);
    if (this.state !== "terminated" && this.state !== "shutdown") {
      this.transitionTo("recovering");
    }
    // Nothing resumed or completed: preserve failure for callers of run().
    return false;
  }

  /**
   * Runs the agent loop.
   *
   * This is the main entry point for starting the agent.
   * The loop will continue until:
   * - The LLM returns a text-only response (no tool calls)
   * - Maximum iterations reached
   * - User cancels the operation
   * - An unrecoverable error occurs
   * - Permission is blocked
   *
   * (T058) Implements agentic auto-continuation:
   * After tool execution, the loop automatically re-invokes the LLM
   * to continue reasoning until a natural stopping point.
   *
   * Integrates with Logger (T041) and TelemetryInstrumentor (T042).
   */
  async run(): Promise<void> {
    if (this.activeRun) return this.activeRun;
    const inherited = this.config.commandAllowedTools;
    this.commandTools = inherited ? new Set(inherited) : undefined;
    // A command-scoped turn may be resumed from persisted history. Ordinary
    // user turns start with only the inherited worker ceiling.
    for (let index = this.messages.length - 1; index >= 0; index--) {
      const message = this.messages[index];
      if (message?.role !== "user") continue;
      const allowed = message.metadata.extra?.commandAllowedTools;
      if (Array.isArray(allowed))
        this.commandTools = new Set(
          allowed.filter(
            (name): name is string =>
              typeof name === "string" && (!inherited || inherited.includes(name))
          )
        );
      break;
    }
    if (this.modeManager) {
      this.config.mode = this.modeManager.getModeConfig(this.modeManager.getCurrentMode());
      this.config.agentLevel = this.modeManager.getEffectiveAgentLevel();
    }
    const activity = this.modeManager?.getActivityTracker();
    if (activity instanceof SimpleActivityTracker) activity.startOperation("agent-run");
    const pump = async () => {
      do {
        this.nextIterationRequested = false;
        if (!this.cancellation.isCancelled) this.applySteering();
        try {
          await this.runIteration();
        } catch (error) {
          this.emit("terminated", TerminationReason.ERROR, {
            shouldTerminate: true,
            reason: TerminationReason.ERROR,
          });
          throw error;
        } finally {
          await this.config.onMessagesCheckpoint?.(this.getMessages(), this.iterationCount);
        }
      } while (this.nextIterationRequested && !this.cancellation.isCancelled);
    };
    this.activeRun = pump();
    try {
      await this.activeRun;
    } finally {
      this.activeRun = undefined;
      this.commandTools = undefined;
      if (activity instanceof SimpleActivityTracker) activity.endOperation("agent-run");
    }
  }

  private async runIteration(): Promise<void> {
    // Check for cancellation before starting
    if (this.cancellation.isCancelled) {
      this.logger?.debug("Run cancelled before start");
      this.transitionTo("terminated");
      return;
    }

    // Reset stream state for this run
    this.streamHandler.resetState();
    this.steeringInterrupted = false;
    this.lastTurnUsage = null;
    this.terminationManager.setTextOnly(false);
    this.terminationManager.setNaturalStop(false);

    // Check max iterations limit (T058)
    if (this.iterationCount >= this.maxIterations) {
      this.logger?.warn("Max iterations reached, stopping agentic loop", {
        iterations: this.iterationCount,
        maxIterations: this.maxIterations,
      });
      this.emit("maxIterationsReached", this.iterationCount, this.maxIterations);
      this.emit("terminated", TerminationReason.MAX_STEPS, {
        shouldTerminate: true,
        reason: TerminationReason.MAX_STEPS,
        metadata: {
          stepsExecuted: this.iterationCount,
          context: { limit: this.maxIterations },
        },
      });
      this.transitionTo("idle");
      this.emit("complete");
      return;
    }

    // Increment iteration count (T058)
    this.iterationCount++;
    this.emit("iterationStart", this.iterationCount, this.maxIterations);

    this.logger?.debug("Starting agentic loop iteration", {
      iteration: this.iterationCount,
      maxIterations: this.maxIterations,
    });

    // Transition to streaming state
    if (!this.transitionTo("streaming")) {
      throw new Error(`Cannot transition from ${this.state} to streaming`);
    }

    // Generate request ID for this run (T041)
    this.currentRequestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
    this.llmRequestStartTime = Date.now();

    // Log LLM request start (T041)
    this.llmLogger?.logRequestStart(
      this.config.providerType,
      this.config.model,
      this.currentRequestId
    );

    this.logger?.debug("Starting LLM stream", {
      requestId: this.currentRequestId,
      provider: this.config.providerType,
      model: this.config.model,
      messageCount: this.messages.length,
      iteration: this.iterationCount,
    });

    let unregisterCancellation: (() => void) | undefined;
    try {
      const systemPrompt = await this.buildSystemPromptForRun();

      // Create abort controller for this stream
      this.abortController = new AbortController();
      const controller = this.abortController;
      unregisterCancellation = this.cancellation.onCancel(() => controller.abort());

      // The existing context owner retains compaction metadata/history once;
      // only effective messages (not shadowed originals) are sent to the model.
      const contextResult = await this.contextManager.compactContext();
      if (contextResult?.state === "overflow") {
        throw new VellumError(
          "The retained context still exceeds this model's window. Select a larger-context model or reduce the current input before retrying.",
          ErrorCode.LLM_CONTEXT_LENGTH,
          { isRetryable: false }
        );
      }
      // Get effective thinking config (dynamic if getter provided, static otherwise)
      const effectiveThinking = this.getEffectiveThinkingConfig();

      const reservedBudgetReason =
        this.budgetStopReason ??
        (await (this.config.sessionBudget
          ? this.config.sessionBudget.beforeRequest(this.abortController.signal)
          : this.reserveSessionRequest(this.abortController.signal)));
      const budgetReason =
        reservedBudgetReason ??
        (this.cancellation.isCancelled ? TerminationReason.CANCELLED : undefined);
      if (budgetReason) {
        this.recordBudgetStop(budgetReason);
        this.transitionTo(budgetReason === TerminationReason.CANCELLED ? "terminated" : "idle");
        this.emit("complete");
        return;
      }

      // Budget approval can suspend preparation. Include every instruction
      // received before dispatch in this request's snapshot.
      this.applySteering();
      const messagesToSend = this.contextIntegration?.enabled
        ? this.contextIntegration.getApiMessages(this.messages)
        : this.messages;
      this.streamRequestActive = true;
      const availableTools = this.getFilteredTools();
      const agentFilter =
        this.agentsIntegration?.getState() === "ready"
          ? this.agentsIntegration.getToolFilter()
          : undefined;
      const codeSurface =
        this.config.toolMode === "code" && availableTools
          ? codeModeSurface(
              availableTools.filter((tool) => !agentFilter || agentFilter.isAllowed(tool.name))
            )
          : undefined;
      const baseStream = LLM.stream({
        sessionId: this.config.sessionId,
        providerType: this.config.providerType,
        model: this.config.model,
        messages: toModelMessages(messagesToSend),
        system: systemPrompt,
        tools: codeSurface?.tools ?? availableTools,
        thinking: effectiveThinking,
        abortSignal: this.abortController.signal,
      });

      // Wrap with telemetry instrumentor if available (T042)
      const stream = this.telemetryInstrumentor
        ? this.telemetryInstrumentor.instrumentStream(
            {
              provider: this.config.providerType,
              model: this.config.model,
              operation: "chat",
              requestId: this.currentRequestId,
            },
            baseStream
          )
        : baseStream;

      // Track and process pending tool calls
      const pendingToolCalls: Array<{ id: string; name: string; input: Record<string, unknown> }> =
        [];
      const streamResult = await this.processStreamResponse(
        streamWithAbort(stream, controller.signal),
        pendingToolCalls
      );
      this.streamRequestActive = false;
      if (this.steeringInterrupted && !this.cancellation.isCancelled) {
        this.finishSteeredResponse();
        return;
      }

      // Handle stream interruption due to loop detection
      if (streamResult.interrupted) {
        const streamState = this.streamHandler.getState();
        this.logger?.warn("Stream interrupted due to loop detection", {
          accumulatedTextLength: streamState.accumulatedText.length,
          pendingToolCalls: pendingToolCalls.length,
        });

        // Add partial response to history if we have any content
        if (streamState.accumulatedText.trim() || streamState.accumulatedReasoning.trim()) {
          const assistantParts: import("../session/index.js").SessionMessagePart[] = [];
          if (streamState.accumulatedReasoning.trim()) {
            assistantParts.push(SessionParts.reasoning(streamState.accumulatedReasoning));
          }
          if (streamState.accumulatedText.trim()) {
            assistantParts.push(
              SessionParts.text(`${streamState.accumulatedText}\n[Interrupted: Loop detected]`)
            );
          }
          const assistantMessage = createAssistantMessage(
            assistantParts,
            this.buildAssistantMetadata()
          );
          this.messages.push(assistantMessage);
        }

        this.transitionTo("idle");
        this.emit("terminated", TerminationReason.LLM_STUCK, {
          shouldTerminate: true,
          reason: TerminationReason.LLM_STUCK,
          metadata: { stepsExecuted: this.iterationCount },
        });
        this.emit("complete");
        return;
      }

      const streamState = this.streamHandler.getState();
      if (pendingToolCalls.length === 0) {
        this.terminationManager.recordResponse(streamState.accumulatedText);
      }
      for (const call of pendingToolCalls) {
        this.terminationManager.recordToolCall(call.id, call.name, call.input);
      }
      if (
        !this.cancellation.isCancelled &&
        pendingToolCalls.length === 0 &&
        !streamState.accumulatedText.trim() &&
        !streamState.hasToolCalls
      ) {
        const hasThinkingOnly = streamState.hasThinking;
        throw new VellumError(
          hasThinkingOnly
            ? "Model stream ended with only reasoning content."
            : "Model stream ended with no response text.",
          ErrorCode.LLM_INVALID_RESPONSE,
          {
            isRetryable: true,
            retryDelay: 1000,
            context: {
              provider: this.config.providerType,
              model: this.config.model,
              requestId: this.currentRequestId,
              hasThinkingOnly,
            },
          }
        );
      }

      // Calculate duration (T041)
      this.retryManager.resetRetryCounter();
      const durationMs = this.llmRequestStartTime ? Date.now() - this.llmRequestStartTime : 0;

      // Get token usage from termination manager
      const terminationContext = this.terminationManager.getTerminationContext();

      // Log LLM request completion (T041)
      this.llmLogger?.logRequestComplete({
        provider: this.config.providerType,
        model: this.config.model,
        requestId: this.currentRequestId,
        inputTokens: terminationContext.tokenUsage.inputTokens,
        outputTokens: terminationContext.tokenUsage.outputTokens,
        durationMs,
      });

      this.logger?.debug("LLM stream completed", {
        requestId: this.currentRequestId,
        durationMs,
        tokenUsage: terminationContext.tokenUsage,
        cancelled: this.cancellation.isCancelled,
      });

      // GAP 3 & 4 FIX: Update termination flags based on stream result
      // Set hasTextOnly if we got a response with no tool calls
      const outputLimited = streamState.stopReason === "max_tokens";
      this.terminationManager.setTextOnly(pendingToolCalls.length === 0 && !outputLimited);
      // Set hasNaturalStop - the stream completed normally (done event received)
      // This flag indicates the LLM finished its turn without requesting more action
      this.terminationManager.setNaturalStop(pendingToolCalls.length === 0 && !outputLimited);

      // Determine next state based on stream completion
      if (this.cancellation.isCancelled) {
        const partial: import("../session/index.js").SessionMessagePart[] = [];
        if (streamState.accumulatedReasoning.trim())
          partial.push(SessionParts.reasoning(streamState.accumulatedReasoning));
        if (streamState.accumulatedText.trim())
          partial.push(SessionParts.text(streamState.accumulatedText));
        partial.push(
          ...pendingToolCalls.map((call) => SessionParts.tool(call.id, call.name, call.input))
        );
        if (partial.length > 0)
          this.messages.push(createAssistantMessage(partial, this.buildAssistantMetadata()));
        for (const call of pendingToolCalls)
          this.messages.push(
            createToolResultMessage(call.id, "Operation cancelled before tool dispatch", true)
          );
        this.transitionTo("terminated");
      } else if (pendingToolCalls.length > 0) {
        this.transitionTo("tool_executing");
        await this.executeToolCalls(pendingToolCalls, codeSurface);
      } else {
        // Pure text response - add assistant message to history
        const finalStreamState = this.streamHandler.getState();
        const assistantParts: import("../session/index.js").SessionMessagePart[] = [];
        if (finalStreamState.accumulatedReasoning.trim()) {
          assistantParts.push(SessionParts.reasoning(finalStreamState.accumulatedReasoning));
        }
        if (finalStreamState.accumulatedText.trim()) {
          assistantParts.push(SessionParts.text(finalStreamState.accumulatedText));
        }
        if (assistantParts.length > 0) {
          const assistantMessage = createAssistantMessage(
            assistantParts,
            this.buildAssistantMetadata()
          );
          this.messages.push(assistantMessage);
        }

        const truncatedText = finalStreamState.accumulatedText.trim();
        const continueOutput =
          finalStreamState.stopReason === "max_tokens" &&
          truncatedText.length > 0 &&
          truncatedText !== this.lastTruncatedText;
        this.lastTruncatedText = continueOutput ? truncatedText : "";
        this.transitionTo("idle");
        if (this.pendingSteering.length > 0) this.nextIterationRequested = true;
        else if (continueOutput && !this.terminationManager.checkTermination().shouldTerminate) {
          this.messages.push(
            this.withCommandScope(
              createUserMessage([
                SessionParts.text(
                  "The response reached the output token limit. Continue from where you stopped without repeating completed work."
                ),
              ])
            )
          );
          this.nextIterationRequested = true;
        } else this.emit("complete");
      }
    } catch (error) {
      if (this.steeringInterrupted && !this.cancellation.isCancelled) {
        this.finishSteeredResponse();
        return;
      }
      const handled = await this.handleRunError(error);
      if (!handled) {
        throw error;
      }
    } finally {
      this.streamRequestActive = false;
      unregisterCancellation?.();
      this.abortController = null;
    }
  }

  // ============================================
  // Retry Methods (delegate to RetryManager)
  // ============================================

  /**
   * Resets retry state (T025).
   * Call this when starting a fresh operation.
   * @deprecated Use resetRetryCounter() instead
   */
  resetRetryState(): void {
    this.retryManager.resetRetryCounter();
  }

  /**
   * Resets the retry counter (T025).
   * Call this when starting a fresh operation.
   */
  resetRetryCounter(): void {
    this.retryManager.resetRetryCounter();
  }

  /**
   * Gets current retry attempt count (T025).
   * @deprecated Use getRetryAttempts() instead
   */
  getRetryAttempt(): number {
    return this.retryManager.getRetryAttempts();
  }

  /**
   * Gets current retry attempt count (T025).
   */
  getRetryAttempts(): number {
    return this.retryManager.getRetryAttempts();
  }

  /**
   * Resets iteration counter (T058).
   * Call this when starting a fresh agentic session.
   */
  resetIterationCount(): void {
    this.iterationCount = 0;
  }

  /**
   * Gets current iteration count (T058).
   */
  getIterationCount(): number {
    return this.iterationCount;
  }

  /**
   * Gets the maximum iterations setting (T058).
   */
  getMaxIterations(): number {
    return this.maxIterations;
  }

  /**
   * Execute a single tool call with all validation and permission checks.
   *
   * @param call - The tool call to execute
   * @returns Result of the tool execution
   * @internal
   */
  private async executeSingleToolCall(
    call: {
      id: string;
      name: string;
      input: Record<string, unknown>;
    },
    allowCompletion = true
  ): Promise<SingleToolCallResult> {
    if (this.commandTools && !this.commandTools.has(call.name)) {
      return {
        id: call.id,
        name: call.name,
        result: "Tool is outside this command’s allowed-tools list.",
        isError: true,
        permissionBlocked: true,
      };
    }
    if (call.name.toLowerCase() === "switch_workspace" && !allowCompletion) {
      return {
        id: call.id,
        name: call.name,
        result: "Call switch_workspace alone, after all other tools have finished.",
        isError: true,
        permissionBlocked: false,
      };
    }
    if (call.name.toLowerCase() === "attempt_completion" && !allowCompletion) {
      return {
        id: call.id,
        name: call.name,
        result:
          "Finish the other tool actions first, then call attempt_completion alone so verification covers the final state.",
        isError: true,
        permissionBlocked: false,
      };
    }
    // Check for unknown tool marker from repairToolCall
    if (call.name.startsWith("__unknown_")) {
      const originalName = call.name.replace(/^__unknown_|__$/g, "");
      const error = `LLM requested unknown tool: ${originalName}`;
      this.emit("error", new VellumError(error, ErrorCode.TOOL_NOT_FOUND));
      this.emit("toolEnd", call.id, call.name, {
        result: { success: false, error },
        timing: { startedAt: Date.now(), completedAt: Date.now(), durationMs: 0 },
        toolName: call.name,
        callId: call.id,
      });
      return {
        id: call.id,
        name: call.name,
        result: error,
        isError: true,
        permissionBlocked: false,
      };
    }

    // Check AGENTS.md tool allowlist if integration is available
    if (this.agentsIntegration && this.agentsIntegration.getState() === "ready") {
      const filter = this.agentsIntegration.getToolFilter();
      if (!filter.isAllowed(call.name)) {
        const error = `Tool "${call.name}" is not allowed by AGENTS.md configuration`;
        this.logger?.warn("Tool blocked by AGENTS.md allowlist", {
          toolName: call.name,
          callId: call.id,
        });
        this.emit("error", new Error(error));
        this.emit("toolEnd", call.id, call.name, {
          result: { success: false, error },
          timing: { startedAt: Date.now(), completedAt: Date.now(), durationMs: 0 },
          toolName: call.name,
          callId: call.id,
        });
        return {
          id: call.id,
          name: call.name,
          result: error,
          isError: true,
          permissionBlocked: false,
        };
      }
    }

    // Create tool context
    const toolContext = this.createToolContext(call.id);
    const requestedTool = this.toolExecutor.getTool(call.name);

    try {
      // Tool not found
      if (!requestedTool) {
        const error = `Tool not found: ${call.name}`;
        this.emit("error", new ToolNotFoundError(call.name));
        this.emit("toolEnd", call.id, call.name, {
          result: { success: false, error },
          timing: { startedAt: Date.now(), completedAt: Date.now(), durationMs: 0 },
          toolName: call.name,
          callId: call.id,
        });
        return {
          id: call.id,
          name: call.name,
          result: error,
          isError: true,
          permissionBlocked: false,
        };
      }

      // Check permission before emitting toolStart
      const permission: PermissionDecision = await this.toolExecutor.checkPermission(
        call.name,
        call.input,
        toolContext
      );

      if (permission === "deny") {
        const error = `Permission denied for tool: ${call.name}`;
        this.emit("permissionDenied", call.id, call.name, error);
        this.emit("toolEnd", call.id, call.name, {
          result: { success: false, error },
          timing: { startedAt: Date.now(), completedAt: Date.now(), durationMs: 0 },
          toolName: call.name,
          callId: call.id,
        });
        return {
          id: call.id,
          name: call.name,
          result: error,
          isError: true,
          permissionBlocked: false,
        };
      }

      if (
        permission === "ask" &&
        !(await this.requestToolApproval(call.id, call.name, call.input))
      ) {
        return {
          id: call.id,
          name: call.name,
          result: "Permission denied by user",
          isError: true,
          permissionBlocked: true,
        };
      }
      if (this.cancellation.isCancelled) {
        return {
          id: call.id,
          name: call.name,
          result: "Operation cancelled",
          isError: true,
          permissionBlocked: true,
        };
      }
      if (this.pendingSteering.length > 0) {
        return {
          id: call.id,
          name: call.name,
          result: "Not executed: superseded by a queued user instruction",
          isError: true,
          permissionBlocked: false,
        };
      }

      if (requestedTool !== this.toolExecutor.getTool(call.name)) {
        throw new PermissionDeniedError(call.name, "Tool changed while awaiting approval");
      }
      // Nested checks for the same command or write inherit this call's decision only.
      const nestedCheck = toolContext.checkPermission;
      const approvedPath =
        typeof call.input.path === "string"
          ? resolve(toolContext.workingDir, call.input.path)
          : undefined;
      const writeTools = [
        "write_file",
        "multi_edit",
        "insert_at_line",
        "search_and_replace",
        "apply_diff",
        "smart_edit",
        "create_directory",
        "delete_file",
      ];
      const executionContext: ToolContext = {
        ...toolContext,
        checkPermission: async (action, resource) => {
          if (
            resource &&
            action === "shell" &&
            (call.name === "shell" || call.name === "bash") &&
            resource === call.input.command
          )
            return true;
          if (
            resource &&
            action === "write" &&
            writeTools.includes(call.name) &&
            resource === approvedPath
          )
            return true;
          if (
            resource &&
            call.name === "web_fetch" &&
            action.startsWith("network:") &&
            resource === call.input.url
          )
            return true;
          return nestedCheck(action, resource);
        },
      };
      // Permission allowed - now we can emit toolStart and execute
      this.emit("toolStart", call.id, call.name, call.input);
      // Read-only continuations reuse the evidence snapshot for this user turn.
      if (this.toolExecutor.getTool(call.name)?.definition.kind !== "read")
        this.evidenceCache = undefined;
      const executionResult = await this.toolExecutor.execute(
        call.name,
        call.input,
        this.config.permissionChecker instanceof DefaultPermissionChecker
          ? executionContext
          : toolContext,
        permission === "ask" || this.config.permissionChecker instanceof DefaultPermissionChecker
          ? { permissionOverride: "allow" }
          : undefined
      );
      this.emit("toolEnd", call.id, call.name, executionResult);

      // Process tool result through unified signal dispatcher (GAP 1, 2, 5 fix)
      let resultContent: string;
      let images: SessionImagePart[] | undefined;
      if (executionResult.result.success) {
        const rich = splitToolImages(call.name, executionResult.result.output);
        images = rich.images;
        const output = rich.output;
        // Use unified signal dispatcher to handle all signal types
        resultContent = await this.processToolResultSignals(output, call.id, call.name);
      } else {
        resultContent = executionResult.result.error ?? "Unknown error";
      }

      return {
        id: call.id,
        name: call.name,
        result: resultContent,
        images,
        isError: !executionResult.result.success,
        textOutput:
          executionResult.result.success && typeof executionResult.result.output === "string",
        permissionBlocked: false,
      };
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));

      if (err instanceof PermissionDeniedError) {
        this.emit("permissionDenied", call.id, call.name, err.message);
        return {
          id: call.id,
          name: call.name,
          result: err.message,
          isError: true,
          permissionBlocked: true,
        };
      }

      if (err instanceof ToolNotFoundError) {
        this.emit("error", err);
        this.emit("toolEnd", call.id, call.name, {
          result: { success: false, error: err.message },
          timing: { startedAt: Date.now(), completedAt: Date.now(), durationMs: 0 },
          toolName: call.name,
          callId: call.id,
        });
        return {
          id: call.id,
          name: call.name,
          result: err.message,
          isError: true,
          permissionBlocked: false,
        };
      }

      this.emit("error", err);
      this.emit("toolEnd", call.id, call.name, {
        result: { success: false, error: err.message },
        timing: { startedAt: Date.now(), completedAt: Date.now(), durationMs: 0 },
        toolName: call.name,
        callId: call.id,
      });
      return {
        id: call.id,
        name: call.name,
        result: err.message,
        isError: true,
        permissionBlocked: false,
      };
    }
  }

  /**
   * Execute pending tool calls (T014) with auto-continuation (T058).
   *
   * Executes all pending tool calls, collects results, adds them to message
   * history, and automatically re-invokes the LLM if configured.
   *
   * Supports parallel execution (T075) when config.parallelToolExecution is true.
   * Uses a semaphore to limit concurrency to config.maxToolConcurrency (default 5).
   *
   * @param toolCalls - Array of tool calls from LLM
   */
  private async executeToolCalls(
    toolCalls: Array<{ id: string; name: string; input: Record<string, unknown> }>,
    surface?: ReturnType<typeof codeModeSurface>
  ): Promise<void> {
    const dispatch = async (call: (typeof toolCalls)[number]): Promise<SingleToolCallResult> => {
      if (surface && !surface.tools.some((tool) => tool.name === call.name)) {
        return {
          id: call.id,
          name: call.name,
          result: "Tool is unavailable on this interface.",
          isError: true,
          permissionBlocked: false,
        };
      }
      if (!surface || call.name !== "code_mode")
        return this.executeSingleToolCall(call, toolCalls.length === 1);
      const startedAt = Date.now();
      this.emit("toolStart", call.id, call.name, call.input);
      const images: SessionImagePart[] = [];
      const result = await runCodeCell(
        call.input.code,
        surface.nested,
        async (name, input, index) => {
          const id = `${call.id}.${index + 1}`;
          this.terminationManager.recordToolCall(id, name, input);
          if (
            this.cancellation.isCancelled ||
            this.terminationManager.checkLoopDetection().detected
          )
            throw new Error("Stopped repeated or cancelled nested tool execution.");
          const nested = await this.executeSingleToolCall({ id, name, input }, false);
          images.push(...(nested.images ?? []));
          this.terminationManager.recordToolResult(id, nested.result);
          return nested;
        }
      );
      const completedAt = Date.now();
      this.emit("toolEnd", call.id, call.name, {
        callId: call.id,
        toolName: call.name,
        timing: { startedAt, completedAt, durationMs: completedAt - startedAt },
        result: result.isError
          ? { success: false, error: result.result }
          : { success: true, output: result.result },
      });
      return { id: call.id, name: call.name, ...result, images };
    };
    // Collect tool results for adding to message history (T058)
    const toolResults: Array<{
      images?: SessionImagePart[];
      id: string;
      name: string;
      result: string;
      isError: boolean;
    }> = [];

    // Track if any permission was blocked (stops continuation)
    let permissionBlocked = false;

    const requestedConcurrency = this.config.maxToolConcurrency ?? 5;
    const concurrency =
      this.config.parallelToolExecution && Number.isFinite(requestedConcurrency)
        ? Math.max(1, Math.floor(requestedConcurrency))
        : 1;
    const concurrencyGroup = (call: (typeof toolCalls)[number]) => {
      const definition = this.toolExecutor.getTool(call.name)?.definition;
      if (call.name === "delegate_agent" && this.config.parallelToolExecution === true)
        return "delegation";
      if (definition?.kind !== "read") return undefined;
      if (definition.category === "network") {
        if (call.name === "web_search" || call.name === "search_tool") return "read";
        if (
          !["web_fetch", "fetch_tool"].includes(call.name) ||
          !["GET", "HEAD"].includes(String(call.input.method ?? "GET").toUpperCase())
        )
          return undefined;
      }
      return "read";
    };

    // A write, shell command, or session action is a barrier between groups of reads.
    for (let index = 0; index < toolCalls.length; ) {
      if (this.cancellation.isCancelled || this.pendingSteering.length > 0) break;
      const first = toolCalls[index];
      if (!first) break;
      let end = index + 1;
      const group = concurrency > 1 ? concurrencyGroup(first) : undefined;
      if (group) {
        while (end < toolCalls.length && end - index < concurrency) {
          const next = toolCalls[end];
          if (!next || concurrencyGroup(next) !== group) break;
          end++;
        }
      }
      const results = await Promise.all(toolCalls.slice(index, end).map(dispatch));
      for (const result of results) {
        toolResults.push(result);
        if (result.permissionBlocked) permissionBlocked = true;
      }
      index = end;
    }

    // Add assistant message with tool calls to history (T058)
    const response = this.streamHandler.getState();
    const assistantParts: import("../session/index.js").SessionMessagePart[] = [];
    if (response.accumulatedReasoning.trim())
      assistantParts.push(SessionParts.reasoning(response.accumulatedReasoning));
    if (response.accumulatedText.trim())
      assistantParts.push(SessionParts.text(response.accumulatedText));
    assistantParts.push(
      ...toolCalls.map((call) => SessionParts.tool(call.id, call.name, call.input))
    );
    const assistantMessage = createAssistantMessage(assistantParts, this.buildAssistantMetadata());
    this.messages.push(assistantMessage);

    // Record cancelled/unstarted calls too, preserving valid call/result pairing.
    for (const call of toolCalls) {
      if (!toolResults.some((result) => result.id === call.id)) {
        toolResults.push({
          id: call.id,
          name: call.name,
          result:
            this.pendingSteering.length > 0 && !this.cancellation.isCancelled
              ? "Not executed: superseded by a queued user instruction"
              : "Operation cancelled before tool completed",
          isError: true,
        });
      }
    }

    // Add tool results to message history (T058)
    for (const toolResult of toolResults) {
      this.terminationManager.recordToolResult(toolResult.id, toolResult.result);
      const resultMessage = createToolResultMessage(
        toolResult.id,
        toolResult.result,
        toolResult.isError
      );
      this.messages.push(resultMessage);
    }
    const media = toolResults.flatMap(({ id, name, images }) =>
      images?.length
        ? [SessionParts.text(`Images returned by tool ${name} (call ${id}):`), ...images]
        : []
    );
    if (media.length) this.messages.push(createUserMessage(media));

    if (this.cancellation.isCancelled) {
      this.transitionTo("terminated");
      return;
    }

    if (this.budgetStopReason) {
      if (this.state === "tool_executing") this.transitionTo("idle");
      this.emit("complete");
      return;
    }

    if (this.pendingSteering.length > 0) {
      if (this.state === "tool_executing") this.transitionTo("idle");
      this.nextIterationRequested = true;
      return;
    }

    // Run the existing progress/resource guards on the real execution path.
    // Keep tool receipts in history before stopping so the run can be resumed.
    if (!this.completionAttempted && this.terminationManager.checkTermination().shouldTerminate) {
      if (this.state === "tool_executing") this.transitionTo("idle");
      this.emit("complete");
      return;
    }

    // Check if we should auto-continue (T058)
    // GAP 2 FIX: Don't continue if completion was attempted
    if (
      this.continueAfterTools &&
      !permissionBlocked &&
      !this.completionAttempted &&
      toolResults.length > 0 &&
      this.state === "tool_executing"
    ) {
      this.logger?.debug("Auto-continuing agentic loop after tool execution", {
        iteration: this.iterationCount,
        maxIterations: this.maxIterations,
        toolCallCount: toolResults.length,
      });

      this.emit("iterationContinue", this.iterationCount, toolResults.length);

      // Transition back to idle before next run (state machine requirement)
      this.transitionTo("idle");

      // Auto-continue: re-invoke the LLM to continue reasoning
      this.nextIterationRequested = true;
      return;
    }

    // The orchestrator's accepted completion already contains the final answer.
    // Publish it on the normal assistant channel and preserve it on session replay.
    if (this.completionAttempted) {
      const summary = toolResults.find(
        (entry) => entry.name === "attempt_completion" && !entry.isError
      )?.result;
      if (summary?.trim()) {
        this.messages.push(createAssistantMessage([SessionParts.text(summary)]));
        this.emit("text", summary);
      }
    }

    // No continuation - complete the loop
    if (this.state === "tool_executing") {
      this.transitionTo("idle");
    }
    this.emit("complete");
  }

  /**
   * Creates a ToolContext for tool execution.
   *
   * @param callId - Unique identifier for this tool call
   * @returns ToolContext instance
   */
  private createToolContext(callId: string): ToolContext {
    const trustPreset = this.getTrustPreset();
    const checkPermission = async (action: string, resource?: string): Promise<boolean> => {
      const lowerAction = action.toLowerCase();
      const params: Record<string, unknown> = { action };

      if (resource) {
        if (
          lowerAction.includes("bash") ||
          lowerAction.includes("shell") ||
          lowerAction.includes("exec")
        ) {
          params.command = resource;
        } else if (
          lowerAction.includes("browser") ||
          lowerAction.includes("web") ||
          lowerAction.includes("fetch") ||
          lowerAction.includes("network")
        ) {
          params.url = resource;
        } else {
          params.path = resource;
        }
      }

      const decision = await this.toolExecutor.checkPermission(action, params, {
        workingDir: this.config.cwd,
        sessionId: this.config.sessionId,
        messageId: this.context.messageId,
        callId,
        abortSignal: this.abortController?.signal ?? new AbortController().signal,
        checkPermission,
        agentLevel: this.config.agentLevel,
        parentAgentId: this.config.parentSessionId,
        orchestrator: this.config.orchestrator,
      });

      return decision === "ask"
        ? this.requestToolApproval(callId, action, params)
        : decision === "allow";
    };

    return {
      workingDir: this.config.cwd,
      switchWorkspace: this.config.prepareWorkspace
        ? (path, signal) => this.switchWorkspace(path, signal)
        : undefined,
      sessionId: this.config.sessionId,
      messageId: this.context.messageId,
      callId,
      abortSignal: this.abortController?.signal ?? new AbortController().signal,
      checkPermission,
      // Multi-agent context (T048/T049)
      agentLevel: this.config.agentLevel,
      parentAgentId: this.config.parentSessionId,
      orchestrator: this.config.orchestrator,
      trustPreset,
    };
  }

  /**
   * Resolve trust preset for sandbox-aware tool execution.
   */
  private getTrustPreset(): TrustPreset | undefined {
    const checker = this.config.permissionChecker;
    if (!checker) {
      return undefined;
    }

    if (checker instanceof DefaultPermissionChecker) {
      return checker.trustManager.getEffectivePreset().preset;
    }

    if ("trustManager" in checker) {
      const trustManager = (checker as DefaultPermissionChecker).trustManager;
      return trustManager.getEffectivePreset().preset;
    }

    return undefined;
  }

  /**
   * Handle delegation signal from delegate_agent tool (GAP 1 fix - T059).
   *
   * Detects if the tool output contains a DelegateAgentSignal and spawns
   * a subagent through the orchestrator. Pipes subagent events back to parent.
   *
   * @param output - Tool execution output to check for delegation signal
   * @param callId - Original tool call ID for tracking
   * @param toolName - Name of the tool that returned the signal
   * @returns Subagent result string if delegation occurred, null otherwise
   */
  /** Run an explicit CLI delegation through the same permission and budget owners. */
  async executeDelegation(signal: DelegateAgentSignal): Promise<string | null> {
    return this.handleDelegationSignal(signal, signal.delegationId, "delegate_agent");
  }

  private async handleDelegationSignal(
    output: unknown,
    _callId: string,
    _toolName: string
  ): Promise<string | null> {
    // Check if output is a delegation signal
    if (!this.isDelegateAgentSignal(output)) {
      return null;
    }

    const extracted = this.extractDelegationSignal(output);
    const signal = { ...extracted, delegationId: extracted.resumeId ?? extracted.delegationId };
    const agent = signal.targetAgent ?? "auto";
    const task = signal.context
      ? `${signal.task}\n\nAdditional context:\n${signal.context}`
      : signal.task;
    const startedAt = Date.now();
    const children = new Set<string>();
    let update: DelegationUpdate = {
      id: signal.delegationId,
      agent,
      task: signal.task,
      status: "queued",
      startedAt,
      updatedAt: startedAt,
      providerType: this.config.providerType,
      model: signal.model ?? this.config.model,
    };
    const publish = (patch: Partial<DelegationUpdate>) => {
      update = { ...update, ...patch, updatedAt: Date.now() };
      this.updateDelegation(update);
    };
    publish({});

    // Emit delegation start event
    this.emit("delegationStart", signal.delegationId, agent, signal.task);

    this.logger?.debug("Delegation signal detected", {
      delegationId: signal.delegationId,
      task: signal.task,
      model: signal.model,
      maxTurns: signal.maxTurns,
    });

    // Check if orchestrator is available for spawning subagents
    if (!this.config.orchestrator) {
      this.logger?.warn("Delegation requested but no orchestrator configured", {
        delegationId: signal.delegationId,
      });
      const result = `Delegation failed: no orchestrator available. Task: ${signal.task}`;
      publish({ status: "failed", error: result });
      this.emit("delegationComplete", signal.delegationId, agent, result);
      return result;
    }

    try {
      // The worker revalidates its tool allowlist at execution time. Keep the parent's
      // interactive answer for that exact call across those two worker checks.
      const approvedWorkerCalls = new WeakMap<ToolContext, { name: string; input: unknown }>();
      const delegated = await this.config.orchestrator.executeTask(task, 2, {
        executionId: signal.delegationId,
        parentSessionId: this.config.sessionId,
        resumeId: signal.resumeId,
        onProgress: (progress) => {
          const id = progress.id ?? signal.delegationId;
          const workerAgent = progress.agent ?? agent;
          if (id !== signal.delegationId) {
            children.add(id);
            this.delegations.delete(signal.delegationId);
          }
          if (progress.text) this.emit("subagentText", id, workerAgent, progress.text);
          if (progress.toolName) this.emit("subagentTool", id, workerAgent, progress.toolName);
          const previous = this.delegations.get(id) ?? update;
          const workerUpdate: DelegationUpdate = {
            ...previous,
            id,
            agent: workerAgent,
            task: progress.task ?? signal.task,
            parentId: id !== signal.delegationId ? signal.delegationId : undefined,
            updatedAt: Date.now(),
            status: progress.status,
            ...(progress.toolName !== undefined
              ? { toolName: progress.toolName || undefined }
              : {}),
            ...(progress.text
              ? { message: `${previous.message ?? ""}${progress.text}`.slice(-240) }
              : {}),
            ...(progress.iterations !== undefined ? { iterations: progress.iterations } : {}),
            ...(progress.tokensUsed !== undefined ? { tokensUsed: progress.tokensUsed } : {}),
            ...(["completed", "failed", "cancelled"].includes(progress.status)
              ? { toolName: undefined, error: progress.error }
              : {}),
          };
          if (id === signal.delegationId) update = workerUpdate;
          this.updateDelegation(workerUpdate);
        },
        targetAgent: signal.targetAgent,
        signal: this.cancellation.signal,
        providerType: this.config.providerType,
        model: signal.model ?? this.config.model,
        toolMode: this.config.toolMode,
        commandAllowedTools: this.commandTools ? [...this.commandTools] : undefined,
        maxIterations: signal.maxTurns,
        cwd: this.config.cwd,
        sessionBudget: this.config.sessionBudget ?? {
          beforeRequest: (abortSignal) => this.reserveSessionRequest(abortSignal),
          recordUsage: (usage, source) => this.recordDelegatedUsage(usage, source),
        },
        permissionChecker: {
          checkPermission: async (name, input, context) => {
            const receipt = approvedWorkerCalls.get(context);
            if (receipt?.name === name && receipt.input === input) {
              approvedWorkerCalls.delete(context);
              return "allow";
            }
            const decision = await this.toolExecutor.checkPermission(name, input, context);
            if (
              decision === "allow" &&
              this.config.permissionChecker instanceof DefaultPermissionChecker
            ) {
              approvedWorkerCalls.set(context, { name, input });
            }
            if (decision !== "ask") return decision;
            if (children.size === 0) publish({ status: "waiting", toolName: name });
            const approved = await this.requestToolApproval(
              context.callId,
              name,
              input as Record<string, unknown>
            );
            if (children.size === 0) publish({ status: "running" });
            return approved ? "allow" : "deny";
          },
        },
      });
      if (children.size === 0)
        publish({
          status: this.cancellation.signal.aborted
            ? "cancelled"
            : delegated.overallStatus === "success"
              ? "completed"
              : "failed",
          toolName: undefined,
          error: delegated.results.find((result) => result.error)?.error?.message,
        });
      const result = JSON.stringify({
        status: delegated.overallStatus,
        results: delegated.results.map(({ taskId, agentSlug, status, data, error }) => ({
          taskId,
          agent: agentSlug,
          status,
          data,
          error: error?.message,
        })),
      });
      this.emit("delegationComplete", signal.delegationId, agent, result);

      return result;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      for (const child of children) {
        const current = this.delegations.get(child);
        if (current && ["queued", "running", "waiting"].includes(current.status)) {
          this.updateDelegation({
            ...current,
            status: this.cancellation.signal.aborted ? "cancelled" : "failed",
            error: errorMessage,
            toolName: undefined,
            updatedAt: Date.now(),
          });
        }
      }
      publish({
        status: this.cancellation.signal.aborted ? "cancelled" : "failed",
        error: errorMessage,
        toolName: undefined,
      });
      this.logger?.error("Subagent delegation failed", {
        delegationId: signal.delegationId,
        error: errorMessage,
      });

      this.emit(
        "delegationComplete",
        signal.delegationId,
        agent,
        `Delegation failed: ${errorMessage}`
      );

      return `Delegation failed: ${errorMessage}`;
    }
  }

  /**
   * Type guard to check if output is a DelegateAgentSignal.
   */
  private isDelegateAgentSignal(output: unknown): output is DelegateAgentSignal {
    if (!output || typeof output !== "object") {
      return false;
    }

    // Check for signal wrapper pattern from delegate_agent tool
    const maybeWrapper = output as { signal?: unknown; message?: string };
    if (maybeWrapper.signal && typeof maybeWrapper.signal === "object") {
      const signal = maybeWrapper.signal as Record<string, unknown>;
      return signal.type === "delegate_agent" && typeof signal.task === "string";
    }

    // Check for direct signal pattern
    const maybeSignal = output as Record<string, unknown>;
    return maybeSignal.type === "delegate_agent" && typeof maybeSignal.task === "string";
  }

  /**
   * Extract the actual signal from the tool output.
   */
  private extractDelegationSignal(output: unknown): DelegateAgentSignal {
    const maybeWrapper = output as { signal?: DelegateAgentSignal };
    if (maybeWrapper.signal) {
      return maybeWrapper.signal;
    }
    return output as DelegateAgentSignal;
  }

  // ============================================
  // GAP 1 FIX: UserPromptSignal Handling
  // ============================================

  /**
   * Type guard to check if output is a UserPromptSignal (from ask_followup_question).
   * The signal is embedded in the output as _prompt field.
   */
  private isUserPromptSignal(output: unknown): output is { _prompt: UserPromptSignal } {
    if (!output || typeof output !== "object") {
      return false;
    }

    const maybeSignal = output as { _prompt?: unknown };
    if (!maybeSignal._prompt || typeof maybeSignal._prompt !== "object") {
      return false;
    }

    const prompt = maybeSignal._prompt as Record<string, unknown>;
    return prompt.type === "user_prompt" && typeof prompt.question === "string";
  }

  /**
   * Handle UserPromptSignal from ask_followup_question tool.
   * Emits event for TUI/CLI and waits for user response.
   *
   * @param output - The tool output containing the signal
   * @returns Promise resolving to user's response
   */
  private async handleUserPromptSignal(output: { _prompt: UserPromptSignal }): Promise<string> {
    const prompt = output._prompt;

    this.logger?.debug("User prompt signal detected", {
      question: prompt.question,
      hasSuggestions: !!prompt.suggestions?.length,
    });

    const userResponse = await this.waitForUserInput(prompt.question, prompt.suggestions);

    return userResponse;
  }

  /**
   * Wait for user input via event-based communication.
   * TUI/CLI should emit 'userPrompt:response' with the user's answer.
   *
   * @param question - The question being asked
   * @param suggestions - Optional suggestions
   * @returns Promise resolving to user's response
   */
  private waitForUserInput(question: string, suggestions?: string[]): Promise<string> {
    const request = this.interactionQueue.then(() => {
      if (this.cancellation.isCancelled) return "Operation cancelled";
      if (this.listenerCount("userPrompt:required") === 0)
        return "User input is required but no interactive input handler is available.";
      return new Promise<string>((resolve) => {
        let unregisterCancellation = () => {};
        const finish = (response: string) => {
          this.off("userPrompt:response", finish);
          unregisterCancellation();
          this.pendingUserPrompt = null;
          resolve(response);
        };
        this.pendingUserPrompt = { question, suggestions, resolve: finish };
        this.once("userPrompt:response", finish);
        unregisterCancellation = this.cancellation.onCancel(() => finish("Operation cancelled"));
        this.emit("userPrompt:required", { question, suggestions });
      });
    });
    this.interactionQueue = request.then(
      () => undefined,
      () => undefined
    );
    return request;
  }

  /**
   * Submit a user response to a pending prompt.
   * Call this from TUI/CLI when user provides input.
   *
   * @param response - The user's response text
   */
  submitUserResponse(response: string): void {
    if (this.pendingUserPrompt) {
      this.pendingUserPrompt.resolve(response);
      this.pendingUserPrompt = null;
    } else {
      // Also emit the event for listeners
      this.emit("userPrompt:response", response);
    }
  }

  /**
   * Check if there's a pending user prompt.
   */
  hasPendingUserPrompt(): boolean {
    return this.pendingUserPrompt !== null;
  }

  /**
   * Get the pending user prompt details.
   */
  getPendingUserPrompt(): { question: string; suggestions?: string[] } | null {
    if (!this.pendingUserPrompt) {
      return null;
    }
    return {
      question: this.pendingUserPrompt.question,
      suggestions: this.pendingUserPrompt.suggestions,
    };
  }

  // ============================================
  // GAP 2 FIX: Completion Signal Handling
  // ============================================

  /**
   * Type guard to check if output is a completion signal (from attempt_completion).
   */
  private isCompletionSignal(output: unknown): output is AttemptCompletionOutput {
    if (!output || typeof output !== "object") {
      return false;
    }

    const maybeCompletion = output as Record<string, unknown>;
    return (
      typeof maybeCompletion.completed === "boolean" && typeof maybeCompletion.result === "string"
    );
  }

  /**
   * Handle completion signal from attempt_completion tool.
   * Sets termination flags and emits event.
   *
   * @param output - The completion signal output
   */
  private handleCompletionSignal(output: AttemptCompletionOutput): void {
    this.logger?.debug("Completion signal detected", {
      result: output.result,
      verified: output.verified,
      verificationPassed: output.verificationPassed,
    });

    // Verification failure is feedback for the next repair iteration, never success.
    this.completionAttempted =
      output.completed && output.result.trim().length > 0 && output.verificationPassed !== false;

    // Set termination flags for the termination checker
    this.terminationManager.setNaturalStop(this.completionAttempted);

    // Emit event for TUI/CLI to display completion
    this.emit("completion:attempted", {
      result: output.result,
      verified: output.verified,
      verificationPassed: output.verificationPassed,
    });
  }

  /**
   * Check if completion was attempted in this session.
   */
  isCompletionAttempted(): boolean {
    return this.completionAttempted;
  }

  /**
   * Reset completion state (for new tasks in same session).
   */
  resetCompletionState(): void {
    this.completionAttempted = false;
  }

  // ============================================
  // GAP 5 FIX: Unified Signal Dispatcher
  // ============================================

  /**
   * Process tool result and handle any embedded signals.
   * This is the unified entry point for all signal handling.
   *
   * Signal priority:
   * 1. Delegation signal (delegate_agent) - spawns subagent
   * 2. User prompt signal (ask_followup_question) - waits for user
   * 3. Completion signal (attempt_completion) - marks task complete
   * 4. Default - stringify and return
   *
   * @param output - The tool execution output
   * @param callId - The tool call ID
   * @param toolName - The tool name
   * @returns Processed result string
   */
  private async processToolResultSignals(
    output: unknown,
    callId: string,
    toolName: string
  ): Promise<string> {
    // 1. Check for delegation signal (handled first as it spawns subagent)
    const delegationResult =
      toolName === "delegate_agent"
        ? await this.handleDelegationSignal(output, callId, toolName)
        : null;
    if (delegationResult !== null) {
      return delegationResult;
    }

    // 2. Check for user prompt signal
    if (toolName === "ask_followup_question" && this.isUserPromptSignal(output)) {
      return await this.handleUserPromptSignal(output);
    }

    // 3. Check for completion signal
    if (toolName === "attempt_completion" && this.isCompletionSignal(output)) {
      this.handleCompletionSignal(output);
      return this.completionAttempted
        ? output.result
        : JSON.stringify({
            ...output,
            completed: false,
            nextAction: !output.result.trim()
              ? "Provide a final answer that summarizes the outcome and verification."
              : "Inspect the verification evidence, repair the remaining issue, and verify again. If blocked, report the blocker accurately.",
          });
    }

    // 4. Default: stringify and return
    return typeof output === "string" ? output : (JSON.stringify(output) ?? "null");
  }

  /**
   * Handle permission required state (T015).
   *
   * Transitions to wait_permission and waits for user response.
   *
   * @param callId - Tool call identifier
   * @param name - Tool name
   * @param input - Tool input parameters
   */
  private requestToolApproval(
    callId: string,
    name: string,
    input: Record<string, unknown>
  ): Promise<boolean> {
    const request = this.interactionQueue.then(async () => {
      if (this.cancellation.isCancelled) return false;
      if (this.listenerCount("permissionRequired") === 0) {
        this.emit(
          "permissionDenied",
          callId,
          name,
          "Approval is required but no interactive approval handler is available"
        );
        return false;
      }
      this.transitionTo("wait_permission");
      const granted = await new Promise<boolean>((resolve) => {
        this.pendingPermission = { callId, name, input, resolve };
        this.emit("permissionRequired", callId, name, input);
      });
      this.pendingPermission = null;
      if (this.cancellation.isCancelled) {
        this.emit("permissionDenied", callId, name, "Operation cancelled");
        return false;
      }
      this.transitionTo("tool_executing");
      if (granted) this.emit("permissionGranted", callId, name);
      else this.emit("permissionDenied", callId, name, "User denied permission");
      return granted;
    });
    this.interactionQueue = request.then(
      () => undefined,
      () => undefined
    );
    return request;
  }

  /**
   * Grant permission for a pending tool call (T015).
   *
   * Call this method when the user approves a tool execution.
   */
  grantPermission(): void {
    if (this.pendingPermission) {
      this.pendingPermission.resolve(true);
    }
  }

  /**
   * Deny permission for a pending tool call (T015).
   *
   * Call this method when the user rejects a tool execution.
   */
  denyPermission(): void {
    if (this.pendingPermission) {
      this.pendingPermission.resolve(false);
    }
  }

  /**
   * Returns the pending permission request, if any (T015).
   */
  getPendingPermission(): { callId: string; name: string; input: Record<string, unknown> } | null {
    if (!this.pendingPermission) {
      return null;
    }
    const { callId, name, input } = this.pendingPermission;
    return { callId, name, input };
  }

  /**
   * Returns the tool executor instance.
   */
  getToolExecutor(): ToolExecutor {
    return this.toolExecutor;
  }

  /**
   * Returns the stream handler instance (Step 7 refactor).
   *
   * This allows external consumers to access stream state
   * or configure callbacks.
   */
  getStreamHandler(): AgentStreamHandler {
    return this.streamHandler;
  }

  /**
   * Returns the StreamProcessor instance if enabled (T042).
   *
   * This allows external consumers to configure additional hooks
   * or access the processor directly.
   */
  getStreamProcessor(): StreamProcessor | undefined {
    return this.streamProcessor;
  }

  // ============================================
  // Skills System Integration (T053)
  // ============================================

  /**
   * Returns the SkillManager instance if enabled.
   */
  getSkillManager(): SkillManager | undefined {
    return this.skillsIntegration.getSkillManager();
  }

  /**
   * Returns currently active skills for this session.
   */
  getActiveSkills(): SkillLoaded[] {
    return this.skillsIntegration.getActiveSkills();
  }

  // ============================================
  // Cost Limit Integration (Phase 35+)
  // ============================================

  /**
   * Returns the CostLimitIntegration instance if configured.
   */
  getCostLimitIntegration(): CostLimitIntegration | undefined {
    return this.costManager.getIntegration();
  }

  /**
   * Check if cost limits allow continuation.
   *
   * @returns true if within limits or no limits configured
   */
  checkCostLimits(): boolean {
    return this.costManager.checkLimits();
  }

  /**
   * Grant approval to continue past cost limit.
   *
   * @param extendLimit - Optional new limits to set
   */
  grantCostApproval(extendLimit?: { cost?: number; requests?: number }): void {
    this.costApprovalDenied = false;
    this.costManager.grantApproval(extendLimit);
  }

  /**
   * Deny approval (stop execution due to cost limit).
   */
  denyCostApproval(): void {
    this.costApprovalDenied = true;
    this.costManager.denyApproval();
  }

  /**
   * Get tool restrictions from active skills.
   * Returns allowed and denied tool lists based on skill compatibility settings.
   */
  getSkillToolRestrictions(): { allowed: string[]; denied: string[] } {
    return this.skillsIntegration.getSkillToolRestrictions();
  }

  /**
   * Pause stream processing.
   * Call resume() to continue.
   */
  pause(): void {
    if (this.state === "streaming") {
      this.pauseSignal.pause();
      this.transitionTo("paused");
    }
  }

  /**
   * Resume paused stream processing.
   */
  resume(): void {
    if (this.state === "paused") {
      this.pauseSignal.resume();
      this.transitionTo("streaming");
    }
  }

  /**
   * Check if stream processing is currently paused.
   */
  isPaused(): boolean {
    return this.pauseSignal.isPaused();
  }

  /**
   * Cancels the current operation.
   *
   * This will:
   * - Abort any pending LLM requests
   * - Cancel pending tool executions
   * - Transition to terminated state
   *
   * @param reason - Optional reason for cancellation
   */
  cancel(reason?: string, options?: { closeSession?: boolean }): Promise<void> {
    this.cancellation.cancel(reason);
    this.costManager.denyApproval();
    this.pendingPermission?.resolve(false);
    this.pendingUserPrompt?.resolve("Operation cancelled");
    this.abortController?.abort();
    this.pauseSignal.reset();
    this.transitionTo("terminated");

    // Emit terminated event with reason (T038 fix)
    this.emit("terminated", TerminationReason.CANCELLED, {
      shouldTerminate: true,
      reason: TerminationReason.CANCELLED,
      metadata: reason ? { stepsExecuted: this.terminationManager.getStepCount() } : undefined,
    });

    // Also emit complete to finalize any pending operations (T038 fix)
    this.emit("complete");

    // A stopped turn can resume in the same workspace with its rules intact.
    if (options?.closeSession) {
      return Promise.all([
        cleanupBrowser(this.config.sessionId),
        this.agentsIntegration?.dispose().catch((error) => {
          this.logger?.warn("Error disposing AGENTS.md integration", { error });
        }),
      ]).then(() => {});
    }
    return Promise.resolve();
  }
}
