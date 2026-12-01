/**
 * Recall Memory Tool
 *
 * Retrieves key-value pairs from .vellum/memory/ directory.
 * Returns null for missing keys (not an error).
 *
 * @module builtin/recall-memory
 */

import { z } from "zod";
import { TrustManager } from "../config/trust-manager.js";
import { memoryName as KEY_PATTERN, memoryKey } from "../memory/legacy.js";
import { ProjectMemoryService } from "../memory/service.js";
import { defineTool, fail, ok } from "../types/index.js";

/** Default namespace for memories */
const DEFAULT_NAMESPACE = "default";

/**
 * Schema for recall_memory tool parameters
 */
export const recallMemoryParamsSchema = z.object({
  scope: z
    .enum(["project", "personal"])
    .optional()
    .describe(
      "Defaults to project. Personal preferences can be shared across trusted workspaces with user approval."
    ),
  /** Memory key to retrieve */
  key: z
    .string()
    .min(1)
    .max(100)
    .regex(
      KEY_PATTERN,
      "Key must be alphanumeric with optional dashes, cannot start or end with dash"
    )
    .optional()
    .describe("Exact memory key. Omit to browse saved keys."),
  query: z.string().optional().describe("Filter listed keys by substring"),
  after: z.string().optional().describe("List keys after this pagination cursor"),
  /** Namespace to look in (default: 'default') */
  namespace: z
    .string()
    .min(1)
    .max(50)
    .regex(
      KEY_PATTERN,
      "Namespace must be alphanumeric with optional dashes, cannot start or end with dash"
    )
    .optional()
    .default(DEFAULT_NAMESPACE)
    .describe("Namespace to look in (default: 'default')"),
});

/** Inferred type for recall_memory parameters */
export type RecallMemoryParams = z.infer<typeof recallMemoryParamsSchema>;

/** Output type for recall_memory tool */
export interface RecallMemoryOutput {
  /** Whether the memory was found */
  found: boolean;
  /** The stored value (if found) */
  value?: string;
  /** ISO timestamp when memory was stored (if found) */
  storedAt?: string;
  /** ISO timestamp when memory was last updated (if found) */
  updatedAt?: string;
  /** Memory key */
  key?: string;
  keys?: string[];
  nextAfter?: string;
  /** Namespace searched */
  namespace: string;
}

/**
 * Recall memory tool implementation
 *
 * Retrieves a previously saved memory from .vellum/memory/{namespace}/{key}.json.
 * Returns { found: false } for missing keys instead of an error.
 *
 * @example
 * ```typescript
 * // Recall from default namespace
 * const result = await recallMemoryTool.execute(
 *   { key: "user-preference" },
 *   ctx
 * );
 *
 * if (result.success && result.output.found) {
 *   console.log(result.output.value);
 * }
 *
 * // Recall from custom namespace
 * const result = await recallMemoryTool.execute(
 *   { key: "api-endpoint", namespace: "config" },
 *   ctx
 * );
 * ```
 */
export const recallMemoryTool = defineTool<typeof recallMemoryParamsSchema, RecallMemoryOutput>({
  name: "recall_memory",
  description:
    "Browse saved memory keys, search keys by substring, or retrieve an exact key. Returns { found: false } if the memory doesn't exist.",
  parameters: recallMemoryParamsSchema,
  kind: "read",
  category: "memory",

  async execute(input, ctx) {
    // Check for cancellation
    if (ctx.abortSignal.aborted) {
      return fail("Operation was cancelled");
    }

    const { key, namespace = DEFAULT_NAMESPACE } = input;

    if (
      input.scope === "personal" &&
      (!TrustManager.getInstance().isTrusted(ctx.workingDir) ||
        !(await ctx.approvePersonalMemory?.("recall", { key, namespace, query: input.query })))
    )
      return fail("Personal memory requires approval in a trusted workspace");
    try {
      const service = new ProjectMemoryService(input.scope);
      await service.initialize(ctx.workingDir);
      if (key === undefined) {
        const query = input.query?.toLowerCase() ?? "";
        const prefix = namespace === "default" ? "" : namespace + "/";
        const matched = service
          .listKeys()
          .filter((name) => name.startsWith(prefix))
          .map((name) => name.slice(prefix.length))
          .filter(
            (name) =>
              KEY_PATTERN.test(name) &&
              name.toLowerCase().includes(query) &&
              (!input.after || name > input.after)
          )
          .sort();
        const keys = matched.slice(0, 100);
        return ok({
          found: keys.length > 0,
          keys,
          namespace,
          ...(matched.length > keys.length && { nextAfter: keys.at(-1) }),
        });
      }
      const entry = await service.getEntry(memoryKey(namespace, key));
      return ok(
        entry
          ? {
              found: true,
              key,
              namespace,
              value: entry.content,
              storedAt: entry.createdAt.toISOString(),
              updatedAt: entry.updatedAt.toISOString(),
            }
          : { found: false, key, namespace }
      );
    } catch (error) {
      return fail(
        `Failed to recall memory: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  },

  shouldConfirm(_input, _ctx) {
    // Read-only operation, no confirmation needed
    return false;
  },
});
