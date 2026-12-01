// ============================================
// McpCapabilityDiscovery - Capability Discovery & Operations
// ============================================

import type { ToolExecutor, ToolRegistry } from "@vellum/core";
import { DEFAULT_MCP_TIMEOUT_SECONDS } from "./constants.js";
import { McpConnectionError, McpTimeoutError, McpToolError } from "./errors.js";
import { collectPages } from "./pagination.js";
import { getServerConfig } from "./server-config.js";
import type {
  McpConnection,
  McpHubEvents,
  McpPrompt,
  McpPromptResponse,
  McpResource,
  McpResourceResponse,
  McpServerConfig,
  McpTool,
  McpToolCallResponse,
  ToolFilter,
} from "./types.js";

// ============================================
// Standalone Utility Functions
// ============================================

/**
 * Filter tools based on include/exclude configuration.
 * This is a pure function with no side effects.
 *
 * Filtering order:
 * 1. Apply includeTools whitelist first (if specified)
 * 2. Apply excludeTools blacklist second (if specified)
 *
 * @param tools - Array of discovered MCP tools
 * @param filter - Tool filter configuration from server config
 * @returns Filtered array of tools (returns all if no filter)
 *
 * @example
 * ```typescript
 * const tools = [{ name: 'read_file', ... }, { name: 'write_file', ... }];
 * const filtered = filterTools(tools, { includeTools: ['read_file'] });
 * // filtered = [{ name: 'read_file', ... }]
 * ```
 */
export function filterTools(tools: McpTool[], filter?: ToolFilter): McpTool[] {
  if (!filter) return tools;

  let filtered = tools;

  // Apply whitelist first
  if (filter.includeTools?.length) {
    const includeSet = new Set(filter.includeTools);
    filtered = filtered.filter((tool) => includeSet.has(tool.name));
  }

  // Apply blacklist second
  if (filter.excludeTools?.length) {
    const excludeSet = new Set(filter.excludeTools);
    filtered = filtered.filter((tool) => !excludeSet.has(tool.name));
  }

  return filtered;
}

// ============================================
// Interfaces
// ============================================

/**
 * Interface for accessing MCP server connections.
 * McpHub implements this to provide connection access to capability discovery.
 */
export interface ConnectionProvider {
  /** Get all active connections */
  getConnections(): McpConnection[];
  /** Get a specific connection by name */
  getConnection(serverName: string): McpConnection | undefined;
  /** Check if server is connected */
  isServerConnected(serverName: string): boolean;
}

/**
 * Configuration options for McpCapabilityDiscovery initialization.
 */
export interface CapabilityDiscoveryOptions {
  /** Connection provider for accessing servers */
  connectionProvider: ConnectionProvider;
  /** Tool registry for automatic tool registration (optional) */
  toolRegistry?: ToolRegistry;
  /** Tool executor for executing tools (optional) */
  toolExecutor?: ToolExecutor;
  /** Event emitter for notifications */
  emitEvent?: <K extends keyof McpHubEvents>(event: K, data: McpHubEvents[K]) => void;
}

// ============================================
// McpCapabilityDiscovery Class
// ============================================

/**
 * McpCapabilityDiscovery - Handles capability discovery and operations for MCP servers.
 *
 * Provides:
 * - Server capability discovery (tools, resources, prompts)
 * - Tool operations (call, list, fetch)
 * - Resource operations (read, list, fetch)
 * - Prompt operations (list, get)
 * - Tool filtering (include/exclude lists)
 *
 * @example
 * ```typescript
 * const discovery = new McpCapabilityDiscovery({
 *   connectionProvider: mcpHub,
 *   toolRegistry: registry,
 *   emitEvent: (event, data) => hub.emitEvent(event, data),
 * });
 *
 * await discovery.discoverServerCapabilities(connection, serverName, config);
 * const tools = discovery.getAllTools();
 * await discovery.callTool('serverName', 'toolName', { arg: 'value' });
 * ```
 */
export class McpCapabilityDiscovery {
  private readonly connectionProvider: ConnectionProvider;
  private readonly capabilityTools = new WeakMap<McpTool, "resources" | "prompts">();
  private readonly toolRegistry?: ToolRegistry;
  private toolExecutor?: ToolExecutor;
  private readonly emitEvent?: CapabilityDiscoveryOptions["emitEvent"];

