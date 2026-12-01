/**
 * Save Memory Tool
 *
 * Persists key-value pairs to .vellum/memory/ directory.
 * Supports namespaced storage for organization.
 *
 * @module builtin/save-memory
 */

import { z } from "zod";
import { TrustManager } from "../config/trust-manager.js";
import { memoryName as KEY_PATTERN, memoryKey } from "../memory/legacy.js";
import { ProjectMemoryService } from "../memory/service.js";
import { defineTool, fail, ok } from "../types/index.js";

/** Default namespace for memories */
const DEFAULT_NAMESPACE = "default";

/**
 * Schema for save_memory tool parameters
 */
export const saveMemoryParamsSchema = z.object({
  scope: z
    .enum(["project", "personal"])
    .optional()
    .describe(
      "Defaults to project. Personal preferences can be shared across trusted workspaces with user approval."
    ),
  /** Memory key (alphanumeric and dashes only) */
  key: z
    .string()
    .min(1)
    .max(100)
    .regex(
      KEY_PATTERN,
      "Key must be alphanumeric with optional dashes, cannot start or end with dash"
    )
    .describe("Memory key (alphanumeric and dashes only)"),
  /** Value to store */
  value: z.string().describe("Value to store"),
  /** Optional namespace for organization (default: 'default') */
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
    .describe("Optional namespace for organization (default: 'default')"),
});

/** Inferred type for save_memory parameters */
export type SaveMemoryParams = z.infer<typeof saveMemoryParamsSchema>;

/** Memory entry structure stored in JSON */
export interface SavedMemoryEntry {
  /** The stored value */
  value: string;
  /** ISO timestamp when memory was stored */
  storedAt: string;
  /** ISO timestamp when memory was last updated */
  updatedAt: string;
  /** Namespace the memory belongs to */
  namespace: string;
  /** Memory key */
  key: string;
}

/** Output type for save_memory tool */
export interface SaveMemoryOutput {
  /** Confirmation message */
  message: string;
  /** Path where memory was stored */
  path: string;
  /** Memory key */
  key: string;
  /** Namespace used */
  namespace: string;
  /** Whether this was a new memory (true) or update (false) */
  created: boolean;
}

/**
 * Save memory tool implementation
 *
 * Persists a key-value pair to .vellum/memory/{namespace}/{key}.json.
 * Creates directories automatically if they don't exist.
 * Updates existing memories if they already exist.
 *
 * @example
 * ```typescript
 * // Save to default namespace
 * const result = await saveMemoryTool.execute(
 *   { key: "user-preference", value: "dark-mode" },
 *   ctx
 * );
 *
 * // Save to custom namespace
 * const result = await saveMemoryTool.execute(
 *   {
 *     key: "api-endpoint",
 *     value: "https://api.example.com",
 *     namespace: "config"
 *   },
 *   ctx
 * );
 * ```
 */
export const saveMemoryTool = defineTool({
  name: "save_memory",
  description:
    "Save a persistent project note or an explicitly approved personal preference. Use namespaces to organize notes.",
  parameters: saveMemoryParamsSchema,
  kind: "write",
  category: "memory",

  async execute(input, ctx) {
    // Check for cancellation
    if (ctx.abortSignal.aborted) {
      return fail("Operation was cancelled");
    }

    const { key, value, namespace = DEFAULT_NAMESPACE } = input;

    const file = ProjectMemoryService.pathFor(ctx.workingDir, input.scope);
    if (
      input.scope === "personal" &&
      (!TrustManager.getInstance().isTrusted(ctx.workingDir) ||
        !(await ctx.approvePersonalMemory?.("save", { key, namespace, value })))
    )
      return fail("Personal memory requires approval in a trusted workspace");
    if (!(await ctx.checkPermission("write", file)))
      return fail("Permission denied: cannot save memory");

    try {
      const service = new ProjectMemoryService(input.scope);
      await service.initialize(ctx.workingDir);
      const created = await service.upsertEntry(
        memoryKey(namespace, key),
        input.scope === "personal" ? "preference" : "context",
        value
      );
      return ok({
        message: created
          ? `Saved new memory '${key}' in namespace '${namespace}'`
          : `Updated memory '${key}' in namespace '${namespace}'`,
        path: file,
        key,
        namespace,
        created,
      });
    } catch (error) {
      if (error instanceof Error) {
        return fail(`Failed to save memory: ${error.message}`);
      }
      return fail("Unknown error while saving memory");
    }
  },

  shouldConfirm(_input, _ctx) {
    // Memory saves are generally low-risk, no confirmation needed
    return false;
  },
});
