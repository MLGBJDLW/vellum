import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recallMemoryTool } from "../builtin/recall-memory.js";
import { saveMemoryTool } from "../builtin/save-memory.js";
import { TrustManager } from "../config/trust-manager.js";
import { ProjectMemoryService } from "./service.js";

const fixture = vi.hoisted(() => ({ home: "" }));
vi.mock("node:os", async (original) => {
  const os = await original<typeof import("node:os")>();
  return { ...os, homedir: () => fixture.home || os.homedir() };
});
beforeEach(async () => {
  fixture.home = await mkdtemp(join(tmpdir(), "vellum-test-memory-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(fixture.home, { recursive: true, force: true });
  fixture.home = "";
});

it("imports historic notes once and preserves concurrent updates from independent callers", async () => {
  const project = join(fixture.home, "one");
  const dir = join(project, ".vellum", "memory", "notes");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "legacy.json"),
    JSON.stringify({ value: "previous version", storedAt: "2020-01-01", updatedAt: "2020-01-02" })
  );
  await writeFile(join(project, ".vellum", "MEMORY.md"), "Original notes");
  const first = new ProjectMemoryService();
  const second = new ProjectMemoryService();
  await Promise.all([first.initialize(project), second.initialize(project)]);
  await Promise.all([
    first.setEntry("greeting", "preference", "Hello"),
    second.setEntry("result", "decision", "Proceed"),
  ]);
  await first.close();
  await first.initialize(project);
  expect(first.listKeys().sort()).toEqual([
    "greeting",
    "legacy/MEMORY.md",
    "notes/legacy",
    "result",
  ]);
  expect((await first.getEntry("notes/legacy"))?.createdAt.toISOString()).toContain("2020-01-01");
  expect((await first.buildContext(20, "greeting")).length).toBeLessThanOrEqual(80);
  await first.deleteEntry("notes/legacy");
  await second.initialize(project);
  expect(await second.getEntry("notes/legacy")).toBeUndefined();
});

it("shares only explicitly approved personal preferences across trusted projects", async () => {
  const approval = vi.fn().mockResolvedValue(false);
  const ctx = {
    workingDir: join(fixture.home, "one"),
    sessionId: "a",
    messageId: "m",
    callId: "c",
    abortSignal: new AbortController().signal,
    checkPermission: vi.fn().mockResolvedValue(true),
    approvePersonalMemory: approval,
  };
  const trust = vi.spyOn(TrustManager.prototype, "isTrusted").mockReturnValue(true);
  const preference = {
    key: "language",
    namespace: "default",
    value: "Chinese",
    scope: "personal" as const,
  };
  expect((await saveMemoryTool.execute(preference, ctx)).success).toBe(false);
  approval.mockResolvedValue(true);
  expect((await saveMemoryTool.execute(preference, ctx)).success).toBe(true);
  expect(
    (
      await saveMemoryTool.execute(
        { ...preference, scope: "project", value: "private project note" },
        ctx
      )
    ).success
  ).toBe(true);
  const other = { ...ctx, workingDir: join(fixture.home, "two") };
  expect(
    await recallMemoryTool.execute({ key: "language", namespace: "default" }, other)
  ).toMatchObject({ output: { found: false } });
  expect(await recallMemoryTool.execute(preference, other)).toMatchObject({
    output: { value: "Chinese" },
  });
  trust.mockReturnValue(false);
  expect((await recallMemoryTool.execute(preference, other)).success).toBe(false);
});