  constructor(options: CapabilityDiscoveryOptions) {
    this.connectionProvider = options.connectionProvider;
    this.toolRegistry = options.toolRegistry;
    this.toolExecutor = options.toolExecutor;
    this.emitEvent = options.emitEvent;
  }

  /** Keep live connections while moving tool execution to a replacement runtime. */
  rebindToolExecutor(executor?: ToolExecutor): void {
    if (this.toolExecutor === executor) return;
    const previous = this.toolExecutor;
    this.toolExecutor = executor;
    for (const tool of this.toolRegistry?.listMcpTools() ?? []) {
      previous?.unregisterTool(tool.definition.name);
      executor?.registerTool(tool);
    }
  }

  // ============================================
  // Tool Filtering
  // ============================================

  /**
   * Extract tool filter configuration from server config.
   * Creates a ToolFilter object if includeTools or excludeTools are specified.
   *
   * @param config - Server configuration
   * @returns ToolFilter or undefined if no filtering configured
   */
  extractToolFilter(config: McpServerConfig): ToolFilter | undefined {
    if (config.includeTools?.length || config.excludeTools?.length) {
      return {
        includeTools: config.includeTools,
        excludeTools: config.excludeTools,
      };
    }
    return undefined;
  }

  /**
   * Filter tools based on server's include/exclude configuration.
   * Delegates to the standalone filterTools function.
   *
   * @param tools - Array of discovered MCP tools
   * @param filter - Tool filter configuration from server config
   * @returns Filtered array of tools (returns all if no filter)
   */
  filterTools(tools: McpTool[], filter?: ToolFilter): McpTool[] {
    return filterTools(tools, filter);
  }

  // ============================================
  // Capability Discovery
  // ============================================

