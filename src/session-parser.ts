// Session parser for Gemini CLI sessions
// Gemini stores session data in ~/.gemini/ directory

import { existsSync, readdirSync, readFileSync } from "fs";
import type { Dirent } from "fs";
import { extname, join } from "path";
import { config } from "./config.ts";

export type SessionTokens = {
  input: number;
  output: number;
  context_window: number;
  context_used_pct: number;
};

export type ParsedSessionData = {
  tokens: SessionTokens | null;
  files_modified: string[] | null;
  summary: string | null;
};

const SESSION_EXTENSIONS = new Set<string>([".jsonl", ".json"]);

function getGeminiHome(): string {
  return config.geminiHome;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

function parseJsonLine(line: string): unknown | null {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

function extractTextFromContent(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];

  for (const part of content) {
    if (!isRecord(part)) continue;
    const type = part.type;
    if (type !== "text" && type !== "output_text" && type !== "input_text") continue;
    if (typeof part.text === "string") parts.push(part.text);
  }

  return parts.length > 0 ? parts.join("") : null;
}

function extractFilesFromOutput(text: string): string[] {
  const files: string[] = [];
  // Common patterns Gemini CLI uses when modifying files
  const patterns = [
    /(?:Created?|Updated?|Modified?|Wrote?) file:?\s+([^\n]+)/gi,
    /(?:Writing|Editing|Creating)\s+`([^`]+)`/gi,
    /\+\+\+\s+([^\n\t]+)/g, // unified diff format
  ];

  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const file = match[1].trim();
      if (file && !files.includes(file)) {
        files.push(file);
      }
    }
  }

  return files;
}

function parseGeminiJsonl(content: string): ParsedSessionData {
  const filesModified = new Set<string>();
  let tokens: SessionTokens | null = null;
  let summary: string | null = null;
  let inputTokens = 0;
  let outputTokens = 0;
  let contextWindow = 0;

  for (const line of content.split("\n")) {
    if (!line.trim()) continue;
    const record = parseJsonLine(line);
    if (!isRecord(record)) continue;

    // Handle Gemini's stream-json format
    const type = record.type as string | undefined;

    if (type === "usageMetadata" || type === "usage") {
      const usage = isRecord(record.usageMetadata) ? record.usageMetadata : record;
      const inp = toNumber(usage.promptTokenCount ?? usage.input_tokens);
      const out = toNumber(usage.candidatesTokenCount ?? usage.output_tokens);
      const ctx = toNumber(usage.totalTokenCount ?? usage.context_window);
      if (inp !== null) inputTokens = inp;
      if (out !== null) outputTokens = out;
      if (ctx !== null) contextWindow = ctx;
    }

    // Extract model responses as summary
    if (type === "content" || type === "message") {
      const role = record.role as string | undefined;
      if (role === "model" || role === "assistant") {
        const text = extractTextFromContent(record.parts ?? record.content);
        if (text) {
          summary = text;
          // Extract any file modifications mentioned in the response
          for (const f of extractFilesFromOutput(text)) {
            filesModified.add(f);
          }
        }
      }
    }

    // Tool use outputs (file writes)
    if (type === "functionResponse" || type === "tool_result") {
      const name = record.name as string | undefined;
      if (name === "write_file" || name === "edit_file" || name === "create_file") {
        const args = isRecord(record.args ?? record.input) ? (record.args ?? record.input) as Record<string, unknown> : null;
        if (args) {
          const filePath = args.path ?? args.file_path ?? args.filename;
          if (typeof filePath === "string") filesModified.add(filePath);
        }
      }
    }
  }

  if (inputTokens > 0 || outputTokens > 0) {
    const total = contextWindow || (inputTokens + outputTokens);
    tokens = {
      input: inputTokens,
      output: outputTokens,
      context_window: total,
      context_used_pct: total > 0 ? Math.round((inputTokens / total) * 10000) / 100 : 0,
    };
  }

  return {
    tokens,
    files_modified: Array.from(filesModified),
    summary,
  };
}

function parseGeminiJson(content: string): ParsedSessionData | null {
  const parsed = parseJsonLine(content);
  if (!isRecord(parsed)) return null;

  let summary: string | null = null;

  // Handle array of messages format
  const messages = parsed.messages ?? parsed.history ?? parsed.items;
  if (Array.isArray(messages)) {
    for (const msg of messages) {
      if (!isRecord(msg)) continue;
      const role = msg.role as string | undefined;
      if (role === "model" || role === "assistant") {
        const text = extractTextFromContent(msg.parts ?? msg.content);
        if (text) summary = text;
      }
    }
  }

  return { tokens: null, files_modified: [], summary };
}

function stripAnsiCodes(text: string): string {
  return text
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "")
    .replace(/\[[\d;]*m/g, "");
}

/**
 * Extract session ID from gemini CLI log output.
 * Gemini CLI may print a session/conversation ID at startup.
 */
export function extractSessionId(logContent: string): string | null {
  const clean = stripAnsiCodes(logContent);

  const patterns = [
    /session[_\s]?id[:\s"=]+([0-9a-f-]{8,})/i,
    /conversation[_\s]?id[:\s"=]+([0-9a-f-]{8,})/i,
    /chat[_\s]?id[:\s"=]+([0-9a-f-]{8,})/i,
    /"id":\s*"([0-9a-f-]{8,})"/i,
  ];

  for (const pattern of patterns) {
    const match = clean.match(pattern);
    if (match?.[1]) return match[1];
  }

  return null;
}

/**
 * Find a Gemini session file matching the given session ID.
 */
export function findSessionFile(sessionId: string): string | null {
  if (!sessionId.trim()) return null;
  const geminiHome = getGeminiHome();
  if (!existsSync(geminiHome)) return null;

  // Check known Gemini session directories
  const searchDirs = [
    join(geminiHome, "sessions"),
    join(geminiHome, "chats"),
    join(geminiHome, "history"),
    geminiHome,
  ];

  for (const dir of searchDirs) {
    if (!existsSync(dir)) continue;
    const found = searchDirectory(dir, sessionId);
    if (found) return found;
  }

  return null;
}

function searchDirectory(dir: string, sessionId: string): string | null {
  const stack: string[] = [dir];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;

    let entries: Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = extname(entry.name);
      if (!SESSION_EXTENSIONS.has(ext)) continue;
      if (fullPath.includes(sessionId) || entry.name.includes(sessionId)) {
        return fullPath;
      }
    }
  }

  return null;
}

/**
 * Parse a Gemini session file (JSONL or JSON format).
 */
export function parseSessionFile(sessionFilePath: string): ParsedSessionData | null {
  let content: string;
  try {
    content = readFileSync(sessionFilePath, "utf-8");
  } catch {
    return null;
  }

  if (sessionFilePath.endsWith(".jsonl")) {
    return parseGeminiJsonl(content);
  }

  return parseGeminiJson(content);
}
