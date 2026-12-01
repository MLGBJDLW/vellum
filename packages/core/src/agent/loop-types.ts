import type { ReasoningEffort, ToolDefinition } from "@vellum/provider";
import type { TokenUsage } from "@vellum/shared";
import type { DelegationUpdate } from "../agents/orchestrator/checkpoint.js";
import type { OrchestratorCore } from "../agents/orchestrator/core.js";
import type { SubsessionManager } from "../agents/session/subsession-manager.js";
import type { EvidencePackSystem } from "../context/evidence/index.js";
import type { CostService } from "../cost/service.js";
import type { CostLimitsConfig } from "../cost/types-limits.js";
import type { LLMLogger } from "../logger/llm-logger.js";
import type { Logger } from "../logger/logger.js";
import type { PromptBuilder } from "../prompts/prompt-builder.js";
import type { SessionMessage } from "../session/index.js";
import type { SkillManagerOptions } from "../skill/manager.js";
import type { SkillConfig } from "../skill/types.js";
import type { StreamProcessorConfig, StreamProcessorHooks } from "../streaming/processor.js";
import type { TelemetryInstrumentor } from "../telemetry/instrumentor.js";
import type { ExecutionResult, PermissionChecker, ToolExecutor } from "../tool/index.js";
import type { ToolMode } from "./code-mode.js";
import type { ContextManageResult, ContextManagerConfig } from "./context-integration.js";
import type { AgentLevel } from "./level.js";
import type { CombinedLoopResult } from "./loop-detection.js";
import type { ModeConfig } from "./modes.js";
import type { AgentState, StateContext } from "./state.js";
import type { StreamingLoopConfig, StreamingLoopResult } from "./streaming-loop-detector.js";
import type { TerminationLimits, TerminationReason, TerminationResult } from "./termination.js";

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
