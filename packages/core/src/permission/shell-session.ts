/** The shell rule and exact process operation requested by the background-session tool. */
export function shellSessionPermission(input: Record<string, unknown>) {
  const { action, processId, data } = input;
  if (action === "list")
    return {
      command: "shell_session list",
      scope: { action, processId: undefined },
      readOnly: true,
    };
  if (typeof processId !== "string" || !processId) return undefined;
  if (action === "write" && typeof data === "string")
    return { command: data, scope: { action, processId }, readOnly: false };
  if (action === "poll" || action === "stop")
    return {
      command: `shell_session ${action} ${processId}`,
      scope: { action, processId },
      readOnly: action === "poll",
    };
  return undefined;
}
