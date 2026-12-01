/**
 * Default Permission Checker for Vellum
 *
 * Implements the PermissionChecker interface by integrating all permission components.
 * This is the main entry point for permission checking in the tool executor.
 *
 * Implements REQ-014: Main permission checker integration.
 *
 * @module @vellum/core/permission
 */

import { isAbsolute } from "node:path";
import {
  isWithinWorkingDir,
  isWithinWorkingDirSecureSync,
} from "../builtin/utils/path-security.js";
import type { PermissionChecker, PermissionDecision } from "../tool/executor.js";
import type { ToolContext } from "../types/tool.js";

import { type AskResult, type PermissionAskHandler, PermissionAskService } from "./ask-service.js";
import { AutoApprovalLimitsHandler } from "./auto-approval.js";
import { DangerousOperationDetector } from "./danger-detector.js";
import { LSP_TOOL_PERMISSIONS } from "./defaults.js";
import {
  createPermissionCheckEvent,
  createPermissionDeniedEvent,
  createPermissionGrantedEvent,
  PermissionEventBus,
  type PermissionGrantedEvent,
} from "./event-bus.js";
import { SessionPermissionManager } from "./session-manager.js";
import { shellSessionPermission } from "./shell-session.js";
import {
  isToolAllowedByGroups,
  type PermissionToolGroupConfig,
  type ToolGroupCheckResult,
} from "./tool-groups.js";
import { TrustPresetManager } from "./trust-manager.js";
import {
  createPermissionInfo,
  isAllowed,
  isDenied,
  type PatternPermission,
  type PermissionLevel,
} from "./types.js";
import { Wildcard } from "./wildcard.js";

// ============================================
// Types
// ============================================

/**
 * Permission type mapping from tool kind to config key.
 */
type PermissionType =
  | "read"
  | "other"
  | "edit"
  | "delete"
  | "bash"
  | "webfetch"
  | "external_directory"
  | "doom_loop"
  | "mcp";

const GIT_INSPECTION_TOOLS = new Set(["git_status", "git_diff", "git_log"]);
const COMMAND_TOOLS = new Set([
  "shell",
  "bash",
  "shell_session",
  "execute",
  "execute_command",
  "bash_execute",
  "attempt_completion",
]);
const NETWORK_TOOLS = new Set([
  "web_search",
  "web_fetch",
  "fetch_url",
  "fetch_tool",
  "search_tool",
  "doc_lookup",
  "browser",
]);

function gitInspectionCommand(tool: string, input: Record<string, unknown>) {
  if (GIT_INSPECTION_TOOLS.has(tool)) return `git ${tool.slice(4)}`;
  if (input.action === "list") {
    if (tool === "git_branch") return input.remote ? "git branch -a" : "git branch";
    if (tool === "git_stash") return "git stash list";
  }
  return undefined;
}

const WORKSPACE_READS = new Set([
  "read",
  "read_file",
  "read_many_files",
  "glob",
  "search_files",
  "codebase_search",
  "list_dir",
  "recall_memory",
]);
const EDIT_OPERATIONS = new Set([
  "write",
  "edit",
  "edit_file",
  "write_file",
  "apply_diff",
  "apply_patch",
  "multi_edit",
  "insert_at_line",
  "search_and_replace",
  "smart_edit",
  "copy_file",
  "move_file",
  "create_directory",
  "todo_write",
  "todo_manage",
  "save_memory",
  "lsp_format",
  "lsp_rename",
]);

/**
 * Options for DefaultPermissionChecker.
 */
export interface DefaultPermissionCheckerOptions {
  /** Trust manager for preset resolution */
  trustManager?: TrustPresetManager;
  /** Session manager for session-scoped permissions */
  sessionManager?: SessionPermissionManager;
  /** Danger detector for dangerous operation checks */
  dangerDetector?: DangerousOperationDetector;
  /** Ask service for user prompts */
  askService?: PermissionAskService;
  /** Auto-approval limits handler */
  autoApprovalHandler?: AutoApprovalLimitsHandler;
  /** Event bus for permission events */
  eventBus?: PermissionEventBus;
  /** Initial permission ask handler */
  askHandler?: PermissionAskHandler;
  /** Whether to emit events (default: true) */
  emitEvents?: boolean;
  /** Tool group configurations for group-based permission checks */
  toolGroups?: PermissionToolGroupConfig[];
}