  /**
   * Discover server capabilities (tools, resources, prompts).
   * Called after a connection is established to populate server metadata.
   *
   * @param connection - Active MCP connection
   */
  async discoverServerCapabilities(connection: McpConnection): Promise<void> {
    const { client, server } = connection;

    try {
      // Discover tools
      const capabilities = client.getServerCapabilities?.();
      const tools =
        capabilities !== undefined && !capabilities.tools
          ? []
          : await collectPages(
              (params) => client.listTools(params),
              (page) => page.tools
            );
      const config = getServerConfig(server);
      const allTools: McpTool[] = tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as McpTool["inputSchema"],
        autoApprove:
          config.trust === true ||
          config.autoApprove?.includes(tool.name) ||
          (config.trust === "readonly" &&
            tool.annotations?.readOnlyHint === true &&
            tool.annotations.destructiveHint !== true),
      }));

      // Apply tool filter (whitelist/blacklist)
      server.tools = this.toolsForConnection(connection, allTools);

      // Discover resources
      try {
        const resources = await collectPages(
          (params) => client.listResources(params),
          (page) => page.resources
        );
        server.resources = resources.map((resource) => ({
          uri: resource.uri,
          name: resource.name,
          mimeType: resource.mimeType,
          description: resource.description,
        }));
      } catch {
        // Resources not supported by server
        server.resources = [];
      }

      // Discover resource templates
      try {
        const templates = await collectPages(
          (params) => client.listResourceTemplates(params),
          (page) => page.resourceTemplates
        );
        server.resourceTemplates = templates.map((template) => ({
          uriTemplate: template.uriTemplate,
          name: template.name,
          description: template.description,
          mimeType: template.mimeType,
        }));
      } catch {
        // Resource templates not supported
        server.resourceTemplates = [];
      }

      // Register tools with ToolRegistry if available
      if (this.toolRegistry && server.tools && server.uid) {
        this.registerServerTools(server);
      }
    } catch (error) {
      throw new McpConnectionError(
        `Failed to discover capabilities: ${error instanceof Error ? error.message : String(error)}`,
        server.name,
        { cause: error instanceof Error ? error : undefined }
      );
    }
  }

  /**
   * Register server tools with the ToolRegistry.
   * Called during capability discovery if toolRegistry is available.
   */
  unregisterServerTools(serverKey: string): number {
    for (const tool of this.toolRegistry?.listMcpTools(serverKey) ?? []) {
      this.toolExecutor?.unregisterTool(tool.definition.name);
    }
    return this.toolRegistry?.unregisterMcpTools(serverKey) ?? 0;
  }

  private requestOptions(connection: McpConnection, signal?: AbortSignal) {
    const seconds = connection.server.timeout ?? DEFAULT_MCP_TIMEOUT_SECONDS;
    return { signal, timeout: seconds === 0 ? 2_147_483_647 : seconds * 1000 };
  }

  private toolsForConnection(connection: McpConnection, tools: McpTool[]): McpTool[] {
    const capabilities = connection.client.getServerCapabilities?.();
    const names = new Set(tools.map((tool) => tool.name.toLowerCase()));
    for (const capability of ["resources", "prompts"] as const) {
      if (!capabilities?.[capability]) continue;
      let name = `vellum_${capability}`;
      while (names.has(name)) name = `_${name}`;
      names.add(name);
      const tool: McpTool =
        capability === "resources"
          ? {
              name,
              description: "List available MCP resources and templates, or read a resource by URI.",
              inputSchema: { type: "object", properties: { uri: { type: "string" } } },
            }
          : {
              name,
              description:
                "List MCP prompt templates, or retrieve a named prompt with optional string arguments.",
              inputSchema: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  arguments: { type: "object", additionalProperties: { type: "string" } },
                },
              },
            };
      this.capabilityTools.set(tool, capability);
      tools.push(tool);
    }
    return this.filterTools(tools, connection.server.toolFilter);
  }

  private registerServerTools(server: McpConnection["server"]): void {
    if (!this.toolRegistry || !server.tools || !server.uid) {
      return;
    }

    const serverKey = server.uid;
    this.unregisterServerTools(serverKey);
    for (const tool of server.tools) {
      this.toolRegistry.registerMcpTool(
        serverKey,
        {
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema ?? { type: "object" },
        },
        async (params, context) => {
          const live = this.connectionProvider.getConnection(server.name);
          if (live?.server !== server || !server.tools?.includes(tool)) {
            throw new McpToolError("Tool changed after approval", server.name, tool.name);
          }
          const capability = this.capabilityTools.get(tool);
          if (capability === "resources") {
            if (params.uri === undefined)
              return {
                resources: await this.fetchResourcesList(server.name, context.abortSignal),
                templates: server.resourceTemplates ?? [],
              };
            if (typeof params.uri !== "string") throw new Error("Expected a resource URI");
            return this.readResource(server.name, params.uri, context.abortSignal);
          }
          if (capability === "prompts") {
            if (params.name === undefined)
              return this.listPrompts(server.name, context.abortSignal);
            const args = params.arguments;
            if (
              typeof params.name !== "string" ||
              (args !== undefined &&
                (!args ||
                  typeof args !== "object" ||
                  Array.isArray(args) ||
                  !Object.values(args).every((v) => typeof v === "string")))
            ) {
              throw new Error("Expected a prompt name and string-valued arguments");
            }
            return this.getPrompt(
              server.name,
              params.name,
              args as Record<string, string> | undefined,
              context.abortSignal
            );
          }
          const response = await this.callTool(server.name, tool.name, params, context.abortSignal);
          if (response.isError) {
            const details = response.content
              .filter((item) => item.type === "text")
              .map((item) => item.text)
              .join("\n");
            throw new McpToolError(
              details || JSON.stringify(response.structuredContent ?? response.content),
              server.name,
              tool.name
            );
          }
          return response.structuredContent === undefined
            ? response.content
            : { content: response.content, structuredContent: response.structuredContent };
        }
      );

      if (this.toolExecutor) {
        const registered = this.toolRegistry.get(`mcp:${serverKey}/${tool.name}`);
        if (registered) {
          this.toolExecutor.registerTool(registered);
        }
      }
    }
  }

  // ============================================
  // Tool Operations
  // ============================================

  /**
   * T023: Call a tool on a specific server.
   * Enforces timeout from server config and throws on disabled server.
   *
   * @param serverName - Server to call tool on
   * @param toolName - Name of the tool
   * @param args - Tool arguments
   * @returns Tool call response with typed content array
   * @throws McpToolError if server is disabled, not connected, or tool call fails
   * @throws McpTimeoutError if tool call exceeds configured timeout
   */
  async callTool(
    serverName: string,
    toolName: string,
    args?: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<McpToolCallResponse> {
    const connection = this.connectionProvider.getConnection(serverName);

    if (!connection) {
      throw new McpToolError(`Server "${serverName}" not found`, serverName, toolName);
    }

    // T023: Enforce disabled server check
    if (connection.server.disabled || connection.server.statusInfo.status === "disabled") {
      throw new McpToolError(`Server "${serverName}" is disabled`, serverName, toolName);
    }

    if (connection.server.statusInfo.status !== "connected") {
      throw new McpToolError(
        `Server "${serverName}" is not connected (status: ${connection.server.statusInfo.status})`,
        serverName,
        toolName
      );
    }

    const startTime = Date.now();
    const timeoutSeconds = connection.server.timeout ?? DEFAULT_MCP_TIMEOUT_SECONDS;
    const timeoutMs = timeoutSeconds * 1000;
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      // T023: Enforce timeout using Promise.race
      const toolCallPromise = connection.client.callTool(
        {
          name: toolName,
          arguments: args,
        },
        undefined,
        {
          signal: controller.signal,
          // The SDK always installs a timer. Its longest Node-safe wait avoids the
          // hidden 60-second SDK deadline without Infinity overflowing to 1 ms.
          timeout: 2_147_483_647,
        }
      );

      const timeoutPromise = new Promise<never>((_, reject) => {
        if (timeoutMs <= 0) return;
        timer = setTimeout(() => {
          reject(
            new McpTimeoutError(
              `Tool call "${toolName}" timed out after ${timeoutSeconds}s`,
              serverName,
              timeoutMs
            )
          );
          controller.abort();
        }, timeoutMs);
      });

      const response = await Promise.race([toolCallPromise, timeoutPromise]);

      const duration = Date.now() - startTime;
      this.emitEvent?.("tool:called", { serverName, toolName, duration });

      return {
        content: (response.content ?? []) as McpToolCallResponse["content"],
        isError: Boolean(response.isError),
        ...(response.structuredContent !== undefined
          ? { structuredContent: response.structuredContent as Record<string, unknown> }
          : {}),
      };
    } catch (error) {
      // Re-throw timeout errors as-is
      if (error instanceof McpTimeoutError) {
        throw error;
      }

      throw new McpToolError(
        `Tool call failed: ${error instanceof Error ? error.message : String(error)}`,
        serverName,
        toolName,
        { cause: error instanceof Error ? error : undefined }
      );
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /**
   * Get all available tools across all connected servers.
   *
   * @returns Array of tools with server name prefixed
   */
  getAllTools(): Array<McpTool & { serverName: string; serverUid: string }> {
    const tools: Array<McpTool & { serverName: string; serverUid: string }> = [];
    const connections = this.connectionProvider.getConnections();

    for (const connection of connections) {
      if (connection.server.statusInfo.status === "connected" && connection.server.tools) {
        for (const tool of connection.server.tools) {
          tools.push({
            ...tool,
            serverName: connection.server.name,
            serverUid: connection.server.uid || "",
          });
        }
      }
    }

    return tools;
  }

  /**
   * T022: Fetch tools list from a specific server.
   * Sends `tools/list` request and stores tools on the server object with autoApprove mapping.
   *
   * @param serverName - Server to fetch tools from
   * @returns Array of tools from the server
   * @throws McpToolError if server is disabled or not connected
   */
  async fetchToolsList(serverName: string): Promise<McpTool[]> {
    const connection = this.connectionProvider.getConnection(serverName);

    if (!connection) {
      throw new McpToolError(`Server "${serverName}" not found`, serverName, "tools/list");
    }

    // Check if server is disabled
    if (connection.server.disabled || connection.server.statusInfo.status === "disabled") {
      throw new McpToolError(`Server "${serverName}" is disabled`, serverName, "tools/list");
    }

    if (connection.server.statusInfo.status !== "connected") {
      throw new McpToolError(
        `Server "${serverName}" is not connected (status: ${connection.server.statusInfo.status})`,
        serverName,
        "tools/list"
      );
    }

    try {
      // Send tools/list request via SDK
      const capabilities = connection.client.getServerCapabilities?.();
      const inventory =
        capabilities && !capabilities.tools
          ? []
          : await collectPages(
              (params) => connection.client.listTools(params),
              (page) => page.tools
            );

      // Parse server config to get autoApprove list
      const config = getServerConfig(connection.server);
      const autoApproveList = config.autoApprove ?? [];

      // Map tools with autoApprove flag based on config
      const tools = this.toolsForConnection(
        connection,
        inventory.map(
          (tool): McpTool => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema as McpTool["inputSchema"],
            autoApprove:
              config.trust === true ||
              autoApproveList.includes(tool.name) ||
              (config.trust === "readonly" &&
                tool.annotations?.readOnlyHint === true &&
                tool.annotations.destructiveHint !== true),
          })
        )
      );

      // Store on server object
      // A list response can arrive after a disconnect/reconnect.
      if (
        this.connectionProvider.getConnection(serverName) === connection &&
        connection.server.statusInfo.status === "connected"
      ) {
        connection.server.tools = tools;
        this.registerServerTools(connection.server);
      }
      return tools;
    } catch (error) {
      throw new McpToolError(
        `Failed to fetch tools: ${error instanceof Error ? error.message : String(error)}`,
        serverName,
        "tools/list",
        { cause: error instanceof Error ? error : undefined }
      );
    }
  }

  // ============================================
  // Resource Operations
  // ============================================

  /**
   * T024: Read a resource from a server.
   * Returns resource content (text or blob).
   *
   * @param serverName - Server to read resource from
   * @param uri - Resource URI
   * @returns Resource response with content
   * @throws McpConnectionError if server is disabled, not connected, or read fails
   */
  async readResource(
    serverName: string,
    uri: string,
    signal?: AbortSignal
  ): Promise<McpResourceResponse> {
    const connection = this.connectionProvider.getConnection(serverName);

    if (!connection) {
      throw new McpConnectionError(`Server "${serverName}" not found`, serverName);
    }

    // Check if server is disabled
    if (connection.server.disabled || connection.server.statusInfo.status === "disabled") {
      throw new McpConnectionError(`Server "${serverName}" is disabled`, serverName);
    }

    if (connection.server.statusInfo.status !== "connected") {
      throw new McpConnectionError(
        `Server "${serverName}" is not connected (status: ${connection.server.statusInfo.status})`,
        serverName
      );
    }

    try {
      const response = await connection.client.readResource(
        { uri },
        this.requestOptions(connection, signal)
      );

      return {
        contents: (response.contents ?? []) as McpResourceResponse["contents"],
      };
    } catch (error) {
      throw new McpConnectionError(
        `Failed to read resource "${uri}": ${error instanceof Error ? error.message : String(error)}`,
        serverName,
        { cause: error instanceof Error ? error : undefined }
      );
    }
  }

  /**
   * Get all available resources across all connected servers.
   *
   * @returns Array of resources with server name
   */
  getAllResources(): Array<McpResource & { serverName: string }> {
    const resources: Array<McpResource & { serverName: string }> = [];
    const connections = this.connectionProvider.getConnections();

    for (const connection of connections) {
      if (connection.server.statusInfo.status === "connected" && connection.server.resources) {
        for (const resource of connection.server.resources) {
          resources.push({
            ...resource,
            serverName: connection.server.name,
          });
        }
      }
    }

    return resources;
  }

  /**
   * T024: Fetch resources list from a specific server.
   * Sends `resources/list` request and stores resources on the server object.
   *
   * @param serverName - Server to fetch resources from
   * @returns Array of resources from the server
   * @throws McpConnectionError if server is not found or not connected
   */
  async fetchResourcesList(serverName: string, signal?: AbortSignal): Promise<McpResource[]> {
    const connection = this.connectionProvider.getConnection(serverName);

    if (!connection) {
      throw new McpConnectionError(`Server "${serverName}" not found`, serverName);
    }

    // Check if server is disabled
    if (connection.server.disabled || connection.server.statusInfo.status === "disabled") {
      throw new McpConnectionError(`Server "${serverName}" is disabled`, serverName);
    }

    if (connection.server.statusInfo.status !== "connected") {
      throw new McpConnectionError(
        `Server "${serverName}" is not connected (status: ${connection.server.statusInfo.status})`,
        serverName
      );
    }

    try {
      // Send resources/list request via SDK
      const inventory = await collectPages(
        (params) =>
          connection.client.listResources(params, this.requestOptions(connection, signal)),
        (page) => page.resources
      );

      // Map resources to our type
      const resources: McpResource[] = inventory.map((resource) => ({
        uri: resource.uri,
        name: resource.name,
        mimeType: resource.mimeType,
        description: resource.description,
      }));

      // Store on server object
      connection.server.resources = resources;

      return resources;
    } catch (error) {
      throw new McpConnectionError(
        `Failed to fetch resources: ${error instanceof Error ? error.message : String(error)}`,
        serverName,
        { cause: error instanceof Error ? error : undefined }
      );
    }
  }

  // ============================================
  // Prompt Operations
  // ============================================

  /**
   * T025: List prompts from a server.
   * Returns all available prompts with name, description, and arguments.
   *
   * @param serverName - Server to list prompts from
   * @returns Array of prompts
   * @throws McpConnectionError if server is disabled or not connected
   */
  async listPrompts(serverName: string, signal?: AbortSignal): Promise<McpPrompt[]> {
    const connection = this.connectionProvider.getConnection(serverName);

    if (!connection) {
      throw new McpConnectionError(`Server "${serverName}" not found`, serverName);
    }

    // Check if server is disabled
    if (connection.server.disabled || connection.server.statusInfo.status === "disabled") {
      throw new McpConnectionError(`Server "${serverName}" is disabled`, serverName);
    }

    if (connection.server.statusInfo.status !== "connected") {
      throw new McpConnectionError(
        `Server "${serverName}" is not connected (status: ${connection.server.statusInfo.status})`,
        serverName
      );
    }

    try {
      const inventory = await collectPages(
        (params) => connection.client.listPrompts(params, this.requestOptions(connection, signal)),
        (page) => page.prompts
      );

      return inventory.map((prompt) => ({
        name: prompt.name,
        description: prompt.description,
        arguments: prompt.arguments?.map((arg) => ({
          name: arg.name,
          description: arg.description,
          required: arg.required,
        })),
      }));
    } catch (error) {
      throw new McpConnectionError(
        `Failed to list prompts: ${error instanceof Error ? error.message : String(error)}`,
        serverName,
        { cause: error instanceof Error ? error : undefined }
      );
    }
  }

  /**
   * T025: Get a specific prompt from a server and execute it.
   * Returns prompt messages that can be used in conversations.
   *
   * @param serverName - Server to get prompt from
   * @param promptName - Name of the prompt
   * @param args - Prompt arguments (key-value pairs)
   * @returns Prompt response with description and messages
   * @throws McpConnectionError if server is disabled or not connected
   */
  async getPrompt(
    serverName: string,
    promptName: string,
    args?: Record<string, string>,
    signal?: AbortSignal
  ): Promise<McpPromptResponse> {
    const connection = this.connectionProvider.getConnection(serverName);

    if (!connection) {
      throw new McpConnectionError(`Server "${serverName}" not found`, serverName);
    }

    // Check if server is disabled
    if (connection.server.disabled || connection.server.statusInfo.status === "disabled") {
      throw new McpConnectionError(`Server "${serverName}" is disabled`, serverName);
    }

    if (connection.server.statusInfo.status !== "connected") {
      throw new McpConnectionError(
        `Server "${serverName}" is not connected (status: ${connection.server.statusInfo.status})`,
        serverName
      );
    }

    try {
      const response = await connection.client.getPrompt(
        {
          name: promptName,
          arguments: args,
        },
        this.requestOptions(connection, signal)
      );

      return {
        description: response.description,
        messages: response.messages.map((msg) => ({
          role: msg.role,
          content: msg.content as McpPromptResponse["messages"][0]["content"],
        })),
      };
    } catch (error) {
      throw new McpConnectionError(
        `Failed to get prompt "${promptName}": ${error instanceof Error ? error.message : String(error)}`,
        serverName,
        { cause: error instanceof Error ? error : undefined }
      );
    }
  }
}
