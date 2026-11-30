import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import { LanguageClient } from "../../LanguageClient.js";

describe("LanguageClient", () => {
  it("reports only additional errors from equivalent document URIs over stdio", async () => {
    const root = process.cwd();
    const client = new LanguageClient({
      serverId: "fixture",
      name: "Fixture",
      command: process.execPath,
      args: [fileURLToPath(new URL("./diagnostics-server.mjs", import.meta.url))],
      rootPath: root,
      rootUri: pathToFileURL(root).toString(),
    });
    const path = join(root, "example.test");
    try {
      await client.start();
      expect(await client.errorsAfterWrite(path, undefined, "broken")).toMatchObject([
        { status: "new", line: 1 },
      ]);
      expect(await client.errorsAfterWrite(path, "broken", "\nbroken")).toEqual([]);
      expect(await client.errorsAfterWrite(path, "\nbroken", "\nbroken\nbroken")).toMatchObject([
        { status: "new", line: 3 },
      ]);
      expect(await client.errorsAfterWrite(path, "external edit", "broken")).toMatchObject([
        { status: "current", line: 1 },
      ]);
      expect(await client.errorsAfterWrite(path, "broken", "fixed")).toEqual([]);
    } finally {
      await client.shutdown();
    }
  });

  it("constructs with provided options", () => {
    const rootPath = process.cwd();
    const client = new LanguageClient({
      serverId: "test",
      name: "Test Server",
      command: "node",
      rootPath,
      rootUri: pathToFileURL(rootPath).toString(),
    });

    expect(client.serverId).toBe("test");
    expect(client.initialized).toBe(false);
    expect(client.root).toBe(rootPath);
  });
});
