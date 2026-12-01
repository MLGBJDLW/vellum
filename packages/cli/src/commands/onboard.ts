/**
 * Onboard Command (Phase 38)
 *
 * CLI command to run or restart the onboarding wizard.
 * Can be invoked as `vellum onboard` or `/onboard` slash command.
 *
 * @module cli/commands/onboard
 */

import { EXIT_CODES } from "./exit-codes.js";
import type { CommandContext, CommandResult, SlashCommand } from "./types.js";

// =============================================================================
// Types
// =============================================================================

/**
 * Onboard command options
 */
export interface OnboardOptions {
  /** Force restart even if already completed */
  force?: boolean;
  /** Skip to specific step */
  step?: string;
  /** Non-interactive mode */
  nonInteractive?: boolean;
}

/**
 * Onboard command result
 */
export interface OnboardResult {
  /** Whether onboarding completed successfully */
  success: boolean;
  /** Selected provider */
  provider?: string;
  /** Selected mode */
  mode?: string;
  /** Whether credentials were configured */
  credentialsConfigured: boolean;
  /** Error message if failed */
  error?: string;
  /** Exit code */
  exitCode: number;
}

// =============================================================================
// Slash Command Definition
// =============================================================================

/**
 * Onboard slash command definition
 */
export const onboardCommand: SlashCommand = {
  name: "onboard",
  aliases: ["setup", "wizard"],
  description: "Run the onboarding wizard to configure Vellum",
  category: "session",
  kind: "builtin",
  examples: ["/onboard - Open provider and credential setup"],
  execute: async (context: CommandContext): Promise<CommandResult> => {
    context.emit("onboarding:open");
    return { kind: "success" };
  },
};

// =============================================================================
// CLI Entry Point
// =============================================================================

/**
 * Run onboard command from CLI (non-TUI mode)
 */
export async function runOnboardCommand(options: OnboardOptions = {}): Promise<OnboardResult> {
  const { OnboardingWizard, shouldRunOnboarding } = await import("@vellum/core");

  // Check if needed
  if (!options.force && !(await shouldRunOnboarding())) {
    return {
      success: true,
      credentialsConfigured: true,
      exitCode: EXIT_CODES.SUCCESS,
    };
  }

  // For non-interactive, just report status
  if (options.nonInteractive) {
    const isFirstRun = OnboardingWizard.isFirstRun();
    return {
      success: false,
      credentialsConfigured: false,
      error: isFirstRun
        ? "First run detected. Please run '/onboard' inside Vellum."
        : "Onboarding incomplete. Please run '/onboard' inside Vellum.",
      exitCode: EXIT_CODES.ERROR,
    };
  }

  // Interactive mode handled by TUI
  const wizard = new OnboardingWizard({ force: options.force });
  await wizard.loadState();

  // Return wizard for TUI to handle
  return {
    success: false,
    credentialsConfigured: false,
    error: "Interactive mode required",
    exitCode: EXIT_CODES.SUCCESS,
  };
}

export default onboardCommand;
