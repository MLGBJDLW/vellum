import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { readFileTool } from "../../builtin/read-file.js";
import { writeFileTool } from "../../builtin/write-file.js";
import { createUserMessage, LLM, SessionParts } from "../../session/index.js";
import { ToolExecutor } from "../../tool/executor.js";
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
