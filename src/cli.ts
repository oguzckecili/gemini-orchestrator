#!/usr/bin/env bun

// Gemini Agent CLI - Delegate tasks to Gemini agents via tmux sessions
// Designed for Claude Code orchestration with bidirectional communication

import { config, ThinkingLevel } from "./config.ts";
import {
  startJob,
  loadJob,
  saveJob,
  listJobs,
  killJob,
  refreshJobStatus,
  cleanupOldJobs,
  deleteJob,
  sendToJob,
  sendControlToJob,
  getJobOutput,
  getJobFullOutput,
  getAttachCommand,
  isJobIdle,
  getTurnSignal,
  Job,
  getJobsJson,
} from "./jobs.ts";
import { loadFiles, formatPromptWithFiles, estimateTokens, loadCodebaseMap } from "./files.ts";
import { isTmuxAvailable, isGeminiAvailable, listSessions } from "./tmux.ts";
import { cleanTerminalOutput } from "./output-cleaner.ts";
import { detectPlatform, isWindows, isWslAvailable } from "./platform.ts";

const HELP = `
Gemini Agent - Delegate tasks to Gemini CLI agents (tmux-based)

Usage:
  gemini-agent start "prompt" [options]   Start agent in tmux session
  gemini-agent status <jobId>             Check job status
  gemini-agent await-turn <jobId>         Wait for agent to finish current turn
  gemini-agent send <jobId> "message"     Send message to running agent
  gemini-agent capture <jobId> [lines]    Capture recent output (default: 50 lines)
  gemini-agent output <jobId>             Get full session output
  gemini-agent attach <jobId>             Get tmux attach command
  gemini-agent watch <jobId>              Stream output updates
  gemini-agent jobs [--json]              List all jobs
  gemini-agent sessions                   List active tmux sessions
  gemini-agent kill <jobId>               Kill running job
  gemini-agent clean                      Clean old completed jobs
  gemini-agent health                     Check tmux and gemini availability

Options:
  -t, --thinking <level>      Thinking level: none, low, medium, high (default: medium)
  -m, --model <model>         Model name (default: ${config.model})
  -w, --wait                  Wait for completion before exiting
  --notify-on-complete <cmd>  Run command when job completes
  -f, --file <glob>           Include files matching glob (can repeat)
  -d, --dir <path>            Working directory (default: cwd)
  --parent-session <id>       Parent session ID for linkage
  --map                       Include codebase map if available
  --dry-run                   Show prompt without executing
  --strip-ansi                Remove ANSI and Gemini TUI noise from output
  --clean                     Alias for --strip-ansi
  --json                      Output JSON (jobs command only)
  --limit <n>                 Limit jobs shown (jobs command only)
  --all                       Show all jobs (jobs command only)
  -h, --help                  Show this help

Supported Models:
  gemini-2.5-pro (default)    Most capable, 1M context window
  gemini-2.5-flash            Faster, lower cost
  gemini-2.0-flash            Stable, fast responses
  (Any model supported by your gemini CLI installation)

Examples:
  # Start an agent
  gemini-agent start "Review this code for security issues" -f "src/**/*.ts"

  # Check on it
  gemini-agent capture abc123

  # Send additional context mid-task
  gemini-agent send abc123 "Also check the auth module"

  # Watch live output
  gemini-agent watch abc123

  # Attach interactively
  gemini-agent attach abc123

Platform Notes:
  - Linux/macOS: tmux required (brew install tmux or apt install tmux)
  - Windows: WSL with tmux required (wsl --install, then: apt install tmux)
  - Gemini CLI required on all platforms (npm install -g @google/gemini-cli)
`;

interface Options {
  thinking: ThinkingLevel;
  model: string;
  waitForCompletion: boolean;
  notifyOnComplete: string | null;
  files: string[];
  dir: string;
  includeMap: boolean;
  parentSessionId: string | null;
  dryRun: boolean;
  stripAnsi: boolean;
  json: boolean;
  jobsLimit: number | null;
  jobsAll: boolean;
}

