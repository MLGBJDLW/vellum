import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  AgentLoop,
  AgentRole,
  ApprovalPolicy,
  CodingMode,
  EnterpriseHooks as CoreEnterpriseHooks,
  CredentialManager,
  EnterpriseToolCallInfo,
  SandboxPolicy,
  Session,
  SessionMode,
  ToolExecutor,
  ToolRegistry,
} from "@vellum/core";
import {
  addCheckpoint,
  BUILTIN_CODING_MODES,
  calculateCostBreakdown,
  createCheckpoint,
  createCostService,
  createModeManager,
  createRoleManager,
  createSession,
  createToolRegistry,
  createUserMessage,
  DefaultPermissionChecker,
  executeShell,
  expandAllMentions,
  getTextContent,
  loadSessionTodos,
  PathTrustManager,
  ProjectMemoryService,
  policyToTrustPreset,
  registerAllBuiltinTools,
  registerGitTools,
  SearchService,
  SessionListService,
  SessionParts,
  StorageManager,
  setTuiModeActive,
  shouldRunOnboarding,
  TerminationReason,
  updateSessionMetadata,
} from "@vellum/core";
import {
  DEFAULT_MODEL_IDS,
  getDefaultModelId,
  getProviderModels,
  getSupportedProviders,
  getUsageInputTokens,
  getUsageOutputTokens,
} from "@vellum/provider";
import { createId } from "@vellum/shared";
import { Box, Text, useApp as useInkApp, useStdout } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { executeTaskCommand } from "./commands/active-run.js";
import type { DefaultContextProvider } from "./commands/index.js";
import {
  agentSlashCommands,
  agentsCommand,
  CommandExecutor,
  CommandRegistry,
  clearCommand,
  commitCommand,
  condenseCommand,
  configSlashCommands,
  copyCommand,
  costCommand,
  costResetCommand,
  createBatchCommand,
  createContextProvider,
  createCredentialManager,
  createResumeCommand,
  createSearchCommand,
  createSessionCommand,
  customAgentsCommand,
  diffModeSlashCommands,
  enhancedAuthCommands,
  envCommand,
  exitCommand,
  getEffectiveThinkingConfig,
  getThinkingState,
  helpCommand,
  initPromptsCommand,
  initSlashCommand,
  installCommand,
  languageCommand,
  lspSlashCommand,
  mcpSlashCommands,
  memoryCommand,
  metricsCommands,
  migratePromptsCommand,
  modelCommand,
  onboardCommand,
  openCommand,
  persistenceCommands,
  progressCommand,
  promptPrioritySlashCommands,
  promptValidateCommand,
  type ResumeSessionEventData,
  registerUserCommands,
  sandboxCommand,
  sessionCommand,
  setAgentCommandsManager,
  setCondenseCommandLoop,
  setCopyCommandLoop,
  setCostCommandsService,
  setHelpRegistry,
  setMcpCommandsHub,
  setModeCommandsManager,
  setModelCommandConfig,
  setPersistenceRef,
  setRoleManager,
  setThemeContext,
  settingsSlashCommands,
  setVimCallbacks,
  specSlashCommand,
  statusCommand,
  subscribeToThinkingState,
  themeSlashCommands,
  thinkSlashCommands,
  trustSlashCommands,
  tutorialCommand,
  uninstallCommand,
  usageCommand,
  vimSlashCommands,
  webSearchSlashCommands,
  workflowCommands,
} from "./commands/index.js";
import { modeSlashCommands } from "./commands/mode.js";
import { switchToModel } from "./commands/model.js";
import { mouseSlashCommands } from "./commands/mouse.js";
import { createPermissionsCommand } from "./commands/permissions.js";
import { roleSlashCommands } from "./commands/role.js";
import { getThinkingEffortOptions } from "./commands/think.js";
import { createToolModeCommand } from "./commands/tool-mode.js";
import type { AsyncOperation, CommandResult, InteractivePrompt } from "./commands/types.js";
import {
  checkUpdateOnStartup,
  createUpgradeCommand,
  type ReleaseStatus,
} from "./commands/update.js";
import { getWorkspaceLspHub } from "./lsp-runtime.js";
import { createInteractiveAskHandler } from "./mcp-runtime.js";
import { getOrchestrator } from "./orchestrator-singleton.js";
import { executeShutdownCleanup, getShutdownCleanup, setShutdownCleanup } from "./shutdown.js";
import { useAgentAdapter } from "./tui/adapters/agent-adapter.js";
import { toSessionMessages, toUIMessages } from "./tui/adapters/message-adapter.js";
import {
  createMemorySessionStorage,
  type SessionStorage,
  useSessionAdapter,
} from "./tui/adapters/session-adapter.js";
import { Banner } from "./tui/components/Banner/index.js";
import { BacktrackControls } from "./tui/components/backtrack/BacktrackControls.js";
import { CheckpointDiffView } from "./tui/components/Checkpoint/CheckpointDiffView.js";
import { SnapshotCheckpointPanel } from "./tui/components/Checkpoint/SnapshotCheckpointPanel.js";
import { ConnectedLspSetupPanel } from "./tui/components/ConnectedLspSetupPanel.js";
// New status components (Phase 35+)
import { AutoApprovalStatus } from "./tui/components/common/AutoApprovalStatus.js";
import { Clickable } from "./tui/components/common/Clickable.js";
import { CostWarning } from "./tui/components/common/CostWarning.js";
import { ErrorBoundary } from "./tui/components/common/ErrorBoundary.js";
import { DEFAULT_HOTKEYS, HotkeyHelpModal } from "./tui/components/common/HotkeyHelpModal.js";
import { LoadingIndicator } from "./tui/components/common/Spinner.js";
import { LspConfirmDialog } from "./tui/components/Dialogs/LspConfirmDialog.js";
import type { AutocompleteOption } from "./tui/components/Input/Autocomplete.js";
import { EnhancedCommandInput } from "./tui/components/Input/EnhancedCommandInput.js";
import { getNextStepSuggestion } from "./tui/components/Input/next-step.js";
import type { SlashCommand } from "./tui/components/Input/slash-command-utils.js";
import { TextInput } from "./tui/components/Input/TextInput.js";
import { InitErrorBanner, McpPanel } from "./tui/components/index.js";
import { getSidebarWidth, Layout } from "./tui/components/Layout.js";
import { MemoryPanel, type MemoryPanelProps } from "./tui/components/MemoryPanel.js";
import { MessageList } from "./tui/components/Messages/MessageList.js";
import { ModelSelector } from "./tui/components/ModelSelector.js";
import { ModeSelector } from "./tui/components/ModeSelector.js";
import { OnboardingWizard } from "./tui/components/OnboardingWizard.js";
import { PhaseProgressIndicator } from "./tui/components/PhaseProgressIndicator.js";
import { AdaptiveLayout } from "./tui/components/ScreenReaderLayout.js";
import { type SettingCategory, SettingsPanel } from "./tui/components/SettingsPanel.js";
import { SidebarFrame } from "./tui/components/Sidebar/SidebarFrame.js";
import {
  SIDEBAR_PANELS,
  SidebarHeader,
  SidebarToggle,
} from "./tui/components/Sidebar/SidebarHeader.js";
import { SystemStatusPanel } from "./tui/components/Sidebar/SystemStatusPanel.js";
import { TaskWorkspacePanel } from "./tui/components/Sidebar/TaskWorkspacePanel.js";
import { ModelStatusBar } from "./tui/components/Status/ModelStatusBar.js";
import { FileChangesIndicator } from "./tui/components/StatusBar/FileChangesIndicator.js";
import { StatusBar } from "./tui/components/StatusBar/StatusBar.js";
import type { TrustMode } from "./tui/components/StatusBar/TrustModeIndicator.js";
import { SessionPicker } from "./tui/components/session/SessionPicker.js";
// Note: ProtectedFileLegend is rendered by tool output formatters, not app.tsx directly
import type { SessionMetadata, SessionPreviewMessage } from "./tui/components/session/types.js";
import { TipBanner } from "./tui/components/TipBanner.js";
import type { TodoItemData } from "./tui/components/TodoItem.js";
import { ApprovalQueue } from "./tui/components/Tools/ApprovalQueue.js";
import { OptionSelector } from "./tui/components/Tools/OptionSelector.js";
import { PermissionDialog } from "./tui/components/Tools/PermissionDialog.js";
import { ToolsPanel } from "./tui/components/Tools/ToolsPanel.js";
import { UpdateBanner } from "./tui/components/UpdateBanner.js";
import { VimModeIndicator } from "./tui/components/VimModeIndicator.js";
import { useApp as useApplicationState } from "./tui/context/AppContext.js";
import { useLsp } from "./tui/context/LspContext.js";
import { useMcp } from "./tui/context/McpContext.js";
import type { Message } from "./tui/context/MessagesContext.js";
import { useMessages } from "./tui/context/MessagesContext.js";
import { MouseInteractionScope } from "./tui/context/MouseContext.js";
import { RootProvider } from "./tui/context/RootProvider.js";
import { type ToolExecution, useTools } from "./tui/context/ToolsContext.js";
// =============================================================================
// Feature Integrations-
// =============================================================================
// Enterprise integration
import {
  createEnterpriseHooks,
  type EnterpriseHooks,
  initializeEnterprise,
  shutdownEnterprise,
} from "./tui/enterprise-integration.js";
import type { PersistenceStatus } from "./tui/hooks/index.js";
import { useAlternateBuffer } from "./tui/hooks/useAlternateBuffer.js";
import { useBacktrack } from "./tui/hooks/useBacktrack.js";
import { useCopyMode } from "./tui/hooks/useCopyMode.js";
import { useDesktopNotification } from "./tui/hooks/useDesktopNotification.js";
import { useFileChangeStats } from "./tui/hooks/useFileChangeStats.js";
import { useGitStatus } from "./tui/hooks/useGitStatus.js";
import { type HotkeyDefinition, useHotkeys } from "./tui/hooks/useHotkeys.js";
import type { PastedImage } from "./tui/hooks/useImagePaste.js";
import { useInputHistory } from "./tui/hooks/useInputHistory.js";
import { useKittyKeyboard } from "./tui/hooks/useKittyKeyboard.js";
import { useModeShortcuts } from "./tui/hooks/useModeShortcuts.js";
import { useProviderStatus } from "./tui/hooks/useProviderStatus.js";
import { isScreenReaderEnabled, useScreenReader } from "./tui/hooks/useScreenReader.js";
import { type SidebarContent, useSidebarPanelData } from "./tui/hooks/useSidebarPanelData.js";
import { useSnapshots } from "./tui/hooks/useSnapshots.js";
import { useInput } from "./tui/hooks/useTerminalInput.js";
import { useTerminalDimensions } from "./tui/hooks/useTerminalSize.js";
import { useToolApprovalController } from "./tui/hooks/useToolApprovalController.js";
import type { VimMode } from "./tui/hooks/useVim.js";
import { useVim } from "./tui/hooks/useVim.js";
import { useWorkspace } from "./tui/hooks/useWorkspace.js";
import { translate } from "./tui/i18n/index.js";
import {
  getAlternateBufferEnabled,
  getBannerSeen,
  getThemeFromSettings,
  loadSettings,
  setBannerSeen as saveBannerSeen,
  saveSettings,
  setThemeInSettings,
} from "./tui/i18n/settings-integration.js";
import { commandDescription, useTUITranslation } from "./tui/i18n/tui-namespace.js";
// Metrics integration
import {
  attachToolLifecycleMetrics,
  getMetricsManager,
  type TuiMetricsManager,
} from "./tui/metrics-integration.js";
import {
  disposePlugins,
  getPluginCommands,
  initializePlugins,
  type PluginInitResult,
} from "./tui/plugins.js";
// Resilience integration-
import { createResilientProvider, type ResilientProvider } from "./tui/resilience.js";
// Sandbox integration
import { type ThemeName, useTheme } from "./tui/theme/index.js";
// Tip integration
import { buildTipContext, useTipEngine } from "./tui/tip-integration.js";
// Cursor management utilities
import { CursorManager } from "./tui/utils/cursor-manager.js";
import { sanitize } from "./tui/utils/textSanitizer.js";
import { calculateCost, getContextWindow, getModelInfo } from "./utils/index.js";
import { version } from "./version.js";

function approvalPolicyToTrustMode(policy: ApprovalPolicy): TrustMode {
  switch (policy) {
    case "suggest":
      return "ask";
    case "auto-edit":
    case "on-request":
      return "auto";
    case "full-auto":
      return "full";
    default:
      throw new Error(`Unknown approval policy: ${policy}`);
  }
}

/**
 * Props for the App component.
 * Extended with coding mode options-.
 */
interface AppProps {
  /** Model to use for AI responses */
  model: string;
  /** Provider to use (anthropic, openai, etc.) */
  provider: string;
  /** Initial coding mode */
  mode?: CodingMode;
  /** Approval policy override */
  approval?: ApprovalPolicy;
  /** Sandbox policy override */
  sandbox?: SandboxPolicy;
  /** Optional AgentLoop instance for real agent integration */
  agentLoop?: AgentLoop;
  /** Optional shared ToolRegistry for the running tool system (avoids internal registry duplication) */
  toolRegistry?: ToolRegistry;
  /** Optional shared ToolExecutor for executing tools (defaults to AgentLoop's executor when available) */
  toolExecutor?: ToolExecutor;
  /** UI theme (dark, parchment, dracula, etc.) */
  theme?: ThemeName;
  /** Force banner display on startup */
  banner?: boolean;
  /** Effective role loaded from factory (e.g., 'coder', 'qa', 'orchestrator') */
  effectiveRole?: string;
  /** Initialization error (when provider fails to initialize) */
  initError?: Error;
}

type AppContentProps = AppProps & {
  readonly toolRegistry: ToolRegistry;
};

/**
 * Cancellation controller for the current agent operation.
 * Used to wire Ctrl+C and ESC to cancel running operations.
 */
interface CancellationController {
  cancel: (reason?: string) => void;
  isCancelled: boolean;
}

/**
 * Map coding mode to session mode for persistence.
 */
function mapCodingModeToSessionMode(mode: CodingMode): SessionMode {
  switch (mode) {
    case "orch":
      return "chat";
    case "vibe":
      return "code";
    case "plan":
      return "plan";
    case "spec":
      return "plan";
  }
}

/**
 * Derive a session title from messages.
 */
type SessionMessage = Session["messages"][number];

function buildSessionTitle(messages: readonly SessionMessage[]): string {
  const firstUser = messages.find((message) => message.role === "user");
  const content = firstUser ? getTextContent(firstUser).trim() : "";
  if (!content) {
    return "New Session";
  }
  return content.length > 60 ? `${content.slice(0, 57)}...` : content;
}

/**
 * Derive a summary/preview from messages.
 */
function buildSessionSummary(messages: readonly SessionMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message) {
      continue;
    }
    const content = getTextContent(message).trim();
    if (content) {
      return content.length > 140 ? `${content.slice(0, 137)}...` : content;
    }
  }
  return undefined;
}

// =============================================================================
// Task 2: Focus Debug Component
// =============================================================================

interface FocusDebuggerProps {
  isLoading: boolean;
  showModeSelector: boolean;
  showModelSelector: boolean;
  showSessionManager: boolean;
  showHelpModal: boolean;
  activeApproval: unknown;
  interactivePrompt: unknown;
  pendingOperation: unknown;
}

/**
 * Debug component that logs focus conditions when they change.
 * Helps diagnose input focus issues.
 */
function FocusDebugger({
  isLoading,
  showModeSelector,
  showModelSelector,
  showSessionManager,
  showHelpModal,
  activeApproval,
  interactivePrompt,
  pendingOperation,
}: FocusDebuggerProps): null {
  // Note: These props are for debugging focus logic.
  // The shouldFocus calculation was removed as part of debug cleanup.
  void isLoading;
  void showModeSelector;
  void showModelSelector;
  void showSessionManager;
  void showHelpModal;
  void activeApproval;
  void interactivePrompt;
  void pendingOperation;

  return null;
}

// =============================================================================
//: Command Registry Initialization
// =============================================================================

/**
 * Create and initialize the command registry with all builtin commands
 */
function createCommandRegistry(): CommandRegistry {
  const registry = new CommandRegistry();

  // Register core system commands
  registry.register(helpCommand);
  registry.register(clearCommand);
  registry.register({
    name: "undo",
    category: "session",
    kind: "builtin",
    description: "Undo the last conversation change",
    execute: async (ctx) => {
      ctx.emit("session:undo");
      return { kind: "success" };
    },
  });
  registry.register(exitCommand);

  // Register additional builtin commands
  registry.register(languageCommand);
  registry.register(modelCommand);
  registry.register(costCommand);
  registry.register(costResetCommand);
  registry.register(initSlashCommand);
  registry.register(onboardCommand);
  registry.register(agentsCommand);
  registry.register(customAgentsCommand);

  // Register memory dispatcher (subcommands handled via /memory)
  registry.register(memoryCommand);

  // Register session dispatcher (storage-backed implementation is injected later)
  registry.register(sessionCommand);

  // Register tutorial command (Phase 38)
  registry.register(tutorialCommand);

  // Register auth commands
  for (const cmd of enhancedAuthCommands) {
    registry.register(cmd);
  }

  //: Register mode slash commands
  for (const cmd of modeSlashCommands) {
    registry.register(cmd);
  }

  //: Register role slash commands
  for (const cmd of roleSlashCommands) {
    registry.register(cmd);
  }

  //: Register vim slash commands
  for (const cmd of vimSlashCommands) {
    registry.register(cmd);
  }

  // Register think slash commands
  for (const cmd of thinkSlashCommands) {
    registry.register(cmd);
  }

  // Register diff-mode slash commands
  for (const cmd of diffModeSlashCommands) {
    registry.register(cmd);
  }

  //: Register context management command
  registry.register(condenseCommand);

  //: Register theme slash commands
  for (const cmd of themeSlashCommands) {
    registry.register(cmd);
  }

  //: Register metrics commands
  for (const cmd of metricsCommands) {
    registry.register(cmd);
  }

  // Register persistence commands
  for (const cmd of persistenceCommands) {
    registry.register(cmd);
  }

  // Register settings system commands
  for (const cmd of settingsSlashCommands) {
    registry.register(cmd);
  }

  // Register search commands (web search configuration)
  for (const cmd of webSearchSlashCommands) {
    registry.register(cmd);
  }

  for (const cmd of configSlashCommands) {
    registry.register(cmd);
  }

  // Register mouse slash commands
  for (const cmd of mouseSlashCommands) {
    registry.register(cmd);
  }

  for (const cmd of promptPrioritySlashCommands) {
    registry.register(cmd);
  }

  // ==========================================================================
  // Register Agent Level Commands (T046c)
  // ==========================================================================
  for (const cmd of agentSlashCommands) {
    registry.register(cmd);
  }

  // ==========================================================================
  // Register Trust Commands (T060)
  // ==========================================================================
  for (const cmd of trustSlashCommands) {
    registry.register(cmd);
  }

  // ==========================================================================
  // Register MCP Commands (Phase 40)
  // ==========================================================================
  for (const cmd of mcpSlashCommands) {
    registry.register(cmd);
  }

  // ==========================================================================
  // Register Workflow Commands (T035)
  // ==========================================================================
  for (const cmd of workflowCommands) {
    registry.register(cmd);
  }

  // ==========================================================================
  // Register Clipboard/Copy Command
  // ==========================================================================
  registry.register(copyCommand);

  // ==========================================================================
  // Register Open Command (External file/URL)
  // ==========================================================================
  registry.register(openCommand);

  // ==========================================================================
  // Register Git Commit Command
  // ==========================================================================
  registry.register(commitCommand);

  // ==========================================================================
  // Register Status and Usage Commands
  // ==========================================================================
  registry.register(statusCommand);
  registry.register(usageCommand);

  // ==========================================================================
  // Register Prompt Management Commands
  // ==========================================================================
  registry.register(initPromptsCommand);
  registry.register(promptValidateCommand);
  registry.register(migratePromptsCommand);

  // ==========================================================================
  // Register Environment and Sandbox Commands
  // ==========================================================================
  registry.register(envCommand);
  registry.register(sandboxCommand);

  // ==========================================================================
  // Register Spec Workflow Command (note: /spec-workflow to avoid conflict with mode /spec)
  // ==========================================================================
  registry.register(specSlashCommand);

  // ==========================================================================
  // Register WIP Commands
  // ==========================================================================
  registry.register(progressCommand);
  registry.register(installCommand);
  registry.register(uninstallCommand);

  // ==========================================================================
  // Register LSP Slash Command (Phase 30)
  // ==========================================================================
  registry.register(lspSlashCommand);

  //: Plugin commands are registered via registerPluginCommands()
  // after PluginManager initialization in AppContent

  // Wire up help command to access registry
  setHelpRegistry(registry);

  return registry;
}

/**
 * Registers plugin commands into the command registry.
 * Called after plugin initialization completes.
 *
 * @param registry - Command registry to register commands into
 * @param pluginResult - Result from plugin initialization
 */
interface PluginPromptScope {
  cwd: string;
  sessionId: string;
  active: () => boolean;
  allowedTools?: string[];
}

function registerPluginCommands(
  registry: CommandRegistry,
  pluginResult: PluginInitResult,
  submit: (prompt: string, allowedTools?: string[]) => Promise<void>
): () => void {
  const commands = getPluginCommands(pluginResult.manager, submit);
  const removals: Array<() => void> = [];
  for (const cmd of commands) {
    try {
      const previous = registry.get(cmd.name);
      registry.register(cmd);
      if (registry.get(cmd.name) === cmd) {
        removals.push(() => {
          if (registry.get(cmd.name) !== cmd) return;
          registry.unregister(cmd.name);
          if (previous?.name === cmd.name) registry.register(previous);
        });
      }
    } catch (error) {
      // Log but don't fail on command conflicts
      console.warn(`[plugin] Failed to register command '${cmd.name}':`, error);
    }
  }
  return () => {
    for (const remove of removals.reverse()) remove();
  };
}

