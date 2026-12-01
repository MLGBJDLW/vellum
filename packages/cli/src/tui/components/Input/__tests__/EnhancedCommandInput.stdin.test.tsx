import { cleanup, render } from "ink-testing-library";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BracketedPasteProvider } from "../../../context/BracketedPasteContext.js";
import { MouseProvider } from "../../../context/MouseContext.js";
import { useInput } from "../../../hooks/useTerminalInput.js";
import { ThemeProvider } from "../../../theme/index.js";
import { EnhancedCommandInput } from "../EnhancedCommandInput.js";
import type { SlashCommand } from "../slash-command-utils.js";

afterEach(() => act(() => cleanup()));

function EscapeListener({ onEscape }: { onEscape: () => void }) {
  useInput((_input, key) => {
    if (key.escape) onEscape();
  });
  return null;
}

function renderInput(
  onCommand: (command: SlashCommand) => void,
  onShell?: (command: string) => void,
  onEscape?: () => void
) {
  const onMessage = vi.fn();
  let screen!: ReturnType<typeof render>;
  act(() => {
    screen = render(
      <ThemeProvider>
        <BracketedPasteProvider>
          <MouseProvider enabled={false}>
            {onEscape && <EscapeListener onEscape={onEscape} />}
            <EnhancedCommandInput
              commands={[{ name: "session" }, { name: "help", aliases: ["h"] }]}
              getSubcommands={(command) =>
                command === "session" ? [{ name: "list" }, { name: "new" }] : undefined
              }
              onShell={onShell}
              onCommand={onCommand}
              onMessage={onMessage}
              placeholder="Write a message"
              enableMentions={false}
            />
          </MouseProvider>
        </BracketedPasteProvider>
      </ThemeProvider>
    );
  });
  return { ...screen, onMessage };
}

