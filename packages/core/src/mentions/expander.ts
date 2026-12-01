/**
 * Mention Expander
 *
 * Expands @ mentions into their actual content (file contents, git diffs, etc).
 * This module provides the core expansion logic for the mention system.
 *
 * @module core/mentions/expander
 */

import type { Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fetchWithPool, type Mention, parseMentions } from "@vellum/shared";
import { simpleGit } from "simple-git";
import { decodeText, extractDocument } from "../builtin/read-file.js";
import { validateUrlWithDNS } from "../builtin/security/url-validator.js";
import { validatePath } from "../builtin/utils/path-security.js";
import { readBoundedBody } from "../builtin/web/http.js";
import { DEFAULT_PROTECTED_PATTERNS } from "../permission/protected-files.js";
import { SessionParts } from "../session/message.js";
import { detectMimeTypeFromExtension, readImageFile } from "../vision/utils.js";
import {
  DEFAULT_EXPANSION_OPTIONS,
  type MentionExpansion,
  type MentionExpansionContext,
  type MentionExpansionMetadata,
  type MentionExpansionOptions,
  type MentionExpansionResult,
  type MentionHandler,
  type MentionHandlerRegistry,
} from "./types.js";

// =============================================================================
// Helper Functions
// =============================================================================

/**
 * Create a successful expansion result.
 */
function successExpansion(
  mention: Mention,
  content: string,
  metadata?: MentionExpansionMetadata
): MentionExpansion {
  return {
    mention,
    content,
    success: true,
    metadata,
  };
}

/**
 * Create a failed expansion result.
 */
function failedExpansion(mention: Mention, error: string): MentionExpansion {
  return {
    mention,
    content: "",
    success: false,
    error,
  };
}

/**
 * Truncate content if it exceeds the maximum length.
 */
function truncateContent(
  content: string,
  maxLength: number
): { content: string; truncated: boolean; originalSize: number } {
  if (content.length <= maxLength) {
    return { content, truncated: false, originalSize: content.length };
  }
  return {
    content: `${content.slice(0, maxLength)}\n\n... [truncated]`,
    truncated: true,
    originalSize: content.length,
  };
}

/**
 * Resolve a potentially relative path against the cwd.
 */
function resolvePath(inputPath: string, cwd: string): string {
  // Handle home directory expansion
  if (inputPath.startsWith("~")) {
    const home = process.env.HOME || process.env.USERPROFILE || "";
    inputPath = path.join(home, inputPath.slice(1));
  }
  const checked = validatePath(inputPath, cwd);
  if (!checked.valid) throw new Error(checked.error);
  return checked.sanitizedPath;
}

/**
 * Format file size for display.
 */
function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// =============================================================================
// Mention Handlers
// =============================================================================

/**
 * Handle @file: mentions - read file contents.
 */
const handleFileMention: MentionHandler = async (mention, context, options) => {
  const filePath = resolvePath(mention.value, context.cwd);

  try {
    // Check file exists and get stats
    const stats = await fs.stat(filePath);

    if (!stats.isFile()) {
      return failedExpansion(mention, `Not a file: ${mention.value}`);
    }

    const format = path.extname(filePath).toLowerCase();
    if (detectMimeTypeFromExtension(filePath)) {
      const picture = await readImageFile(filePath, 5 * 1024 * 1024);
      return {
        ...successExpansion(mention, `[Image attached: ${mention.value}]`),
        image: SessionParts.image(picture.data, picture.metadata.mimeType),
      };
    }
    const document = [".pdf", ".docx", ".xlsx"].includes(format);
    if (!document && stats.size > options.maxFileSize) {
      return failedExpansion(
        mention,
        `File too large (${formatFileSize(stats.size)}). Maximum: ${formatFileSize(options.maxFileSize)}`
      );
    }

    // Read file content
    const content = document
      ? await extractDocument(filePath, format, context.signal ?? new AbortController().signal)
      : decodeText(await fs.readFile(filePath));

    // Truncate if needed
    const {
      content: truncatedContent,
      truncated,
      originalSize,
    } = truncateContent(content, options.maxContentLength);

    // Count lines
    const lineCount = content.split("\n").length;

    // Build metadata
    const metadata: MentionExpansionMetadata | undefined = options.includeMetadata
      ? {
          fileSize: stats.size,
          lineCount,
          truncated,
          originalSize: truncated ? originalSize : undefined,
        }
      : undefined;

    // Format output with file header
    const formattedContent = `--- ${mention.value} ---\n${truncatedContent}`;

    return successExpansion(mention, formattedContent, metadata);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === "ENOENT") {
      return failedExpansion(mention, `File not found: ${mention.value}`);
    }
    if (err.code === "EACCES") {
      return failedExpansion(mention, `Permission denied: ${mention.value}`);
    }
    return failedExpansion(mention, `Failed to read file: ${err.message}`);
  }
};