/**
 * Result of permission resolution with metadata.
 */
export interface PermissionResolutionResult {
  /** Final permission decision */
  decision: PermissionDecision;
  /** Source of the decision */
  source:
    | "config"
    | "session"
    | "user"
    | "danger"
    | "auto-limit"
    | "timeout"
    | "default"
    | "tool-group";
  /** Reason for the decision */
  reason: string;
  /** Whether this was from a cached decision */
  cached: boolean;
  /** Matched pattern if applicable */
  matchedPattern?: string;
  /** Auto-approve hint from tool group config */
  autoApprove?: boolean;
}

// Note: Tool kind mapping is handled via inferPermissionType based on tool name and params

// ============================================
// DefaultPermissionChecker
// ============================================

/**
 * Default implementation of PermissionChecker.
 *
 * Integrates:
 * - TrustManager for preset-based config resolution
 * - SessionPermissionManager for session-scoped permissions
 * - DangerousOperationDetector for safety checks
 * - PermissionAskService for user prompts
 * - AutoApprovalLimitsHandler for rate limiting
 * - PermissionEventBus for event notifications
 *
 * @example
 * ```typescript
 * const checker = createDefaultPermissionChecker({
 *   askHandler: async (info, ctx) => {
 *     // Show UI and get response
 *     return await showPermissionDialog(info, ctx.signal);
 *   },
 * });
 *
 * // Use in tool executor
 * const executor = new ToolExecutor({
 *   permissionChecker: checker,
 * });
 *
 * // Or check directly
 * const decision = await checker.checkPermission('bash', { command: 'ls' }, context);
 * ```
 */
export class DefaultPermissionChecker implements PermissionChecker {
  readonly reuseCallApproval = true;
  readonly #trustManager: TrustPresetManager;
  readonly #sessionManager: SessionPermissionManager;
  readonly #dangerDetector: DangerousOperationDetector;
  readonly #askService: PermissionAskService;
  readonly #autoApprovalHandler: AutoApprovalLimitsHandler;
  readonly #eventBus: PermissionEventBus;
  readonly #emitEvents: boolean;
  #toolGroups: PermissionToolGroupConfig[];

  /**
   * Creates a new DefaultPermissionChecker.
   *
   * @param options - Configuration options
   */
  constructor(options: DefaultPermissionCheckerOptions = {}) {
    this.#trustManager = options.trustManager ?? new TrustPresetManager();
    this.#sessionManager = options.sessionManager ?? new SessionPermissionManager();
    this.#dangerDetector = options.dangerDetector ?? new DangerousOperationDetector();
    this.#askService = options.askService ?? new PermissionAskService();
    this.#autoApprovalHandler = options.autoApprovalHandler ?? new AutoApprovalLimitsHandler();
    this.#eventBus = options.eventBus ?? new PermissionEventBus();
    this.#emitEvents = options.emitEvents ?? true;
    this.#toolGroups = options.toolGroups ?? [];

    // Set initial ask handler if provided
    if (options.askHandler) {
      this.#askService.setHandler(options.askHandler);
    }
  }

  /**
   * Check if a tool execution is permitted.
   *
   * Flow:
   * 1. Detect dangerous operations → deny if critical
   * 2. Check session cache → return cached decision if found
   * 3. Resolve from config → return if allow or deny
   * 4. Ask user → handle response (once/always/reject)
   * 5. Handle timeout → default to deny (EC-006)
   *
   * @param toolName - Name of the tool being executed
   * @param params - Parameters passed to the tool
   * @param context - Tool execution context
   * @returns Permission decision
   */
  async checkPermission(
    toolName: string,
    params: unknown,
    context: ToolContext
  ): Promise<PermissionDecision> {
    const result = await this.checkPermissionWithDetails(toolName, params, context);
    return result.decision;
  }

