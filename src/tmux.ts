// tmux helper functions for gemini-agent
// Supports Linux, macOS, and Windows (via WSL)

import { execSync, spawnSync } from "child_process";
import { writeFileSync } from "fs";
import { config } from "./config.ts";
import { isWindows, toWslPath, isWslAvailable } from "./platform.ts";

export interface TmuxSession {
  name: string;
  attached: boolean;
  windows: number;
  created: string;
}

// ---------------------------------------------------------------------------
// Internal helpers: route shell commands through WSL on Windows
// ---------------------------------------------------------------------------

function run(cmd: string, opts: { cwd?: string } = {}): string {
  const finalCmd = isWindows() ? `wsl -- bash -c ${JSON.stringify(cmd)}` : cmd;
  return execSync(finalCmd, {
    encoding: "utf-8",
    stdio: "pipe",
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
  }) as unknown as string;
}

function tryRun(cmd: string): boolean {
  try {
    run(cmd);
    return true;
  } catch {
    return false;
  }
}

function sleep(seconds: number): void {
  if (isWindows()) {
    // On Windows, use WSL sleep
    try {
      execSync(`wsl -- sleep ${seconds}`, { stdio: "pipe" });
    } catch {
      // fallback
      spawnSync("timeout", [String(Math.ceil(seconds))]);
    }
  } else {
    spawnSync("sleep", [String(seconds)]);
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Get tmux session name for a job
 */
export function getSessionName(jobId: string): string {
  return `${config.tmuxPrefix}-${jobId}`;
}

/**
 * Check if tmux is available (native on Unix, via WSL on Windows)
 */
export function isTmuxAvailable(): boolean {
  if (isWindows()) {
    if (!isWslAvailable()) return false;
    return tryRun("tmux -V");
  }
  return tryRun("which tmux");
}

/**
 * Check if the Gemini CLI is available
 */
export function isGeminiAvailable(): boolean {
  if (isWindows()) {
    if (!isWslAvailable()) return false;
    return tryRun("which gemini || gemini --version");
  }
  return tryRun("which gemini || gemini --version");
}

/**
 * Check if a tmux session exists
 */
export function sessionExists(sessionName: string): boolean {
  return tryRun(`tmux has-session -t "${sessionName}" 2>/dev/null`);
}

/**
 * Create a new tmux session running gemini in interactive mode
 */
export function createSession(options: {
  jobId: string;
  prompt: string;
  model: string;
  thinkingLevel: string;
  cwd: string;
}): { sessionName: string; success: boolean; error?: string } {
  const sessionName = getSessionName(options.jobId);
  const logFile = `${config.jobsDir}/${options.jobId}.log`;
  const promptFile = `${config.jobsDir}/${options.jobId}.prompt`;

  // Write prompt to file (use WSL path on Windows)
  const localPromptFile = isWindows()
    ? promptFile // already WSL-converted in config
    : promptFile;

  try {
    if (isWindows()) {
      // Write through WSL to ensure correct path
      const escaped = options.prompt.replace(/'/g, "'\\''");
      run(`mkdir -p "$(dirname '${promptFile}')" && printf '%s' '${escaped}' > '${promptFile}'`);
    } else {
      writeFileSync(promptFile, options.prompt, "utf-8");
    }
  } catch (err) {
    return { sessionName, success: false, error: `Failed to write prompt file: ${(err as Error).message}` };
  }

  // Resolve working dir for WSL
  const cwd = isWindows() ? toWslPath(options.cwd) : options.cwd;

  try {
    // Build the gemini command
    // -m selects the model
    const geminiCmd = `gemini -m "${options.model}"`;

    // Use `script` to capture all terminal output to a log file
    // Keep session alive after gemini exits for output inspection
    const shellCmd =
      `script -q "${logFile}" ${geminiCmd}; ` +
      `printf '\\n\\n[gemini-agent: Session complete. Press Enter to close.]\\n'; read`;

    // Create detached tmux session
    run(
      `tmux new-session -d -s "${sessionName}" -c "${cwd}" '${shellCmd}'`,
      { cwd: isWindows() ? undefined : options.cwd }
    );

    // Wait for gemini to initialise
    sleep(1.5);

    // Send the initial prompt
    const escapedPrompt = options.prompt.replace(/'/g, "'\\''");

    if (options.prompt.length < 5000) {
      run(`tmux send-keys -t "${sessionName}" '${escapedPrompt}'`);
      sleep(0.3);
      run(`tmux send-keys -t "${sessionName}" Enter`);
    } else {
      // Long prompt: use tmux load-buffer
      run(`tmux load-buffer "${promptFile}"`);
      run(`tmux paste-buffer -t "${sessionName}"`);
      sleep(0.3);
      run(`tmux send-keys -t "${sessionName}" Enter`);
    }

    return { sessionName, success: true };
  } catch (err) {
    return { sessionName, success: false, error: (err as Error).message };
  }
}

/**
 * Send a message to a running gemini session
 */
export function sendMessage(sessionName: string, message: string): boolean {
  if (!sessionExists(sessionName)) return false;

  try {
    const escapedMsg = message.replace(/'/g, "'\\''");
    run(`tmux send-keys -t "${sessionName}" '${escapedMsg}'`);
    sleep(0.3);
    run(`tmux send-keys -t "${sessionName}" Enter`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Send a control key to a session (e.g. C-c for Ctrl+C)
 */
export function sendControl(sessionName: string, key: string): boolean {
  if (!sessionExists(sessionName)) return false;
  return tryRun(`tmux send-keys -t "${sessionName}" ${key}`);
}

/**
 * Capture the current pane content
 */
export function capturePane(
  sessionName: string,
  options: { lines?: number; start?: number } = {}
): string | null {
  if (!sessionExists(sessionName)) return null;

  try {
    let cmd = `tmux capture-pane -t "${sessionName}" -p`;
    if (options.start !== undefined) cmd += ` -S ${options.start}`;

    const output = run(cmd);

    if (options.lines) {
      const allLines = output.split("\n");
      return allLines.slice(-options.lines).join("\n");
    }

    return output;
  } catch {
    return null;
  }
}

/**
 * Get the full scrollback buffer (up to 50MB)
 */
export function captureFullHistory(sessionName: string): string | null {
  if (!sessionExists(sessionName)) return null;

  try {
    const finalCmd = isWindows()
      ? `wsl -- bash -c ${JSON.stringify(`tmux capture-pane -t "${sessionName}" -p -S -`)}`
      : `tmux capture-pane -t "${sessionName}" -p -S -`;

    return execSync(finalCmd, {
      encoding: "utf-8",
      maxBuffer: 50 * 1024 * 1024,
      stdio: "pipe",
    }) as unknown as string;
  } catch {
    return null;
  }
}

/**
 * Kill a tmux session
 */
export function killSession(sessionName: string): boolean {
  if (!sessionExists(sessionName)) return false;
  return tryRun(`tmux kill-session -t "${sessionName}"`);
}

/**
 * List all gemini-agent tmux sessions
 */
export function listSessions(): TmuxSession[] {
  try {
    const output = run(
      `tmux list-sessions -F "#{session_name}|#{session_attached}|#{session_windows}|#{session_created}" 2>/dev/null`
    );

    return output
      .trim()
      .split("\n")
      .filter((line) => line.startsWith(config.tmuxPrefix))
      .map((line) => {
        const [name, attached, windows, created] = line.split("|");
        return {
          name,
          attached: attached === "1",
          windows: parseInt(windows, 10),
          created: new Date(parseInt(created, 10) * 1000).toISOString(),
        };
      });
  } catch {
    return [];
  }
}

/**
 * Get the command to attach to a session (for display to user)
 */
export function getAttachCommand(sessionName: string): string {
  if (isWindows()) {
    return `wsl -- tmux attach -t "${sessionName}"`;
  }
  return `tmux attach -t "${sessionName}"`;
}

/**
 * Check if the session's gemini process is still active
 */
export function isSessionActive(sessionName: string): boolean {
  if (!sessionExists(sessionName)) return false;

  try {
    const pid = run(
      `tmux list-panes -t "${sessionName}" -F "#{pane_pid}"`
    ).trim();

    if (!pid || pid === "0") return false;

    // On Windows/WSL, check via WSL process list
    if (isWindows()) {
      return tryRun(`kill -0 ${pid} 2>/dev/null`);
    }

    process.kill(parseInt(pid, 10), 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Detect turn completion by monitoring output stability.
 * Returns the last response text once the output stops changing.
 */
export function detectTurnComplete(
  sessionName: string,
  stableMs: number = 2500
): Promise<string | null> {
  return new Promise((resolve) => {
    let lastContent = "";
    let stableStart: number | null = null;

    const intervalId = setInterval(() => {
      const output = capturePane(sessionName, { lines: 30 });
      if (output === null) {
        clearInterval(intervalId);
        resolve(null);
        return;
      }

      if (output === lastContent) {
        if (stableStart === null) {
          stableStart = Date.now();
        } else if (Date.now() - stableStart >= stableMs) {
          // Output stable → turn complete
          clearInterval(intervalId);
          const lines = output.split("\n").filter((l) => l.trim());
          resolve(lines[lines.length - 1] || "");
        }
      } else {
        lastContent = output;
        stableStart = null;
      }
    }, 300);

    // Timeout after 30 minutes
    setTimeout(() => {
      clearInterval(intervalId);
      resolve(null);
    }, 30 * 60 * 1000);
  });
}

/**
 * Watch a session's output programmatically (for streaming)
 */
export function watchSession(
  sessionName: string,
  callback: (content: string) => void,
  intervalMs: number = 1000
): { stop: () => void } {
  let lastContent = "";
  let running = true;

  const intervalId = setInterval(() => {
    if (!running) return;

    const content = capturePane(sessionName, { lines: 100 });
    if (content && content !== lastContent) {
      const newContent = content.replace(lastContent, "").trim();
      if (newContent) callback(newContent);
      lastContent = content;
    }

    if (!sessionExists(sessionName)) {
      running = false;
      clearInterval(intervalId);
    }
  }, intervalMs);

  return {
    stop: () => {
      running = false;
      clearInterval(intervalId);
    },
  };
}
