/**
 * Search Command
 *
 * Full-text search across historical sessions using MiniSearch.
 * Supports interactive session selection from search results.
 *
 * @module cli/commands/session/search
 */

import type { SearchService, Session, SessionSearchHit, StorageManager } from "@vellum/core";

import type { CommandContext, CommandResult, SlashCommand } from "../types.js";
import { error, pending, success } from "../types.js";
import { sessionText } from "./text.js";

// =============================================================================
// Constants
// =============================================================================

/**
 * Maximum number of search results to display.
 */
const MAX_DISPLAY_RESULTS = 20;

// =============================================================================
// Search Result Formatting
// =============================================================================

/**
 * Format a search result for display.
 *
 * @param hit - Search result hit
 * @param index - Display index (1-based)
 * @returns Formatted string
 */
function formatSearchResult(hit: SessionSearchHit, index: number): string {
  const scorePercent = Math.round(hit.score * 10) / 10;
  const matchTerms = hit.matches.slice(0, 3).join(", ");
  const snippet = hit.snippet ? ` - "${hit.snippet}"` : "";

  return `${index}. ${hit.title} (score: ${scorePercent})${snippet}${matchTerms ? ` [${matchTerms}]` : ""}`;
}

/**
 * Format search results for text display.
 *
 * @param hits - Array of search hits
 * @param query - Original search query
 * @returns Formatted results string
 */
function formatSearchResults(hits: SessionSearchHit[], query: string): string {
  const lines: string[] = [];

  lines.push(sessionText(`🔍 Search results: "${query}"`, `🔍 搜索结果: "${query}"`));
  lines.push("━".repeat(50));

  if (hits.length === 0) {
    lines.push("");
    lines.push(sessionText("  No matching sessions", "  未找到匹配的会话"));
    lines.push("");
    lines.push(sessionText("Tips:", "提示:"));
    lines.push(sessionText("  • Try different keywords", "  • 尝试使用不同的关键词"));
    lines.push(
      sessionText("  • Try fewer or more general search terms", "  • 使用更少或更通用的搜索词")
    );
    lines.push(
      sessionText(
        "  • Use /search --rebuild to rebuild the index",
        "  • 使用 /search --rebuild 重建索引"
      )
    );
  } else {
    lines.push("");
    for (let i = 0; i < hits.length; i++) {
      const hit = hits[i];
      if (!hit) continue;
      lines.push(`  ${formatSearchResult(hit, i + 1)}`);
    }
    lines.push("");
    lines.push(
      sessionText(`Found ${hits.length} matching sessions`, `找到 ${hits.length} 个匹配会话`)
    );
  }

  lines.push("━".repeat(50));

  return lines.join("\n");
}

// =============================================================================
// Search Event Data
// =============================================================================

/**
 * Event data emitted when a session is selected from search.
 */
export interface SearchSessionEventData {
  /** The session being resumed */
  session: Session;
  /** The search query that found this session */
  query: string;
}

// =============================================================================
// Helper Types and Functions
// =============================================================================

/**
 * Maps search hits to a serializable data format.
 */
function mapHitsToData(hits: SessionSearchHit[]) {
  return hits.map((h) => ({
    sessionId: h.sessionId,
    title: h.title,
    score: h.score,
    matches: h.matches,
  }));
}

/**
 * Performs the actual search operation.
 */
async function executeSearch(
  searchService: SearchService,
  query: string,
  limit: number
): Promise<SessionSearchHit[]> {
  if (!searchService.isInitialized()) {
    await searchService.initialize();
  }
  return searchService.search(query, { limit });
}

/**
 * Handles interactive session selection from search results.
 */
async function handleInteractiveSelection(
  hits: SessionSearchHit[],
  storage: StorageManager,
  query: string,
  ctx: CommandContext
): Promise<CommandResult> {
  const options = hits.map((hit, i) => formatSearchResult(hit, i + 1));
  return {
    kind: "interactive",
    prompt: {
      inputType: "select",
      message: sessionText("Choose a session", "选择会话"),
      options,
      handler: async (value) => {
        const hit = hits[options.indexOf(value)];
        if (!hit) return error("INVALID_ARGUMENT", sessionText("Unknown session", "未知会话"));
        const session = await storage.load(hit.sessionId);
        ctx.emit("session:search", { session, query } satisfies SearchSessionEventData);
        return success(
          sessionText(
            `Resuming ${session.metadata.title}`,
            `正在恢复会话: ${session.metadata.title}`
          )
        );
      },
    },
  };
}

/**
 * Formats search results as a success response.
 */
function createSearchResultResponse(hits: SessionSearchHit[], query: string): CommandResult {
  const resultText = formatSearchResults(hits, query);
  return success(resultText, {
    query,
    hits: mapHitsToData(hits),
    count: hits.length,
  });
}

// =============================================================================
// Search Command Factory
// =============================================================================

/**
 * Creates the search command with injected dependencies.
 *
 * This factory allows the command to be created with specific
 * storage and search service instances, enabling testing and
 * different storage backends.
 *
 * @param storage - Storage manager for session data
 * @param searchService - Search service for full-text search
 * @returns SlashCommand instance
 *
 * @example
 * ```typescript
 * const storage = await StorageManager.create();
 * const searchService = new SearchService(storage);
 * await searchService.initialize();
 * const searchCmd = createSearchCommand(storage, searchService);
 * registry.register(searchCmd);
 * ```
 */
