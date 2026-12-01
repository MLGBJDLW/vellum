import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { killProcessTree } from "@vellum/sandbox";
import { createMessageConnection, type MessageConnection } from "vscode-jsonrpc";
import { StreamMessageReader, StreamMessageWriter } from "vscode-jsonrpc/node";
import type {
  CallHierarchyIncomingCall,
  CallHierarchyItem,
  CallHierarchyOutgoingCall,
  CodeAction,
  CompletionItem,
  Diagnostic,
  DocumentSymbol,
  Hover,
  InitializeParams,
  InitializeResult,
  Location,
  SymbolInformation,
  TextEdit,
  WorkspaceEdit,
} from "vscode-languageserver-protocol";
import { timeoutError } from "./error-utils.js";
import { ConnectionClosedError, InitFailedError } from "./errors.js";
import type { LspConnection, LspServerCapabilities } from "./types.js";

export interface LanguageClientOptions {
  serverId: string;
  name: string;
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  rootPath: string;
  rootUri: string;
  initializationOptions?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  languageId?: string;
  requestTimeoutMs?: number;
}

interface DiagnosticsWaiter {
  resolve: (diags: Diagnostic[]) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
  /** Flag to prevent race between timeout and resolve */
  settled: boolean;
}

export class LanguageClient implements LspConnection {
  readonly serverId: string;
  readonly root: string;
  readonly openFiles = new Map<string, number>();
  private readonly fileHashes = new Map<string, string>();
  readonly diagnosticsCache = new Map<string, readonly Diagnostic[]>();

  private readonly options: LanguageClientOptions;
  private serverProcess: ChildProcessWithoutNullStreams | null = null;
  private connection?: MessageConnection;
  private initializedInternal = false;
  private capabilitiesInternal: LspServerCapabilities = {
    hoverProvider: false,
    definitionProvider: false,
    implementationProvider: false,
    referencesProvider: false,
    documentSymbolProvider: false,
    workspaceSymbolProvider: false,
    callHierarchyProvider: false,
    diagnosticProvider: false,
    codeActionProvider: false,
    renameProvider: false,
    documentFormattingProvider: false,
  };
  private diagnosticsWaiters = new Map<string, DiagnosticsWaiter[]>();
  private closed = false;
  private startPromise?: Promise<void>;
  private processClosed?: Promise<void>;
  private shutdownPromise?: Promise<void>;

  constructor(options: LanguageClientOptions) {
    this.options = options;
    this.serverId = options.serverId;
    this.root = options.rootPath;
  }

  get rpcConnection(): MessageConnection {
    if (!this.connection || this.closed || !this.initializedInternal) {
      throw new ConnectionClosedError(this.serverId);
    }
    return this.connection;
  }

  get initialized(): boolean {
    return this.initializedInternal;
  }

  get capabilities(): LspServerCapabilities {
    return this.capabilitiesInternal;
  }

  get pid(): number | undefined {
    return this.serverProcess?.pid;
  }

  start(): Promise<void> {
    if (this.closed) return Promise.reject(new ConnectionClosedError(this.serverId));
    this.startPromise ??= this.startProcess();
    return this.startPromise;
  }

