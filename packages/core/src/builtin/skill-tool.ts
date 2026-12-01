/**
 * Skill Tool
 *
 * Loads a skill by name with permission checking.
 * Returns skill content (rules, patterns, examples) for prompt injection.
 *
 * @module builtin/skill-tool
 */

import { z } from "zod";
import type { SkillManager } from "../skill/manager.js";
import { checkSkillPermission } from "../skill/permission.js";
import type { SkillConfig, SkillExecutionResult, SkillPermission } from "../skill/types.js";
import { defineTool, fail, ok } from "../types/index.js";

// ============================================
// Skill Tool Parameters
// ============================================

/**
 * Schema for skill tool parameters.
 */
export const skillParamsSchema = z.object({
  /** Name of the skill to load */
  name: z
    .string()
    .min(1)
    .optional()
    .describe("Skill to load. Omit to list available names and descriptions."),
  refresh: z
    .boolean()
    .optional()
    .describe("Rescan skills on disk after an install, update, or removal."),
});

/** Inferred type for skill parameters */
export type SkillParams = z.infer<typeof skillParamsSchema>;

/** Output type for skill tool */
export type SkillOutput = SkillExecutionResult;

// ============================================
// Shared Skill Manager Instance
// ============================================

/** Shared skill manager instance (lazy initialized) */
let sharedManager: SkillManager | null = null;

/** Skill configuration for permission checking */
let skillConfig: SkillConfig | null = null;

/**
 * Set the shared skill manager instance.
 * Should be called during agent initialization.
 *
 * @param manager - SkillManager instance to use
 */
export function setSkillManager(manager: SkillManager | null): void {
  sharedManager = manager;
}

/**
 * Get the shared skill manager instance.
 *
 * @returns The shared SkillManager or null if not set
 */
export function getSkillManager(): SkillManager | null {
  return sharedManager;
}

/**
 * Set the skill configuration for permission checking.
 *
 * @param config - SkillConfig to use for permissions
 */
export function setSkillConfig(config: SkillConfig): void {
  skillConfig = config;
}

/**
 * Check permission for loading a skill.
 * Uses shared picomatch-based utility for consistent behavior.
 *
 * @param skillName - Name of the skill to check
 * @returns Permission level for the skill
 */
function checkPermission(
  skillName: string,
  config: SkillConfig | null | undefined
): SkillPermission {
  if (!config?.permissions) {
    return "allow"; // Default to allow if no config
  }

  const { rules = [], default: defaultPermission = "allow" } = config.permissions;

  return checkSkillPermission(skillName, rules, defaultPermission);
}

/**
 * Estimate token count for skill content.
 *
 * @param content - Content to estimate
 * @returns Estimated token count
 */
function estimateTokens(content: string): number {
  // Rough estimate: ~4 chars per token for English text
  return Math.ceil(content.length / 4);
}

// ============================================
// Skill Tool Implementation
// ============================================

/**
 * Skill tool implementation.
 *
 * Loads a skill by name and returns its content (rules, patterns, examples).
 * Performs permission checking before loading.
 *
 * @example
 * ```typescript
 * // Load a skill
 * const result = await skillTool.execute(
 *   { name: "python-testing" },
 *   ctx
 * );
 *
 * if (result.ok && result.value.success) {
 *   console.log(result.value.output); // Skill content
 * }
 * ```
 */
export const skillTool = defineTool<typeof skillParamsSchema, SkillOutput>({
  name: "skill",
  description:
    "List installed skills or load their instructions by name. For requests to find or install skills, load install-skills. After installing, set refresh to true.",
  parameters: skillParamsSchema,
  kind: "read",
  category: "skill",

  async execute(input, ctx) {
    // Check for cancellation
    if (ctx.abortSignal.aborted) {
      return fail("Operation was cancelled");
    }

    const { name } = input;

    const manager = ctx.skills ? ctx.skills.manager : sharedManager;
    const config = ctx.skills ? ctx.skills.config : skillConfig;
    if (!manager) {
      return ok({
        success: false,
        error: "Skill system not initialized. SkillManager not available.",
      });
    }

    // Ensure manager is initialized
    if (!manager.isInitialized()) {
      try {
        await manager.initialize();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return ok({
          success: false,
          error: `Failed to initialize skill system: ${message}`,
        });
      }
    }

    if (input.refresh) {
      await manager.refresh();
    }

    if (!name) {
      const skills = manager
        .getAllSkills()
        .filter((skill) => checkPermission(skill.name, config) !== "deny")
        .sort((a, b) => a.name.localeCompare(b.name));
      return ok({
        success: true,
        output:
          skills.map((skill) => `${skill.name}: ${skill.description}`).join("\n") ||
          "No skills available.",
      });
    }

    // Check permission
    const permission = checkPermission(name, config);

    if (permission === "deny") {
      return ok({
        success: false,
        error: `Permission denied: Skill '${name}' is not allowed by configuration`,
      });
    }

    if (permission === "ask") {
      // For 'ask' permission, we need user confirmation
      // This should be handled by the permission system
      const allowed = (await ctx.checkPermission?.(`load skill: ${name}`)) ?? false;
      if (!allowed) {
        return ok({
          success: false,
          error: `Permission denied: User declined to load skill '${name}'`,
        });
      }
    }

    // Load the skill
    const loaded = await manager.loadSkill(name);

    if (!loaded) {
      return ok({
        success: false,
        error: `Skill not found: '${name}'`,
      });
    }

    ctx.skills?.activate(loaded);
    const output = [
      `# Skill: ${loaded.name}`,
      `**Description:** ${loaded.description}`,
      `Skill directory: ${loaded.path}`,
      loaded.frontmatter.compatibility?.environment,
      loaded.body ?? loaded.raw,
    ]
      .filter(Boolean)
      .join("\n\n")
      .trim();

    return ok({
      success: true,
      output,
      metadata: {
        skillName: loaded.name,
        source: loaded.source,
        loadedAt: loaded.loadedAt,
        tokenEstimate: estimateTokens(output),
      },
    });
  },

  shouldConfirm(_input, _ctx) {
    // Read-only tool, no confirmation needed by default
    return false;
  },
});
