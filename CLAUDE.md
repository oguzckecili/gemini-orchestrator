# Gemini Orchestrator - Claude Code Plugin

## Overview

Gemini Orchestrator is a CLI tool that delegates coding tasks to **Gemini CLI** agents running in tmux sessions. It enables parallel AI agent execution with bidirectional communication, designed for orchestration by Claude Code.

## Core Stack

- **Runtime**: Bun (TypeScript)
- **Sessions**: tmux (Linux/macOS native; Windows via WSL)
- **AI Backend**: Google Gemini CLI (`gemini` command)
- **Storage**: `~/.gemini-agent/jobs/`

## Key Commands

| Command | Purpose |
|---------|---------|
| `gemini-agent start "<task>"` | Launch new agent in background |
| `gemini-agent jobs --json` | View all jobs with metadata |
| `gemini-agent send <id> "<msg>"` | Redirect running agent |
| `gemini-agent capture <id>` | Get last 50 lines of output |
| `gemini-agent await-turn <id>` | Wait for agent turn completion |
| `gemini-agent watch <id>` | Stream live output |
| `gemini-agent attach <id>` | Get tmux attach command |
| `gemini-agent health` | Check prerequisites |

## Essential Files

| File | Purpose |
|------|---------|
| `src/cli.ts` | CLI entry point and command handling |
| `src/jobs.ts` | Job lifecycle and persistence |
| `src/tmux.ts` | tmux session management (WSL-aware) |
| `src/config.ts` | Configuration and defaults |
| `src/platform.ts` | OS detection and WSL helpers |
| `src/session-parser.ts` | Parse Gemini session data |
| `src/files.ts` | File context injection |
| `src/output-cleaner.ts` | Strip ANSI/UI noise from output |
| `src/watcher.ts` | Turn signal file management |

## How It Works

1. `gemini-agent start "task"` creates a detached tmux session
2. Inside the session, `gemini -m <model>` runs interactively
3. The initial prompt is sent via `tmux send-keys`
4. Output is logged via `script` command to `~/.gemini-agent/jobs/<id>.log`
5. Claude monitors jobs with `capture`, `await-turn`, and `jobs --json`
6. Additional messages are sent via `gemini-agent send <id> "message"`

## Platform Support

- **Linux / macOS**: Works natively with tmux installed
- **Windows**: Requires WSL + tmux inside WSL
  - Install WSL: `wsl --install`
  - Install tmux in WSL: `apt install tmux`
  - Install Gemini CLI in WSL: `npm install -g @google/gemini-cli`

## Orchestration Patterns

### Parallel Investigation
```
Start multiple agents simultaneously for different concerns:
- gemini-agent start "Investigate auth module security"
- gemini-agent start "Review API rate limiting"
- gemini-agent start "Check database query performance"

Then collect results:
- gemini-agent output <id1> --clean
- gemini-agent output <id2> --clean
- gemini-agent output <id3> --clean
```

### Sequential Tasks with Redirection
```
Start an agent, then redirect mid-task:
- gemini-agent start "Refactor the payment service"
- [check progress]
- gemini-agent send <id> "Also update the unit tests"
- gemini-agent await-turn <id>
```

### Turn-Based Conversation
```
gemini-agent start "Analyze this codebase architecture" -f "src/**/*.ts"
gemini-agent await-turn <id>          # Wait for analysis
gemini-agent send <id> "Now suggest improvements for the auth layer"
gemini-agent await-turn <id>          # Wait for suggestions
```

## Models

Default: `gemini-2.5-pro`

Switch model:
- `gemini-agent start "task" -m gemini-2.5-flash`  (faster)
- `gemini-agent start "task" -m gemini-2.0-flash`  (stable)

## Job Data Format

Jobs are stored as JSON in `~/.gemini-agent/jobs/<id>.json`:
```json
{
  "id": "a1b2c3d4",
  "status": "running",
  "prompt": "...",
  "model": "gemini-2.5-pro",
  "thinkingLevel": "medium",
  "tmuxSession": "gemini-agent-a1b2c3d4",
  "createdAt": "...",
  "startedAt": "..."
}
```
