// Turn signal management for gemini-agent
// Uses signal files for inter-process communication

import { writeFileSync, readFileSync, unlinkSync, existsSync } from "fs";
import { join } from "path";
import { config } from "./config.ts";

export interface TurnEvent {
  turnId: string;
  lastAgentMessage: string | null;
  timestamp: string;
}

function getSignalFilePath(jobId: string): string {
  return join(config.jobsDir, `${jobId}.turn-complete`);
}

export function writeSignalFile(jobId: string, event: TurnEvent): void {
  try {
    writeFileSync(getSignalFilePath(jobId), JSON.stringify(event), "utf-8");
  } catch {
    // Best effort
  }
}

export function readSignalFile(jobId: string): TurnEvent | null {
  try {
    const content = readFileSync(getSignalFilePath(jobId), "utf-8");
    return JSON.parse(content) as TurnEvent;
  } catch {
    return null;
  }
}

export function clearSignalFile(jobId: string): void {
  try {
    unlinkSync(getSignalFilePath(jobId));
  } catch {
    // File may not exist
  }
}

export function signalFileExists(jobId: string): boolean {
  return existsSync(getSignalFilePath(jobId));
}

export function updateJobTurn(
  jobId: string,
  turnId: string,
  agentMessage: string | null,
  timestamp: string
): void {
  // This is called after turn detection - writes signal file
  const event: TurnEvent = {
    turnId,
    lastAgentMessage: agentMessage ? agentMessage.slice(0, 500) : null,
    timestamp,
  };
  writeSignalFile(jobId, event);
}

export function setJobTurnWorking(jobId: string): void {
  clearSignalFile(jobId);
}
