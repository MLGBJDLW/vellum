import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createTestContextProvider } from "../commands/context-provider.js";

const pending = vi.hoisted(() => [] as Array<Promise<void>>);
vi.mock("@vellum/plugin", () => ({
  getSearchPaths: () => [],
  PluginManager: class {
    initialize() {
      return pending.shift() ?? Promise.resolve();
    }
    getFailedPlugins() {
      return [];
    }
    getPlugins() {
      return [];
    }
    getCommands() {
      return new Map();
    }
    getAgents() {
      return new Map();
    }
  },
}));

import {
  disposePlugins,
  getPluginCommands,
  getPluginManager,
  initializePlugins,
} from "./plugins.js";

it("does not republish plugins from a workspace whose initialization finished late", async () => {
  let finishOld!: () => void;
  pending.push(
    new Promise<void>((resolve) => {
      finishOld = resolve;
    })
  );
  const old = initializePlugins({ projectRoot: "old" });
  disposePlugins();
  const current = await initializePlugins({ projectRoot: "current" });
  finishOld();
  await old;
  expect(getPluginManager()).toBe(current.manager);
  disposePlugins();
});

it("submits the selected plugin prompt with literal arguments and its tool allowance", async () => {
  const { PluginManager, TrustStore } =
    await vi.importActual<typeof import("@vellum/plugin")>("@vellum/plugin");
  const root = await mkdtemp(join(tmpdir(), "vellum-plugin-command-"));
  const dir = join(root, "greeting", ".vellum-plugin");
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "plugin.json"),
      JSON.stringify({
        name: "greeting",
        version: "1.0.0",
        displayName: "Greeting",
        description: "Greeting test",
        entrypoint: "index.js",
        commands: [".vellum-plugin/greet.md"],
      })
    );
    await writeFile(
      join(dir, "greet.md"),
      "---\nname: greet\ndescription: Greet someone\nallowed-tools: []\n---\nGreet $ARGUMENTS"
    );
    const manager = new PluginManager({
      searchPaths: [root],
      eagerLoad: true,
      trustStore: new TrustStore(join(root, "trust.json")),
    });
    await manager.initialize();
    const submit = vi.fn(async () => {});
    const command = getPluginCommands(manager, submit)[0];
    expect(command?.name).toBe("greet");
    const ctx = createTestContextProvider().createContext({
      command: "greet",
      positional: ["$&"],
      named: {},
      raw: "/greet $&",
    });
    await expect(command?.execute(ctx)).resolves.toEqual({ kind: "success" });
    expect(submit).toHaveBeenCalledWith("Greet $&", []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
