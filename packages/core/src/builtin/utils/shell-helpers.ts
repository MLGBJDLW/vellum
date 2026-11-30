/**
 * Shell Execution Helpers
 *
 * Provides cross-platform shell command execution with
 * timeout support, abort signals, and structured results.
 *
 * @module builtin/utils/shell-helpers
 */

import { type ChildProcess, spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { type BigIntStats, constants, realpathSync, type WriteStream } from "node:fs";
import * as fs from "node:fs/promises";
import { homedir, platform } from "node:os";
import * as path from "node:path";
import { finished } from "node:stream/promises";
import { StringDecoder } from "node:string_decoder";

import { killProcessTree, sanitizeEnvironment } from "@vellum/sandbox";
import { detectExecutionShell as detectShell } from "../../shell/execution.js";

export { detectShell, killProcessTree };

import { SANDBOX_UNAVAILABLE, type SandboxBackend, type SandboxConfig } from "@vellum/sandbox";
import type { ToolContext } from "../../types/tool.js";

/**
 * Options for shell command execution.
 */
export interface ShellOptions {
  /** Runtime session receiving a persisted shell result. */
  sessionId?: string;
  /** Working directory for the command */
  cwd?: string;

  /** Timeout in milliseconds (undefined = no timeout) */
  timeout?: number;

  /** AbortSignal for cancellation support */
  abortSignal?: AbortSignal;

  /** Environment variables to set */
  env?: Record<string, string>;

  /** Maximum buffer size for stdout/stderr in bytes (default: 10MB) */
  maxBuffer?: number;

  /** Shell to use (auto-detected if not specified) */
  shell?: string;

  /** Optional sandbox execution options */
  sandbox?: {
    enabled?: boolean;
    config?: SandboxConfig;
    backend?: SandboxBackend;
  };

  /** Callback for streaming stdout chunks (optional) */
  onStdout?: (chunk: string) => void;

  /** Callback for streaming stderr chunks (optional) */
  onStderr?: (chunk: string) => void;

  /** Run as background process (detached, non-blocking) */
  isBackground?: boolean;

  /**
   * If true, timeout resets on each stdout/stderr output (inactivity-based timeout).
   * If false (default), timeout is absolute from command start.
   */
  inactivityTimeout?: boolean;
}

/**
 * Result of a shell command execution.
 */
export interface ShellResult {
  /** Standard output from the command */
  stdout: string;

  /** Standard error from the command */
  stderr: string;

  /** Exit code of the process (null if killed by signal or background) */
  exitCode: number | null;

  /** Whether the process was killed (by timeout or abort) */
  killed: boolean;

  /** Signal that killed the process, if any */
  signal: NodeJS.Signals | null;

  /** Execution duration in milliseconds */
  duration: number;

  /** Whether stdout/stderr was truncated due to buffer limit */
  truncated?: boolean;

  /** Path to saved full output file when truncated */
  savedOutputPath?: string;

  /** Process ID (set for background processes) */
  pid?: number;

  /** Whether the process is running in background */
  isBackground?: boolean;
}

/** Default maximum buffer size: 10MB */
const DEFAULT_MAX_BUFFER = 10 * 1024 * 1024;

/**
 * Manages truncated output persistence.
 *
 * When shell output is truncated due to buffer limits, saves the full output
 * to a file for later inspection. Includes automatic cleanup of old files.
 */
export namespace TruncatedOutputManager {
  /** Default output directory */
  const DEFAULT_DIR = path.join(homedir(), ".vellum", "tool-output");
  function defaultCanonicalDir(): string {
    try {
      return path.join(realpathSync.native(homedir()), ".vellum", "tool-output");
    } catch {
      return DEFAULT_DIR;
    }
  }
  let canonicalDir = defaultCanonicalDir();

  /** Retention period for saved outputs (7 days) */
  const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

  /** Custom output directory (for testing/configuration) */
  let customDir: string | undefined;

  /**
   * Sets a custom output directory.
   * @param dir - Custom directory path, or undefined to use default
   */
  export function setOutputDir(dir: string | undefined): void {
    customDir = dir;
    canonicalDir = dir ? path.resolve(dir) : defaultCanonicalDir();
  }

  /**
   * Gets the current output directory.
   * @returns The configured output directory path
   */
  export function getOutputDir(): string {
    return customDir ?? DEFAULT_DIR;
  }

  /**
   * Ensures the output directory exists.
   * @returns Promise resolving to the directory path
   */
  async function ensureDir(): Promise<string> {
    const dir = getOutputDir();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await verifiedDirectory();
    return dir;
  }

  async function verifiedDirectory(): Promise<string> {
    const directory = path.resolve(getOutputDir());
    const expected = customDir
      ? path.join(await fs.realpath(path.dirname(directory)), path.basename(directory))
      : canonicalDir;
    if (path.relative(expected, await fs.realpath(directory)) !== "")
      throw new Error("Invalid shell output directory");
    canonicalDir = expected;
    return expected;
  }

  /**
   * Cleans up output files older than the retention period.
   * Runs asynchronously, errors are silently ignored.
   */
  export async function cleanup(): Promise<void> {
    try {
      const dir = await verifiedDirectory();
      const files = await fs.readdir(dir).catch(() => []);
      const now = Date.now();

      for (const file of files) {
        if (!file.startsWith("output-") || !file.endsWith(".txt")) {
          continue;
        }

        const filepath = path.join(dir, file);
        try {
          const stat = await fs.lstat(filepath);
          if (now - stat.mtimeMs > RETENTION_MS) {
            await fs.unlink(filepath);
          }
        } catch {
          // Ignore errors for individual files
        }
      }
    } catch {
      // Silently ignore cleanup errors
    }
  }

  /**
   * Saves truncated output content to a file.
   *
   * @param content - The full output content to save
   * @returns Promise resolving to the saved file path
   */
  export async function save(content: string): Promise<string> {
    const dir = await ensureDir();
    const filename = `output-${Date.now()}-${randomUUID()}.txt`;
    const filepath = path.join(dir, filename);

    await fs.writeFile(filepath, content, { encoding: "utf8", flag: "wx", mode: 0o600 });

    // Trigger cleanup in background (non-blocking)
    cleanup().catch(() => {});

    return filepath;
  }

  /** Stream output with backpressure instead of retaining an unbounded shadow copy. */
  export async function createCapture(): Promise<{
    stream: WriteStream;
    filepath: string;
    identity: string;
  }> {
    const dir = await ensureDir();
    const filepath = path.join(dir, `output-${Date.now()}-${randomUUID()}.txt`);
    const file = await fs.open(filepath, "wx", 0o600);
    try {
      const identity = fileIdentity(await file.stat({ bigint: true }));
      return { stream: file.createWriteStream(), filepath, identity };
    } catch (error) {
      await file.close();
      await fs.unlink(filepath).catch(() => {});
      throw error;
    }
  }

  function fileIdentity(stat: BigIntStats): string {
    return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
  }

  async function captureKey(directory: string, create = false): Promise<Buffer> {
    const keyDir = path.join(directory, ".ownership");
    const keyPath = path.join(keyDir, "key");
    if (
      create &&
      !(await fs.lstat(keyDir).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      }))
    ) {
      // Rename a populated directory so concurrent processes never observe a partial key.
      const temporary = await fs.mkdtemp(path.join(directory, ".ownership-"));
      const temporaryKey = path.join(temporary, "key");
      try {
        await fs.writeFile(temporaryKey, randomBytes(32), { flag: "wx", mode: 0o600 });
        try {
          await fs.rename(temporary, keyDir);
        } catch (error) {
          if (!(await fs.lstat(keyDir)).isDirectory()) throw error;
        }
      } finally {
        await fs.unlink(temporaryKey).catch(() => {});
        await fs.rmdir(temporary).catch(() => {});
      }
    }
    if (!(await fs.lstat(keyDir)).isDirectory())
      throw new Error("Invalid shell output key directory");
    const { file, stat } = await openRegular(keyPath);
    try {
      if (stat.size !== 32n) throw new Error("Invalid shell output key");
      return await file.readFile();
    } finally {
      await file.close();
    }
  }

  function signature(key: Buffer, sessionId: string, name: string, stat: BigIntStats): string {
    return createHmac("sha256", key)
      .update(
        JSON.stringify([
          sessionId,
          name,
          fileIdentity(stat),
          String(stat.size),
          String(stat.mtimeNs),
        ])
      )
      .digest("hex");
  }

  /** Authenticate the finished capture for this session without a per-file index. */
  export async function registerCapture(
    filepath: string,
    identity: string,
    sessionId: string
  ): Promise<string> {
    const stat = await fs.lstat(filepath, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || fileIdentity(stat) !== identity)
      throw new Error("Shell output changed");
    const directory = path.dirname(filepath);
    const name = path.basename(filepath, ".txt");
    const tag = signature(await captureKey(directory, true), sessionId, name, stat);
    const finalPath = path.join(directory, `${name}-${tag}.txt`);
    await fs.rename(filepath, finalPath);
    return finalPath;
  }

  /** Reserve the capture directory even when the workspace includes the user's home directory. */
  export function contains(filepath: string): boolean {
    return [getOutputDir(), canonicalDir].some((directory) => {
      const relative = path.relative(directory, filepath);
      return (
        relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
      );
    });
  }

  async function openRegular(filepath: string) {
    const before = await fs.lstat(filepath, { bigint: true });
    if (!before.isFile() || before.nlink !== 1n) throw new Error("Invalid shell output");
    const file = await fs.open(filepath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await file.stat({ bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n || fileIdentity(stat) !== fileIdentity(before))
        throw new Error("Shell output changed");
      return { file, stat };
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  /** Return a verified open handle. Callers never reopen the authorized pathname. */
  export async function openCapture(filepath: string, sessionId: string): Promise<fs.FileHandle> {
    const directory = path.resolve(getOutputDir());
    const name = path.basename(filepath);
    const match = /^(output-\d+-[0-9a-f-]{36})-([0-9a-f]{64})\.txt$/.exec(name);
    if (!sessionId || !match?.[1] || path.relative(directory, filepath) !== name) {
      throw new Error("Invalid shell output");
    }
    const expectedDirectory = await verifiedDirectory();
    const { file, stat } = await openRegular(path.join(expectedDirectory, name));
    try {
      const tag = signature(await captureKey(expectedDirectory), sessionId, match[1], stat);
      if (tag !== match[2]) throw new Error("Shell output unavailable to this session");
      return file;
    } catch (error) {
      await file.close();
      throw error;
    }
  }
}

/**
 * Executes a shell command with timeout and abort support.
 *
 * Features:
 * - Cross-platform (PowerShell on Windows, bash on Unix)
 * - Timeout support (kills process after N ms)
 * - AbortSignal for external cancellation
 * - Captures stdout, stderr, and exit code
 * - Returns structured result object
 *
 * @param command - The shell command to execute
 * @param options - Execution options
 * @returns Promise resolving to the execution result
 *
 * @example
 * ```typescript
 * // Basic usage
 * const result = await executeShell('echo "Hello"');
 * console.log(result.stdout); // "Hello\n"
 *
 * // With timeout
 * const result = await executeShell('sleep 10', { timeout: 1000 });
 * if (result.killed) {
 *   console.log('Command timed out');
 * }
 *
 * // With abort signal
 * const controller = new AbortController();
 * const promise = executeShell('long-running-command', {
 *   abortSignal: controller.signal
 * });
 * // Later: controller.abort();
 * ```
 */
export async function executeShell(
  command: string,
  options: ShellOptions = {}
): Promise<ShellResult> {
  const {
    cwd = process.cwd(),
    timeout,
    abortSignal,
    env,
    maxBuffer = DEFAULT_MAX_BUFFER,
    shell: customShell,
    sandbox,
    onStdout,
    onStderr,
    isBackground = false,
    inactivityTimeout = false,
  } = options;

  if (sandbox?.enabled) throw new Error(SANDBOX_UNAVAILABLE);

  const startTime = Date.now();
  if (abortSignal?.aborted) {
    return {
      stdout: "",
      stderr: "Operation aborted",
      exitCode: null,
      killed: true,
      signal: "SIGTERM",
      duration: 0,
    };
  }
  const { shell, shellArgs } = customShell
    ? { shell: customShell, shellArgs: ["-c"] }
    : detectShell();
  // Windows PowerShell 5.1 otherwise sends ASCII to native programs even in
  // UTF-8 terminals. Keep both pipe directions consistent with Node's decoder.
  const commandText = /(?:^|[/\\])(?:pwsh|powershell)(?:\.exe)?$/i.test(shell)
    ? `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false); ${command}`
    : command;

  // Background process: spawn detached, unref, return immediately
  if (isBackground) {
    const childProcess = spawn(shell, [...shellArgs, commandText], {
      cwd,
      env: sanitizeEnvironment({ ...process.env, ...env }),
      stdio: "ignore", // Detach all stdio
      detached: true,
      windowsHide: true,
    });

    return new Promise<ShellResult>((resolve) => {
      childProcess.once("error", (error) => {
        resolve({
          stdout: "",
          stderr: `Failed to start background process: ${error.message}`,
          exitCode: null,
          killed: false,
          signal: null,
          duration: Date.now() - startTime,
        });
      });
      childProcess.once("spawn", () => {
        if (abortSignal?.aborted && childProcess.pid) {
          void killProcessTree(childProcess.pid).then(
            () =>
              resolve({
                stdout: "",
                stderr: "Operation aborted during background startup",
                exitCode: null,
                killed: true,
                signal: "SIGTERM",
                duration: Date.now() - startTime,
              }),
            (error: unknown) => {
              childProcess.kill("SIGKILL");
              resolve({
                stdout: "",
                stderr: `Process-tree termination failed: ${error instanceof Error ? error.message : String(error)}`,
                exitCode: null,
                killed: true,
                signal: "SIGKILL",
                duration: Date.now() - startTime,
              });
            }
          );
          return;
        }
        childProcess.unref();
        resolve({
          stdout: `Background process started with PID: ${childProcess.pid}`,
          stderr: "",
          exitCode: null,
          killed: false,
          signal: null,
          duration: Date.now() - startTime,
          pid: childProcess.pid,
          isBackground: true,
        });
      });
    });
  }

  const capture = await TruncatedOutputManager.createCapture().catch(() => undefined);
  let captureFailed = false;
  const captureFinished = capture
    ? finished(capture.stream).catch(() => {
        captureFailed = true;
      })
    : Promise.resolve();

  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    const stdoutStreamDecoder = new StringDecoder("utf8");
    const stderrStreamDecoder = new StringDecoder("utf8");
    let killed = false;
    let termination: Promise<void> | undefined;
    let killSignal: NodeJS.Signals | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let childProcess: ChildProcess | undefined;
    let stdoutDroppedBytes = 0;
    let stderrDroppedBytes = 0;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let lastChannel = "";
    const resumeOutput = () => {
      childProcess?.stdout?.resume();
      childProcess?.stderr?.resume();
    };
    capture?.stream.on("drain", resumeOutput);
    capture?.stream.on("error", () => {
      captureFailed = true;
      resumeOutput();
    });
    const captureChunk = (channel: string, data: Buffer) => {
      if (!capture || captureFailed) return;
      if (channel !== lastChannel) {
        capture.stream.write(`\n=== ${channel} ===\n`);
        lastChannel = channel;
      }
      if (!capture.stream.write(data)) {
        childProcess?.stdout?.pause();
        childProcess?.stderr?.pause();
      }
    };
    const streamOutput = (callback: ((chunk: string) => void) | undefined, chunk: string) => {
      if (!callback || !chunk) return;
      try {
        callback(chunk);
      } catch {
        // A failed display observer must not crash the process or lose captured output.
      }
    };

    const terminationFailed = (error: unknown) => {
      stderr += `\nProcess-tree termination failed: ${error instanceof Error ? error.message : String(error)}`;
      childProcess?.kill("SIGKILL");
      childProcess?.stdout?.destroy();
      childProcess?.stderr?.destroy();
    };

    // Handle abort signal
    const abortHandler = () => {
      if (childProcess?.pid && !killed) {
        killed = true;
        killSignal = "SIGTERM";
        // Kill the entire process tree, not just the parent
        termination ??= killProcessTree(childProcess.pid).catch(terminationFailed);
      }
    };

    // Set up abort listener
    if (abortSignal) {
      if (abortSignal.aborted) {
        capture?.stream.end();
        void captureFinished.then(() => capture && fs.unlink(capture.filepath).catch(() => {}));
        // Already aborted before we started
        resolve({
          stdout: "",
          stderr: "Operation aborted",
          exitCode: null,
          killed: true,
          signal: "SIGTERM",
          duration: Date.now() - startTime,
        });
        return;
      }
      abortSignal.addEventListener("abort", abortHandler, { once: true });
    }

    // Spawn the process with detached: true to create a new process group
    // This allows killing the entire process tree on timeout/abort
    const isWindows = platform() === "win32";
    childProcess = spawn(shell, [...shellArgs, commandText], {
      cwd,
      env: sanitizeEnvironment({ ...process.env, ...env }),
      // This tool has no interactive input channel. Readers must receive EOF.
      stdio: ["ignore", "pipe", "pipe"],
      detached: !isWindows, // Unix: create new process group; Windows: handled by taskkill /t
      windowsHide: true,
    });

    // Helper to reset/set timeout (used for inactivity-based timeout)
    const resetTimeout = () => {
      if (timeout === undefined || timeout <= 0) return;
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        if (childProcess?.pid && !killed) {
          killed = true;
          killSignal = "SIGTERM";
          // Kill the entire process tree, not just the parent
          termination ??= killProcessTree(childProcess.pid).catch(terminationFailed);
        }
      }, timeout);
    };

    // Collect stdout and stream to callback
    childProcess.stdout?.on("data", (data: Buffer) => {
      const chunk = stdoutStreamDecoder.write(data);
      captureChunk("STDOUT", data);
      const kept = Math.min(data.length, Math.max(0, maxBuffer - stdoutBytes));
      if (kept > 0) stdout += stdoutDecoder.write(data.subarray(0, kept));
      stdoutBytes += kept;
      stdoutDroppedBytes += data.length - kept;
      // Stream chunk to callback if provided
      streamOutput(onStdout, chunk);
      // Reset timeout on output if inactivity mode is enabled
      if (inactivityTimeout) {
        resetTimeout();
      }
    });

    // Collect stderr and stream to callback
    childProcess.stderr?.on("data", (data: Buffer) => {
      const chunk = stderrStreamDecoder.write(data);
      captureChunk("STDERR", data);
      const kept = Math.min(data.length, Math.max(0, maxBuffer - stderrBytes));
      if (kept > 0) stderr += stderrDecoder.write(data.subarray(0, kept));
      stderrBytes += kept;
      stderrDroppedBytes += data.length - kept;
      // Stream chunk to callback if provided
      streamOutput(onStderr, chunk);
      // Reset timeout on output if inactivity mode is enabled
      if (inactivityTimeout) {
        resetTimeout();
      }
    });

    // Set up initial timeout
    if (timeout !== undefined && timeout > 0) {
      resetTimeout();
    }

    // Handle process exit
    childProcess.on("close", (exitCode, signal) => {
      // Clean up
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      if (abortSignal) {
        abortSignal.removeEventListener("abort", abortHandler);
      }

      // Do not manufacture a replacement character when the byte cap splits UTF-8.
      if (stdoutDroppedBytes === 0) stdout += stdoutDecoder.end();
      if (stderrDroppedBytes === 0) stderr += stderrDecoder.end();
      const stdoutTail = stdoutStreamDecoder.end();
      const stderrTail = stderrStreamDecoder.end();
      streamOutput(onStdout, stdoutTail);
      streamOutput(onStderr, stderrTail);

      // Check if output was truncated and append warning
      const totalDroppedBytes = stdoutDroppedBytes + stderrDroppedBytes;
      const truncated = totalDroppedBytes > 0;

      // Helper to finalize and resolve
      const finalizeResult = (savedPath?: string) => {
        if (truncated) {
          const bufferMB = maxBuffer / (1024 * 1024);
          const pathInfo = savedPath ? ` Full output saved to: ${savedPath}.` : "";
          const paging =
            savedPath && options.sessionId
              ? " Use read_file with startLine/endLine to page through it."
              : "";
          const warning = `\n[WARNING: Output truncated. Buffer limit is ${bufferMB}MB. ${totalDroppedBytes} bytes dropped.${pathInfo}${paging}]`;
          stdout += warning;
        }

        resolve({
          stdout,
          stderr,
          // When explicitly killed (timeout/abort), exit code should be null
          // Windows taskkill reports exit code 1, normalize to null for cross-platform consistency
          exitCode: killed ? null : exitCode,
          killed,
          signal: signal ?? killSignal,
          duration: Date.now() - startTime,
          truncated,
          savedOutputPath: savedPath,
        });
      };

      capture?.stream.end();
      void Promise.all([captureFinished, termination]).then(async () => {
        let savedPath = truncated && !captureFailed ? capture?.filepath : undefined;
        if (savedPath && capture && options.sessionId) {
          try {
            savedPath = await TruncatedOutputManager.registerCapture(
              savedPath,
              capture.identity,
              options.sessionId
            );
          } catch {
            savedPath = undefined;
          }
        }
        if (capture && !savedPath) await fs.unlink(capture.filepath).catch(() => {});
        finalizeResult(savedPath);
        if (savedPath) void TruncatedOutputManager.cleanup();
      });
    });

    // Handle spawn errors
    childProcess.on("error", (error) => {
      // Clean up
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      if (abortSignal) {
        abortSignal.removeEventListener("abort", abortHandler);
      }

      resolve({
        stdout,
        stderr: stderr || error.message,
        exitCode: null,
        killed: false,
        signal: null,
        duration: Date.now() - startTime,
      });
    });
  });
}

/**
 * Build sandbox options from a ToolContext.
 */
export function getSandboxOptions(ctx: ToolContext): ShellOptions["sandbox"] | undefined {
  // Approval presets govern tool access. An explicit isolation request must
  // never fall through to a host subprocess, including background commands.
  return ctx.sandboxConfig ? { enabled: true } : undefined;
}

/**
 * Checks if a shell result indicates successful execution.
 *
 * @param result - The shell result to check
 * @returns `true` if command succeeded (exit code 0, not killed)
 */
export function isShellSuccess(result: ShellResult): boolean {
  return result.exitCode === 0 && !result.killed;
}