  private async startProcess(): Promise<void> {
    const { command, args = [], cwd, env } = this.options;
    this.serverProcess = spawn(command, args, {
      cwd,
      env: {
        ...process.env,
        ...env,
      },
      stdio: "pipe",
      // Windows package-manager commands may be .cmd shims. Native executables
      // must receive their original argument vector, including spaces and quotes.
      shell: process.platform === "win32" && !/\.(?:exe|com)$/i.test(command),
    });

    const stdout = this.serverProcess.stdout;
    const stdin = this.serverProcess.stdin;

    if (!stdout || !stdin) {
      throw new InitFailedError(this.serverId, new Error("Missing stdio streams"));
    }

    const connection = createMessageConnection(
      new StreamMessageReader(stdout),
      new StreamMessageWriter(stdin)
    );

    this.connection = connection;
    this.processClosed = new Promise((resolve) =>
      this.serverProcess?.once("close", () => resolve())
    );
    connection.onClose(() => {
      this.closed = true;
      this.initializedInternal = false;
      this.rejectPendingDiagnostics(new ConnectionClosedError(this.serverId));
      // vscode-jsonrpc rejects outstanding requests on dispose, not on close.
      connection.dispose();
    });
    this.bindNotifications(connection);
    connection.listen();

    // Fix: Early exit detection to prevent write-after-destroy race condition
    let processExitedEarly = false;
    let earlyExitCode: number | null = null;
    let earlyExitError = "";

    // Capture stderr for better error messages
    this.serverProcess.stderr?.on("data", (chunk: Buffer) => {
      if (!this.initializedInternal)
        earlyExitError = (earlyExitError + chunk.toString()).slice(-8192);
    });

    this.serverProcess.on("exit", (code) => {
      this.closed = true;
      processExitedEarly = true;
      earlyExitCode = code;
      this.rejectPendingDiagnostics(new ConnectionClosedError(this.serverId, code ?? undefined));
    });

    this.serverProcess.on("error", (err: Error) => {
      processExitedEarly = true;
      earlyExitError = err.message;
    });

    try {
      // Wait one tick to allow process state to stabilize
      await new Promise((resolve) => setImmediate(resolve));

      // Check if process exited before initialize()
      if (processExitedEarly || this.serverProcess.exitCode !== null) {
        const errorMsg =
          earlyExitError.trim() ||
          `Server exited with code ${earlyExitCode ?? this.serverProcess.exitCode}`;
        throw new InitFailedError(this.serverId, new Error(errorMsg));
      }

      const initResult = await this.initialize(connection);
      if (this.closed) throw new ConnectionClosedError(this.serverId);
      this.capabilitiesInternal = this.extractCapabilities(initResult);
      this.initializedInternal = true;
    } catch (error) {
      await this.shutdown();
      // Enhance error with early exit info if available
      if (error instanceof InitFailedError) {
        throw error;
      }
      const enhancedMsg = earlyExitError.trim()
        ? `${error instanceof Error ? error.message : String(error)} (stderr: ${earlyExitError.trim()})`
        : undefined;
      throw new InitFailedError(
        this.serverId,
        enhancedMsg
          ? new Error(enhancedMsg)
          : error instanceof Error
            ? error
            : new Error(String(error))
      );
    }
  }

  async touchFile(filePath: string): Promise<void> {
    await this.syncDocument(filePath, await readFile(filePath, "utf-8"));
  }

  private async syncDocument(filePath: string, text: string): Promise<number> {
    this.ensureReady();
    const uri = documentUri(filePath);
    const digest = createHash("sha256").update(text).digest("hex");
    if (this.fileHashes.get(uri) === digest) return this.openFiles.get(uri) ?? 0;
    const version = (this.openFiles.get(uri) ?? 0) + 1;
    this.diagnosticsCache.delete(uri);

    const opening = !this.openFiles.has(uri);
    const written = opening
      ? this.rpcConnection.sendNotification("textDocument/didOpen", {
          textDocument: {
            uri,
            languageId: this.options.languageId ?? guessLanguageId(filePath),
            version,
            text,
          },
        })
      : this.rpcConnection.sendNotification("textDocument/didChange", {
          textDocument: { uri, version },
          contentChanges: [{ text }],
        });
    // Reserve the version before awaiting so parallel changes keep their send order.
    this.openFiles.set(uri, version);
    this.fileHashes.set(uri, digest);
    try {
      await written;
    } catch (error) {
      if (this.openFiles.get(uri) === version) {
        this.fileHashes.delete(uri);
        if (opening) this.openFiles.delete(uri);
      }
      throw error;
    }
    return version;
  }

