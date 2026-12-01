# @butlerw/vellum

## 0.13.2

### Patch Changes

- [#109](https://github.com/MLGBJDLW/vellum/pull/109) [`499682b`](https://github.com/MLGBJDLW/vellum/commit/499682bc1a4c51e3dbc8d0d1a545a97d1461905e) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Honor all four approval policies in chat, delegated tasks, and headless runs. Show the selected policy in the terminal, avoid duplicate prompts for the same operation, and allow ordinary commands under full-auto in a new workspace. Project configuration and services still require workspace trust.

## 0.13.1

### Patch Changes

- [#107](https://github.com/MLGBJDLW/vellum/pull/107) [`86c389e`](https://github.com/MLGBJDLW/vellum/commit/86c389e30259c9deb1da28eca54953c85bd669f8) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Prevent repeated full-screen clears while typing or streaming in the terminal. Restore access to slash commands when a stopped response is still finishing cleanup.

## 0.13.0

### Minor Changes

- [#105](https://github.com/MLGBJDLW/vellum/pull/105) [`8e138b4`](https://github.com/MLGBJDLW/vellum/commit/8e138b4065041dc9ba3e570c398739b537b2ca9a) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Add interactive approval controls through the status bar, `/permissions` and `/approval`. Tool execution now uses the selected policy across the chat and delegated work. Restrict saved MCP approvals to the connected tool.
  
  Preserve chat history on exit and when starting a new session. Index saved conversations for search, keep tool receipts together during context compaction, and expand workspace mentions at submission. Fix parallel tool replies for Claude and Gemini, refresh the provider catalog, and handle stalled streams. Harden workspace paths, Git operations, skill discovery, and browser network requests.
  
  Read PDFs, office documents and images, manage background shell sessions, and use scoped project or personal memory. Authenticate MCP connections on demand, discover their tools, and send corrections to delegated workers. Add isolated research and spreadsheet-analysis evaluation tasks.

## 0.12.0

### Minor Changes

- [#103](https://github.com/MLGBJDLW/vellum/pull/103) [`a5c4746`](https://github.com/MLGBJDLW/vellum/commit/a5c474659ec18ee2833b7322c93c7bb4ca58ec19) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Add opt-in experimental Code Mode and support installing and using ecosystem skills in the same chat. Keep the context meter visible across sidebar tabs, protect staged Git changes during checkpoints, and reject partial file patches. Refresh provider catalogs and improve model cache and error handling.
  
  Connect live MCP tools, refresh language-server diagnostics and run trusted plugin commands with their declared tool scope. Use model-backed summaries during long tasks. Read large files by line range, browse saved memory keys, and isolate browser sessions. Support piped input and machine-readable headless output, run real evaluation trials, and stop before execution when an unavailable sandbox is requested. Improve concurrent session saves and terminal Markdown rendering.
  
  Headless runs can grant a specific connected MCP tool with `--allow-mcp-tool server/tool`. Text edits can return fresh diagnostics from an active language server. Restored sessions can page through their own saved shell output. Session archives retain extension fields, and conflicting writes to an already-open session report an error with recovery instructions.

## 0.11.0

### Minor Changes

- [#102](https://github.com/MLGBJDLW/vellum/pull/102) [`aef2940`](https://github.com/MLGBJDLW/vellum/commit/aef2940a5eeae56c9ac3b8b3b637067d2bfc1177) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Stream reasoning with a single stable cursor, distinguish reasoning and inline code from answers, and show how each turn ended. Verified orchestrator summaries now appear in the transcript and survive session replay.

  Press `~` in an empty composer to run local shell commands. Check release status at startup, then click an available update or use `/upgrade` to confirm installation.

  Refresh provider catalogs, retired model mappings, reasoning controls and output limits. OpenRouter refresh respects the configured account and endpoint, and local discovery reads the deployment's reported capabilities.

## 0.10.0

### Minor Changes

- Steer a silent model request before its first event, or press Esc and send a fresh prompt while the old connection closes. Keep project instructions, tool restrictions and partial responses across interruptions. The terminal shows the wait for a provider separately from received reasoning and draws active tools with a three-cell writing quill. Explicit Unicode, ASCII, reduced motion and monochrome settings are supported.

### Patch Changes

- Cancel a pending tool approval and immediately send the next prompt. Saved model selections retain their documented limits and tool support when absent from an account's current model list.
- Refresh the model catalog across all 17 adapters. Add current GPT-6.2, Qwen, GLM and Grok routes, correct legacy identifiers, and use native discovery where the provider exposes an account or local inventory. Request visible Claude adaptive thinking summaries when enabled. Preserve the previous local inventory on discovery failure and clear removed models after a successful empty response. Long-context cost estimates use the published input, output and cache rates for the matching pricing tier.

## 0.9.0

### Minor Changes

- Discover all pages of MCP tools, resources, resource templates, and prompts. Keep tool filters during refresh and reject repeated cursors without replacing the last complete inventory.

  Preserve structured tool output and mark server-reported application errors as failed receipts so the agent can repair them. Release transports, clients, and watchers when connection setup fails.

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

- Keep long drafts usable in a responsive cursor-following viewport without truncating submitted content. Measure actual terminal cells and parent width for Unicode wrapping and resize handling. Restore drafts reliably during history navigation, including multiple keys delivered together. Forward model-discovery cancellation and retain the previous catalog when a refresh is cancelled.

- Audit all 17 provider adapters, discover account-owned OpenAI fine-tunes, filter xAI media routes, preserve unknown prices, and correct Qwen Long's supported chat context and tool capabilities.

## 0.8.2

### Patch Changes

- Render resumed tool results once with their original tool names and arguments, preserve provider message parts and metadata across session saves, and keep tool receipts in persistence bridge synchronization.

## 0.8.1

### Patch Changes

- Isolate task plans and transcript loading by session, submit complete slash commands on the first Enter, and preserve new input while commands run. Unify footer colors and tool activity around theme-aware Vellum ink motion with reduced-motion and ASCII support. Add coordinated workspace switching for the interactive primary agent, keeping project services, tools and the workspace header synchronized without restarting the conversation.

## 0.8.0

### Minor Changes

- Persist subagent plans and receipt-complete conversation checkpoints, resume interrupted work with current permissions, and prevent overlapping recovery. Queue workers within concurrency limits, preserve explicit budgets, and report failures and cancellations accurately.

  Add a live Subagents window inside Tasks with bounded activity updates, keyboard and mouse navigation, worker details, and layouts for narrow terminals. Unify CLI delegation and recovery with the existing worker runtime and remove the obsolete status-only resumption path.

  Refresh all 17 provider integrations against official model catalogs, add newly documented model families, correct Qwen thinking and tool capabilities, and filter retired or incompatible discovery routes.

## 0.7.0

### Minor Changes

- Thinking headers follow the model's latest concrete action or heading. Incremental parsing keeps long streams responsive and skips fenced code.
- The sidebar shows context usage as a colored bar with a percentage and token counts. Estimates are marked with `~`, and unknown values stay unknown. The footer has one mode and level control.
- The first model request includes the actual operating system, workspace, and execution shell. On native Windows, the agent uses PowerShell and no longer receives the Unix-only bash tool. Windows PowerShell preserves Unicode in native pipelines.
- Starting in an unmarked folder under the user profile no longer makes the instruction watcher monitor ancestors up to the global Vellum settings directory.
- Refresh the 17-provider catalog: add 19 documented routes, remove eight confirmed shutdowns, and preserve custom models and account-specific discovery. Update reasoning summaries, non-streaming models, and current Anthropic request parameters.

## 0.6.1

### Patch Changes

- Add Tab-accepted next-step drafts, show main-conversation context usage and cache hit percentages, and use provider-aware cached/reasoning token accounting for cost estimates. Refresh current gateway models and distinguish unknown model capacities from internal fallbacks.

  Fix language-server installation corrupting the terminal, render readable shell output, preserve thinking elapsed time, and continue output-limited responses through existing task limits. Keep Enter-based steering and consolidate reasoning controls around model-supported effort; remove redundant on/off, budget and toggle controls while preserving display preferences.

## 0.6.0

### Minor Changes

- Keep the composer available during active tasks and apply steering immediately by interrupting model generation while preserving running tools and their receipts. Restore full-width input, add a persistent sidebar control, and expose model-aware reasoning effort next to Thinking.

  Remove implicit shell, tool, verification and MCP execution deadlines; propagate explicit cancellation and stream large shell output to disk with bounded memory. Refresh provider metadata, recognize local reasoning capabilities, and migrate additional retired model IDs.

## 0.5.2

### Patch Changes

- Complete mouse navigation across terminal menus, status controls, sidebars, session management, and confirmation dialogs while preserving keyboard shortcuts and modal focus. Keep slash and mention completion synchronized with the input cursor, and connect language-server setup to real detection and installation.

  Support history scrollbar dragging and local wheel routing, preserve reading position during streaming, and expand Thinking content without truncation. Fix Windows console encoding and nested React updates during streamed output.

## 0.5.1

### Patch Changes

- Add configurable `search_tool` and `fetch_tool`, automatically reusing an existing
  DeepSeek API credential. Support multiple search/extraction services through
  `/websearch` (`/webtools`), with dedicated web keys in the existing credential store.
- Repair JSON Schema compatibility for tool parameters, including numeric bounds,
  optional defaults, and nested schemas. Preserve provider-specific reasoning and
  streamed tool calls across tool-result continuations.
- Preserve MCP schemas and map provider-incompatible tool names without changing
  registry identities. Use Google's native JSON Schema transport and honor its
  configured endpoint, headers, and timeout.
- Preserve error codes and retry decisions through the agent loop. Reject malformed
  tool arguments and interrupted streams instead of reporting successful completion.
- Normalize tuple schemas and reference scopes, isolate provider credentials and
  endpoints, and verify native stream termination before releasing tool calls.

## 0.5.0

### Minor Changes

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

## 0.4.0

### Minor Changes

- [#85](https://github.com/MLGBJDLW/vellum/pull/85) [`3e393db`](https://github.com/MLGBJDLW/vellum/commit/3e393db36c44f6346d4d1e74232aefb8da940f69) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Make orch the default personal assistant, with adaptive planning and working specialist delegation. Repair local credential discovery, masked key entry, and provider cache refresh. Update the verified model catalog and current provider protocols. Keep verification failures inside the repair loop, preserve explicit budgets and cancellation, and remove implicit long-task cutoffs. Improve terminal streaming, history scrolling, and sidebar focus without adding a second rendering or orchestration system.

## 0.3.0

### Minor Changes

- [#82](https://github.com/MLGBJDLW/vellum/pull/82) [`42cccdf`](https://github.com/MLGBJDLW/vellum/commit/42cccdf696fb3fb16e20954b4eab6f1eb42a346a) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### feat(tui): NO_FLICKER rendering mode with full mouse support

  Implements Claude Code-level terminal rendering upgrades for Vellum TUI, adding synchronized output across all major terminals, complete mouse interaction support, and a self-built layout position system.

  ### feat(tui): SGR mouse event system

  - Add zero-dependency SGR mouse event parser (mouse-parser.ts) supporting SGR DEC 1000/1002/1003/1006 and X10 legacy formats
  - Add useMouse hook with stdin prependListener to capture mouse events before Ink processes them
  - Add MouseContext provider with subscribe/unsubscribe pattern for wheel and click events
  - Wire MouseProvider into RootProvider with dynamic mode (full / wheel-only / disabled) from config

  ### feat(tui): mouse scroll for VirtualizedList

  - Add useMouseScroll hook integrating with MouseContext wheel events
  - Wire mouse wheel scroll into MessageList (3 lines/tick; auto-exits follow mode on scroll-up, re-enters on scroll-to-bottom)
  - Graceful degradation via useMouseContextOptional() when no MouseProvider present

  ### feat(tui): layout position tracking and clickable regions

  - Add LayoutPositionContext computing absolute terminal coordinates from Layout header/footer/sidebar dimensions
  - Add ItemPositionContext inside VirtualizedList providing each visible item relative position
  - Add useLayoutPosition hook converting relative-to-content coordinates to absolute terminal coordinates
  - Add ClickRegionRegistry singleton for hit-tested click dispatch with priority-sorted bounding-box
  - Add useClickRegion hook for registering and unregistering click regions on mount/unmount
  - Add Clickable wrapper component auto-resolving position via props -> item context -> layout context chain

  ### feat(tui): interactive elements

  - ThinkingBlock header: click to toggle expand/collapse; shows hint when mouse active
  - MarkdownRenderer links: click to open in default browser (http/https only via execFile, metachar-escaped)
  - StatusBar mode indicator: click to cycle coding mode (vibe/plan/spec)
  - PermissionDialog approve/reject/always-approve buttons: click in addition to keyboard
  - OptionSelector rows: click to select immediately

  ### feat(tui): DEC 2026 synchronized output extended to all terminals

  - Extend BufferedStdout DEC 2026 activation beyond Windows+VS Code to all supported terminals: iTerm2, Kitty, WezTerm, Alacritty, Ghostty, Windows Terminal, and any COLORTERM=truecolor terminal
  - Add synchronizedOutput capability to TerminalCapabilities in detectTerminal.ts
  - Centralize detection in supportsSynchronizedOutput() used by both BufferedStdout and synchronized-update.ts

  ### perf(tui): frame rendering optimizations

  - Add 16ms frame throttle (~60fps) with trailing flush to BufferedStdout
  - Add cursor parking (ESC[H) in alt-screen mode for self-healing cursor drift
  - Add full-damage detection to useFlickerDetector: height change >5 lines triggers full repaint instead of incremental diff
  - Add FrameMonitor for per-frame performance diagnostics; wire into BufferedStdout.flush(); enable via VELLUM_FRAME_STATS=1

  ### feat(tui): NO_FLICKER configuration system

  - Add no-flicker.ts with VELLUM_NO_FLICKER, VELLUM_DISABLE_MOUSE, VELLUM_DISABLE_MOUSE_CLICKS env vars
  - Read persistent settings from ~/.vellum/settings.json (noFlicker.enabled, mouseEnabled, mouseClicksEnabled, scrollSpeed, frameRate); env vars take priority over settings file
  - Add /mouse slash command (on / off / wheel / status) for runtime mouse mode switching without restart
  - Add open-url.ts secure URL opener using execFile with http/https protocol whitelist and Windows cmd metachar escaping

### Patch Changes

- [#82](https://github.com/MLGBJDLW/vellum/pull/82) [`7ea27d9`](https://github.com/MLGBJDLW/vellum/commit/7ea27d9d4c25734fd3bd392ee0e032b3ab4ebb48) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Update model catalog with latest provider models; add session control plane commands and metrics lifecycle tracking

  **Provider model updates (`@vellum/provider`):**

  - Google: add Gemini 3.1 series (`gemini-3.1-pro-preview`, `gemini-3.1-flash-preview`, `gemini-3.1-flash-lite-preview`, `gemini-3.1-flash-live-preview`); deprecate `gemini-3-pro-preview` (removed March 26 2026); update default to `gemini-3.1-flash-preview`
  - Anthropic: add Claude 4.6 (`claude-opus-4-6`, `claude-sonnet-4-6`) and `claude-haiku-4-5-20251001`
  - OpenAI: add GPT-5.4 series (flagship/mini/nano/pro) and `gpt-5.3-codex`, `gpt-5.2-codex`; deprecate `gpt-4.1`/`gpt-4o` (retired Feb–Apr 2026)
  - DeepSeek: add `deepseek-v4` (1T MoE, 1M context, multimodal, $0.30/$0.50); update R1 pricing
  - Qwen: add `qwen3.6-plus`, `qwen3.5-plus-02-15`, `qwen3.5-flash`
  - xAI: add `grok-4.20`; fix `grok-4.1-fast` pricing ($0.20/$0.50)
  - Zhipu: add `glm-5` (744B, frontier coding) and `glm-4.7-flash` (free)
  - MiniMax: add `MiniMax-M2.5` and `MiniMax-M2.7`

  **CLI changes (`@butlerw/vellum`):**

  - Add session archive command and shared session utilities
  - Enhance session commands (list, show, delete, export) with control-plane integration
  - Add tool lifecycle metrics aggregation (`attachToolLifecycleMetrics`)

## 0.2.12

### Patch Changes

- [#79](https://github.com/MLGBJDLW/vellum/pull/79) [`619e7c6`](https://github.com/MLGBJDLW/vellum/commit/619e7c630cc241bcbdd526e7fea1d2a91d93373c) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### feat(prompts)

  - Added `ContextBuilder` class for formatting session context (active file, git status, tasks, errors) into prompt-friendly markdown
  - Added `PromptBuilder` with fluent API for layered prompt construction (base → role → mode → context)
  - Added variable substitution with `{{KEY}}` syntax and size validation (200K char limit)
  - Added `PromptLoader` with LRU caching and multi-source discovery
  - Added `PromptWatcher` for hot-reload via filesystem watching
  - Added `sanitizeVariable()` and `containsDangerousContent()` for prompt injection protection

  ### feat(prompts/externalized)

  - Added externalized role prompts: orchestrator, coder, qa, writer, analyst, architect
  - Added externalized mode prompts: vibe, plan, spec
  - Added support for MCP, tools, and worker prompt templates

  ### chore(lint)

  - Fixed lint errors and warnings across codebase (143 files)
  - Auto-fix format and import organization issues
  - Manual fixes: useLiteralKeys, useTemplate, noNonNullAssertion, noUnusedVariables

  ### fix(tui)

  - Fix ThinkingBlock collapsed preview not rendering Markdown (bold text, inline code)

## 0.2.11

### Patch Changes

- [#77](https://github.com/MLGBJDLW/vellum/pull/77) [`f2c2f65`](https://github.com/MLGBJDLW/vellum/commit/f2c2f65d327bbdab2822c37202f941f9727bd074) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### refactor(tui)

  - MessageList V2: Simplified API with always-virtualized rendering
  - Deprecated legacy props (historyMessages, pendingMessage, isLoading, etc.)
  - New streamlined props interface (messages, isStreaming, isFocused)

  ### fix(tui)

  - Fixed message duplication bug during streaming→stable transition
  - Fixed alignToBottom behavior for short content in VirtualizedList
  - Added exhaustive switch default cases for type safety

  ### chore(tui)

  - Removed unused useModeController hook
  - Removed unused slidingWindow module

## 0.2.10

### Patch Changes

- [#75](https://github.com/MLGBJDLW/vellum/pull/75) [`cf0feef`](https://github.com/MLGBJDLW/vellum/commit/cf0feef7dc029b252b858b912f57ff55d5d2eca8) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### feat(core): add tool timeout warning mechanism

  - Add `toolTimeoutWarning` event definition
  - ToolExecutor emits warning at 80% of timeout threshold
  - Include 6 unit tests for timeout warning behavior

  ### feat(core): add stream pause/resume functionality

  - Add PauseSignal class for pause state management
  - AgentStreamHandler supports pause checking during streaming
  - AgentLoop exposes pause()/resume()/isPaused() API
  - Include 26 unit tests for pause/resume behavior

  ### feat(tui): add timeout and pause UI components

  - Add ToolTimeoutContext and ToolTimeoutIndicator for timeout warnings
  - Add usePauseShortcut hook (Space key binding)
  - Add PauseIndicator component for visual feedback

## 0.2.9

### Patch Changes

- [#73](https://github.com/MLGBJDLW/vellum/pull/73) [`78aaed4`](https://github.com/MLGBJDLW/vellum/commit/78aaed42fd618ee6a31e1ef154cac4f9def48605) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### fix(provider)

  - Added DoubaoProvider implementation for ByteDance Doubao models
  - Fixed registry to include all 17 provider cases (was missing doubao)

  ### fix(core)

  - Synchronized ProviderNameSchema with ProviderType (17 providers)
  - Removed unused providers from schema (azure-openai, gemini, vertex-ai, cohere, fireworks, together, perplexity, bedrock)
  - Updated onboarding default models for doubao, minimax, moonshot to valid catalog models

  ### feat(cli)

  - Added PROVIDER_KEY_HINTS for new providers: qwen, moonshot, zhipu, yi, baichuan, doubao, minimax, xai, lmstudio
  - Updated ModelSelector PROVIDER_INFO with icons/names for all 17 providers
  - Updated ModelIndicator PROVIDER_ICONS/NAMES for all providers

  ### chore(i18n)

  - Added English and Chinese translations for new providers

## 0.2.8

### Patch Changes

- [#71](https://github.com/MLGBJDLW/vellum/pull/71) [`18edbea`](https://github.com/MLGBJDLW/vellum/commit/18edbeac55f0a8480838eec5f7dfb010ce1a02d9) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### feat(shell)

  - Added `isBackground` parameter for detached process support with PID return
  - Implemented cross-platform `killProcessTree()` for process group management
  - Added output truncation warning instead of silent discard
  - Added output persistence to `~/.vellum/tool-output/` when truncated
  - Added `inactivityTimeout` option with output-based timeout reset

  ### feat(security)

  - Extended environment variable filtering for sensitive tokens (JWT, AWS, GitHub, etc.)

  ### fix(security)

  - Whitelisted SSH_AUTH_SOCK and related SSH/GPG/X11 variables from filtering

## 0.2.7

### Patch Changes

- [#69](https://github.com/MLGBJDLW/vellum/pull/69) [`769ba4d`](https://github.com/MLGBJDLW/vellum/commit/769ba4d977e920abf1d966b429bc36a05fa7a57a) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### fix(orchestrator)

  - Added maxConcurrent check to spawnSubagent to enforce concurrent limits
  - Added cleanup mechanism for handles, taskToChain, taskDeadlines Maps to prevent memory leaks
  - Added deadline enforcement with timers that auto-cancel overdue tasks
  - Completed mode/slug mapping in getAgentLevelForMode for all agent types
  - Wired up executeWorkerTask in generic executeTask path for actual execution

  ### fix(agent)

  - Aligned canAgentSpawn with canSpawn for consistent level hierarchy
  - Added explicit targetAgent field to DelegateAgentSignal for reliable agent routing
  - Replaced polling-based subagent wait with Promise-based event notification
  - Fixed spawnSubagentWithEvents to call executeTask (not just spawnSubagent)
  - Added AbortController to stop cancellationCheck loop after Promise.race resolves

  ### fix(decomposer)

  - Changed dependency assignment from all-previous to immediate-predecessor only

## 0.2.6

### Patch Changes

- [#67](https://github.com/MLGBJDLW/vellum/pull/67) [`781cfd1`](https://github.com/MLGBJDLW/vellum/commit/781cfd1ad594ba6d0a12086ec2b0c3d804e6d7f0) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### security(credentials)

  - Upgraded scrypt cost parameter from N=16384 to N=65536 (OWASP 2023 compliant)
  - Added maxmem parameter to prevent Node.js memory limit errors

  ### fix(credentials)

  - Fixed migration state rollback on failure - prevents corrupted state
  - Implemented atomic file writes (write-temp + rename) to prevent data loss on crash

  ### feat(credentials)

  - Added scrypt version tracking in encrypted credential files
  - Added transparent v1→v2 migration support with autoMigrate option
  - Added `requiresScryptMigration()` and `migrate()` public methods

## 0.2.5

### Patch Changes

- [#63](https://github.com/MLGBJDLW/vellum/pull/63) [`d37fa3b`](https://github.com/MLGBJDLW/vellum/commit/d37fa3b39b7d6363198f0634a3689668fc9eab0a) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### fix(security)

  - Complete P0 security fix integration

  ### fix(lint)

  - Replace non-null assertion with proper null check

  ### feat(shared)

  - Add HTTP connection pool module and migrate fetch calls

  ### refactor(core)

  - Extract 6 modules from AgentLoop (3214→2443 lines)

  ### test(mcp)

  - Fix filterTools test after refactoring

## 0.2.4

### Patch Changes

- [#61](https://github.com/MLGBJDLW/vellum/pull/61) [`daad1f9`](https://github.com/MLGBJDLW/vellum/commit/daad1f98ef4e113021ca38291c998d8b20fc2667) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### fix(tui)
  - Skip Kitty keyboard protocol probing on ConPTY terminals to prevent DA1 responses from appearing in the input line

## 0.2.3

### Patch Changes

- [#59](https://github.com/MLGBJDLW/vellum/pull/59) [`5e4b095`](https://github.com/MLGBJDLW/vellum/commit/5e4b09593a5df4f97cfaf1e48159bd685b793a54) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### fix(eval)
  - Fixed eval package by marking it as private and internal-only to prevent npm publish errors

## 0.2.2

### Patch Changes

- [#56](https://github.com/MLGBJDLW/vellum/pull/56) [`da77e45`](https://github.com/MLGBJDLW/vellum/commit/da77e4547f773209deb76da74b4f862dcd497982) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - # Shimmer fixes

  ## fix(tui)

  - Hardened shimmer color parsing to support hex, named, rgb(), and ansi256() inputs.

  ## fix(tui)

  - Switched shimmer timing to use the global animation clock with a safe local fallback.

  ## fix(tui)

  - Enabled shimmer labels for thinking, generating, and tool streaming indicators.

## 0.2.1

### Minor Changes

- [`b9eee03`](https://github.com/MLGBJDLW/vellum/commit/b9eee03cbe78c884814703fd76823e6b64aeaa65) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### feat(eval)

  - fix the changeset error

  ### feat(cli)

  - New `eval` command with full options: --task, --model, --temperature, --samples
  - Three example tasks included: easy, medium, hard difficulty levels

## 0.2.0

### Minor Changes

- [`b9eee03`](https://github.com/MLGBJDLW/vellum/commit/b9eee03cbe78c884814703fd76823e6b64aeaa65) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### feat(eval)

  - New @vellum/eval package: Agent Evaluation Framework V3
  - Task definition and loading with Zod schema validation
  - EvalHarness for isolated evaluation environments
  - ResultChecker with V3 fixes: weighted scores, LLM Judge support
  - Reporter with pass@K metrics and regression detection
  - Token and cost tracking per evaluation run
  - Progress events for TUI integration

  ### feat(provider)

  - Added MockProvider for deterministic testing and evaluation

  ### feat(cli)

  - New `eval` command with full options: --task, --model, --temperature, --samples
  - Three example tasks included: easy, medium, hard difficulty levels

## 0.1.21

### Patch Changes

- [#52](https://github.com/MLGBJDLW/vellum/pull/52) [`69bff4a`](https://github.com/MLGBJDLW/vellum/commit/69bff4a3ec9671aef9df7c22d1e6904cfe1ec248) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### feat(skill)

  - Implemented mode trigger type matching in evaluateTrigger()
  - Return ScanResult from scanAll() with scanned count and failed list
  - Return discriminated union from loadL2() - distinguish not-found vs error

  ### fix(skill)

  - Fixed async initialization race condition - added skillInitPromise to await before skill matching
  - Enforce maxActiveSkills limit (default 10) in getActiveSkills()
  - Populate projectContext with provider/model/mode info instead of empty object
  - Wire up builtin skills loading - discovery now returns actual path
  - Apply sources config filter in discoverAll()
  - Graceful circular dependency handling - warn and skip instead of crash
  - Add guard clause for ctx.checkPermission in skill-tool
  - Wire up setSkillManager() call in AgentLoop to enable skill tool

  ### refactor(skill)

  - Unified permission checking logic into shared checkSkillPermission() function

  ### test(skill)

  - Add permission.test.ts and skill-tool.test.ts for test coverage

- [#52](https://github.com/MLGBJDLW/vellum/pull/52) [`4366e25`](https://github.com/MLGBJDLW/vellum/commit/4366e250cd5c492eeeaa5880d6272911a8813436) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### fix(web-search)

  - Sanitize SerpAPI key from error messages to prevent log leaks

  ### feat(web-search)

  - Add exponential backoff retry for 429 and 5xx errors (max 3 retries)
  - Add warning log when all DuckDuckGo HTML parsers fail

  ### test(web-search)

  - Add 12 new tests for fallback patterns, retry, timeout, Bing engine

- [#52](https://github.com/MLGBJDLW/vellum/pull/52) [`1febcaa`](https://github.com/MLGBJDLW/vellum/commit/1febcaa252db17a53692e42b84201a56c9132524) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### feat(tools)

  - Integrate Tavily search engine with AI-powered summarization
  - Add advanced search parameters: searchDepth, timeRange, domains filtering
  - Extend WebSearchParams schema to support new parameters

  ### feat(cli)

  - Add `/websearch` command for search engine configuration

  ### fix(tools)

  - Fix position reset bug in DuckDuckGo alt pattern matching
  - Fix sleep timer memory leak during search retries
  - Migrate Tavily URL to CONFIG_DEFAULTS.externalApis
  - Add timeout budget tracking for search operations
  - Update User-Agent to Chrome/131
  - Improve HTML tag cleanup with stripHtmlTags()

  ### test(tools)

  - Add 9 test cases for Tavily search engine

## 0.1.20

### Patch Changes

- [#50](https://github.com/MLGBJDLW/vellum/pull/50) [`dd0bf6f`](https://github.com/MLGBJDLW/vellum/commit/dd0bf6f95ff9c653f43da65b8f7ffab3e8d93887) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### fix(tui)
  - Prevented the header separator from rendering a bare numeric node that could crash Ink.

## 0.2.0

### Minor Changes

- [#48](https://github.com/MLGBJDLW/vellum/pull/48) [`6501547`](https://github.com/MLGBJDLW/vellum/commit/6501547ec3b9c23acde2aaccb644e46ab9b5b805) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### feat(tui)

  - Added Git line statistics display (+xxx -xxx) after changed files count in HeaderBar
  - Line stats use semantic colors: additions in green, deletions in red
  - Added version number display to StatusBar

  ### fix(tui)

  - Wired checkUpdateOnStartup() to setUpdateAvailable state for update notifications

## 0.1.18

### Patch Changes

- [#45](https://github.com/MLGBJDLW/vellum/pull/45) [`4c2f539`](https://github.com/MLGBJDLW/vellum/commit/4c2f539686cd51cc0d4ec2409269462d0c10e86a) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### feat(cli)

  - Added `/lsp` slash command with subcommands: status, install, detect, start, stop, restart, config, enable, disable, update, export, import
  - Added `LspSetupPanel.tsx` interactive UI with batch install and project detection
  - Enhanced autocomplete with 3-level support (command → subcommand → argument)
  - Added `Alt+L` keyboard shortcut to open LSP panel

  ### feat(core)

  - Added file management tools: `move_file`, `copy_file`, `delete_file`, `create_directory`
  - Updated base.md and mode prompts with new tool groups (filesystem, lsp)

  ### fix(core)

  - Fixed markdown linting issues in prompt files (MD022, MD025, MD031, MD032, MD036, MD040, MD041, MD058)

  ### feat(lsp)

  - Added `lsp_rename` tool for symbol renaming via LSP
  - Changed `autoInstall` from boolean to `"auto" | "prompt" | "never"` enum with backward compatibility
  - Added pending install management with callbacks for "prompt" mode

- [#45](https://github.com/MLGBJDLW/vellum/pull/45) [`def325a`](https://github.com/MLGBJDLW/vellum/commit/def325ae8d54ae3db957265a116090d9478c392c) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### feat(lsp): Add LSP Auto-Mode for automatic language detection and server lifecycle management

  - Implement `AutoModeController` state machine for managing LSP server lifecycle with three modes:
    - `auto`: Automatically install and start servers without user intervention
    - `semi-auto`: Request user confirmation before install/start actions
    - `manual`: Only detect languages, no automatic actions
  - Add `LanguageDetector` for workspace scanning with efficient directory traversal
  - Create confirmation UI components (`LspConfirmDialog`, `useLspConfirmation` hook)
  - Add auto-mode state tracking in sidebar `SystemStatusPanel` with enhanced status indicators
  - Implement `LspHub.enableServer()` and `disableServer()` APIs with config persistence
  - Add `/lsp enable <server>` and `/lsp disable <server>` slash commands with async operation support

  ### fix(lsp): Improve Windows compatibility and error handling

  - Fix `LanguageClient` spawn with `shell: true` on Windows platform
  - Add early exit detection to prevent write-after-destroy race condition
  - Capture stderr for better error messages during server startup failures
  - Enhance InitFailedError with early exit information

  ### chore(cli): Improve development workflow

  - Update `scripts/dev.mjs` to build and watch `@vellum/lsp` package alongside core
  - Add separate log file for LSP dev output (`dev-lsp.log`)

  ### refactor(core): Code quality improvements

  - Fix type import for `Stats` in file-management tool
  - Remove unnecessary constructor in test mock classes
  - Fix non-null assertion warnings in controller integration tests

## 0.1.17

### Patch Changes

- [#41](https://github.com/MLGBJDLW/vellum/pull/41) [`23fa287`](https://github.com/MLGBJDLW/vellum/commit/23fa287dd8f46211a7accc656cd47220de6452b5) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Disable Ink Static message rendering to keep history inside the layout and prevent scrollback bleed in the TUI, and make several related improvements:

  - Update translations and branding (Assistant → Vellum).
  - Remove unused UI components (ChatView, status-bar, message-list, input, header).
  - Remove the unused `useScrollEventBatcher` hook.
  - Enhance the mode controller with message count thresholds and hysteresis.
  - Improve input history storage with `localStorage` plus a file-based fallback.
  - Add comprehensive tests for session, agent, and integration controllers.
  - Add responsive overlay positioning logic for better TUI layout behavior.

## 0.1.16

### Patch Changes

- [#39](https://github.com/MLGBJDLW/vellum/pull/39) [`620cb4d`](https://github.com/MLGBJDLW/vellum/commit/620cb4dc0182c49b518bc6cdb94c991c040485c7) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Fix CodeBlock copy button tests to use translated labels and quiet CLI bundle warnings during build.

## 0.1.15

### Patch Changes

- [#37](https://github.com/MLGBJDLW/vellum/pull/37) [`11be22c`](https://github.com/MLGBJDLW/vellum/commit/11be22c4b0ce19553cfc2eeb9023f15feb9070b0) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Context management improvements and bug fixes

  ### Context Management Improvements (packages/core)

  - Add SummaryQualityValidator (P0-1): Validates compression quality to ensure summaries retain critical information
  - Add TruncationStateManager (P0-2): Manages truncation state with support for restoring truncated messages
  - Add CrossSessionInheritanceResolver (P1-1): Enables cross-session context inheritance
  - Add SummaryProtectionFilter (P1-2): Protects summary messages from cascading compression
  - Add DiskCheckpointPersistence (P2-1): Disk-based checkpoint persistence with crash recovery support
  - Add CompactionStatsTracker (P2-2): Tracks compaction statistics for monitoring compression efficiency
  - 16 new files in `packages/core/src/context/improvements/`
  - 173 new tests, all passing

  ### Slash Command Menu Selection Fix (packages/cli)

  - Fix incorrect command selection when choosing from `/` menu
  - `onSelectionChange` callback now passes the actual selected option
  - Use `selectedOption` directly to get the selected item

  ### OpenTelemetry Fix (packages/core)

  - Fix `@opentelemetry/resources` v2.x breaking change: `Resource` → `resourceFromAttributes`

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

## 0.1.13

### Patch Changes

- [#33](https://github.com/MLGBJDLW/vellum/pull/33) [`7e30609`](https://github.com/MLGBJDLW/vellum/commit/7e306099be2ef74b0b73d7afc222ba411e630f90) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### Virtual Scroll Optimization

  Complete implementation of virtual scroll optimization for the TUI message list, delivering smooth 60fps scrolling even with large conversation histories.

  #### Key Features

  **Performance Architecture**

  - O(1) anchor compensation using block sums for instant scroll position recalculation
  - Render budget monitoring with automatic quality degradation under pressure
  - Incremental markdown parsing to avoid blocking the main thread

  **Scroll Behavior**

  - 3-state follow mode FSM: `auto` (tracks new content), `locked` (manual position), `off` (disabled)
  - Terminal-specific scroll normalization handling differences between VS Code, ConPTY, and native terminals
  - Smooth scroll animation with configurable easing curves
  - Scroll past end with rubberband effect for natural feel

  **UX Improvements**

  - Streaming message separation keeping partial content visually distinct
  - New messages banner when scrolled up with unread content below
  - Nested scroll focus regions for code blocks and tool outputs

  This is an internal performance improvement with no API changes.

## 0.2.0

### Minor Changes

- [#31](https://github.com/MLGBJDLW/vellum/pull/31) [`c6d3af8`](https://github.com/MLGBJDLW/vellum/commit/c6d3af8578b7a8002619adae313e6858708337a5) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - feat(tui): comprehensive TUI upgrade

  - **Security**: Fixed 5 vulnerabilities via pnpm update, added hono>=4.11.4 override
  - **Cleanup**: Removed 8 unused packages (neo-blessed, ora, ink-text-input, etc.) and tui-blessed folder
  - **Kitty Keyboard Protocol**: Enhanced terminal input with modifier key detection
  - **Async Fuzzy Search**: Non-blocking `fuzzySearchAsync()` with AbortSignal support
  - **Shimmer Effects**: Added visual feedback to InlineToolCall and PermissionDialog

    - New: `kitty-keyboard-protocol.ts` utility
    - New: `useKittyKeyboard.ts` hook
    - Auto-enables in supported terminals (Kitty, WezTerm, iTerm2, VS Code)

  - **Async Fuzzy Search**: Non-blocking search for large datasets

    - Added `fuzzySearchAsync()` with AbortSignal support
    - Added `searchMultiFieldAsync()` with chunked processing
    - CHUNK_SIZE=1000 for optimal responsiveness

  - **Enhanced Shimmer Effects**: Visual feedback during operations
    - Added shimmer to InlineToolCall during "running" state
    - Added shimmer to PermissionDialog header and tool name

- [#31](https://github.com/MLGBJDLW/vellum/pull/31) [`961c7be`](https://github.com/MLGBJDLW/vellum/commit/961c7bec16622c66c71e25c8e0971a4a2be152d7) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - chore(telemetry): upgrade OpenTelemetry SDK to latest

  - Upgrade @opentelemetry/sdk-node from 0.46.0 to 0.211.0
  - Upgrade @opentelemetry/api from 1.7.0 to 1.9.0
  - Upgrade @opentelemetry/resources from 1.18.0 to 2.0.0
  - Migrate from deprecated Resource class to resourceFromAttributes function

### Patch Changes

- [#31](https://github.com/MLGBJDLW/vellum/pull/31) [`d662bcf`](https://github.com/MLGBJDLW/vellum/commit/d662bcfcb3fee0b7d236efb8ebb1671a7e1274fb) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - fix(tui): resolve critical rendering and scroll issues

  - Fix thinking block not auto-collapsing after streaming ends
  - Fix header duplication/flickering with tighter render batching
  - Fix virtual scroll follow mode losing sticky-to-bottom state
  - Add LRU eviction to collapsible storage (max 100 entries)
  - Add React.memo to 4 components for render optimization

- [#31](https://github.com/MLGBJDLW/vellum/pull/31) [`c23b7d2`](https://github.com/MLGBJDLW/vellum/commit/c23b7d2c6b94c234153bb4030bfa9969fdd0a11f) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - fix(tui): memory and performance improvements

  - Fix abort listener memory leak in permission handler
  - Optimize shell output updates with O(1) lookup
  - Clear tool call tracking map on execution clear

- [#31](https://github.com/MLGBJDLW/vellum/pull/31) [`7907da8`](https://github.com/MLGBJDLW/vellum/commit/7907da83af34a35bfcfd1220c0f5d74c65c349dd) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - chore(lint): fix biome lint errors across 5 files

  - Update biome.json schema version from 2.3.10 to 2.3.12
  - Fix React hook dependencies in PromptInput.tsx
  - Fix React hook dependencies in ChatView.tsx
  - Fix React hook dependencies in MessageRenderer.tsx
  - Fix dependency array formatting in MessageList.tsx

## 0.2.0

### Minor Changes

- [#27](https://github.com/MLGBJDLW/vellum/pull/27) [`3fadc78`](https://github.com/MLGBJDLW/vellum/commit/3fadc782ca69000e4784ca46a936cb16be8bc995) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - fix(credentials): resolve keytar missing package error in npm install

  - Add `keytar` as optionalDependency in cli package to ensure it's available at runtime
  - Switch from explicit KeychainStore to HybridCredentialStore for automatic fallback
  - When keytar is unavailable (e.g., missing build tools), gracefully fall back to encrypted file storage
  - Fixes "Cannot find package 'keytar'" error when running global npm install

## 0.1.10

### Patch Changes

- [#25](https://github.com/MLGBJDLW/vellum/pull/25) [`8c96136`](https://github.com/MLGBJDLW/vellum/commit/8c961369c2340a943408b3fbd312c11f4994a0b8) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### fix(release)

  - Fixed release.yml regex patterns for changelog categorization by adding `^- ` prefix to match git log output format

  ### chore(cleanup)

  - Removed orphaned `RateLimitIndicator.tsx` component (never integrated into TUI)
  - Removed deprecated `LoopEvent` type from `packages/core/src/types.ts` (inlined into agent.ts)
  - Removed deprecated type files from `packages/shared/src/types/`:
    - `agent.ts`, `message.ts`, `provider.ts`, `tool.ts`
  - Updated barrel exports in `packages/shared/src/index.ts` and `packages/core/src/index.ts`

## 0.1.9

### Patch Changes

- [#23](https://github.com/MLGBJDLW/vellum/pull/23) [`f8f8d11`](https://github.com/MLGBJDLW/vellum/commit/f8f8d11d832704de5e5b16b5394da2cfebb9573e) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Fix slash commands broken chains and complete implementations

  - Connect 7 groups of broken command chains to registry (agent, trust, mcp, workflow, copy, open, commit)
  - Fix 8 additional unregistered commands (status, usage, spec-workflow, env, sandbox, init-prompts, validate-prompts, migrate-prompts)
  - Resolve /spec naming conflict by renaming workflow spec to /spec-workflow
  - Connect WIP commands (progress, install, uninstall) to their backends
  - Implement sandbox commands (status, enable, disable) connecting to @vellum/sandbox
  - Implement /env command for environment variable display with sensitive value filtering
  - Implement /session list connecting to SessionListService
  - Complete /mcp remove with auto-delete from config
  - Add /metrics export functionality
  - Fix /tutorial stop subcommand
  - Remove unused subcommand definitions (/custom-agents edit, /tutorial prev, /tutorial demo)
  - Delete redundant setup.ts (already covered by /onboard alias)

## 0.1.8

### Patch Changes

- [`ac0d8f8`](https://github.com/MLGBJDLW/vellum/commit/ac0d8f829f32d40f7559f3c946edf9dfa6e9e351) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - fix(ci): improve release workflow zip creation and title formatting

  - Recursively exclude all node_modules directories from release zip (fixes 592MB bloat)
  - Exclude build artifacts, logs, and temporary files from zip
  - Fix release notes title to show "vellum v0.1.7" instead of "@butlerw/vellum @butlerw/vellum@0.1.7"

## 0.1.7

### Patch Changes

- [`b290aeb`](https://github.com/MLGBJDLW/vellum/commit/b290aebd8759996278f82cb82d6294acbe9ced9f) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Generate GitHub release notes from commit history with grouped sections and bot filtering.

- [`7ad5b3c`](https://github.com/MLGBJDLW/vellum/commit/7ad5b3c9cbaee0557ec1a86fe11a4a911bf9794c) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Ensure onboarding runs when config is missing and align CLI onboarding checks.

## 0.1.6

### Patch Changes

- [`c7c4670`](https://github.com/MLGBJDLW/vellum/commit/c7c4670c45b896ef7fe5ab96cdc6ad62084cadc8) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Fix CLI runtime issues:
  - Include prompt files in npm package (fixes "Prompt base not found" error)
  - Remove debug console.log statements from production build
  - Silence deprecation warnings in StatusBar component

## 0.1.5

### Patch Changes

- [`7ef0f35`](https://github.com/MLGBJDLW/vellum/commit/7ef0f351090fafef6ec65feb658b2dbdb8d36392) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Fix ESM module loading error when running CLI globally

  Changes build output from CJS to ESM format with CJS compatibility banner to properly handle ESM-only dependencies (ink, shiki, etc.) that use top-level await.

## 0.1.4

### Patch Changes

- [`20a1a99`](https://github.com/MLGBJDLW/vellum/commit/20a1a99d0fcf23b2f48ddb8bcc474488264b8835) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Fix CI release workflow to properly detect new tags and skip GitHub release creation when no new packages are published.

## 0.1.3

### Patch Changes

- [`1c71975`](https://github.com/MLGBJDLW/vellum/commit/1c71975798a89f9f9265561b682eb98c9f4711cd) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - Fix CLI build output to CJS to avoid dynamic require errors on Node.js 22.

## 0.1.2

### Patch Changes

- [`b346219`](https://github.com/MLGBJDLW/vellum/commit/b3462190e71f6162973f51b2a66fb56cd2591f49) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - fix: exclude Node.js built-in modules from bundle

- [#9](https://github.com/MLGBJDLW/vellum/pull/9) [`dc3472a`](https://github.com/MLGBJDLW/vellum/commit/dc3472a50181e6a4d49d5177e2030167191ff233) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - - include cache read/write + thinking tokens in usage tracking and UI breakdowns
  - stabilize agent file watching on Windows by honoring stop boundaries

## 0.1.1

### Patch Changes

- [#2](https://github.com/MLGBJDLW/vellum/pull/2) [`5d11888`](https://github.com/MLGBJDLW/vellum/commit/5d118888be6c8e165c01ea5df2f9fc423d9ca5c8) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ## New Features

  ### LSP Integration

  - LSP tools now exposed to AI Agent (12 tools: diagnostics, hover, definition, references, etc.)
  - Added textDocument/implementation support for finding interface implementations
  - Added 150ms diagnostic debounce to reduce frequent updates
  - Event-driven status updates (replaces polling)
  - 30 integration tests for LSP hub lifecycle

  ### Tool Enhancements

  - read_file: Added lineRange param ("100-250" format) and pagination hints
  - search*files: Added fileGlob param for file type filtering (*.ts, \_.py)
  - list_dir: Added ignorePatterns and tree format output

  ### UX Improvements

  - Removed ESC key program exit (use Ctrl+C or /exit instead)

  ### Publishing Fix

  - Fixed npm publishing with tsup bundling configuration
