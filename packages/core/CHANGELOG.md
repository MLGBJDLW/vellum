# @vellum/core

## 0.4.5

### Patch Changes

- [#109](https://github.com/MLGBJDLW/vellum/pull/109) [`499682b`](https://github.com/MLGBJDLW/vellum/commit/499682bc1a4c51e3dbc8d0d1a545a97d1461905e) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Honor all four approval policies in chat, delegated tasks, and headless runs. Show the selected policy in the terminal, avoid duplicate prompts for the same operation, and allow ordinary commands under full-auto in a new workspace. Project configuration and services still require workspace trust.

## 0.4.4

### Patch Changes

- Publish accepted completion summaries as assistant messages and repair empty summaries. Check the published CLI package, detect its package manager through symlinks, and support cancellable updates.
- Updated dependencies:
  - @vellum/shared@0.1.3
  - @vellum/provider@0.7.0
  - @vellum/sandbox@0.1.4

## 0.4.3

### Patch Changes

- Steer a silent model request before its first event, or press Esc and send a fresh prompt while the old connection closes. Keep project instructions, tool restrictions and partial responses across interruptions. The terminal shows the wait for a provider separately from received reasoning and draws active tools with a three-cell writing quill. Explicit Unicode, ASCII, reduced motion and monochrome settings are supported.

- Refresh the model catalog across all 17 adapters. Add current GPT-6.2, Qwen, GLM and Grok routes, correct legacy identifiers, and use native discovery where the provider exposes an account or local inventory. Request visible Claude adaptive thinking summaries when enabled. Preserve the previous local inventory on discovery failure and clear removed models after a successful empty response. Long-context cost estimates use the published input, output and cache rates for the matching pricing tier.
- Updated dependencies [`049d993`, `049d993`]:
  - @vellum/provider@0.6.0
  - @vellum/shared@0.1.2
  - @vellum/sandbox@0.1.3

## 0.4.2

### Patch Changes

- Drain project-instruction watcher startup before cleanup, prevent disposed integrations from restarting, and handle background watcher errors without unhandled rejections.

- Prevent non-interactive commands from hanging on open stdin, preserve UTF-8 output
  across stream boundaries, and retain the available prefix when sandbox output exceeds
  its byte limit. Cancel complete subprocess trees through one shared implementation,
  correctly distinguish cancellation from timeout, and avoid blocking the Windows
  event loop during process cleanup. Handle background startup failures without
  unhandled process errors and preserve captured output when display callbacks fail.
  Resolve Windows termination tools from the system directory without relying on
  PATH, report cleanup failures with a direct-child fallback, and honor cancellation
  that arrives before background startup is acknowledged.
- Updated dependencies [`0af96f4`, `ee3651c`]:
  - @vellum/provider@0.5.1
  - @vellum/sandbox@0.1.2

## 0.4.1

### Patch Changes

- Isolate task plans and transcript loading by session, submit complete slash commands on the first Enter, and preserve new input while commands run. Unify footer colors and tool activity around theme-aware Vellum ink motion with reduced-motion and ASCII support. Add coordinated workspace switching for the interactive primary agent, keeping project services, tools and the workspace header synchronized without restarting the conversation.

## 0.4.0

### Minor Changes

- Persist subagent plans and receipt-complete conversation checkpoints, resume interrupted work with current permissions, and prevent overlapping recovery. Queue workers within concurrency limits, preserve explicit budgets, and report failures and cancellations accurately.

  Add a live Subagents window inside Tasks with bounded activity updates, keyboard and mouse navigation, worker details, and layouts for narrow terminals. Unify CLI delegation and recovery with the existing worker runtime and remove the obsolete status-only resumption path.

  Refresh all 17 provider integrations against official model catalogs, add newly documented model families, correct Qwen thinking and tool capabilities, and filter retired or incompatible discovery routes.

### Patch Changes

- Updated dependencies [`0c56c85`]:
  - @vellum/provider@0.5.0

## 0.3.1

### Patch Changes

- Share execution-shell detection between the model's environment context and the shell executor. Include it in the first request, including custom prompts. Native Windows uses PowerShell 7 when available, with Windows PowerShell as fallback; the bash tool is omitted. Preserve Unicode when piping to native programs.
- Avoid treating global `~/.vellum` settings as a project root when watching an unmarked folder for instruction changes.
- Updated dependency: `@vellum/provider@0.4.3`.

## 0.3.0

### Minor Changes

- Keep the composer available during active tasks and apply steering immediately by interrupting model generation while preserving running tools and their receipts. Restore full-width input, add a persistent sidebar control, and expose model-aware reasoning effort next to Thinking.

  Remove implicit shell, tool, verification and MCP execution deadlines; propagate explicit cancellation and stream large shell output to disk with bounded memory. Refresh provider metadata, recognize local reasoning capabilities, and migrate additional retired model IDs.

### Patch Changes

- Updated dependencies [`adc7f89`]:
  - @vellum/provider@0.4.2

## 0.2.2

### Patch Changes

- Add shared search/fetch configuration, DeepSeek Search/Fetch and other configurable
  web services, with bounded requests and provider fallback that preserves filters,
  permissions and cancellation. Keep existing web tools compatible.
- Generate JSON Schema input definitions for tools, preserving numeric constraints
  and optional defaulted parameters across registry, container, and worker paths.
- Preserve original MCP schemas and restore tool identities after provider-safe
  name encoding. Carry typed provider failures through stream processing and retry
  decisions, so schema errors stop and transient failures retain bounded retries.
- Updated dependencies:
  - @vellum/provider@0.4.1

## 0.2.1

### Patch Changes

- [#87](https://github.com/MLGBJDLW/vellum/pull/87) [`29d57e4`](https://github.com/MLGBJDLW/vellum/commit/29d57e424fcd2c1561c116b661be69fe4030865b) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Repair terminal mouse reports leaking into the composer and restore Backspace,
  Delete, paste, modifier shortcuts, and rapid editing through one ordered terminal
  input path. Keep large model catalogs within the terminal viewport, preserve
  current values when submitting forms, and remove conflicting persistence shortcuts.
  Paint dialogs above the conversation, restore Escape dismissal, and hydrate saved
  session timestamps before rendering the session manager.

  Refresh supported provider catalogs and discovery, preserve current model
  capabilities and reasoning transport, and share catalog updates with adapter
  model lists. Discover native local model capabilities without dropping tools or
  configured authentication, and retain SDK request timeouts for long reasoning.
  Remove implicit per-role worker limits while retaining explicit
  budgets, task deadlines, cancellation, and repetition detection.

  Upgrade the dependency graph and terminal runtime, remove obsolete dependencies
  and CI caches, and require Node.js 22.22.1+ or 24.11.0+ on their respective release
  lines. Release jobs publish and tag the exact reviewed merge commit.
- Updated dependencies [[`29d57e4`](https://github.com/MLGBJDLW/vellum/commit/29d57e424fcd2c1561c116b661be69fe4030865b)]:
  - @vellum/provider@0.4.0

## 0.2.0

### Minor Changes

- [#85](https://github.com/MLGBJDLW/vellum/pull/85) [`3e393db`](https://github.com/MLGBJDLW/vellum/commit/3e393db36c44f6346d4d1e74232aefb8da940f69) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Make orch the default personal assistant, with adaptive planning and working specialist delegation. Repair local credential discovery, masked key entry, and provider cache refresh. Update the verified model catalog and current provider protocols. Keep verification failures inside the repair loop, preserve explicit budgets and cancellation, and remove implicit long-task cutoffs. Improve terminal streaming, history scrolling, and sidebar focus without adding a second rendering or orchestration system.

### Patch Changes

- Updated dependencies [[`3e393db`](https://github.com/MLGBJDLW/vellum/commit/3e393db36c44f6346d4d1e74232aefb8da940f69)]:
  - @vellum/provider@0.3.0
  - @vellum/shared@0.1.1
  - @vellum/sandbox@0.1.1

## 0.1.15

### Patch Changes

- Updated dependencies [[`b9eee03`](https://github.com/MLGBJDLW/vellum/commit/b9eee03cbe78c884814703fd76823e6b64aeaa65)]:
  - @vellum/provider@0.2.0

## 0.1.14

### Minor Changes

- [#35](https://github.com/MLGBJDLW/vellum/pull/35) [`24d366c`](https://github.com/MLGBJDLW/vellum/commit/24d366c90b959f563d578f301203e832ebe51833) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### TUI Comprehensive Upgrade

  #### Role System

  - Multi-layer prompt loading (base + role + mode)
  - `--role` CLI parameter for specifying agent role
  - `/role` slash commands for runtime role switching
  - `RoleManager` class with Unicode icons in StatusBar

  #### UX Improvements

  - `Alt+Y` shortcut for theme toggle
  - ThinkingBlock typewriter effect for streaming content
  - ThinkingBlock header shimmer animation
  - Smooth scrolling with `useAnchorWithEffect` hook

  #### Code Quality

  - Remove deprecated `useScroll` export from ScrollContext
  - Remove deprecated `interval` prop from Spinner
  - ENV variable support for layout constants (7 new variables)
  - LSP tool guidance in base.md system prompt

## 0.1.1

### Patch Changes

- [#9](https://github.com/MLGBJDLW/vellum/pull/9) [`dc3472a`](https://github.com/MLGBJDLW/vellum/commit/dc3472a50181e6a4d49d5177e2030167191ff233) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - - include cache read/write + thinking tokens in usage tracking and UI breakdowns
  - stabilize agent file watching on Windows by honoring stop boundaries