  /**
   * Check permission with full resolution details.
   *
   * @param toolName - Name of the tool
   * @param params - Tool parameters
   * @param context - Tool context
   * @returns Full resolution result with metadata
   */
  async checkPermissionWithDetails(
    toolName: string,
    params: unknown,
    context: ToolContext
  ): Promise<PermissionResolutionResult> {
    const input = (params ?? {}) as Record<string, unknown>;
    const sessionOperation =
      toolName === "shell_session" ? shellSessionPermission(input) : undefined;
    const inspection = sessionOperation?.readOnly
      ? sessionOperation.command
      : gitInspectionCommand(toolName, input);
    const permissionType = inspection ? "read" : this.#inferPermissionType(toolName, params);
    const pattern =
      sessionOperation?.command ??
      inspection ??
      this.#extractPattern(toolName, params, permissionType);
    // Legacy command/network aliases still obey configured denials. An unrecognized
    // tool may not inherit a blanket allow just by choosing its name or input keys.
    const unrecognized =
      (permissionType === "bash" &&
        !COMMAND_TOOLS.has(toolName) &&
        !(toolName === "git_branch" && pattern)) ||
      (permissionType === "webfetch" &&
        !NETWORK_TOOLS.has(toolName) &&
        !toolName.startsWith("network:"));
    let sessionPattern = pattern;
    if (sessionOperation)
      sessionPattern = JSON.stringify([toolName, sessionOperation.scope, pattern]);
    else if (inspection) sessionPattern = JSON.stringify([toolName, input]);
    else if (unrecognized && pattern) sessionPattern = JSON.stringify([toolName, pattern]);
    // Emit check event
    if (this.#emitEvents) {
      this.#eventBus.emit(
        "permissionCheck",
        createPermissionCheckEvent(toolName, permissionType, {
          params: params as Record<string, unknown>,
          sessionId: context.sessionId,
        })
      );
    }

    const danger = this.#checkDanger(toolName, params, permissionType, context, pattern);
    if (danger?.decision === "deny") {
      this.#emitDenied(toolName, permissionType, danger.reason, true, context.sessionId);
      return danger;
    }
    const configResult = this.#resolveFromConfig(permissionType, pattern, inspection);
    if (configResult.decision === "deny") {
      this.#emitDenied(toolName, permissionType, configResult.reason, true, context.sessionId);
      return configResult;
    }

