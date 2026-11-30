import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import { LanguageClient } from "../../LanguageClient.js";

function createFixtureClient() {
  const root = process.cwd();
  return new LanguageClient({
    serverId: "fixture",
    name: "Fixture",
    command: process.execPath,
    args: [fileURLToPath(new URL("./diagnostics-server.mjs", import.meta.url))],
    rootPath: root,
    rootUri: pathToFileURL(root).toString(),
  });
}

describe("LanguageClient", () => {
  it("reports only additional errors from equivalent document URIs over stdio", async () => {
    const client = createFixtureClient();
    const root = process.cwd();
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
      const stopping = client.shutdown();
      expect(client.shutdown()).toBe(stopping);
      await stopping;
    }
  });

  it("rejects pending and subsequent requests when the server exits unexpectedly", async () => {
    const client = createFixtureClient();
    const path = join(process.cwd(), "example.test");
    try {
      await client.start();
      const waiting = expect(client.waitForDiagnostics(path, 10_000)).rejects.toThrow(/closed/i);
      await Promise.all([
        expect(client.hover(path, 0, 0)).rejects.toThrow(/disposed|closed/i),
        waiting,
      ]);
      await expect(client.errorsAfterWrite(path, undefined, "broken")).rejects.toThrow(/closed/i);
      expect(client.isAlive()).toBe(false);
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
