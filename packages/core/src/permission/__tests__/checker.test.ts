import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ToolContext } from "../../types/tool.js";
import type { PermissionAskHandler } from "../ask-service.js";
import { createDefaultPermissionChecker, DefaultPermissionChecker } from "../checker.js";
import { SessionPermissionManager } from "../session-manager.js";
import { TrustManager } from "../trust-manager.js";
import type { PermissionResponse } from "../types.js";

describe("DefaultPermissionChecker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ============================================
  // Helper Functions
  // ============================================

  function createTestContext(overrides: Partial<ToolContext> = {}): ToolContext {
    return {
      workingDir: "/workspace",
      sessionId: "test-session",
      messageId: "test-message",
      callId: "test-call",
      abortSignal: new AbortController().signal,
      checkPermission: vi.fn().mockResolvedValue(true),
      ...overrides,
    };
  }

  function createMockHandler(response: PermissionResponse): PermissionAskHandler {
    return vi.fn().mockResolvedValue(response);
  }

  it.each([
    ["suggest", true, ["config", "user", "user", "user", "user"]],
    ["auto-edit", true, ["config", "config", "user", "user", "user"]],
    ["on-request", true, ["config", "config", "config", "user", "user"]],
    ["full-auto", true, ["config", "config", "config", "config", "user"]],
    ["full-auto", false, ["config", "config", "config", "config", "user"]],
  ] as const)("applies %s in a workspace with trust=%s", async (policy, trusted, expected) => {
    const ctx = createTestContext();
    const checker = new DefaultPermissionChecker({
      trustManager: new TrustManager({
        approvalPolicy: policy,
        workspacePath: ctx.workingDir,
        isWorkspaceTrusted: () => trusted,
      }),
      askHandler: createMockHandler("once"),
    });
    const operations = [
      ["read_file", { path: "notes.txt" }],
      ["write_file", { path: "notes.txt" }],
      ["shell", { command: "git status" }],
      ["shell", { command: "echo hello" }],
      ["read_external_file", { path: "/external/notes.txt" }],
    ] as const;
    const sources = [];
    for (const [tool, input] of operations) {
      const result = await checker.checkPermissionWithDetails(tool, input, ctx);
      expect(result.decision).toBe("allow");
      sources.push(result.source);
    }
    expect(sources).toEqual(expected);
  });

  describe("constructor", () => {
    it("should create with default components", () => {
      const c = new DefaultPermissionChecker();
      expect(c.askService).toBeDefined();
      expect(c.sessionManager).toBeDefined();
      expect(c.trustManager).toBeDefined();
      expect(c.eventBus).toBeDefined();
      expect(c.autoApprovalHandler).toBeDefined();
    });

    it("should accept custom components", () => {
      const trustManager = new TrustManager({ cliPreset: "cautious" });
      const sessionManager = new SessionPermissionManager();

      const c = new DefaultPermissionChecker({
        trustManager,
        sessionManager,
      });

      expect(c.trustManager).toBe(trustManager);
      expect(c.sessionManager).toBe(sessionManager);
    });

    it("should set initial ask handler", () => {
      const handler: PermissionAskHandler = vi.fn();
      const c = new DefaultPermissionChecker({ askHandler: handler });

      expect(c.askService.hasHandler()).toBe(true);
    });
  });

  // ============================================
  // checkPermission - Config-based
  // ============================================

  describe("checkPermission - config-based", () => {
    it("distinguishes local file reads and typed Git inspection from mutations in suggest mode", async () => {
      const askHandler = createMockHandler("once");
      const checker = new DefaultPermissionChecker({
        trustManager: new TrustManager({ cliPreset: "cautious" }),
        askHandler,
      });
      const ctx = createTestContext();
      for (const tool of [
        "read_file",
        "read_many_files",
        "list_dir",
        "glob",
        "search_files",
        "git_status",
      ]) {
        expect(await checker.checkPermission(tool, { path: "notes.txt" }, ctx)).toBe("allow");
      }
      expect(askHandler).not.toHaveBeenCalled();
      await checker.checkPermission("apply_patch", { path: "notes.txt" }, ctx);
      expect(askHandler).toHaveBeenCalledOnce();
    });

    it("asks for unknown tools even if workspace editing is automatic", async () => {
      const askHandler = createMockHandler("reject");
      const checker = new DefaultPermissionChecker({
        trustManager: new TrustManager({ approvalPolicy: "full-auto" }),
        askHandler,
      });
      for (const [name, input] of [
        ["unregistered_action", {}],
        ["unregistered_action", { command: "echo hi" }],
        ["custom_http_action", { url: "https://example.org/" }],
      ] as const) {
        expect(await checker.checkPermission(name, input, createTestContext())).toBe("deny");
      }
      expect(askHandler).toHaveBeenCalledTimes(3);
    });

    it.each(["suggest", "full-auto"] as const)(
      "classifies individual shell session and Git actions in %s",
      async (policy) => {
        const checker = new DefaultPermissionChecker({
          trustManager: new TrustManager({ approvalPolicy: policy }),
          askHandler: createMockHandler("once"),
        });
        const ctx = createTestContext();
        const processId = "6948fc25-da30-42da-bc50-196b78126644";
        const ordinaryCommand = policy === "full-auto" ? "config" : "user";
        for (const [tool, input, source] of [
          ["shell_session", { action: "list" }, "config"],
          ["shell_session", { action: "poll", processId }, "config"],
          ["shell_session", { action: "stop", processId }, ordinaryCommand],
          ["shell_session", { action: "write", processId, data: "echo hello\n" }, ordinaryCommand],
          ["git_branch", { action: "list" }, "config"],
          ["git_stash", { action: "list" }, "config"],
          ["git_branch", { action: "create", name: "topic/new" }, ordinaryCommand],
          ["git_branch", { action: "delete", name: "topic/new" }, "user"],
          ["git_branch", { action: "create", name: "-f" }, "user"],
          ["git_push", { force: true }, "user"],
        ] as const) {
          expect(
            (await checker.checkPermissionWithDetails(tool, input, ctx)).source,
            JSON.stringify(input)
          ).toBe(source);
        }
      }
    );

    it("preserves shell restrictions and scopes remembered stdin to the process", async () => {
      const askHandler = createMockHandler("always");
      const checker = new DefaultPermissionChecker({
        trustManager: new TrustManager({
          approvalPolicy: "full-auto",
          config: {
            bash: {
              "shell_session poll *": "deny",
              "echo hello": "ask",
              "echo forbidden": "deny",
              "*": "allow",
            },
          },
        }),
        askHandler,
      });
      const ctx = createTestContext();
      for (const processId of ["job-one", "job-one", "job-two"]) {
        expect(
          await checker.checkPermission(
            "shell_session",
            { action: "write", processId, data: "echo hello" },
            ctx
          )
        ).toBe("allow");
      }
      expect(askHandler).toHaveBeenCalledTimes(2);
      expect(
        await checker.checkPermission(
          "shell_session",
          { action: "poll", processId: "job-one" },
          ctx
        )
      ).toBe("deny");
      expect(
        await checker.checkPermission(
          "shell_session",
          { action: "write", processId: "job-one", data: "echo forbidden" },
          ctx
        )
      ).toBe("deny");
    });

    it("retains explicit file and Git restrictions and the workspace boundary for local inspections", async () => {
      const ctx = createTestContext();
      const checker = new DefaultPermissionChecker({
        trustManager: new TrustManager({
          config: { edit: "deny", bash: { "git status": "deny" } },
        }),
      });
      expect(await checker.checkPermission("read_file", { path: "notes.txt" }, ctx)).toBe("deny");
      expect(await checker.checkPermission("git_status", {}, ctx)).toBe("deny");
      const ordinary = new DefaultPermissionChecker({ askHandler: createMockHandler("once") });
      expect(await ordinary.checkPermission("lsp_hover", { path: "../outside.ts" }, ctx)).toBe(
        "deny"
      );
      expect(
        await ordinary.checkPermission("read_many_files", { paths: ["notes.txt", ".env"] }, ctx)
      ).toBe("deny");
    });

    it("should allow based on config", async () => {
      const trustManager = new TrustManager({
        config: { edit: "allow" },
      });
      const c = new DefaultPermissionChecker({ trustManager });
      const context = createTestContext();

      const decision = await c.checkPermission("edit_file", { path: "test.ts" }, context);

      expect(decision).toBe("allow");
    });

    it("should deny based on config", async () => {
      const trustManager = new TrustManager({
        config: { preset: "paranoid" },
      });
      const c = new DefaultPermissionChecker({ trustManager });
      const context = createTestContext();

      const decision = await c.checkPermission("edit_file", { path: "test.ts" }, context);

      expect(decision).toBe("deny");
    });

    it("should handle pattern-based bash permissions", async () => {
      const trustManager = new TrustManager({
        config: {
          bash: {
            "git status": "allow",
            "rm -rf *": "deny",
            "*": "ask",
          },
        },
      });
      const handler = createMockHandler("once");
      const c = new DefaultPermissionChecker({ trustManager, askHandler: handler });
      const context = createTestContext();

      // Allowed by pattern
      const gitDecision = await c.checkPermission("bash", { command: "git status" }, context);
      expect(gitDecision).toBe("allow");
      expect(handler).not.toHaveBeenCalled();

      // Denied by pattern
      const rmDecision = await c.checkPermission("bash", { command: "rm -rf /" }, context);
      expect(rmDecision).toBe("deny");
    });
  });

  // ============================================
  // checkPermission - Session Cache
  // ============================================

  describe("checkPermission - session cache", () => {
    it("should use cached session permission", async () => {
      const handler = createMockHandler("once");
      const c = new DefaultPermissionChecker({ askHandler: handler });
      const context = createTestContext();

      // Pre-populate session cache
      c.sessionManager.grant({ type: "bash", pattern: "ls *" }, "allow", {
        source: "user",
      });

      const decision = await c.checkPermission("bash", { command: "ls -la" }, context);

      expect(decision).toBe("allow");
      expect(handler).not.toHaveBeenCalled();
    });

    it("remembers only the approved MCP tool and looks up nested server rules", async () => {
      const askHandler = createMockHandler("always");
      const c = new DefaultPermissionChecker({
        askHandler,
        trustManager: new TrustManager({
          config: { mcp: { notes: { list: "allow", publish: "deny" } } },
        }),
      });
      const ctx = createTestContext();
      expect(await c.checkPermission("mcp:notes/list", {}, ctx)).toBe("allow");
      expect(await c.checkPermission("mcp:notes/publish", {}, ctx)).toBe("deny");
      expect(askHandler).not.toHaveBeenCalled();
      for (const name of ["mcp:notes/read", "mcp:notes/read", "mcp:calendar/read"]) {
        expect(await c.checkPermission(name, {}, ctx)).toBe("allow");
      }
      expect(askHandler).toHaveBeenCalledTimes(2);
    });

    it("should cache 'always' response", async () => {
      const handler = createMockHandler("always");
      const c = new DefaultPermissionChecker({
        askHandler: handler,
        trustManager: new TrustManager({ config: { bash: "ask" } }),
      });
      const context = createTestContext();

      // First call - should ask
      await c.checkPermission("bash", { command: "echo hello" }, context);
      expect(handler).toHaveBeenCalledTimes(1);

      // Second call - should use cache
      await c.checkPermission("bash", { command: "echo hello" }, context);
      expect(handler).toHaveBeenCalledTimes(1); // Not called again
    });

    it("should not cache 'once' response", async () => {
      const handler = createMockHandler("once");
      const c = new DefaultPermissionChecker({
        askHandler: handler,
        trustManager: new TrustManager({ config: { bash: "ask" } }),
      });
      const context = createTestContext();

      // First call
      await c.checkPermission("bash", { command: "echo hello" }, context);
      expect(handler).toHaveBeenCalledTimes(1);

      // Second call - should ask again
      await c.checkPermission("bash", { command: "echo hello" }, context);
      expect(handler).toHaveBeenCalledTimes(2);
    });
  });

  // ============================================
  // checkPermission - Ask Flow
  // ============================================

  describe("checkPermission - ask flow", () => {
    it("should ask user when config says ask", async () => {
      const handler = createMockHandler("once");
      const trustManager = new TrustManager({ config: { bash: "ask" } });
      const c = new DefaultPermissionChecker({ trustManager, askHandler: handler });
      const context = createTestContext();

      const decision = await c.checkPermission("bash", { command: "ls" }, context);

      expect(handler).toHaveBeenCalled();
      expect(decision).toBe("allow");
    });

    it("should deny when user rejects", async () => {
      const handler = createMockHandler("reject");
      const trustManager = new TrustManager({ config: { bash: "ask" } });
      const c = new DefaultPermissionChecker({ trustManager, askHandler: handler });
      const context = createTestContext();

      const decision = await c.checkPermission("bash", { command: "ls" }, context);

      expect(decision).toBe("deny");
    });

    it("should deny when no handler is set", async () => {
      const trustManager = new TrustManager({ config: { bash: "ask" } });
      const c = new DefaultPermissionChecker({ trustManager });
      const context = createTestContext();

      const decision = await c.checkPermission("bash", { command: "ls" }, context);

      expect(decision).toBe("deny");
    });
  });

  // ============================================
  // checkPermission - Timeout (EC-006)
  // ============================================

  describe("checkPermission - timeout (EC-006)", () => {
    it("should deny on timeout", async () => {
      const handler = vi.fn().mockImplementation(() => new Promise(() => {}));
      const trustManager = new TrustManager({ config: { bash: "ask" } });
      const c = new DefaultPermissionChecker({ trustManager, askHandler: handler });
      const context = createTestContext();

      const decisionPromise = c.checkPermission("bash", { command: "ls" }, context);

      // Advance past timeout (30 seconds)
      await vi.advanceTimersByTimeAsync(31000);

      const decision = await decisionPromise;

      expect(decision).toBe("deny");
    });
  });

  // ============================================
  // checkPermission - Dangerous Operations
  // ============================================

  describe("checkPermission - dangerous operations", () => {
    it("should deny critical dangerous commands", async () => {
      const handler = createMockHandler("once");
      const c = new DefaultPermissionChecker({ askHandler: handler });
      const context = createTestContext();

      // rm -rf / is critical danger
      const decision = await c.checkPermission("bash", { command: "rm -rf /" }, context);

      expect(decision).toBe("deny");
      expect(handler).not.toHaveBeenCalled();
    });

    it("should deny pipe to dangerous commands", async () => {
      const handler = createMockHandler("once");
      const c = new DefaultPermissionChecker({ askHandler: handler });
      const context = createTestContext();

      const decision = await c.checkPermission("bash", { command: "cat file | rm -rf /" }, context);

      expect(decision).toBe("deny");
    });
  });

  // ============================================
  // checkPermission - Auto-Approval Limits
  // ============================================

  describe("checkPermission - auto-approval limits", () => {
    it("asks the user at the automatic approval limit and continues after confirmation", async () => {
      const handler = createMockHandler("once");
      const trustManager = new TrustManager({ config: { bash: "ask" } });
      const c = new DefaultPermissionChecker({ trustManager, askHandler: handler });
      const context = createTestContext();

      // Exhaust the automatic limit using operations allowed by configuration.
      for (let i = 0; i < 100; i++) {
        await c.checkPermission("write_file", { path: `note-${i}.md` }, context);
      }

      const decision = await c.checkPermission("write_file", { path: "next.md" }, context);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(decision).toBe("allow");
    });
  });

  // ============================================
  // checkPermissionWithDetails
  // ============================================

  describe("checkPermissionWithDetails", () => {
    it("should return full resolution details", async () => {
      const handler = createMockHandler("once");
      const trustManager = new TrustManager({ config: { edit: "allow" } });
      const c = new DefaultPermissionChecker({ trustManager, askHandler: handler });
      const context = createTestContext();

      const result = await c.checkPermissionWithDetails("edit_file", { path: "test.ts" }, context);

      expect(result.decision).toBe("allow");
      expect(result.source).toBe("config");
      expect(result.reason).toContain("Config permission");
      expect(result.cached).toBe(false);
    });

    it("should indicate cached decisions", async () => {
      const c = new DefaultPermissionChecker();
      c.sessionManager.grant({ type: "edit" }, "allow", { source: "user" });
      const context = createTestContext();

      const result = await c.checkPermissionWithDetails("edit_file", { path: "test.ts" }, context);

      expect(result.decision).toBe("allow");
      expect(result.cached).toBe(true);
      expect(result.source).toBe("session");
    });

    it("should include danger source for blocked commands", async () => {
      const c = new DefaultPermissionChecker();
      const context = createTestContext();

      const result = await c.checkPermissionWithDetails("bash", { command: "rm -rf /" }, context);

      expect(result.decision).toBe("deny");
      expect(result.source).toBe("danger");
    });

    it("should include timeout source", async () => {
      const handler = vi.fn().mockImplementation(() => new Promise(() => {}));
      const trustManager = new TrustManager({ config: { bash: "ask" } });
      const c = new DefaultPermissionChecker({ trustManager, askHandler: handler });
      const context = createTestContext();

      const resultPromise = c.checkPermissionWithDetails("bash", { command: "ls" }, context);

      await vi.advanceTimersByTimeAsync(31000);

      const result = await resultPromise;

      expect(result.decision).toBe("deny");
      expect(result.source).toBe("timeout");
    });
  });

  // ============================================
  // setAskHandler
  // ============================================

  describe("setAskHandler", () => {
    it("should update the ask handler", async () => {
      const trustManager = new TrustManager({ config: { bash: "ask" } });
      const c = new DefaultPermissionChecker({ trustManager });
      const context = createTestContext();

      // Initially no handler - should deny
      let decision = await c.checkPermission("bash", { command: "ls" }, context);
      expect(decision).toBe("deny");

      // Set handler
      c.setAskHandler(createMockHandler("once"));

      // Now should allow
      decision = await c.checkPermission("bash", { command: "ls" }, context);
      expect(decision).toBe("allow");
    });

    it("should allow clearing handler", async () => {
      const handler = createMockHandler("once");
      const trustManager = new TrustManager({ config: { bash: "ask" } });
      const c = new DefaultPermissionChecker({ trustManager, askHandler: handler });
      const context = createTestContext();

      // Clear handler
      c.setAskHandler(undefined);

      const decision = await c.checkPermission("bash", { command: "ls" }, context);
      expect(decision).toBe("deny");
    });
  });

  // ============================================
  // resetSession
  // ============================================

  describe("resetSession", () => {
    it("should clear session permissions", async () => {
      const c = new DefaultPermissionChecker();

      // Add session permission
      c.sessionManager.grant({ type: "bash" }, "allow");
      expect(c.sessionManager.size).toBe(1);

      // Reset
      c.resetSession();

      expect(c.sessionManager.size).toBe(0);
    });

    it("should reset auto-approval counter", async () => {
      const handler = createMockHandler("once");
      const trustManager = new TrustManager({ config: { bash: "allow" } });
      const c = new DefaultPermissionChecker({ trustManager, askHandler: handler });
      const context = createTestContext();

      // Record some approvals
      await c.checkPermission("bash", { command: "ls" }, context);
      await c.checkPermission("bash", { command: "pwd" }, context);

      expect(c.autoApprovalHandler.getCount()).toBe(2);

      // Reset
      c.resetSession();

      expect(c.autoApprovalHandler.getCount()).toBe(0);
    });
  });

  // ============================================
  // Event Emission
  // ============================================

  describe("event emission", () => {
    it("should emit permissionCheck event", async () => {
      const c = new DefaultPermissionChecker({
        trustManager: new TrustManager({ config: { edit: "allow" } }),
      });
      const context = createTestContext();

      const listener = vi.fn();
      c.eventBus.on("permissionCheck", listener);

      await c.checkPermission("edit_file", { path: "test.ts" }, context);

      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          toolName: "edit_file",
          permissionType: "edit",
        })
      );
    });

    it("should emit permissionGranted event on allow", async () => {
      const c = new DefaultPermissionChecker({
        trustManager: new TrustManager({ config: { edit: "allow" } }),
      });
      const context = createTestContext();

      const listener = vi.fn();
      c.eventBus.on("permissionGranted", listener);

      await c.checkPermission("edit_file", { path: "test.ts" }, context);

      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          toolName: "edit_file",
          permissionType: "edit",
          grantType: "config",
        })
      );
    });

    it("should emit permissionDenied event on deny", async () => {
      const c = new DefaultPermissionChecker();
      const context = createTestContext();

      const listener = vi.fn();
      c.eventBus.on("permissionDenied", listener);

      await c.checkPermission("bash", { command: "rm -rf /" }, context);

      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          toolName: "bash",
          permissionType: "bash",
          isAutoDenial: true,
        })
      );
    });

    it("should not emit events when disabled", async () => {
      const c = new DefaultPermissionChecker({
        trustManager: new TrustManager({ config: { edit: "allow" } }),
        emitEvents: false,
      });
      const context = createTestContext();

      const checkListener = vi.fn();
      const grantListener = vi.fn();
      c.eventBus.on("permissionCheck", checkListener);
      c.eventBus.on("permissionGranted", grantListener);

      await c.checkPermission("edit_file", { path: "test.ts" }, context);

      expect(checkListener).not.toHaveBeenCalled();
      expect(grantListener).not.toHaveBeenCalled();
    });
  });

  // ============================================
  // createDefaultPermissionChecker factory
  // ============================================

  describe("createDefaultPermissionChecker", () => {
    it("should create checker with defaults", () => {
      const c = createDefaultPermissionChecker();
      expect(c).toBeInstanceOf(DefaultPermissionChecker);
    });

    it("should create checker with options", () => {
      const handler: PermissionAskHandler = vi.fn();
      const c = createDefaultPermissionChecker({
        askHandler: handler,
        emitEvents: false,
      });

      expect(c.askService.hasHandler()).toBe(true);
    });
  });

  // ============================================
  // Permission Type Inference
  // ============================================

  describe("permission type inference", () => {
    it("should infer bash from tool name", async () => {
      const c = new DefaultPermissionChecker({
        trustManager: new TrustManager({ config: { bash: "allow" } }),
      });
      const context = createTestContext();

      const decision = await c.checkPermission("bash_execute", {}, context);
      expect(decision).toBe("allow");
    });

    it("should infer edit from tool name", async () => {
      const c = new DefaultPermissionChecker({
        trustManager: new TrustManager({ config: { edit: "allow" } }),
      });
      const context = createTestContext();

      const decision = await c.checkPermission("edit_file", {}, context);
      expect(decision).toBe("allow");
    });

    it("should infer webfetch from tool name", async () => {
      const c = new DefaultPermissionChecker({
        trustManager: new TrustManager({ config: { webfetch: "allow" } }),
      });
      const context = createTestContext();

      const decision = await c.checkPermission("fetch_url", {}, context);
      expect(decision).toBe("allow");
    });

    it("should infer bash from command param", async () => {
      const c = new DefaultPermissionChecker({
        trustManager: new TrustManager({ config: { bash: "allow" } }),
      });
      const context = createTestContext();

      const decision = await c.checkPermission("execute", { command: "ls" }, context);
      expect(decision).toBe("allow");
    });
  });
});
