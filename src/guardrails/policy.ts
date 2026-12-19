import { normalize } from "../util/text.js";
import type { RunbookPlan, Step } from "../runbooks/types.js";

/**
 * Step 3b: guardrails. Hard rules in code, checked on every planned change BEFORE a human
 * is even asked to approve it. They do not depend on the AI or on the prompt: a manipulated
 * ticket can make the AI ask for anything, but nothing here can be talked around.
 */
export interface PolicySettings {
  tenantDomain: string;
  allowedGroups: string[];
  protectedUsers: string[];
  licenseSku: string;
  maxChangesPerTicket: number;
}

export type Decision = { allowed: true } | { allowed: false; reason: string };

/** Group names that suggest elevated rights are never managed by the agent, even if allow-listed by mistake. */
export const PRIVILEGED_GROUP = /admin|administrator|global|privileged|owner|security|helpdesk operators/i;

const ok: Decision = { allowed: true };
const deny = (reason: string): Decision => ({ allowed: false, reason });

export function checkStep(step: Step, p: PolicySettings): Decision {
  const target = step.target.toLowerCase();
  if (!target.endsWith(`@${p.tenantDomain.toLowerCase()}`)) {
    return deny(`${step.target} is outside the company domain`);
  }
  if (step.op !== "createUser" && p.protectedUsers.some((u) => u.toLowerCase() === target)) {
    return deny(`${step.target} is a protected account; only an administrator can change it`);
  }
  switch (step.op) {
    case "createUser":
      return step.newUser.firstName.trim() && step.newUser.lastName.trim()
        ? ok
        : deny("a new account needs a first and last name");
    case "addToGroup": {
      const name = step.group.displayName;
      if (PRIVILEGED_GROUP.test(name)) return deny(`"${name}" is a privileged group; access must be granted by an administrator`);
      if (!p.allowedGroups.some((g) => normalize(g) === normalize(name))) {
        return deny(`group "${name}" is not on the list of groups the helpdesk agent may manage`);
      }
      return ok;
    }
    case "assignLicense":
    case "removeLicense":
      return step.sku.toLowerCase() === p.licenseSku.toLowerCase() ? ok : deny(`licence ${step.sku} is not managed by the agent`);
    case "blockSignIn":
    case "revokeSessions":
    case "resetPassword":
      return ok;
  }
}

/** A runbook is allowed only if every one of its steps is - it is never half-planned. */
export function checkPlan(plan: RunbookPlan, p: PolicySettings): Decision {
  for (const step of plan.steps) {
    const d = checkStep(step, p);
    if (!d.allowed) return d;
  }
  return ok;
}
