# Gemini Orchestrator

Delegate coding tasks to **Google Gemini CLI** agents running in tmux sessions. Designed for Claude Code orchestration with bidirectional communication and parallel agent execution.

## What It Does

- **Parallel execution**: Spawn multiple Gemini agents simultaneously for different tasks
- **Live monitoring**: Watch agent progress in real-time via tmux sessions
- **Mid-task redirection**: Send follow-up messages to redirect agents without restarting
- **Result capture**: Retrieve agent output programmatically after completion
- **Cross-platform**: Works on Linux, macOS, and Windows (via WSL)

## Requirements

- [Bun](https://bun.sh) runtime
- [tmux](https://github.com/tmux/tmux) terminal multiplexer
- [Gemini CLI](https://github.com/google-gemini/gemini-cli) (`npm install -g @google/gemini-cli`)
- **Windows only**: [WSL](https://learn.microsoft.com/en-us/windows/wsl/install) with tmux installed

## Installation

```bash
# Clone the repo
git clone <repo-url> gemini_orchestrator
cd gemini_orchestrator

# Install dependencies
bun install

# Build
bun run build

# Add to PATH (Linux/macOS)
ln -s $(pwd)/dist/cli.js /usr/local/bin/gemini-agent

# Or run directly with bun
bun run src/cli.ts start "your task here"
```

### Windows Setup

```powershell
# 1. Install WSL
wsl --install

# 2. Inside WSL:
apt install tmux
npm install -g @google/gemini-cli

# 3. Authenticate Gemini CLI
gemini  # Follow OAuth prompts
```

## Quick Start

```bash
# Check prerequisites
gemini-agent health

# Start an agent
gemini-agent start "Review this codebase for security issues" -f "src/**/*.ts"
# Output: Job started: a1b2c3d4

# Check progress
gemini-agent capture a1b2c3d4

# Send follow-up
gemini-agent send a1b2c3d4 "Focus on SQL injection vulnerabilities"

# Wait for turn to complete
gemini-agent await-turn a1b2c3d4

# Get full output
gemini-agent output a1b2c3d4 --clean
```

## Commands

| Command | Description |
|---------|-------------|
| `start "<prompt>"` | Start agent in background tmux session |
| `status <id>` | Check job status |
| `await-turn <id>` | Wait for agent to finish current turn |
| `send <id> "<msg>"` | Send message to running agent |
| `capture <id> [lines]` | Capture recent output (default: 50 lines) |
| `output <id>` | Get full session output |
| `attach <id>` | Print tmux attach command |
| `watch <id>` | Stream live output updates |
| `jobs [--json]` | List all jobs |
| `sessions` | List active tmux sessions |
| `kill <id>` | Kill a running job |
| `clean` | Remove old completed jobs |
| `health` | Check all prerequisites |

## Options

```
-t, --thinking <level>    Thinking level: none, low, medium, high (default: medium)
-m, --model <model>       Gemini model (default: gemini-2.5-pro)
-w, --wait                Wait for completion
-f, --file <glob>         Include file context (repeatable)
-d, --dir <path>          Working directory
--map                     Include CODEBASE_MAP.md / ARCHITECTURE.md
--dry-run                 Show prompt without executing
--strip-ansi / --clean    Remove TUI noise from output
--json                    JSON output (jobs command)
```

## Models

| Model | Use Case |
|-------|----------|
| `gemini-2.5-pro` (default) | Best capability, 1M context |
| `gemini-2.5-flash` | Faster responses, lower cost |
| `gemini-2.0-flash` | Stable, reliable |

## Parallel Agents Example

```bash
# Launch 3 agents simultaneously
ID1=$(gemini-agent start "Investigate auth security" | grep "Job started" | awk '{print $3}')
ID2=$(gemini-agent start "Review database queries for N+1 problems" | grep "Job started" | awk '{print $3}')
ID3=$(gemini-agent start "Check API rate limiting implementation" | grep "Job started" | awk '{print $3}')

# Wait for all to complete, then collect results
gemini-agent await-turn $ID1 && gemini-agent output $ID1 --clean
gemini-agent await-turn $ID2 && gemini-agent output $ID2 --clean
gemini-agent await-turn $ID3 && gemini-agent output $ID3 --clean
```

## How It Works

1. A detached tmux session is created for each agent
2. `gemini -m <model>` runs interactively inside the session
3. Terminal output is captured via the `script` command to a log file
4. Prompts and messages are delivered via `tmux send-keys`
5. Job metadata is persisted to `~/.gemini-agent/jobs/<id>.json`
6. Completion is detected when the session ends or the marker appears

## Adapted From

This project is adapted from [codex-orchestrator](https://github.com/kingbootoshi/codex-orchestrator) by kingbootoshi, replacing OpenAI Codex with Google Gemini CLI and adding Windows/WSL support.
