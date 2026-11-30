import type { AgentLoop } from "@vellum/core";
import { error, type SlashCommand, success } from "./types.js";

export function createToolModeCommand(activeLoop: () => AgentLoop | undefined): SlashCommand {
  return {
    name: "tool-mode",
    description: "Choose traditional tool calls or experimental Code Mode",
    kind: "builtin",
    category: "config",
    positionalArgs: [
      { name: "mode", type: "string", description: "traditional or code", required: false },
    ],
    subcommands: [
      { name: "traditional", description: "Call individual tools directly (default)" },
      { name: "code", description: "Compose tools in an experimental restricted JavaScript cell" },
    ],
    execute: async (ctx) => {
      const mode = ctx.parsedArgs.positional[0];
      const loop = activeLoop();
      if (!loop)
        return error("COMMAND_DISABLED", "Start an agent session to choose its tool mode.");
      if (mode === undefined)
        return success(
          `Current tool mode: ${loop.getConfig().toolMode === "code" ? "code (experimental)" : "traditional"}. Use /tool-mode traditional or /tool-mode code.`
        );
      if (mode !== "traditional" && mode !== "code")
        return error("INVALID_ARGUMENT", "Choose traditional or code (experimental).");
      try {
        loop.updateRuntimeConfig({ toolMode: mode });
        return success(
          mode === "code"
            ? "Experimental Code Mode is enabled for this chat. Each nested tool uses its usual permissions. Switch back with /tool-mode traditional."
            : "Traditional tool calls are enabled for this chat."
        );
      } catch (err) {
        return error("OPERATION_NOT_ALLOWED", err instanceof Error ? err.message : String(err));
      }
    },
  };
}
