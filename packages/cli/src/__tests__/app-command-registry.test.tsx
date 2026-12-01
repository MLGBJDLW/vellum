import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CredentialManager } from "@vellum/core";
import { render } from "ink-testing-library";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { App } from "../app.js";
import * as commands from "../commands/index.js";
import * as updates from "../commands/update.js";

// Keep App's actual providers, command setup, and state transitions mounted.
vi.mock("../app-view.js", () => ({ AppContentView: () => null }));

it("registers /batch once across idle renders of the same chat", async () => {
  const profile = await mkdtemp(join(tmpdir(), "vellum-idle-registry-"));
  vi.stubEnv("HOME", profile);
  vi.stubEnv("USERPROFILE", profile);
  vi.stubEnv("APPDATA", profile);
  vi.stubEnv("LOCALAPPDATA", profile);
  vi.spyOn(process, "cwd").mockReturnValue(profile);
  vi.spyOn(commands, "createCredentialManager").mockResolvedValue(new CredentialManager([]));
  vi.spyOn(updates, "checkUpdateOnStartup").mockResolvedValue({ kind: "current" });
  const createBatch = commands.createBatchCommand;
  const registrations = vi.spyOn(commands, "createBatchCommand").mockImplementation((executor) => {
    // Bound a regression so React can yield to the assertion.
    if (registrations.mock.calls.length > 1) throw new Error("Repeated /batch registration");
    return createBatch(executor);
  });
  const chat = () => <App provider="anthropic" model="test-model" />;
  let app: ReturnType<typeof render> | undefined;
  try {
    await act(async () => {
      app = render(chat());
    });
    await vi.waitFor(() => expect(registrations).toHaveBeenCalled());
    await act(async () => app?.rerender(chat()));
    expect(registrations).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => app?.unmount());
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