// =============================================================================
// Folder Scanning Helpers
// =============================================================================

/** Directories to skip when scanning */
const SKIP_DIRS = new Set(["node_modules", "__pycache__", ".git", ".svn", ".hg"]);

/** Check if an item should be skipped */
function shouldSkipItem(name: string): boolean {
  return name.startsWith(".") || SKIP_DIRS.has(name);
}

/** Sort directory items: directories first, then alphabetically */
function sortDirItems(items: Dirent[]): Dirent[] {
  return items.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) {
      return a.isDirectory() ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });
}

/**
 * Handle @folder: mentions - list directory contents.
 */
const handleFolderMention: MentionHandler = async (mention, context, options) => {
  const folderPath = resolvePath(mention.value, context.cwd);

  try {
    // Check folder exists and get stats
    const stats = await fs.stat(folderPath);

    if (!stats.isDirectory()) {
      return failedExpansion(mention, `Not a directory: ${mention.value}`);
    }

    // Read directory contents recursively
    const entries: string[] = [];
    const visited = new Set<string>();
    const maxFiles = options.maxFolderFiles;
    const maxDepth = options.maxFolderDepth;

    async function scanDir(dir: string, depth: number, prefix: string): Promise<void> {
      if (depth > maxDepth || entries.length >= maxFiles) return;

      const realDir = await fs.realpath(dir).catch(() => dir);
      if (visited.has(realDir)) return;
      visited.add(realDir);

      const items = sortDirItems(await fs.readdir(dir, { withFileTypes: true }));

      for (const item of items) {
        if (entries.length >= maxFiles) break;
        if (
          shouldSkipItem(item.name) ||
          !validatePath(path.join(dir, item.name), context.cwd).valid
        )
          continue;

        const isDir = item.isDirectory();
        const displayName = isDir ? `${item.name}/` : item.name;
        entries.push(`${prefix}${displayName}`);

        if (isDir && depth < maxDepth) {
          await scanDir(path.join(dir, item.name), depth + 1, `${prefix}  `);
        }
      }
    }

    await scanDir(folderPath, 0, "");

    // Build output
    const fileCount = entries.length;
    const truncated = fileCount >= options.maxFolderFiles;

    const header = `--- ${mention.value}/ (${fileCount} items${truncated ? ", truncated" : ""}) ---`;
    const content = `${header}\n${entries.join("\n")}`;

    const metadata: MentionExpansionMetadata | undefined = options.includeMetadata
      ? {
          fileCount,
          truncated,
        }
      : undefined;

    return successExpansion(mention, content, metadata);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === "ENOENT") {
      return failedExpansion(mention, `Folder not found: ${mention.value}`);
    }
    if (err.code === "EACCES") {
      return failedExpansion(mention, `Permission denied: ${mention.value}`);
    }
    return failedExpansion(mention, `Failed to read folder: ${err.message}`);
  }
};

/**
 * Handle @url: mentions - fetch URL content.
 */
