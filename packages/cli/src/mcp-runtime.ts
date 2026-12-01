import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { PathTrustManager, type PermissionAskHandler } from "@vellum/core";
import { McpHub, type McpHubOptions } from "@vellum/mcp";
import { version } from "./version.js";

/** Both CLI entry points read and watch the same MCP settings for a trusted workspace. */
export function createCliMcpHub(
  cwd: string,
  options: Pick<McpHubOptions, "toolRegistry" | "toolExecutor" | "credentialManager" | "signal">,
  projectConfigPath = join(cwd, ".vellum", "mcp.json"),
  clientVersion = version
): McpHub {
  const isWorkspaceActive = () =>
    process.cwd() === cwd && PathTrustManager.getInstance().isTrusted(cwd);
  const trusted = isWorkspaceActive();
  const settingsDirectory = join(homedir(), ".vellum");
  const getSettingsDirectoryPath = async () => {
    await mkdir(settingsDirectory, { recursive: true });
    return settingsDirectory;
  };
  return new McpHub({
    ...options,
    clientVersion,
    getSettingsDirectoryPath,
    getMcpServersPath: async () => join(await getSettingsDirectoryPath(), "mcp.json"),
    projectConfigPath: trusted
      ? async () => (isWorkspaceActive() ? projectConfigPath : undefined)
      : undefined,
    canConnect: (config) =>
      !options.signal?.aborted &&
      process.cwd() === cwd &&
      (trusted ? isWorkspaceActive() : config.type !== undefined && config.type !== "stdio"),
  });
}
/** Keep a remembered MCP approval bound to the live connection, tool and chat. */
export function createInteractiveAskHandler(
  ask: PermissionAskHandler,
  hub: McpHub | null,
  grants: () => WeakMap<object, Set<string>>
): PermissionAskHandler {
  return async (info, context) => {
    const name = info.metadata?.toolName;
    if (info.type !== "mcp" || typeof name !== "string") return ask(info, context);
    const [uid, toolName] = name.slice(4).split("/");
    const server = hub?.getServers().find((candidate) => candidate.uid === uid);
    const connection = server && hub?.getConnection(server.name);
    const tool = server?.tools?.find((candidate) => candidate.name === toolName);
    if (!connection || !tool || server?.statusInfo.status !== "connected" || context.signal.aborted)
      return "reject";
    const cache = grants();
    const key = JSON.stringify([info.sessionId, name]);
    if (tool.autoApprove || cache.get(connection)?.has(key)) return "once";
    const response = await ask(info, context);
    if (
      context.signal.aborted ||
      cache !== grants() ||
      hub?.getConnection(server.name) !== connection ||
      !server.tools?.includes(tool)
    )
      return "reject";
    if (response !== "always") return response;
    const allowed = cache.get(connection) ?? new Set<string>();
    allowed.add(key);
    cache.set(connection, allowed);
    return "once";
  };
}
