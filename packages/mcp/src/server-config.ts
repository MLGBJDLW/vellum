import type { McpServer, McpServerConfig } from "./types.js";

const configs = new WeakMap<McpServer, McpServerConfig>();

export function setServerConfig(server: McpServer, config: McpServerConfig): void {
  configs.set(server, config);
  const { type, disabled, timeout, trust, autoApprove } = config;
  server.config = JSON.stringify({ type, disabled, timeout, trust, autoApprove });
}

export function getServerConfig(server: McpServer): McpServerConfig {
  return configs.get(server) ?? (JSON.parse(server.config) as McpServerConfig);
}
