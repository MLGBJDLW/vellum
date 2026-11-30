import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { PathTrustManager } from "@vellum/core";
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
