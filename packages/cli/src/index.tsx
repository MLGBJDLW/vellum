#!/usr/bin/env node
import {
  AgentLoop,
  APPROVAL_POLICIES,
  type ApprovalPolicy,
  BUILTIN_CODING_MODES,
  CODING_MODES,
  type CodingMode,
  OnboardingWizard as CoreOnboardingWizard,
  createDefaultPermissionChecker,
  createModeManager,
  LLM,
  normalizeMode,
  PathTrustManager,
  policyToTrustPreset,
  SANDBOX_POLICIES,
  type SandboxPolicy,
  TrustPresetManager,
} from "@vellum/core";
import {
  getDefaultModelId,
  getModelReplacement,
  getSupportedProviders,
  ProviderRegistry,
} from "@vellum/provider";
import { SANDBOX_UNAVAILABLE } from "@vellum/sandbox";
import { createId } from "@vellum/shared";
import { Command, InvalidArgumentError, Option } from "commander";
import { render } from "ink";
import { registerDelegateCommand, registerResumeCommand } from "./agents/commands/index.js";
import { App } from "./app.js";
import { handleAgentsGenerate } from "./commands/agents/generate.js";
import { handleAgentsShow } from "./commands/agents/show.js";
import { handleAgentsValidate } from "./commands/agents/validate.js";
import {
  renderCredentialsAdd,
  renderCredentialsList,
  renderCredentialsRemove,
} from "./commands/credentials.js";
import { executeInit } from "./commands/init.js";
import { createLspCommand } from "./commands/lsp.js";
import { getSavedApprovalPolicy } from "./commands/permissions.js";
import { getRoleManager } from "./commands/role.js";
import { handleRun } from "./commands/run.js";
import {
  handleSkillCreate,
  handleSkillList,
  handleSkillShow,
  handleSkillValidate,
} from "./commands/skill.js";
import { getEffectiveThinkingConfig } from "./commands/think.js";
import type { CommandResult } from "./commands/types.js";
import { resetOrchestrator } from "./orchestrator-singleton.js";
import { executeShutdownCleanup, getShutdownCleanup, setShutdownCleanup } from "./shutdown.js";
import { BufferedStdout, createCompatStdout, setActiveStdout } from "./tui/buffered-stdout.js";
import { initializeKittyDetection } from "./tui/hooks/useKittyKeyboard.js";
import { initI18n } from "./tui/i18n/index.js";

import {
  getAlternateBufferSetting,
  getDefaultAlternateBufferEnabled,
} from "./tui/i18n/settings-integration.js";
import { isConptyTerminal } from "./tui/utils/detectTerminal.js";
import { version } from "./version.js";
import { WorkspaceRuntime } from "./workspace-runtime.js";

// ============================================
// Helper: Get message from CommandResult
// ============================================

/**
 * Extract display message from CommandResult
 */
function getResultMessage(result: CommandResult): string {
  switch (result.kind) {
    case "success":
      return result.message ?? "";
    case "error":
      return result.message;
    case "interactive":
      return result.prompt.message;
    case "pending":
      return result.operation.message;
    default:
      return "";
  }
}
// ===========================================

// ============================================

/**
 * Creates working stdio proxies for Ink rendering.
 *
 * This fixes an issue where Ink's stdout/stderr writes can get intercepted
 * or cause issues in VS Code terminal. By proxying through the original
 * write functions bound to process.stdout/stderr, we ensure atomic writes.
 *
 * Pattern adapted from Gemini CLI's terminal handling.
 */
