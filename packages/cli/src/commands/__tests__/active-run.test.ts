import { describe, expect, it, vi } from "vitest";
import { executeTaskCommand } from "../active-run.js";

describe("commands during an active task", () => {
  const active = { closing: false, finished: new Promise<void>(() => {}) };

  it.each(["/resume other", "/session resume other", "/clear", "/new", "/reset", "/model other"])(
    "does not dispatch session-changing command %s until idle",
    async (text) => {
      const execute = vi.fn(async () => ({ kind: "success" as const }));
      expect((await executeTaskCommand(text, () => active, execute)).kind).toBe("error");
      expect(execute).not.toHaveBeenCalled();
      expect((await executeTaskCommand(text, () => null, execute)).kind).toBe("success");
      expect(execute).toHaveBeenCalledOnce();
    }
  );

  it.each(["/thinking effort high", "/help", "/status"])(
    "dispatches %s even when the stopped task is still cleaning up",
    async (text) => {
      const execute = vi.fn(async () => ({ kind: "success" as const }));
      await executeTaskCommand(text, () => active, execute);
      await executeTaskCommand(text, () => ({ ...active, closing: true }), execute);
      expect(execute).toHaveBeenCalledTimes(2);
    }
  );

  it.each([false, true])(
    "retains a command submitted while a stopped stream releases its session (new task=%s)",
    async (newTask) => {
      let finish!: () => void;
      const finished = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let task: { finished: Promise<void>; closing: boolean } | null = { finished, closing: true };
      const execute = vi.fn(async () => ({ kind: "success" as const }));
      const result = executeTaskCommand("/session list", () => task, execute);
      expect(execute).not.toHaveBeenCalled();
      task = newTask ? active : null;
      finish();
      expect((await result).kind).toBe(newTask ? "error" : "success");
      expect(execute).toHaveBeenCalledTimes(newTask ? 0 : 1);
    }
  );
});
