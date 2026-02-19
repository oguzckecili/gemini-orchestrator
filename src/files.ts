// File loading utilities for context injection into Gemini prompts

import { readFileSync, statSync } from "fs";
import { relative, resolve } from "path";
import { glob } from "glob";
import { existsSync } from "fs";
import { join } from "path";

const MAX_FILE_SIZE = 500 * 1024; // 500KB limit

export interface LoadedFile {
  path: string; // Relative path
  content: string;
}

/**
 * Load files matching glob patterns, with sensible limits.
 */
export async function loadFiles(
  patterns: string[],
  cwd: string = process.cwd()
): Promise<LoadedFile[]> {
  const seen = new Set<string>();
  const results: LoadedFile[] = [];

  const includePatterns = patterns.filter((p) => !p.startsWith("!"));
  const excludePatterns = patterns
    .filter((p) => p.startsWith("!"))
    .map((p) => p.slice(1));

  for (const pattern of includePatterns) {
    const matches = await glob(pattern, {
      cwd,
      absolute: true,
      ignore: excludePatterns,
    });

    for (const absPath of matches) {
      if (seen.has(absPath)) continue;
      seen.add(absPath);

      try {
        const stat = statSync(absPath);
        if (stat.size > MAX_FILE_SIZE) continue;

        const content = readFileSync(absPath, "utf-8");

        // Skip binary files (null bytes)
        if (content.includes("\0")) continue;

        results.push({
          path: relative(cwd, absPath),
          content,
        });
      } catch {
        // Skip unreadable files
      }
    }
  }

  return results;
}

/**
 * Rough token estimate (~4 chars per token).
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Format a prompt with file context appended.
 */
export function formatPromptWithFiles(
  basePrompt: string,
  files: LoadedFile[]
): string {
  if (files.length === 0) return basePrompt;

  const fileContext = files
    .map((f) => {
      const lang = getLanguageFromPath(f.path);
      return `### ${f.path}\n\`\`\`${lang}\n${f.content}\n\`\`\``;
    })
    .join("\n\n");

  return `${basePrompt}\n\n## File Context\n\n${fileContext}`;
}

function getLanguageFromPath(filePath: string): string {
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  const langMap: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    jsx: "javascript",
    py: "python",
    rs: "rust",
    go: "go",
    java: "java",
    cs: "csharp",
    cpp: "cpp",
    c: "c",
    h: "c",
    md: "markdown",
    json: "json",
    yaml: "yaml",
    yml: "yaml",
    sh: "bash",
    bash: "bash",
    zsh: "zsh",
    sql: "sql",
    html: "html",
    css: "css",
    scss: "scss",
  };
  return langMap[ext] ?? ext;
}

/**
 * Load codebase map / architecture doc if available.
 */
export async function loadCodebaseMap(cwd: string): Promise<string | null> {
  const candidates = [
    "docs/CODEBASE_MAP.md",
    "CODEBASE_MAP.md",
    "docs/ARCHITECTURE.md",
    "ARCHITECTURE.md",
    "docs/architecture.md",
  ];

  for (const candidate of candidates) {
    const fullPath = join(cwd, candidate);
    if (existsSync(fullPath)) {
      try {
        return readFileSync(fullPath, "utf-8");
      } catch {
        // skip
      }
    }
  }

  return null;
}
