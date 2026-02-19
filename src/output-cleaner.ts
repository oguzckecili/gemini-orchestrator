// Terminal output cleaner for Gemini CLI sessions

/**
 * Strip ANSI escape sequences and control codes.
 */
export function stripAnsiCodes(text: string): string {
  return text
    // OSC sequences
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    // CSI sequences
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "")
    // DCS sequences
    .replace(/\x1b[PX^_][^\x1b]*\x1b\\/g, "")
    // Other escape sequences
    .replace(/\x1b[^[\]PX^_]/g, "")
    // Remaining brackets with digits
    .replace(/\[[\d;]*m/g, "")
    // Unicode replacement character
    .replace(/\uFFFD/g, "");
}

/** Patterns indicating Gemini CLI UI chrome (not content) */
const GEMINI_UI_PATTERNS: RegExp[] = [
  /^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s/, // Spinner characters
  /^\s*Thinking\.\.\./i,
  /^\s*Generating\.\.\./i,
  /^\s*Loading\.\.\./i,
  /^\s*Processing\.\.\./i,
  /Gemini\s+\d+\.\d+/i, // Version headers like "Gemini 2.5 Pro"
  /^Tips for getting started:/i,
  /^Type your message/i,
  /^Press Enter to send/i,
  /^\s*>\s*$/, // Bare prompt
  /^\s*❯\s*$/, // Fancy prompt
  /context(?:\s+window)?\s+\d+%/i, // Context usage indicator
  /^\s*✓\s*$/, // Lone checkmark
];

/** Noise patterns to filter */
const NOISE_PATTERNS: RegExp[] = [
  /^[\s\-─═━]+$/, // Pure separator lines
  /^\s*\{[^}]{0,20}\}\s*$/, // Short JSON fragments
  /\.\.\.\s*$/, // Lines ending in ellipsis only
];

/**
 * Clean Gemini CLI terminal output for programmatic consumption.
 */
export function cleanTerminalOutput(raw: string): string {
  // 1. Strip ANSI codes
  let text = stripAnsiCodes(raw);

  // 2. Truncate at session complete marker
  const completeMarker = "[gemini-agent: Session complete";
  const markerIdx = text.indexOf(completeMarker);
  if (markerIdx !== -1) {
    text = text.slice(0, markerIdx);
  }

  // 3. Process lines
  const lines = text.split("\n");
  const cleaned: string[] = [];
  let prevLine = "";

  for (let line of lines) {
    // Strip trailing whitespace
    line = line.trimEnd();

    // Skip Gemini UI chrome
    if (GEMINI_UI_PATTERNS.some((p) => p.test(line))) continue;

    // Skip noise patterns
    if (NOISE_PATTERNS.some((p) => p.test(line))) continue;

    // Deduplicate consecutive identical lines
    if (line === prevLine && line.trim() !== "") continue;

    cleaned.push(line);
    prevLine = line;
  }

  // 4. Remove leading/trailing blank lines
  while (cleaned.length > 0 && cleaned[0].trim() === "") cleaned.shift();
  while (cleaned.length > 0 && cleaned[cleaned.length - 1].trim() === "") cleaned.pop();

  return cleaned.join("\n");
}

/**
 * Extract the last meaningful response from Gemini output.
 * Useful for getting the final agent message.
 */
export function extractLastResponse(output: string): string | null {
  const cleaned = cleanTerminalOutput(output);
  if (!cleaned) return null;

  // Find the last substantial block of text (after a prompt line)
  const lines = cleaned.split("\n");
  let responseStart = 0;

  // Look for the last occurrence of a prompt indicator
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (trimmed === ">" || trimmed === "❯" || trimmed.endsWith("> ")) {
      responseStart = i + 1;
      break;
    }
  }

  const responsePart = lines.slice(responseStart).join("\n").trim();
  return responsePart || cleaned;
}
