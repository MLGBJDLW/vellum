/**
 * Sandbox Commands
 * @module cli/commands/sandbox
 */

import { platform } from "node:os";
import { detectSandboxBackend, SANDBOX_UNAVAILABLE, type SandboxBackend } from "@vellum/sandbox";
import type { CommandContext, CommandResult, SlashCommand } from "../types.js";
import { error, success } from "../types.js";

export type SandboxSubcommand = "enable" | "disable" | "status";

export interface SandboxStatusJson {
  enabled: boolean;
  backend: SandboxBackend;
  platform: NodeJS.Platform;
  platformSupported: boolean;
}

export interface StatusOptions {
  json?: boolean;
}

export type EnableableBackend = "subprocess" | "platform" | "container";

export interface EnableOptions {
  backend?: EnableableBackend;
  force?: boolean;
}

export interface EnableResult {
  success: boolean;
  message?: string;
  backend?: EnableableBackend;
}

// =============================================================================
// Subcommand Handlers
// =============================================================================

/**
 * Handle /sandbox status
 */
async function handleStatus(options?: StatusOptions): Promise<CommandResult> {
  const status = await executeSandboxStatus();
  if (options?.json) return success(JSON.stringify(status, null, 2));
  return success(
    `OS sandbox: unavailable on ${status.platform}. Tools use your host account and the active approval policy.`
  );
}

/**
 * Handle /sandbox enable
 */
async function handleEnable(_options?: EnableOptions): Promise<CommandResult> {
  return error("OPERATION_NOT_ALLOWED", SANDBOX_UNAVAILABLE);
}

/**
 * Handle /sandbox disable
 */
async function handleDisable(): Promise<CommandResult> {
  return success("OS sandbox is disabled.");
}

// =============================================================================
// Command Definitions
// =============================================================================

/**
 * Sandbox command
 */
export const sandboxCommand: SlashCommand = {
  name: "sandbox",
  description: "Manage sandbox mode for secure command execution",
  kind: "builtin",
  category: "system",
  positionalArgs: [
    {
      name: "subcommand",
      type: "string",
      description: "Subcommand: status, enable, disable",
      required: false,
    },
  ],
  namedArgs: [
    {
      name: "json",
      type: "boolean",
      description: "Output as JSON (for status)",
      required: false,
    },
    {
      name: "force",
      type: "boolean",
      description: "Legacy flag; isolation always requires a supported backend",
      required: false,
    },
    {
      name: "backend",
      type: "string",
      description: "Sandbox backend to use",
      required: false,
    },
  ],
  subcommands: [
    { name: "status", description: "Show sandbox status" },
    { name: "enable", description: "Enable sandbox mode" },
    { name: "disable", description: "Disable sandbox mode" },
  ],
  execute: async (ctx: CommandContext): Promise<CommandResult> => {
    const subcommand = (ctx.parsedArgs.positional[0] as string)?.toLowerCase() ?? "status";
    const json = ctx.parsedArgs.named?.json as boolean | undefined;
    const force = ctx.parsedArgs.named?.force as boolean | undefined;
    const backend = ctx.parsedArgs.named?.backend as EnableableBackend | undefined;

    switch (subcommand) {
      case "status":
        return handleStatus({ json });
      case "enable":
        return handleEnable({ backend, force });
      case "disable":
        return handleDisable();
      default:
        return error("INVALID_ARGUMENT", `Unknown subcommand: ${subcommand}`, [
          "/sandbox status",
          "/sandbox enable",
          "/sandbox disable",
        ]);
    }
  },
};

/**
 * Sandbox enable command (standalone)
 */
export const sandboxEnableCommand: SlashCommand = {
  name: "enable",
  description: "Enable sandbox mode",
  kind: "builtin",
  category: "system",
  execute: async (): Promise<CommandResult> => handleEnable(),
};

/**
 * Sandbox status command (standalone)
 */
export const sandboxStatusCommand: SlashCommand = {
  name: "status",
  description: "Show sandbox status",
  kind: "builtin",
  category: "system",
  execute: async (): Promise<CommandResult> => handleStatus(),
};

/**
 * Create sandbox command
 */
export function createSandboxCommand(): SlashCommand {
  return sandboxCommand;
}

/**
 * Handle sandbox enable (exported for testing)
 */
export async function handleSandboxEnable(options?: EnableOptions): Promise<CommandResult> {
  return handleEnable(options);
}

/**
 * Handle sandbox status (exported for testing)
 */
export async function handleSandboxStatus(options?: StatusOptions): Promise<CommandResult> {
  return handleStatus(options);
}

/**
 * Execute sandbox command
 */
export async function executeSandbox(
  subcommand: SandboxSubcommand,
  options?: EnableOptions | StatusOptions
): Promise<EnableResult | SandboxStatusJson> {
  switch (subcommand) {
    case "enable":
      return executeSandboxEnable(options as EnableOptions);
    case "status":
      return executeSandboxStatus(options as StatusOptions);
    case "disable":
      return { success: true, message: "Sandbox disabled" };
    default:
      return { success: false, message: `Unknown sandbox subcommand: ${subcommand}` };
  }
}

/**
 * Execute sandbox enable command
 */
export async function executeSandboxEnable(_options?: EnableOptions): Promise<EnableResult> {
  return { success: false, message: SANDBOX_UNAVAILABLE };
}

/**
 * Execute sandbox status command
 */
export async function executeSandboxStatus(_options?: StatusOptions): Promise<SandboxStatusJson> {
  return {
    enabled: false,
    backend: detectSandboxBackend(),
    platform: platform(),
    platformSupported: false,
  };
}

/**
 * Check if sandbox is enabled
 */
export function isSandboxEnabled(): boolean {
  return false;
}

/**
 * Get help text for sandbox commands
 */
export function getSandboxHelp(): string {
  return [
    "🔒 Sandbox Commands",
    "",
    "  /sandbox status   Show sandbox status and platform support",
    "  /sandbox enable   Enable sandbox mode for secure execution",
    "  /sandbox disable  Disable sandbox mode",
    "",
    "Options:",
    "  --json            Output status as JSON",
  ].join("\n");
}