function parseArgs(args: string[]): {
  command: string;
  positional: string[];
  options: Options;
} {
  const options: Options = {
    thinking: config.defaultThinkingLevel,
    model: config.model,
    waitForCompletion: false,
    notifyOnComplete: null,
    files: [],
    dir: process.cwd(),
    includeMap: false,
    parentSessionId: null,
    dryRun: false,
    stripAnsi: false,
    json: false,
    jobsLimit: config.jobsListLimit,
    jobsAll: false,
  };

  const positional: string[] = [];
  let command = "";

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg === "-h" || arg === "--help") {
      console.log(HELP);
      process.exit(0);
    } else if (arg === "-t" || arg === "--thinking") {
      const level = args[++i] as ThinkingLevel;
      if ((config.thinkingLevels as readonly string[]).includes(level)) {
        options.thinking = level;
      } else {
        console.error(`Invalid thinking level: ${level}`);
        console.error(`Valid options: ${config.thinkingLevels.join(", ")}`);
        process.exit(1);
      }
    } else if (arg === "-m" || arg === "--model") {
      options.model = args[++i];
    } else if (arg === "-f" || arg === "--file") {
      options.files.push(args[++i]);
    } else if (arg === "-w" || arg === "--wait") {
      options.waitForCompletion = true;
    } else if (arg === "--notify-on-complete") {
      options.notifyOnComplete = args[++i] ?? null;
      options.waitForCompletion = true;
    } else if (arg === "-d" || arg === "--dir") {
      options.dir = args[++i];
    } else if (arg === "--parent-session") {
      options.parentSessionId = args[++i] ?? null;
    } else if (arg === "--map") {
      options.includeMap = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--strip-ansi" || arg === "--clean") {
      options.stripAnsi = true;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--limit") {
      const raw = args[++i];
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 1) {
        console.error(`Invalid limit: ${raw}`);
        process.exit(1);
      }
      options.jobsLimit = Math.floor(parsed);
    } else if (arg === "--all") {
      options.jobsAll = true;
    } else if (!arg.startsWith("-")) {
      if (!command) {
        command = arg;
      } else {
        positional.push(arg);
      }
    }
  }

  return { command, positional, options };
}

function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}

function formatJobStatus(job: Job): string {
  const elapsed = job.startedAt
    ? formatDuration(
        (job.completedAt
          ? new Date(job.completedAt).getTime()
          : Date.now()) - new Date(job.startedAt).getTime()
      )
    : "-";

  const status = job.status.toUpperCase().padEnd(10);
  const promptPreview = job.prompt.slice(0, 50) + (job.prompt.length > 50 ? "..." : "");
  return `${job.id}  ${status}  ${elapsed.padEnd(8)}  ${job.thinkingLevel.padEnd(6)}  ${promptPreview}`;
}

function refreshJobsForDisplay(jobs: Job[]): Job[] {
  return jobs.map((job) => {
    if (job.status !== "running") return job;
    const refreshed = refreshJobStatus(job.id);
    return refreshed ?? job;
  });
}

function sortJobsRunningFirst(jobs: Job[]): Job[] {
  const statusRank: Record<Job["status"], number> = {
    running: 0,
    pending: 1,
    failed: 2,
    completed: 3,
  };
  return [...jobs].sort((a, b) => {
    const rankDiff = statusRank[a.status] - statusRank[b.status];
    if (rankDiff !== 0) return rankDiff;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });
}

