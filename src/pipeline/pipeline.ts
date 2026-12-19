import { randomBytes } from "node:crypto";
import type { LanguageModel } from "ai";
import type { Config } from "../config.js";
import type { AuditLog } from "../audit.js";
import { triageTicket } from "../triage/triage.js";
import type { Triage } from "../triage/schema.js";
import { resolveTicket, type DirectoryReader, type Requester } from "../resolve/resolver.js";
import type { Issue } from "../resolve/types.js";
import type { RunbookName } from "../triage/schema.js";
import { buildPlan } from "../runbooks/runbooks.js";
import { describeStep, type RunbookPlan } from "../runbooks/types.js";
import { checkPlan, type PolicySettings } from "../guardrails/policy.js";
import { executePlans, type DirectoryWriter, type RunbookResult } from "../runbooks/executor.js";
import type { Approver } from "./approval.js";

/**
 * The pipeline connects the steps:
 *   1 triage (AI) -> stop if suspicious
 *   2 resolve (code)
 *   3 runbooks + guardrails (code)
 *   4 approval (human)          } executeTicket()
 *   5 execution (Graph)         }
 */

export type PlanItem =
  | { kind: "plan"; plan: RunbookPlan }
  | { kind: "question"; runbook: RunbookName; issue: Issue }
  | { kind: "escalate"; runbook: RunbookName; issue: Issue };

export type TicketStatus = "awaiting_approval" | "needs_info" | "escalated";

export interface PlannedTicket {
  id: string;
  text: string;
  requester: Requester | null;
  triage: Triage;
  status: TicketStatus;
  items: PlanItem[];
}

export type FinalStatus = "completed" | "partially_completed" | "failed" | "rejected";

export interface ExecutedTicket {
  status: FinalStatus;
  approvedBy: string;
  runbooks: RunbookResult[];
  operatorNotes: string[];
}

export function newTicketId(): string {
  const d = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  return `T-${d}-${randomBytes(2).toString("hex").toUpperCase()}`;
}

export function policySettings(cfg: Config): PolicySettings {
  return {
    tenantDomain: cfg.TENANT_DOMAIN,
    allowedGroups: cfg.ALLOWED_GROUPS,
    protectedUsers: cfg.PROTECTED_USERS,
    licenseSku: cfg.LICENSE_SKU,
    maxChangesPerTicket: cfg.MAX_WRITE_ACTIONS,
  };
}

/** Steps 1-3: decide what should happen. Reads only - nothing in Entra is changed here. */
export async function planTicket(
  input: { text: string; requester: Requester | null; id?: string },
  deps: { model: LanguageModel; dir: DirectoryReader; cfg: Config; audit: AuditLog },
): Promise<PlannedTicket> {
  const id = input.id ?? newTicketId();
  const { audit, cfg } = deps;
  audit.record({ ticketId: id, action: "ticket", status: "received", by: input.requester?.email ?? "it-team" });

  // 1. Triage
  const triage = await triageTicket(deps.model, { text: input.text, requester: input.requester });

  // A ticket that tries to manipulate the system is not trusted as a whole: nothing in it is
  // resolved or planned - not even directory reads. It goes to a human with the reason.
  if (triage.suspicious) {
    const reason = triage.suspiciousReason ?? "possible prompt injection";
    audit.record({ ticketId: id, action: "triage", status: "suspicious", detail: reason });
    return {
      id, text: input.text, requester: input.requester, triage, status: "escalated",
      items: [{ kind: "escalate", runbook: "out_of_scope", issue: { code: "SUSPICIOUS", params: { reason } } }],
    };
  }

  // 2. Resolve
  const resolved = await resolveTicket(triage, deps.dir, cfg, input.requester);

  // 3. Runbooks + guardrails
  const policy = policySettings(cfg);
  let items: PlanItem[] = resolved.map((r): PlanItem => {
    if (r.kind !== "ready") return r;
    const plan = buildPlan(r, cfg.LICENSE_SKU);
    const decision = checkPlan(plan, policy);
    if (!decision.allowed) {
      return { kind: "escalate", runbook: plan.runbook, issue: { code: "BLOCKED_BY_POLICY", params: { request: plan.title, reason: decision.reason } } };
    }
    return { kind: "plan", plan };
  });

  // Limit on how much one ticket may change: a mass request goes to a human as a whole.
  const changes = items.reduce((n, i) => n + (i.kind === "plan" ? i.plan.steps.length : 0), 0);
  if (changes > policy.maxChangesPerTicket) {
    items = items.map((i) =>
      i.kind === "plan"
        ? { kind: "escalate", runbook: i.plan.runbook, issue: { code: "TOO_MANY_CHANGES", params: { request: i.plan.title, limit: String(policy.maxChangesPerTicket) } } }
        : i,
    );
  }

  for (const i of items) {
    if (i.kind === "plan") {
      for (const s of i.plan.steps) audit.record({ ticketId: id, action: s.op, status: "planned", target: s.target, detail: describeStep(s) });
    } else {
      const status = i.issue.code === "BLOCKED_BY_POLICY" ? "blocked" : i.kind === "question" ? "question" : "escalated";
      audit.record({ ticketId: id, action: i.runbook, status, detail: `${i.issue.code} ${JSON.stringify(i.issue.params)}` });
    }
  }

  // Missing information holds the whole ticket: nothing runs until the requester answers.
  const status: TicketStatus = items.some((i) => i.kind === "question")
    ? "needs_info"
    : items.some((i) => i.kind === "plan")
      ? "awaiting_approval"
      : "escalated";

  return { id, text: input.text, requester: input.requester, triage, status, items };
}

/** Steps 4-5: one human approval for the whole plan, then execution. */
export async function executeTicket(
  ticket: PlannedTicket,
  deps: { dir: DirectoryWriter; approver: Approver; audit: AuditLog },
): Promise<ExecutedTicket> {
  if (ticket.status !== "awaiting_approval") throw new Error(`Ticket ${ticket.id} is not awaiting approval (${ticket.status})`);
  const plans = ticket.items.flatMap((i) => (i.kind === "plan" ? [i.plan] : []));

  const decision = await deps.approver.decide({ ticketId: ticket.id, ticketText: ticket.text, plans });
  deps.audit.record({ ticketId: ticket.id, action: "approval", status: decision.approved ? "approved" : "rejected", by: decision.by });
  if (!decision.approved) return { status: "rejected", approvedBy: decision.by, runbooks: [], operatorNotes: [] };

  const { runbooks, operatorNotes } = await executePlans(ticket.id, plans, deps.dir, deps.audit);
  const failed = runbooks.filter((r) => r.outcome === "failed").length;
  const status: FinalStatus = failed === 0 ? "completed" : failed === runbooks.length ? "failed" : "partially_completed";
  return { status, approvedBy: decision.by, runbooks, operatorNotes };
}
