import { type CommandResult, error } from "./types.js";

const LIVE_COMMANDS = new Set([
  "think",
  "thinking",
  "help",
  "h",
  "?",
  "mouse",
  "status",
  "usage",
  "cost",
  "copy",
]);

export interface TaskSubmission {
  closing: boolean;
  finished: Promise<void>;
}

/** Running work keeps ownership of its session; only explicit live controls may execute. */
export async function executeTaskCommand(
  text: string,
  getTask: () => TaskSubmission | null,
  execute: () => Promise<CommandResult>
): Promise<CommandResult> {
  const command = text.trim().slice(1).split(/\s+/u)[0]?.toLowerCase() ?? "";
  if (LIVE_COMMANDS.has(command)) return execute();
  const task = getTask();
  // Stop/completion is visible before tools and the final checkpoint release
  // the session. Retain a command typed in that window and dispatch it once.
  if (task?.closing) await task.finished;
  if (getTask()) {
    return error(
      "INVALID_ARGUMENT",
      "Finish or stop the current task before running this command. Send a normal message to steer, use /think for reasoning controls, or press Esc to stop."
    );
  }
  return execute();
}
