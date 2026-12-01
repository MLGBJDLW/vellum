/**
 * CLI Eval Command
 *
 * Run agent evaluation tasks with various filtering and reporting options.
 *
 * @module cli/commands/eval
 */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { APPROVAL_POLICIES, type ApprovalPolicy } from "@vellum/core";
import {
  type AgentExecutor,
  createMockAgentExecutor,
  type Difficulty,
  EvalRunner,
  emptyTokenUsage,
  type RunOptions,
  type RunResult,
  type TaskFilter,
} from "@vellum/eval";
import { getDefaultModelId, getSupportedProviders } from "@vellum/provider";
import { killProcessTree } from "@vellum/sandbox";
import chalk from "chalk";
import { Command, Option } from "commander";

/**
 * Helper to collect multiple option values into an array.
 */
function collect(value: string, previous: string[]): string[] {
  return previous.concat([value]);
}

/**
 * Parse an integer option value.
 * @throws Error if value is not a valid integer
 */
function parseIntOption(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`Invalid number: ${value}`);
  }
  return parsed;
}

/**
 * Parse a float option value.
 * @throws Error if value is not a valid number
 */
function parseFloatOption(value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new Error(`Invalid number: ${value}`);
  }
  return parsed;
}

interface EvalOptions {
  all?: boolean;
  category?: string;
  difficulty?: string;
  tag?: string[];
  provider?: string;
  model?: string;
  mock?: boolean;
  runs?: number;
  baseline?: string;
  failOnRegression?: boolean;
  regressionThreshold?: number;
  report?: string;
  tasksDir?: string;
  quiet?: boolean;
  approval?: ApprovalPolicy;
  allowTestCommand?: boolean;
}

/**
 * Build a TaskFilter from CLI options.
 */
function buildFilter(taskId: string | undefined, options: EvalOptions): TaskFilter {
  const filter: TaskFilter = {};

  // If taskId provided with --all, treat it as a specific ID filter
  if (taskId && options.all) {
    filter.ids = [taskId];
  }

  if (options.category) {
    filter.category = options.category;
  }

  if (options.difficulty) {
    filter.difficulty = options.difficulty as Difficulty;
  }

  if (options.tag && options.tag.length > 0) {
    filter.tags = options.tag;
  }

  return filter;
}

/** Run each trial in its own process so cwd and all workspace services belong to the fixture. */
function headlessExecutor(approval?: ApprovalPolicy): AgentExecutor {
  let interrupted = false;
  return {
    async execute(prompt, env, { model, providerType, timeout }) {
      if (interrupted) throw new Error("Evaluation interrupted.");
      const started = Date.now();
      const entry = process.argv[1];
      if (!entry) throw new Error("Cannot resolve the Vellum executable.");
      const args = [
        ...process.execArgv,
        resolve(entry),
        "run",
        "--output-format",
        "stream-json",
        "--provider",
        providerType,
        "--model",
        model,
      ];
      if (approval) args.push("--approval", approval);
      const profile = resolve(env.workingDir, ".eval-home");
      await mkdir(profile, { recursive: true });
      const child = spawn(process.execPath, args, {
        env: {
          ...process.env,
          HOME: profile,
          USERPROFILE: profile,
          APPDATA: profile,
          LOCALAPPDATA: profile,
          XDG_DATA_HOME: profile,
          XDG_CONFIG_HOME: profile,
          VELLUM_TEST_DISABLE_MCP: "1",
        },
        cwd: env.workingDir,
        stdio: ["pipe", "pipe", "inherit"],
        windowsHide: true,
        detached: process.platform !== "win32",
      });
      const closed = once(child, "close");
      // Spawn failures can arrive before stdout finishes draining.
      void closed.catch(() => {});
      let termination: Promise<void> | undefined;
      const stop = () => {
        if (child.pid)
          termination ??= killProcessTree(child.pid).catch(() => {
            child.kill("SIGKILL");
          });
      };
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, timeout);
      const onInterrupt = () => {
        interrupted = true;
        stop();
      };
      process.once("SIGINT", onInterrupt);
      process.once("SIGTERM", onInterrupt);
      const text: string[] = [];
      const lines = createInterface({ input: child.stdout });
      // A CLI startup error may close stdin before the prompt is written.
      child.stdin.on("error", () => {});
      child.stdin.end(prompt);
      try {
        const result = {
          success: false,
          turns: 0,
          toolCalls: 0,
          tokenUsage: emptyTokenUsage(),
          errors: [] as string[],
        };
        for await (const line of lines) {
          const event = JSON.parse(line);
          if (event.type === "text") text.push(event.text);
          if (event.type === "result") {
            result.success = event.success;
            result.turns = event.turns;
            result.toolCalls = event.toolCalls;
            result.tokenUsage = event.tokenUsage;
            if (event.error) result.errors.push(event.error);
          }
        }
        const [code] = await closed;
        if (timedOut) result.errors.push("Agent timed out.");
        if (interrupted) result.errors.push("Evaluation interrupted.");
        result.success &&= code === 0 && !timedOut && !interrupted;
        return { ...result, stdout: text.join(""), durationMs: Date.now() - started };
      } finally {
        clearTimeout(timer);
        process.removeListener("SIGINT", onInterrupt);
        process.removeListener("SIGTERM", onInterrupt);
        lines.close();
        if (child.exitCode === null && child.signalCode === null) stop();
        await Promise.all([closed, termination]);
      }
    },
  };
}

/**
 * Run the evaluation with the given options.
 */