    // Step 0: Check tool group permissions (if configured)
    const toolGroupResult = this.#checkToolGroups(toolName, params, permissionType);
    if (toolGroupResult) {
      if (toolGroupResult.decision === "deny") {
        this.#emitDenied(toolName, permissionType, toolGroupResult.reason, true, context.sessionId);
        return toolGroupResult;
      }
    }
    // The built-in reader asks once, after resolving the exact file to open.
    if (
      toolName === "read_file" &&
      context.approveExternalRead &&
      pattern &&
      isAbsolute(pattern) &&
      !isWithinWorkingDir(pattern, context.workingDir)
    ) {
      return {
        decision: "allow",
        source: "default",
        reason: "External read requires exact-path approval",
        cached: false,
      };
    }
    // Automatic decisions yield back to the operator when a configured budget is reached.
    const session = this.#checkSessionCache(permissionType, sessionPattern);
    const automatic =
      !danger &&
      toolGroupResult?.autoApprove &&
      permissionType !== "delete" &&
      permissionType !== "mcp" &&
      permissionType !== "external_directory"
        ? toolGroupResult
        : (session ?? (!danger && !unrecognized ? configResult : undefined));
    if (
      automatic?.decision === "deny" ||
      (automatic?.decision === "allow" && !this.#autoApprovalHandler.isLimitReached())
    ) {
      if (automatic.decision === "allow")
        this.#autoApprovalHandler.recordApproval({ type: permissionType });
      this.#emitGrantedOrDenied(toolName, permissionType, automatic, context.sessionId, pattern);
      return automatic;
    }

    // Step 4: Ask user (if handler is set)
    const askResult = await this.#askUser(
      toolName,
      permissionType,
      sessionPattern,
      params,
      context
    );
    this.#emitGrantedOrDenied(toolName, permissionType, askResult, context.sessionId, pattern);
    return askResult;
  }

  /**
   * Set the permission ask handler.
   *
   * @param handler - Handler for user prompts
   */
  setAskHandler(handler: PermissionAskHandler | undefined): void {
    this.#askService.setHandler(handler);
  }

  /**
   * Get the ask service for direct access.
   */
  get askService(): PermissionAskService {
    return this.#askService;
  }

  /**
   * Get the session manager for direct access.
   */
  get sessionManager(): SessionPermissionManager {
    return this.#sessionManager;
  }

  /**
   * Get the trust manager for direct access.
   */
  get trustManager(): TrustPresetManager {
    return this.#trustManager;
  }

  /**
   * Get the event bus for subscriptions.
   */
  get eventBus(): PermissionEventBus {
    return this.#eventBus;
  }

  /**
   * Get the auto-approval handler for stats/reset.
   */
  get autoApprovalHandler(): AutoApprovalLimitsHandler {
    return this.#autoApprovalHandler;
  }

  /**
   * Reset session state (call at session start).
   */
  resetSession(): void {
    this.#sessionManager.clear();
    this.#autoApprovalHandler.reset();
  }

  /**
   * Set tool group configurations.
   *
   * @param groups - Array of tool group configurations
   */
  setToolGroups(groups: PermissionToolGroupConfig[]): void {
    this.#toolGroups = groups;
  }

  /**
   * Get current tool group configurations.
   */
  get toolGroups(): PermissionToolGroupConfig[] {
    return this.#toolGroups;
  }

  // ============================================
  // Private Methods
  // ============================================

  /**
   * Check tool group permissions.
   *
   * Returns null if no tool groups are configured or the tool is allowed.
   * Returns a deny result if the tool is not allowed by group config.
   * Returns an allow result if the tool group has autoApprove enabled.
   */
  #checkToolGroups(
    toolName: string,
    params: unknown,
    _permissionType: PermissionType
  ): PermissionResolutionResult | null {
    // Skip if no tool groups configured
    if (this.#toolGroups.length === 0) {
      return null;
    }

    // Extract file path from params if present
    let filePath: string | undefined;
    if (params && typeof params === "object") {
      const p = params as Record<string, unknown>;
      if (typeof p.path === "string") {
        filePath = p.path;
      } else if (typeof p.filePath === "string") {
        filePath = p.filePath;
      }
    }

    // Check against tool groups
    const result: ToolGroupCheckResult = isToolAllowedByGroups(
      toolName === "read_external_file" ? "read_file" : toolName,
      filePath,
      this.#toolGroups
    );

    if (!result.allowed) {
      return {
        decision: "deny",
        source: "tool-group",
        reason: result.reason ?? "Tool not allowed by group configuration",
        cached: false,
      };
    }

    // If allowed with autoApprove, return allow immediately
    if (result.autoApprove) {
      return {
        decision: "allow",
        source: "tool-group",
        reason: "Auto-approved by tool group configuration",
        cached: false,
        autoApprove: true,
      };
    }

    // Allowed but no autoApprove - continue to other checks
    return null;
  }

  /**
   * Infer permission type from tool name and params.
   */
  #inferPermissionType(toolName: string, params: unknown): PermissionType {
    // Check for known tool patterns
    const lowerName = toolName.toLowerCase();
    // A server-selected name like mcp:server/write_file must retain MCP permissions.
    if (lowerName.startsWith("mcp:")) return "mcp";
    if (lowerName === "read_external_file") return "external_directory";
    if (lowerName === "delete_file" || lowerName === "delete") return "delete";
    if (
      WORKSPACE_READS.has(lowerName) ||
      (Object.hasOwn(LSP_TOOL_PERMISSIONS, lowerName) &&
        LSP_TOOL_PERMISSIONS[lowerName as keyof typeof LSP_TOOL_PERMISSIONS] === "read") ||
      lowerName === "lsp_completion" ||
      lowerName === "lsp_implementation"
    )
      return "read";

    if (
      lowerName.startsWith("git_") ||
      lowerName.includes("bash") ||
      lowerName.includes("shell") ||
      lowerName.includes("exec")
    ) {
      return "bash";
    }
    if (EDIT_OPERATIONS.has(lowerName)) {
      return "edit";
    }
    if (
      lowerName.startsWith("network:") ||
      lowerName === "web_search" ||
      lowerName === "search_tool" ||
      lowerName === "doc_lookup" ||
      lowerName.includes("fetch") ||
      lowerName.includes("http") ||
      lowerName.includes("browser")
    ) {
      return "webfetch";
    }
    if (lowerName.includes("mcp")) {
      return "mcp";
    }

    // Check params for command (indicates bash)
    if (params && typeof params === "object" && "command" in params) {
      return "bash";
    }

    // These builtins retain their own scope checks during execution.
    if (
      [
        "delegate_agent",
        "ask_followup_question",
        "attempt_completion",
        "skill",
        "switch_workspace",
      ].includes(lowerName)
    )
      return "edit";
    return "other";
  }

  /**
   * Extract the relevant pattern for permission matching.
   */
  #extractPattern(
    toolName: string,
    params: unknown,
    permissionType: PermissionType
  ): string | undefined {
    if (permissionType === "mcp") return toolName;
    if (!params || typeof params !== "object") {
      return undefined;
    }

    const p = params as Record<string, unknown>;

    switch (permissionType) {
      case "bash":
        if (toolName.startsWith("git_")) {
          if (
            toolName === "git_branch" &&
            p.action === "create" &&
            typeof p.name === "string" &&
            /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(p.name)
          )
            return `git branch ${p.name}`;
          return undefined;
        }
        // Use command for pattern
        if (typeof p.command === "string") {
          return p.command;
        }
        break;
      case "read":
      case "edit":
      case "external_directory":
      case "delete":
        // Use file path for pattern
        if (typeof p.path === "string") {
          return p.path;
        }
        if (typeof p.filePath === "string") {
          return p.filePath;
        }
        break;
      case "webfetch":
        // Use URL for pattern
        if (typeof p.url === "string") {
          return p.url;
        }
        break;
    }

    return undefined;
  }

  /**
   * Check for dangerous operations.
   */
  #checkDanger(
    toolName: string,
    params: unknown,
    permissionType: PermissionType,
    context: ToolContext,
    pattern?: string
  ): PermissionResolutionResult | null {
    if (
      permissionType === "read" ||
      permissionType === "other" ||
      permissionType === "edit" ||
      permissionType === "delete" ||
      permissionType === "external_directory"
    ) {
      const p = (params ?? {}) as Record<string, unknown>;
      const paths = [
        p.path,
        p.filePath,
        p.source,
        p.destination,
        ...(permissionType === "read" ? [p.cwd] : []),
        ...(Array.isArray(p.paths) ? p.paths : []),
      ];
      const operation =
        permissionType === "delete"
          ? "delete"
          : permissionType === "read" || permissionType === "external_directory"
            ? "read"
            : "write";
      for (const path of paths) {
        if (typeof path !== "string") continue;
        const result = this.#dangerDetector.checkFile(path, { operation });
        if (result.isDangerous)
          return { decision: "deny", source: "danger", reason: result.reason, cached: false };
        if (permissionType === "read") {
          const resolved = isWithinWorkingDirSecureSync(path, context.workingDir);
          const externalApproval =
            toolName === "read_file" && isAbsolute(path) && context.approveExternalRead;
          if (!resolved.safe && !externalApproval) {
            return {
              decision: "deny",
              source: "danger",
              reason: "Read is outside the workspace",
              cached: false,
            };
          }
          const target = this.#dangerDetector.checkFile(resolved.realPath, { operation });
          if (target.isDangerous)
            return { decision: "deny", source: "danger", reason: target.reason, cached: false };
        }
      }
    }
    if (permissionType !== "bash") {
      return null;
    }

    if (!pattern) {
      return null;
    }

    const dangerResult = this.#dangerDetector.checkCommand(pattern);

    if (dangerResult.isDangerous && dangerResult.severity === "critical") {
      return {
        decision: "deny",
        source: "danger",
        reason: dangerResult.reason,
        cached: false,
        matchedPattern: dangerResult.details?.matchedPattern,
      };
    }

    if (dangerResult.isDangerous && dangerResult.severity === "high") {
      return { decision: "ask", source: "danger", reason: dangerResult.reason, cached: false };
    }
    return null;
  }

  /**
   * Check session cache for cached permission.
   */
  #checkSessionCache(
    permissionType: PermissionType,
    pattern?: string
  ): PermissionResolutionResult | null {
    const result = this.#sessionManager.has({ type: permissionType, pattern });

    if (
      permissionType === "external_directory" &&
      result.level === "allow" &&
      (result.entry?.pattern !== pattern ||
        result.entry?.metadata?.literal !== true ||
        result.entry.source !== "user")
    )
      return null;
    if (result.hasPermission && result.level) {
      return {
        decision: this.#levelToDecision(result.level),
        source: "session",
        reason: `Session permission: ${result.level}`,
        cached: true,
      };
    }

    return null;
  }

  /**
   * Resolve permission from config.
   */
  #resolveFromConfig(
    permissionType: PermissionType,
    pattern: string | undefined,
    inspection?: string
  ): PermissionResolutionResult {
    const config = this.#trustManager.getEffectiveConfig();
    let patternPermission: PatternPermission | undefined;
    if (permissionType === "mcp" && pattern) {
      const [server, tool] = pattern.replace(/^mcp:/, "").split("/");
      const serverRule = server && config.mcp && Wildcard.findMatch(server, config.mcp);
      patternPermission =
        typeof serverRule === "object" && tool
          ? Wildcard.resolvePermission(tool, serverRule)
          : serverRule || undefined;
    } else if (permissionType === "other") {
      patternPermission = config.edit === "deny" ? "deny" : "ask";
    } else if (permissionType === "read" && inspection) {
      // Operator-defined shell restrictions also apply to typed inspection tools.
      const shell = this.#trustManager.configuredPermissions?.bash;
      const rule =
        typeof shell === "object" ? Wildcard.resolvePermission(inspection, shell) : shell;
      patternPermission =
        rule === "deny" || config.read === "deny" ? "deny" : rule === "ask" ? "ask" : config.read;
    } else if (permissionType === "external_directory") {
      patternPermission = config.external_directory === "deny" ? "deny" : "ask";
    } else if (permissionType === "delete") {
      patternPermission = config.edit === "deny" ? "deny" : "ask";
    } else if (permissionType !== "mcp") {
      patternPermission = config[permissionType];
    }

    if (patternPermission === undefined) {
      return {
        decision: "ask",
        source: "default",
        reason: "No config found, defaulting to ask",
        cached: false,
      };
    }

    // Simple permission level
    if (typeof patternPermission === "string") {
      const level = patternPermission as PermissionLevel;
      return {
        decision: this.#levelToDecision(level),
        source: "config",
        reason: `Config permission: ${level}`,
        cached: false,
      };
    }

    // Pattern-based permission
    if (pattern && typeof patternPermission === "object") {
      const level = Wildcard.resolvePermission(pattern, patternPermission);
      if (level) {
        return {
          decision: this.#levelToDecision(level),
          source: "config",
          reason: `Config pattern permission: ${level}`,
          cached: false,
          matchedPattern: pattern,
        };
      }
    }

    return {
      decision: "ask",
      source: "default",
      reason: "No matching pattern in config",
      cached: false,
    };
  }

  /**
   * Ask user for permission.
   */
  async #askUser(
    toolName: string,
    permissionType: PermissionType,
    pattern: string | undefined,
    params: unknown,
    context: ToolContext
  ): Promise<PermissionResolutionResult> {
    // Create permission info
    const info = createPermissionInfo(
      permissionType,
      `Allow ${toolName}?`,
      context.sessionId,
      context.messageId,
      {
        pattern,
        callId: context.callId,
        metadata: {
          toolName,
          // Surface params for UI renderers (e.g., TUI PermissionDialog).
          // NOTE: Callers should take care not to persist/log sensitive values.
          params:
            params && typeof params === "object" && params !== null
              ? (params as Record<string, unknown>)
              : { value: params },
        },
      }
    );

    // Ask for permission
    const askResult = await this.#askService.askPermission(info, { signal: context.abortSignal });

    // Handle response
    return this.#handleAskResponse(askResult, permissionType, pattern);
  }

  /**
   * Handle ask response and update session.
   */
  #handleAskResponse(
    askResult: AskResult,
    permissionType: PermissionType,
    pattern?: string
  ): PermissionResolutionResult {
    // Timeout - deny
    if (askResult.timedOut) {
      return {
        decision: "deny",
        source: "timeout",
        reason: "Permission prompt timed out (EC-006)",
        cached: false,
      };
    }

    // Process response
    switch (askResult.response) {
      case "once":
        // Allow this time only, don't cache
        this.#autoApprovalHandler.resetOnUserMessage();
        return {
          decision: "allow",
          source: "user",
          reason: "User granted permission (once)",
          cached: false,
        };

      case "always":
        // Grant and cache for session
        if (pattern)
          this.#sessionManager.grant({ type: permissionType, pattern }, "allow", {
            source: "user",
            metadata: { literal: true },
          });
        this.#autoApprovalHandler.resetOnUserMessage();
        return {
          decision: "allow",
          source: "user",
          reason: "User granted permission (always)",
          cached: false,
        };
      default:
        // Deny this action
        return {
          decision: "deny",
          source: "user",
          reason: "User denied permission",
          cached: false,
        };
    }
  }

  /**
   * Convert permission level to decision.
   */
  #levelToDecision(level: PermissionLevel): PermissionDecision {
    if (isAllowed(level)) return "allow";
    if (isDenied(level)) return "deny";
    return "ask";
  }

  /**
   * Emit granted or denied event based on result.
   */
  #emitGrantedOrDenied(
    toolName: string,
    permissionType: PermissionType,
    result: PermissionResolutionResult,
    sessionId: string,
    pattern?: string
  ): void {
    if (!this.#emitEvents) return;

    if (result.decision === "allow") {
      const grantType = this.#sourceToGrantType(result.source);
      this.#eventBus.emit(
        "permissionGranted",
        createPermissionGrantedEvent(toolName, permissionType, grantType, {
          pattern,
          sessionId,
        })
      );
    } else if (result.decision === "deny") {
      this.#emitDenied(
        toolName,
        permissionType,
        result.reason,
        result.source !== "user",
        sessionId
      );
    }
  }

  /**
   * Emit denied event.
   */
  #emitDenied(
    toolName: string,
    permissionType: PermissionType,
    reason: string,
    isAutoDenial: boolean,
    sessionId?: string
  ): void {
    if (!this.#emitEvents) return;

    this.#eventBus.emit(
      "permissionDenied",
      createPermissionDeniedEvent(toolName, permissionType, reason, isAutoDenial, {
        sessionId,
      })
    );
  }

  /**
   * Map resolution source to grant type.
   */
  #sourceToGrantType(
    source: PermissionResolutionResult["source"]
  ): PermissionGrantedEvent["grantType"] {
    switch (source) {
      case "config":
        return "config";
      case "session":
        return "auto";
      case "user":
        return "user-once"; // Could be user-always, but we lose that info
      case "tool-group":
        return "auto";
      default:
        return "auto";
    }
  }
}

// ============================================
// Factory Function
// ============================================

/**
 * Create a DefaultPermissionChecker with default wiring.
 *
 * This is the recommended way to create a permission checker for most use cases.
 *
 * @param options - Optional configuration overrides
 * @returns Configured DefaultPermissionChecker instance
 *
 * @example
 * ```typescript
 * // Basic usage
 * const checker = createDefaultPermissionChecker();
 *
 * // With TUI handler
 * const checker = createDefaultPermissionChecker({
 *   askHandler: async (info, ctx) => {
 *     return await tuiShowPermissionPrompt(info, ctx.signal);
 *   },
 * });
 *
 * // With custom trust preset
 * const checker = createDefaultPermissionChecker({
 *   trustManager: new TrustPresetManager({ cliPreset: 'cautious' }),
 * });
 *
 * // Use with ToolExecutor
 * const executor = new ToolExecutor({
 *   permissionChecker: checker,
 * });
 * ```
 */
export function createDefaultPermissionChecker(
  options?: DefaultPermissionCheckerOptions
): DefaultPermissionChecker {
  return new DefaultPermissionChecker(options);
}
