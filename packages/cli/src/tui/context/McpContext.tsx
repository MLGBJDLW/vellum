/**
 * MCP Context Provider
 *
 * Provides McpHub initialization and lifecycle management for the TUI.
 * Handles startup initialization and graceful shutdown via ProcessManager.
 *
 * @module tui/context/McpContext
 */

import type { ToolExecutor, ToolRegistry } from "@vellum/core";
import {
  type CoreCredentialManager,
  createOAuthCredentialAdapter,
  getProcessManager,
  type McpHub,
  type OAuthCredentialManager,
} from "@vellum/mcp";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createCliMcpHub } from "../../mcp-runtime.js";

// =============================================================================
// T047: MCP Context Types
// =============================================================================

/**
 * MCP Context state
 */
export interface McpContextState {
  /** McpHub instance (null until initialized) */
  readonly hub: McpHub | null;
  /** Whether MCP is initialized */
  readonly isInitialized: boolean;
  /** Whether MCP is currently initializing */
  readonly isInitializing: boolean;
  /** Error that occurred during initialization, if any */
  readonly error: Error | null;
  /** Reinitialize MCP (e.g., after config change) */
  readonly reinitialize: () => Promise<void>;
}

/**
 * MCP Context
 */
const McpContext = createContext<McpContextState | null>(null);

// =============================================================================
// T047: MCP Provider Props
// =============================================================================

/**
 * Props for McpProvider
 */
export interface McpProviderProps {
  /** Children to render */
  readonly children: ReactNode;
  /** Whether to auto-initialize on mount (default: true) */
  readonly autoInitialize?: boolean;
  /** Client version for MCP protocol */
  readonly clientVersion?: string;
  /** Optional project config path override */
  readonly projectConfigPath?: string;
  /**
   * Optional credential manager for OAuth token persistence.
   * Can be either a CoreCredentialManager (from @vellum/core) or
   * an OAuthCredentialManager directly.
   */
  readonly credentialManager?: CoreCredentialManager | OAuthCredentialManager;
  /** Optional tool registry for MCP tool registration */
  readonly toolRegistry?: ToolRegistry;
  /** Optional tool executor for MCP tool execution */
  readonly toolExecutor?: ToolExecutor;
}

// =============================================================================
// T047: MCP Provider Component
// =============================================================================

/**
 * MCP Provider component.
 *
 * Initializes McpHub on mount and registers cleanup with ProcessManager
 * for graceful shutdown handling.
 *
 * @example
 * ```tsx
 * <McpProvider clientVersion="1.0.0">
 *   <App />
 * </McpProvider>
 * ```
 */
export function McpProvider({
  children,
  autoInitialize = true,
  clientVersion,
  projectConfigPath,
  credentialManager,
  toolRegistry,
  toolExecutor,
}: McpProviderProps): React.JSX.Element {
  const disableMcp = process.env.VELLUM_TEST_DISABLE_MCP === "1";
  const [hub, setHub] = useState<McpHub | null>(null);
  const [isInitialized, setIsInitialized] = useState(false);
  const [isInitializing, setIsInitializing] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const scope = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const active = useRef<McpHub | undefined>(undefined);
  const pending = useRef(Promise.resolve());
  const cwd = process.cwd();

  // Drain the old hub before publishing another registry for the next workspace.
  const replace = useCallback(
    (initialize: boolean) => {
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      const generation = ++scope.current;
      setHub(null);
      setIsInitialized(false);
      setIsInitializing(initialize);
      setError(null);
      const task = pending.current
        .then(async () => {
          const old = active.current;
          active.current = undefined;
          await old?.dispose();
          if (!initialize || scope.current !== generation) return;
          let oauth: OAuthCredentialManager | undefined;
          if (credentialManager) {
            const result = await credentialManager.resolve("test");
            oauth =
              result && typeof result === "object" && "ok" in result
                ? createOAuthCredentialAdapter(credentialManager as CoreCredentialManager)
                : (credentialManager as OAuthCredentialManager);
          } else {
            const { createCredentialManager } = await import("../../commands/auth.js");
            oauth = createOAuthCredentialAdapter(await createCredentialManager());
          }
          if (scope.current !== generation) return;
          const next = createCliMcpHub(
            cwd,
            { credentialManager: oauth, toolRegistry, toolExecutor, signal: current.signal },
            projectConfigPath,
            clientVersion
          );
          active.current = next;
          try {
            await next.initialize();
          } catch (err) {
            active.current = undefined;
            await next.dispose();
            throw err;
          }
          if (scope.current === generation) {
            setHub(next);
            setIsInitialized(true);
          }
        })
        .catch((err: unknown) => {
          if (scope.current === generation) {
            const failure = err instanceof Error ? err : new Error(String(err));
            setError(failure);
            console.error("[MCP] Initialization failed:", failure.message);
          }
        })
        .finally(() => {
          if (scope.current === generation) setIsInitializing(false);
        });
      pending.current = task;
      return task;
    },
    [cwd, credentialManager, toolRegistry, toolExecutor, projectConfigPath, clientVersion]
  );

  const reinitialize = useCallback(() => replace(!disableMcp), [replace, disableMcp]);
  useEffect(() => {
    if (!disableMcp && autoInitialize) void replace(true);
    const unsubscribe = getProcessManager().onCleanup(() => replace(false));
    return () => {
      unsubscribe?.();
      void replace(false);
    };
  }, [replace, autoInitialize, disableMcp]);

  // Create context value
  const contextValue = useMemo<McpContextState>(
    () => ({
      hub,
      isInitialized,
      isInitializing,
      error,
      reinitialize,
    }),
    [hub, isInitialized, isInitializing, error, reinitialize]
  );

  return <McpContext value={contextValue}>{children}</McpContext>;
}

// =============================================================================
// T047: Hook
// =============================================================================

/**
 * Hook to access MCP context.
 *
 * @returns MCP context state
 * @throws Error if used outside McpProvider
 *
 * @example
 * ```tsx
 * function MyComponent() {
 *   const { hub, isInitialized, error } = useMcp();
 *
 *   if (!isInitialized) {
 *     return <Text>Loading MCP...</Text>;
 *   }
 *
 *   if (error) {
 *     return <Text color="red">MCP Error: {error.message}</Text>;
 *   }
 *
 *   // Use hub...
 * }
 * ```
 */
export function useMcp(): McpContextState {
  const context = useContext(McpContext);

  if (!context) {
    throw new Error("useMcp must be used within a McpProvider");
  }

  return context;
}

/**
 * Hook to access McpHub directly (throws if not initialized).
 *
 * @returns McpHub instance
 * @throws Error if MCP is not initialized or used outside provider
 */
export function useMcpHub(): McpHub {
  const { hub, isInitialized, error } = useMcp();

  if (error) {
    throw error;
  }

  if (!isInitialized || !hub) {
    throw new Error("McpHub is not initialized");
  }

  return hub;
}
