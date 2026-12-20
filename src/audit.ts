import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Audit log: one JSON line per event, tagged with the ticket ID.
 * It answers "who changed what, when, why - and who approved it" for every action the agent
 * planned, executed, skipped or was stopped from doing. Secrets (passwords) are never logged.
 */
export type AuditStatus =
  | "received"
  | "suspicious" // stopped after triage: possible prompt injection
  | "question" // waiting for the requester
  | "escalated" // handed to a human in IT
  | "planned"
  | "blocked" // stopped by a guardrail
  | "approved"
  | "rejected"
  | "executed"
  | "skipped" // already in the wanted state
  | "failed"
  | "ignored" // email not turned into a ticket (external sender, auto-reply...)
  | "replied"; // email sent to the requester

export interface AuditEntry {
  ts: string;
  ticketId: string;
  action: string;
  status: AuditStatus;
  target?: string;
  detail?: string;
  by?: string;
}

export class AuditLog {
  readonly entries: AuditEntry[] = [];

  constructor(private filePath: string | null = "audit/audit.jsonl") {
    if (!filePath) return;
    mkdirSync(dirname(filePath), { recursive: true });
    if (existsSync(filePath)) {
      for (const line of readFileSync(filePath, "utf8").split("\n")) if (line.trim()) this.entries.push(JSON.parse(line));
    }
  }

  record(entry: Omit<AuditEntry, "ts">): AuditEntry {
    const full: AuditEntry = { ts: new Date().toISOString(), ...entry };
    this.entries.push(full);
    if (this.filePath) appendFileSync(this.filePath, JSON.stringify(full) + "\n", "utf8");
    return full;
  }

  forTicket(ticketId: string): AuditEntry[] {
    return this.entries.filter((e) => e.ticketId === ticketId);
  }
}
