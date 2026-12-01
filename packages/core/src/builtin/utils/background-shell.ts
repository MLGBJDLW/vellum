import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { killProcessTree } from "@vellum/sandbox";
import type { ShellResult } from "./shell-helpers.js";

const jobs = new Map<string, ShellJob>();
const tailLength = 32_768;

interface ShellJob {
  id: string;
  owner?: string;
  child: ChildProcess;
  stdout: string;
  stderr: string;
  finished: boolean;
  termination?: Promise<void>;
  expiry?: NodeJS.Timeout;
}

function snapshot(job: ShellJob) {
  return {
    processId: job.id,
    pid: job.child.pid,
    running: !job.finished,
    exitCode: job.child.exitCode,
    signal: job.child.signalCode,
    stdout: job.stdout,
    stderr: job.stderr,
  };
}

async function stop(job: ShellJob) {
  const pid = job.child.pid;
  if (
    job.finished ||
    !pid ||
    (process.platform === "win32" && (job.child.exitCode !== null || job.child.signalCode !== null))
  )
    return;
  job.termination ??= killProcessTree(pid).catch((error: unknown) => {
    job.child.kill("SIGKILL");
    throw error;
  });
  await job.termination;
}

export async function cleanupShellSessions(owner: string) {
  const pending = [];
  for (const [id, job] of jobs) {
    if (job.owner !== owner) continue;
    jobs.delete(id);
    clearTimeout(job.expiry);
    pending.push(stop(job));
  }
  await Promise.all(pending);
}

export async function manageShellSession(
  owner: string,
  action: "list" | "poll" | "write" | "stop",
  id?: string,
  data?: string
) {
  if (action === "list") {
    return {
      processes: [...jobs.values()]
        .filter((j) => j.owner === owner)
        .map((j) => ({
          processId: j.id,
          pid: j.child.pid,
          running: !j.finished,
          exitCode: j.child.exitCode,
        })),
    };
  }
  const job = id ? jobs.get(id) : undefined;
  if (!owner || !job || job.owner !== owner) throw new Error("Process unavailable in this session");
  if (action === "write") {
    if (data === undefined || job.finished || !job.child.stdin?.writable)
      throw new Error("No input supplied or process input is closed");
    const stdin = job.child.stdin;
    await new Promise<void>((resolve, reject) =>
      stdin.write(data, (error) => (error ? reject(error) : resolve()))
    );
  } else if (action === "stop") {
    await stop(job);
  }
  return snapshot(job);
}

export async function startBackgroundShell(
  shell: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    owner?: string;
    signal?: AbortSignal;
    timeout?: number;
  }
): Promise<ShellResult> {
  const started = Date.now();
  const child = spawn(shell, args, {
    cwd: options.cwd,
    env: options.env,
    // Unix tree termination targets a process group. Windows taskkill uses the PID;
    // a detached Windows console would disconnect PowerShell from the redirected pipes.
    detached: !options.owner || process.platform !== "win32",
    windowsHide: true,
    stdio: options.owner ? "pipe" : "ignore",
  });
  const job: ShellJob = {
    id: randomUUID(),
    owner: options.owner,
    child,
    stdout: "",
    stderr: "",
    finished: false,
  };
  if (options.owner) jobs.set(job.id, job);
  for (const channel of ["stdout", "stderr"] as const) {
    child[channel]?.setEncoding("utf8").on("data", (chunk: string) => {
      job[channel] = (job[channel] + chunk).slice(-tailLength);
    });
  }
  child.stdin?.on("error", (error) => {
    job.stderr = (job.stderr + error.message).slice(-tailLength);
  });
  const terminate = () => {
    void stop(job).catch((error: Error) => {
      job.stderr = (job.stderr + error.message).slice(-tailLength);
    });
  };
  let timer: NodeJS.Timeout | undefined;
  child.once("close", () => {
    job.finished = true;
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", terminate);
    if (jobs.has(job.id)) job.expiry = setTimeout(() => jobs.delete(job.id), 300_000).unref();
  });
  const result = (stdout: string, stderr: string, killed = false): ShellResult => ({
    stdout,
    stderr,
    killed,
    exitCode: null,
    signal: killed ? "SIGTERM" : null,
    duration: Date.now() - started,
  });
  return new Promise((resolve) => {
    child.once("error", (error) => {
      jobs.delete(job.id);
      resolve(result("", `Failed to start background process: ${error.message}`));
    });
    child.once("spawn", () => {
      if (options.signal?.aborted) {
        void stop(job).then(
          () => resolve(result("", "Operation aborted during background startup", true)),
          (error: Error) => resolve(result("", error.message, true))
        );
        return;
      }
      if (!options.owner) child.unref();
      options.signal?.addEventListener("abort", terminate, { once: true });
      if (options.timeout && options.timeout > 0)
        timer = setTimeout(terminate, options.timeout).unref();
      resolve({
        ...result(`Background process started with PID: ${child.pid}`, ""),
        pid: child.pid,
        ...(options.owner && { processId: job.id }),
        isBackground: true,
      });
    });
  });
}
