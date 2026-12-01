# Vellum TUI Documentation

> Terminal User Interface components and hooks for the Vellum CLI

## Overview

The Vellum TUI is a React-based terminal interface built with [Ink](https://github.com/vadimdemedes/ink). It provides a modular, themeable, and accessible interface for interacting with the AI agent.

## Troubleshooting: Windows VS Code terminal flicker/tearing

### Symptoms

- On Windows, when running Vellum in VS Code’s Integrated Terminal (TTY), the screen may **flicker** or **tear** during rapid UI updates.

### Fix

- Vellum now enables **DEC 2026 Synchronized Output** (buffered stdout) by default in supported TTY terminals. In most cases, this removes flicker/tearing **without requiring any VS Code setting changes**.

### PowerShell/ConPTY Default Behavior

- In PowerShell + ConPTY environments, Vellum **disables** the alternate buffer by default to avoid flickering when the screen is full of messages.
- To force enable it, set the following in `~/.vellum/settings.json`:
  - `ui.alternateBuffer: true`

### If the issue still happens

- As a temporary workaround, you can disable ConPTY in VS Code:
  - `terminal.integrated.windowsEnableConpty=false`

### Trade-offs

- Disabling ConPTY can reduce ANSI/colour capabilities in the integrated terminal (e.g. truecolor / 256-color may degrade).

## Table of Contents

- [Architecture](#architecture)
- [Components](#components)
- [Quick keybindings](#quick-keybindings)
- [Mouse and Thinking controls](#mouse-and-thinking-controls)
- [Context Providers](#context-providers)
- [Hooks](#hooks)
- [Themes](#themes)
- [Usage Examples](#usage-examples)

---

## Quick keybindings

Vellum’s sidebar panels are designed to be discoverable via keyboard. When the TUI is focused, these shortcuts jump directly to common panels:

| Shortcut | Action |
|---|---|
| `Alt+K` | Show/hide the workspace sidebar |
| `Alt+B` | Focus the sidebar or return to chat |
| `Alt+Left` / `Alt+Right` | Cycle sidebar panels while focused |
| `Esc` | Return from the sidebar to chat |
| `Alt+G` | Open **Activity** panel |
| `Alt+O` | Open **Connections** panel |
| `Alt+P` | Open **Memory** panel |
| `Alt+T` | Open **Tasks** panel |
| `Alt+S` | Open **Checkpoints** panel |
| `Alt+L` | Open **Code tools** panel |
| `Ctrl+S` | Open **Sessions** picker |
| `Alt+E` | Expand or collapse the active Thinking block, including while streaming |

The sidebar has its own keyboard focus. Typing in the composer cannot activate a task or checkpoint. Below 96 columns, focusing the sidebar opens it in the content pane; returning to chat preserves the draft and history position.

The **Tasks** panel contains a nested **Subagents** window whenever work has been
delegated. It shows every concurrent worker separately, its actual status, and its
latest tool or activity. Waiting workers appear first, followed by active work,
failures, and recent completed receipts. Failure and cancellation remain visible
after the parent continues. The counter shows active workers / retained workers;
it is not a completion percentage.

While Tasks has focus, press `a` to switch between the task list and subagents.
Use arrows or the mouse wheel to browse workers, and `Enter` or a click to inspect
the task, recorded turns, token usage, and effective provider/model (or delegation
ID when model information is unavailable). On short terminals the
focused section uses the available space; the other section remains a one-line
switch. No worker controls consume composer input. Stream activity is coalesced
locally, and reopening the sidebar reads the runtime snapshot rather than
reconstructing workers from text or creating another execution system.

Responses, tool results, and streaming text share one scrollable viewport. PageUp pauses following; additional output and typing preserve your reading position. PageDown to the bottom resumes following. Arrow keys stay with the composer while it is focused. Mouse wheel events over the sidebar do not move chat history.

Set `VELLUM_REDUCED_MOTION=1` to disable decorative clock animations and skip the startup transition. Loading states remain visible. Scrollbar feedback only animates while active, and completed tool rows and text inputs do not subscribe to animation frames.

Active tool calls use Vellum's writing quill. The nib draws a short ink stroke and lifts inside three fixed terminal cells. The label stays in place on narrow screens. All quills use a shared clock. Set `VELLUM_ICONS=ascii` for the plain-text stroke, `VELLUM_REDUCED_MOTION=1` for a still quill, or `NO_COLOR=1` for monochrome output.

Before the first visible token, the transcript shows **Waiting for response…** and elapsed time. A Thinking block appears when the provider sends reasoning. You can press Enter to steer a silent request, or Esc to stop it and send a fresh message. An already-running tool finishes before steering is applied.

## Mouse and Thinking controls

Use `/mouse` or `/mouse status` to inspect the current mouse mode. Mode changes take effect immediately in the running session; restarting restores the configured defaults.

| Command | Behavior |
|---|---|
| `/mouse on` | Enable clicking, wheel scrolling, and scrollbar dragging |
| `/mouse wheel` | Enable wheel scrolling without clicks or dragging |
| `/mouse off` | Stop capturing mouse input and return handling to the terminal |

With full mouse mode enabled, drag the scrollbar thumb to move through chat history, or click the track above or below it to page. Scrolling away from the bottom pauses following: incoming streamed text and typing in the composer preserve the reading position. Click **Reading history · Click to return to latest**, click the new-message banner, or scroll back to the bottom to resume following.

Click the model or mode in the status bar to open its selector, then click an available row to select it. In the model selector, the wheel moves focus within the visible list; `Enter` confirms the focused model. The **Display: Full/Compact** control can also be clicked. Approval and option dialogs accept clicks on their available choices. While a dialog is open, background controls do not receive those clicks.

The mode menu offers all four existing modes (`orch`, `vibe`, `plan`, `spec`). The bottom-left footer has one mode control, including its execution level (for example, `orch·L0`); the duplicate agent label has been removed. Click the status bar's Effort selector to choose model-supported reasoning effort, or click the approval indicator to view pending approvals. Opening this queue does not change the approval policy.

| Surface | Mouse actions |
|---|---|
| Slash and `@` completion | Click command, nested command, mention type, directory, or file; wheel within the candidate list. Click completes text; `Enter` executes. |
| Settings | `/settings` opens the saved-preferences panel; click category tabs, editable values, confirm/cancel, and close. Explicit `/settings <key> <value>` remains supported. |
| Sessions and checkpoints | Select/preview/open sessions, navigate checkpoint rows, inspect diffs, create/refresh checkpoints, and confirm or cancel restore actions. |
| Sidebar | Click previous/next to switch among six panels, close the sidebar, or click a panel action to focus it. History mouse controls remain available while the sidebar has keyboard focus. |
| LSP setup | Read actual installed status, detect project languages, install available servers through the configured LSP hub, and view errors. Detection alone does not install servers. |
| Dialogs and notices | Click permission/option choices, skip, trust decisions, onboarding choices, branch actions, help close, and notice dismissal. Disabled or covered actions remain inactive. |

Wheel input belongs to the visible list under the pointer. Only the frontmost overlay receives input. Token counts, costs, health indicators, and other passive readouts remain display-only.

Click a Thinking header, or press `Alt+E` for the active block, to expand or collapse it. This works during streaming and in **Compact** display mode. A collapsed block occupies one row, such as `▸ Thinking · Checking input routing`. Its activity title preserves the latest complete provider heading or concrete intent sentence, such as `Inspect package.json` or `Run the focused tests`. Complete sentences update the title even before the next newline; partial fragments and fenced code never become titles. This uses the received model content without extra model requests, and parsing remains bounded during long streams. Expanding shows all received thinking content with its existing inline formatting. Manual expansion or collapse is preserved as streaming continues and completes.

The sidebar shows actual last-request context occupancy as a progress bar: green below 50%, yellow from 50% to 79%, and red at 80% or above. The numeric percentage and token counts remain visible without relying on color. `~` marks estimates after compaction; `?` marks unknown usage or an unknown model limit. Over-capacity values retain their actual percentage while the bar stops at full. Cumulative session tokens remain a separate footer readout.

In Windows Terminal, hold `Shift` while dragging to select text with the terminal's native selection when Vellum is capturing the mouse. Use `/mouse off` when you want the terminal to handle all mouse input.

## Architecture

```text
packages/cli/src/tui/
├── adapters/          # External service adapters
├── components/        # UI components
│   ├── Input/         # Text input components
│   ├── Messages/      # Message display
│   ├── StatusBar/     # Status indicators
│   ├── Tools/         # Tool approval UI
│   └── session/       # Session management
├── context/           # React context providers
├── hooks/             # Custom React hooks
├── i18n/              # Internationalization
└── theme/             # Theming system
```

---

## Components

### RootProvider

The root provider composes all context providers in the correct order.

```tsx
import { RootProvider } from "@butlerw/vellum";

<RootProvider
  theme="dark"                           // Theme preset or custom theme
  initialAppState={{ vimMode: true }}    // Initial app state
  initialMessages={[]}                   // Initial messages
>
  <App />
</RootProvider>
```

**Props:**

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `theme` | `ThemePreset \| VellumTheme` | `"dark"` | Theme configuration |
| `initialAppState` | `Partial<AppState>` | `{}` | Initial application state |
| `initialMessages` | `Message[]` | `[]` | Initial conversation messages |

---

### Layout

Main application layout with configurable regions.

```tsx
import { Layout } from "@butlerw/vellum";

<Layout
  header={<StatusBar />}
  footer={<TextInput />}
  sidebar={<Sidebar />}
  showSidebar={true}
  compactMode={false}
>
  <MessageList messages={messages} />
</Layout>
```

**Props:**

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `header` | `ReactNode` | - | Header region content |
| `footer` | `ReactNode` | - | Footer region content |
| `sidebar` | `ReactNode` | - | Sidebar region content |
| `showSidebar` | `boolean` | `true` | Show/hide sidebar |
| `compactMode` | `boolean` | auto | Force compact mode |

**Features:**

- Auto-detects compact mode for narrow terminals (< 96 columns)
- Responsive sidebar width (26% of terminal, normally 28–44 columns)
- Theme-aware border styling

---

### TextInput

Multiline text input with keyboard handling.

```tsx
import { TextInput } from "@butlerw/vellum";

<TextInput
  value={value}
  onChange={setValue}
  onSubmit={handleSubmit}
  placeholder="Type a message..."
  multiline={true}
  maxLength={4000}
/>
```

**Props:**

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `value` | `string` | required | Current input value |
| `onChange` | `(value: string) => void` | required | Value change handler |
| `onSubmit` | `(value: string) => void` | - | Submit handler |
| `placeholder` | `string` | - | Placeholder text |
| `multiline` | `boolean` | `false` | Enable multiline mode |
| `disabled` | `boolean` | `false` | Disable input |
| `maxLength` | `number` | - | Maximum character length |
| `focused` | `boolean` | `true` | Enable keyboard handling |

**Keyboard Shortcuts:**

| Key | Single-line | Multiline |
|-----|-------------|-----------|
| `Enter` | Submit | New line |
| `Shift+Enter` | - | New line |
| `Ctrl+Enter` | - | Submit |
| `Arrow keys` | Navigate | Navigate |
| `Backspace` | Delete | Delete |

---

### MessageList

Displays conversation messages with auto-scroll.

```tsx
import { MessageList } from "@butlerw/vellum";

<MessageList
  messages={messages}
  autoScroll={true}
  maxHeight={20}
  onScrollChange={(isAtBottom) => setShowNewIndicator(!isAtBottom)}
/>
```

**Props:**

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `messages` | `Message[]` | required | Messages to display |
| `autoScroll` | `boolean` | `true` | Auto-scroll on new messages |
| `maxHeight` | `number` | - | Maximum height in lines |
| `onScrollChange` | `(isAtBottom: boolean) => void` | - | Scroll position callback |

**Message Structure:**

```typescript
interface Message {
  id: string;
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  timestamp: Date;
  isStreaming?: boolean;
  toolCalls?: ToolCallInfo[];
}
```text

---

### StatusBar

Displays model, tokens, trust mode, and thinking status.

```tsx
import { StatusBar } from "@butlerw/vellum";

<StatusBar
  model={{ provider: "anthropic", model: "claude-3-opus" }}
  tokens={{ current: 5000, max: 100000 }}
  trustMode="auto"
  thinking={{ active: true, budget: 10000, used: 2500 }}
  showBorder={true}
/>
```

**Props:**

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `model` | `ModelIndicatorProps` | - | Model information |
| `tokens` | `TokenCounterProps` | - | Token usage |
| `trustMode` | `"ask" \| "auto" \| "full"` | - | Trust mode |
| `showBorder` | `boolean` | `false` | Show border |

---

### PermissionDialog

Tool approval dialog with risk assessment.

```tsx
import { PermissionDialog } from "@butlerw/vellum";

<PermissionDialog
  execution={toolExecution}
  riskLevel="medium"
  onApprove={handleApprove}
  onReject={handleReject}
  onApproveAlways={handleAlwaysAllow}
/>
```

**Props:**

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `execution` | `ToolExecution` | required | Tool execution details |
| `riskLevel` | `"low" \| "medium" \| "high" \| "critical"` | required | Risk assessment |
| `onApprove` | `() => void` | required | Approve handler |
| `onReject` | `() => void` | required | Reject handler |
| `onApproveAlways` | `() => void` | - | Always allow handler |
| `isFocused` | `boolean` | `true` | Enable keyboard |

**Risk Level Colors:**

| Level | Color | Icon |
|-------|-------|------|
| `low` | Green | ● |
| `medium` | Yellow | ▲ |
| `high` | Orange | ◆ |
| `critical` | Red | ⬢ |

---

## Context Providers

### AppContext

Manages global application state.

```tsx
import { useApp } from "@butlerw/vellum";

function MyComponent() {
  const { state, setMode, setError, toggleVimMode, setFocusedArea } = useApp();

  return (
    <Box>
      <Text>Mode: {state.mode}</Text>
      <Text>Vim: {state.vimMode ? "ON" : "OFF"}</Text>
    </Box>
  );
}
```

**State Shape:**

```typescript
interface AppState {
  mode: "idle" | "loading" | "streaming" | "waiting" | "error";
  loading: boolean;
  error: Error | null;
  vimMode: boolean;
  focusedArea: "input" | "messages" | "tools" | "status";
}
```text

---

### MessagesContext

Manages conversation messages.

```tsx
import { useMessages } from "@butlerw/vellum";

function MyComponent() {
  const { state, addMessage, updateMessage, clearMessages } = useMessages();

  const sendMessage = () => {
    addMessage({
      id: crypto.randomUUID(),
      role: "user",
      content: "Hello!",
      timestamp: new Date(),
    });
  };

  return <MessageList messages={state.messages} />;
}
```

**Actions:**

| Action | Description |
|--------|-------------|
| `addMessage` | Add a new message |
| `updateMessage` | Update existing message |
| `deleteMessage` | Remove a message |
| `clearMessages` | Clear all messages |
| `setStreaming` | Set streaming state |

---

### ToolsContext

Manages tool execution state and approvals.

```tsx
import { useTools } from "@butlerw/vellum";

function MyComponent() {
  const { state, addExecution, approveExecution, rejectExecution } = useTools();

  return (
    <Box>
      {state.pendingApproval.map((exec) => (
        <PermissionDialog
          key={exec.id}
          execution={exec}
          onApprove={() => approveExecution(exec.id)}
          onReject={() => rejectExecution(exec.id)}
        />
      ))}
    </Box>
  );
}
```

**State Shape:**

```typescript
interface ToolsState {
  executions: ToolExecution[];
  pendingApproval: ToolExecution[];
}

interface ToolExecution {
  id: string;
  toolName: string;
  params: Record<string, unknown>;
  status: "pending" | "approved" | "rejected" | "running" | "complete" | "error";
  result?: unknown;
  error?: Error;
}
```

---

## Hooks

### useVim

Vim modal editing mode hook.

```tsx
import { useVim } from "@butlerw/vellum";

function Editor() {
  const vim = useVim();

  const handleKeyPress = (key: string) => {
    const action = vim.handleKey(key);

    if (action?.type === "motion") {
      moveCursor(action.direction);
    } else if (action?.type === "mode") {
      // Mode changed automatically
    }
  };

  return (
    <Box>
      <Text color={vim.mode === "INSERT" ? "green" : "blue"}>
        -- {vim.mode} --
      </Text>
    </Box>
  );
}
```

**Return Value:**

```typescript
interface UseVimReturn {
  enabled: boolean;
  mode: "NORMAL" | "INSERT" | "VISUAL" | "COMMAND";
  toggle: () => void;
  setMode: (mode: VimMode) => void;
  handleKey: (key: string, modifiers?: KeyModifiers) => VimAction | null;
}
```

**Key Mappings:**

| Key | NORMAL Mode Action |
|-----|-------------------|
| `h/j/k/l` | Move left/down/up/right |
| `w/b/e` | Word forward/backward/end |
| `0/$` | Line start/end |
| `i/a/o` | Enter INSERT mode |
| `v/V` | Enter VISUAL mode |
| `:` | Enter COMMAND mode |
| `d/y/p` | Delete/yank/paste |
| `Escape` | Return to NORMAL |

---

### useHotkeys

Keyboard shortcut management.

```tsx
import { useHotkeys } from "@butlerw/vellum";

function MyComponent() {
  useHotkeys([
    {
      key: "c",
      ctrl: true,
      handler: () => handleCopy(),
      description: "Copy selection",
      scope: "global",
    },
    {
      key: "l",
      ctrl: true,
      handler: () => clearScreen(),
      description: "Clear screen",
    },
    {
      key: "escape",
      handler: () => cancelOperation(),
      scope: "input",
    },
  ]);

  return <Box>...</Box>;
}
```

**Hotkey Definition:**

```typescript
interface HotkeyDefinition {
  key: string;           // Key to match
  ctrl?: boolean;        // Require Ctrl
  shift?: boolean;       // Require Shift
  alt?: boolean;         // Require Alt
  handler: () => void;   // Handler function
  description?: string;  // Help text
  scope?: "global" | "input" | "messages" | "tools";
}
```text

---

### useCopyMode

Visual text selection and clipboard copy.

```tsx
import { useCopyMode } from "@butlerw/vellum";

function MessageViewer() {
  const copyMode = useCopyMode();
  const content = [["H", "e", "l", "l", "o"], ["W", "o", "r", "l", "d"]];

  const handleKey = (key: string) => {
    if (key === "v") {
      copyMode.enterCopyMode();
    } else if (copyMode.state.active) {
      if (key === "j") copyMode.expandSelection("down");
      if (key === "k") copyMode.expandSelection("up");
      if (key === "y") copyMode.copySelection(content);
      if (key === "escape") copyMode.exitCopyMode();
    }
  };

  return (
    <Box>
      {content.map((line, lineIdx) => (
        <Text key={lineIdx}>
          {line.map((char, colIdx) => (
            <Text
              key={colIdx}
              inverse={copyMode.isInSelection(lineIdx, colIdx)}
            >
              {char}
            </Text>
          ))}
        </Text>
      ))}
    </Box>
  );
}
```

**Return Value:**

```typescript
interface UseCopyModeReturn {
  state: CopyModeState;
  enterCopyMode: () => void;
  exitCopyMode: () => void;
  expandSelection: (direction: "up" | "down" | "left" | "right") => void;
  copySelection: (content: string[][]) => Promise<void>;
  isInSelection: (line: number, col: number) => boolean;
}
```

**Platform Support:**

- macOS: `pbcopy`
- Windows: PowerShell `Set-Clipboard`
- Linux: `xclip` or `xsel`
- Fallback: OSC 52 escape sequence

---

## Themes

### Built-in Themes

| Theme | Description |
|-------|-------------|
| `dark` | Default dark theme |
| `light` | Light theme |
| `dracula` | Dracula color scheme |
| `nord` | Nord color scheme |
| `solarized` | Solarized dark |

### Using Themes

```tsx
import { RootProvider, useTheme } from "@butlerw/vellum";

// With preset
<RootProvider theme="dracula">
  <App />
</RootProvider>

// Access theme in components
function MyComponent() {
  const { theme, setTheme, availableThemes } = useTheme();

  return (
    <Box borderColor={theme.colors.primary}>
      <Text color={theme.colors.text}>Hello</Text>
    </Box>
  );
}
```

### Custom Themes

```typescript
import type { VellumTheme } from "@vellum/shared";

const customTheme: VellumTheme = {
  colors: {
    primary: "#6366f1",
    secondary: "#8b5cf6",
    background: "#0f0f0f",
    surface: "#1a1a1a",
    text: "#ffffff",
    textMuted: "#a3a3a3",
    border: "#333333",
    error: "#ef4444",
    warning: "#f59e0b",
    success: "#10b981",
    info: "#3b82f6",
  },
};

<RootProvider theme={customTheme}>
  <App />
</RootProvider>
```

---

## Usage Examples

### Complete Application

```tsx
import {
  RootProvider,
  Layout,
  TextInput,
  MessageList,
  StatusBar,
  useApp,
  useMessages,
  useVim,
} from "@butlerw/vellum";

function App() {
  const [input, setInput] = useState("");
  const { state: appState } = useApp();
  const { state: messagesState, addMessage } = useMessages();
  const vim = useVim();

  const handleSubmit = (value: string) => {
    addMessage({
      id: crypto.randomUUID(),
      role: "user",
      content: value,
      timestamp: new Date(),
    });
    setInput("");
  };

  return (
    <Layout
      header={
        <StatusBar
          model={{ provider: "anthropic", model: "claude-3" }}
          tokens={{ current: 1000, max: 100000 }}
        />
      }
      footer={
        <TextInput
          value={input}
          onChange={setInput}
          onSubmit={handleSubmit}
          placeholder="Type a message..."
          multiline
        />
      }
    >
      <MessageList
        messages={messagesState.messages}
        autoScroll
      />
    </Layout>
  );
}

// Entry point
render(
  <RootProvider theme="dark" initialAppState={{ vimMode: false }}>
    <App />
  </RootProvider>
);
```

### Tool Approval Flow

```tsx
import { useTools, PermissionDialog, ApprovalQueue } from "@butlerw/vellum";

function ToolApprovalManager() {
  const { state, approveExecution, rejectExecution } = useTools();

  if (state.pendingApproval.length === 0) {
    return null;
  }

  const current = state.pendingApproval[0];

  return (
    <PermissionDialog
      execution={current}
      riskLevel={assessRisk(current.toolName)}
      onApprove={() => approveExecution(current.id)}
      onReject={() => rejectExecution(current.id)}
    />
  );
}
```

### Vim Mode Integration

```tsx
import { useVim, useApp } from "@butlerw/vellum";

function VimEditor() {
  const vim = useVim();
  const { toggleVimMode } = useApp();

  useHotkeys([
    {
      key: "escape",
      handler: () => {
        if (vim.mode !== "NORMAL") {
          vim.setMode("NORMAL");
        }
      },
    },
  ]);

  return (
    <Box flexDirection="column">
      <Text dimColor>
        Vim: {vim.enabled ? vim.mode : "OFF"} | Press Ctrl+V to toggle
      </Text>
      <TextInput
        value={value}
        onChange={setValue}
        onKeyPress={(key) => {
          if (vim.enabled) {
            const action = vim.handleKey(key);
            // Handle action...
          }
        }}
      />
    </Box>
  );
}
```text

---

## Accessibility

The TUI includes accessibility features:

- **Screen Reader Support**: `ScreenReaderLayout` and `AdaptiveLayout` components
- **Keyboard Navigation**: Full keyboard support for all interactions
- **Focus Management**: Proper focus trapping in dialogs
- **High Contrast**: Themes designed for readability

```tsx
import { AdaptiveLayout, ScreenReaderLayout } from "@butlerw/vellum";

// Auto-detects screen reader
<AdaptiveLayout>
  <App />
</AdaptiveLayout>

// Force screen reader mode
<ScreenReaderLayout>
  <App />
</ScreenReaderLayout>
```text

---

## Internationalization

The TUI supports multiple languages via i18n:

```tsx
import { useTranslation } from "@butlerw/vellum";

function MyComponent() {
  const { t } = useTranslation();

  return <Text>{t("messages.welcome")}</Text>;
}
```

Locale files are located in `packages/cli/src/tui/i18n/locales/{lang}/tui.json`.

---

## Best Practices

1. **Use Context Providers**: Always wrap your app in `RootProvider`
2. **Theme Consistency**: Use `useTheme()` for colors instead of hardcoding
3. **Keyboard First**: Ensure all actions are keyboard-accessible
4. **State Management**: Use provided contexts instead of local state for shared data
5. **Error Handling**: Use `useApp().setError()` for consistent error display

---

## API Reference

For complete TypeScript types and API documentation, see the source files in `packages/cli/src/tui/`.

## Conversation continuity (0.6.1)

- When the latest assistant reply includes an explicit `Next step:` or `下一步：`, the empty composer offers it as a dim draft. Press Tab to accept, edit freely, then Enter to send. Suggestions never start a request automatically.
- During a running task, Enter submits steering immediately through the existing task driver. Active tools finish safely before the correction takes effect; a mouse click is unnecessary.
- Use `/think effort` or the footer Effort selector. `auto` uses the model default, and `none` is offered only if the model advertises it. `/think on`, `/think off`, `--budget`, `Ctrl+T`, the model selector's T toggle and `think.enabled`/`think.budget` settings are removed. Existing saved enable/budget/priority fields are ignored by the CLI; remove them when migrating configuration. Display controls remain independent.
- Sidebar Status shows the latest main-agent prompt occupancy and the selected model's context window. It never compares cumulative session token spend to one context window. After compaction, tokenizer measurements are explicitly marked as estimates; delegated requests do not replace the main-agent measurement. Unknown limits remain unknown.
- Footer input/output totals include cache and reasoning exactly once. Cache hit percentage is cache reads divided by total input tokens; cache writes are not hits. Costs use the existing detailed pricing calculator and are prefixed with `~` because catalog estimates are not provider invoices.
- A response stopped by the provider's output-token limit continues through the same task loop. Empty or identical repeated output does not trigger unlimited continuation. Cancellation, explicit budgets and loop detection still apply.

## Session and workspace continuity (0.8.1)

- Tasks belong to a session within a workspace. Starting another session clears the previous plan; returning to the original session restores it. Both task tools use the same records. Unowned legacy `.vellum/todos.json` files are preserved, but are not automatically assigned to new sessions.
- Enter submits an already complete slash command, including `/session list`. Tab or Enter on a partial command completes it. Submitted text clears immediately, and a new draft typed while a command is running is preserved.
- In the interactive CLI, the primary agent can call `switch_workspace` with an existing directory. For example, ask it to switch to a neighboring project before continuing. Relative paths resolve from the current workspace. The header, Git status, project instructions, skills, task storage, delegation runtime and language services follow the new directory. Conversation history remains in the current session.
- Workspace changes run as a single tool call after delegated work finishes. Invalid directories, cancelled preparation and failed setup leave the previous workspace active. Subagents cannot change the primary workspace.

## Images and documents

Paste an image into the composer with Ctrl+V or Alt+V when your terminal forwards the key. Bracketed paste also accepts a PNG, JPEG, GIF or WebP data URI. The composer shows an attachment count. Enter sends the image with your text, and Escape clears attachments from an empty draft. The combined draft image limit is 5 MiB. On Linux the native clipboard uses `wl-paste` on Wayland or `xclip` on X11.

Attach a workspace file using `@file:` or ask the agent to use `read_file`. Word documents provide paragraph text, spreadsheets provide sheet names and cell references, and PDFs provide their embedded text. CSV files retain their original rows. A scanned PDF needs OCR before it has searchable text. Image-capable models also receive supported image files and images returned by browser or MCP tools.

## Memory and background commands

Project notes saved with `save_memory` and shown by the memory sidebar share `.vellum/memory.json`. Older namespaced JSON and Markdown notes are imported on the next write. Use `recall_memory` to browse keys or retrieve a note. A personal preference requires explicit approval in a trusted project. Approved personal preferences are stored in `~/.vellum/personal-memory.json` and can appear alongside relevant project notes at the start of a trusted primary session.

To continue work while a command runs, ask the agent to start `shell` with `isBackground: true`. The result includes a `processId`. Use `shell_session` to list jobs, poll recent stdout and stderr, send stdin or stop a process tree. Include a newline in stdin to submit a line. Jobs belong to the current session and are reclaimed when Vellum closes it or changes workspace.