async function runEval(taskId: string | undefined, options: EvalOptions): Promise<void> {
  const runner = new EvalRunner({
    tasksDir: options.tasksDir,
    regressionThreshold: options.regressionThreshold,
    allowTestCommands: options.allowTestCommand,
    agentExecutor: options.mock ? createMockAgentExecutor() : headlessExecutor(options.approval),
  });

  // Setup progress logging if not quiet
  if (!options.quiet) {
    runner.on("taskStart", (id: string, runIndex: number, totalRuns: number) => {
      console.log(chalk.blue(`🔄 Task ${id} - Run ${runIndex + 1}/${totalRuns}`));
    });

    runner.on("taskComplete", (_id: string, _runIndex: number, result: RunResult) => {
      const status = result.pass ? chalk.green("✅") : chalk.red("❌");
      console.log(`  ${status} Score: ${result.score.toFixed(2)} (${result.durationMs}ms)`);
    });

    runner.on("suiteProgress", (completed: number, total: number, passRate: number) => {
      console.log(
        chalk.cyan(
          `📊 Progress: ${completed}/${total} tasks (${(passRate * 100).toFixed(1)}% pass rate)`
        )
      );
    });

    runner.on("taskError", (id: string, error: Error) => {
      console.error(chalk.yellow(`⚠️ Error in task ${id}: ${error.message}`));
    });
  }

  if (options.mock) console.error("Mock evaluation: no model or agent tools are used.");

  // Build run options
  const runOptions: RunOptions = {
    runs: options.runs ?? 3,
    useMock: options.mock ?? false,
    providerType: options.provider ?? "anthropic",
    model: options.model ?? getDefaultModelId(options.provider ?? "anthropic") ?? undefined,
    baseline: options.baseline,
    failOnRegression: options.failOnRegression ?? false,
    regressionThreshold: options.regressionThreshold ?? 0.1,
  };

  try {
    if (taskId && !options.all) {
      // Run single task
      console.log(chalk.bold(`\n🎯 Running evaluation for task: ${taskId}\n`));
      const result = await runner.runTask(taskId, runOptions);

      // Print single task result
      console.log(`\nTask: ${chalk.bold(result.taskId)}`);
      console.log(`  Pass@1: ${chalk.cyan((result.passAtK["pass@1"] * 100).toFixed(1))}%`);
      if (result.passAtK["pass@3"] !== undefined)
        console.log(`  Pass@3: ${chalk.cyan((result.passAtK["pass@3"] * 100).toFixed(1))}%`);
      console.log(`  Avg Score: ${chalk.cyan(result.avgScore.toFixed(3))}`);
      console.log(`  Cost: ${chalk.yellow(`$${result.totalEstimatedCost.toFixed(4)}`)}`);

      if (result.errors.length > 0) {
        console.log(`  Errors: ${chalk.red(result.errors.slice(0, 3).join(", "))}`);
      }

      if (options.report) await writeFile(options.report, JSON.stringify(result, null, 2), "utf-8");
      if (!result.pass) process.exitCode = 1;
    } else {
      // Run suite
      const filter = buildFilter(taskId, options);

      console.log(chalk.bold(`\n🧪 Running evaluation suite\n`));
      if (filter.category) console.log(`  Category: ${chalk.cyan(filter.category)}`);
      if (filter.difficulty) console.log(`  Difficulty: ${chalk.cyan(filter.difficulty)}`);
      if (filter.tags?.length) console.log(`  Tags: ${chalk.cyan(filter.tags.join(", "))}`);
      console.log(`  Runs per task: ${chalk.cyan(runOptions.runs)}`);
      console.log();

      const report = await runner.runSuite(filter, runOptions);

      // Print report
      runner.getReporter().printReport(report);

      // Save report if requested
      if (options.report) {
        await writeFile(options.report, JSON.stringify(report, null, 2), "utf-8");
        console.log(chalk.green(`📄 Report saved to: ${options.report}`));
      }

      if (report.overall.passed !== report.overall.total) process.exitCode = 1;

      // Check for regression failures
      if (options.failOnRegression && runner.getReporter().hasRegressions(report)) {
        console.error(chalk.red("\n❌ Regression detected - exiting with error"));
        process.exitCode = 1;
      }
    }
  } catch (error) {
    console.error(chalk.red(`\n❌ Evaluation failed: ${error}`));
    process.exitCode = 1;
  }
}

/**
 * Create the eval command with all CLI options.
 */
export function createEvalCommand(): Command {
  const cmd = new Command("eval")
    .description("Run agent evaluation tasks")
    .argument("[taskId]", "Specific task ID to run")
    .option("--all", "Run all tasks")
    .option("--category <category>", "Filter by category (e.g., 'coding:bugfix')")
    .option("--difficulty <level>", "Filter by difficulty (easy, medium, hard)")
    .option("--tag <tag>", "Filter by tag (repeatable)", collect, [])
    .addOption(
      new Option("--provider <name>", "LLM provider to use")
        .choices(getSupportedProviders())
        .default("anthropic")
    )
    .addOption(
      new Option("--approval <policy>", "Headless agent approval policy").choices(APPROVAL_POLICIES)
    )
    .option("--allow-test-command", "Allow fixture test commands to execute on the host")
    .option("--model <name>", "Model to use (defaults to the selected provider)")
    .option("--mock", "Use mock provider (for testing)")
    .option("--runs <n>", "Number of runs per task", parseIntOption, 3)
    .option("--baseline <path>", "Baseline JSON for regression comparison")
    .option("--fail-on-regression", "Exit with code 1 if regression detected")
    .option("--regression-threshold <n>", "avgScore drop threshold", parseFloatOption, 0.1)
    .option("--report <path>", "Save JSON report to file")
    .option(
      "--tasks-dir <path>",
      "Use trusted task definitions from this directory (defaults to bundled tasks)"
    )
    .option("--quiet", "Suppress progress output")
    .action(async (taskId: string | undefined, options: EvalOptions) => {
      await runEval(taskId, options);
    });

  return cmd;
}

export default createEvalCommand;