export function createSearchCommand(
  storage: StorageManager,
  searchService: SearchService
): SlashCommand {
  return {
    name: "search",
    description: "Search historical sessions by keywords",
    kind: "builtin",
    category: "session",
    aliases: ["find"],
    positionalArgs: [
      {
        name: "query",
        type: "string",
        description: "Search keywords (multiple words allowed)",
        required: false,
      },
    ],
    namedArgs: [
      {
        name: "limit",
        shorthand: "n",
        type: "number",
        description: "Maximum number of results (default: 10)",
        required: false,
        default: 10,
      },
      {
        name: "select",
        shorthand: "s",
        type: "boolean",
        description: "Interactive selection mode (default when no query)",
        required: false,
        default: false,
      },
      {
        name: "rebuild",
        shorthand: "r",
        type: "boolean",
        description: "Rebuild search index before searching",
        required: false,
        default: false,
      },
    ],
    examples: [
      "/search typescript          - Search for 'typescript'",
      "/search refactor api        - Search for 'refactor' and 'api'",
      "/search bug fix -n 20       - Search with max 20 results",
      "/search --rebuild           - Rebuild search index",
      "/search auth -s             - Search and select interactively",
    ],

    execute: async (ctx: CommandContext): Promise<CommandResult> => {
      const query = ctx.parsedArgs.positional[0] as string | undefined;
      const limit = Math.min(
        (ctx.parsedArgs.named.limit as number | undefined) ?? 10,
        MAX_DISPLAY_RESULTS
      );
      const interactiveSelect = (ctx.parsedArgs.named.select as boolean | undefined) ?? false;
      const rebuildIndex = (ctx.parsedArgs.named.rebuild as boolean | undefined) ?? false;

      // Handle rebuild request
      if (rebuildIndex) {
        return pending({
          message: sessionText("Rebuilding the search index...", "正在重建搜索索引..."),
          showProgress: true,
          promise: (async (): Promise<CommandResult> => {
            try {
              await searchService.rebuildIndex();
              return success(sessionText("✅ Search index rebuilt", "✅ 搜索索引重建完成"));
            } catch (err) {
              return error(
                "INTERNAL_ERROR",
                sessionText(
                  `Index rebuild failed: ${err instanceof Error ? err.message : String(err)}`,
                  `重建索引失败: ${err instanceof Error ? err.message : String(err)}`
                )
              );
            }
          })(),
        });
      }

      // No query provided - show usage or enter interactive mode
      if (!query || query.trim().length === 0) {
        return error("MISSING_ARGUMENT", sessionText("Enter a search term", "请提供搜索关键词"), [
          sessionText("/search <query>      - Search sessions", "/search <关键词>      - 搜索会话"),
          sessionText(
            "/search --rebuild     - Rebuild the index",
            "/search --rebuild     - 重建索引"
          ),
          sessionText("/help search          - Show help", "/help search          - 查看完整帮助"),
        ]);
      }

      const trimmedQuery = query.trim();

      // Perform search
      return pending({
        message: sessionText(`Searching: "${trimmedQuery}"...`, `正在搜索: "${trimmedQuery}"...`),
        showProgress: true,
        promise: (async (): Promise<CommandResult> => {
          try {
            const hits = await executeSearch(searchService, trimmedQuery, limit);

            // Interactive selection when requested and results available
            if (interactiveSelect && hits.length > 0) {
              return handleInteractiveSelection(hits, storage, trimmedQuery, ctx);
            }

            // Default: show results as text
            return createSearchResultResponse(hits, trimmedQuery);
          } catch (err) {
            return error(
              "INTERNAL_ERROR",
              sessionText(
                `Search failed: ${err instanceof Error ? err.message : String(err)}`,
                `搜索失败: ${err instanceof Error ? err.message : String(err)}`
              )
            );
          }
        })(),
      });
    },
  };
}

/**
 * Default search command (requires initialization with storage).
 *
 * This is a placeholder that throws if executed without proper initialization.
 * Use `createSearchCommand` factory for production use.
 *
 * @example
 * ```typescript
 * // For testing only - use createSearchCommand in production
 * registry.register(searchCommand);
 * ```
 */
export const searchCommand: SlashCommand = {
  name: "search",
  description: "Search historical sessions by keywords",
  kind: "builtin",
  category: "session",
  aliases: ["find"],
  positionalArgs: [
    {
      name: "query",
      type: "string",
      description: "Search keywords (multiple words allowed)",
      required: false,
    },
  ],
  namedArgs: [
    {
      name: "limit",
      shorthand: "n",
      type: "number",
      description: "Maximum number of results (default: 10)",
      required: false,
      default: 10,
    },
    {
      name: "select",
      shorthand: "s",
      type: "boolean",
      description: "Interactive selection mode",
      required: false,
      default: false,
    },
    {
      name: "rebuild",
      shorthand: "r",
      type: "boolean",
      description: "Rebuild search index before searching",
      required: false,
      default: false,
    },
  ],
  examples: [
    "/search typescript          - Search for 'typescript'",
    "/search refactor api        - Search for 'refactor' and 'api'",
    "/search bug fix -n 20       - Search with max 20 results",
    "/search --rebuild           - Rebuild search index",
    "/search auth -s             - Search and select interactively",
  ],

  execute: async (_ctx: CommandContext): Promise<CommandResult> => {
    return error(
      "INTERNAL_ERROR",
      "Search command not initialized. Use createSearchCommand with storage dependencies."
    );
  },
};
