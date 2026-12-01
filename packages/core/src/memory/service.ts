import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import lockfile from "proper-lockfile";
import { validatePath } from "../builtin/utils/path-security.js";
import { importLegacyMemory } from "./legacy.js";

import {
  type MemoryConfig,
  MemoryConfigSchema,
  type MemoryEntry,
  MemoryEntrySchema,
  type MemoryEntryType,
  type ProjectMemory,
  ProjectMemorySchema,
} from "./types.js";

export interface IProjectMemoryService {
  initialize(projectPath: string, config?: Partial<MemoryConfig>): Promise<void>;
  close(): Promise<void>;

  getEntry(key: string): Promise<MemoryEntry | undefined>;
  setEntry(key: string, type: MemoryEntryType, content: string, sessionId?: string): Promise<void>;
  deleteEntry(key: string): Promise<boolean>;
  listEntries(filter?: MemoryEntryType): Promise<MemoryEntry[]>;

  clear(confirm: true): Promise<void>;
  export(): Promise<string>;
  import(json: string, merge?: boolean): Promise<void>;

  getStats(): Promise<{
    entryCount: number;
    byType: Record<MemoryEntryType, number>;
    totalSize: number;
    lastUpdated: Date;
  }>;

  buildContext(maxTokens?: number): Promise<string>;
}

export const DEFAULT_MEMORY_CONFIG: MemoryConfig = MemoryConfigSchema.parse({
  maxEntries: 100,
  maxEntrySize: 10_000,
  autoSummaryThreshold: 10,
  autoCleanup: false,
});

export class ProjectMemoryService implements IProjectMemoryService {
  private config: MemoryConfig = DEFAULT_MEMORY_CONFIG;
  private memoryFilePath = "";
  private memory: ProjectMemory | null = null;

  private root = "";
  private invalid = new Set<string>();

  constructor(private readonly scope: "project" | "personal" = "project") {}

  get path(): string {
    return this.memoryFilePath;
  }

  static pathFor(project: string, scope: "project" | "personal" = "project") {
    return scope === "personal"
      ? join(homedir(), ".vellum", "personal-memory.json")
      : resolve(project, ".vellum", "memory.json");
  }

  async initialize(projectPath: string, config?: Partial<MemoryConfig>): Promise<void> {
    this.config = MemoryConfigSchema.parse({ ...DEFAULT_MEMORY_CONFIG, ...config });
    this.memoryFilePath = ProjectMemoryService.pathFor(projectPath, this.scope);
    this.root = this.scope === "personal" ? homedir() : resolve(projectPath);
    this.memory = await this.loadFromDisk();
  }

  async close(): Promise<void> {
    // All mutations are committed before returning. A reader never overwrites a newer snapshot.
    this.memory = null;
  }

  async getEntry(key: string): Promise<MemoryEntry | undefined> {
    const memory = this.ensureInitialized();
    if (this.invalid.has(key)) throw new Error("Unreadable legacy memory record");
    return Object.hasOwn(memory.entries, key) ? memory.entries[key] : undefined;
  }

  async setEntry(
    key: string,
    type: MemoryEntryType,
    content: string,
    sessionId?: string
  ): Promise<void> {
    await this.upsertEntry(key, type, content, sessionId);
  }

  async upsertEntry(
    key: string,
    type: MemoryEntryType,
    content: string,
    sessionId?: string
  ): Promise<boolean> {
    if (content.length > this.config.maxEntrySize) {
      throw new Error(`Memory entry exceeds maxEntrySize (${this.config.maxEntrySize})`);
    }

    return this.mutate((memory) => {
      const now = new Date();
      const existing = Object.hasOwn(memory.entries, key) ? memory.entries[key] : undefined;

      const entry: MemoryEntry = MemoryEntrySchema.parse({
        key,
        type,
        content,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        metadata: {
          sessionId: sessionId ?? existing?.metadata?.sessionId,
          tags: existing?.metadata?.tags ?? [],
          importance: existing?.metadata?.importance ?? 0.5,
        },
      });

      memory.entries[key] = entry;
      memory.updatedAt = now;
      this.updateStats(memory, sessionId);
      this.applyCleanup(memory);
      return existing === undefined;
    });
  }

  async deleteEntry(key: string): Promise<boolean> {
    return this.mutate((memory) => {
      if (!Object.hasOwn(memory.entries, key)) {
        return false;
      }

      delete memory.entries[key];
      memory.updatedAt = new Date();
      this.updateStats(memory, memory.stats.lastSessionId);
      return true;
    });
  }

  listKeys(): string[] {
    return [...new Set([...Object.keys(this.ensureInitialized().entries), ...this.invalid])];
  }

  async listEntries(filter?: MemoryEntryType): Promise<MemoryEntry[]> {
    const memory = this.ensureInitialized();
    const entries = Object.values(memory.entries);
    const filtered = filter ? entries.filter((entry) => entry.type === filter) : entries;
    return filtered.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  }

  async clear(confirm: true): Promise<void> {
    if (!confirm) {
      throw new Error("Confirmation required to clear memory");
    }
    await this.mutate((memory) => {
      memory.entries = Object.create(null);
      memory.updatedAt = new Date();
      this.updateStats(memory, memory.stats.lastSessionId);
    });
  }

  async export(): Promise<string> {
    const memory = this.ensureInitialized();
    return JSON.stringify(memory, null, 2);
  }

