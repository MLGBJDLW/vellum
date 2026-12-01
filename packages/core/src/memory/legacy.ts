import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { validatePath } from "../builtin/utils/path-security.js";
import { MemoryEntrySchema, type ProjectMemory } from "./types.js";

export function memoryKey(namespace: string, key: string) {
  return namespace === "default" ? key : `${namespace}/${key}`;
}

export const memoryName = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;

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
    const checked = validatePath(file, root);
    if (!checked.valid) throw new Error("Invalid legacy memory file");
    const stat = await lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024)
      throw new Error("Invalid legacy memory record");
    bytes += stat.size;
    if (bytes > 32 * 1024 * 1024) throw new Error("Legacy memory exceeds the import budget");
    return { text: await readFile(checked.sanitizedPath, "utf8"), date: stat.mtime };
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
      } catch {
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
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") invalid.add(key);
    }
  }
  memory.stats.entryCount = Object.keys(memory.entries).length;
  memory.legacyImported = true;
  return invalid;
}
