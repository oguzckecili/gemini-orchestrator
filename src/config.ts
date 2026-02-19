// Configuration for gemini-agent

import { homedir } from "os";
import { join } from "path";
import { isWindows, toWslPath } from "./platform.ts";

export const GEMINI_MODELS = [
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
  "gemini-2.0-pro",
] as const;

export type GeminiModel = (typeof GEMINI_MODELS)[number] | string;

// Thinking levels map to Gemini's thinking budget
export const THINKING_LEVELS = ["none", "low", "medium", "high"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

// Thinking budget tokens for Gemini 2.5+ models
export const THINKING_BUDGET_MAP: Record<ThinkingLevel, number> = {
  none: 0,
  low: 512,
  medium: 4096,
  high: 16384,
};

export const config = {
  // Default Gemini model (change to gemini-3.1-pro etc. when available)
  model: "gemini-2.5-pro" as GeminiModel,

  // Thinking levels (replaces reasoning effort)
  thinkingLevels: THINKING_LEVELS,
  defaultThinkingLevel: "medium" as ThinkingLevel,

  // Storage directory (WSL-safe on Windows)
  jobsDir: isWindows()
    ? toWslPath(join(homedir(), ".gemini-agent", "jobs"))
    : join(homedir(), ".gemini-agent", "jobs"),

  // Tmux session prefix
  tmuxPrefix: "gemini-agent",

  // Inactivity timeout (minutes)
  defaultTimeout: 60,

  // Max jobs to display
  jobsListLimit: 20,

  // Gemini home directory (WSL-safe on Windows)
  geminiHome: process.env.GEMINI_HOME ||
    (isWindows()
      ? toWslPath(join(homedir(), ".gemini"))
      : join(homedir(), ".gemini")),
} as const;