const handleUrlMention: MentionHandler = async (mention, context, options) => {
  let url = mention.value;

  // Add https:// if no protocol specified
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    url = `https://${url}`;
  }

  try {
    // Validate URL
    new URL(url);
  } catch {
    return failedExpansion(mention, `Invalid URL: ${mention.value}`);
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), options.urlTimeout);
    const abort = () => controller.abort();
    if (context.signal?.aborted) controller.abort();
    else context.signal?.addEventListener("abort", abort, { once: true });

    try {
      let current = url;
      let response: Response;
      for (let hop = 0; ; hop++) {
        controller.signal.throwIfAborted();
        const target = await validateUrlWithDNS(current, { timeout: options.urlTimeout });
        if (!target.valid) throw new Error(target.error ?? "URL unavailable");
        response = await fetchWithPool(current, {
          signal: controller.signal,
          resolvedIPs: target.resolvedIPs,
          redirect: "manual",
          headers: {
            "User-Agent": "Vellum-AI-Assistant/1.0",
            Accept: "text/html,text/plain,application/json",
          },
        });
        if (![301, 302, 303, 307, 308].includes(response.status)) break;
        await response.body?.cancel();
        const next = response.headers.get("location");
        if (!options.followRedirects || !next || hop >= 5)
          throw new Error("URL redirect unavailable");
        current = new URL(next, current).href;
      }
      if (!response.ok) {
        await response.body?.cancel();
        return failedExpansion(mention, `HTTP ${response.status}: ${response.statusText}`);
      }
      const contentType = response.headers.get("content-type") || "text/plain";
      const text = await readBoundedBody(response, options.maxFileSize, controller.signal);

      // Truncate if needed
      const { content, truncated, originalSize } = truncateContent(text, options.maxContentLength);

      // Format output
      const header = `--- ${url} ---`;
      const formattedContent = `${header}\n${content}`;

      const metadata: MentionExpansionMetadata | undefined = options.includeMetadata
        ? {
            contentType,
            truncated,
            originalSize: truncated ? originalSize : undefined,
          }
        : undefined;

      return successExpansion(mention, formattedContent, metadata);
    } finally {
      clearTimeout(timeoutId);
      context.signal?.removeEventListener("abort", abort);
    }
  } catch (error) {
    const err = error as Error;
    if (err.name === "AbortError") {
      return failedExpansion(mention, `URL fetch timed out after ${options.urlTimeout}ms`);
    }
    return failedExpansion(mention, `Failed to fetch URL: ${err.message}`);
  }
};

/**
 * Handle @git-diff mentions - get current git changes.
 */
const handleGitDiffMention: MentionHandler = async (mention, context, options) => {
  const gitRoot = context.gitRoot || context.cwd;

  try {
    // Check if .git exists
    const gitDir = path.join(gitRoot, ".git");
    await fs.access(gitDir);
  } catch {
    return failedExpansion(mention, "Not in a git repository");
  }

  try {
    const git = simpleGit(gitRoot);

    // Get staged and unstaged changes
    const pathspec = [
      "--",
      ".",
      ...DEFAULT_PROTECTED_PATTERNS.map((pattern) => `:(exclude,icase,glob)**/${pattern}`),
    ];
    const diffOptions = ["--no-ext-diff", "--no-textconv", ...pathspec];
    const [stagedDiff, unstagedDiff, status] = await Promise.all([
      git.diff(["--cached", ...diffOptions]),
      git.diff(diffOptions),
      git.status(),
    ]);

    // Combine diffs
    const parts: string[] = [];

    if (stagedDiff.trim()) {
      parts.push(`=== Staged Changes ===\n${stagedDiff}`);
    }

    if (unstagedDiff.trim()) {
      parts.push(`=== Unstaged Changes ===\n${unstagedDiff}`);
    }

    // Add untracked files
    const untracked = status.not_added.filter((name) => validatePath(name, gitRoot).valid);
    if (untracked.length > 0) {
      parts.push(`=== Untracked Files ===\n${untracked.join("\n")}`);
    }

    if (parts.length === 0) {
      return successExpansion(mention, "--- @git-diff ---\nNo changes detected.");
    }

    const content = `--- @git-diff ---\n${parts.join("\n\n")}`;
    const {
      content: truncatedContent,
      truncated,
      originalSize,
    } = truncateContent(content, options.maxContentLength);

    const lineCount = content.split("\n").length;
    const metadata: MentionExpansionMetadata | undefined = options.includeMetadata
      ? {
          lineCount,
          truncated,
          originalSize: truncated ? originalSize : undefined,
        }
      : undefined;

    return successExpansion(mention, truncatedContent, metadata);
  } catch (error) {
    const err = error as Error;
    return failedExpansion(mention, `Git operation failed: ${err.message}`);
  }
};

