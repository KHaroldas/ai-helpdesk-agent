import type { ApprovalDecision } from "../pipeline/approval.js";
import { newTicketId, type ExecutedTicket, type PlannedTicket } from "../pipeline/pipeline.js";
import type { Requester } from "../resolve/resolver.js";
import type { TicketRecord, TicketStore } from "./store.js";

export type TicketEvent = "planned" | "executed";

export interface TicketServiceDeps {
  store: TicketStore;
  /** Steps 1-3 (read-only). */
  plan(input: { id: string; text: string; requester: Requester | null }): Promise<PlannedTicket>;
  /** Steps 4-5 with the operator's decision already made. */
  execute(ticket: PlannedTicket, decision: ApprovalDecision): Promise<ExecutedTicket>;
  /** Called after planning and after execution, e.g. to email the requester. Errors are logged, never fatal. */
  notify?(ticket: TicketRecord, event: TicketEvent): Promise<void>;
}

/**
 * The ticket lifecycle, shared by every intake channel (dashboard, email):
 *   create -> planning -> awaiting_approval | needs_info | escalated
 *   needs_info + follow-up -> planning again (same ticket, with the new information)
 *   awaiting_approval + decision -> executing -> completed | partially_completed | failed  (or rejected)
 */
export class TicketService {
  constructor(private deps: TicketServiceDeps) {}

  get store() {
    return this.deps.store;
  }

  /** Creates a ticket and starts planning. `done` resolves when planning (and notification) finished. */
  create(input: Pick<TicketRecord, "source" | "text" | "requester" | "createdBy" | "email">): { record: TicketRecord; done: Promise<void> } {
    const now = new Date().toISOString();
    const record = this.deps.store.save({ ...input, id: newTicketId(), createdAt: now, updatedAt: now, state: "planning" });
    return { record, done: this.runPlanning(record) };
  }

  /** The requester answered a question: plan again with the original text plus the answer. */
  followUp(id: string, answer: string, email?: TicketRecord["email"]): Promise<void> | null {
    const t = this.deps.store.get(id);
    if (!t || t.state !== "needs_info") return null;
    const updated = this.deps.store.save({
      ...t,
      text: `${t.text}\n\n--- Follow-up from requester ---\n${answer}`,
      email: email ?? t.email,
      state: "planning",
      planned: undefined,
    });
    return this.runPlanning(updated);
  }

  /** One decision per plan. Returns false if the ticket is not waiting for approval (e.g. a double click). */
  decide(id: string, decision: ApprovalDecision): { ok: true; done: Promise<void> } | { ok: false; reason: "not_found" | "not_awaiting_approval" } {
    const t = this.deps.store.get(id);
    if (!t) return { ok: false, reason: "not_found" };
    if (t.state !== "awaiting_approval" || !t.planned) return { ok: false, reason: "not_awaiting_approval" };
    // Change the state before running: a second click or a second operator cannot run the plan twice.
    this.deps.store.save({ ...t, state: decision.approved ? "executing" : "rejected" });

    const done = this.deps
      .execute(t.planned, decision)
      .then(({ operatorNotes, ...execution }) => {
        this.deps.store.setNotes(t.id, operatorNotes);
        return this.deps.store.save({ ...this.deps.store.get(t.id)!, execution, state: execution.status });
      })
      .catch((e) => this.deps.store.save({ ...this.deps.store.get(t.id)!, state: "error", error: errorText(e) }))
      .then((saved) => this.notify(saved, "executed"));
    return { ok: true, done };
  }

  private runPlanning(record: TicketRecord): Promise<void> {
    return this.deps
      .plan({ id: record.id, text: record.text, requester: record.requester })
      .then((planned) => this.deps.store.save({ ...this.deps.store.get(record.id)!, planned, state: planned.status }))
      .catch((e) => this.deps.store.save({ ...this.deps.store.get(record.id)!, state: "error", error: errorText(e) }))
      .then((saved) => this.notify(saved, "planned"));
  }

  private async notify(t: TicketRecord, event: TicketEvent) {
    if (!this.deps.notify) return;
    try {
      await this.deps.notify(t, event);
    } catch (e) {
      console.error(`Notification for ${t.id} failed:`, errorText(e));
    }
  }
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