async function write(stdin: { write: (data: string) => void }, data: string) {
  await act(async () => {
    stdin.write(data);
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
}

describe("EnhancedCommandInput terminal submission", () => {
  it.each([
    ["separate reads", ["\x1b", "/help\r"]],
    ["one read", ["\x1b/help\r"]],
    ["command name in the next read", ["\x1b/", "help\r"]],
  ] as const)("submits a slash command typed immediately after Escape (%s)", async (_, chunks) => {
    const onCommand = vi.fn();
    const onEscape = vi.fn();
    const screen = renderInput(onCommand, undefined, onEscape);
    await act(async () => {
      for (const chunk of chunks) screen.stdin.write(chunk);
    });
    expect(onEscape).toHaveBeenCalledOnce();
    expect(onEscape).toHaveBeenCalledBefore(onCommand);
    expect(onCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ raw: "/help" }));
    expect(screen.onMessage).not.toHaveBeenCalled();
  });

  it("submits a bracketed image paste without adding base64 to the visible draft", async () => {
    const screen = renderInput(vi.fn());
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIA6WPR3wAAAABJRU5ErkJggg==";
    await write(screen.stdin, `\x1b[200~data:image/png;base64,${png}\x1b[201~`);
    await vi.waitFor(() => expect(screen.lastFrame()).toContain("1 image(s) attached"));
    expect(screen.lastFrame()).not.toContain(png);
    await write(screen.stdin, "Describe the picture\r");
    expect(screen.onMessage).toHaveBeenCalledExactlyOnceWith("Describe the picture", [
      { data: png, mimeType: "image/png" },
    ]);
  });

  it("keeps typed tildes in chat when the host shell is unavailable", async () => {
    const screen = renderInput(vi.fn());
    await write(screen.stdin, "~");
    await write(screen.stdin, "/notes\r");
    expect(screen.onMessage).toHaveBeenCalledExactlyOnceWith("~/notes");
  });

  it("routes only explicitly entered shell mode to local execution and keeps pasted tildes literal", async () => {
    const shell = vi.fn();
    const slash = vi.fn();
    const screen = renderInput(slash, shell);
    await write(screen.stdin, "\x1b[200~~/notes\x1b[201~");
    await write(screen.stdin, "\r");
    expect(screen.onMessage).toHaveBeenCalledExactlyOnceWith("~/notes");
    await write(screen.stdin, "~");
    expect(screen.lastFrame()).toContain("Shell command");
    await write(screen.stdin, "ls\r");
    await write(screen.stdin, "/bin/pwd\r");
    expect(shell.mock.calls).toEqual([["ls"], ["/bin/pwd"]]);
    expect(slash).not.toHaveBeenCalled();
    await write(screen.stdin, "~");
    await write(screen.stdin, "\x1b[A");
    expect(screen.lastFrame()).toContain("~/notes");
  });

  it("restores the draft on the first Down and handles coalesced history keys and edits", async () => {
    const screen = renderInput(vi.fn());
    await write(screen.stdin, "first\rsecond\r");
    await write(screen.stdin, "unfinished");
    await write(screen.stdin, "\x1b[A\x1b[A\x1b[B\x1b[B!");
    expect(screen.lastFrame()).toContain("unfinished!");
    await write(screen.stdin, "\r");
    expect(screen.onMessage).toHaveBeenLastCalledWith("unfinished!");
    await write(screen.stdin, "\x1b[A\x1b[B");
    expect(screen.lastFrame()).toContain("Write a message");
  });

  it.each(["/session list", "/help", "/h", "/seesion", "/seesion list"])(
    "submits and clears a fully typed command %s with one Enter",
    async (command) => {
      const onCommand = vi.fn();
      const screen = renderInput(onCommand);
      await write(screen.stdin, command);
      await write(screen.stdin, "\r");
      expect(onCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ raw: command }));
      expect(screen.lastFrame()).toContain("Write a message");
      expect(screen.lastFrame()).not.toContain(command);
    }
  );

  it("completes partial commands with Enter and exact commands with Tab without submitting", async () => {
    const onCommand = vi.fn();
    const screen = renderInput(onCommand);
    await write(screen.stdin, "/sess");
    await write(screen.stdin, "\r");
    expect(onCommand).not.toHaveBeenCalled();
    expect(screen.lastFrame()).toContain("/session ");
    await write(screen.stdin, "list");
    await write(screen.stdin, "\t");
    expect(onCommand).not.toHaveBeenCalled();
    expect(screen.lastFrame()).toContain("/session list ");
    await write(screen.stdin, "\r");
    expect(onCommand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ raw: "/session list" })
    );
    expect(screen.lastFrame()).toContain("Write a message");
  });

  it("clears a submitted command before accepting text from the same input chunk", async () => {
    const onCommand = vi.fn();
    const screen = renderInput(onCommand);
    await write(screen.stdin, "/session list");
    await write(screen.stdin, "\rnext draft\r");
    expect(onCommand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ raw: "/session list" })
    );
    expect(screen.onMessage).toHaveBeenCalledExactlyOnceWith("next draft");
    expect(screen.lastFrame()).toContain("Write a message");
  });

  it("uses the current editor text when typing and Enter arrive before the completion menu updates", async () => {
    const onCommand = vi.fn();
    const screen = renderInput(onCommand);
    await write(screen.stdin, "/sess");
    await write(screen.stdin, "ion list\r");
    expect(onCommand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ raw: "/session list" })
    );
    expect(screen.lastFrame()).toContain("Write a message");
  });

  it("keeps submitted commands in history without restoring the preceding draft", async () => {
    const onCommand = vi.fn();
    const screen = renderInput(onCommand);
    await write(screen.stdin, "/session list");
    await write(screen.stdin, "\r");
    await write(screen.stdin, "old draft");
    await write(screen.stdin, "\x1b[A");
    expect(screen.lastFrame()).toContain("/session list");
    await write(screen.stdin, "\r");
    expect(onCommand).toHaveBeenCalledTimes(2);
    expect(screen.lastFrame()).toContain("Write a message");
    await write(screen.stdin, "next draft");
    await write(screen.stdin, "\x1b[B");
    expect(screen.lastFrame()).toContain("next draft");
  });

  it("keeps the next draft while an asynchronous command is running and after it finishes", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const onCommand = vi.fn(() => pending);
    const screen = renderInput(onCommand);
    await write(screen.stdin, "/session list");
    await write(screen.stdin, "\r");
    expect(screen.lastFrame()).toContain("Write a message");
    await write(screen.stdin, "next draft");
    await act(async () => {
      finish();
      await pending;
    });
    expect(screen.lastFrame()).toContain("next draft");
    await write(screen.stdin, "\r");
    expect(screen.onMessage).toHaveBeenCalledExactlyOnceWith("next draft");
    expect(onCommand).toHaveBeenCalledTimes(1);
  });
});
