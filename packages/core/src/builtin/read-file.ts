/**
 * Read File Tool
 *
 * Reads file contents with optional line range support.
 * Implements path security to prevent traversal attacks.
 *
 * @module builtin/read-file
 */

import { constants, createReadStream } from "node:fs";
import { type FileHandle, open, readFile, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, parse, relative, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { z } from "zod";

import { ProtectedFilesManager } from "../permission/protected-files.js";
import { Semaphore } from "../tool/batch.js";
import { defineTool, fail, ok } from "../types/index.js";
import { detectMimeTypeFromExtension, readImageFile } from "../vision/utils.js";
import { isWithinWorkingDir, validatePath } from "./utils/index.js";
import { TruncatedOutputManager } from "./utils/shell-helpers.js";

/**
 * Maximum file size allowed for reading (500KB).
 * Files larger than this will be rejected to prevent context overflow.
 */
const MAX_FILE_SIZE_BYTES = 500 * 1024;

/**
 * File size threshold for emitting a warning (100KB).
 * Files larger than this will include a warning in the output.
 */
const WARNING_FILE_SIZE_BYTES = 100 * 1024;

/**
 * Rough token estimation factor (characters per token).
 * Used to provide a token count estimate for the LLM.
 */
const CHARS_PER_TOKEN = 4;

const documentSlots = new Semaphore(2);

export async function extractDocument(
  path: string,
  format: string,
  signal: AbortSignal,
  file?: FileHandle
): Promise<string> {
  await documentSlots.acquire(signal);
  try {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./document-worker.mjs", import.meta.url), {
      workerData: { path, format, file },
      transferList: file ? [file] : [],
      resourceLimits: { maxOldGenerationSizeMb: 192 },
      execArgv: [],
    });
    try {
      return await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Document extraction timed out.")), 30_000);
        const onAbort = () => reject(new Error("Document extraction cancelled."));
        signal.addEventListener("abort", onAbort, { once: true });
        worker.once("exit", () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          reject(new Error("Document reader exited before returning text."));
        });
        worker.once("error", reject);
        worker.once("message", (message: { text?: string; error?: string }) => {
          if (message.text !== undefined) resolve(message.text);
          else reject(new Error(message.error ?? "Document extraction failed."));
        });
      });
    } finally {
      await worker.terminate();
    }
  } finally {
    documentSlots.release();
  }
}

const protectedFiles = new ProtectedFilesManager();

function isSelectableExternalFile(path: string): boolean {
  if (TruncatedOutputManager.contains(path)) return false;
  const local = relative(parse(path).root, path);
  return (
    !protectedFiles.isProtected(local) &&
    (process.platform === "win32"
      ? !path.startsWith("\\\\") && !local.includes(":")
      : !/^\/(?:proc|sys|dev)(?:\/|$)/u.test(path))
  );
}

async function openExternalFile(
  path: string,
  approve: (path: string, signal: AbortSignal) => Promise<boolean>,
  signal: AbortSignal
) {
  if (!isSelectableExternalFile(path)) throw new Error("External file access denied.");
  const canonical = await realpath(path);
  if (!isSelectableExternalFile(canonical)) throw new Error("External file access denied.");
  const before = await stat(canonical, { bigint: true });
  if (!before.isFile()) throw new Error("Select a regular file for external read access.");
  if (!(await approve(canonical, signal))) throw new Error("External file access denied.");
  signal.throwIfAborted();
  const file = await open(
    canonical,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  );
  try {
    const opened = await file.stat({ bigint: true });
    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      (await realpath(path)) !== canonical
    )
      throw new Error("The selected file changed while requesting approval.");
    return { file, canonical };
  } catch (error) {
    await file.close();
    throw error;
  }
}

export function decodeText(bytes: Buffer | string): string {
  if (typeof bytes === "string") return bytes;
  if (bytes.includes(0))
    throw new Error("Binary file. Attach this file using a supported document or image format.");
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error("This file is not UTF-8 text.");
  }
}

/**
 * Result type for file size check
 */
type FileSizeCheckResult = { ok: true; warning?: string } | { ok: false; error: string };

