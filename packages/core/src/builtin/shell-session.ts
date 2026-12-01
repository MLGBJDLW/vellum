import { z } from "zod";
import { shellSessionPermission } from "../permission/shell-session.js";
import { defineTool, fail, ok } from "../types/index.js";
import { manageShellSession } from "./utils/background-shell.js";
import { getSandboxOptions } from "./utils/shell-helpers.js";

export const shellSessionTool = defineTool({
  name: "shell_session",
  description:
    "List, poll recent stdout and stderr, write stdin, or stop background shell processes belonging to the current session.",
  kind: "shell",
  category: "execution",
  parameters: z.object({
    action: z.enum(["list", "poll", "write", "stop"]),
    processId: z.string().uuid().optional(),
    data: z
      .string()
      .max(65536)
      .optional()
      .describe("Exact stdin text for write. Include a newline to submit a line."),
  }),
  async execute(input, ctx) {
    if (ctx.abortSignal.aborted) return fail("Operation was cancelled");
    if (getSandboxOptions(ctx)?.enabled)
      return fail("Background shell access unavailable in this sandbox");
    const permission = shellSessionPermission(input);
    if (!permission) return fail("A process ID and valid action input are required");
    if (!(await ctx.checkPermission("shell", permission.command, permission.scope)))
      return fail("Permission denied for shell session");
    try {
      return ok(await manageShellSession(ctx.sessionId, input.action, input.processId, input.data));
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  },
  shouldConfirm: () => true,
});