  async import(json: string, merge = true): Promise<void> {
    const parsed = JSON.parse(json) as unknown;
    const imported = ProjectMemorySchema.parse(parsed);
    await this.mutate((memory) => {
      if (merge) {
        memory.entries = { ...memory.entries, ...imported.entries };
      } else {
        memory.entries = { ...imported.entries };
      }

      memory.updatedAt = new Date();
      memory.stats.createdAt = imported.stats.createdAt ?? memory.stats.createdAt;
      memory.stats.lastSessionId = imported.stats.lastSessionId ?? memory.stats.lastSessionId;
      this.updateStats(memory, memory.stats.lastSessionId);
      this.applyCleanup(memory);
    });
  }

  async getStats(): Promise<{
    entryCount: number;
    byType: Record<MemoryEntryType, number>;
    totalSize: number;
    lastUpdated: Date;
  }> {
    const memory = this.ensureInitialized();
    const byType = {
      context: 0,
      preference: 0,
      decision: 0,
      summary: 0,
    } satisfies Record<MemoryEntryType, number>;

    let totalSize = 0;
    for (const entry of Object.values(memory.entries)) {
      byType[entry.type] += 1;
      totalSize += entry.content.length;
    }

    return {
      entryCount: memory.stats.entryCount,
      byType,
      totalSize,
      lastUpdated: memory.updatedAt,
    };
  }

  async buildContext(maxTokens?: number, query = ""): Promise<string> {
    const entries = await this.listEntries();
    const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].slice(0, 50);
    const scores = new Map(
      entries.map((entry) => {
        const sample = `${entry.key} ${entry.content.slice(0, 1500)}`.toLowerCase();
        const score = terms.reduce(
          (n, word) => n + Number(sample.includes(word)),
          entry.type === "preference" ? 0.5 : 0
        );
        return [entry.key, score];
      })
    );
    entries.sort((a, b) => (scores.get(b.key) ?? 0) - (scores.get(a.key) ?? 0));
    if (entries.length === 0) {
      return "";
    }

    const charBudget = maxTokens === undefined ? Infinity : Math.max(0, maxTokens) * 4;
    if (charBudget < 40) return "";

    const lines: string[] = [this.scope === "personal" ? "Personal memory:" : "Project memory:"];
    let currentLength = lines.join("\n").length;

    for (const entry of entries) {
      const line = `- [${entry.type}] ${entry.key}: ${entry.content}`.slice(
        0,
        Math.min(maxTokens === undefined ? Infinity : 1600, charBudget - currentLength - 1)
      );
      if (charBudget - currentLength < 24) {
        break;
      }
      lines.push(line);
      currentLength += line.length + 1;
    }

    return lines.join("\n");
  }

  private ensureInitialized(): ProjectMemory {
    if (!this.memory) {
      throw new Error("ProjectMemoryService not initialized");
    }
    return this.memory;
  }

  private updateStats(memory: ProjectMemory, sessionId?: string): void {
    memory.stats.entryCount = Object.keys(memory.entries).length;
    if (sessionId) {
      memory.stats.lastSessionId = sessionId;
    }
  }

  private applyCleanup(memory: ProjectMemory): void {
    if (!this.config.autoCleanup) {
      return;
    }

    const entries = Object.values(memory.entries);
    if (entries.length <= this.config.maxEntries) {
      return;
    }

    const sorted = entries.sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime());
    const toRemove = sorted.slice(0, entries.length - this.config.maxEntries);
    for (const entry of toRemove) {
      delete memory.entries[entry.key];
    }

    memory.stats.entryCount = Object.keys(memory.entries).length;
  }

  private async loadFromDisk(): Promise<ProjectMemory> {
    const checked = validatePath(this.memoryFilePath, this.root);
    if (!checked.valid) throw new Error("Invalid memory store path");
    let memory: ProjectMemory;
    try {
      const info = await lstat(this.memoryFilePath);
      if (!info.isFile() || info.nlink !== 1 || info.size > 32 * 1024 * 1024)
        throw new Error("Invalid memory store file");
      memory = ProjectMemorySchema.parse(JSON.parse(await readFile(checked.sanitizedPath, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const now = new Date();
      memory = {
        version: 1,
        projectPath: this.root,
        entries: {},
        updatedAt: now,
        stats: { entryCount: 0, createdAt: now },
      };
    }
    memory.entries = Object.assign(Object.create(null), memory.entries);
    this.invalid =
      this.scope === "project" && !memory.legacyImported
        ? await importLegacyMemory(this.root, memory)
        : new Set();
    return memory;
  }

  private async mutate<T>(fn: (memory: ProjectMemory) => T): Promise<T> {
    this.ensureInitialized();
    const file = this.memoryFilePath;
    if (!validatePath(file, this.root).valid) throw new Error("Invalid memory store path");
    const directory = dirname(file);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const release = await lockfile.lock(directory, {
      lockfilePath: join(directory, basename(file) + ".lock"),
      retries: { retries: 50, factor: 1.2, minTimeout: 10, maxTimeout: 300, randomize: true },
    });
    const pending = join(directory, ".memory-" + randomUUID() + ".tmp");
    try {
      const fresh = await this.loadFromDisk();
      const result = fn(fresh);
      const data = JSON.stringify(fresh);
      if (Buffer.byteLength(data) > 32 * 1024 * 1024)
        throw new Error("Memory store exceeds the size limit");
      await writeFile(pending, data, { flag: "wx", mode: 0o600 });
      await rename(pending, file);
      this.memory = fresh;
      return result;
    } finally {
      try {
        await rm(pending, { force: true });
      } finally {
        await release();
      }
    }
  }
}
