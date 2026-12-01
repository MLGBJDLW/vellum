import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { readFileTool } from "../../builtin/read-file.js";
import { skillTool } from "../../builtin/skill-tool.js";
import { writeFileTool } from "../../builtin/write-file.js";
import { DefaultPermissionChecker } from "../../permission/checker.js";
import { TrustPresetManager } from "../../permission/trust-manager.js";
import { createUserMessage, LLM, SessionParts } from "../../session/index.js";
import { ToolExecutor } from "../../tool/executor.js";
import { createToolRegistry } from "../../tool/registry.js";
import { runCodeCell } from "../code-mode.js";
import { AgentLoop } from "../loop.js";
import { MODE_CONFIGS } from "../modes.js";

it("chains a real read and an approved write, pairs the cell receipt and can switch back", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "vellum-tool-mode-"));
  const tools = ["read_file", "write_file"].map((name) => ({
    name,
    description: name,
    inputSchema: { type: "object" },
  }));
  const permissionChecker = {
    checkPermission: vi.fn(async (name: string) =>
      name === "write_file" ? ("ask" as const) : ("allow" as const)
    ),
  };
  const executor = new ToolExecutor({ permissionChecker });
  executor.registerTool(readFileTool);
  executor.registerTool(writeFileTool);
  const code =
    "const r = await tools.read_file({path:'source.txt'}); const w = await tools.write_file({path:'copy.txt', content:r.content}); return r.content;";
  let useCell = true;
  const stream = vi.spyOn(LLM, "stream").mockImplementation(async function* () {
    if (useCell) yield { type: "toolCall", id: "cell", name: "code_mode", input: { code } };
    else yield { type: "text", content: "Done" };
    yield { type: "done", stopReason: useCell ? "tool_use" : "end_turn" };
  });
  const loop = new AgentLoop({
    sessionId: "cell-session",
    cwd,
    providerType: "anthropic",
    model: "fixture",
    mode: MODE_CONFIGS.code,
    toolMode: "code",
    tools,
    toolExecutor: executor,
    permissionChecker,
    continueAfterTools: false,
    enableEvidencePack: false,
  });
  const requests: string[] = [];
  loop.on("permissionRequired", (_id, name) => {
    requests.push(name);
    loop.grantPermission();
  });
  try {
    await writeFile(join(cwd, "source.txt"), "file content");
    loop.addMessage(createUserMessage([SessionParts.text("copy")]));
    await loop.run();
    expect(stream.mock.calls[0]?.[0].tools?.map((t) => t.name)).toEqual(["code_mode"]);
    expect(await readFile(join(cwd, "copy.txt"), "utf8")).toBe("file content");
    expect(requests).toEqual(["write_file"]);
    expect(loop.getMessages().at(-1)?.parts).toContainEqual(
      expect.objectContaining({ type: "tool_result", toolId: "cell", content: "file content" })
    );
    loop.updateRuntimeConfig({ toolMode: "traditional" });
    useCell = false;
    await loop.run();
    expect(stream.mock.lastCall?.[0].tools).toEqual(tools);
  } finally {
    stream.mockRestore();
    await rm(cwd, { recursive: true, force: true });
  }
});

it("validates all steps before dispatch and stops at a denied nested call with a receipt", async () => {
  const tools = new Map([
    ["read", { name: "read", description: "", inputSchema: {} }],
    ["write", { name: "write", description: "", inputSchema: {} }],
  ]);
  const dispatch = vi.fn(async (name: string) =>
    name === "read"
      ? { result: '{"file":"input.txt"}', isError: false, permissionBlocked: false }
      : { result: "denied", isError: true, permissionBlocked: true }
  );
  for (const code of [
    "const r=await tools.read({}); while(true){} return r;",
    "const r=await tools.unlisted({}); return r;",
    "const r=await tools.read({}); return r.constructor;",
    "const r=await tools.read({}); return process.env;",
  ])
    expect((await runCodeCell(code, tools, dispatch)).isError).toBe(true);
  expect(dispatch).not.toHaveBeenCalled();
  const blocked = await runCodeCell(
    "const a=await tools.read({}); const b=await tools.write({path:a.file}); const c=await tools.read({}); return c;",
    tools,
    dispatch
  );
  expect(blocked).toMatchObject({
    isError: true,
    permissionBlocked: true,
    result: "write: denied Completed in order: read.",
  });
  expect(dispatch.mock.calls.map((args) => args[0])).toEqual(["read", "write"]);
});