/**
 * Check file size before reading to prevent context overflow.
 * Returns an error if file exceeds MAX_FILE_SIZE_BYTES,
 * or a warning if file exceeds WARNING_FILE_SIZE_BYTES.
 *
 * @param fileSizeBytes - Size from the validated file or open capture handle
 */
function checkFileSize(fileSizeBytes: number): FileSizeCheckResult {
  if (fileSizeBytes > MAX_FILE_SIZE_BYTES) {
    return {
      ok: false,
      error:
        `File too large: ${(fileSizeBytes / 1024).toFixed(1)}KB exceeds limit of ${MAX_FILE_SIZE_BYTES / 1024}KB. ` +
        `Consider reading a specific line range with startLine/endLine parameters.`,
    };
  }

  const warning =
    fileSizeBytes > WARNING_FILE_SIZE_BYTES
      ? `Warning: Large file (${(fileSizeBytes / 1024).toFixed(1)}KB). Consider reading specific sections.`
      : undefined;

  return { ok: true, warning };
}

/** Count LF delimiters while retaining at most one bounded requested page. */
async function readLargeRange(
  path: string,
  start: number,
  end: number,
  signal: AbortSignal,
  file?: FileHandle
) {
  const chunks: Buffer[] = [];
  let line = 1;
  let bytes = 0;
  const stream = file
    ? file.createReadStream({ signal, autoClose: false })
    : createReadStream(path, { signal });
  for await (const part of stream) {
    const chunk = part as Buffer;
    if (chunk.includes(0)) throw new Error("Binary file cannot be read as text.");
    let pos = 0;
    while (pos < chunk.length) {
      const lf = chunk.indexOf(10, pos);
      const limit = lf < 0 ? chunk.length : lf + 1;
      if (line >= start && line <= end) {
        const slice = chunk.subarray(pos, line === end && lf >= 0 ? lf : limit);
        bytes += slice.length;
        if (bytes > MAX_FILE_SIZE_BYTES)
          throw new Error("Requested range is too large. Select fewer lines.");
        chunks.push(slice);
      }
      if (lf >= 0) line++;
      pos = limit;
    }
  }
  return { totalLines: line, content: Buffer.concat(chunks, bytes).toString("utf8") };
}

/**
 * Result type for line range validation
 */
type LineRangeResult =
  | { ok: true; startLine: number; endLine: number }
  | { ok: false; error: string };

/**
 * Validate and normalize line range parameters.
 *
 * @param startLine - Optional start line (1-indexed)
 * @param endLine - Optional end line (1-indexed)
 * @param totalLines - Total number of lines in the file
 * @returns Validated line range or error
 */
function validateLineRange(
  startLine: number | undefined,
  endLine: number | undefined,
  totalLines: number
): LineRangeResult {
  const start = startLine ?? 1;
  let end = endLine ?? totalLines;

  if (start > totalLines) {
    return { ok: false, error: `Start line ${start} exceeds file length (${totalLines} lines)` };
  }

  if (end > totalLines) {
    end = totalLines;
  }

  if (start > end) {
    return { ok: false, error: `Start line (${start}) cannot be greater than end line (${end})` };
  }

  return { ok: true, startLine: start, endLine: end };
}

/**
 * Result type for lineRange string parsing
 */
type ParsedLineRange = { ok: true; start: number; end: number } | { ok: false; error: string };

/**
 * Parse a line range string like "100-250" into start and end numbers.
 *
 * @param range - Line range string in format "start-end" (e.g., "100-250")
 * @returns Parsed line range or error
 *
 * @example
 * parseLineRange("100-250") // { ok: true, start: 100, end: 250 }
 * parseLineRange("1-100")   // { ok: true, start: 1, end: 100 }
 * parseLineRange("invalid") // { ok: false, error: "..." }
 */
function parseLineRange(range: string): ParsedLineRange {
  const match = range.match(/^(\d+)-(\d+)$/);
  if (!match?.[1] || !match[2]) {
    return {
      ok: false,
      error: `Invalid line range format: "${range}". Use format like "100-250" (start-end).`,
    };
  }

  const start = parseInt(match[1], 10);
  const end = parseInt(match[2], 10);

  if (start < 1) {
    return { ok: false, error: `Line range start must be positive, got ${start}` };
  }

  if (end < start) {
    return { ok: false, error: `Line range end (${end}) cannot be less than start (${start})` };
  }

  return { ok: true, start, end };
}

