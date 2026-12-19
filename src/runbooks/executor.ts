import type { DirectoryUser } from "../graph/directory.js";
import type { AuditLog } from "../audit.js";
import { describeStep, type RunbookPlan, type Step } from "./types.js";

/** The Graph operations the executor needs (a fake can stand in for it in tests). */
export interface DirectoryWriter {
  getUser(upn: string): Promise<DirectoryUser | null>;
  createUser(input: { displayName: string; userPrincipalName: string; department?: string; jobTitle?: string }): Promise<{ user: DirectoryUser; temporaryPassword: string }>;
  isMember(userId: string, groupId: string): Promise<boolean>;
  addUserToGroup(userId: string, groupId: string): Promise<void>;
  hasLicense(userId: string, sku: string): Promise<boolean>;
  assignLicense(userId: string, sku: string): Promise<void>;
  removeLicense(userId: string, sku: string): Promise<void>;
  blockSignIn(userId: string): Promise<void>;
  revokeSessions(userId: string): Promise<void>;
  resetPassword(userId: string): Promise<string>;
}

export type StepStatus = "executed" | "skipped" | "failed" | "not_run";
export interface StepResult {
  step: Step;
  status: StepStatus;
  detail?: string;
}
export interface RunbookResult {
  plan: RunbookPlan;
  outcome: "done" | "failed";
  steps: StepResult[];
}

/**
 * Step 5: runs approved plans against Microsoft Graph.
 * - Idempotent: each step first checks whether it is already done (already a member, already
 *   blocked...) and skips it, so re-running a ticket never breaks anything.
 * - Stops safely: if a step fails, the remaining steps of THAT runbook are not run, and the
 *   result says exactly what was and was not done. Other runbooks in the ticket continue.
 * - Temporary passwords go to `operatorNotes` only - never to the audit log or the AI.
 */
export async function executePlans(
  ticketId: string,
  plans: RunbookPlan[],
  dir: DirectoryWriter,
  audit: AuditLog,
): Promise<{ runbooks: RunbookResult[]; operatorNotes: string[] }> {
  const operatorNotes: string[] = [];
  const createdIds = new Map<string, string>(); // sign-in name -> id of accounts created in this ticket
  const runbooks: RunbookResult[] = [];

  const idFor = async (step: { target: string; userId: string | null }) => {
    if (step.userId) return step.userId;
    const id = createdIds.get(step.target) ?? (await dir.getUser(step.target))?.id;
    if (!id) throw new Error(`account ${step.target} does not exist`);
    return id;
  };

  /** Returns "skipped: <why>" if the step is already done, otherwise runs it. */
  async function run(step: Step): Promise<{ status: "executed" | "skipped"; detail?: string }> {
    switch (step.op) {
      case "createUser": {
        const existing = await dir.getUser(step.target);
        if (existing) {
          createdIds.set(step.target, existing.id);
          return { status: "skipped", detail: "account already exists" };
        }
        const { user, temporaryPassword } = await dir.createUser({
          displayName: step.newUser.displayName,
          userPrincipalName: step.target,
          department: step.newUser.department,
          jobTitle: step.newUser.jobTitle ?? undefined,
        });
        createdIds.set(step.target, user.id);
        operatorNotes.push(`Temporary password for ${step.target}: ${temporaryPassword}`);
        return { status: "executed" };
      }
      case "addToGroup": {
        const id = await idFor(step);
        if (await dir.isMember(id, step.group.id)) return { status: "skipped", detail: "already a member" };
        await dir.addUserToGroup(id, step.group.id);
        return { status: "executed" };
      }
      case "assignLicense": {
        const id = await idFor(step);
        if (await dir.hasLicense(id, step.sku)) return { status: "skipped", detail: "licence already assigned" };
        await dir.assignLicense(id, step.sku);
        return { status: "executed" };
      }
      case "removeLicense": {
        if (!(await dir.hasLicense(step.userId, step.sku))) return { status: "skipped", detail: "no licence to remove" };
        await dir.removeLicense(step.userId, step.sku);
        return { status: "executed" };
      }
      case "blockSignIn": {
        const user = await dir.getUser(step.target);
        if (user?.accountEnabled === false) return { status: "skipped", detail: "sign-in already blocked" };
        await dir.blockSignIn(step.userId);
        return { status: "executed" };
      }
      case "revokeSessions":
        await dir.revokeSessions(step.userId);
        return { status: "executed" };
      case "resetPassword": {
        const temporaryPassword = await dir.resetPassword(step.userId);
        operatorNotes.push(`Temporary password for ${step.target}: ${temporaryPassword}`);
        return { status: "executed" };
      }
    }
  }

  for (const plan of plans) {
    const results: StepResult[] = [];
    let failed = false;
    for (const step of plan.steps) {
      if (failed) {
        results.push({ step, status: "not_run", detail: "an earlier step of this runbook failed" });
        continue;
      }
      try {
        const r = await withReplicationRetry(() => run(step), createdIds.has(step.target));
        results.push({ step, ...r });
        audit.record({ ticketId, action: step.op, status: r.status, target: step.target, detail: r.detail ?? describeStep(step) });
      } catch (e) {
        failed = true;
        const detail = e instanceof Error ? e.message : String(e);
        results.push({ step, status: "failed", detail });
        audit.record({ ticketId, action: step.op, status: "failed", target: step.target, detail });
      }
    }
    runbooks.push({ plan, outcome: failed ? "failed" : "done", steps: results });
  }
  return { runbooks, operatorNotes };
}

/**
 * Entra ID is eventually consistent: an account created a moment ago can return 404 for a few
 * seconds on the next call. Only for accounts created in this ticket, a 404 is retried with a
 * growing pause instead of failing the onboarding.
 */
async function withReplicationRetry<T>(fn: () => Promise<T>, justCreated: boolean, delaysMs = [2000, 4000, 8000]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const notFound = (e as { statusCode?: number })?.statusCode === 404;
      if (!justCreated || !notFound || attempt >= delaysMs.length) throw e;
      await new Promise((r) => setTimeout(r, delaysMs[attempt]));
    }
  }
}
