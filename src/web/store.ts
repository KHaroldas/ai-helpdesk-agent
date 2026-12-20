import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import type { ExecutedTicket, PlannedTicket } from "../pipeline/pipeline.js";
import type { Requester } from "../resolve/resolver.js";

export type TicketState =
  | "planning"
  | "awaiting_approval"
  | "needs_info"
  | "escalated"
  | "executing"
  | "completed"
  | "partially_completed"
  | "failed"
  | "rejected"
  | "error";

export interface TicketRecord {
  id: string;
  source: "web" | "email";
  text: string;
  requester: Requester | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  state: TicketState;
  planned?: PlannedTicket;
  /** Execution result WITHOUT temporary passwords. */
  execution?: Omit<ExecutedTicket, "operatorNotes">;
  error?: string;
  /** Email intake (Phase 5): message and conversation the ticket came from. */
  email?: { messageId: string; conversationId: string; subject: string };
}

/**
 * Tickets for the dashboard, saved to a JSON file so they survive a restart.
 * Temporary passwords are kept ONLY in memory (`operatorNotes`), shown to the operator,
 * and never written to disk.
 */
export class TicketStore {
  private tickets = new Map<string, TicketRecord>();
  private operatorNotes = new Map<string, string[]>();

  constructor(private filePath: string | null = "data/tickets.json") {
    if (!filePath || !existsSync(filePath)) return;
    for (const t of JSON.parse(readFileSync(filePath, "utf8")) as TicketRecord[]) {
      // Work that was running when the server stopped did not finish: say so instead of hiding it.
      if (t.state === "planning" || t.state === "executing") {
        t.state = "error";
        t.error = "Interrupted by a server restart - check the audit log before retrying.";
      }
      this.tickets.set(t.id, t);
    }
  }

  list(): TicketRecord[] {
    return [...this.tickets.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id: string): TicketRecord | undefined {
    return this.tickets.get(id);
  }

  save(t: TicketRecord): TicketRecord {
    t.updatedAt = new Date().toISOString();
    this.tickets.set(t.id, t);
    this.persist();
    return t;
  }

  setNotes(id: string, notes: string[]) {
    if (notes.length) this.operatorNotes.set(id, notes);
  }
  notes(id: string): string[] {
    return this.operatorNotes.get(id) ?? [];
  }
  dismissNotes(id: string) {
    this.operatorNotes.delete(id);
  }

  private persist() {
    if (!this.filePath) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.list(), null, 2), "utf8");
    renameSync(tmp, this.filePath); // atomic replace: a crash never leaves a half-written file
  }
}