  /** Only compare against diagnostics published for the exact pre-edit text. */
  async errorsAfterWrite(filePath: string, before: string | undefined, after: string) {
    const uri = documentUri(filePath);
    const baseline =
      before === undefined
        ? []
        : this.fileHashes.get(uri) === createHash("sha256").update(before).digest("hex")
          ? this.diagnosticsCache.get(uri)
          : undefined;
    const version = await this.syncDocument(filePath, after);
    const diagnostics = await this.waitForDiagnostics(filePath, 2500);
    if (this.openFiles.get(uri) !== version) return [];
    // Ignore line shifts. A multiset still captures repeated occurrences of the same error.
    const key = (item: Diagnostic) => JSON.stringify([item.source, item.code, item.message]);
    const previous = new Map<string, number>();
    for (const item of baseline ?? []) {
      if (item.severity === 1) previous.set(key(item), (previous.get(key(item)) ?? 0) + 1);
    }
    return diagnostics.flatMap((item) => {
      if (item.severity !== 1) return [];
      const id = key(item);
      const count = previous.get(id) ?? 0;
      if (count) {
        previous.set(id, count - 1);
        return [];
      }
      return [
        {
          status: baseline ? ("new" as const) : ("current" as const),
          line: item.range.start.line + 1,
          column: item.range.start.character + 1,
          source: item.source ?? this.serverId,
          code: item.code,
          message: item.message,
        },
      ];
    });
  }

  async closeFile(filePath: string): Promise<void> {
    this.ensureReady();
    const uri = documentUri(filePath);
    if (this.openFiles.has(uri)) {
      const written = this.rpcConnection.sendNotification("textDocument/didClose", {
        textDocument: { uri },
      });
      this.openFiles.delete(uri);
      this.fileHashes.delete(uri);
      this.diagnosticsCache.delete(uri);
      await written;
    }
  }

  async waitForDiagnostics(filePath: string, timeoutMs = 3000): Promise<Diagnostic[]> {
    this.ensureReady();
    const uri = documentUri(filePath);
    const cached = this.diagnosticsCache.get(uri);
    if (cached) return [...cached];

    return new Promise<Diagnostic[]>((resolve, reject) => {
      const waiter: DiagnosticsWaiter = {
        resolve,
        reject,
        timeout: undefined as unknown as ReturnType<typeof setTimeout>,
        settled: false,
      };
      waiter.timeout = setTimeout(() => {
        if (waiter.settled) return;
        waiter.settled = true;
        this.removeDiagnosticsWaiter(uri, resolve, reject);
        reject(timeoutError(this.serverId, "textDocument/publishDiagnostics", timeoutMs));
      }, timeoutMs);

      const waiters = this.diagnosticsWaiters.get(uri) ?? [];
      waiters.push(waiter);
      this.diagnosticsWaiters.set(uri, waiters);
    });
  }

  async hover(filePath: string, line: number, character: number): Promise<Hover | null> {
    return this.sendRequest("textDocument/hover", {
      textDocument: { uri: documentUri(filePath) },
      position: { line, character },
    });
  }

  async definition(filePath: string, line: number, character: number): Promise<Location[]> {
    return this.sendRequest("textDocument/definition", {
      textDocument: { uri: documentUri(filePath) },
      position: { line, character },
    });
  }

  async implementation(filePath: string, line: number, character: number): Promise<Location[]> {
    return this.sendRequest("textDocument/implementation", {
      textDocument: { uri: documentUri(filePath) },
      position: { line, character },
    });
  }

  async references(
    filePath: string,
    line: number,
    character: number,
    includeDeclaration = false
  ): Promise<Location[]> {
    return this.sendRequest("textDocument/references", {
      textDocument: { uri: documentUri(filePath) },
      position: { line, character },
      context: { includeDeclaration },
    });
  }

  async documentSymbol(filePath: string): Promise<DocumentSymbol[]> {
    return this.sendRequest("textDocument/documentSymbol", {
      textDocument: { uri: documentUri(filePath) },
    });
  }

  async workspaceSymbol(query: string): Promise<SymbolInformation[]> {
    return this.sendRequest("workspace/symbol", { query });
  }

  async incomingCalls(
    filePath: string,
    line: number,
    character: number
  ): Promise<CallHierarchyIncomingCall[]> {
    const items = await this.sendRequest<CallHierarchyItem[] | null>(
      "textDocument/prepareCallHierarchy",
      {
        textDocument: { uri: documentUri(filePath) },
        position: { line, character },
      }
    );

    if (!items || items.length === 0) return [];
    return this.sendRequest("callHierarchy/incomingCalls", {
      item: items[0],
    });
  }