/**
 * Schema for read_file tool parameters
 */
export const readFileParamsSchema = z.object({
  /** File path to read (relative to working directory or absolute) */
  path: z.string().describe("The path to the file to read"),
  /** Optional start line (1-indexed, inclusive) */
  startLine: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Start line number (1-indexed, inclusive)"),
  /** Optional end line (1-indexed, inclusive) */
  endLine: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("End line number (1-indexed, inclusive)"),
  /** Alternative line range as string (takes precedence over startLine/endLine) */
  lineRange: z
    .string()
    .optional()
    .describe(
      'Line range as string, e.g., "100-250" (lines 100 to 250). Alternative to startLine/endLine.'
    ),
});

/** Inferred type for read_file parameters */
export type ReadFileParams = z.infer<typeof readFileParamsSchema>;

/** Output type for read_file tool */
export interface ReadFileOutput {
  image?: { type: "image"; data: string; mimeType: string };
  /** The file content (or specified line range) */
  content: string;
  /** The resolved path that was read */
  path: string;
  /** Total number of lines in the file */
  totalLines: number;
  /** Start line that was read (1-indexed) */
  startLine: number;
  /** End line that was read (1-indexed) */
  endLine: number;
  /** Estimated token count (chars/4) for context budgeting */
  estimatedTokens?: number;
  /** Warning message if file is large but still readable */
  warning?: string;
  /** Lines read range (for pagination clarity) */
  linesRead: { start: number; end: number };
  /** Whether there are more lines after the current read range */
  hasMoreLines: boolean;
  /** Next start line for pagination (only present if hasMoreLines is true) */
  nextStartLine?: number;
}

/**
 * Read file tool implementation
 *
 * Reads file contents with optional line range support.
 * Uses path security validation to prevent directory traversal attacks.
 *
 * @example
 * ```typescript
 * // Read entire file
 * const result = await readFileTool.execute(
 *   { path: "src/index.ts" },
 *   ctx
 * );
 *
 * // Read specific line range
 * const result = await readFileTool.execute(
 *   { path: "src/index.ts", startLine: 10, endLine: 20 },
 *   ctx
 * );
 * ```
 */
