# Vellum

[![CI](https://github.com/MLGBJDLW/vellum/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/MLGBJDLW/vellum/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/%40butlerw%2Fvellum?label=npm&color=78532f)](https://www.npmjs.com/package/@butlerw/vellum)
[![Latest release](https://img.shields.io/github/v/release/MLGBJDLW/vellum?label=release&color=805b3b)](https://github.com/MLGBJDLW/vellum/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-62664b)](LICENSE)

Your personal AI assistant for the terminal. Vellum helps with research, writing,
analysis, organization, and software work through one adaptive `orch` entry point.

[Get started](#get-started) · [Choose a provider](#providers) · [Terminal controls](docs/tui.md) · [What's new](packages/cli/CHANGELOG.md)

## Get started

Requires Node.js 22.22.1 or later in the 22.x series, or Node.js 24.11.0 and above.

```bash
npm install -g @butlerw/vellum
vellum
```

| While Vellum works | What you can do |
| --- | --- |
| Waiting for the first response | Type a correction and press **Enter** to steer the current task. |
| Reading a reasoning block | Press **Alt+E** to expand or collapse the received text. |
| A tool is running | Follow the writing quill beside its name. Steering takes effect after active tool work finishes. |
| Starting over after a stop | Press **Esc**, then send the next message in the same session. |

Choose a model with `/model`. Vellum checks environment variables and local
credential storage. If a cloud provider has no key, a masked input form opens;
the model changes only after the key is saved. You can also configure a key with
`/auth set <provider>` or `vellum credentials add <provider>`. Local Ollama and
LM Studio do not require a cloud API key. A stored key is not proof of provider
access: account permissions, endpoint availability, and model access still apply.

Describe the result you need in ordinary language:

- “Compare these research notes and write a concise brief.”
- “Organize the files in this workspace and explain your changes.”
- “Plan and implement the next step, then check the result.”

For a non-interactive task:

```bash
vellum run "Summarize the Markdown files in this directory"
git diff | vellum run --provider openai --json "Review this diff"
```

## One assistant, adaptive work

`orch` chooses direct execution, planning, a specification, or specialist
delegation as needed. It reuses the same agent loop, tools, permissions, context
management, and session history. Verification failures return to the task for
repair. Simple questions do not require a plan or a delegate.

The default interactive approval policy is `auto-edit`. Tools run under the host account.
Restricted `--sandbox` policies stop startup because this build has no OS isolation backend.
Use `vellum run --help` for headless approval and output options. Delegates inherit
the parent tool permission checker. Cancellation, repeated-action detection,
concurrency controls, and explicit resource budgets remain active.

Legacy `vibe`, `plan`, and `spec` overrides are retained for existing workflows;
new sessions and onboarding use `orch`. Use `/orch` or Alt+0 to return to it.
See [workflow and migration details](docs/modes.md).

## Providers

Vellum includes adapters for Anthropic, OpenAI, Google, DeepSeek, Groq, xAI, Qwen,
OpenRouter, Mistral, Moonshot, Zhipu, MiniMax, Doubao, Yi, Baichuan, Ollama, and
LM Studio. Model defaults and capabilities come from one shared catalog.

See the [provider audit](docs/research/provider-catalog-2026-11-18.md) for exact models,
official sources, retired-model removals, protocol adaptations, and vendors whose
public catalogs could not be verified. Unknown pricing is not treated as free.
Local and aggregator availability depends on the configured endpoint.

## Capabilities

- Streaming terminal interface with scrollable history and a task sidebar
- Specialist agents with durable checkpoints, recovery and live task-side activity
- Skills, custom prompts, and local memory
- MCP tools and optional language-server tools for software work
- Environment, system keychain, and encrypted-file credential storage
- Persistent sessions with context management
- A scrolling composer that preserves long drafts on narrow terminals
- Cancellable model discovery, including account-owned OpenAI fine-tunes
- Complete MCP inventories and structured tool results with accurate error receipts
- English and Chinese interface text

## Documentation

- [Getting started](docs/getting-started.md)
- [Credentials](docs/credentials.md)
- [Configuration](docs/configuration.md)
- [Workflows](docs/modes.md)
- [Skills](docs/skills.md) and [custom agents](docs/custom-agents.md)
- [MCP](docs/mcp.md), [LSP](docs/lsp.md), and [terminal UI](docs/tui.md)
- [Harness source comparison](docs/research/agent-harness.md)
- [Durable subagents and recovery](docs/research/durable-subagents.md)
- [MCP discovery and result reliability](docs/research/mcp-reliability-2026-11-13.md)

## Development

```bash
git clone https://github.com/MLGBJDLW/vellum.git
cd vellum
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm lint
pnpm test:run
```

The monorepo keeps CLI/UI in `packages/cli`, runtime in `packages/core`, model
adapters in `packages/provider`, and shared integrations in the other workspace
packages. See [Contributing](CONTRIBUTING.md) for standards and changesets.

[MIT](LICENSE)