it("bounds deeply nested syntax and repeated references before dispatching expanded input", async () => {
  const tools = new Map([["read", { name: "read", description: "", inputSchema: {} }]]);
  const dispatch = vi.fn(async () => ({
    result: "x".repeat(70_000),
    textOutput: true,
    isError: false,
    permissionBlocked: false,
  }));
  const deep = `return ${"[".repeat(80)}1${"]".repeat(80)}`;
  expect((await runCodeCell(deep, tools, dispatch)).result).toContain("nested data");
  const refs = Array(128).fill("r").join(",");
  const cell = `const r=await tools.read({}); const b=await tools.read({data:[${refs}]}); return b;`;
  expect((await runCodeCell(cell, tools, dispatch)).result).toContain("exceeds 1 MiB");
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it("enforces a saved plugin command's empty tool list and restores tools for ordinary chat", async () => {
  const tools = [
    { name: "read_file", description: "Read a file", inputSchema: { type: "object" } },
  ];
  let first = true;
  const stream = vi.spyOn(LLM, "stream").mockImplementation(async function* () {
    if (first)
      yield {
        type: "toolCall",
        id: "blocked",
        name: "read_file",
        input: { path: "no-file-needed" },
      };
    else yield { type: "text", content: "Ready." };
    yield { type: "done", stopReason: first ? "tool_use" : "end_turn" };
  });
  const loop = new AgentLoop({
    sessionId: "command-test",
    mode: MODE_CONFIGS.code,
    cwd: process.cwd(),
    model: "fixture",
    providerType: "deepseek",
    tools,
    enableEvidencePack: false,
  });
  try {
    loop.replaceSession("command-test", [
      createUserMessage([SessionParts.text("Summarize")], { extra: { commandAllowedTools: [] } }),
    ]);
    await loop.run();
    expect(stream.mock.calls[0]?.[0].tools).toEqual([]);
    expect(loop.getMessages().at(-1)?.parts).toContainEqual(
      expect.objectContaining({
        type: "tool_result",
        isError: true,
        content: expect.stringContaining("allowed-tools"),
      })
    );
    first = false;
    loop.addMessage(createUserMessage([SessionParts.text("New task")]));
    await loop.run();
    expect(stream.mock.lastCall?.[0].tools).toEqual(tools);
  } finally {
    stream.mockRestore();
  }
});

it("requires an exact revocable approval for each external file through the interactive loop", async () => {
  const root = await mkdtemp(join(tmpdir(), "vellum-file-grant-"));
  const cwd = join(root, "project");
  await mkdir(cwd);
  const selected = join(root, "selected.txt");
  const sibling = join(root, "sibling.txt");
  await writeFile(selected, "selected document");
  await writeFile(sibling, "second document");
  const ask = vi.fn(async () => "always" as const);
  const checker = new DefaultPermissionChecker({
    trustManager: new TrustPresetManager({ configPreset: "cautious" }),
    askHandler: ask,
  });
  const executor = new ToolExecutor({ permissionChecker: checker });
  executor.registerTool(readFileTool);
  const definition = {
    name: "read_file",
    description: "Read file",
    inputSchema: { type: "object" },
  };
  let path = selected;
  const stream = vi.spyOn(LLM, "stream").mockImplementation(async function* () {
    yield { type: "toolCall", id: "read", name: "read_file", input: { path } };
    yield { type: "done", stopReason: "tool_use" };
  });
  const loop = new AgentLoop({
    sessionId: "read",
    cwd,
    providerType: "deepseek",
    model: "fixture",
    mode: MODE_CONFIGS.code,
    interactive: true,
    permissionChecker: checker,
    toolExecutor: executor,
    tools: [definition],
    continueAfterTools: false,
    enableEvidencePack: false,
  });
  const read = async (expectText: string) => {
    loop.addMessage(createUserMessage([SessionParts.text("Read this document")]));
    await loop.run();
    expect(loop.getMessages().at(-1)?.parts).toContainEqual(
      expect.objectContaining({ type: "tool_result", content: expect.stringContaining(expectText) })
    );
  };
  try {
    await read("selected document");
    expect(ask).toHaveBeenCalledTimes(1);
    await read("selected document");
    expect(ask).toHaveBeenCalledTimes(1);
    path = sibling;
    await read("second document");
    expect(ask).toHaveBeenCalledTimes(2);
    checker.sessionManager.clear();
    path = selected;
    await read("selected document");
    expect(ask).toHaveBeenCalledTimes(3);
  } finally {
    stream.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

it.each(["matched", "explicit"])(
  "enforces a %s skill's tool restrictions on an actual dispatched call",
  async (activation) => {
    const root = await mkdtemp(join(tmpdir(), "vellum-skill-grant-"));
    const skillDirectory = join(root, "skills", "notes");
    await mkdir(skillDirectory, { recursive: true });
    await writeFile(
      join(skillDirectory, "SKILL.md"),
      [
        "---",
        "name: notes",
        "description: Work with notes",
        ...(activation === "matched" ? ["triggers:", "  - type: always"] : []),
        "compatibility:",
        "  tools: [read_file]",
        "---",
        "Read the notes.",
      ].join("\n")
    );
    const executor = new ToolExecutor();
    executor.registerTool(skillTool);
    executor.registerTool(readFileTool);
    executor.registerTool(writeFileTool);
    const definitions = ["skill", "read_file", "write_file"].map((name) => ({
      name,
      description: name,
      inputSchema: { type: "object" },
    }));
    const stream = vi.spyOn(LLM, "stream").mockImplementation(async function* () {
      if (activation === "explicit")
        yield { type: "toolCall", id: "load", name: "skill", input: { name: "notes" } };
      yield {
        type: "toolCall",
        id: "blocked",
        name: "write_file",
        input: { path: "output.txt", content: "test" },
      };
      yield { type: "done", stopReason: "tool_use" };
    });
    const loop = new AgentLoop({
      sessionId: "skills",
      cwd: root,
      mode: MODE_CONFIGS.code,
      providerType: "deepseek",
      model: "fixture",
      tools: definitions,
      toolExecutor: executor,
      enableSkillsIntegration: true,
      skillManagerOptions: {
        loader: {
          discovery: {
            sources: { workspace: false, user: true, global: false, builtin: false },
            customPaths: { user: join(root, "skills") },
          },
        },
      },
      parallelToolExecution: true,
      continueAfterTools: false,
      enableEvidencePack: false,
    });
    try {
      loop.addMessage(createUserMessage([SessionParts.text("Check the notes")]));
      await loop.run();
      if (activation === "matched")
        expect(stream.mock.calls[0]?.[0].tools?.map((t) => t.name)).toEqual(["read_file"]);
      expect(loop.getMessages().at(-1)?.parts).toContainEqual(
        expect.objectContaining({
          type: "tool_result",
          isError: true,
          content: expect.stringContaining("active skill"),
        })
      );
      await expect(readFile(join(root, "output.txt"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      stream.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  }
);

it("loads a selected schema from a large MCP inventory and checks approval on invocation", async () => {
  const registry = createToolRegistry();
  const invoke = vi.fn(async () => "fixture result");
  const permissionChecker = { checkPermission: vi.fn(async () => "ask" as const) };
  const executor = new ToolExecutor({ permissionChecker });
  for (let i = 0; i < 18; i++) {
    registry.registerMcpTool(
      "fixture",
      {
        name: `remote_${i}`,
        description: `Lookup entry ${i}`,
        inputSchema: { type: "object" },
      },
      invoke
    );
  }
  for (const tool of registry.listMcpTools()) executor.registerTool(tool);
  const selected = "mcp:fixture/remote_15";
  const surfaces: string[][] = [];
  const stream = vi.spyOn(LLM, "stream").mockImplementation(async function* (request) {
    surfaces.push(request.tools?.map((t) => t.name) ?? []);
    if (surfaces.length === 1)
      yield { type: "toolCall", id: "search", name: "mcp_tool_search", input: { query: selected } };
    if (surfaces.length === 2) yield { type: "toolCall", id: "execute", name: selected, input: {} };
    if (surfaces.length > 2) yield { type: "text", content: "Found the entry." };
    yield { type: "done", stopReason: surfaces.length <= 2 ? "tool_use" : "end_turn" };
  });
  const loop = new AgentLoop({
    sessionId: "mcp-catalog",
    cwd: process.cwd(),
    providerType: "anthropic",
    model: "fixture",
    mode: MODE_CONFIGS.code,
    tools: [],
    toolExecutor: executor,
    permissionChecker,
    includeMcpTools: true,
    enableEvidencePack: false,
  });
  const approvals: string[] = [];
  loop.on("permissionRequired", (_id, name) => {
    approvals.push(name);
    loop.grantPermission();
  });
  try {
    loop.addMessage(createUserMessage([SessionParts.text("look up the entry")]));
    await loop.run();
    expect(surfaces[0]).toEqual(["mcp_tool_search"]);
    expect(surfaces[1]).toEqual([selected, "mcp_tool_search"]);
    expect(approvals).toEqual([selected]);
    expect(invoke).toHaveBeenCalledOnce();
  } finally {
    stream.mockRestore();
  }
});
