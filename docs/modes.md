# Assistant workflows

Vellum starts in `orch`, a personal assistant for research, writing, analysis,
organization, and coding. The user supplies an objective; the assistant chooses
how much planning, execution, and delegation the objective needs.

## Default behavior

`orch` uses the existing ModeManager and AgentLoop. It can act directly, create a
plan, use the specification workflow when appropriate, and delegate independent
work to existing specialist agents. There is no second orchestration engine.
The default interactive approval policy is `auto-edit`. Shell commands run under the host account.
A request for a restricted `--sandbox` policy stops startup before any tools run.
Use `/sandbox status` to check the execution environment.

For work with a runnable acceptance check, `attempt_completion` runs the check.
A failed check returns its result to the assistant so it can repair the work in
the same loop. Simple conversations use ordinary final replies. Completion
claims must match observed evidence.

Long tasks no longer end merely because they reached an implicit iteration or
elapsed-time default. Explicit limits, cancellation, resource concurrency, and
repeated-action detection still apply. If one stops execution, the result must
explain the stop and preserve progress instead of claiming the work succeeded.

## Controls

```bash
vellum
vellum chat --approval auto-edit
git diff | vellum run --json "Review this diff"
```

The headless command accepts a prompt, piped UTF-8 input, or both. It streams assistant text to stdout by default. With `--json` or `--output-format json`, stdout contains one object with `success`, `text`, and an `error` on failure. Use `--output-format stream-json` for newline-delimited text events and a final result event. Diagnostics go to stderr. Headless runs use the saved approval policy unless you pass `--approval` or `--full-auto`. A tool that requires interactive approval is denied in a headless run.

Use `/permissions` to select and save an approval policy. These are the default decisions for ordinary operations inside the workspace.

| Policy | Read files | Edit files | Shell `git status` | Other ordinary shell commands |
| --- | --- | --- | --- | --- |
| `suggest` | Allow | Ask | Ask | Ask |
| `auto-edit` | Allow | Allow | Ask | Ask |
| `on-request` | Allow | Allow | Allow | Ask |
| `full-auto` | Allow | Allow | Allow | Allow |

The default shell rules for `on-request` allow the exact commands `git status`, `git diff`, and `git log`. Selecting `full-auto` covers ordinary tool calls even in a new repository. Use `/trust` separately to enable project configuration and local services such as language servers. Explicit permission rules, dangerous-operation checks, and approvals for external files still apply.

Inside Vellum, `/mode` shows the current workflow; `/orch` or Alt+0 returns to the
personal assistant. Permissions can be set explicitly at startup. `--full-auto`
changes approval behavior without silently changing the chosen workflow.

## Evaluation

`vellum eval` runs each trial in a temporary workspace using the headless agent and the selected provider. Use `--runs 1` for a single attempt, and `--report report.json` to save results. The three bundled coding tasks use Node's built-in test runner. To execute a trusted fixture's test command on the host, pass `--allow-test-command`. Normal agent tool approval remains in effect. `--mock` exercises the grading pipeline without contacting a provider.

## Existing sessions and scripts

The old workflows remain explicit compatibility overrides:

| Override | Behavior |
| --- | --- |
| `vibe` | Direct worker with full-auto approval |
| `plan` | Existing plan/approval workflow |
| `spec` | Existing six-phase specification workflow |

Use `--mode <name>` or `/mode <name>` only when that specific older behavior is
needed. Existing sessions preserve their saved workflow. New onboarding goes
straight to `orch`; it does not require selecting one of these coding workflows.

`code`, `draft`, `debug`, and `ask` retain their existing legacy mappings. Custom
skills, prompts, agents, and tool permissions continue to use their existing
owners. Coding remains supported, but the default identity and task routing are
not limited to software work.

## Experimental Code Mode

Traditional tool calling is the default. Use `/tool-mode` to inspect the current
chat, `/tool-mode code` to enable the experimental interface and
`/tool-mode traditional` to switch back when the current task finishes.
To start a chat or a headless run using it, pass `--tool-mode code` to
`vellum chat` or `vellum run`. The choice applies to that invocation and its workers.

In Code Mode the model can compose tool calls using a restricted JavaScript
cell. For example, this cell reads two lines in order and returns just their
contents.

```js
const first = await tools.read_file({ path: "README.md", startLine: 1, endLine: 1 });
const second = await tools.read_file({ path: first.path, startLine: 2, endLine: 2 });
return [first.content, second.content];
```

`return names;` lists callable tools. `return schemas.read_file;` returns the
description and full input schema. Names with punctuation use bracket syntax.
Cells support sequential awaited tool calls, JSON-compatible literals, named
results and field selection. The interpreter validates the whole cell before
dispatch. Each nested call goes through the ordinary approval, cancellation,
validation and timeout paths. When a step fails, the receipt lists completed
actions so the model can continue from them. A cell can contain up to 32 calls.
Large results can be paged across cells.

Completion, delegation, workspace switching and user questions use direct calls
because they control the session. The syntax interpreter runs entirely in
Vellum's Node process and exposes only the tool catalog and returned JSON data.
It requires no shell, external runtime or platform-specific binaries.

The dispatch design follows the enabled-tool list in
[Codex](https://github.com/openai/codex/blob/main/codex-rs/core/src/tools/code_mode/execute_handler.rs)
and the validated tool bindings in
[Cloudflare Agents](https://github.com/cloudflare/agents/blob/main/packages/codemode/src/tool.ts).

## Plugin prompt commands

In interactive chat, Vellum loads Markdown commands from installed user and
system plugins. Project plugins under `.vellum/plugins/` become available when
the workspace path is trusted. `/trust` and `/untrust` refresh the command
list. Help displays the plugin name alongside the command description.

For a command whose template contains `$ARGUMENTS`, typing `/review src`
submits the template with `src` substituted as literal text. The resulting
turn uses the active chat, provider and normal tool approvals.
A Markdown frontmatter field such as `allowed-tools: [read_file, glob]`
limits the tools in that turn and any delegated work. An empty list allows a
text-only response. Plugin components must be regular files inside their plugin
directory. Discovering a prompt command reads data files. Shell hooks and
executable entry points require separate runtime support.