const handleProblemsMention: MentionHandler = async (mention, context, options) => {
  try {
    const problems = await context.getProblems?.();
    const { content, truncated } = truncateContent(
      `--- @problems ---\n${problems ?? "No diagnostics available for this session."}`,
      options.maxContentLength
    );
    return successExpansion(
      mention,
      problems === "" ? "--- @problems ---\nNo problems found." : content,
      { truncated }
    );
  } catch (error) {
    return failedExpansion(mention, `Failed to get problems: ${(error as Error).message}`);
  }
};

const handleTerminalMention: MentionHandler = async (mention, context, options) => {
  try {
    const output = await context.getTerminalOutput?.();
    const { content, truncated } = truncateContent(
      `--- @terminal ---\n${output || "No terminal output available."}`,
      options.maxContentLength
    );
    return successExpansion(mention, content, { truncated });
  } catch (error) {
    return failedExpansion(mention, `Failed to get terminal output: ${(error as Error).message}`);
  }
};

// =============================================================================
// Codebase Search Helpers
// =============================================================================

/** File extensions to search in codebase */
const SEARCHABLE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".yaml",
  ".yml",
  ".toml",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".hpp",
  ".cs",
  ".rb",
  ".php",
  ".swift",
  ".kt",
  ".scala",
  ".vue",
  ".svelte",
]);

/** Directories to skip in codebase search */
const SEARCH_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".svn",
  ".hg",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  "coverage",
  "__pycache__",
  ".pytest_cache",
  "target",
  "vendor",
]);

interface CodebaseMatch {
  file: string;
  line: number;
  content: string;
  context?: string[];
}

/**
 * Search codebase using ripgrep (fast, if available).
 */
async function searchWithRipgrep(
  query: string,
  cwd: string,
  maxResults: number
): Promise<CodebaseMatch[] | null> {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const execAsync = promisify(execFile);

  try {
    const { stdout } = await execAsync(
      "rg",
      [
        "--json",
        "--fixed-strings",
        "--max-count",
        String(maxResults),
        "--ignore-case",
        "--no-follow",
        ...DEFAULT_PROTECTED_PATTERNS.flatMap((pattern) => ["--iglob", `!${pattern}`]),
        "--",
        query,
        ".",
      ],
      {
        cwd,
        timeout: 30000,
        maxBuffer: 10 * 1024 * 1024,
      }
    );

    if (!stdout.trim()) return [];

    const matches: CodebaseMatch[] = [];
    const lines = stdout.split("\n").filter(Boolean);

    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (matches.length >= maxResults) break;
        if (
          parsed.type === "match" &&
          parsed.data &&
          validatePath(parsed.data.path?.text ?? "", cwd).valid
        ) {
          matches.push({
            file: parsed.data.path?.text || "",
            line: parsed.data.line_number || 0,
            content: parsed.data.lines?.text?.trim() || "",
          });
        }
      } catch {
        // Skip malformed JSON lines
      }
    }

    return matches;
  } catch {
    // ripgrep not available or failed
    return null;
  }
}

/**
 * Check if a path should be skipped during scanning.
 */
function shouldSkipPath(name: string): boolean {
  return name.startsWith(".") || SEARCH_SKIP_DIRS.has(name);
}

/**
 * Process a single file and extract matching lines.
 */
async function processFileForMatches(
  fullPath: string,
  cwd: string,
  queryLower: string,
  matches: CodebaseMatch[],
  maxResults: number
): Promise<void> {
  const stat = await fs.stat(fullPath);
  // Skip large files (> 1MB)
  if (stat.size > 1024 * 1024) return;

  const content = await fs.readFile(fullPath, "utf-8");
  const lines = content.split("\n");

  for (let i = 0; i < lines.length && matches.length < maxResults; i++) {
    const line = lines[i];
    if (line?.toLowerCase().includes(queryLower)) {
      const relativePath = path.relative(cwd, fullPath);
      matches.push({
        file: relativePath,
        line: i + 1,
        content: line.trim().slice(0, 200),
      });
    }
  }
}