  async outgoingCalls(
    filePath: string,
    line: number,
    character: number
  ): Promise<CallHierarchyOutgoingCall[]> {
    const items = await this.sendRequest<CallHierarchyItem[] | null>(
      "textDocument/prepareCallHierarchy",
      {
        textDocument: { uri: documentUri(filePath) },
        position: { line, character },
      }
    );

    if (!items || items.length === 0) return [];
    return this.sendRequest("callHierarchy/outgoingCalls", {
      item: items[0],
    });
  }

  async codeActions(
    filePath: string,
    startLine: number,
    startChar: number,
    endLine: number,
    endChar: number
  ): Promise<CodeAction[]> {
    return this.sendRequest("textDocument/codeAction", {
      textDocument: { uri: documentUri(filePath) },
      range: {
        start: { line: startLine, character: startChar },
        end: { line: endLine, character: endChar },
      },
      context: { diagnostics: [] },
    });
  }

  async formatDocument(filePath: string): Promise<TextEdit[]> {
    return this.sendRequest("textDocument/formatting", {
      textDocument: { uri: documentUri(filePath) },
      options: { tabSize: 2, insertSpaces: true },
    });
  }

  async rename(
    filePath: string,
    line: number,
    character: number,
    newName: string
  ): Promise<WorkspaceEdit | null> {
    return this.sendRequest("textDocument/rename", {
      textDocument: { uri: documentUri(filePath) },
      position: { line, character },
      newName,
    });
  }

  async completion(filePath: string, line: number, character: number): Promise<CompletionItem[]> {
    const result = await this.sendRequest("textDocument/completion", {
      textDocument: { uri: documentUri(filePath) },
      position: { line, character },
    });

    if (Array.isArray(result)) {
      return result as CompletionItem[];
    }

    if (result && typeof result === "object" && "items" in result) {
      return (result as { items: CompletionItem[] }).items;
    }

    return [];
  }

  shutdown(): Promise<void> {
    this.shutdownPromise ??= this.stop();
    return this.shutdownPromise;
  }