export function App({
  model,
  provider,
  mode: _mode = "orch",
  approval: _approval,
  sandbox: _sandbox,
  agentLoop: agentLoopProp,
  toolRegistry: toolRegistryProp,
  toolExecutor: toolExecutorProp,
  theme = (getThemeFromSettings() as ThemeName | undefined) ?? "parchment",
  banner,
  effectiveRole,
  initError,
}: AppProps) {
  // Shared tool registry for the running tool system.
  // This registry is used by commands, the tools UI, and MCP tool registration.
  const toolRegistry = useMemo(() => {
    if (toolRegistryProp) {
      return toolRegistryProp;
    }

    const registry = createToolRegistry();
    registerAllBuiltinTools(registry);
    registerGitTools(registry);
    return registry;
  }, [toolRegistryProp]);

  // If an AgentLoop is provided, MCP tools must execute via the same ToolExecutor.
  const [toolExecutor, setToolExecutor] = useState<ToolExecutor | undefined>(
    () => toolExecutorProp ?? agentLoopProp?.getToolExecutor()
  );
  useEffect(() => {
    setToolExecutor(toolExecutorProp ?? agentLoopProp?.getToolExecutor());
    if (!agentLoopProp) return;
    const updateExecutor = () => setToolExecutor(agentLoopProp.getToolExecutor());
    agentLoopProp.on("workspaceChanged", updateExecutor);
    return () => {
      agentLoopProp.off("workspaceChanged", updateExecutor);
    };
  }, [agentLoopProp, toolExecutorProp]);

  return (
    <RootProvider theme={theme} toolRegistry={toolRegistry} toolExecutor={toolExecutor}>
      <ErrorBoundary
        onError={(error, errorInfo) => {
          console.error("[ErrorBoundary] Caught error:", error, errorInfo);
        }}
        showDetails
      >
        <AppContent
          model={model}
          provider={provider}
          mode={_mode}
          approval={_approval}
          sandbox={_sandbox}
          agentLoop={agentLoopProp}
          toolRegistry={toolRegistry}
          banner={banner}
          effectiveRole={effectiveRole}
          initError={initError}
        />
      </ErrorBoundary>
    </RootProvider>
  );
}

/**
 * Inner component that contains the actual app logic.
 * Separated from App to access ThemeContext via useTheme().
 */