function applyJobsLimit<T>(jobs: T[], limit: number | null): T[] {
  if (!limit || limit <= 0) return jobs;
  return jobs.slice(0, limit);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForJobCompletion(
  jobId: string,
  pollIntervalMs = 1000
): Promise<Job | null> {
  while (true) {
    const refreshed = refreshJobStatus(jobId);
    if (!refreshed || refreshed.status !== "running") return refreshed;
    await sleep(pollIntervalMs);
  }
}

async function notifyOnCompletion(
  job: Job,
  notifyCommand: string | null
): Promise<void> {
  process.stdout.write("\x07"); // Bell character

  if (!notifyCommand) return;

  try {
    const { spawnSync } = await import("child_process");
    spawnSync(notifyCommand, {
      stdio: "inherit",
      shell: true,
      env: {
        ...process.env,
        GEMINI_AGENT_JOB_ID: job.id,
        GEMINI_AGENT_STATUS: job.status,
        GEMINI_AGENT_ERROR: job.error || "",
      },
    });
  } catch {
    // Best effort
  }
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length === 0) {
    console.log(HELP);
    process.exit(0);
  }

  const { command, positional, options } = parseArgs(args);

  try {
    switch (command) {
      // -----------------------------------------------------------------------
      case "health": {
        const platform = detectPlatform();
        console.log(`Platform: ${platform}`);

        if (isWindows()) {
          if (!isWslAvailable()) {
            console.error("WSL not found. On Windows, WSL is required.");
            console.error("Install WSL: wsl --install");
            process.exit(1);
          }
          console.log("WSL: OK");
        }

        if (!isTmuxAvailable()) {
          console.error("tmux not found");
          if (isWindows()) {
            console.error("In WSL: apt install tmux");
          } else {
            console.error("Install: brew install tmux  OR  apt install tmux");
          }
          process.exit(1);
        }
        console.log("tmux: OK");

        if (!isGeminiAvailable()) {
          console.error("gemini CLI not found");
          console.error("Install: npm install -g @google/gemini-cli");
          process.exit(1);
        }
        console.log("gemini: OK");
        console.log("Status: Ready");
        break;
      }

      // -----------------------------------------------------------------------
      case "start": {
        if (positional.length === 0) {
          console.error("Error: No prompt provided");
          process.exit(1);
        }

        if (!isTmuxAvailable()) {
          console.error("Error: tmux is required but not installed");
          if (isWindows()) {
            console.error("In WSL: apt install tmux");
          } else {
            console.error("Install: brew install tmux  OR  apt install tmux");
          }
          process.exit(1);
        }

        let prompt = positional.join(" ");

        if (options.files.length > 0) {
          const files = await loadFiles(options.files, options.dir);
          prompt = formatPromptWithFiles(prompt, files);
          console.error(`Included ${files.length} files`);
        }

        if (options.includeMap) {
          const map = await loadCodebaseMap(options.dir);
          if (map) {
            prompt = `## Codebase Map\n\n${map}\n\n---\n\n${prompt}`;
            console.error("Included codebase map");
          } else {
            console.error("No codebase map found");
          }
        }

        if (options.dryRun) {
          const tokens = estimateTokens(prompt);
          console.log(`Would send ~${tokens.toLocaleString()} tokens`);
          console.log(`Model: ${options.model}`);
          console.log(`Thinking: ${options.thinking}`);
          console.log("\n--- Prompt Preview ---\n");
          console.log(prompt.slice(0, 3000));
          if (prompt.length > 3000) {
            console.log(`\n... (${prompt.length - 3000} more characters)`);
          }
          process.exit(0);
        }

        const job = startJob({
          prompt,
          model: options.model,
          thinkingLevel: options.thinking,
          parentSessionId: options.parentSessionId ?? undefined,
          cwd: options.dir,
        });

        console.log(`Job started: ${job.id}`);
        console.log(`Model: ${job.model} (thinking: ${job.thinkingLevel})`);
        console.log(`Working dir: ${job.cwd}`);
        console.log(`tmux session: ${job.tmuxSession}`);
        console.log("");
        console.log("Commands:");
        console.log(`  Capture output:  gemini-agent capture ${job.id}`);
        console.log(`  Send message:    gemini-agent send ${job.id} "message"`);
        console.log(`  Attach session:  ${isWindows() ? "wsl -- " : ""}tmux attach -t ${job.tmuxSession}`);

        if (options.waitForCompletion) {
          const completed = await waitForJobCompletion(job.id);
          if (!completed) {
            console.error("Job disappeared while waiting");
            process.exit(1);
          }

          console.log(`\nJob ${completed.id} completed with status: ${completed.status}`);
          if (completed.status === "failed" && completed.error) {
            console.log(`Error: ${completed.error}`);
          }

          const finalOutput = getJobFullOutput(job.id);
          if (finalOutput) {
            console.log("");
            console.log(finalOutput);
          }

          await notifyOnCompletion(completed, options.notifyOnComplete);
        }
        break;
      }

      // -----------------------------------------------------------------------
      case "status": {
        if (positional.length === 0) {
          console.error("Error: No job ID provided");
          process.exit(1);
        }

        const job = refreshJobStatus(positional[0]);
        if (!job) {
          console.error(`Job ${positional[0]} not found`);
          process.exit(1);
        }

        console.log(`Job: ${job.id}`);
        console.log(`Status: ${job.status}`);
        console.log(`Model: ${job.model} (thinking: ${job.thinkingLevel})`);
        console.log(`Created: ${job.createdAt}`);
        if (job.startedAt) console.log(`Started: ${job.startedAt}`);
        if (job.completedAt) console.log(`Completed: ${job.completedAt}`);
        if (job.tmuxSession) console.log(`tmux session: ${job.tmuxSession}`);
        if (job.error) console.log(`Error: ${job.error}`);
        if (job.turnState) console.log(`Turn state: ${job.turnState}`);
        if (job.turnCount) console.log(`Turns completed: ${job.turnCount}`);
        if (job.lastAgentMessage) console.log(`Last message: ${job.lastAgentMessage}`);
        break;
      }

      // -----------------------------------------------------------------------
      case "await-turn": {
        if (positional.length === 0) {
          console.error("Error: No job ID provided");
          process.exit(1);
        }

        const awaitJobId = positional[0];
        const awaitJob = loadJob(awaitJobId);

        if (!awaitJob) {
          console.error(`Job ${awaitJobId} not found`);
          process.exit(1);
        }

        if (awaitJob.status !== "running") {
          console.error(`Job ${awaitJobId} is not running (status: ${awaitJob.status})`);
          process.exit(1);
        }

        // Check for existing turn signal
        const existingSignal = getTurnSignal(awaitJobId);
        if (existingSignal) {
          console.log(existingSignal.lastAgentMessage || "Turn complete");
          process.exit(0);
        }

        console.error(`Waiting for turn completion... (job: ${awaitJobId})`);

        let pollCount = 0;
        const contextLimitText = "Gemini ran out of room in the context window";

        const awaitPoll = setInterval(() => {
          pollCount += 1;

          // Check turn signal (written by output monitor or manual signal)
          const signal = getTurnSignal(awaitJobId);
          if (signal) {
            clearInterval(awaitPoll);
            console.log(signal.lastAgentMessage || "Turn complete");
            process.exit(0);
          }

          // Every 5th poll (~2.5s): check for context window exhaustion
          if (pollCount % 5 === 0) {
            const paneOut = getJobOutput(awaitJobId, 10);
            if (
              paneOut &&
              (paneOut.includes("context window") ||
                paneOut.includes("token limit") ||
                paneOut.includes("ran out of"))
            ) {
              const current = loadJob(awaitJobId);
              if (current) {
                current.turnState = "context_limit";
                current.error = contextLimitText;
                saveJob(current);
              }
              clearInterval(awaitPoll);
              console.error("Agent hit context window limit");
              console.log(contextLimitText);
              process.exit(2);
            }
          }

          // Check if job ended
          const current = refreshJobStatus(awaitJobId);
          if (!current || current.status !== "running") {
            clearInterval(awaitPoll);
            console.error(`Job ended: ${current?.status || "unknown"}`);
            process.exit(current?.status === "completed" ? 0 : 1);
          }
        }, 500);

        // Timeout after 30 minutes
        setTimeout(() => {
          clearInterval(awaitPoll);
          console.error("Timeout waiting for turn completion");
          process.exit(1);
        }, 30 * 60 * 1000);

        process.on("SIGINT", () => {
          clearInterval(awaitPoll);
          console.error("\nStopped waiting");
          process.exit(0);
        });

        break;
      }

      // -----------------------------------------------------------------------
      case "send": {
        if (positional.length < 2) {
          console.error('Error: Usage: gemini-agent send <jobId> "message"');
          process.exit(1);
        }

        const jobId = positional[0];
        const message = positional.slice(1).join(" ");

        if (sendToJob(jobId, message)) {
          console.log(`Sent to ${jobId}: ${message}`);
        } else {
          console.error(`Could not send to job ${jobId}`);
          console.error("Job may not be running or tmux session not found");
          process.exit(1);
        }
        break;
      }

      // -----------------------------------------------------------------------
      case "capture": {
        if (positional.length === 0) {
          console.error("Error: No job ID provided");
          process.exit(1);
        }

        const lines = positional[1] ? parseInt(positional[1], 10) : 50;
        let output = getJobOutput(positional[0], lines);

        if (output) {
          if (options.stripAnsi) output = cleanTerminalOutput(output);
          console.log(output);
        } else {
          console.error(`Could not capture output for job ${positional[0]}`);
          process.exit(1);
        }
        break;
      }

      // -----------------------------------------------------------------------
      case "output": {
        if (positional.length === 0) {
          console.error("Error: No job ID provided");
          process.exit(1);
        }

        let output = getJobFullOutput(positional[0]);
        if (output) {
          if (options.stripAnsi) output = cleanTerminalOutput(output);
          console.log(output);
        } else {
          console.error(`Could not get output for job ${positional[0]}`);
          process.exit(1);
        }
        break;
      }

      // -----------------------------------------------------------------------
      case "attach": {
        if (positional.length === 0) {
          console.error("Error: No job ID provided");
          process.exit(1);
        }

        const attachCmd = getAttachCommand(positional[0]);
        if (attachCmd) {
          console.log(attachCmd);
        } else {
          console.error(`Job ${positional[0]} not found or no tmux session`);
          process.exit(1);
        }
        break;
      }

      // -----------------------------------------------------------------------
      case "watch": {
        if (positional.length === 0) {
          console.error("Error: No job ID provided");
          process.exit(1);
        }

        const job = loadJob(positional[0]);
        if (!job || !job.tmuxSession) {
          console.error(`Job ${positional[0]} not found or no tmux session`);
          process.exit(1);
        }

        console.error(`Watching ${job.tmuxSession}... (Ctrl+C to stop)`);
        console.error(
          `For interactive mode: ${isWindows() ? "wsl -- " : ""}tmux attach -t ${job.tmuxSession}`
        );
        console.error("");

        let lastOutput = "";
        const pollInterval = setInterval(() => {
          const output = getJobOutput(positional[0], 100);
          if (output && output !== lastOutput) {
            if (lastOutput) {
              const newPart = output.replace(lastOutput, "");
              if (newPart.trim()) process.stdout.write(newPart);
            } else {
              console.log(output);
            }
            lastOutput = output;
          }

          const refreshed = refreshJobStatus(positional[0]);
          if (refreshed && refreshed.status !== "running") {
            console.error(`\nJob ${refreshed.status}`);
            clearInterval(pollInterval);
            process.exit(0);
          }
        }, 1000);

        process.on("SIGINT", () => {
          clearInterval(pollInterval);
          console.error("\nStopped watching");
          process.exit(0);
        });
        break;
      }

      // -----------------------------------------------------------------------
      case "jobs": {
        if (options.json) {
          const payload = getJobsJson();
          const limit = options.jobsAll ? null : options.jobsLimit;
          const statusRank: Record<Job["status"], number> = {
            running: 0,
            pending: 1,
            failed: 2,
            completed: 3,
          };
          payload.jobs.sort((a, b) => {
            const rankDiff = statusRank[a.status] - statusRank[b.status];
            if (rankDiff !== 0) return rankDiff;
            return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
          });
          payload.jobs = applyJobsLimit(payload.jobs, limit);
          console.log(JSON.stringify(payload, null, 2));
          break;
        }

        const limit = options.jobsAll ? null : options.jobsLimit;
        const allJobs = refreshJobsForDisplay(listJobs());
        const jobs = applyJobsLimit(sortJobsRunningFirst(allJobs), limit);

        if (jobs.length === 0) {
          console.log("No jobs");
        } else {
          console.log("ID        STATUS      ELAPSED   THINK   PROMPT");
          console.log("-".repeat(80));
          for (const job of jobs) {
            console.log(formatJobStatus(job));
          }
        }
        break;
      }

      // -----------------------------------------------------------------------
      case "sessions": {
        const sessions = listSessions();
        if (sessions.length === 0) {
          console.log("No active gemini-agent sessions");
        } else {
          console.log("SESSION NAME                    ATTACHED  CREATED");
          console.log("-".repeat(60));
          for (const session of sessions) {
            const attached = session.attached ? "yes" : "no";
            console.log(
              `${session.name.padEnd(30)}  ${attached.padEnd(8)}  ${session.created}`
            );
          }
        }
        break;
      }

      // -----------------------------------------------------------------------
      case "kill": {
        if (positional.length === 0) {
          console.error("Error: No job ID provided");
          process.exit(1);
        }

        if (killJob(positional[0])) {
          console.log(`Killed job: ${positional[0]}`);
        } else {
          console.error(`Could not kill job: ${positional[0]}`);
          process.exit(1);
        }
        break;
      }

      // -----------------------------------------------------------------------
      case "clean": {
        const cleaned = cleanupOldJobs(7);
        console.log(`Cleaned ${cleaned} old jobs`);
        break;
      }

      // -----------------------------------------------------------------------
      case "delete": {
        if (positional.length === 0) {
          console.error("Error: No job ID provided");
          process.exit(1);
        }

        if (deleteJob(positional[0])) {
          console.log(`Deleted job: ${positional[0]}`);
        } else {
          console.error(`Could not delete job: ${positional[0]}`);
          process.exit(1);
        }
        break;
      }

      // -----------------------------------------------------------------------
      default: {
        if (command) {
          // Treat bare text as implicit `start`
          if (!isTmuxAvailable()) {
            console.error("Error: tmux is required but not installed");
            process.exit(1);
          }

          const prompt = [command, ...positional].join(" ");

          if (options.dryRun) {
            const tokens = estimateTokens(prompt);
            console.log(`Would send ~${tokens.toLocaleString()} tokens`);
            process.exit(0);
          }

          const job = startJob({
            prompt,
            model: options.model,
            thinkingLevel: options.thinking,
            parentSessionId: options.parentSessionId ?? undefined,
            cwd: options.dir,
          });

          console.log(`Job started: ${job.id}`);
          console.log(`tmux session: ${job.tmuxSession}`);
          console.log(
            `Attach: ${isWindows() ? "wsl -- " : ""}tmux attach -t ${job.tmuxSession}`
          );

          if (options.waitForCompletion) {
            const completed = await waitForJobCompletion(job.id);
            if (!completed) {
              console.error("Job disappeared while waiting");
              process.exit(1);
            }
            console.log(`\nJob ${completed.id} completed: ${completed.status}`);
            if (completed.status === "failed" && completed.error) {
              console.log(`Error: ${completed.error}`);
            }
            const finalOutput = getJobFullOutput(job.id);
            if (finalOutput) {
              console.log("");
              console.log(finalOutput);
            }
            await notifyOnCompletion(completed, options.notifyOnComplete);
          }
        } else {
          console.log(HELP);
        }
      }
    }
  } catch (err) {
    console.error("Error:", (err as Error).message);
    process.exit(1);
  }
}

main();
