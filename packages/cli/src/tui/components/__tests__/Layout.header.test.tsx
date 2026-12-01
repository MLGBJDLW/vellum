import { PassThrough } from "node:stream";
import { Box, render as renderInk, Text } from "ink";
import { cleanup, render } from "ink-testing-library";
import { act } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../../context/MessagesContext.js";
import { ThemeProvider } from "../../theme/index.js";
import { BacktrackControls } from "../backtrack/BacktrackControls.js";
import { Autocomplete } from "../Input/Autocomplete.js";
import { TextInput } from "../Input/TextInput.js";
import { Layout } from "../Layout.js";
import { MessageList } from "../Messages/MessageList.js";
import { TipBanner } from "../TipBanner.js";

const terminal = vi.hoisted(() => {
  // Ink chooses its non-interactive CI renderer once, at import time.
  vi.stubEnv("CI", "false");
  vi.stubEnv("CONTINUOUS_INTEGRATION", "false");
  return { alternate: false, width: 80, height: 24 };
});
let originalTTY: PropertyDescriptor | undefined;

vi.mock("../../hooks/useTerminalSize.js", () => ({
  useTerminalDimensions: () => ({
    width: terminal.width,
    height: terminal.height,
    isNarrow: terminal.width <= 80,
    maxContentWidth: terminal.width - 2,
  }),
}));

beforeEach(() => {
  Object.assign(terminal, { alternate: false, width: 80, height: 24 });
  originalTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
});
afterAll(() => vi.unstubAllEnvs());
afterEach(() => {
  act(() => cleanup());
  if (originalTTY) Object.defineProperty(process.stdout, "isTTY", originalTTY);
  else Reflect.deleteProperty(process.stdout, "isTTY");
});

const history: Message = {
  id: "layout-history",
  role: "assistant",
  timestamp: new Date(0),
  content: Array.from(
    { length: 100 },
    (_, index) => `History item ${index}: reading position`
  ).join("\n"),
};

function header() {
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between">
        <Box flexGrow={1}>
          <TipBanner
            compact
            onDismiss={vi.fn()}
            tip={{
              id: "quick-help",
              icon: "Hint:",
              title: "Quick Help",
              content: "Press /help anytime to see available commands and keyboard shortcuts.",
              category: "features",
              trigger: {},
              priority: 1,
              dismissable: true,
            }}
          />
        </Box>
      </Box>
      <BacktrackControls
        backtrackState={{
          canUndo: true,
          canRedo: false,
          forkCount: 0,
          currentBranch: "Main",
          currentIndex: 5,
          historyLength: 6,
        }}
        branches={[
          {
            id: "main",
            name: "Main",
            forkPoint: 0,
            history: [],
            parentBranchId: null,
            createdAt: 0,
          },
        ]}
        onUndo={vi.fn()}
        onRedo={vi.fn()}
        onCreateBranch={vi.fn()}
        onSwitchBranch={vi.fn()}
      />
    </Box>
  );
}

function tree(open: boolean) {
  return (
    <ThemeProvider>
      <Box width={80}>
        <Layout
          header={header()}
          footer={<Text>Footer status</Text>}
          workspace="workspace-fixture"
          showSidebar={false}
        >
          <Box flexDirection="column" flexGrow={1}>
            <MessageList messages={[history]} useAltBuffer={terminal.alternate} />
          </Box>
          <Box flexDirection="column" flexShrink={0}>
            <TextInput value={open ? "/mode " : ""} onChange={vi.fn()} />
            {open && (
              <Autocomplete
                input=""
                options={["orch", "plan", "spec", "vibe"]}
                onSelect={vi.fn()}
                onCancel={vi.fn()}
              />
            )}
          </Box>
        </Layout>
      </Box>
    </ThemeProvider>
  );
}

describe("fixed header with a growing autocomplete composer", () => {
  it.each([false, true])(
    "preserves tip/backtrack/separator in 24 rows (alternate buffer: %s)",
    async (alternate) => {
      terminal.alternate = alternate;
      let screen!: ReturnType<typeof render>;
      await act(async () => {
        screen = render(tree(false));
        await new Promise((resolve) => setTimeout(resolve, 100));
      });
      const before = screen.lastFrame() ?? "";
      expect(before).toContain("keyboard shortcuts.");
      expect(before).toContain("^Z undo");
      expect(before).toContain("workspace-fixture");
      const headerEnd = before.split("\n").findIndex((line) => line.includes("workspace-fixture"));
      const headerRows = before.split("\n").slice(0, headerEnd + 1);
      expect(headerRows.length).toBe(6);
      await act(async () => {
        screen.rerender(tree(true));
        await new Promise((resolve) => setTimeout(resolve, 100));
      });
      const after = (screen.lastFrame() ?? "").split("\n");
      expect(after.slice(0, headerRows.length)).toEqual(headerRows);
      expect(after[headerEnd]).not.toContain("History item");
      expect(after.join("\n")).toContain("Footer status");
      expect(after.join("\n")).toContain("vibe");
      expect(after.length).toBeLessThanOrEqual(24);
    }
  );
});

describe("interactive layout repainting", () => {
  it.each([
    { width: 60, height: 16, alternate: false },
    { width: 120, height: 40, alternate: false },
    { width: 80, height: 24, alternate: true },
  ])(
    "updates text without clearing the $width×$height terminal (alternate: $alternate)",
    async (size) => {
      Object.assign(terminal, size);
      const stdout = Object.assign(new PassThrough(), {
        isTTY: true,
        columns: size.width,
        rows: size.height,
      });
      let output = "";
      let frame = "";
      stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
      });
      const view = (text: string) => (
        <ThemeProvider>
          <Layout header={<Text>Header</Text>} footer={<Text>Footer</Text>}>
            <Text>{text}</Text>
          </Layout>
        </ThemeProvider>
      );
      let screen!: ReturnType<typeof renderInk>;
      await act(async () => {
        screen = renderInk(view("Initial"), {
          stdout: stdout as unknown as NodeJS.WriteStream,
          alternateBuffer: size.alternate,
          incrementalRendering: true,
          patchConsole: false,
          exitOnCtrlC: false,
          onRender: (metrics) => {
            frame = metrics.output;
          },
        });
      });
      try {
        await vi.waitFor(() => expect(output).toContain("Footer"));
        for (const update of ["Typing", "Streaming"]) {
          output = "";
          act(() => screen.rerender(view(update)));
          await vi.waitFor(() => expect(output).toContain(update));
          expect(output.includes("\x1b[2J")).toBe(false);
          expect(output.includes("\x1b[3J")).toBe(false);
        }
        expect(frame.split("\n")).toHaveLength(size.height - (size.alternate ? 0 : 1));
        output = "";
        screen.recalculateLayout();
        expect(output).toBe("");
      } finally {
        act(() => screen.unmount());
        screen.cleanup();
      }
    }
  );
});