function AppContent({
  model,
  provider,
  mode: _mode = "orch",
  approval: _approval,
  sandbox: _sandbox,
  agentLoop: agentLoopProp,
  banner,
  toolRegistry,
  effectiveRole,
  initError,
}: AppContentProps) {
  const { exit } = useInkApp();
  const exitRequest = useRef<Promise<void> | null>(null);
  const exitChat = useCallback(() => {
    exitRequest.current ??= executeShutdownCleanup().then(
      () => exit(),
      (error: Error) => exit(error)
    );
    return exitRequest.current;
  }, [exit]);
  const { state: applicationState, dispatch: dispatchApplication } = useApplicationState();
  const themeContext = useTheme();
  const { messages, addMessage, setMessages, pendingMessage } = useMessages();
  const [turnStatus, setTurnStatus] = useState<string>();
  const [isLoading, setIsLoading] = useState(false);
  const taskSubmissionRef = useRef<{ finished: Promise<void>; closing: boolean } | null>(null);
  const [workingDirectory, setWorkingDirectory] = useState(
    () => agentLoopProp?.getWorkingDirectory() ?? process.cwd()
  );
  useEffect(() => {
    if (!agentLoopProp) return;
    setWorkingDirectory(agentLoopProp.getWorkingDirectory());
    agentLoopProp.on("workspaceChanged", setWorkingDirectory);
    return () => {
      agentLoopProp.off("workspaceChanged", setWorkingDirectory);
    };
  }, [agentLoopProp]);
  const [steeringCount, setSteeringCount] = useState(0);
  useEffect(() => {
    if (!agentLoopProp) return;
    setSteeringCount(agentLoopProp.getPendingSteeringCount());
    agentLoopProp.on("steeringChanged", setSteeringCount);
    return () => {
      agentLoopProp.off("steeringChanged", setSteeringCount);
    };
  }, [agentLoopProp]);
  const [interactivePrompt, setInteractivePrompt] = useState<InteractivePrompt | null>(null);
  const [followupPrompt, setFollowupPrompt] = useState<{
    question: string;
    suggestions: string[];
  } | null>(null);
  const [promptValue, setPromptValue] = useState("");
  const [pendingOperation, setPendingOperation] = useState<AsyncOperation | null>(null);

  // Suppress initial Enter key event when interactive prompt is mounted (fixes race condition)
  const [suppressPromptEnter, setSuppressPromptEnter] = useState(false);
  useEffect(() => {
    if (interactivePrompt) {
      setSuppressPromptEnter(true);
      const timer = setTimeout(() => setSuppressPromptEnter(false), 50);
      return () => clearTimeout(timer);
    }
  }, [interactivePrompt]);

  // ==========================================================================
  // New TUI Hooks Integration-
  // ==========================================================================

  // Vim modal editing mode
  const [vimEnabled, setVimEnabled] = useState(false);
  const vim = useVim();

  // Wire up vim callbacks for /vim command
  useEffect(() => {
    const handleToggle = () => {
      setVimEnabled((prev) => !prev);
      vim.toggle();
    };
    const isEnabled = () => vimEnabled;
    setVimCallbacks(handleToggle, isEnabled);
    return () =>
      setVimCallbacks(
        () => {},
        () => false
      );
  }, [vim, vimEnabled]);

  // Copy mode for visual selection
  const copyMode = useCopyMode();

  // Desktop notifications
  const {
    notify: _notify,
    notifyTaskComplete,
    notifyError,
  } = useDesktopNotification({ enabled: true });

  // Workspace and git status for header separator
  const { name: workspaceName } = useWorkspace(workingDirectory);
  const {
    branch: gitBranch,
    changedFiles: gitChangedFiles,
    additions: gitAdditions,
    deletions: gitDeletions,
  } = useGitStatus(workingDirectory);

  // Alternate buffer configuration
  // Enabled by default (config defaults to true)
  // Automatically disabled when screen reader is detected for accessibility
  const { stdout } = useStdout();
  const alternateBufferConfig = getAlternateBufferEnabled();
  const screenReaderDetected = isScreenReaderEnabled();
  // Enable alternate buffer in VS Code terminal to fix cursor flickering
  const alternateBufferEnabled = alternateBufferConfig && !screenReaderDetected;

  // Alternate buffer for full-screen rendering
  // Benefits: Clean exit (restores original terminal), no scrollback pollution
  const alternateBuffer = useAlternateBuffer({
    enabled: alternateBufferEnabled,
  });
  // Destructure for convenience
  const { isAlternate } = alternateBuffer;

  // Terminal height for layout constraint when in alternate buffer mode
  const terminalHeight = process.stdout.rows || 24;
  void isAlternate; // Used for layout height calculation
  void terminalHeight; // Used for layout height calculation

  // Kitty keyboard protocol for enhanced key reporting
  // Enables detection of Ctrl+Shift combos, Ctrl+Enter, etc.
  const kittyKeyboard = useKittyKeyboard({
    enabled: !screenReaderDetected,
    debug: process.env.DEBUG_KITTY === "1",
  });

  // Log Kitty protocol status for debugging
  useEffect(() => {
    if (kittyKeyboard.isSupported !== null && process.env.DEBUG_KITTY === "1") {
      console.debug(
        `[kitty] Protocol: supported=${kittyKeyboard.isSupported}, enabled=${kittyKeyboard.isEnabled}`
      );
    }
  }, [kittyKeyboard.isSupported, kittyKeyboard.isEnabled]);

  // Hide the terminal cursor to avoid VS Code's blinking block over the message area.
  // We draw our own cursor in inputs and streaming text.
  // Uses centralized CursorManager to prevent race conditions.
  useEffect(() => {
    if (screenReaderDetected || !stdout.isTTY) {
      return;
    }
    if (process.env.VELLUM_SHOW_CURSOR === "1") {
      return;
    }

    // Lock cursor in hidden state for entire TUI session
    CursorManager.lock();

    // Setup exit handlers to restore cursor
    const handleExit = (): void => {
      CursorManager.unlock();
      CursorManager.forceShow();
    };

    process.on("exit", handleExit);
    process.on("SIGINT", handleExit);
    process.on("SIGTERM", handleExit);
    process.on("SIGHUP", handleExit);

    return () => {
      process.off("exit", handleExit);
      process.off("SIGINT", handleExit);
      process.off("SIGTERM", handleExit);
      process.off("SIGHUP", handleExit);
      CursorManager.unlock();
      CursorManager.forceShow();
    };
  }, [screenReaderDetected, stdout]);

  // ==========================================================================
  // TUI Mode Console Suppression (Overflow Prevention)
  // ==========================================================================
  // Enable TUI mode to suppress console.log output from loggers.
  // This prevents console output from bypassing Ink and causing terminal overflow.
  useEffect(() => {
    // Activate TUI mode to suppress console transport
    setTuiModeActive(true);

    // Setup exit handlers to restore console on exit
    const restoreConsole = (): void => {
      setTuiModeActive(false);
    };

    // Standard exit signals
    process.on("exit", restoreConsole);
    process.on("SIGINT", restoreConsole);
    process.on("SIGTERM", restoreConsole);

    // Exception handlers for complete coverage Hardening)
    // These ensure TUI mode is disabled even on unexpected crashes
    process.on("uncaughtException", restoreConsole);
    process.on("unhandledRejection", restoreConsole);

    return () => {
      process.off("exit", restoreConsole);
      process.off("SIGINT", restoreConsole);
      process.off("SIGTERM", restoreConsole);
      process.off("uncaughtException", restoreConsole);
      process.off("unhandledRejection", restoreConsole);
      setTuiModeActive(false);
    };
  }, []);

  // NOTE: Previous useInput and setInterval for cursor hiding removed.
  // CursorManager.lock() now handles cursor state centrally, preventing
  // race conditions and flickering from multiple cursor hide/show operations.

  // ==========================================================================
  // Feature Integrations-
  // ==========================================================================

  //: Resilience (circuit breaker, rate limiter, fallback)
  const [resilientProvider, setResilientProvider] = useState<ResilientProvider | null>(null);
  useEffect(() => {
    // Create resilient provider wrapper
    // In production, this would wrap actual provider clients
    const resilient = createResilientProvider(
      [
        {
          id: provider,
          name: provider,
          priority: 0,
          execute: async <T,>(request: () => Promise<T>) => request(),
        },
      ],
      {
        circuitBreaker: { failureThreshold: 5, resetTimeoutMs: 30000 },
        rateLimiter: { defaultBucket: { capacity: 60, refillRate: 1 } },
      }
    );

    setResilientProvider(resilient);

    return () => {
      resilient.dispose();
    };
  }, [provider]);

  //: Metrics integration
  const metricsManager = useMemo<TuiMetricsManager>(() => getMetricsManager(), []);

  // Track message processing
  useEffect(() => {
    if (messages.length > 0) {
      metricsManager.recordMessage();
    }
  }, [messages.length, metricsManager]);

  useEffect(() => {
    if (!agentLoopProp) {
      return;
    }

    return attachToolLifecycleMetrics(agentLoopProp, metricsManager);
  }, [agentLoopProp, metricsManager]);

  //: Enterprise integration
  const [enterpriseHooks, setEnterpriseHooks] = useState<EnterpriseHooks | null>(null);
  useEffect(() => {
    let cancelled = false;

    const loadEnterprise = async () => {
      const result = await initializeEnterprise();
      if (!cancelled && result.enabled) {
        setEnterpriseHooks(createEnterpriseHooks());
        console.debug("[enterprise] Enterprise mode active");
      }
    };

    void loadEnterprise();

    return () => {
      cancelled = true;
      void shutdownEnterprise();
    };
  }, []);

  //: Wire enterprise hooks to ToolExecutor when both are available
  useEffect(() => {
    if (!enterpriseHooks) {
      return;
    }

    // Get the tool executor from the agent loop
    let toolExecutor = agentLoopProp?.getToolExecutor();
    if (!toolExecutor) {
      return;
    }

    // Wire the hooks using the adapter interface (EnterpriseToolCallInfo → ToolCallInfo)
    const coreHooks: CoreEnterpriseHooks = {
      onBeforeToolCall: async (tool: EnterpriseToolCallInfo) => {
        return enterpriseHooks.onBeforeToolCall({
          serverName: tool.serverName ?? "vellum",
          toolName: tool.toolName,
          arguments: tool.arguments,
        });
      },
      onAfterToolCall: async (
        tool: EnterpriseToolCallInfo,
        result: unknown,
        durationMs: number
      ) => {
        return enterpriseHooks.onAfterToolCall(
          {
            serverName: tool.serverName ?? "vellum",
            toolName: tool.toolName,
            arguments: tool.arguments,
          },
          result,
          durationMs
        );
      },
    };
    const rebind = () => {
      toolExecutor?.setEnterpriseHooks(null);
      toolExecutor = agentLoopProp?.getToolExecutor();
      toolExecutor?.setEnterpriseHooks(coreHooks);
    };
    rebind();
    agentLoopProp?.on("workspaceChanged", rebind);

    console.debug("[enterprise] Wired enterprise hooks to ToolExecutor");

    return () => {
      // Clear hooks on cleanup
      agentLoopProp?.off("workspaceChanged", rebind);
      toolExecutor?.setEnterpriseHooks(null);
    };
  }, [enterpriseHooks, agentLoopProp]);

  //: Tip engine integration
  const { currentTip, showTip, dismissTip, tipsEnabled } = useTipEngine({
    enabled: true,
    maxTipsPerSession: 5,
    tipIntervalMs: 60000,
  });

  // Note: The tip context useEffect is placed after state declarations below

  // ==========================================================================
  // Adapter Integration - Agent Adapter
  // ==========================================================================

  // Agent adapter for AgentLoop ↔ Context integration
  // The hook connects AgentLoop events to MessagesContext and ToolsContext
  const agentAdapter = useAgentAdapter({
    clearOnDisconnect: false, // Preserve messages when disconnecting
  });

  // Destructure for stable references in useEffect dependency array.
  // Even though agentAdapter is now memoized, this makes the dependency explicit
  // and avoids re-running the effect if agentAdapter reference changes.
  const { connect: adapterConnect, disconnect: adapterDisconnect } = agentAdapter;

  // Connect to AgentLoop when provided
  useEffect(() => {
    if (agentLoopProp) {
      adapterConnect(agentLoopProp);
      // Wire up context management command
      setCondenseCommandLoop(agentLoopProp);
      // Thinking content is now handled directly in the agent-adapter
      // and integrated into the streaming message's `thinking` field.
    }
    return () => {
      adapterDisconnect();
      // Clear context management command reference
      setCondenseCommandLoop(null);
    };
  }, [agentLoopProp, adapterConnect, adapterDisconnect]);

  // ==========================================================================
  // Core Services - Tools, Credentials, Sessions
  // ==========================================================================

  const [credentialManager, setCredentialManager] = useState<CredentialManager | null>(null);

  useEffect(() => {
    let cancelled = false;

    const initializeCredentials = async () => {
      try {
        const manager = await createCredentialManager();
        if (!cancelled) {
          setCredentialManager(manager);
        }
      } catch (error) {
        console.warn(
          "[credentials] Failed to initialize credential manager:",
          error instanceof Error ? error.message : String(error)
        );
      }
    };

    void initializeCredentials();

    return () => {
      cancelled = true;
    };
  }, []);

  const storageManagerRef = useRef<StorageManager | null>(null);
  const sessionListServiceRef = useRef<SessionListService | null>(null);
  const searchServiceRef = useRef<SearchService | null>(null);
  const sessionCacheRef = useRef<Session | null>(null);
  const [storageReady, setStorageReady] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const initializeStorage = async () => {
      try {
        const manager = await StorageManager.create();
        const listService = new SessionListService(manager);
        const searchService = new SearchService(manager);
        await searchService.initialize();

        if (!cancelled) {
          storageManagerRef.current = manager;
          sessionListServiceRef.current = listService;
          searchServiceRef.current = searchService;
          setStorageReady(true);
        }
      } catch (error) {
        if (!cancelled) {
          console.warn(
            "[sessions] Failed to initialize session storage:",
            error instanceof Error ? error.message : String(error)
          );
        }
      }
    };

    void initializeStorage();

    return () => {
      cancelled = true;
    };
  }, []);

  // ==========================================================================
  // UI State Management
  // ==========================================================================

  // Current coding mode state
  const [currentMode, setCurrentMode] = useState<CodingMode>(_mode);
  const modeManager = useMemo(
    () =>
      agentLoopProp?.getModeManager() ??
      createModeManager({ initialMode: _mode, requireSpecConfirmation: true }),
    [_mode, agentLoopProp]
  );
  const currentModeRef = useRef<CodingMode>(_mode);

  // Modal visibility states
  const [showModeSelector, setShowModeSelector] = useState(false);
  const [showModelSelector, setShowModelSelector] = useState(false);
  const [showSessionManager, setShowSessionManager] = useState(false);
  const [showHelpModal, setShowHelpModal] = useState(false);
  const [settingsCategory, setSettingsCategory] = useState<SettingCategory | null>(null);
  const [showApprovalQueue, setShowApprovalQueue] = useState(false);
  const [showBranchSelector, setShowBranchSelector] = useState(false);
  const { currentConfirmRequest: lspConfirmation } = useLsp();
  const [checkpointDiff, setCheckpointDiff] = useState<{
    content: string;
    snapshotHash?: string;
    isLoading: boolean;
    isVisible: boolean;
  }>({ content: "", isLoading: false, isVisible: false });

  // Onboarding state
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [isFirstRun, setIsFirstRun] = useState(false);
  const [bannerSeen, setBannerSeenState] = useState(() => getBannerSeen());
  const [bannerSplashComplete, setBannerSplashComplete] = useState(false);

  // Model selection state (moved earlier for onboarding config loading)
  const [currentModel, setCurrentModel] = useState(model);
  const [currentProvider, setCurrentProvider] = useState(provider);

  useEffect(() => {
    currentModeRef.current = currentMode;
  }, [currentMode]);

  useEffect(() => {
    setModeCommandsManager(modeManager);
    return () => setModeCommandsManager(null);
  }, [modeManager]);

  // ==========================================================================
  // Role Manager (Specialist Roles)
  // ==========================================================================
  const [currentRole, setCurrentRole] = useState<AgentRole>(
    (effectiveRole as AgentRole) ?? "orchestrator"
  );
  const roleManager = useMemo(
    () =>
      createRoleManager({
        initialRole: (effectiveRole as AgentRole) ?? "orchestrator",
        onRoleChange: (newRole) => setCurrentRole(newRole),
      }),
    // effectiveRole is static prop, safe to depend on
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [effectiveRole]
  );

  useEffect(() => {
    setRoleManager(roleManager);
    return () => setRoleManager(null);
  }, [roleManager]);

  // ==========================================================================
  // Wire up Agent Level Commands Manager (T046c)
  // ==========================================================================
  useEffect(() => {
    setAgentCommandsManager(modeManager);
    return () => setAgentCommandsManager(null);
  }, [modeManager]);

  // ==========================================================================
  // Wire up MCP Commands Hub (Phase 40)
  // ==========================================================================
  const mcpContext = useMcp();
  const refreshMcp = mcpContext.reinitialize;
  useEffect(() => {
    const hub = mcpContext.hub;
    if (!hub || !agentLoopProp) return;
    const rebind = () => hub.rebindToolExecutor(agentLoopProp.getToolExecutor());
    rebind();
    // Bind in the event itself, before AgentLoop starts its next model turn.
    agentLoopProp.on("workspaceChanged", rebind);
    return () => {
      agentLoopProp.off("workspaceChanged", rebind);
    };
  }, [agentLoopProp, mcpContext.hub]);
  useEffect(() => {
    if (mcpContext.hub && mcpContext.isInitialized) {
      setMcpCommandsHub(mcpContext.hub);
    }
    return () => setMcpCommandsHub(null);
  }, [mcpContext.hub, mcpContext.isInitialized]);

  // ==========================================================================
  // Wire up Copy Command Loop
  // ==========================================================================
  useEffect(() => {
    if (agentLoopProp) {
      setCopyCommandLoop(agentLoopProp);
    }
    return () => setCopyCommandLoop(null);
  }, [agentLoopProp]);

  const bannerOverride = banner ?? false;
  const shouldShowBanner = !showOnboarding && (bannerOverride || !bannerSeen);
  const bannerCycleDurationMs = 1600;
  const bannerUpdateIntervalMs = 16;
  const bannerCycles = 2;
  const bannerDisplayDurationMs = bannerCycleDurationMs * bannerCycles + 300;

  const handleBannerComplete = useCallback(() => {
    setBannerSplashComplete(true);
    if (!bannerSeen) {
      saveBannerSeen(true);
      setBannerSeenState(true);
    }
  }, [bannerSeen]);

  // Check onboarding completion status on mount and load saved config
  useEffect(() => {
    const checkOnboarding = async () => {
      const needsOnboarding = await shouldRunOnboarding();
      setIsFirstRun(needsOnboarding);
    };
    void checkOnboarding();
  }, []);

  // Spec mode phase tracking
  const [specPhase, setSpecPhase] = useState(1);

  // Sidebar visibility states
  const [showSidebar, setShowSidebar] = useState(true);
  const { width: terminalColumns } = useTerminalDimensions();
  const toggleSidebarVisibility = useCallback(() => {
    const compact = getSidebarWidth(terminalColumns) === 0;
    const visible = !showSidebar || (compact && applicationState.focusedArea !== "tools");
    setShowSidebar(visible);
    dispatchApplication({
      type: "SET_FOCUSED_AREA",
      focusedArea: visible && compact ? "tools" : "input",
    });
  }, [showSidebar, terminalColumns, applicationState.focusedArea, dispatchApplication]);
  const [sidebarContent, setSidebarContent] = useState<SidebarContent>("todo");

  // Warning ref for thinking mode (used for model capability warnings)
  const thinkingWarningRef = useRef<Set<string>>(new Set());

  // ==========================================================================
  // FIX 2: Session Management - Connect Real Session Data
  // ==========================================================================

  // Session list state - loaded from storage
  const [sessions, setSessions] = useState<SessionMetadata[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>(
    () => agentLoopProp?.getRuntimeSessionId?.() ?? createId()
  );

  // Extended token usage state (Fix 2: TUI layer token counting)
  const tokenUsageRef = useRef({
    inputTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalCost: 0 as number | undefined,
  });
  const [contextTokens, setContextTokens] = useState<number | undefined>();
  const [contextEstimated, setContextEstimated] = useState(false);
  const [tokenUsage, setTokenUsage] = useState({
    inputTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalCost: 0 as number | undefined,
  });
  // Per-turn token usage for granular display
  const [turnUsage, setTurnUsage] = useState({
    inputTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });
  const previousTokenUsageRef = useRef({ inputTokens: 0, outputTokens: 0 });
  const saveCurrentSessionRef = useRef<(() => Promise<void>) | null>(null);
  const sessionSelectionRequestRef = useRef(0);
  const lastShellOutput = useRef({ sessionId: "", output: "" });
  const shellRun = useRef<AbortController | null>(null);
  const sessionTransitionRef = useRef<Promise<void> | null>(null);

  const switchToSession = useCallback(
    async (sessionId: string, session?: Session): Promise<boolean> => {
      if (sessionTransitionRef.current || shellRun.current) return false;
      if (taskSubmissionRef.current) {
        addMessage({
          role: "assistant",
          content: "Finish or stop the current task before switching sessions.",
        });
        return false;
      }
      let finishTransition = () => {};
      sessionTransitionRef.current = new Promise<void>((resolve) => {
        finishTransition = resolve;
      });
      try {
        // Drain pending saves while the previous runtime still owns its complete
        // provider transcript, including tool receipts and compaction metadata.
        await saveCurrentSessionRef.current?.();
        if (taskSubmissionRef.current) return false;
        if (sessionId !== activeSessionId || session) {
          try {
            agentLoopProp?.replaceSession(sessionId, session?.messages ?? []);
          } catch {
            addMessage({
              role: "assistant",
              content: "Finish or stop delegated work before switching sessions.",
            });
            return false;
          }
        }
        sessionCacheRef.current = session ?? null;
        setMessages(toUIMessages(session?.messages ?? []));
        setContextTokens(undefined);
        previousTokenUsageRef.current = { inputTokens: 0, outputTokens: 0 };
        tokenUsageRef.current = {
          inputTokens: 0,
          outputTokens: 0,
          thinkingTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalCost: 0,
        };
        setTokenUsage({
          inputTokens: 0,
          outputTokens: 0,
          thinkingTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalCost: 0,
        });
        setTurnUsage({
          inputTokens: 0,
          outputTokens: 0,
          thinkingTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        });
        setActiveSessionId(sessionId);
        setTurnStatus(undefined);
        return true;
      } catch (error) {
        notifyError(
          `Unable to switch sessions: ${error instanceof Error ? error.message : String(error)}`
        );
        return false;
      } finally {
        sessionTransitionRef.current = null;
        finishTransition();
      }
    },
    [activeSessionId, addMessage, agentLoopProp, setMessages, notifyError]
  );

  const refreshSessions = useCallback(async () => {
    const listService = sessionListServiceRef.current;
    if (!listService) {
      return;
    }

    try {
      const recent = await listService.getRecentSessions(50);
      setSessions(
        recent.map((session) => ({
          id: session.id,
          title: session.title,
          timestamp: session.lastActive,
          messageCount: session.messageCount,
          lastMessage: session.summary,
        }))
      );
    } catch (error) {
      console.warn(
        "[sessions] Failed to refresh session list:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }, []);

  // Session storage (file-backed with memory fallback while initializing)
  const sessionStorage = useMemo<SessionStorage>(() => {
    const fallbackStorage = createMemorySessionStorage();
    let loadRequest = 0;

    return {
      async save(sessionId, sessionMessages) {
        const sessionWorkingDirectory = agentLoopProp?.getWorkingDirectory() ?? process.cwd();
        if (agentLoopProp?.getRuntimeSessionId() === sessionId && !taskSubmissionRef.current) {
          const runtimeHistory = agentLoopProp.getMessages();
          if (runtimeHistory.length > 0) sessionMessages = runtimeHistory;
        }
        const storage = storageManagerRef.current;
        if (!storage) {
          await fallbackStorage.save(sessionId, sessionMessages);
          return;
        }

        let session = sessionCacheRef.current;
        if (!session || session.metadata.id !== sessionId) {
          try {
            session = await storage.load(sessionId);
          } catch {
            session = createSession({
              id: sessionId,
              title: "New Session",
              mode: mapCodingModeToSessionMode(currentModeRef.current),
              workingDirectory: sessionWorkingDirectory,
              messages: [],
            });
          }
        }

        const title =
          sessionMessages.length > 0 ? buildSessionTitle(sessionMessages) : session.metadata.title;
        const summary =
          sessionMessages.length > 0
            ? buildSessionSummary(sessionMessages)
            : session.metadata.summary;
        const tokenCount = tokenUsageRef.current.inputTokens + tokenUsageRef.current.outputTokens;

        const updatedSession = updateSessionMetadata(
          {
            ...session,
            messages: [...sessionMessages],
          },
          {
            title,
            summary,
            lastActive: new Date(),
            workingDirectory: sessionWorkingDirectory,
            messageCount: sessionMessages.length,
            tokenCount,
            mode: mapCodingModeToSessionMode(currentModeRef.current),
          }
        );

        sessionCacheRef.current = updatedSession;
        await storage.save(updatedSession);
        await searchServiceRef.current?.indexSession(updatedSession);
        await refreshSessions();
      },

      async load(sessionId) {
        const request = ++loadRequest;
        const storage = storageManagerRef.current;
        const historyAtLoad = agentLoopProp?.getMessages() ?? [];
        try {
          const session = storage ? await storage.load(sessionId).catch(() => null) : null;
          const loaded = storage
            ? (session?.messages ?? null)
            : await fallbackStorage.load(sessionId);
          if (request === loadRequest && agentLoopProp?.getRuntimeSessionId() === sessionId) {
            const currentHistory = agentLoopProp.getMessages();
            if (
              taskSubmissionRef.current ||
              currentHistory.length !== historyAtLoad.length ||
              currentHistory.some((message, index) => message !== historyAtLoad[index])
            ) {
              // A prompt was submitted while disk I/O was pending. Keep that live
              // conversation instead of replacing it with the earlier snapshot.
              return currentHistory;
            }
            agentLoopProp.replaceSession(sessionId, loaded ?? []);
            sessionCacheRef.current = session;
          }
          return loaded;
        } catch {
          return null;
        }
      },

      async clear(sessionId) {
        const storage = storageManagerRef.current;
        if (!storage) {
          await fallbackStorage.clear(sessionId);
          return;
        }

        try {
          await storage.delete(sessionId);
          if (sessionCacheRef.current?.metadata.id === sessionId) {
            sessionCacheRef.current = null;
          }
          await refreshSessions();
        } catch (error) {
          console.warn(
            "[sessions] Failed to clear session:",
            error instanceof Error ? error.message : String(error)
          );
        }
      },
    };
  }, [agentLoopProp, refreshSessions]);

  // ==========================================================================
  // Adapter Integration - Session Adapter
  // ==========================================================================

  // Session adapter for persistence with auto-save
  const {
    saveSession,
    isSaving,
    isLoading: _isSessionLoading,
    error: sessionError,
  } = useSessionAdapter({
    sessionId: activeSessionId,
    storage: sessionStorage,
    autoSave: true,
    saveDebounceMs: 2000, // Auto-save after 2 seconds of inactivity
    autoLoad: true, // Load session on mount
  });
  saveCurrentSessionRef.current = saveSession;

  const costService = useMemo(
    () => createCostService({ sessionId: activeSessionId }),
    [activeSessionId]
  );

  useEffect(() => {
    setCostCommandsService(costService);
    return () => setCostCommandsService(null);
  }, [costService]);

  // Handle session errors
  useEffect(() => {
    if (sessionError) {
      console.error("Session error:", sessionError.message);
      notifyError(`Session error: ${sessionError.message}`);
    }
  }, [sessionError, notifyError]);

  // Load sessions when storage is ready
  useEffect(() => {
    if (storageReady) {
      void refreshSessions();
    }
  }, [storageReady, refreshSessions]);

  // ==========================================================================
  // Persistence Hook Integration
  // ==========================================================================

  const snapshots = useSnapshots(workingDirectory);
  const cachedSession =
    sessionCacheRef.current?.metadata.id === activeSessionId ? sessionCacheRef.current : null;
  const persistence = {
    status: (sessionError
      ? "error"
      : isSaving
        ? "saving"
        : cachedSession
          ? "saved"
          : "idle") as PersistenceStatus,
    lastSavedAt: cachedSession?.metadata.updatedAt ?? null,
    unsavedCount: cachedSession
      ? Math.max(0, messages.length - cachedSession.messages.length)
      : messages.length,
  };

  useEffect(() => {
    const storage = storageManagerRef.current;
    if (!storage || !storageReady) return;
    const current = async () => {
      await saveSession();
      const session = sessionCacheRef.current;
      if (!session || session.metadata.id !== activeSessionId) throw new Error("Session changed");
      return session;
    };
    const commit = async (session: Session) => {
      await storage.save(session);
      sessionCacheRef.current = session;
      await searchServiceRef.current?.indexSession(session);
      await refreshSessions();
    };
    setPersistenceRef({
      ...persistence,
      checkpoints: cachedSession?.checkpoints ?? [],
      isAdvancedEnabled: true,
      forceSave: saveSession,
      createCheckpoint: async (description) => {
        const session = await current();
        const snapshotHash = await snapshots.take(description);
        const checkpoint = createCheckpoint(session, { description, snapshotHash });
        await commit(addCheckpoint(session, checkpoint));
        return checkpoint.id;
      },
      rollbackToCheckpoint: async (id) => {
        const session = await current();
        const index = session.checkpoints.findIndex((item) => item.id === id);
        const checkpoint = session.checkpoints[index];
        if (!checkpoint) return false;
        if (checkpoint.snapshotHash) {
          const restored = await snapshots.restore(checkpoint.snapshotHash);
          if (!restored.success) throw new Error(restored.error ?? "Unable to restore files");
        }
        const restored = session.messages.slice(0, checkpoint.messageIndex);
        agentLoopProp?.replaceSession(activeSessionId, restored);
        setMessages(toUIMessages(restored));
        await commit(
          updateSessionMetadata(
            {
              ...session,
              messages: restored,
              checkpoints: session.checkpoints.slice(0, index + 1),
            },
            { messageCount: restored.length }
          )
        );
        return true;
      },
      deleteCheckpoint: async (id) => {
        const session = await current();
        if (!session.checkpoints.some((item) => item.id === id)) return false;
        await commit({
          ...session,
          checkpoints: session.checkpoints.filter((item) => item.id !== id),
        });
        return true;
      },
      getMessagesToLose: (id) =>
        Math.max(
          0,
          (cachedSession?.messages.length ?? 0) -
            (cachedSession?.checkpoints.find((item) => item.id === id)?.messageIndex ?? 0)
        ),
    });
    return () => setPersistenceRef(null);
  });

  // ==========================================================================
  // FIX 4: Real Todo and Memory Data
  // ==========================================================================

  const {
    executions,
    pendingApproval,
    approveExecution,
    rejectExecution,
    approveAll,
    permissionAskHandler,
  } = useTools();
  const pendingApprovalCountRef = useRef(pendingApproval.length);

  useEffect(() => {
    const previousCount = pendingApprovalCountRef.current;
    const currentCount = pendingApproval.length;
    pendingApprovalCountRef.current = currentCount;

    if (currentCount > 1 && previousCount <= 1) {
      setShowApprovalQueue(true);
    }

    if (currentCount <= 1 && previousCount > 1 && showApprovalQueue) {
      setShowApprovalQueue(false);
    }
  }, [pendingApproval.length, showApprovalQueue]);

  const loadTodos = useCallback(async (): Promise<readonly TodoItemData[]> => {
    return (await loadSessionTodos(workingDirectory, activeSessionId)).items;
  }, [workingDirectory, activeSessionId]);

  const loadMemories = useCallback(async (): Promise<MemoryPanelProps["entries"]> => {
    const projectEntries: Array<MemoryPanelProps["entries"][number]> = [];

    // 1) Project memory service entries (.vellum/memory.json)
    try {
      const service = new ProjectMemoryService();
      await service.initialize(workingDirectory);
      try {
        projectEntries.push(...(await service.listEntries()));
      } finally {
        await service.close();
      }
    } catch {
      // Best-effort: ignore load failures and fall back to other sources.
    }

    // 2) save_memory tool entries (.vellum/memory/{namespace}/{key}.json)
    const toolEntries: Array<MemoryPanelProps["entries"][number]> = [];
    const toolMemoryBaseDir = join(workingDirectory, ".vellum", "memory");

    try {
      const namespaceEntries = await readdir(toolMemoryBaseDir, { withFileTypes: true });

      for (const namespaceDirent of namespaceEntries) {
        if (!namespaceDirent.isDirectory()) continue;
        const namespace = namespaceDirent.name;
        const namespaceDir = join(toolMemoryBaseDir, namespace);

        const files = await readdir(namespaceDir, { withFileTypes: true });
        for (const file of files) {
          if (!file.isFile()) continue;
          if (!file.name.endsWith(".json")) continue;

          const memoryFilePath = join(namespaceDir, file.name);

          try {
            const content = await readFile(memoryFilePath, { encoding: "utf-8" });
            const parsed = JSON.parse(content) as unknown;

            if (!parsed || typeof parsed !== "object") continue;

            const value = (parsed as { value?: unknown }).value;
            const storedAt = (parsed as { storedAt?: unknown }).storedAt;
            const updatedAt = (parsed as { updatedAt?: unknown }).updatedAt;
            const key = (parsed as { key?: unknown }).key;

            if (typeof value !== "string" || typeof key !== "string") continue;

            const createdAtDate = typeof storedAt === "string" ? new Date(storedAt) : new Date();
            const updatedAtDate =
              typeof updatedAt === "string" ? new Date(updatedAt) : createdAtDate;

            toolEntries.push({
              key: `${namespace}/${key}`,
              type: "context",
              content: value,
              createdAt: createdAtDate,
              updatedAt: updatedAtDate,
              metadata: {
                tags: ["tool:save_memory", `namespace:${namespace}`],
                importance: 0.5,
              },
            });
          } catch {
            // Skip unreadable/invalid entries.
          }
        }
      }
    } catch {
      // No tool memory directory (or unreadable). Ignore.
    }

    const combined: Array<MemoryPanelProps["entries"][number]> = [
      ...projectEntries,
      ...toolEntries,
    ];
    combined.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    return combined;
  }, [workingDirectory]);

  const { todoItems, memoryEntries, refreshTodos } = useSidebarPanelData({
    scopeKey: JSON.stringify([workingDirectory, activeSessionId]),
    sidebarVisible: showSidebar,
    sidebarContent,
    executions,
    loadTodos,
    loadMemories,
  });

  const [thinkingEffort, setThinkingEffort] = useState(() => getThinkingState().reasoningEffort);

  // Subscribe to global thinking state changes (mode toggle via /think)
  useEffect(() => {
    const unsubscribe = subscribeToThinkingState((state) => {
      setThinkingEffort(state.reasoningEffort);
    });
    return unsubscribe;
  }, []);

  const [approvalOverride, setApprovalOverride] = useState(_approval);
  const requestedApproval = approvalOverride ?? BUILTIN_CODING_MODES[currentMode].approvalPolicy;
  const checker = agentLoopProp?.getConfig?.().permissionChecker;
  const permissionChecker = checker instanceof DefaultPermissionChecker ? checker : undefined;
  const savedApprovals = useRef(new WeakMap<object, Set<string>>());
  useEffect(() => {
    permissionChecker?.trustManager.setCliPreset(policyToTrustPreset(requestedApproval));
    permissionChecker?.sessionManager.clear();
    savedApprovals.current = new WeakMap();
  }, [permissionChecker, requestedApproval]);
  useEffect(() => {
    if (!permissionChecker) return;
    const handler = createInteractiveAskHandler(
      permissionAskHandler,
      mcpContext.hub,
      () => savedApprovals.current
    );
    permissionChecker.setAskHandler(handler);
    return () => permissionChecker.setAskHandler(undefined);
  }, [permissionChecker, permissionAskHandler, mcpContext.hub]);
  useEffect(() => {
    savedApprovals.current = new WeakMap();
  }, []);
  const requestedRef = useRef(requestedApproval);
  requestedRef.current = requestedApproval;
  const applyApproval = useRef((policy: ApprovalPolicy): string => policy);
  applyApproval.current = (policy) => {
    permissionChecker?.trustManager.setCliPreset(policyToTrustPreset(policy));
    permissionChecker?.sessionManager.clear();
    savedApprovals.current = new WeakMap();
    setApprovalOverride(policy);
    const saved = saveSettings({ ...loadSettings(), approvalPolicy: policy });
    const capped = permissionChecker?.trustManager.wasWorkspaceTrustCapped();
    return [
      translate("approvalPolicy.saved", { policy }),
      capped && translate("approvalPolicy.capped"),
      !saved && translate("approvalPolicy.unsaved"),
    ]
      .filter(Boolean)
      .join(" ");
  };
  const trustMode = approvalPolicyToTrustMode(
    requestedApproval === "full-auto" && permissionChecker?.trustManager.wasWorkspaceTrustCapped()
      ? "auto-edit"
      : requestedApproval
  );
  // ==========================================================================
  // Provider Status (ModelStatusBar integration)
  // ==========================================================================

  // Track provider health status with circuit breaker states
  const providerStatus = useProviderStatus({
    initialProviders: [{ id: provider, name: provider, isActive: true }],
  });

  // ==========================================================================
  // Snapshots (SnapshotCheckpointPanel integration)
  // ==========================================================================

  const checkpointDiffRequestRef = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: changing workspace invalidates its pending diff and closes the old project view.
  useEffect(() => {
    checkpointDiffRequestRef.current += 1;
    setCheckpointDiff({ content: "", isLoading: false, isVisible: false });
  }, [workingDirectory]);

  const openCheckpointDiff = useCallback(
    async (hash: string) => {
      const request = ++checkpointDiffRequestRef.current;
      setCheckpointDiff({ content: "", snapshotHash: hash, isLoading: true, isVisible: true });

      try {
        const diff = await snapshots.diff(hash);
        if (request !== checkpointDiffRequestRef.current) return;
        setCheckpointDiff({
          content: diff,
          snapshotHash: hash,
          isLoading: false,
          isVisible: true,
        });
      } catch (error) {
        if (request !== checkpointDiffRequestRef.current) return;
        setCheckpointDiff({
          content: `Failed to load diff: ${error instanceof Error ? error.message : String(error)}`,
          snapshotHash: hash,
          isLoading: false,
          isVisible: true,
        });
      }
    },
    [snapshots]
  );

  const closeCheckpointDiff = useCallback(() => {
    checkpointDiffRequestRef.current += 1;
    setCheckpointDiff((prev) => ({ ...prev, isVisible: false }));
  }, []);

  // Cost tracking state for CostWarning component
  const [costWarningState, setCostWarningState] = useState<{
    show: boolean;
    limitReached: boolean;
    percentUsed: number;
    costLimit: number;
    requestLimit: number;
  }>({ show: false, limitReached: false, percentUsed: 0, costLimit: 10, requestLimit: 100 });

  // Auto-approval status state for AutoApprovalStatus component
  // NOTE: setAutoApprovalState is kept for future integration with AgentLoop's
  // getAutoApprovalStatus() method. Currently set via useEffect below.
  const [autoApprovalState, setAutoApprovalState] = useState<{
    consecutiveRequests: number;
    requestLimit: number;
    consecutiveCost: number;
    costLimit: number;
    requestPercentUsed: number;
    costPercentUsed: number;
    limitReached: boolean;
    limitType?: "requests" | "cost";
  } | null>(null);

  // Update auto-approval state from AgentLoop when available
  useEffect(() => {
    if (!agentLoopProp) return;

    // Check if AgentLoop has getAutoApprovalStatus method (Phase 35+)
    const loopWithStatus = agentLoopProp as typeof agentLoopProp & {
      getAutoApprovalStatus?: () => {
        consecutiveRequests: number;
        requestLimit: number;
        consecutiveCost: number;
        costLimit: number;
        requestPercentUsed: number;
        costPercentUsed: number;
        requestLimitReached: boolean;
        costLimitReached: boolean;
      } | null;
    };

    if (typeof loopWithStatus.getAutoApprovalStatus !== "function") {
      return;
    }

    // Periodic polling for auto-approval status
    const updateStatus = () => {
      const status = loopWithStatus.getAutoApprovalStatus?.();
      if (status) {
        setAutoApprovalState({
          consecutiveRequests: status.consecutiveRequests,
          requestLimit: status.requestLimit,
          consecutiveCost: status.consecutiveCost,
          costLimit: status.costLimit,
          requestPercentUsed: status.requestPercentUsed,
          costPercentUsed: status.costPercentUsed,
          limitReached: status.requestLimitReached || status.costLimitReached,
          limitType: status.requestLimitReached
            ? "requests"
            : status.costLimitReached
              ? "cost"
              : undefined,
        });
      }
    };

    // Update immediately and then on interval
    updateStatus();
    const interval = setInterval(updateStatus, 1000);
    return () => clearInterval(interval);
  }, [agentLoopProp]);

  // Update cost warning based on token usage
  useEffect(() => {
    const limits = agentLoopProp?.getConfig().costLimits;
    const costLimit = limits?.maxCostPerSession ?? 0;
    const requestLimit = limits?.maxRequestsPerSession ?? 0;
    const percentUsed =
      costLimit > 0 && tokenUsage.totalCost !== undefined
        ? (tokenUsage.totalCost / costLimit) * 100
        : 0;
    const showWarning = percentUsed >= 80; // Show when 80%+ of limit used
    const limitReached = percentUsed >= 100;

    setCostWarningState({
      show: showWarning,
      limitReached,
      percentUsed: Math.min(percentUsed, 100),
      costLimit,
      requestLimit,
    });
  }, [agentLoopProp, tokenUsage.totalCost]);

  // ==========================================================================
  // FIX 3: Permission System Integration
  // ==========================================================================

  // Drive tool approvals from ToolsContext (source of truth) and resume the AgentLoop
  // by calling grantPermission()/denyPermission() when the user decides.
  const { activeApproval, activeRiskLevel, approveActive, rejectActive } =
    useToolApprovalController({ agentLoop: agentLoopProp });

  const hasActiveApproval = activeApproval !== null;

  const [releaseStatus, setReleaseStatus] = useState<ReleaseStatus | null>(null);
  useEffect(() => {
    let active = true;
    void checkUpdateOnStartup(version).then(
      (status) => {
        if (active) setReleaseStatus((previous) => previous ?? status);
      },
      () => {
        if (active) setReleaseStatus((previous) => previous ?? { kind: "unknown" });
      }
    );
    return () => {
      active = false;
    };
  }, []);

  // ==========================================================================
  // FIX 5: Mode & Theme Persistence
  // ==========================================================================

  // Show onboarding wizard on first run
  useEffect(() => {
    if (isFirstRun) {
      setShowOnboarding(true);
    }
  }, [isFirstRun]);

  //: Show contextual tips based on state (placed after state declarations)
  useEffect(() => {
    if (!tipsEnabled) return;

    const context = buildTipContext({
      screen: showOnboarding ? "onboarding" : "main",
      mode: currentMode,
      featuresUsedCount: messages.length,
    });

    showTip(context);
  }, [currentMode, messages.length, showOnboarding, tipsEnabled, showTip]);

  // Ref to track current cancellation controller
  const cancellationRef = useRef<CancellationController | null>(null);

  // ==========================================================================
  // Hooks Integration
  // ==========================================================================

  // Screen reader accessibility hook
  const { announce } = useScreenReader({
    verbose: false,
  });

  // Input history hook for up/down arrow navigation
  const { addToHistory } = useInputHistory({
    maxItems: 100,
    persistKey: "vellum-command-history",
  });

  // Backtrack sync helpers
  // - suppressBacktrackPushRef prevents the message->backtrack sync effect from creating new
  //   history snapshots when we are *restoring* state (undo/redo/branch switch).
  // - lastMessageCountRef tracks the last "real" message count that we recorded into backtrack.
  const suppressBacktrackPushRef = useRef(false);
  const lastMessageCountRef = useRef(0);

  const applyBacktrackMessages = useCallback(
    (nextMessages: Message[], history: readonly SessionMessage[], announcement?: string) => {
      if (taskSubmissionRef.current || sessionTransitionRef.current) return;
      agentLoopProp?.replaceSession(activeSessionId, history);
      suppressBacktrackPushRef.current = true;
      lastMessageCountRef.current = nextMessages.length;
      setMessages([...nextMessages]);
      if (announcement) {
        announce(announcement);
      }
    },
    [announce, setMessages, activeSessionId, agentLoopProp]
  );

  // Backtrack hook for undo/redo conversation state
  const {
    backtrackState,
    branches,
    push: pushBacktrack,
    reset: resetBacktrack,
    undo: undoBacktrack,
    redo: redoBacktrack,
    createBranch: createBacktrackBranch,
    switchBranch: switchBacktrackBranch,
  } = useBacktrack({
    initialState: { messages: [] as Message[], history: [] as SessionMessage[] },
    maxHistory: 50,
    enableBranching: true,
    onStateChange: (state, action) => {
      if (action === "undo" || action === "redo") {
        applyBacktrackMessages(
          state.messages,
          state.history,
          `${action === "undo" ? "Undid" : "Redid"} last message`
        );
      }
    },
  });

  const handleCreateBacktrackBranch = useCallback(() => {
    // Match useBacktrack's default naming behavior: `Branch ${Object.keys(state.branches).length}`
    const branchName = `Branch ${branches.length}`;
    createBacktrackBranch(branchName);
    notifyTaskComplete(`Created branch: ${branchName}`);
    announce(`Created branch: ${branchName}`);
  }, [announce, branches.length, createBacktrackBranch, notifyTaskComplete]);

  const handleSwitchBacktrackBranch = useCallback(
    (branchId: string) => {
      const targetBranch = branches.find((b) => b.id === branchId);
      if (!targetBranch) {
        notifyError("Branch not found");
        return;
      }

      // Update the underlying backtrack state first.
      switchBacktrackBranch(branchId);

      // Then apply the target branch's latest snapshot to the messages view.
      const latestSnapshot = targetBranch.history.at(-1);
      const latestState = latestSnapshot?.state;
      const nextMessages = latestState?.messages;
      if (Array.isArray(nextMessages) && latestState) {
        applyBacktrackMessages(nextMessages, latestState.history);
      }

      notifyTaskComplete(`Switched to branch: ${targetBranch.name}`);
      announce(`Switched to branch: ${targetBranch.name}`);
    },
    [
      announce,
      applyBacktrackMessages,
      branches,
      notifyError,
      notifyTaskComplete,
      switchBacktrackBranch,
    ]
  );

  const backtrackSession = useRef(activeSessionId);
  // Sync messages with backtrack state
  // Use a ref to track last message count to avoid unnecessary pushBacktrack calls
  useEffect(() => {
    if (backtrackSession.current !== activeSessionId) {
      backtrackSession.current = activeSessionId;
      lastMessageCountRef.current = 0;
      resetBacktrack();
    }
    if (suppressBacktrackPushRef.current) {
      suppressBacktrackPushRef.current = false;
      return;
    }

    // Only push backtrack when messages are actually added (not undo/redo/branch restores).
    if (messages.length > lastMessageCountRef.current) {
      lastMessageCountRef.current = messages.length;
      pushBacktrack(
        {
          messages: [...messages],
          history: [...(agentLoopProp?.getMessages() ?? toSessionMessages(messages))],
        },
        "Message added"
      );
    }
  }, [messages, pushBacktrack, resetBacktrack, activeSessionId, agentLoopProp]);

  // Mode shortcuts hook (Alt+1/2/3)
  useModeShortcuts({
    modeManager,
    enabled:
      !showModeSelector &&
      !showBranchSelector &&
      settingsCategory === null &&
      !showApprovalQueue &&
      !checkpointDiff.isVisible &&
      !lspConfirmation &&
      !showModelSelector &&
      !hasActiveApproval &&
      !showSessionManager &&
      !showOnboarding &&
      !interactivePrompt &&
      !followupPrompt &&
      !pendingOperation,
    onModeSwitch: (mode, success) => {
      if (success) {
        setCurrentMode(mode);
        announce(`Switched to ${mode} mode`);
      }
    },
    onError: (mode, error) => {
      if (modeManager.isPendingSpecConfirmation()) {
        return;
      }
      announce(`Failed to switch to ${mode}: ${error}`);
    },
  });

  const openSpecConfirmation = useCallback(() => {
    if (interactivePrompt || pendingOperation) {
      return;
    }

    setPromptValue("");
    setInteractivePrompt({
      inputType: "confirm",
      message: "! Switch to spec mode? This enables a 6-phase structured workflow.",
      defaultValue: "n",
      handler: async (value: string): Promise<CommandResult> => {
        const confirmed = value.toLowerCase() === "y" || value.toLowerCase() === "yes";
        if (!confirmed) {
          modeManager.cancelSpecSwitch();
          return { kind: "success", message: "Mode switch cancelled." };
        }

        const result = await modeManager.confirmSpecMode();
        if (result.success) {
          return { kind: "success", message: "📐 Switched to spec mode." };
        }

        return {
          kind: "error",
          code: "OPERATION_NOT_ALLOWED",
          message: result.reason ?? "Unable to switch to spec mode.",
        };
      },
      onCancel: () => {
        modeManager.cancelSpecSwitch();
        return { kind: "success", message: "Mode switch cancelled." };
      },
    });
  }, [interactivePrompt, pendingOperation, modeManager]);

  useEffect(() => {
    const handleModeChanged = (event: { currentMode: CodingMode }) => {
      setCurrentMode(event.currentMode);
      roleManager.switchRole(
        event.currentMode === "orch" || event.currentMode === "spec" ? "orchestrator" : "coder"
      );
    };

    const handleSpecRequired = () => {
      openSpecConfirmation();
    };

    modeManager.on("mode-changed", handleModeChanged);
    modeManager.on("spec-confirmation-required", handleSpecRequired);

    return () => {
      modeManager.off("mode-changed", handleModeChanged);
      modeManager.off("spec-confirmation-required", handleSpecRequired);
    };
  }, [modeManager, openSpecConfirmation, roleManager]);

  // Hotkeys hook for global keyboard shortcuts
  const hotkeyDefinitions: HotkeyDefinition[] = useMemo(() => {
    const hotkeys: HotkeyDefinition[] = [
      {
        key: "m",
        alt: true,
        handler: () => setShowModeSelector((prev) => !prev),
        description: "Toggle mode selector",
        scope: "global",
      },
      {
        key: "k",
        alt: true,
        handler: toggleSidebarVisibility,
        description: "Toggle sidebar",
        scope: "global",
      },
      {
        key: "b",
        alt: true,
        handler: () => {
          setShowSidebar(true);
          dispatchApplication({
            type: "SET_FOCUSED_AREA",
            focusedArea: applicationState.focusedArea === "tools" ? "input" : "tools",
          });
        },
        description: "Focus sidebar / return to chat",
        scope: "global",
      },
      ...([-1, 1] as const).map((direction) => ({
        key: direction < 0 ? "left" : "right",
        alt: true,
        handler: () => {
          if (applicationState.focusedArea !== "tools") return;
          setSidebarContent((current) => {
            const index = SIDEBAR_PANELS.indexOf(current);
            return (
              SIDEBAR_PANELS[(index + direction + SIDEBAR_PANELS.length) % SIDEBAR_PANELS.length] ??
              "todo"
            );
          });
        },
        description: direction < 0 ? "Previous sidebar panel" : "Next sidebar panel",
        scope: "global" as const,
      })),
      // Alt+T opens the todo panel
      {
        key: "t",
        alt: true,
        handler: () => {
          setShowSidebar(true);
          setSidebarContent("todo");
          dispatchApplication({ type: "SET_FOCUSED_AREA", focusedArea: "tools" });
        },
        description: "Show todo panel (Alt)",
        scope: "global",
      },
      {
        key: "p",
        alt: true,
        handler: () => {
          setShowSidebar(true);
          setSidebarContent("memory");
          dispatchApplication({ type: "SET_FOCUSED_AREA", focusedArea: "tools" });
        },
        description: "Show memory panel",
        scope: "global",
      },
      {
        key: "g",
        alt: true,
        handler: () => {
          setShowSidebar(true);
          setSidebarContent("tools");
          dispatchApplication({ type: "SET_FOCUSED_AREA", focusedArea: "tools" });
        },
        description: "Show tools panel",
        scope: "global",
      },
      {
        key: "o",
        alt: true,
        handler: () => {
          setShowSidebar(true);
          setSidebarContent("mcp");
          dispatchApplication({ type: "SET_FOCUSED_AREA", focusedArea: "tools" });
        },
        description: "Show MCP panel",
        scope: "global",
      },
      // Snapshots panel (Alt+S)
      {
        key: "s",
        alt: true,
        handler: () => {
          setShowSidebar(true);
          setSidebarContent("snapshots");
          dispatchApplication({ type: "SET_FOCUSED_AREA", focusedArea: "tools" });
        },
        description: "Show snapshots panel",
        scope: "global",
      },
      // LSP panel (Alt+L)
      {
        key: "l",
        alt: true,
        handler: () => {
          setShowSidebar(true);
          setSidebarContent("lsp");
          dispatchApplication({ type: "SET_FOCUSED_AREA", focusedArea: "tools" });
        },
        description: "Show LSP setup panel",
        scope: "global",
      },
      {
        key: "s",
        ctrl: true,
        handler: () => setShowSessionManager((prev) => !prev),
        description: "Session manager",
        scope: "global",
      },
      {
        key: "f1",
        handler: () => setShowHelpModal(true),
        description: "Show help",
        scope: "global",
      },
      {
        key: "a",
        ctrl: true,
        shift: true,
        handler: () => setShowApprovalQueue((prev) => !prev),
        description: "Toggle approval queue",
        scope: "global",
      },
      // Model selector toggle (Alt+Shift+M)
      {
        key: "m",
        alt: true,
        shift: true,
        handler: () => {
          setShowModelSelector((prev) => !prev);
          announce(showModelSelector ? "Model selector closed" : "Model selector opened");
        },
        description: "Toggle model selector",
        scope: "global",
      },
      // Vim mode toggle
      {
        key: "v",
        ctrl: true,
        handler: () => {
          setVimEnabled((prev) => !prev);
          vim.toggle();
          announce(vimEnabled ? "Vim mode disabled" : "Vim mode enabled");
        },
        description: "Toggle vim mode",
        scope: "global",
      },
      // Copy mode toggle
      {
        key: "c",
        ctrl: true,
        shift: true,
        handler: () => {
          if (copyMode.state.active) {
            copyMode.exitCopyMode();
            announce("Copy mode exited");
          } else {
            copyMode.enterCopyMode();
            announce("Copy mode entered - use arrow keys to select");
          }
        },
        description: "Toggle copy mode",
        scope: "global",
      },
      // Theme toggle (Alt+Y)
      {
        key: "y",
        alt: true,
        handler: () => {
          themeContext.toggleMode();
          const newTheme = themeContext.theme.mode === "dark" ? "light" : "dark";
          void setThemeInSettings(newTheme);
          announce(`Theme switched to ${newTheme} mode`);
        },
        description: "Toggle theme (dark/light)",
        scope: "global",
      },
    ];

    // Alternate buffer toggle for full-screen views
    if (alternateBufferEnabled) {
      hotkeys.push({
        key: "f",
        ctrl: true,
        handler: () => {
          alternateBuffer.toggle();
          announce(alternateBuffer.isAlternate ? "Exited fullscreen" : "Entered fullscreen");
        },
        description: "Toggle fullscreen mode",
        scope: "global",
      });
    }

    return hotkeys;
  }, [
    toggleSidebarVisibility,
    announce,
    vimEnabled,
    vim,
    copyMode,
    alternateBuffer,
    alternateBufferEnabled,
    showModelSelector,
    themeContext,
    applicationState.focusedArea,
    dispatchApplication,
  ]);

  useHotkeys(hotkeyDefinitions, {
    enabled:
      !showModeSelector &&
      !showBranchSelector &&
      settingsCategory === null &&
      !showApprovalQueue &&
      !checkpointDiff.isVisible &&
      !lspConfirmation &&
      !showModelSelector &&
      !hasActiveApproval &&
      !showSessionManager &&
      !showHelpModal &&
      !showOnboarding &&
      !interactivePrompt &&
      !followupPrompt &&
      !pendingOperation,
  });

  //: Wire theme context to theme commands
  useEffect(() => {
    setThemeContext(themeContext);
    return () => setThemeContext(null);
  }, [themeContext]);

  //: Initialize command registry once on mount
  const [commandRegistryVersion, setCommandRegistryVersion] = useState(0);
  const bumpCommandRegistryVersion = useCallback(
    () => setCommandRegistryVersion((prev) => prev + 1),
    []
  );
  const activeLoop = useRef(agentLoopProp);
  activeLoop.current = agentLoopProp;
  const commandRegistry = useMemo(() => {
    const registry = createCommandRegistry();
    registry.register(createUpgradeCommand(version, setReleaseStatus));
    registry.register(
      createPermissionsCommand(
        () => requestedRef.current,
        (policy) => applyApproval.current(policy)
      )
    );
    registry.register(createToolModeCommand(() => activeLoop.current));
    return registry;
  }, []);

  // ==========================================================================
  //: Plugin System Integration
  // ==========================================================================

  // Plugin initialization state
  // Note: pluginResult can be used for status display (plugin count, errors)
  // Note: pluginsLoading can be used for loading indicator
  const [projectAccess, setProjectAccess] = useState<{ cwd: string; trusted: boolean }>();
  const projectTrusted = useMemo(
    () =>
      projectAccess?.cwd === workingDirectory
        ? projectAccess.trusted
        : PathTrustManager.getInstance().isTrusted(workingDirectory),
    [projectAccess, workingDirectory]
  );
  const pluginSubmit = useRef<
    ((text: string, plugin: PluginPromptScope) => Promise<void>) | undefined
  >(undefined);
  const [_pluginResult, setPluginResult] = useState<PluginInitResult | null>(null);
  const [_pluginsLoading, setPluginsLoading] = useState(true);

  // Project commands belong to the current workspace.
  useEffect(() => {
    let cancelled = false;
    let removeCommands: (() => void) | undefined;
    setPluginResult(null);
    setPluginsLoading(true);

    const loadPlugins = async () => {
      try {
        const result = await initializePlugins({
          includeProject: projectTrusted,
          projectRoot: workingDirectory,
          autoTrust: false,
          eagerLoad: true,
          includeBuiltin: true,
          includeUser: true,
          includeGlobal: true,
        });

        if (!cancelled) {
          setPluginResult(result);

          // Register plugin commands into the registry
          removeCommands = registerPluginCommands(
            commandRegistry,
            result,
            async (prompt, allowedTools) => {
              const loop = activeLoop.current;
              if (
                cancelled ||
                !pluginSubmit.current ||
                !loop ||
                loop.getWorkingDirectory() !== workingDirectory ||
                (projectTrusted && !PathTrustManager.getInstance().isTrusted(workingDirectory))
              )
                throw new Error("The plugin command belongs to an inactive workspace.");
              await pluginSubmit.current(prompt, {
                cwd: workingDirectory,
                sessionId: loop.getRuntimeSessionId(),
                active: () =>
                  !cancelled &&
                  (!projectTrusted || PathTrustManager.getInstance().isTrusted(workingDirectory)),
                allowedTools,
              });
            }
          );
          bumpCommandRegistryVersion();

          // Log plugin loading results
          if (result.errors.length > 0) {
            console.warn(
              `[plugins] Loaded ${result.pluginCount} plugins with ${result.errors.length} errors`
            );
          }

          setPluginsLoading(false);
        }
      } catch (error) {
        if (!cancelled) {
          console.error("[plugins] Failed to initialize plugins:", error);
          setPluginsLoading(false);
        }
      }
    };

    void loadPlugins();

    return () => {
      cancelled = true;
      removeCommands?.();
      bumpCommandRegistryVersion();
      disposePlugins();
    };
  }, [commandRegistry, bumpCommandRegistryVersion, workingDirectory, projectTrusted]);

  // Load user-defined commands from ~/.vellum/commands
  useEffect(() => {
    let cancelled = false;

    const loadUserCommands = async () => {
      try {
        const result = await registerUserCommands(commandRegistry);
        if (cancelled) return;

        if (result.commands.length > 0) {
          bumpCommandRegistryVersion();
        }
      } catch (error) {
        if (!cancelled) {
          console.warn(
            "[user-commands] Failed to load commands:",
            error instanceof Error ? error.message : String(error)
          );
        }
      }
    };

    void loadUserCommands();

    return () => {
      cancelled = true;
    };
  }, [commandRegistry, bumpCommandRegistryVersion]);

  const handleCommandEvent = useCallback(
    async (event: string, data?: unknown) => {
      if (event === "app:exit") {
        // Show goodbye message
        addMessage({ role: "assistant", content: "Goodbye! See you next time." });
        // Give time for message to render, then exit
        void exitChat();
        return;
      }

      if (event === "plugins:refresh") {
        void refreshMcp();
        const trusted = PathTrustManager.getInstance().isTrusted(workingDirectory);
        setProjectAccess({ cwd: workingDirectory, trusted });
        const lsp = getWorkspaceLspHub();
        if (lsp) {
          if (!trusted) await Promise.all(lsp.getServers().map(({ id }) => lsp.stopServer(id)));
          await lsp.reloadConfig();
        }
        return;
      }
      if (event === "onboarding:open") {
        setShowOnboarding(true);
        return;
      }
      if (event === "session:undo") {
        if (backtrackState.canUndo) undoBacktrack();
        else notifyError("No previous conversation state.");
        return;
      }
      if (event === "session:pick") {
        setShowSessionManager(true);
        return;
      }
      if (event === "settings:open") {
        const category = (data as { category?: string } | undefined)?.category;
        const allowed: readonly string[] = [
          "general",
          "model",
          "mode",
          "theme",
          "diff",
          "thinking",
        ];
        setSettingsCategory(
          allowed.includes(category ?? "") ? (category as SettingCategory) : "general"
        );
        return;
      }

      if (event === "session:resume") {
        const payload = data as ResumeSessionEventData | undefined;
        if (payload?.session) {
          if (await switchToSession(payload.session.metadata.id, payload.session)) {
            setMessages([...toUIMessages(payload.session.messages)]);
          }
        }
      }
    },
    [
      backtrackState.canUndo,
      undoBacktrack,
      notifyError,
      exitChat,
      addMessage,
      setMessages,
      switchToSession,
      workingDirectory,
      refreshMcp,
    ]
  );

  const contextProviderRef = useRef<DefaultContextProvider | null>(null);

  //: Create command executor with context provider
  const commandExecutor = useMemo(() => {
    if (!credentialManager) {
      return null;
    }

    const contextProvider = createContextProvider({
      session: {
        id: activeSessionId,
        provider: currentProvider,
        cwd: workingDirectory,
      },
      credentials: credentialManager,
      toolRegistry,
      emit: handleCommandEvent,
    });

    contextProviderRef.current = contextProvider as DefaultContextProvider;
    return new CommandExecutor(commandRegistry, contextProvider);
  }, [
    commandRegistry,
    credentialManager,
    toolRegistry,
    activeSessionId,
    currentProvider,
    handleCommandEvent,
    workingDirectory,
  ]);

  useEffect(() => {
    if (!contextProviderRef.current) {
      return;
    }

    contextProviderRef.current.updateSession({
      id: activeSessionId,
      provider: currentProvider,
      cwd: workingDirectory,
    });
  }, [activeSessionId, currentProvider, workingDirectory]);

  useEffect(() => {
    if (!commandExecutor) {
      return;
    }

    try {
      const batchWithExecutor = createBatchCommand(commandExecutor);
      commandRegistry.unregister(batchWithExecutor.name);
      commandRegistry.register(batchWithExecutor);
      bumpCommandRegistryVersion();
    } catch (error) {
      console.warn(
        "[commands] Failed to register batch command:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }, [commandExecutor, commandRegistry, bumpCommandRegistryVersion]);

  useEffect(() => {
    if (!storageReady) {
      return;
    }

    const storage = storageManagerRef.current;
    const listService = sessionListServiceRef.current;

    if (!storage || !listService) {
      return;
    }

    try {
      const resumeWithStorage = createResumeCommand(storage, listService);
      commandRegistry.unregister(resumeWithStorage.name);
      commandRegistry.register(resumeWithStorage);
      bumpCommandRegistryVersion();
    } catch (error) {
      console.warn(
        "[commands] Failed to register resume command:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }, [storageReady, commandRegistry, bumpCommandRegistryVersion]);

  useEffect(() => {
    if (!storageReady) {
      return;
    }

    const storage = storageManagerRef.current;
    const listService = sessionListServiceRef.current;

    if (!storage || !listService) {
      return;
    }

    try {
      const sessionWithStorage = createSessionCommand(storage, listService);
      commandRegistry.unregister(sessionWithStorage.name);
      commandRegistry.register(sessionWithStorage);
      bumpCommandRegistryVersion();
    } catch (error) {
      console.warn(
        "[commands] Failed to register session command:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }, [storageReady, commandRegistry, bumpCommandRegistryVersion]);

  // Register search command when storage is ready
  useEffect(() => {
    if (!storageReady) {
      return;
    }

    const storage = storageManagerRef.current;
    const searchService = searchServiceRef.current;

    if (!storage || !searchService) {
      return;
    }

    try {
      const searchWithStorage = createSearchCommand(storage, searchService);
      commandRegistry.unregister(searchWithStorage.name);
      commandRegistry.register(searchWithStorage);
      bumpCommandRegistryVersion();
    } catch (error) {
      console.warn(
        "[commands] Failed to register search command:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }, [storageReady, commandRegistry, bumpCommandRegistryVersion]);

  // Register shutdown cleanup on mount
  useEffect(() => {
    const previousCleanup = getShutdownCleanup();
    const cleanup = async () => {
      if (agentLoopProp) await agentLoopProp.cancel("shutdown", { closeSession: true });
      else cancellationRef.current?.cancel("shutdown");
      try {
        await getOrchestrator()?.shutdown();
        await saveSession();
      } finally {
        await previousCleanup?.();
      }
    };
    setShutdownCleanup(cleanup);

    return () => {
      if (getShutdownCleanup() === cleanup) setShutdownCleanup(previousCleanup);
    };
  }, [agentLoopProp, saveSession]);

  const handleCommandResult = useCallback(
    async function process(result: CommandResult): Promise<void> {
      switch (result.kind) {
        case "success": {
          if (result.clearScreen) {
            await switchToSession(createId());
          } else if (result.message) {
            addMessage({ role: "assistant", content: result.message });
          }
          break;
        }

        case "error": {
          addMessage({
            role: "assistant",
            content: `[x] ${result.message}${
              result.suggestions ? `\n   Did you mean: ${result.suggestions.join(", ")}?` : ""
            }`,
          });
          break;
        }

        case "interactive": {
          setPromptValue("");
          setInteractivePrompt(result.prompt);
          break;
        }

        case "pending": {
          setPendingOperation(result.operation);
          try {
            const resolved = await result.operation.promise;
            await process(resolved);
          } catch (error) {
            addMessage({
              role: "assistant",
              content: `[x] ${error instanceof Error ? error.message : String(error)}`,
            });
          } finally {
            setPendingOperation(null);
          }
          break;
        }
      }
    },
    [addMessage, switchToSession]
  );

  const handlePromptSubmit = useCallback(
    async (submittedValue: string) => {
      if (!interactivePrompt) {
        return;
      }

      const prompt = interactivePrompt;
      const input = submittedValue.trim();
      const resolvedValue = input === "" ? (prompt.defaultValue ?? "") : input;

      setInteractivePrompt(null);
      setPromptValue("");

      try {
        const result = await prompt.handler(resolvedValue);
        await handleCommandResult(result);
      } catch (error) {
        addMessage({
          role: "assistant",
          content: `[x] ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    },
    [interactivePrompt, handleCommandResult, addMessage]
  );

  const handlePromptCancel = useCallback(() => {
    if (!interactivePrompt) {
      return;
    }

    const prompt = interactivePrompt;
    setInteractivePrompt(null);
    setPromptValue("");

    if (prompt.onCancel) {
      void handleCommandResult(prompt.onCancel());
    }
  }, [interactivePrompt, handleCommandResult]);

  // Handler for select option (used by OptionSelector in layoutBody)
  const handlePromptSelectOption = useCallback(
    async (option: string) => {
      if (!interactivePrompt) {
        return;
      }

      const prompt = interactivePrompt;
      setInteractivePrompt(null);
      setPromptValue("");

      try {
        const result = await prompt.handler(option);
        await handleCommandResult(result);
      } catch (error) {
        addMessage({
          role: "assistant",
          content: `[x] ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    },
    [interactivePrompt, handleCommandResult, addMessage]
  );

  const resolveFollowupResponse = useCallback(
    (rawValue: string, suggestions: readonly string[]): string => {
      const trimmed = rawValue.trim();
      let response = trimmed;

      if (suggestions.length > 0 && trimmed.length > 0) {
        const index = Number.parseInt(trimmed, 10);
        if (!Number.isNaN(index) && index >= 1 && index <= suggestions.length) {
          response = suggestions[index - 1] ?? trimmed;
        } else {
          const match = suggestions.find(
            (option) => option.toLowerCase() === trimmed.toLowerCase()
          );
          if (match) {
            response = match;
          }
        }
      }

      return response;
    },
    []
  );

  // Handle Ctrl+C and ESC for cancellation
  useInput((inputChar, key) => {
    if ((showBranchSelector || lspConfirmation) && !(key.ctrl && inputChar === "c")) return;
    if (showApprovalQueue && key.escape) {
      setShowApprovalQueue(false);
      return;
    }
    if (
      (hasActiveApproval ||
        showApprovalQueue ||
        showHelpModal ||
        settingsCategory !== null ||
        checkpointDiff.isVisible) &&
      !(key.ctrl && inputChar === "c")
    )
      return;
    if (interactivePrompt) {
      if (key.escape) {
        handlePromptCancel();
      }
      return;
    }

    if (followupPrompt && key.escape) {
      agentLoopProp?.submitUserResponse("");
      setFollowupPrompt(null);
      return;
    }

    if (pendingOperation) {
      if ((key.escape || (key.ctrl && inputChar === "c")) && pendingOperation.cancel) {
        pendingOperation.cancel();
      }
      return;
    }

    if (key.escape && (showModelSelector || showModeSelector)) {
      setShowModelSelector(false);
      setShowModeSelector(false);
      return;
    }

    if (
      (showModelSelector || showModeSelector || showSessionManager) &&
      !(key.ctrl && inputChar === "c")
    )
      return;

    if (applicationState.focusedArea === "tools" && key.escape) {
      dispatchApplication({ type: "SET_FOCUSED_AREA", focusedArea: "input" });
      return;
    }

    // Handle vim mode key processing
    if (vimEnabled && vim.enabled) {
      const vimAction = vim.handleKey(inputChar, { ctrl: key.ctrl, shift: key.shift });
      if (vimAction) {
        // Vim action was processed - announce mode changes
        if (vimAction.type === "mode") {
          announce(`Vim: ${vimAction.target} mode`);
        }
        // Don't process further if vim handled it (unless it's a mode exit to NORMAL)
        if (vimAction.type !== "mode" || vimAction.target !== "NORMAL") {
          return;
        }
      }
    }

    // Handle copy mode navigation
    if (copyMode.state.active) {
      if (key.escape) {
        copyMode.exitCopyMode();
        announce("Copy mode exited");
        return;
      }
      if (key.upArrow) {
        copyMode.expandSelection("up");
        return;
      }
      if (key.downArrow) {
        copyMode.expandSelection("down");
        return;
      }
      if (key.leftArrow) {
        copyMode.expandSelection("left");
        return;
      }
      if (key.rightArrow) {
        copyMode.expandSelection("right");
        return;
      }
      // Enter to copy selection
      if (key.return) {
        // Get content as 2D array from messages
        const content = messages.map((m) => m.content.split(""));
        void copyMode.copySelection(content).then(() => {
          announce("Selection copied to clipboard");
          copyMode.exitCopyMode();
        });
        return;
      }
    }

    // ESC - cancel operation only (use Ctrl+C or /exit to quit)
    if (key.escape) {
      if (isLoading && cancellationRef.current) {
        // Cancel running operation
        cancellationRef.current.cancel("user_escape");
        setIsLoading(false);
        addMessage({ role: "assistant", content: "[Operation cancelled]" });
      }
      // ESC without operation does nothing - use Ctrl+C or /exit to quit
      return;
    }

    // Ctrl+C - cancel operation when loading; otherwise exit
    if (key.ctrl && !key.shift && !key.meta && inputChar === "c") {
      if (isLoading && cancellationRef.current) {
        cancellationRef.current.cancel("user_ctrl_c");
        setIsLoading(false);
        addMessage({ role: "assistant", content: "[Operation cancelled by Ctrl+C]" });
        return;
      }

      addMessage({ role: "assistant", content: "Goodbye! See you next time." });
      void exitChat();
      return;
    }
  });

  //: Handle slash command detection and execution
  const handleSlashCommand = useCallback(
    async (text: string): Promise<boolean> => {
      if (!text.trim().startsWith("/")) {
        return false; // Not a slash command
      }

      if (!commandExecutor) {
        const normalized = text.trim().toLowerCase();
        const isExitCommand =
          normalized === "/exit" ||
          normalized === "/quit" ||
          normalized === "/q" ||
          normalized.startsWith("/exit ") ||
          normalized.startsWith("/quit ") ||
          normalized.startsWith("/q ");

        if (isExitCommand) {
          addMessage({ role: "assistant", content: "Goodbye! See you next time." });
          void exitChat();
          return true;
        }

        addMessage({
          role: "assistant",
          content: "[x] Command system not ready yet. Please try again in a moment.",
        });
        return true;
      }

      try {
        const result = await executeTaskCommand(text, !!taskSubmissionRef.current, () =>
          commandExecutor.execute(text)
        );
        await handleCommandResult(result);
      } catch (error) {
        addMessage({
          role: "assistant",
          content: `[x] ${error instanceof Error ? error.message : String(error)}`,
        });
      }

      return true; // Was a slash command
    },
    [commandExecutor, addMessage, handleCommandResult, exitChat]
  );

  // Handle message submission (for CommandInput onMessage)
  const handleMessage = useCallback(
    async function sendMessage(
      text: string,
      plugin?: PluginPromptScope,
      images: PastedImage[] = []
    ) {
      if (!text.trim()) return;
      // Keep the submitted prompt intact until the selected transcript is ready.
      await sessionTransitionRef.current;
      // Esc and natural completion can precede the final session checkpoint.
      // A message typed in that window starts a fresh turn as soon as it closes.
      if (taskSubmissionRef.current?.closing) await taskSubmissionRef.current.finished;

      const checkPluginScope = () => {
        if (
          plugin &&
          (!plugin.active() ||
            agentLoopProp?.getWorkingDirectory() !== plugin.cwd ||
            agentLoopProp?.getRuntimeSessionId() !== plugin.sessionId)
        )
          throw new Error("The plugin command belongs to an inactive chat.");
      };
      checkPluginScope();
      if (plugin && taskSubmissionRef.current)
        throw new Error("Start the plugin command in its active, idle chat.");
      const pendingQuestion = agentLoopProp?.getPendingUserPrompt();
      if (pendingQuestion && agentLoopProp) {
        const response = resolveFollowupResponse(text, pendingQuestion.suggestions ?? []);
        setFollowupPrompt(null);
        addToHistory(response);
        addMessage({ role: "user", content: response });
        announce(`You said: ${response}`);
        agentLoopProp.submitUserResponse(response);
        return;
      }

      if (taskSubmissionRef.current && agentLoopProp) {
        addToHistory(text);
        agentLoopProp.steer(
          createUserMessage([
            SessionParts.text(text),
            ...images.map((i) => SessionParts.image(i.data, i.mimeType)),
          ])
        );
        announce("Instruction received. Updating the response; an active tool may finish first.");
        return;
      }

      const earlierSteeringCount = agentLoopProp?.getPendingSteeringCount() ?? 0;
      let finishSubmission!: () => void;
      const finished = new Promise<void>((resolve) => {
        finishSubmission = resolve;
      });
      const submission = { finished, closing: false };
      taskSubmissionRef.current = submission;
      try {
        if (agentLoopProp) {
          if (!credentialManager) {
            addMessage({
              role: "assistant",
              content: "Credential storage is still initializing. Try again shortly.",
            });
            return;
          }
          const readiness = await switchToModel(
            `${currentProvider}/${currentModel}`,
            credentialManager
          );
          if (readiness.kind !== "success") {
            if (readiness.kind === "interactive") {
              addToHistory(text);
              const saveCredential = readiness.prompt.handler;
              await handleCommandResult({
                ...readiness,
                prompt: {
                  ...readiness.prompt,
                  handler: async (value: string) => {
                    const saved = await saveCredential(value);
                    if (saved.kind !== "success") return saved;
                    await sendMessage(text, plugin, images);
                    return { kind: "success" };
                  },
                  onCancel: () => ({
                    kind: "success",
                    message: "Credential setup cancelled. Your task is in input history (↑).",
                  }),
                },
              });
              return;
            }
            await handleCommandResult(readiness);
            return;
          }
        }

        // Fix 4: Reset turn usage when a new turn starts
        setTurnUsage({
          inputTokens: 0,
          outputTokens: 0,
          thinkingTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        });

        // Apply coding-mode handler transformations (vibe/plan/spec) and keep UI phase
        // progress in sync with SpecModeHandler's injected metadata.
        let processedText = text;
        try {
          const handlerResult = await modeManager.processMessage({
            content: text,
            timestamp: Date.now(),
          });

          const modified = handlerResult.modifiedMessage;
          if (modified?.content) {
            processedText = modified.content;
          }

          const phaseNumber = modified?.metadata?.phaseNumber;
          if (typeof phaseNumber === "number" && Number.isFinite(phaseNumber)) {
            setSpecPhase(phaseNumber);
          } else if (currentMode !== "spec") {
            // Keep PhaseProgressIndicator stable when leaving spec mode.
            setSpecPhase(1);
          }

          if (handlerResult.requiresCheckpoint) {
            // Pause downstream processing until the user approves the checkpoint.
            setPromptValue("");
            setInteractivePrompt({
              inputType: "confirm",
              message: "Checkpoint required. Continue?",
              defaultValue: "n",
              handler: async (value: string): Promise<CommandResult> => {
                const confirmed = value.toLowerCase() === "y" || value.toLowerCase() === "yes";
                if (!confirmed) {
                  return { kind: "success", message: "Checkpoint declined." };
                }

                // Advance plan/spec handler state when possible.
                const checkpointResult = await modeManager.processMessage({
                  content: "yes",
                  timestamp: Date.now(),
                  metadata: { advancePhase: true },
                });

                const checkpointPhase = checkpointResult.modifiedMessage?.metadata?.phaseNumber;
                if (typeof checkpointPhase === "number" && Number.isFinite(checkpointPhase)) {
                  setSpecPhase(checkpointPhase);
                }

                return { kind: "success", message: "Checkpoint approved." };
              },
              onCancel: () => ({ kind: "success", message: "Checkpoint cancelled." }),
            });
            return;
          }
        } catch (error) {
          // Mode handling should never block primary chat; fall back to raw text.
          console.warn(
            "[mode] Failed to process message through mode handler:",
            error instanceof Error ? error.message : String(error)
          );
        }

        // Credentials and mode hooks can outlive the workspace that supplied this command.
        checkPluginScope();
        // Keep input history and the visible message in the user’s words.
        addToHistory(text);
        const expanded =
          !plugin && text.includes("@")
            ? await expandAllMentions(processedText, {
                cwd: workingDirectory,
                getTerminalOutput: async () =>
                  lastShellOutput.current.sessionId === activeSessionId
                    ? lastShellOutput.current.output
                    : "",
                getProblems: async () => getWorkspaceLspHub()?.describeDiagnostics() ?? "",
              })
            : undefined;
        checkPluginScope();

        // Preserve the order of the initial instruction and corrections typed during preparation.
        agentLoopProp?.addMessage(
          createUserMessage(
            [
              SessionParts.text(expanded?.expandedText ?? processedText),
              ...(expanded?.expansions.flatMap((e) => (e.image ? [e.image] : [])) ?? []),
              ...images.map((i) => SessionParts.image(i.data, i.mimeType)),
            ],
            plugin?.allowedTools
              ? { extra: { commandAllowedTools: plugin.allowedTools } }
              : undefined
          ),
          {
            steeringBefore: earlierSteeringCount,
          }
        );

        addMessage({ role: "user", content: processedText });

        // Announce for screen reader
        announce(`You said: ${processedText}`);

        const effectiveThinking = getEffectiveThinkingConfig(
          BUILTIN_CODING_MODES[currentMode]?.extendedThinking
        );
        if (effectiveThinking.enabled) {
          const modelInfo = getModelInfo(currentProvider, currentModel);
          const warningKey = `${currentProvider}/${currentModel}`;
          if (!modelInfo.supportsReasoning && !thinkingWarningRef.current.has(warningKey)) {
            addMessage({
              role: "assistant",
              content:
                `! Thinking mode is enabled, but ${currentProvider}/${modelInfo.name} ` +
                "does not support reasoning. Running this request without thinking.",
            });
            thinkingWarningRef.current.add(warningKey);
          }
        }

        setTurnStatus(undefined);
        setIsLoading(true);
        // Thinking content is now integrated into the streaming message
        // via the agent-adapter's handleThinking function.

        // Use AgentLoop if available
        if (agentLoopProp) {
          // Start the fresh turn before asynchronous preparation so Stop cannot be reset.
          let interrupted = false;
          const observeTermination = (reason: TerminationReason) => {
            if (reason === TerminationReason.ERROR) submission.closing = true;
            if (
              reason !== TerminationReason.NATURAL_STOP &&
              reason !== TerminationReason.TEXT_ONLY
            ) {
              interrupted = true;
              setTurnStatus(
                translate("turn.stopped", { reason: translate(`turn.reason.${reason}`) })
              );
            }
          };
          const observeComplete = () => {
            submission.closing = true;
            setFollowupPrompt(null);
          };
          agentLoopProp.on("complete", observeComplete);
          agentLoopProp.on("terminated", observeTermination);
          // Wire cancellation to AgentLoop
          cancellationRef.current = {
            cancel: (reason) => agentLoopProp.cancel(reason),
            get isCancelled() {
              const state = agentLoopProp.getState();
              return state === "terminated" || state === "shutdown";
            },
          };

          try {
            // Refresh the existing builder so mode/role changes affect the next request
            // without accumulating old prompts or creating another watcher.
            await agentLoopProp
              .getConfig()
              .promptBuilder?.replaceExternalWorkflow(currentRole, currentMode);
            if (interrupted) return;
            agentLoopProp.updateRuntimeConfig({ mode: modeManager.getModeConfig(currentMode) });

            // Wrap agentLoop.run() with resilience (circuit breaker + rate limiter)
            if (resilientProvider) {
              const result = await resilientProvider.execute(currentProvider, () =>
                agentLoopProp.run()
              );
              if (!result.success && result.error) {
                // Check if circuit is open or rate limited
                const circuitState = resilientProvider.getCircuitState(currentProvider);
                if (circuitState === "OPEN") {
                  addMessage({
                    role: "assistant",
                    content: `! Provider ${currentProvider} circuit breaker is open. Too many failures recently.`,
                  });
                }
                throw result.error;
              }
            } else {
              // Fallback to direct execution if resilient provider not ready
              await agentLoopProp.run();
            }

            if (!interrupted) {
              const stop = agentLoopProp.getStreamHandler().getState().stopReason;
              const last = agentLoopProp.getMessages().at(-1);
              const hasAnswer =
                last?.role === "assistant" &&
                last.parts.some((part) => part.type === "text" && part.text.trim());
              const stopped =
                stop === "max_tokens" || stop === "content_filter" || stop === "error";
              const status = stopped
                ? translate("turn.stopped", { reason: translate(`turn.reason.${stop}`) })
                : translate(hasAnswer ? "turn.complete" : "turn.unanswered");
              setTurnStatus(status);
              if (hasAnswer && !stopped) notifyTaskComplete(status);
              announce(status);
            }
          } catch (err) {
            const errorMsg = err instanceof Error ? err.message : String(err);
            // Log resilience metrics for debugging
            if (resilientProvider) {
              const stats = resilientProvider.getRateLimiterStats();
              console.debug("[Resilience] Stats:", stats);
            }
            notifyError(errorMsg);
            addMessage({ role: "assistant", content: `[x] Error: ${errorMsg}` });
          } finally {
            agentLoopProp.off("complete", observeComplete);
            agentLoopProp.off("terminated", observeTermination);
            setIsLoading(false);
            cancellationRef.current = null;
          }
          return;
        }

        // Fallback: Create a simple cancellation controller for simulated operation
        let cancelled = false;
        cancellationRef.current = {
          cancel: (reason) => {
            cancelled = true;
            console.log(`[Cancel] ${reason ?? "user request"}`);
          },
          get isCancelled() {
            return cancelled;
          },
        };

        // Simulated response (with cancellation check) - fallback when no AgentLoop
        await new Promise<void>((resolve) => {
          const timeoutId = setTimeout(() => {
            if (!cancelled) {
              setTimeout(() => {
                if (!cancelled) {
                  addMessage({ role: "assistant", content: `[Echo] ${processedText}` });
                  notifyTaskComplete("Response received");
                  announce("Response received");
                }
                resolve();
              }, 300);
            } else {
              resolve();
            }
          }, 500);

          // Check for cancellation
          const checkInterval = setInterval(() => {
            if (cancelled) {
              clearTimeout(timeoutId);
              clearInterval(checkInterval);
              resolve();
            }
          }, 50);
        });

        setIsLoading(false);
        cancellationRef.current = null;
      } finally {
        taskSubmissionRef.current = null;
        finishSubmission();
      }
    },
    [
      addToHistory,
      addMessage,
      announce,
      agentLoopProp,
      currentModel,
      currentMode,
      currentRole,
      currentProvider,
      credentialManager,
      handleCommandResult,
      modeManager,
      notifyTaskComplete,
      notifyError,
      resolveFollowupResponse,
      resilientProvider,
      workingDirectory,
      activeSessionId,
    ]
  );

  pluginSubmit.current = handleMessage;
  useEffect(() => () => shellRun.current?.abort(), []);
  const handleShell = useCallback(
    async (command: string) => {
      if (
        shellRun.current ||
        taskSubmissionRef.current ||
        sessionTransitionRef.current ||
        pendingOperation ||
        interactivePrompt
      )
        return;
      const controller = new AbortController();
      shellRun.current = controller;
      const promise = executeShell(command, {
        cwd: workingDirectory,
        abortSignal: controller.signal,
        maxBuffer: 16 * 1024,
      }).then((result): CommandResult => {
        const status = controller.signal.aborted
          ? "Cancelled"
          : `Exit ${result.exitCode ?? result.signal ?? "unknown"}`;
        const output = sanitize([result.stdout, result.stderr].filter(Boolean).join("\n"), {
          stripAllAnsi: true,
        }).trimEnd();
        lastShellOutput.current = { sessionId: activeSessionId, output };
        addMessage({
          role: "tool",
          localOnly: true,
          content: [`$ ${command}`, output, status].filter(Boolean).join("\n"),
        });
        return { kind: "success" };
      });
      try {
        await handleCommandResult({
          kind: "pending",
          operation: { message: `Running $ ${command}`, promise, cancel: () => controller.abort() },
        });
      } finally {
        shellRun.current = null;
      }
    },
    [
      activeSessionId,
      addMessage,
      workingDirectory,
      handleCommandResult,
      interactivePrompt,
      pendingOperation,
    ]
  );

  // Handle slash command submission (for CommandInput onCommand)
  const handleCommand = useCallback(
    async (command: SlashCommand) => {
      // Add to history
      addToHistory(command.raw);
      metricsManager.recordCommand(command.name);

      // Execute via the command executor
      const wasCommand = await handleSlashCommand(command.raw);
      if (!wasCommand) {
        addMessage({ role: "assistant", content: `Unknown command: /${command.name}` });
      }
    },
    [addToHistory, addMessage, handleSlashCommand, metricsManager]
  );

  const { t, locale } = useTUITranslation();
  const categoryOrder = useMemo(
    () =>
      ["system", "workflow", "session", "navigation", "tools", "config", "auth", "debug"] as const,
    []
  );
  const categoryLabels = useMemo(
    () => Object.fromEntries(categoryOrder.map((key) => [key, t(`commands.categories.${key}`)])),
    [categoryOrder, t]
  );

  // Get available command options for CommandInput autocomplete (structured with categories)
  const commandOptions = useMemo((): AutocompleteOption[] => {
    // Recompute when commands are registered dynamically (plugins/user commands).
    void commandRegistryVersion;

    const options: AutocompleteOption[] = [];
    const seenNames = new Set<string>();

    for (const cmd of commandRegistry.list()) {
      // Skip aliases as separate entries - they clutter the menu
      // (aliases still work when typed directly)
      if (!seenNames.has(cmd.name)) {
        seenNames.add(cmd.name);
        options.push({
          name: cmd.name,
          description: commandDescription(cmd, locale),
          category: cmd.category,
          aliases: cmd.aliases,
        });
      }
    }

    return options;
  }, [commandRegistry, commandRegistryVersion, locale]);

  // Get subcommands for a command (for two-level autocomplete)
  const getSubcommands = useCallback(
    (commandName: string): AutocompleteOption[] | undefined => {
      const cmd = commandRegistry.get(commandName);
      if (!cmd?.subcommands || cmd.subcommands.length === 0) {
        return undefined;
      }
      return cmd.subcommands.map((sub) => ({
        name: sub.name,
        description: sub.description,
      }));
    },
    [commandRegistry]
  );

  // Get level 3 items for three-level autocomplete (e.g., /model anthropic claude-)
  const getLevel3Items = useCallback(
    (commandName: string, arg1: string, partial: string): AutocompleteOption[] | undefined => {
      const refreshing = commandName === "model" && arg1 === "refresh";
      const editingCredential =
        commandName === "auth" &&
        ["set", "add", "login", "clear", "remove", "delete", "logout"].includes(arg1);
      if (refreshing || editingCredential) {
        const prefix = partial.toLowerCase();
        return getSupportedProviders()
          .filter((provider) => provider.startsWith(prefix))
          .map((provider) => ({
            name: provider,
            description: refreshing
              ? `Refresh ${provider} models`
              : `Configure ${provider} API key`,
          }));
      }
      // /model command: level 3 shows model IDs for the selected provider
      if (commandName === "model") {
        // arg1 is the provider name
        const models = getProviderModels(arg1);
        if (models.length === 0) {
          return undefined;
        }

        // Filter models by partial match
        const lowerPartial = partial.toLowerCase();
        const filtered = lowerPartial
          ? models.filter(
              (m) =>
                m.id.toLowerCase().includes(lowerPartial) ||
                m.name.toLowerCase().includes(lowerPartial)
            )
          : models;

        return filtered.map((m) => ({
          name: m.id,
          description: m.name,
          category: arg1,
        }));
      }

      // /lsp command: level 3 shows server names for specific subcommands
      if (commandName === "lsp") {
        const lspSubcommandsWithArgs = ["install", "start", "stop", "restart", "enable", "disable"];
        if (lspSubcommandsWithArgs.includes(arg1)) {
          const servers = [
            "typescript",
            "python",
            "go",
            "rust",
            "vue",
            "svelte",
            "java",
            "csharp",
            "php",
            "ruby",
            "yaml",
            "json",
            "html",
            "bash",
          ];
          const lowerPartial = partial.toLowerCase();
          const filtered = lowerPartial
            ? servers.filter((s) => s.startsWith(lowerPartial))
            : servers;
          return filtered.map((s) => ({
            name: s,
            description: `${s} language server`,
          }));
        }
        return undefined;
      }

      // /think command: level 3 shows expand options
      if (commandName === "think" && arg1 === "expand") {
        const options = [
          { name: "on", description: "Expanded by default / 默认展开" },
          { name: "off", description: "Collapsed by default / 默认折叠" },
          { name: "auto", description: "Auto-collapse after streaming / 自动收起" },
        ];
        const lowerPartial = partial.toLowerCase();
        const filtered = lowerPartial
          ? options.filter((opt) => opt.name.startsWith(lowerPartial))
          : options;
        return filtered.map((opt) => ({
          name: opt.name,
          description: opt.description,
        }));
      }

      return undefined;
    },
    []
  );

  // Handle permission dialog responses
  const handleApprove = useCallback(() => {
    if (!activeApproval) {
      return;
    }

    announce("Tool execution approved");
    approveActive("once");
  }, [activeApproval, approveActive, announce]);

  const handleApproveAlways = useCallback(() => {
    if (!activeApproval) {
      return;
    }

    announce("Tool execution approved (always)");
    approveActive("always");
  }, [activeApproval, approveActive, announce]);

  const handleReject = useCallback(() => {
    if (!activeApproval) {
      return;
    }

    announce("Tool execution rejected");
    rejectActive();
  }, [activeApproval, rejectActive, announce]);

  const requestModeSwitch = useCallback(
    async (mode: CodingMode) => {
      const result = await modeManager.switchMode(mode);

      if (result.success) {
        setShowModeSelector(false);
        process.env.VELLUM_MODE = mode;
        announce(`Mode changed to ${mode}`);
        return;
      }

      if (result.requiresConfirmation) {
        setShowModeSelector(false);
        openSpecConfirmation();
        return;
      }

      addMessage({
        role: "assistant",
        content: `Unable to switch to ${mode}: ${result.reason ?? "Unknown error"}`,
      });
    },
    [modeManager, openSpecConfirmation, addMessage, announce]
  );

  // Handle mode selection with persistence (FIX 5)
  const handleModeSelect = useCallback(
    (mode: CodingMode) => {
      void requestModeSwitch(mode);
    },
    [requestModeSwitch]
  );

  // Handle model selection
  useEffect(() => {
    if (!agentLoopProp) return;
    const onFallback = (provider: string, model: string) => {
      setCurrentProvider(provider);
      setCurrentModel(model);
      setContextTokens(undefined);
      addMessage({
        role: "assistant",
        content: `Provider unavailable. Continuing with ${provider}/${model}.`,
      });
    };
    agentLoopProp.on("modelFallback", onFallback);
    return () => {
      agentLoopProp.off("modelFallback", onFallback);
    };
  }, [agentLoopProp, addMessage]);

  const applyModelSelection = useCallback(
    (selectedProvider: string, selectedModel: string) => {
      agentLoopProp?.setModel(selectedProvider, selectedModel);
      setCurrentProvider(selectedProvider);
      setCurrentModel(selectedModel);
      setContextTokens(undefined);
      setShowModelSelector(false);
      announce(`Model changed to ${selectedModel} (${selectedProvider})`);
    },
    [agentLoopProp, announce]
  );

  useEffect(() => {
    setModelCommandConfig(currentProvider, currentModel, applyModelSelection);
  }, [currentProvider, currentModel, applyModelSelection]);

  const handleModelSelect = useCallback(
    (selectedProvider: string, selectedModel: string) => {
      setShowModelSelector(false);
      if (!credentialManager) {
        addMessage({
          role: "assistant",
          content: "Credential storage is still initializing. Try again shortly.",
        });
        return;
      }
      void switchToModel(`${selectedProvider}/${selectedModel}`, credentialManager)
        .then(handleCommandResult)
        .catch(() =>
          addMessage({
            role: "assistant",
            content: "Unable to read credentials. Use /auth set to configure the provider.",
          })
        );
    },
    [credentialManager, handleCommandResult, addMessage]
  );

  // Handle onboarding completion
  const handleOnboardingComplete = useCallback(
    (result: { provider: string; mode: string; credentialsConfigured: boolean }) => {
      // Note: OnboardingWizard.saveConfig() already persists completed state
      setIsFirstRun(false);
      setShowOnboarding(false);
      // Task 4: Sync model with provider selection
      const defaultModel = getDefaultModelId(result.provider) ?? DEFAULT_MODEL_IDS.anthropic;
      applyModelSelection(result.provider, defaultModel);
      setCurrentMode(result.mode as CodingMode);
      void modeManager.forceSwitch(result.mode as CodingMode);
      // Task 5: Persist configuration (environment-based for now, config file in production)
      process.env.VELLUM_PROVIDER = result.provider;
      process.env.VELLUM_MODEL = defaultModel;
      process.env.VELLUM_MODE = result.mode;
      announce("Welcome to Vellum! Onboarding complete.");
    },
    [announce, modeManager, applyModelSelection]
  );

  // Get context window for the current model
  const contextWindow = useMemo(
    () => getContextWindow(currentProvider, currentModel),
    [currentProvider, currentModel]
  );

  // ==========================================================================
  // FIX 1: Subscribe to AgentLoop usage events for real token counting
  // ==========================================================================
  useEffect(() => {
    if (!agentLoopProp) {
      return;
    }

    // Handle real usage events from AgentLoop
    const handleUsage = (
      usage: {
        inputTokens: number;
        outputTokens: number;
        thinkingTokens?: number;
        cacheReadTokens?: number;
        cacheWriteTokens?: number;
      },
      source?: { providerType: string; model: string }
    ) => {
      const usageProvider = source?.providerType ?? currentProvider;
      const usageModel = source?.model ?? currentModel;
      // Delegated calls contribute spend but do not replace the main context window.
      if (!source) {
        setContextTokens(getUsageInputTokens(usageProvider, usage));
        setContextEstimated(false);
      }
      // Update turn usage (per-turn tracking)
      setTurnUsage({
        inputTokens: getUsageInputTokens(usageProvider, usage),
        outputTokens: getUsageOutputTokens(usageProvider, usage),
        thinkingTokens: usage.thinkingTokens ?? 0,
        cacheReadTokens: usage.cacheReadTokens ?? 0,
        cacheWriteTokens: usage.cacheWriteTokens ?? 0,
      });

      // Update cumulative usage
      setTokenUsage((prev) => {
        const calculated = calculateCostBreakdown({
          provider: usageProvider,
          model: usageModel,
          usage,
        }).total;
        const turnCost = Number.isFinite(calculated) ? calculated : undefined;
        const newUsage = {
          inputTokens: prev.inputTokens + getUsageInputTokens(usageProvider, usage),
          outputTokens: prev.outputTokens + getUsageOutputTokens(usageProvider, usage),
          thinkingTokens: prev.thinkingTokens + (usage.thinkingTokens ?? 0),
          cacheReadTokens: prev.cacheReadTokens + (usage.cacheReadTokens ?? 0),
          cacheWriteTokens: prev.cacheWriteTokens + (usage.cacheWriteTokens ?? 0),
          totalCost:
            prev.totalCost === undefined || turnCost === undefined
              ? undefined
              : prev.totalCost + turnCost,
        };
        tokenUsageRef.current = newUsage;
        return newUsage;
      });

      // Track usage in cost service
      costService.trackUsage(
        {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadTokens: usage.cacheReadTokens ?? 0,
          cacheWriteTokens: usage.cacheWriteTokens ?? 0,
          thinkingTokens: usage.thinkingTokens ?? 0,
        },
        usageModel,
        usageProvider
      );
    };

    const invalidateContext = (result: { tokenCount?: number }) => {
      setContextTokens(result.tokenCount);
      setContextEstimated(true);
    };
    agentLoopProp.on("contextManaged", invalidateContext);
    agentLoopProp.on("usage", handleUsage);

    return () => {
      agentLoopProp.off("usage", handleUsage);
      agentLoopProp.off("contextManaged", invalidateContext);
    };
  }, [agentLoopProp, currentModel, currentProvider, costService]);

  // Handle user prompt requests from ask_followup_question (GAP 1)
  useEffect(() => {
    if (!agentLoopProp) {
      return;
    }

    const handleUserPromptRequired = (prompt: { question: string; suggestions?: string[] }) => {
      const suggestions = prompt.suggestions ?? [];

      setFollowupPrompt({
        question: prompt.question,
        suggestions,
      });
    };

    agentLoopProp.on("userPrompt:required", handleUserPromptRequired);

    return () => {
      agentLoopProp.off("userPrompt:required", handleUserPromptRequired);
    };
  }, [agentLoopProp]);

  // Fallback: Update token usage from messages when no AgentLoop (simulated)
  useEffect(() => {
    // Only use fallback when no agentLoop is provided
    if (agentLoopProp) {
      return;
    }

    // Approximate token count: ~4 chars per token (fallback only)
    const inputChars = messages
      .filter((m) => m.role === "user")
      .reduce((sum, m) => sum + m.content.length, 0);
    const outputChars = messages
      .filter((m) => m.role === "assistant")
      .reduce((sum, m) => sum + m.content.length, 0);

    const inputTokens = Math.ceil(inputChars / 4);
    const outputTokens = Math.ceil(outputChars / 4);
    const totalCost = calculateCost(currentProvider, currentModel, inputTokens, outputTokens);

    setTokenUsage((prev) => ({
      ...prev,
      inputTokens,
      outputTokens,
      totalCost,
    }));
  }, [messages, currentProvider, currentModel, agentLoopProp]);

  // Calculate total tokens for StatusBar
  const totalTokens = tokenUsage.inputTokens + tokenUsage.outputTokens;

  const cancelOnboarding = useCallback(() => {
    setShowOnboarding(false);
  }, []);

  const closeSessionManager = useCallback(() => {
    setShowSessionManager(false);
  }, []);

  const handleSessionSelected = useCallback(
    async (id: string) => {
      const request = ++sessionSelectionRequestRef.current;
      try {
        const session = await storageManagerRef.current?.load(id);
        if (request !== sessionSelectionRequestRef.current) return;
        if (await switchToSession(id, session)) {
          announce(`Selected session: ${id}`);
          setShowSessionManager(false);
        }
      } catch (error) {
        notifyError(
          `Unable to load session: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    },
    [announce, switchToSession, notifyError]
  );

  const loadSessionPreviewMessages = useCallback(
    async (sessionId: string): Promise<readonly SessionPreviewMessage[] | null> => {
      const storage = storageManagerRef.current;
      if (!storage) {
        return null;
      }

      try {
        const session = await storage.load(sessionId);
        const messages = session.messages;

        // Keep preview lightweight: show last few messages only.
        const tail = messages.slice(Math.max(0, messages.length - 6));

        return tail
          .map((message) => {
            const content = getTextContent(message).trim();
            if (!content) {
              return null;
            }

            const role: SessionPreviewMessage["role"] =
              message.role === "tool_result"
                ? "tool"
                : message.role === "user"
                  ? "user"
                  : message.role === "assistant"
                    ? "assistant"
                    : "system";

            return {
              id: message.id,
              role,
              content,
              timestamp: new Date(message.metadata.createdAt),
            };
          })
          .filter((msg): msg is NonNullable<typeof msg> => msg !== null);
      } catch {
        return null;
      }
    },
    []
  );

  const promptPlaceholder = useMemo(() => {
    if (!interactivePrompt) {
      return "";
    }

    if (interactivePrompt.placeholder) {
      return interactivePrompt.placeholder;
    }

    if (interactivePrompt.inputType === "confirm") {
      return interactivePrompt.defaultValue?.toLowerCase() === "y" ? "Y/n" : "y/N";
    }

    if (interactivePrompt.inputType === "select" && interactivePrompt.options?.length) {
      return `Choose 1-${interactivePrompt.options.length}`;
    }

    return "";
  }, [interactivePrompt]);

  // The single mode control includes its execution level.
  const agentLevel =
    currentMode === "orch" || currentMode === "spec" ? 0 : currentMode === "plan" ? 1 : 2;

  return (
    <AppContentView
      agentLevel={agentLevel}
      announce={announce}
      alternateBufferEnabled={alternateBufferEnabled}
      activeApproval={activeApproval}
      activeRiskLevel={activeRiskLevel}
      activeSessionId={activeSessionId}
      backtrackState={backtrackState}
      bannerCycleDurationMs={bannerCycleDurationMs}
      bannerCycles={bannerCycles}
      bannerDisplayDurationMs={bannerDisplayDurationMs}
      bannerSplashComplete={bannerSplashComplete}
      bannerUpdateIntervalMs={bannerUpdateIntervalMs}
      branches={branches}
      cancelOnboarding={cancelOnboarding}
      closeSessionManager={closeSessionManager}
      openModeSelector={() => setShowModeSelector(true)}
      openModelSelector={() => setShowModelSelector(true)}
      settingsCategory={settingsCategory}
      closeSettings={() => setSettingsCategory(null)}
      closeModeSelector={() => setShowModeSelector(false)}
      closeModelSelector={() => setShowModelSelector(false)}
      openApprovalPolicy={() => void handleSlashCommand("/permissions")}
      showBranchSelector={showBranchSelector}
      onBranchOpenChange={setShowBranchSelector}
      onSelectSidebar={setSidebarContent}
      toggleSidebarVisibility={toggleSidebarVisibility}
      closeSidebar={() => {
        setShowSidebar(false);
        dispatchApplication({ type: "SET_FOCUSED_AREA", focusedArea: "input" });
      }}
      commandOptions={commandOptions}
      credentialManager={credentialManager}
      getSubcommands={getSubcommands}
      getLevel3Items={getLevel3Items}
      categoryOrder={categoryOrder}
      categoryLabels={categoryLabels}
      checkpointDiff={checkpointDiff}
      closeCheckpointDiff={closeCheckpointDiff}
      onOpenCheckpointDiff={openCheckpointDiff}
      contextWindow={contextWindow}
      contextTokens={contextTokens}
      contextEstimated={contextEstimated}
      currentMode={currentMode}
      currentModel={currentModel}
      currentProvider={currentProvider}
      currentTip={currentTip}
      dismissTip={dismissTip}
      handleApprove={handleApprove}
      handleApproveAlways={handleApproveAlways}
      handleBannerComplete={handleBannerComplete}
      handleCommand={handleCommand}
      handleCreateBacktrackBranch={handleCreateBacktrackBranch}
      turnStatus={turnStatus}
      handleShell={!_sandbox || _sandbox === "full-access" ? handleShell : undefined}
      handleMessage={(text, images) => handleMessage(text, undefined, images)}
      handleModeSelect={handleModeSelect}
      handleModelSelect={handleModelSelect}
      handleOnboardingComplete={handleOnboardingComplete}
      handlePromptSubmit={handlePromptSubmit}
      handlePromptCancel={handlePromptCancel}
      handlePromptSelectOption={handlePromptSelectOption}
      handleReject={handleReject}
      handleSessionSelected={handleSessionSelected}
      handleSwitchBacktrackBranch={handleSwitchBacktrackBranch}
      initError={initError}
      followupPrompt={followupPrompt}
      interactivePrompt={interactivePrompt}
      loadSessionPreviewMessages={loadSessionPreviewMessages}
      isLoading={isLoading}
      thinkingEffort={thinkingEffort}
      steeringCount={steeringCount}
      memoryEntries={memoryEntries}
      messages={messages}
      pendingMessage={pendingMessage}
      pendingOperation={pendingOperation}
      promptPlaceholder={promptPlaceholder}
      promptValue={promptValue}
      setPromptValue={setPromptValue}
      sessions={sessions}
      suppressPromptEnter={suppressPromptEnter}
      shouldShowBanner={shouldShowBanner}
      showModeSelector={showModeSelector}
      showModelSelector={showModelSelector}
      showOnboarding={showOnboarding}
      showSessionManager={showSessionManager}
      showHelpModal={showHelpModal}
      closeHelpModal={() => setShowHelpModal(false)}
      showApprovalQueue={showApprovalQueue}
      closeApprovalQueue={() => setShowApprovalQueue(false)}
      pendingApprovals={pendingApproval}
      onApproveQueueItem={(id) => approveExecution(id)}
      onRejectQueueItem={(id) => rejectExecution(id)}
      onApproveAll={() => approveAll()}
      onRejectAll={() =>
        pendingApproval.forEach((e) => {
          rejectExecution(e.id);
        })
      }
      showSidebar={showSidebar}
      sidebarContent={sidebarContent}
      specPhase={specPhase}
      themeContext={themeContext}
      agentLoop={agentLoopProp}
      todoItems={todoItems}
      refreshTodos={refreshTodos}
      toolRegistry={toolRegistry}
      tokenUsage={tokenUsage}
      turnUsage={turnUsage}
      totalTokens={totalTokens}
      trustMode={trustMode}
      undoBacktrack={undoBacktrack}
      releaseStatus={releaseStatus}
      redoBacktrack={redoBacktrack}
      workspace={workspaceName}
      workingDirectory={workingDirectory}
      branch={gitBranch}
      changedFiles={gitChangedFiles}
      additions={gitAdditions}
      deletions={gitDeletions}
      persistence={{
        status: persistence.status,
        unsavedCount: persistence.unsavedCount,
        lastSavedAt: persistence.lastSavedAt,
      }}
      snapshots={snapshots}
      providerStatus={providerStatus}
      costWarningState={costWarningState}
      autoApprovalState={autoApprovalState}
      vimEnabled={vimEnabled}
      vimMode={vim.mode}
    />
  );
}

type ThemeContextValue = ReturnType<typeof useTheme>;
type TipValue = ReturnType<typeof useTipEngine>["currentTip"];
type ToolApprovalState = ReturnType<typeof useToolApprovalController>;

interface AppContentViewProps {
  readonly workingDirectory: string;
  readonly agentLevel?: 0 | 1 | 2;
  readonly announce: (message: string) => void;
  readonly alternateBufferEnabled: boolean;
  readonly activeApproval: ToolApprovalState["activeApproval"];
  readonly activeRiskLevel: ToolApprovalState["activeRiskLevel"];
  readonly activeSessionId: string;
  readonly backtrackState: ReturnType<typeof useBacktrack>["backtrackState"];
  readonly bannerCycleDurationMs: number;
  readonly bannerCycles: number;
  readonly bannerDisplayDurationMs: number;
  readonly bannerSplashComplete: boolean;
  readonly bannerUpdateIntervalMs: number;
  readonly branches: ReturnType<typeof useBacktrack>["branches"];
  readonly cancelOnboarding: () => void;
  readonly closeSessionManager: () => void;
  readonly openModeSelector: () => void;
  readonly openModelSelector: () => void;
  readonly settingsCategory: SettingCategory | null;
  readonly closeSettings: () => void;
  readonly closeModeSelector: () => void;
  readonly closeModelSelector: () => void;
  readonly openApprovalPolicy: () => void;
  readonly showBranchSelector: boolean;
  readonly onBranchOpenChange: (open: boolean) => void;
  readonly onSelectSidebar: (panel: SidebarContent) => void;
  readonly closeSidebar: () => void;
  readonly commandOptions: readonly AutocompleteOption[];
  readonly credentialManager: CredentialManager | null;
  readonly getSubcommands: (commandName: string) => AutocompleteOption[] | undefined;
  readonly getLevel3Items: (
    commandName: string,
    arg1: string,
    partial: string
  ) => AutocompleteOption[] | undefined;
  readonly categoryOrder: readonly string[];
  readonly categoryLabels: Record<string, string>;
  readonly checkpointDiff: {
    content: string;
    snapshotHash?: string;
    isLoading: boolean;
    isVisible: boolean;
  };
  readonly closeCheckpointDiff: () => void;
  readonly onOpenCheckpointDiff: (hash: string) => void;
  readonly contextWindow: number;
  readonly contextTokens?: number;
  readonly contextEstimated: boolean;
  readonly currentMode: CodingMode;
  readonly currentModel: string;
  readonly currentProvider: string;
  readonly currentTip: TipValue;
  readonly dismissTip: () => void;
  readonly handleApprove: () => void;
  readonly handleApproveAlways: () => void;
  readonly handleBannerComplete: () => void;
  readonly handleCommand: (command: SlashCommand) => void;
  readonly handleCreateBacktrackBranch: () => void;
  readonly turnStatus?: string;
  readonly handleShell?: (command: string) => void;
  readonly handleMessage: (text: string, images?: PastedImage[]) => void;
  readonly handleModeSelect: (mode: CodingMode) => void;
  readonly handleModelSelect: (selectedProvider: string, selectedModel: string) => void;
  readonly handleOnboardingComplete: (result: {
    provider: string;
    mode: string;
    credentialsConfigured: boolean;
  }) => void;
  readonly handlePromptSubmit: (value: string) => void;
  readonly handlePromptCancel: () => void;
  readonly handlePromptSelectOption: (option: string) => Promise<void>;
  readonly handleReject: () => void;
  readonly handleSessionSelected: (id: string) => void;
  readonly handleSwitchBacktrackBranch: (branchId: string) => void;
  readonly followupPrompt: { question: string; suggestions: string[] } | null;
  readonly interactivePrompt: InteractivePrompt | null;
  readonly loadSessionPreviewMessages: (
    sessionId: string
  ) => Promise<readonly SessionPreviewMessage[] | null>;
  readonly initError?: Error;
  readonly isLoading: boolean;
  readonly thinkingEffort?: ReturnType<typeof getThinkingState>["reasoningEffort"];
  readonly toggleSidebarVisibility: () => void;
  readonly steeringCount: number;
  readonly memoryEntries: MemoryPanelProps["entries"];
  readonly messages: readonly Message[];
  readonly pendingMessage: Message | null;
  readonly pendingOperation: AsyncOperation | null;
  readonly promptPlaceholder: string;
  readonly promptValue: string;
  readonly setPromptValue: (value: string) => void;
  readonly sessions: SessionMetadata[];
  readonly suppressPromptEnter: boolean;
  readonly shouldShowBanner: boolean;
  readonly showModeSelector: boolean;
  readonly showModelSelector: boolean;
  readonly showOnboarding: boolean;
  readonly showSessionManager: boolean;
  readonly showHelpModal: boolean;
  readonly closeHelpModal: () => void;
  readonly showApprovalQueue: boolean;
  readonly closeApprovalQueue: () => void;
  readonly pendingApprovals: readonly ToolExecution[];
  readonly onApproveQueueItem: (id: string) => void;
  readonly onRejectQueueItem: (id: string) => void;
  readonly onApproveAll: () => void;
  readonly onRejectAll: () => void;
  readonly showSidebar: boolean;
  readonly sidebarContent: SidebarContent;
  readonly specPhase: number;
  readonly themeContext: ThemeContextValue;
  readonly agentLoop?: AgentLoop;
  readonly todoItems: readonly TodoItemData[];
  readonly refreshTodos: () => void;
  readonly toolRegistry: ToolRegistry;
  readonly tokenUsage: {
    inputTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    totalCost: number | undefined;
  };
  readonly turnUsage: {
    inputTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  };
  readonly totalTokens: number;
  readonly trustMode: TrustMode;
  readonly undoBacktrack: () => void;
  readonly redoBacktrack: () => void;
  readonly releaseStatus: ReleaseStatus | null;
  /** Workspace name for header separator */
  readonly workspace: string;
  /** Git branch for header separator */
  readonly branch: string | null;
  /** Number of changed files for header separator */
  readonly changedFiles: number;
  /** Number of line additions for header separator */
  readonly additions: number;
  /** Number of line deletions for header separator */
  readonly deletions: number;
  /** Persistence status for session save indicator */
  readonly persistence?: {
    status: PersistenceStatus;
    unsavedCount: number;
    lastSavedAt: Date | null;
  };
  /** Snapshots hook result for checkpoint panel */
  readonly snapshots: ReturnType<typeof useSnapshots>;
  /** Provider status for ModelStatusBar */
  readonly providerStatus: ReturnType<typeof useProviderStatus>;
  /** Cost warning state */
  readonly costWarningState: {
    show: boolean;
    limitReached: boolean;
    percentUsed: number;
    costLimit: number;
    requestLimit: number;
  };
  /** Auto-approval status */
  readonly autoApprovalState: {
    consecutiveRequests: number;
    requestLimit: number;
    consecutiveCost: number;
    costLimit: number;
    requestPercentUsed: number;
    costPercentUsed: number;
    limitReached: boolean;
    limitType?: "requests" | "cost";
  } | null;
  /** Whether vim mode is enabled */
  readonly vimEnabled: boolean;
  /** Current vim mode */
  readonly vimMode: VimMode;
}

function renderSidebarContent({
  sessionId,
  announce,
  showSidebar,
  isFocused,
  mouseEnabled,
  onActivate,
  onSelectPanel,
  onClose,
  panelWidth,
  panelHeight,
  context,
  sidebarContent,
  todoItems,
  refreshTodos,
  memoryEntries,
  toolRegistry,
  persistence,
  snapshots,
  agentLoop,
  onOpenCheckpointDiff,
}: {
  readonly sessionId: string;
  readonly announce: (message: string) => void;
  readonly showSidebar: boolean;
  readonly isFocused: boolean;
  readonly mouseEnabled: boolean;
  readonly onActivate: () => void;
  readonly onSelectPanel: (panel: SidebarContent) => void;
  readonly onClose: () => void;
  readonly panelWidth: number;
  readonly panelHeight: number;
  readonly context?: { tokens?: number; window?: number; estimated?: boolean };
  readonly sidebarContent: SidebarContent;
  readonly todoItems: readonly TodoItemData[];
  readonly refreshTodos: () => void;
  readonly memoryEntries: MemoryPanelProps["entries"];
  readonly toolRegistry: ToolRegistry;
  readonly persistence?: {
    status: PersistenceStatus;
    unsavedCount: number;
    lastSavedAt: Date | null;
  };
  readonly snapshots: ReturnType<typeof useSnapshots>;
  readonly agentLoop?: AgentLoop;
  readonly onOpenCheckpointDiff: (hash: string) => void;
}): React.ReactNode | undefined {
  if (!showSidebar) return undefined;

  let panelContent: React.ReactNode;

  if (sidebarContent === "todo") {
    panelContent = (
      <TaskWorkspacePanel
        key={sessionId}
        loop={agentLoop}
        items={todoItems}
        isFocused={isFocused}
        mouseEnabled={mouseEnabled}
        maxHeight={panelHeight}
        width={panelWidth}
        onRefresh={refreshTodos}
        onActivateItem={(item) => {
          announce(`Selected: ${item.title}`);
        }}
      />
    );
  } else if (sidebarContent === "tools") {
    panelContent = <ToolsPanel isFocused={isFocused} maxItems={Math.max(2, panelHeight - 7)} />;
  } else if (sidebarContent === "mcp") {
    panelContent = <McpPanel isFocused={isFocused} toolRegistry={toolRegistry} />;
  } else if (sidebarContent === "snapshots") {
    panelContent = (
      <SnapshotCheckpointPanel
        width={panelWidth}
        snapshots={snapshots.snapshots}
        isLoading={snapshots.isLoading}
        error={snapshots.error}
        isInitialized={snapshots.isInitialized}
        isFocused={isFocused}
        mouseEnabled={mouseEnabled}
        maxHeight={panelHeight}
        onRestore={async (hash) => {
          const result = await snapshots.restore(hash);
          if (result.success) {
            announce(`Restored ${result.files.length} files from checkpoint`);
          } else {
            announce(`Restore failed: ${result.error}`);
          }
        }}
        onDiff={async (hash) => {
          onOpenCheckpointDiff(hash);
        }}
        onTakeCheckpoint={async () => {
          try {
            await snapshots.take("Manual checkpoint");
            announce("Checkpoint created");
          } catch (err) {
            announce(
              `Failed to create checkpoint: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }}
        onRefresh={() => void snapshots.refresh()}
      />
    );
  } else if (sidebarContent === "lsp") {
    panelContent = (
      <ConnectedLspSetupPanel
        isActive={isFocused}
        mouseEnabled={mouseEnabled}
        maxHeight={panelHeight}
        onClose={onClose}
      />
    );
  } else {
    panelContent = (
      <MemoryPanel
        entries={memoryEntries}
        isFocused={isFocused}
        mouseEnabled={mouseEnabled}
        maxHeight={panelHeight}
        width={panelWidth}
      />
    );
  }

  return (
    <MouseInteractionScope enabled={mouseEnabled} onActivate={onActivate}>
      <SidebarFrame
        header={
          <SidebarHeader
            panel={sidebarContent}
            isFocused={isFocused}
            mouseEnabled={mouseEnabled}
            onSelectPanel={onSelectPanel}
            onClose={onClose}
          />
        }
        status={
          <SystemStatusPanel
            context={context}
            compact={panelHeight < 14}
            persistence={persistence}
            snapshotCount={snapshots.snapshots.length}
          />
        }
      >
        {panelContent}
      </SidebarFrame>
    </MouseInteractionScope>
  );
}

interface AppOverlaysProps {
  readonly settingsCategory: SettingCategory | null;
  readonly closeSettings: () => void;
  readonly closeModeSelector: () => void;
  readonly closeModelSelector: () => void;
  readonly activeApproval: ToolApprovalState["activeApproval"];
  readonly activeRiskLevel: ToolApprovalState["activeRiskLevel"];
  readonly activeSessionId: string;
  readonly checkpointDiff: {
    content: string;
    snapshotHash?: string;
    isLoading: boolean;
    isVisible: boolean;
  };
  readonly closeCheckpointDiff: () => void;
  readonly closeSessionManager: () => void;
  readonly currentMode: CodingMode;
  readonly currentModel: string;
  readonly currentProvider: string;
  readonly handleApprove: () => void;
  readonly handleApproveAlways: () => void;
  readonly handleModeSelect: (mode: CodingMode) => void;
  readonly handleModelSelect: (selectedProvider: string, selectedModel: string) => void;
  readonly handleReject: () => void;
  readonly handleSessionSelected: (id: string) => void;
  readonly loadSessionPreviewMessages: (
    sessionId: string
  ) => Promise<readonly import("./tui/components/session/types.js").SessionPreviewMessage[] | null>;
  readonly pendingOperation: AsyncOperation | null;
  readonly sessions: SessionMetadata[];
  readonly showModeSelector: boolean;
  readonly showModelSelector: boolean;
  readonly showSessionManager: boolean;
  readonly showHelpModal: boolean;
  readonly closeHelpModal: () => void;
  readonly showApprovalQueue: boolean;
  readonly closeApprovalQueue: () => void;
  readonly pendingApprovals: readonly ToolExecution[];
  readonly onApproveQueueItem: (id: string) => void;
  readonly onRejectQueueItem: (id: string) => void;
  readonly onApproveAll: () => void;
  readonly onRejectAll: () => void;
  readonly themeContext: ThemeContextValue;
  /** Current LSP confirmation request (null if no dialog active) */
  readonly currentConfirmRequest: import("@vellum/lsp").ConfirmationRequest | null;
  /** Callback when user responds to LSP confirmation */
  readonly respondToConfirmation: (approved: boolean) => void;
  /** Whether sidebar is currently visible */
  readonly showSidebar: boolean;
}

/**
 * Calculate responsive overlay margins based on terminal width.
 *
 * Breakpoints:
 * - Narrow (≤80): minimal margins (1-2 cols)
 * - Medium (81-120): proportional margins (5-12% of width)
 * - Wide (>120): fixed comfortable margins
 */
function useOverlayPositioning(showSidebar: boolean): {
  margins: {
    /** Standard overlay margin (ModeSelector, PermissionDialog, etc.) */
    standard: { top: number; left: number };
    /** Compact overlay margin (SessionPicker, ApprovalQueue, etc.) */
    compact: { top: number; left: number };
    /** Loading indicator margin */
    loading: { top: number; left: number };
  };
  /** Responsive minWidth for loading indicator */
  loadingMinWidth: number;
  /** Whether terminal is narrow (<= 80 cols) */
  isNarrow: boolean;
  /** Terminal width */
  width: number;
  /** Content area width (Message Area), accounting for sidebar */
  contentWidth: number;
} {
  const { width, isNarrow } = useTerminalDimensions();

  // Calculate content width (Message Area width), accounting for sidebar
  // Reference: Layout.tsx L358-375 sidebar width calculation
  const contentWidth = (() => {
    if (!showSidebar || isNarrow) {
      return width - 2; // -2 for margins
    }
    const sidebarWidth = getSidebarWidth(width);
    return width - sidebarWidth - 2; // -2 for borders/margins
  })();

  // Narrow terminals (≤80 cols): minimal margins to prevent clipping
  if (isNarrow) {
    return {
      margins: {
        standard: { top: 2, left: 1 },
        compact: { top: 1, left: 1 },
        loading: { top: 2, left: 1 },
      },
      loadingMinWidth: Math.min(36, width - 4), // Leave 4 cols for border+padding
      isNarrow: true,
      width,
      contentWidth,
    };
  }

  // Medium terminals (81-120 cols): proportional margins
  if (width <= 120) {
    // Scale from narrow to wide breakpoints
    const t = (width - 80) / 40; // 0 at 80 cols, 1 at 120 cols
    const standardLeft = Math.round(2 + t * 8); // 2 → 10
    const compactLeft = Math.round(1 + t * 4); // 1 → 5
    const loadingLeft = Math.round(2 + t * 6); // 2 → 8

    return {
      margins: {
        standard: { top: Math.round(3 + t * 2), left: standardLeft },
        compact: { top: Math.round(2 + t * 1), left: compactLeft },
        loading: { top: Math.round(2 + t * 2), left: loadingLeft },
      },
      loadingMinWidth: Math.min(40, width - standardLeft * 2 - 4),
      isNarrow: false,
      width,
      contentWidth,
    };
  }

  // Wide terminals (>120 cols): fixed comfortable margins
  return {
    margins: {
      standard: { top: 5, left: 10 },
      compact: { top: 3, left: 5 },
      loading: { top: 4, left: 8 },
    },
    loadingMinWidth: 40,
    isNarrow: false,
    width,
    contentWidth,
  };
}

function AppOverlays({
  settingsCategory,
  closeSettings,
  closeModeSelector,
  closeModelSelector,
  activeApproval,
  activeRiskLevel,
  activeSessionId,
  checkpointDiff,
  closeCheckpointDiff,
  closeSessionManager,
  currentMode,
  currentModel,
  currentProvider,
  handleApprove,
  handleApproveAlways,
  handleModeSelect,
  handleModelSelect,
  handleReject,
  handleSessionSelected,
  loadSessionPreviewMessages,
  pendingOperation,
  sessions,
  showModeSelector,
  showModelSelector,
  showSessionManager,
  showHelpModal,
  closeHelpModal,
  showApprovalQueue,
  closeApprovalQueue,
  pendingApprovals,
  onApproveQueueItem,
  onRejectQueueItem,
  onApproveAll,
  onRejectAll,
  themeContext,
  currentConfirmRequest,
  respondToConfirmation,
  showSidebar,
}: AppOverlaysProps): React.JSX.Element {
  const { margins, loadingMinWidth, isNarrow, contentWidth } = useOverlayPositioning(showSidebar);
  const confirmWidth = Math.min(contentWidth, Math.max(24, contentWidth - margins.standard.left));
  // Ink composites chat scroll regions after ordinary boxes. Each overlay below
  // needs its own opaque scroll region, even when it has no visible scrollbar.
  // Exactly one overlay owns input, even when asynchronous approvals arrive over a picker.
  const activeOverlay = currentConfirmRequest
    ? "lsp"
    : showApprovalQueue
      ? "queue"
      : activeApproval
        ? "approval"
        : pendingOperation
          ? "operation"
          : checkpointDiff.isVisible
            ? "diff"
            : showHelpModal
              ? "help"
              : showSessionManager
                ? "session"
                : showModelSelector
                  ? "model"
                  : settingsCategory !== null
                    ? "settings"
                    : showModeSelector
                      ? "mode"
                      : null;

  return (
    <>
      {activeOverlay === "settings" && settingsCategory !== null && (
        <Box
          position="absolute"
          opaque
          overflowY="scroll"
          scrollbar={false}
          flexDirection="column"
          marginTop={margins.compact.top}
          marginLeft={margins.compact.left}
          width={Math.max(24, contentWidth - margins.compact.left - 2)}
        >
          <SettingsPanel initialCategory={settingsCategory} onClose={closeSettings} isActive />
        </Box>
      )}
      {activeOverlay === "mode" && (
        <Box
          flexDirection="column"
          position="absolute"
          opaque
          overflowY="scroll"
          scrollbar={false}
          marginTop={margins.standard.top}
          marginLeft={margins.standard.left}
          borderStyle="round"
          borderColor={themeContext.theme.colors.info}
          padding={isNarrow ? 0 : 1}
        >
          <Clickable id="mode-selector-close" onClick={closeModeSelector}>
            <Text>[Close]</Text>
          </Clickable>
          <ModeSelector
            currentMode={currentMode}
            onSelect={handleModeSelect}
            isActive={showModeSelector}
            showDescriptions={!isNarrow}
          />
        </Box>
      )}

      {activeOverlay === "session" && (
        <Box
          position="absolute"
          opaque
          overflowY="scroll"
          scrollbar={false}
          marginTop={margins.compact.top}
          marginLeft={margins.compact.left}
          borderStyle="round"
          borderColor={themeContext.theme.colors.primary}
          padding={isNarrow ? 0 : 1}
        >
          <SessionPicker
            sessions={sessions}
            activeSessionId={activeSessionId}
            loadPreviewMessages={loadSessionPreviewMessages}
            onSelect={handleSessionSelected}
            onClose={closeSessionManager}
            isOpen={showSessionManager}
          />
        </Box>
      )}

      {activeOverlay === "approval" && activeApproval && (
        <Box
          position="absolute"
          opaque
          overflowY="scroll"
          scrollbar={false}
          marginTop={margins.standard.top}
          marginLeft={margins.standard.left}
          borderStyle="double"
          borderColor={themeContext.theme.colors.warning}
          padding={isNarrow ? 0 : 1}
        >
          <PermissionDialog
            execution={activeApproval}
            riskLevel={activeRiskLevel}
            onApprove={handleApprove}
            onApproveAlways={handleApproveAlways}
            onReject={handleReject}
            isFocused
          />
        </Box>
      )}

      {activeOverlay === "lsp" && currentConfirmRequest && (
        <Box
          position="absolute"
          opaque
          overflowY="scroll"
          scrollbar={false}
          marginTop={margins.standard.top}
          marginLeft={margins.standard.left}
          width={confirmWidth}
        >
          <LspConfirmDialog
            request={currentConfirmRequest}
            onConfirm={respondToConfirmation}
            isFocused
          />
        </Box>
      )}

      {activeOverlay === "model" && (
        <Box
          flexDirection="column"
          position="absolute"
          opaque
          overflowY="scroll"
          scrollbar={false}
          marginTop={margins.standard.top}
          marginLeft={margins.standard.left}
          borderStyle="round"
          borderColor={themeContext.theme.colors.success}
          padding={isNarrow ? 0 : 1}
        >
          <Clickable id="model-selector-close" onClick={closeModelSelector}>
            <Text>[Close]</Text>
          </Clickable>
          <ModelSelector
            currentModel={currentModel}
            currentProvider={currentProvider}
            onSelect={handleModelSelect}
            isActive={showModelSelector}
            showDetails={!isNarrow}
          />
        </Box>
      )}

      {activeOverlay === "operation" && pendingOperation && (
        <Box
          position="absolute"
          opaque
          overflowY="scroll"
          scrollbar={false}
          marginTop={margins.loading.top}
          marginLeft={margins.loading.left}
          borderStyle="round"
          borderColor={themeContext.theme.colors.warning}
          padding={isNarrow ? 0 : 1}
          flexDirection="column"
          minWidth={loadingMinWidth}
        >
          <LoadingIndicator message={pendingOperation.message} />
          {pendingOperation.cancel && <Text dimColor>Press Esc to cancel</Text>}
        </Box>
      )}

      {activeOverlay === "help" && (
        <Box
          position="absolute"
          opaque
          overflowY="scroll"
          scrollbar={false}
          marginTop={margins.standard.top}
          marginLeft={margins.standard.left}
          borderStyle="round"
          borderColor={themeContext.theme.colors.info}
          padding={isNarrow ? 0 : 1}
        >
          <HotkeyHelpModal
            isVisible={showHelpModal}
            onClose={closeHelpModal}
            hotkeys={DEFAULT_HOTKEYS}
          />
        </Box>
      )}

      {activeOverlay === "queue" && (
        <Box
          position="absolute"
          opaque
          overflowY="scroll"
          scrollbar={false}
          marginTop={margins.compact.top}
          marginLeft={margins.compact.left}
          borderStyle="double"
          borderColor={themeContext.theme.colors.warning}
          padding={isNarrow ? 0 : 1}
        >
          <Box flexDirection="column">
            <Clickable id="approval-queue-close" onClick={closeApprovalQueue}>
              <Text>[Close]</Text>
            </Clickable>
            <ApprovalQueue
              executions={pendingApprovals}
              onApprove={onApproveQueueItem}
              onReject={onRejectQueueItem}
              onApproveAll={onApproveAll}
              onRejectAll={onRejectAll}
              isFocused={showApprovalQueue}
            />
          </Box>
        </Box>
      )}

      {activeOverlay === "diff" && (
        <Box
          position="absolute"
          opaque
          overflowY="scroll"
          scrollbar={false}
          marginTop={margins.compact.top}
          marginLeft={margins.compact.left}
          borderStyle="double"
          borderColor={themeContext.theme.colors.info}
          padding={isNarrow ? 0 : 1}
        >
          <CheckpointDiffView
            diffContent={checkpointDiff.content}
            snapshotHash={checkpointDiff.snapshotHash}
            isFocused={checkpointDiff.isVisible}
            isLoading={checkpointDiff.isLoading}
            maxHeight={24}
            onClose={closeCheckpointDiff}
          />
        </Box>
      )}
    </>
  );
}

interface AppHeaderProps {
  readonly sidebarVisible: boolean;
  readonly onToggleSidebar: () => void;
  readonly mouseEnabled: boolean;
  readonly onBranchOpenChange: (open: boolean) => void;
  readonly backtrackState: ReturnType<typeof useBacktrack>["backtrackState"];
  readonly branches: ReturnType<typeof useBacktrack>["branches"];
  readonly currentMode: CodingMode;
  readonly currentTip: TipValue;
  readonly dismissTip: () => void;
  readonly handleCreateBacktrackBranch: () => void;
  readonly handleSwitchBacktrackBranch: (branchId: string) => void;
  readonly initError?: Error;
  readonly redoBacktrack: () => void;
  readonly specPhase: number;
  readonly undoBacktrack: () => void;
}

function AppHeader({
  sidebarVisible,
  onToggleSidebar,
  mouseEnabled,
  onBranchOpenChange,
  backtrackState,
  branches,
  currentMode,
  currentTip,
  dismissTip,
  handleCreateBacktrackBranch,
  handleSwitchBacktrackBranch,
  initError,
  redoBacktrack,
  specPhase,
  undoBacktrack,
}: AppHeaderProps): React.JSX.Element {
  const fileStats = useFileChangeStats();
  const showFileChanges = fileStats.additions > 0 || fileStats.deletions > 0;

  return (
    <Box flexDirection="column">
      {/* Mode and Cost info moved to footer StatusBar - no longer duplicated here */}
      {initError && <InitErrorBanner error={initError} />}
      {
        <Box flexDirection="row" justifyContent="space-between">
          <Box flexGrow={1}>
            {currentTip && <TipBanner tip={currentTip} onDismiss={dismissTip} compact />}
          </Box>
          <Box flexShrink={0}>
            <SidebarToggle visible={sidebarVisible} onToggle={onToggleSidebar} />
          </Box>
          {showFileChanges && (
            <Box flexDirection="row">
              <Text color="gray">diff </Text>
              <FileChangesIndicator
                additions={fileStats.additions}
                deletions={fileStats.deletions}
              />
            </Box>
          )}
        </Box>
      }
      {currentMode === "spec" && (
        <PhaseProgressIndicator currentPhase={specPhase} showLabels showPercentage />
      )}
      {backtrackState.historyLength > 1 && (
        <BacktrackControls
          backtrackState={backtrackState}
          branches={branches}
          mouseEnabled={mouseEnabled}
          onOpenChange={onBranchOpenChange}
          onUndo={undoBacktrack}
          onRedo={redoBacktrack}
          onCreateBranch={handleCreateBacktrackBranch}
          onSwitchBranch={handleSwitchBacktrackBranch}
        />
      )}
    </Box>
  );
}

function AppContentView({
  workingDirectory,
  agentLevel,
  announce,
  alternateBufferEnabled,
  activeApproval,
  activeRiskLevel,
  activeSessionId,
  backtrackState,
  bannerCycleDurationMs,
  bannerCycles,
  bannerDisplayDurationMs,
  bannerSplashComplete,
  bannerUpdateIntervalMs,
  branches,
  cancelOnboarding,
  closeSessionManager,
  openModeSelector,
  openModelSelector,
  settingsCategory,
  closeSettings,
  closeModeSelector,
  closeModelSelector,
  openApprovalPolicy,
  showBranchSelector,
  onBranchOpenChange,
  onSelectSidebar,
  toggleSidebarVisibility,
  closeSidebar,
  commandOptions,
  credentialManager,
  getSubcommands,
  getLevel3Items,
  categoryOrder,
  categoryLabels,
  checkpointDiff,
  closeCheckpointDiff,
  onOpenCheckpointDiff,
  contextWindow,
  contextTokens,
  contextEstimated,
  currentMode,
  currentModel,
  currentProvider,
  currentTip,
  dismissTip,
  handleApprove,
  handleApproveAlways,
  handleBannerComplete,
  handleCommand,
  handleCreateBacktrackBranch,
  turnStatus,
  handleShell,
  handleMessage,
  handleModeSelect,
  handleModelSelect,
  handleOnboardingComplete,
  handlePromptSubmit,
  handlePromptCancel,
  handlePromptSelectOption,
  handleReject,
  handleSessionSelected,
  handleSwitchBacktrackBranch,
  initError,
  followupPrompt,
  interactivePrompt,
  loadSessionPreviewMessages,
  isLoading,
  thinkingEffort,
  steeringCount,
  memoryEntries,
  messages,
  pendingMessage,
  pendingOperation,
  promptPlaceholder,
  promptValue,
  setPromptValue,
  sessions,
  suppressPromptEnter,
  shouldShowBanner,
  showModeSelector,
  showModelSelector,
  showOnboarding,
  showSessionManager,
  showHelpModal,
  closeHelpModal,
  showApprovalQueue,
  closeApprovalQueue,
  pendingApprovals,
  onApproveQueueItem,
  onRejectQueueItem,
  onApproveAll,
  onRejectAll,
  showSidebar,
  sidebarContent,
  specPhase,
  themeContext,
  agentLoop,
  todoItems,
  refreshTodos,
  toolRegistry,
  tokenUsage,
  turnUsage,
  totalTokens,
  trustMode,
  undoBacktrack,
  redoBacktrack,
  releaseStatus,
  workspace,
  branch,
  changedFiles,
  additions,
  deletions,
  persistence,
  snapshots,
  providerStatus,
  costWarningState,
  autoApprovalState,
  vimEnabled,
  vimMode,
}: AppContentViewProps): React.JSX.Element {
  // LSP Confirm Dialog State (exposed from LspContext)
  const { currentConfirmRequest, respondToConfirmation } = useLsp();
  const { state: applicationState, dispatch: dispatchApplication } = useApplicationState();
  const terminalSize = useTerminalDimensions();
  const hasBlockingDialog = Boolean(
    showOnboarding ||
      showModeSelector ||
      showModelSelector ||
      showSessionManager ||
      showHelpModal ||
      settingsCategory !== null ||
      activeApproval ||
      pendingOperation ||
      currentConfirmRequest ||
      checkpointDiff.isVisible ||
      showApprovalQueue
  );
  const hasModalOverlay = hasBlockingDialog || !!interactivePrompt;
  const hasBlockingOverlay = hasModalOverlay || showBranchSelector;
  const promptFocused = !suppressPromptEnter && !hasBlockingDialog && !showBranchSelector;
  const sidebarFocused =
    showSidebar && applicationState.focusedArea === "tools" && !hasBlockingOverlay;
  const sidebarWidth = getSidebarWidth(terminalSize.width) || terminalSize.width;

  const sidebar = renderSidebarContent({
    sessionId: activeSessionId,
    context: {
      tokens: contextTokens,
      estimated: contextEstimated,
      window:
        getModelInfo(currentProvider, currentModel).contextWindowKnown === false
          ? undefined
          : contextWindow,
    },
    announce,
    showSidebar,
    isFocused: sidebarFocused,
    mouseEnabled: !hasBlockingOverlay,
    onActivate: () => dispatchApplication({ type: "SET_FOCUSED_AREA", focusedArea: "tools" }),
    onSelectPanel: onSelectSidebar,
    onClose: closeSidebar,
    panelWidth: Math.max(12, sidebarWidth - 3),
    panelHeight: Math.max(6, terminalSize.height - 15),
    sidebarContent,
    todoItems,
    refreshTodos,
    memoryEntries,
    toolRegistry,
    persistence,
    snapshots,
    agentLoop,
    onOpenCheckpointDiff,
  });

  const canOpenPicker = !isLoading && !hasBlockingOverlay;
  const thinkingModel = getModelInfo(currentProvider, currentModel);
  const effortOptions = getThinkingEffortOptions(currentProvider, currentModel);
  const effortLabel =
    effortOptions.length > 0
      ? thinkingEffort && effortOptions.includes(thinkingEffort)
        ? thinkingEffort
        : `auto${thinkingModel.defaultReasoningEffort ? ` (${thinkingModel.defaultReasoningEffort})` : ""}`
      : undefined;

  const footer = (
    <StatusBar
      mode={currentMode}
      agentLevel={agentLevel}
      modelName={currentModel}
      onModeClick={canOpenPicker ? openModeSelector : undefined}
      onModelClick={canOpenPicker ? openModelSelector : undefined}
      onApprovalClick={!hasBlockingOverlay ? openApprovalPolicy : undefined}
      effortLabel={effortLabel}
      onEffortClick={
        !hasBlockingOverlay && effortLabel
          ? () => handleCommand({ name: "think", args: ["effort"], raw: "/think effort" })
          : undefined
      }
      tokens={{
        current: totalTokens,
        max: contextWindow,
        breakdown: {
          inputTokens: tokenUsage.inputTokens,
          outputTokens: tokenUsage.outputTokens,
          thinkingTokens: tokenUsage.thinkingTokens,
          cacheReadTokens: tokenUsage.cacheReadTokens,
          cacheWriteTokens: tokenUsage.cacheWriteTokens,
        },
        turnUsage: {
          inputTokens: turnUsage.inputTokens,
          outputTokens: turnUsage.outputTokens,
          thinkingTokens: turnUsage.thinkingTokens,
          cacheReadTokens: turnUsage.cacheReadTokens,
          cacheWriteTokens: turnUsage.cacheWriteTokens,
        },
        showBreakdown: true,
      }}
      cost={tokenUsage.totalCost}
      trustMode={trustMode}
      showAllModes={false}
      persistence={persistence}
    />
  );

  // Extended footer with ModelStatusBar and warnings
  const extendedFooter = (
    <Box flexDirection="column">
      {/* Cost warning - show above status bar when approaching/exceeding limit */}
      {costWarningState.show && tokenUsage.totalCost !== undefined && (
        <CostWarning
          costUsed={tokenUsage.totalCost}
          costLimit={costWarningState.costLimit}
          requestsUsed={0}
          requestLimit={costWarningState.requestLimit}
          percentUsed={costWarningState.percentUsed}
          limitReached={costWarningState.limitReached}
          compact={true}
          severity={costWarningState.limitReached ? "error" : "warning"}
        />
      )}
      {/* Auto-approval status - show when auto-approvals are active */}
      {autoApprovalState && autoApprovalState.consecutiveRequests > 0 && (
        <AutoApprovalStatus
          consecutiveRequests={autoApprovalState.consecutiveRequests}
          requestLimit={autoApprovalState.requestLimit}
          consecutiveCost={autoApprovalState.consecutiveCost}
          costLimit={autoApprovalState.costLimit}
          requestPercentUsed={autoApprovalState.requestPercentUsed}
          costPercentUsed={autoApprovalState.costPercentUsed}
          limitReached={autoApprovalState.limitReached}
          limitType={autoApprovalState.limitType}
          compact={true}
        />
      )}
      {/* Model status bar - shows provider health */}
      {providerStatus.providers.length > 1 && (
        <Box marginBottom={1}>
          <ModelStatusBar providers={providerStatus.providers} compact={true} maxVisible={5} />
        </Box>
      )}
      {/* Main status bar */}
      {footer}
    </Box>
  );

  // Conditional rendering to avoid hook count mismatch from early returns
  const showBannerView = shouldShowBanner && !bannerSplashComplete;
  const showMainView = !showOnboarding && !showBannerView;

  const commandPlaceholder = followupPrompt
    ? translate("input.followup")
    : isLoading
      ? translate("input.steer")
      : handleShell
        ? translate("input.messageOrShell")
        : translate("input.sandbox");

  const commandInputDisabled = !!interactivePrompt || !!pendingOperation;

  const commandInputFocused = !sidebarFocused && !hasBlockingOverlay;

  const headerContent = (
    <MouseInteractionScope enabled={!hasModalOverlay}>
      <AppHeader
        sidebarVisible={showSidebar && (getSidebarWidth(terminalSize.width) > 0 || sidebarFocused)}
        onToggleSidebar={toggleSidebarVisibility}
        mouseEnabled={!isLoading && !hasModalOverlay}
        onBranchOpenChange={onBranchOpenChange}
        backtrackState={backtrackState}
        branches={branches}
        currentMode={currentMode}
        currentTip={currentTip}
        dismissTip={dismissTip}
        handleCreateBacktrackBranch={handleCreateBacktrackBranch}
        handleSwitchBacktrackBranch={handleSwitchBacktrackBranch}
        initError={initError}
        redoBacktrack={redoBacktrack}
        specPhase={specPhase}
        undoBacktrack={undoBacktrack}
      />
    </MouseInteractionScope>
  );

  const layoutBody = (
    <>
      <Box flexDirection="column" flexGrow={1}>
        {/* Thinking content is now integrated into messages via the `thinking` field */}
        {releaseStatus?.kind === "available" ? (
          <UpdateBanner
            currentVersion={version}
            latestVersion={releaseStatus.version}
            compact
            dismissible={false}
            onUpgrade={
              !hasBlockingOverlay && !isLoading
                ? () => handleCommand({ name: "upgrade", args: [], raw: "/upgrade" })
                : undefined
            }
          />
        ) : (
          releaseStatus && (
            <Text wrap="truncate-end" color={themeContext.theme.semantic.text.muted}>
              {releaseStatus.kind === "installed"
                ? translate("update.restart", { version: releaseStatus.version })
                : releaseStatus.kind === "current"
                  ? translate("update.upToDate", { version })
                  : translate("update.unavailable", { version })}
            </Text>
          )
        )}
        <MessageList
          messages={messages}
          pendingMessage={pendingMessage}
          isLoading={isLoading}
          estimatedItemHeight={4}
          scrollKeyMode={commandInputFocused ? "page" : "all"}
          forceFollowOnInput={false}
          useAltBuffer={alternateBufferEnabled}
          enableScroll
          isFocused={!sidebarFocused && !hasBlockingOverlay}
          mouseEnabled={!hasBlockingOverlay}
          onMouseActivate={() =>
            dispatchApplication({ type: "SET_FOCUSED_AREA", focusedArea: "input" })
          }
        />
      </Box>

      <Box flexShrink={0} flexDirection="column">
        {/* Followup prompt with suggestions - use OptionSelector for keyboard navigation */}
        {followupPrompt && followupPrompt.suggestions.length > 0 && !interactivePrompt && (
          <OptionSelector
            question={followupPrompt.question}
            options={followupPrompt.suggestions}
            onSelect={(option) => {
              handleMessage(option);
            }}
            onCancel={() => {
              handleMessage("");
            }}
            isFocused={commandInputFocused}
          />
        )}
        {/* Followup prompt without suggestions - show simple text prompt */}
        {followupPrompt && followupPrompt.suggestions.length === 0 && (
          <Box marginTop={1} flexDirection="column">
            <Text color={themeContext.theme.semantic.text.secondary}>
              ↳ {followupPrompt.question}
            </Text>
            <Text dimColor>Type your reply and press Enter (Esc to skip)</Text>
          </Box>
        )}
        {interactivePrompt && (
          <Box
            borderStyle="round"
            borderColor={themeContext.theme.colors.warning}
            paddingX={2}
            paddingY={1}
            marginY={1}
            flexDirection="column"
          >
            {/* Title section */}
            {interactivePrompt.title && (
              <Box
                borderStyle="single"
                borderBottom
                borderColor={themeContext.theme.colors.warning}
                marginBottom={1}
              >
                <Text bold color={themeContext.theme.colors.warning}>
                  🔐 {interactivePrompt.title}
                </Text>
              </Box>
            )}
            {/* Help text section */}
            {interactivePrompt.helpText && (
              <Box marginBottom={1}>
                <Text color={themeContext.theme.semantic.text.muted}>
                  {interactivePrompt.helpText}
                </Text>
              </Box>
            )}
            {/* Format hint */}
            {interactivePrompt.formatHint && (
              <Text color={themeContext.theme.semantic.text.muted}>
                📋 Format: {interactivePrompt.formatHint}
              </Text>
            )}
            {/* Documentation URL hint */}
            {interactivePrompt.documentationUrl && (
              <Text color={themeContext.theme.semantic.text.muted}>
                📚 Docs: {interactivePrompt.documentationUrl}
              </Text>
            )}
            {/* Input area with spacing */}
            <Box flexDirection="column" marginTop={1}>
              {/* Original message (e.g., "API Key:") */}
              <Text>{interactivePrompt.message}</Text>
              {/* Select options - using OptionSelector with arrow key navigation */}
              {interactivePrompt.inputType === "select" && interactivePrompt.options ? (
                <OptionSelector
                  question="" // Message already shown above
                  options={interactivePrompt.options}
                  onSelect={(option) => {
                    void handlePromptSelectOption(option);
                  }}
                  onCancel={handlePromptCancel}
                  isFocused={promptFocused}
                  showHelpText={false}
                />
              ) : (
                /* Text input for text/password/confirm types */
                <Box marginTop={1} flexGrow={1}>
                  <Text color={themeContext.theme.semantic.text.muted}>{promptPlaceholder} </Text>
                  <Box flexGrow={1}>
                    <TextInput
                      value={promptValue}
                      onChange={setPromptValue}
                      onSubmit={handlePromptSubmit}
                      mask={interactivePrompt.inputType === "password" ? "*" : undefined}
                      focused={promptFocused}
                      suppressEnter={suppressPromptEnter}
                      showBorder={false}
                    />
                  </Box>
                </Box>
              )}
            </Box>
            {/* Footer hint - different for select vs text input */}
            <Box marginTop={1}>
              <Text dimColor>
                {interactivePrompt.inputType === "select"
                  ? "↑↓: Navigate | 1-9: Quick select | Enter: Confirm | Esc: Cancel"
                  : "Press Enter to submit, Esc to cancel"}
              </Text>
            </Box>
          </Box>
        )}

        {/* Focus Debug: logs focus conditions when they change */}
        <FocusDebugger
          isLoading={isLoading}
          showModeSelector={showModeSelector}
          showModelSelector={showModelSelector}
          showSessionManager={showSessionManager}
          showHelpModal={showHelpModal}
          activeApproval={activeApproval}
          interactivePrompt={interactivePrompt}
          pendingOperation={pendingOperation}
        />
        {turnStatus && !isLoading && (
          <Text color={themeContext.theme.semantic.text.secondary}>{turnStatus}</Text>
        )}
        {/* Vim mode indicator (shown above input when vim mode is enabled) */}
        {vimEnabled && (
          <Box marginBottom={0}>
            <VimModeIndicator enabled={vimEnabled} mode={vimMode} />
          </Box>
        )}
        <Clickable
          id="composer-focus"
          priority={-10}
          enabled={!hasBlockingOverlay}
          onClick={() => dispatchApplication({ type: "SET_FOCUSED_AREA", focusedArea: "input" })}
        >
          <EnhancedCommandInput
            key={activeSessionId}
            suggestion={
              !isLoading && !followupPrompt && !interactivePrompt
                ? getNextStepSuggestion(messages)
                : undefined
            }
            onShell={!isLoading && !followupPrompt ? handleShell : undefined}
            onMessage={handleMessage}
            onCommand={handleCommand}
            commands={commandOptions}
            getSubcommands={getSubcommands}
            getLevel3Items={getLevel3Items}
            groupedCommands={true}
            categoryOrder={categoryOrder}
            categoryLabels={categoryLabels}
            placeholder={commandPlaceholder}
            disabled={commandInputDisabled}
            focused={commandInputFocused}
            historyKey="vellum-command-history"
            cwd={workingDirectory}
          />
        </Clickable>
        {steeringCount > 0 && (
          <Text dimColor>
            {steeringCount} instruction{steeringCount === 1 ? "" : "s"} queued ·{" "}
            {isLoading
              ? "steering now; waiting for active tools if needed"
              : "saved for the next turn"}
          </Text>
        )}
      </Box>
    </>
  );

  const screenReaderStatus = pendingOperation
    ? pendingOperation.message
    : isLoading
      ? "Task in progress"
      : "Ready";

  const screenReaderContent = (
    <Box flexDirection="column">
      {layoutBody}
      {showSidebar && sidebar && (
        <Box marginTop={1} flexDirection="column">
          <Text color={themeContext.theme.semantic.text.muted}>Sidebar</Text>
          {sidebar}
        </Box>
      )}
    </Box>
  );

  return (
    <>
      {showOnboarding && (
        <OnboardingWizard
          onComplete={handleOnboardingComplete}
          onCancel={cancelOnboarding}
          credentialManager={credentialManager ?? undefined}
        />
      )}

      {!showOnboarding && showBannerView && (
        <Box
          flexDirection="column"
          alignItems="center"
          justifyContent="center"
          height={process.stdout.rows ?? 24}
        >
          <Banner
            animated
            autoHide
            cycles={bannerCycles}
            displayDuration={bannerDisplayDurationMs}
            cycleDuration={bannerCycleDurationMs}
            updateInterval={bannerUpdateIntervalMs}
            onComplete={handleBannerComplete}
          />
        </Box>
      )}

      {showMainView && (
        <>
          <AdaptiveLayout
            regularLayout={
              <Layout
                header={headerContent}
                footer={extendedFooter}
                sidebar={sidebar}
                sidebarFocused={sidebarFocused}
                showSidebar={showSidebar}
                workspace={workspace}
                branch={branch ?? undefined}
                changedFiles={changedFiles}
                additions={additions}
                deletions={deletions}
              >
                {layoutBody}
              </Layout>
            }
            header={headerContent}
            footer={extendedFooter}
            status={screenReaderStatus}
          >
            {screenReaderContent}
          </AdaptiveLayout>

          <AppOverlays
            settingsCategory={settingsCategory}
            closeSettings={closeSettings}
            closeModeSelector={closeModeSelector}
            closeModelSelector={closeModelSelector}
            activeApproval={activeApproval}
            activeRiskLevel={activeRiskLevel}
            activeSessionId={activeSessionId}
            checkpointDiff={checkpointDiff}
            closeCheckpointDiff={closeCheckpointDiff}
            closeSessionManager={closeSessionManager}
            currentMode={currentMode}
            currentModel={currentModel}
            currentProvider={currentProvider}
            handleApprove={handleApprove}
            handleApproveAlways={handleApproveAlways}
            handleModeSelect={handleModeSelect}
            handleModelSelect={handleModelSelect}
            handleReject={handleReject}
            handleSessionSelected={handleSessionSelected}
            loadSessionPreviewMessages={loadSessionPreviewMessages}
            pendingOperation={pendingOperation}
            sessions={sessions}
            showModeSelector={showModeSelector}
            showModelSelector={showModelSelector}
            showSessionManager={showSessionManager}
            showHelpModal={showHelpModal}
            closeHelpModal={closeHelpModal}
            showApprovalQueue={showApprovalQueue}
            closeApprovalQueue={closeApprovalQueue}
            pendingApprovals={pendingApprovals}
            onApproveQueueItem={onApproveQueueItem}
            onRejectQueueItem={onRejectQueueItem}
            onApproveAll={onApproveAll}
            onRejectAll={onRejectAll}
            themeContext={themeContext}
            currentConfirmRequest={currentConfirmRequest}
            respondToConfirmation={respondToConfirmation}
            showSidebar={showSidebar}
          />
        </>
      )}
    </>
  );
}
