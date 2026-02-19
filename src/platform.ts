// Platform detection and cross-platform utilities

import { execSync } from "child_process";
import { join } from "path";
import { homedir } from "os";

export type Platform = "windows" | "wsl" | "linux" | "macos";

let _cachedPlatform: Platform | null = null;

/**
 * Detect the current platform, including WSL detection.
 */
export function detectPlatform(): Platform {
  if (_cachedPlatform) return _cachedPlatform;

  const p = process.platform;

  if (p === "darwin") {
    _cachedPlatform = "macos";
    return _cachedPlatform;
  }

  if (p === "win32") {
    _cachedPlatform = "windows";
    return _cachedPlatform;
  }

  // Linux - check if we're inside WSL
  try {
    const release = execSync("uname -r", { encoding: "utf-8", stdio: "pipe" })
      .trim()
      .toLowerCase();
    if (release.includes("microsoft") || release.includes("wsl")) {
      _cachedPlatform = "wsl";
      return _cachedPlatform;
    }
  } catch {
    // ignore
  }

  _cachedPlatform = "linux";
  return _cachedPlatform;
}

export function isWindows(): boolean {
  return detectPlatform() === "windows";
}

export function isWSL(): boolean {
  return detectPlatform() === "wsl";
}

export function isUnixLike(): boolean {
  const p = detectPlatform();
  return p === "linux" || p === "macos" || p === "wsl";
}

/**
 * Convert a Windows path to a WSL path (e.g. C:\foo → /mnt/c/foo).
 * No-op on non-Windows platforms.
 */
export function toWslPath(windowsPath: string): string {
  if (!isWindows()) return windowsPath;

  // C:\Users\foo → /mnt/c/Users/foo
  return windowsPath
    .replace(/^([A-Za-z]):\\/, (_, drive) => `/mnt/${drive.toLowerCase()}/`)
    .replace(/\\/g, "/");
}

/**
 * On Windows: prefix a shell command with `wsl --` so it runs in WSL.
 * On WSL / Linux / macOS: return unchanged.
 */
export function wrapForPlatform(cmd: string): string {
  if (isWindows()) {
    return `wsl -- bash -c ${JSON.stringify(cmd)}`;
  }
  return cmd;
}

/**
 * Execute a command, routing through WSL on Windows.
 */
export function execCross(
  cmd: string,
  opts: { stdio?: "pipe" | "inherit"; encoding?: string; cwd?: string } = {}
): string {
  const finalCmd = isWindows() ? `wsl -- bash -c ${JSON.stringify(cmd)}` : cmd;
  return execSync(finalCmd, {
    stdio: opts.stdio ?? "pipe",
    encoding: (opts.encoding ?? "utf-8") as BufferEncoding,
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
  }) as unknown as string;
}

/**
 * Get the platform-appropriate home directory.
 * On Windows, returns the WSL home path via `wsl ~ echo` if possible.
 */
export function getUnixHome(): string {
  if (isWindows()) {
    try {
      return execSync("wsl -- bash -c 'echo $HOME'", {
        encoding: "utf-8",
        stdio: "pipe",
      }).trim();
    } catch {
      // Fall back to translating Windows home
      return toWslPath(homedir());
    }
  }
  return homedir();
}

/**
 * Get jobs directory, ensuring it's accessible on the current platform.
 * On Windows: returns a WSL-compatible path.
 */
export function getJobsDirForPlatform(dir: string): string {
  if (isWindows()) {
    return toWslPath(dir);
  }
  return dir;
}

/**
 * Check if WSL is available on Windows.
 */
export function isWslAvailable(): boolean {
  if (!isWindows()) return false;
  try {
    execSync("wsl -- bash -c 'echo ok'", { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}