  private async stop(): Promise<void> {
    const connection = this.connection;
    const child = this.serverProcess;
    const graceful = this.initializedInternal && !this.closed;
    this.closed = true;
    this.initializedInternal = false;
    this.rejectPendingDiagnostics(new ConnectionClosedError(this.serverId));
    let exitTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (graceful && connection) {
        await this.sendRequest("shutdown", null, connection, 1500);
        await connection.sendNotification("exit");
        // Let the server finish its exit handler before forcibly stopping an unresponsive child.
        await Promise.race([
          this.processClosed,
          new Promise<void>((resolve) => {
            exitTimer = setTimeout(resolve, 1000);
          }),
        ]);
      }
    } finally {
      clearTimeout(exitTimer);
      connection?.dispose();
      if (child && child.exitCode === null && child.signalCode === null && !child.killed) {
        if (process.platform === "win32" && child.pid) await killProcessTree(child.pid);
        else child.kill();
      }
    }
  }

  isAlive(): boolean {
    return Boolean(this.serverProcess && !this.serverProcess.killed && !this.closed);
  }

  private ensureReady(): void {
    if (!this.initializedInternal || this.closed || !this.connection) {
      throw new ConnectionClosedError(this.serverId);
    }
  }

  private async initialize(connection: MessageConnection): Promise<InitializeResult> {
    const params: InitializeParams = {
      processId: process.pid,
      rootUri: this.options.rootUri,
      rootPath: this.options.rootPath,
      capabilities: { textDocument: { publishDiagnostics: { versionSupport: true } } },
      initializationOptions: this.options.initializationOptions,
      workspaceFolders: [
        {
          uri: this.options.rootUri,
          name: basename(this.options.rootPath),
        },
      ],
    };

    try {
      const result = await this.sendRequest("initialize", params, connection);
      await connection.sendNotification("initialized", {});
      if (this.options.settings) {
        await connection.sendNotification("workspace/didChangeConfiguration", {
          settings: this.options.settings,
        });
      }
      return result as InitializeResult;
    } catch (error) {
      throw new InitFailedError(this.serverId, error as Error);
    }
  }

  private extractCapabilities(result: InitializeResult): LspServerCapabilities {
    const caps = result.capabilities ?? {};
    return {
      hoverProvider: Boolean(caps.hoverProvider),
      definitionProvider: Boolean(caps.definitionProvider),
      implementationProvider: Boolean(caps.implementationProvider),
      referencesProvider: Boolean(caps.referencesProvider),
      documentSymbolProvider: Boolean(caps.documentSymbolProvider),
      workspaceSymbolProvider: Boolean(caps.workspaceSymbolProvider),
      callHierarchyProvider: Boolean(caps.callHierarchyProvider),
      diagnosticProvider: Boolean((caps as { diagnosticProvider?: boolean }).diagnosticProvider),
      codeActionProvider: Boolean(caps.codeActionProvider),
      renameProvider: Boolean(caps.renameProvider),
      documentFormattingProvider: Boolean(caps.documentFormattingProvider),
    };
  }

  private bindNotifications(connection: MessageConnection): void {
    connection.onNotification("textDocument/publishDiagnostics", (params) => {
      const {
        uri: publishedUri,
        diagnostics,
        version,
      } = params as {
        uri: string;
        diagnostics: Diagnostic[];
        version?: number;
      };
      // VS Code based servers percent-encode and lowercase the Windows drive.
      let uri: string;
      try {
        uri = documentUri(fileURLToPath(publishedUri));
      } catch {
        return;
      }
      if (
        typeof version === "number" &&
        this.openFiles.has(uri) &&
        version !== this.openFiles.get(uri)
      )
        return;
      this.diagnosticsCache.set(uri, diagnostics);
      const waiters = this.diagnosticsWaiters.get(uri);
      if (waiters) {
        for (const waiter of waiters) {
          if (waiter.settled) continue;
          waiter.settled = true;
          clearTimeout(waiter.timeout);
          waiter.resolve(diagnostics);
        }
        this.diagnosticsWaiters.delete(uri);
      }
    });
  }

  private removeDiagnosticsWaiter(
    uri: string,
    resolve: (diags: Diagnostic[]) => void,
    reject: (error: Error) => void
  ): void {
    const waiters = this.diagnosticsWaiters.get(uri);
    if (!waiters) return;
    const next = waiters.filter((waiter) => waiter.resolve !== resolve && waiter.reject !== reject);
    if (next.length > 0) {
      this.diagnosticsWaiters.set(uri, next);
    } else {
      this.diagnosticsWaiters.delete(uri);
    }
  }

  private rejectPendingDiagnostics(error: Error): void {
    for (const waiters of this.diagnosticsWaiters.values()) {
      for (const waiter of waiters) {
        if (waiter.settled) continue;
        waiter.settled = true;
        clearTimeout(waiter.timeout);
        waiter.reject(error);
      }
    }
    this.diagnosticsWaiters.clear();
  }

  // FIX: Properly cancel timeout on success to prevent memory leaks
  private async sendRequest<T>(
    method: string,
    params: unknown,
    connection: MessageConnection = this.rpcConnection,
    timeoutMs = this.options.requestTimeoutMs ?? 30_000
  ): Promise<T> {
    const requestPromise = connection.sendRequest(method, params) as Promise<T>;

    // FIX: Store timeout ID so we can clear it on success
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(timeoutError(this.serverId, method, timeoutMs));
      }, timeoutMs);
    });

    try {
      const result = await Promise.race([requestPromise, timeoutPromise]);
      // FIX: Clear timeout on success to prevent memory leak
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      return result;
    } catch (error) {
      // FIX: Also clear timeout on error (in case request failed before timeout)
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      throw error;
    }
  }
}

function documentUri(filePath: string): string {
  const uri = pathToFileURL(filePath).toString();
  return process.platform === "win32"
    ? uri.replace(/^file:\/\/\/([a-z]):/i, (_, drive: string) => `file:///${drive.toUpperCase()}:`)
    : uri;
}

function guessLanguageId(filePath: string): string {
  const ext = filePath.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "ts":
    case "tsx":
    case "mts":
    case "cts":
      return "typescript";
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return "javascript";
    case "py":
      return "python";
    case "go":
      return "go";
    case "rs":
      return "rust";
    default:
      return ext ?? "plaintext";
  }
}