/**
 * Search codebase using built-in file scanning (slower fallback).
 */
async function searchWithFileScanning(
  query: string,
  cwd: string,
  maxResults: number
): Promise<CodebaseMatch[]> {
  const matches: CodebaseMatch[] = [];
  const queryLower = query.toLowerCase();
  const visited = new Set<string>();

  async function processEntry(
    entry: import("node:fs").Dirent,
    dir: string,
    depth: number
  ): Promise<void> {
    if (shouldSkipPath(entry.name)) return;

    const fullPath = path.join(dir, entry.name);
    if (!validatePath(fullPath, cwd).valid) return;

    if (entry.isDirectory()) {
      await scanDirectory(fullPath, depth + 1);
      return;
    }

    if (!entry.isFile()) return;

    const ext = path.extname(entry.name).toLowerCase();
    if (!SEARCHABLE_EXTENSIONS.has(ext)) return;

    await processFileForMatches(fullPath, cwd, queryLower, matches, maxResults).catch(() => {});
  }

  async function scanDirectory(dir: string, depth: number): Promise<void> {
    if (depth > 10 || matches.length >= maxResults) return;

    const realDir = await fs.realpath(dir).catch(() => dir);
    if (visited.has(realDir)) return;
    visited.add(realDir);

    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);

    for (const entry of entries) {
      if (matches.length >= maxResults) break;
      await processEntry(entry, dir, depth);
    }
  }

  await scanDirectory(cwd, 0);
  return matches;
}

/**
 * Handle @codebase: mentions - semantic search across the codebase.
 */
const handleCodebaseMention: MentionHandler = async (mention, context, options) => {
  const query = mention.value;

  if (!query.trim()) {
    return failedExpansion(mention, "Codebase search requires a query (e.g., @codebase:auth)");
  }

  // First, try the injected searchCodebase function (semantic search)
  if (context.searchCodebase) {
    try {
      const results = await context.searchCodebase(query);
      const content = `--- @codebase:${query} ---\n${results || "No results found."}`;
      return successExpansion(mention, content);
    } catch (error) {
      const err = error as Error;
      return failedExpansion(mention, `Codebase search failed: ${err.message}`);
    }
  }

  // Fallback: Use ripgrep or file scanning
  try {
    const maxResults = 30;

    // Try ripgrep first (much faster)
    let matches = await searchWithRipgrep(query, context.cwd, maxResults);

    // Fall back to file scanning if ripgrep not available
    if (matches === null) {
      matches = await searchWithFileScanning(query, context.cwd, maxResults);
    }

    if (matches.length === 0) {
      return successExpansion(
        mention,
        `--- @codebase:${query} ---\nNo results found for: ${query}`
      );
    }

    // Format results
    const formattedResults = matches.map((m) => `${m.file}:${m.line}: ${m.content}`).join("\n");

    const content = `--- @codebase:${query} (${matches.length} matches) ---\n${formattedResults}`;
    const { content: truncatedContent, truncated } = truncateContent(
      content,
      options.maxContentLength
    );

    return successExpansion(mention, truncatedContent, {
      truncated,
      lineCount: matches.length,
    });
  } catch (error) {
    const err = error as Error;
    return failedExpansion(mention, `Codebase search failed: ${err.message}`);
  }
};

// =============================================================================
// Handler Registry
// =============================================================================

/**
 * Registry mapping mention types to their handlers.
 */
const mentionHandlers: MentionHandlerRegistry = {
  mcp: async (mention, context, options) => {
    const split = mention.value.indexOf("/");
    if (!context.readMcpResource || split < 1)
      return failedExpansion(mention, "Use @mcp:server/resource with a connected server");
    const value = await context.readMcpResource(
      mention.value.slice(0, split),
      mention.value.slice(split + 1)
    );
    const { content, truncated, originalSize } = truncateContent(value, options.maxContentLength);
    return successExpansion(mention, content, { truncated, originalSize });
  },
  file: handleFileMention,
  folder: handleFolderMention,
  url: handleUrlMention,
  "git-diff": handleGitDiffMention,
  problems: handleProblemsMention,
  terminal: handleTerminalMention,
  codebase: handleCodebaseMention,
};