export const readFileTool = defineTool<typeof readFileParamsSchema, ReadFileOutput>({
  name: "read_file",
  description:
    "Read a file or selected lines. An absolute file outside the workspace requires explicit approval. " +
    'Use lineRange (e.g., "100-250") or startLine/endLine for partial reads. ' +
    "Output includes pagination hints (nextStartLine) for continuing to read large files.",
  parameters: readFileParamsSchema,
  kind: "read",
  category: "filesystem",

  async execute(input, ctx) {
    // Check for cancellation
    if (ctx.abortSignal.aborted) {
      return fail("Operation was cancelled");
    }

    // Validate path security
    const pathResult = validatePath(input.path, ctx.workingDir);
    const requested = resolve(ctx.workingDir, input.path);
    const shellOutput =
      TruncatedOutputManager.contains(requested) ||
      (pathResult.valid && TruncatedOutputManager.contains(pathResult.sanitizedPath));
    const external =
      !shellOutput &&
      ctx.approveExternalRead &&
      isAbsolute(input.path) &&
      !isWithinWorkingDir(requested, ctx.workingDir)
        ? ctx.approveExternalRead
        : undefined;
    if (!shellOutput && !pathResult.valid && !external)
      return fail(pathResult.error ?? "Path traversal not allowed");

    let resolvedPath = shellOutput ? requested : pathResult.sanitizedPath;
    let file: FileHandle | undefined;

    try {
      // Check file size before reading (T076 - prevent context overflow)
      if (shellOutput) {
        try {
          file = await TruncatedOutputManager.openCapture(requested, ctx.sessionId);
        } catch {
          return fail("Shell output is unavailable for this session.");
        }
      }
      if (external) {
        const approved = await openExternalFile(requested, external, ctx.abortSignal);
        file = approved.file;
        resolvedPath = approved.canonical;
      }
      const fileInfo = await (file ? file.stat() : stat(resolvedPath));
      if (!fileInfo.isFile()) return fail("Select a regular file to read.");
      const sizeCheck = checkFileSize(fileInfo.size);
      // Determine effective start/end (lineRange takes precedence)
      let effectiveStart = input.startLine;
      let effectiveEnd = input.endLine;

      if (input.lineRange) {
        const parsed = parseLineRange(input.lineRange);
        if (!parsed.ok) {
          return fail(parsed.error);
        }
        effectiveStart = parsed.start;
        effectiveEnd = parsed.end;
      }

      const format = extname(resolvedPath).toLowerCase();
      if (!shellOutput && detectMimeTypeFromExtension(resolvedPath)) {
        const { data, metadata } = await readImageFile(resolvedPath, 5 * 1024 * 1024, file);
        return ok({
          path: resolvedPath,
          content: "Image attachment",
          image: { type: "image", data, mimeType: metadata.mimeType },
          totalLines: 1,
          startLine: 1,
          endLine: 1,
          linesRead: { start: 1, end: 1 },
          hasMoreLines: false,
        });
      }
      const document = !shellOutput && [".pdf", ".docx", ".xlsx"].includes(format);
      let totalLines: number;
      let selectedContent: string;
      if (!document && !sizeCheck.ok) {
        if (effectiveStart === undefined && effectiveEnd === undefined)
          return fail(sizeCheck.error);
        effectiveStart ??= 1;
        effectiveEnd ??= effectiveStart + 499;
        const range = await readLargeRange(
          resolvedPath,
          effectiveStart,
          effectiveEnd,
          ctx.abortSignal,
          file
        );
        totalLines = range.totalLines;
        selectedContent = range.content;
      } else {
        const text = document
          ? await extractDocument(resolvedPath, format, ctx.abortSignal, file)
          : decodeText(file ? await file.readFile() : await readFile(resolvedPath));
        if (document && text.length > MAX_FILE_SIZE_BYTES && effectiveEnd === undefined)
          effectiveEnd = (effectiveStart ?? 1) + 499;
        const lines = text.split("\n");
        totalLines = lines.length;
        if (document && effectiveEnd !== undefined)
          effectiveEnd = Math.min(lines.length, effectiveEnd);
        selectedContent = lines.slice((effectiveStart ?? 1) - 1, effectiveEnd).join("\n");
        if (document && selectedContent.length > MAX_FILE_SIZE_BYTES)
          return fail("Requested document section is too large. Select fewer lines.");
      }

      // Validate and normalize line range
      const lineRange = validateLineRange(effectiveStart, effectiveEnd, totalLines);
      if (!lineRange.ok) {
        return fail(lineRange.error);
      }

      // Calculate token estimate for context budgeting
      const estimatedTokens = Math.ceil(selectedContent.length / CHARS_PER_TOKEN);

      // Calculate pagination hints
      const hasMoreLines = lineRange.endLine < totalLines;

      return ok({
        content: selectedContent,
        path: resolvedPath,
        totalLines,
        startLine: lineRange.startLine,
        endLine: lineRange.endLine,
        estimatedTokens,
        ...(sizeCheck.ok && sizeCheck.warning && { warning: sizeCheck.warning }),
        // Pagination hints
        linesRead: { start: lineRange.startLine, end: lineRange.endLine },
        hasMoreLines,
        ...(hasMoreLines && { nextStartLine: lineRange.endLine + 1 }),
      });
    } catch (error) {
      if (error instanceof Error) {
        const nodeError = error as NodeJS.ErrnoException;
        if (nodeError.code === "ENOENT") {
          return fail(`File not found: ${input.path}`);
        }
        if (nodeError.code === "EACCES") {
          return fail(`Access denied: ${input.path}`);
        }
        if (nodeError.code === "EISDIR") {
          return fail(`Path is a directory, not a file: ${input.path}`);
        }
        return fail(`Failed to read file: ${error.message}`);
      }
      return fail("Unknown error occurred while reading file");
    } finally {
      if (file && file.fd !== -1) await file.close();
    }
  },

  shouldConfirm(_input, _ctx) {
    // Read operations don't need confirmation
    return false;
  },
});
