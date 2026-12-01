import type { AgentLoop, CodingMode, CredentialManager, ToolRegistry } from "@vellum/core";
import { Box, Text } from "ink";
import type { getThinkingState } from "./commands/index.js";
import { getThinkingEffortOptions } from "./commands/think.js";
import type { AsyncOperation, InteractivePrompt } from "./commands/types.js";
import type { ReleaseStatus } from "./commands/update.js";
import { Banner } from "./tui/components/Banner/index.js";
import { BacktrackControls } from "./tui/components/backtrack/BacktrackControls.js";
import { CheckpointDiffView } from "./tui/components/Checkpoint/CheckpointDiffView.js";
import { SnapshotCheckpointPanel } from "./tui/components/Checkpoint/SnapshotCheckpointPanel.js";
import { ConnectedLspSetupPanel } from "./tui/components/ConnectedLspSetupPanel.js";
import { AutoApprovalStatus } from "./tui/components/common/AutoApprovalStatus.js";
import { Clickable } from "./tui/components/common/Clickable.js";
import { CostWarning } from "./tui/components/common/CostWarning.js";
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
import { SidebarHeader, SidebarToggle } from "./tui/components/Sidebar/SidebarHeader.js";
import { SystemStatusPanel } from "./tui/components/Sidebar/SystemStatusPanel.js";
import { TaskWorkspacePanel } from "./tui/components/Sidebar/TaskWorkspacePanel.js";
import { ModelStatusBar } from "./tui/components/Status/ModelStatusBar.js";
import { FileChangesIndicator } from "./tui/components/StatusBar/FileChangesIndicator.js";
import { StatusBar } from "./tui/components/StatusBar/StatusBar.js";
import type { TrustMode } from "./tui/components/StatusBar/TrustModeIndicator.js";
import { SessionPicker } from "./tui/components/session/SessionPicker.js";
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
import type { Message } from "./tui/context/MessagesContext.js";
import { MouseInteractionScope } from "./tui/context/MouseContext.js";
import type { ToolExecution } from "./tui/context/ToolsContext.js";
import type { PersistenceStatus } from "./tui/hooks/index.js";
import type { useBacktrack } from "./tui/hooks/useBacktrack.js";
import { useFileChangeStats } from "./tui/hooks/useFileChangeStats.js";
import type { PastedImage } from "./tui/hooks/useImagePaste.js";
import type { useProviderStatus } from "./tui/hooks/useProviderStatus.js";
import type { SidebarContent } from "./tui/hooks/useSidebarPanelData.js";
import type { useSnapshots } from "./tui/hooks/useSnapshots.js";
import { useTerminalDimensions } from "./tui/hooks/useTerminalSize.js";
import type { useToolApprovalController } from "./tui/hooks/useToolApprovalController.js";
import { useViewportHeight } from "./tui/hooks/useViewportHeight.js";
import type { VimMode } from "./tui/hooks/useVim.js";
import { translate } from "./tui/i18n/index.js";
import type { useTheme } from "./tui/theme/index.js";
import type { useTipEngine } from "./tui/tip-integration.js";
import { getModelInfo } from "./utils/index.js";
import { version } from "./version.js";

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

export function AppContentView({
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
  const terminalSize = useTerminalDimensions({ debounceMs: 0 });
  const viewportHeight = useViewportHeight(terminalSize.height);
  const layoutRows = viewportHeight ?? terminalSize.height;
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
    panelHeight: Math.max(6, layoutRows - 15),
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

  const compactSelect =
    interactivePrompt?.inputType === "select" && (terminalSize.isNarrow || layoutRows < 22);
  const headerContent = compactSelect ? null : (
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
            paddingX={compactSelect ? 1 : 2}
            paddingY={compactSelect ? 0 : 1}
            marginY={compactSelect ? 0 : 1}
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
            <Box flexDirection="column" marginTop={compactSelect ? 0 : 1}>
              {/* Original message (e.g., "API Key:") */}
              <Text>{interactivePrompt.message}</Text>
              {/* Select options - using OptionSelector with arrow key navigation */}
              {interactivePrompt.inputType === "select" && interactivePrompt.options ? (
                <OptionSelector
                  question="" // Message already shown above
                  options={
                    (compactSelect && interactivePrompt.compactOptions) || interactivePrompt.options
                  }
                  maxVisible={compactSelect ? Math.max(1, layoutRows - 10) : undefined}
                  onSelect={(option, index) => {
                    void handlePromptSelectOption(interactivePrompt.options?.[index] ?? option);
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
            {compactSelect ? (
              <Box>
                <Text dimColor>{translate("input.selectKeys")} · </Text>
                <Clickable
                  id="prompt-select-cancel"
                  width="auto"
                  enabled={promptFocused}
                  onClick={handlePromptCancel}
                >
                  <Text dimColor>Esc</Text>
                </Clickable>
              </Box>
            ) : (
              <Box marginTop={1}>
                <Text dimColor>
                  {interactivePrompt.inputType === "select"
                    ? "↑↓: Navigate | 1-9: Quick select | Enter: Confirm | Esc: Cancel"
                    : "Press Enter to submit, Esc to cancel"}
                </Text>
              </Box>
            )}
          </Box>
        )}

        {turnStatus && !isLoading && (
          <Text color={themeContext.theme.semantic.text.secondary}>{turnStatus}</Text>
        )}
        {/* Vim mode indicator (shown above input when vim mode is enabled) */}
        {vimEnabled && (
          <Box marginBottom={0}>
            <VimModeIndicator enabled={vimEnabled} mode={vimMode} />
          </Box>
        )}
        <Box flexDirection="column" display={compactSelect ? "none" : "flex"}>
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
        </Box>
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
          maxHeight={viewportHeight}
          onComplete={handleOnboardingComplete}
          onCancel={cancelOnboarding}
          credentialManager={credentialManager ?? undefined}
        />
      )}

      {!showOnboarding && showBannerView && (
        <Box flexDirection="column" alignItems="center" justifyContent="center" height={layoutRows}>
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