// =============================================================================
// Public API
// =============================================================================

/**
 * Expand a single mention into its content.
 *
 * @param mention - The mention to expand
 * @param context - Expansion context (cwd, etc)
 * @param options - Expansion options
 * @returns Promise resolving to the expansion result
 *
 * @example
 * ```typescript
 * const expansion = await expandMention(
 *   { type: "file", raw: "@file:./src/index.ts", value: "./src/index.ts", start: 0, end: 20 },
 *   { cwd: "/project" }
 * );
 * if (expansion.success) {
 *   console.log(expansion.content);
 * }
 * ```
 */
export async function expandMention(
  mention: Mention,
  context: MentionExpansionContext,
  options: MentionExpansionOptions = {}
): Promise<MentionExpansion> {
  const opts: Required<MentionExpansionOptions> = {
    ...DEFAULT_EXPANSION_OPTIONS,
    ...options,
  };

  const handler = mentionHandlers[mention.type];
  if (!handler) {
    return failedExpansion(mention, `Unknown mention type: ${mention.type}`);
  }

  try {
    return await handler(mention, context, opts);
  } catch (error) {
    const err = error as Error;
    return failedExpansion(mention, `Unexpected error: ${err.message}`);
  }
}

/**
 * Expand all mentions in a text string.
 *
 * @param text - Text containing mentions
 * @param context - Expansion context (cwd, etc)
 * @param options - Expansion options
 * @returns Promise resolving to the full expansion result
 *
 * @example
 * ```typescript
 * const result = await expandAllMentions(
 *   "Review @file:./src/index.ts and check @git-diff",
 *   { cwd: "/project" }
 * );
 * console.log(`Expanded ${result.successCount} mentions`);
 * console.log(result.expandedText);
 * ```
 */
export async function expandAllMentions(
  text: string,
  context: MentionExpansionContext,
  options: MentionExpansionOptions = {}
): Promise<MentionExpansionResult> {
  const mentions = parseMentions(text);

  if (mentions.length === 0) {
    return {
      originalText: text,
      expandedText: text,
      expansions: [],
      successCount: 0,
      failureCount: 0,
    };
  }

  // Expand all mentions in parallel
  const expansions: MentionExpansion[] = [];
  for (let i = 0; i < mentions.length; i += 3) {
    context.signal?.throwIfAborted();
    expansions.push(
      ...(await Promise.all(
        mentions.slice(i, i + 3).map((mention) => expandMention(mention, context, options))
      ))
    );
  }

  // Build the expanded text by replacing mentions with their content
  // We need to process from end to start to preserve positions
  const sortedExpansions = [...expansions].sort((a, b) => b.mention.start - a.mention.start);

  let expandedText = text;
  for (const expansion of sortedExpansions) {
    const { mention, content, success } = expansion;
    const replacement = success
      ? `\n${content}\n`
      : `[Error expanding ${mention.raw}: ${expansion.error}]`;
    expandedText =
      expandedText.slice(0, mention.start) + replacement + expandedText.slice(mention.end);
  }

  // Count successes and failures
  const successCount = expansions.filter((e) => e.success).length;
  const failureCount = expansions.length - successCount;

  return {
    originalText: text,
    expandedText: expandedText.trim(),
    expansions,
    successCount,
    failureCount,
  };
}

/**
 * Get a preview of what a mention would expand to (first N chars).
 *
 * @param mention - The mention to preview
 * @param context - Expansion context
 * @param maxLength - Maximum preview length (default: 200)
 * @returns Promise resolving to a preview string
 */
export async function previewMention(
  mention: Mention,
  context: MentionExpansionContext,
  maxLength: number = 200
): Promise<string> {
  const expansion = await expandMention(mention, context, {
    maxContentLength: maxLength,
    includeMetadata: false,
  });

  if (!expansion.success) {
    return `[Error: ${expansion.error}]`;
  }

  return expansion.content;
}
