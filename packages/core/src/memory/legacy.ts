import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { validatePath } from "../builtin/utils/path-security.js";
import { MemoryEntrySchema, type ProjectMemory } from "./types.js";

export function memoryKey(namespace: string, key: string) {
  return namespace === "default" ? key : `${namespace}/${key}`;
}

export const memoryName = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;

class MemorySizeLimit extends Error {}

export async function readMemoryFile(path: string, root: string, limit = 32 * 1024 * 1024) {
  const checked = validatePath(path, root);
  if (!checked.valid) throw new Error("Invalid memory file path");
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n) throw new Error("Invalid memory store file");
  const file = await open(
    checked.sanitizedPath,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  );
  try {
    const current = await file.stat({ bigint: true });
    const confirmed = validatePath(path, root);
    if (
      !confirmed.valid ||
      confirmed.sanitizedPath !== checked.sanitizedPath ||
      !current.isFile() ||
      current.nlink !== 1n ||
      current.dev !== before.dev ||
      current.ino !== before.ino
    )
      throw new Error("Memory file changed during read");
    if (current.size > BigInt(limit))
      throw new MemorySizeLimit("Memory store exceeds the read budget");
    const bytes = Buffer.alloc(Number(current.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error("Memory file changed during read");
      offset += bytesRead;
    }
    return { text: bytes.toString("utf8"), date: current.mtime, size: bytes.length };
  } finally {
    await file.close();
  }
}

/** Import previous tool JSON and Markdown records once. Their original files remain available to older clients. */
export async function importLegacyMemory(root: string, memory: ProjectMemory) {
  const invalid = new Set<string>();
  const directory = join(root, ".vellum", "memory");
  if (!validatePath(directory, root).valid) throw new Error("Invalid legacy memory directory");
  const namespaces = await readdir(directory, { withFileTypes: true }).catch(
    (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return [];
      throw err;
    }
  );
  let bytes = 0;
  const bounded = async (file: string) => {
    const record = await readMemoryFile(file, root, 32 * 1024 * 1024 - bytes);
    bytes += record.size;
    return record;
  };
  for (const ns of namespaces) {
    if (!ns.isDirectory() || !memoryName.test(ns.name)) continue;
    const folder = join(directory, ns.name);
    for (const file of await readdir(folder, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".json")) continue;
      const name = file.name.slice(0, -5);
      if (!memoryName.test(name)) continue;
      const key = memoryKey(ns.name, name);
      if (Object.hasOwn(memory.entries, key)) continue;
      try {
        const { text } = await bounded(join(folder, file.name));
        const record = JSON.parse(text);
        memory.entries[key] = MemoryEntrySchema.parse({
          key,
          type: "context",
          content: record.value,
          createdAt: record.storedAt,
          updatedAt: record.updatedAt,
        });
      } catch (error) {
        if (error instanceof MemorySizeLimit) throw error;
        invalid.add(key);
      }
    }
  }
  for (const filename of [
    "MEMORY.md",
    "memory/task_plan.md",
    "memory/findings.md",
    "memory/progress.md",
  ]) {
    const key = `legacy/${filename.split("/").at(-1)}`;
    if (Object.hasOwn(memory.entries, key)) continue;
    try {
      const { text, date } = await bounded(join(root, ".vellum", filename));
      if (text.trim())
        memory.entries[key] = MemoryEntrySchema.parse({
          key,
          type: "summary",
          content: text,
          createdAt: date,
          updatedAt: date,
        });
    } catch (error) {
      if (error instanceof MemorySizeLimit) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") invalid.add(key);
    }
  }
  memory.stats.entryCount = Object.keys(memory.entries).length;
  memory.legacyImported = true;
  return invalid;
}
