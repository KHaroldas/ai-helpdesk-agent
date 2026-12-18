import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Audit log: one JSON line per event, tagged with the ticket ID.
 * It answers "who changed what, when, and why" for every action the agent
 * proposed, executed, or was stopped from doing. Secrets (passwords) are never logged.
 */
export type AuditStatus =
  | "read"
  | "blocked" // stopped by a guardrail
  | "planned" // dry run: would have been executed
  | "denied" // rejected by the human operator
  | "executed"
  | "failed"
  | "asked_for_info"
  | "escalated";

export interface AuditEntry {
  ts: string;
  ticketId: string;
  tool: string;
  status: AuditStatus;
  input?: unknown;
  detail?: string;
}

export class AuditLog {
  readonly entries: AuditEntry[] = [];

  constructor(private filePath: string | null = "audit/audit.jsonl") {
    if (filePath) mkdirSync(dirname(filePath), { recursive: true });
  }

  record(entry: Omit<AuditEntry, "ts">): AuditEntry {
    const full: AuditEntry = { ts: new Date().toISOString(), ...entry };
    this.entries.push(full);
    if (this.filePath) appendFileSync(this.filePath, JSON.stringify(full) + "\n", "utf8");
    return full;
  }
}