function createWorkingStdio(): {
  stdout: typeof process.stdout;
  stderr: typeof process.stderr;
} {
  const originalWrite = process.stdout.write.bind(process.stdout);
  const originalErrWrite = process.stderr.write.bind(process.stderr);

  const inkStdout = new Proxy(process.stdout, {
    get(target, prop, receiver) {
      if (prop === "write") return originalWrite;
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  const inkStderr = new Proxy(process.stderr, {
    get(target, prop, receiver) {
      if (prop === "write") return originalErrWrite;
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  return {
    stdout: inkStdout as typeof process.stdout,
    stderr: inkStderr as typeof process.stderr,
  };
}

// ============================================
// Graceful Shutdown Setup (T030)
// ============================================

/**
 * Handle process signals for graceful shutdown.
 */
function setupGlobalShutdownHandlers(): void {
  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGQUIT"];
  let shuttingDown = false;

  for (const signal of signals) {
    process.on(signal, async () => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`\n[CLI] Received ${signal}, shutting down gracefully...`);
      try {
        await executeShutdownCleanup();
        await resetOrchestrator();
        process.exit(signal === "SIGINT" ? 130 : 143);
      } catch (error) {
        console.error("[CLI] Shutdown failed:", error);
        process.exit(1);
      }
    });
  }
}

// =============================================================================
// T037-T040: Mode CLI Flag Interfaces
// =============================================================================

/**
 * Chat command options including mode flags.
 */
export interface ChatOptions {
  /** Model to use for AI responses */
  model?: string;
  /** Provider to use (anthropic, openai, etc.) */
  provider: string;
  /** Language/locale for UI */
  language?: string;
  /** Coding mode (vibe, plan, spec) */
  mode: CodingMode;
  toolMode?: "traditional" | "code";
  /** Approval policy override */
  approval?: ApprovalPolicy;
  /** Sandbox policy override */
  sandbox?: SandboxPolicy;
  /** Full-auto shortcut flag */
  fullAuto?: boolean;
  /** Specialist role (overrides mode default) */
  role?: string;
  /** UI theme (dark, parchment, dracula, etc.) */
  theme?: string;
  /** Force banner display on startup */
  banner?: boolean;
}

/**
 * Parse mode flag with validation.
 * Supports both new modes (vibe, plan, spec) and legacy modes (code, draft, debug, ask).
 * @param value - User input value
 * @returns Validated CodingMode
 */
function parseMode(value: string): CodingMode {
  const result = normalizeMode(value);
  return result.mode;
}

/**
 * Parse approval policy flag with validation.
 * @param value - User input value
 * @returns Validated ApprovalPolicy
 */
function parseApproval(value: string): ApprovalPolicy {
  const valid = APPROVAL_POLICIES as readonly string[];
  if (!valid.includes(value)) {
    throw new Error(`Invalid approval: ${value}. Valid options: ${valid.join(", ")}`);
  }
  return value as ApprovalPolicy;
}

/**
 * Parse sandbox policy flag with validation.
 * @param value - User input value
 * @returns Validated SandboxPolicy
 */
function parseSandbox(value: string): SandboxPolicy {
  const valid = SANDBOX_POLICIES as readonly string[];
  if (!valid.includes(value)) {
    throw new Error(`Invalid sandbox: ${value}. Valid options: ${valid.join(", ")}`);
  }
  if (value !== "full-access") throw new InvalidArgumentError(SANDBOX_UNAVAILABLE);
  return value as SandboxPolicy;
}

const program = new Command();

function parseProvider(value: string): string {
  const provider = value.toLowerCase();
  if (!getSupportedProviders().includes(provider)) {
    throw new Error(
      `Unknown provider: ${value}. Choose from ${getSupportedProviders().join(", ")}`
    );
  }
  return provider;
}

program.name("vellum").description("Your personal AI assistant").version(version);

async function resolveChatModel(options: { provider: string; model?: string }, command: Command) {
  let effectiveProvider = options.provider;
  let effectiveModel = options.model;

  try {
    const wizard = new CoreOnboardingWizard();
    const loadResult = await wizard.loadState();
    if (loadResult.ok) {
      const userConfig = wizard.generateConfig();
      if (userConfig.provider && command.getOptionValueSource("provider") !== "cli") {
        effectiveProvider = userConfig.provider;
      }
      if (userConfig.model && !options.model && effectiveProvider === userConfig.provider) {
        effectiveModel = userConfig.model;
      }
    }
  } catch {
    // Use CLI defaults if config loading fails
  }

  effectiveModel ??= getDefaultModelId(effectiveProvider);
  if (!effectiveModel) {
    throw new Error(
      `No default model for ${effectiveProvider}. Select a provider and model explicitly.`
    );
  }
  const replacement = getModelReplacement(effectiveProvider, effectiveModel);
  if (replacement) {
    if (options.model)
      throw new Error(`${effectiveProvider}/${effectiveModel} has retired. Use ${replacement}.`);
    console.error(`[Vellum] ${effectiveModel} has retired; using ${replacement}.`);
    effectiveModel = replacement;
  }

  return { provider: effectiveProvider, model: effectiveModel };
}

program
  .command("update")
  .alias("upgrade")
  .description("Check for a new Vellum release and update the installed CLI")
  .option("--check", "Only report update availability")
  .option("--force", "Skip the installation confirmation")
  .action(async (options: { check?: boolean; force?: boolean }) => {
    const { executeUpdateCommand } = await import("./commands/update.js");
    const result = await executeUpdateCommand(version, options);
    process.exitCode = result.exitCode;
  });

// =============================================================================
// T037-T040: Chat Command with Mode Flags
// =============================================================================

const toolModeOption = () =>
  new Option("--tool-mode <mode>", "Tool calls: traditional or experimental Code Mode")
    .choices(["traditional", "code"])
    .default("traditional");

program
  .command("chat", { isDefault: true })
  .description("Start interactive chat session")
  .addOption(toolModeOption())
  .option("-m, --model <model>", "Model to use (defaults to the provider's current model)")
  .option("-p, --provider <provider>", "Provider to use", parseProvider, "anthropic")
  .option("-l, --language <locale>", "Language/locale to use (e.g., en, zh)")
  // T037: --mode flag
  .option(
    "--mode <mode>",
    `Workflow override (${CODING_MODES.join("|")}); defaults to orch`,
    parseMode,
    "orch"
  )
  // T038: --approval flag
  .option(
    "--approval <policy>",
    `Set approval policy (${APPROVAL_POLICIES.join("|")})`,
    parseApproval
  )
  // T039: --sandbox flag
  .option(
    "--sandbox <policy>",
    `Request an execution policy (only full-access is available)`,
    parseSandbox
  )
  // T040: --full-auto shortcut
  .option("--full-auto", "Use full-auto approval for the selected workflow", false)
  // Role selection (overrides mode default)
  .option(
    "-r, --role <role>",
    "Specialist role: coder, qa, security, analyst, orchestrator, architect, writer",
    undefined
  )
  // Theme selection
  .option("--theme <theme>", "UI theme (dark|parchment|dracula|etc.)")
  .option("--banner", "Show banner on startup", false)
  .action(async (options: ChatOptions, command: Command) => {
    // Headless run/delegate/resume own cancellation and await their final checkpoint.
    setupGlobalShutdownHandlers();
    // T040: Apply --full-auto shortcut
    const effectiveMode =
      command.getOptionValueSource("mode") !== "cli" && process.env.VELLUM_MODE
        ? parseMode(process.env.VELLUM_MODE)
        : options.mode;
    let effectiveApproval = options.approval ?? getSavedApprovalPolicy();

    if (options.fullAuto) {
      effectiveApproval = "full-auto";
    }

    // Initialize i18n before rendering (T019)
    initI18n({ cliLanguage: options.language });

    const { provider: effectiveProvider, model: effectiveModel } = await resolveChatModel(
      options,
      command
    );

    // Create AgentLoop with real LLM provider
    let agentLoop: AgentLoop | undefined;
    let initError: Error | undefined;
    let effectiveRole: string | undefined;
    try {
      // Initialize credential manager for secure credential resolution
      const { createCredentialManager } = await import("./commands/auth.js");
      const credentialManager = await createCredentialManager();

      // Initialize provider registry with credential manager
      const providerRegistry = new ProviderRegistry({
        credentialManager: credentialManager,
      });
      LLM.initialize(providerRegistry);

      // Get mode config for the selected coding mode
      const modeManager = createModeManager({
        initialMode: effectiveMode,
        requireSpecConfirmation: true,
      });
      const modeConfig = BUILTIN_CODING_MODES[effectiveMode];
      const permissionChecker = createDefaultPermissionChecker({
        trustManager: new TrustPresetManager({
          workspacePath: () => process.cwd(),
          isWorkspaceTrusted: (path) => PathTrustManager.getInstance().isTrusted(path),
          cliPreset: policyToTrustPreset(effectiveApproval ?? modeConfig.approvalPolicy),
        }),
      });

      // One owner builds startup and replacement services, including the shared
      // parent/child tool container and each project's prompt and LSP watchers.
      const workspaceRuntime = new WorkspaceRuntime({
        getMode: () => modeManager.getCurrentMode(),
        getRole: () => getRoleManager()?.currentRole ?? options.role,
        getPermissionChecker: () => permissionChecker,
      });
      setShutdownCleanup(() => workspaceRuntime.dispose());
      const workspace = await workspaceRuntime.prepare(process.cwd(), { allowLspFailure: true });
      await workspace.commit();
      effectiveRole = workspace.effectiveRole;

      // Create AgentLoop with PromptBuilder and unified tool container
      agentLoop = new AgentLoop({
        parallelToolExecution: "reads",
        sessionId: createId(),
        mode: modeConfig,
        toolMode: options.toolMode,
        modeManager,
        providerType: effectiveProvider,
        model: effectiveModel,
        cwd: process.cwd(),
        projectRoot: workspace.projectRoot,
        interactive: true,
        permissionChecker,
        orchestrator: workspace.orchestrator,
        promptBuilder: workspace.promptBuilder,
        prepareWorkspace: (cwd) => workspaceRuntime.prepare(cwd),
        // Dynamic thinking config getter for runtime /think toggling
        getThinkingConfig: getEffectiveThinkingConfig,
        // T045: Wire unified tool container
        tools: workspace.tools,
        includeMcpTools: true,
        toolExecutor: workspace.toolExecutor,
        // Enable AGENTS.md and Skills integration for project context
        enableAgentsIntegration: true,
        enableSkillsIntegration: true,
        contextManagement: { enabled: true },
      });
    } catch (error) {
      initError = error instanceof Error ? error : new Error(String(error));
      console.error("[CLI] Failed to initialize agent:", initError.message);
      // Continue without agentLoop - App will show error banner and fall back to echo mode
    }

    const isVSCodeTerminal =
      process.env.TERM_PROGRAM === "vscode" ||
      process.env.VSCODE_INJECTION === "1" ||
      Boolean(process.env.VSCODE_GIT_IPC_HANDLE);
    const isScreenReaderActive = Boolean(
      process.env.ACCESSIBILITY === "true" || process.env.SCREEN_READER === "true"
    );
    // T-VIRTUAL-SCROLL: Enable debug mode for static output testing
    // Set VELLUM_STATIC_OUTPUT=1 to enable non-replacing output (each update renders separately)
    const isStaticOutputMode = Boolean(process.env.VELLUM_STATIC_OUTPUT === "1");

    // T-VIRTUAL-SCROLL: Get working stdio proxies for Ink
    // Always use proxied stdio to ensure proper write handling in VS Code terminal
    const { stdout: inkStdoutProxy, stderr: inkStderr } = createWorkingStdio();

    // Synchronized Output (DEC 2026): Only enable on Windows + VS Code terminal
    // by reusing the existing detection in createCompatStdout().
    const compatStdout = createCompatStdout();
    const useBufferedStdout = compatStdout instanceof BufferedStdout;

    // Set active stdout for modules that need to write outside Ink
    if (useBufferedStdout) {
      setActiveStdout(compatStdout);
    }

    // Preserve existing behavior everywhere else (proxy stdout).
    const inkStdout: NodeJS.WriteStream = useBufferedStdout ? compatStdout : inkStdoutProxy;

    if (useBufferedStdout) {
      // Compose with existing shutdown cleanup so we don't lose agent cleanup.
      const previousCleanup = getShutdownCleanup();
      setShutdownCleanup(async () => {
        await previousCleanup?.();
        (compatStdout as BufferedStdout).dispose();
      });
    }

    // Build Ink render options
    // Key changes from Gemini CLI analysis:
    // - Always use stdio proxy (prevents write interception issues)
    // - patchConsole: false (prevent Ink from hijacking console)
    // - exitOnCtrlC: false (let app handle Ctrl+C for proper cleanup)
    // - incrementalRendering linked to alternateBuffer state
    // - Removed maxFps: 20 (let Ink manage frame rate naturally)
    const userAltBufferSetting = getAlternateBufferSetting();
    const defaultAltBuffer = getDefaultAlternateBufferEnabled();
    const resolvedAltBuffer = userAltBufferSetting ?? defaultAltBuffer;
    const isConpty = isConptyTerminal();
    const allowAlternateBuffer = !isConpty || userAltBufferSetting === true;
    const useAlternateBuffer =
      !isScreenReaderActive && !isStaticOutputMode && resolvedAltBuffer && allowAlternateBuffer;
    const incrementalRendering = !isStaticOutputMode;
    const inkRenderOptions = isVSCodeTerminal
      ? {
          stdout: inkStdout,
          stderr: inkStderr,
          stdin: process.stdin,
          patchConsole: useAlternateBuffer,
          exitOnCtrlC: false,
          alternateBuffer: useAlternateBuffer,
          incrementalRendering,
          debug: isStaticOutputMode,
        }
      : {
          stdout: inkStdout,
          stderr: inkStderr,
          stdin: process.stdin,
          patchConsole: useAlternateBuffer,
          exitOnCtrlC: false,
          alternateBuffer: useAlternateBuffer,
          incrementalRendering,
          debug: isStaticOutputMode,
        };

    // Initialize Kitty keyboard detection BEFORE Ink takes over stdin
    // This prevents terminal DA1 responses from appearing in the input field
    await initializeKittyDetection();

    render(
      <App
        model={effectiveModel}
        provider={effectiveProvider}
        mode={effectiveMode}
        approval={effectiveApproval}
        sandbox={options.sandbox}
        theme={options.theme as import("./tui/theme/index.js").ThemeName}
        banner={options.banner}
        agentLoop={agentLoop}
        effectiveRole={effectiveRole}
        initError={initError}
      />,
      inkRenderOptions
    );
  });

program
  .command("run [prompt]")
  .description("Run one prompt with optional piped input")
  .addOption(toolModeOption())
  .option("-m, --model <model>", "Model to use (defaults to the provider's current model)")
  .option("-p, --provider <provider>", "Provider to use", parseProvider, "anthropic")
  .option(
    "--approval <policy>",
    `Set approval policy (${APPROVAL_POLICIES.join("|")})`,
    parseApproval
  )
  .option(
    "--allow-mcp-tool <server/tool>",
    "Approve this exact MCP tool for the run (repeatable)",
    (value: string, grants: string[]) => [...grants, value],
    []
  )
  .option("--full-auto", "Use the full-auto approval preset")
  .option(
    "--sandbox <policy>",
    "Request an execution policy (only full-access is available)",
    parseSandbox
  )
  .addOption(
    new Option("--output-format <format>", "Headless response format").choices([
      "text",
      "json",
      "stream-json",
    ])
  )
  .addOption(new Option("--json", "Write a single JSON result to stdout").conflicts("outputFormat"))
  .action(async (prompt: string | undefined, options, command: Command) => {
    const resolved = await resolveChatModel(options, command);
    await handleRun(prompt ?? "", {
      ...options,
      ...resolved,
      approval: options.fullAuto ? "full-auto" : options.approval,
      input: process.stdin.isTTY ? undefined : process.stdin,
    });
  });

program
  .command("config")
  .description("Manage configuration")
  .action(() => {
    console.log(
      "Use /config inside Vellum to inspect or edit configuration.\nManage API keys with: vellum credentials add <provider>\nOr use /auth set <provider> in an interactive session."
    );
  });

// =============================================================================
// Credentials Command (T022)
// =============================================================================

const credentialsCmd = program
  .command("credentials")
  .description("Manage API credentials for LLM providers");

credentialsCmd
  .command("list", { isDefault: true })
  .description("List all stored credentials (masked values)")
  .action(() => {
    renderCredentialsList();
  });

credentialsCmd
  .command("add <provider>")
  .description("Add or update credential for a provider")
  .action((provider: string) => {
    renderCredentialsAdd(provider);
  });

credentialsCmd
  .command("remove <provider>")
  .alias("rm")
  .description("Remove credential for a provider")
  .action((provider: string) => {
    renderCredentialsRemove(provider);
  });

// =============================================================================
// Init Command (T039-T041)
// =============================================================================

program
  .command("init")
  .alias("w")
  .description("Initialize AGENTS.md for your project")
  .option("-f, --force", "Overwrite existing AGENTS.md without prompting")
  .option("-m, --minimal", "Skip wizard prompts, use defaults")
  .action(async (options) => {
    const result = await executeInit({
      force: options.force,
      minimal: options.minimal,
      nonInteractive: false,
    });
    process.exit(result.exitCode);
  });

// =============================================================================
// Agents Command Group (T042-T046)
// =============================================================================

const agentsCmd = program.command("agents").description("Manage AGENTS.md configuration");

agentsCmd
  .command("show", { isDefault: true })
  .description("Display merged AGENTS.md configuration")
  .option("-j, --json", "Output as JSON")
  .option("-v, --verbose", "Show all details including sources")
  .option("-s, --scope <path>", "Show config for specific file/directory")
  .action(async (options) => {
    const result = await handleAgentsShow({
      json: options.json,
      verbose: options.verbose,
      scope: options.scope,
    });
    console.log(getResultMessage(result));
    process.exit(result.kind === "success" ? 0 : 1);
  });

agentsCmd
  .command("validate [file]")
  .description("Validate AGENTS.md syntax and structure")
  .option("-v, --verbose", "Show verbose output")
  .option("-j, --json", "Output as JSON")
  .action(async (file, options) => {
    const result = await handleAgentsValidate({
      file,
      verbose: options.verbose,
      json: options.json,
    });
    console.log(getResultMessage(result));
    process.exit(result.kind === "success" ? 0 : 1);
  });

agentsCmd
  .command("generate")
  .description("Generate AGENTS.md based on detected project stack")
  .option("-o, --output <path>", "Output file path (default: ./AGENTS.md)")
  .option("-m, --merge", "Merge with existing file")
  .option("--dry-run", "Preview generated content without writing")
  .action(async (options) => {
    const result = await handleAgentsGenerate({
      output: options.output,
      merge: options.merge,
      dryRun: options.dryRun,
    });
    console.log(getResultMessage(result));
    process.exit(result.kind === "success" ? 0 : 1);
  });

// =============================================================================
// Skill Command Group (T033-T037)
// =============================================================================

const skillCmd = program.command("skill").description("Manage skills for AI context");

skillCmd
  .command("list", { isDefault: true })
  .description("List all available skills")
  .option("-s, --source <source>", "Filter by source (workspace, user, global, builtin)")
  .option("-j, --json", "Output as JSON")
  .option("-v, --verbose", "Show full descriptions and triggers")
  .action(async (options) => {
    const result = await handleSkillList({
      source: options.source,
      json: options.json,
      verbose: options.verbose,
    });
    console.log(getResultMessage(result));
    process.exit(result.kind === "success" ? 0 : 1);
  });

skillCmd
  .command("show <name>")
  .description("Show details of a specific skill")
  .option("-c, --content", "Show full SKILL.md content")
  .option("-j, --json", "Output as JSON")
  .action(async (name, options) => {
    const result = await handleSkillShow(name, {
      content: options.content,
      json: options.json,
    });
    console.log(getResultMessage(result));
    process.exit(result.kind === "success" ? 0 : 1);
  });

skillCmd
  .command("create <name>")
  .description("Create a new skill from template")
  .option("-l, --location <location>", "Location: workspace, user, or global")
  .option("-f, --force", "Overwrite if skill already exists")
  .option("-n, --non-interactive", "Non-interactive mode (use defaults)")
  .action(async (name, options) => {
    const result = await handleSkillCreate(name, {
      location: options.location,
      force: options.force,
      nonInteractive: options.nonInteractive,
    });
    process.exit(result.exitCode);
  });

skillCmd
  .command("validate")
  .description("Validate skill(s)")
  .option("-s, --skill <name>", "Validate single skill by name")
  .option("--strict", "Treat warnings as errors")
  .option("-j, --json", "Output as JSON")
  .action(async (options) => {
    const result = await handleSkillValidate({
      skill: options.skill,
      strict: options.strict,
      json: options.json,
    });
    console.log(getResultMessage(result));
    process.exit(result.kind === "success" ? 0 : 1);
  });

// =============================================================================
// Agent Commands (T044 - Multi-Agent Orchestration)
// =============================================================================

registerDelegateCommand(program);
registerResumeCommand(program);

// =============================================================================
// LSP Command (Phase 30)
// =============================================================================

program.addCommand(createLspCommand());

// =============================================================================
// Eval Command (Agent Evaluation Framework)
// =============================================================================

import { createEvalCommand } from "./commands/eval.js";

program.addCommand(createEvalCommand());

program.parse();
