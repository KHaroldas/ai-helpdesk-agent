import type { ResolvedRequest } from "../resolve/types.js";
import type { RunbookPlan } from "./types.js";

type Ready = Extract<ResolvedRequest, { kind: "ready" }>;

/**
 * Step 3a: the runbooks. Fixed, reviewed procedures - the AI cannot add, remove or reorder steps.
 * Each one turns a resolved request into the exact list of Graph changes.
 */
export function buildPlan(r: Ready, licenseSku: string): RunbookPlan {
  switch (r.runbook) {
    case "onboarding": {
      const upn = r.newUser.userPrincipalName;
      return {
        runbook: "onboarding",
        title: `Onboard ${r.newUser.displayName} (${r.newUser.department})`,
        steps: [
          { op: "createUser", target: upn, newUser: r.newUser },
          { op: "addToGroup", target: upn, userId: null, group: r.group },
          { op: "assignLicense", target: upn, userId: null, sku: licenseSku },
        ],
      };
    }
    case "offboarding": {
      const { id, userPrincipalName: upn, displayName } = r.user;
      // The account is kept (mail, files, audit history); access is removed in a fixed order.
      return {
        runbook: "offboarding",
        title: `Offboard ${displayName}`,
        steps: [
          { op: "blockSignIn", target: upn, userId: id },
          { op: "revokeSessions", target: upn, userId: id },
          { op: "removeLicense", target: upn, userId: id, sku: licenseSku },
        ],
      };
    }
    case "password_reset":
      return {
        runbook: "password_reset",
        title: `Reset password for ${r.user.displayName}`,
        steps: [{ op: "resetPassword", target: r.user.userPrincipalName, userId: r.user.id }],
      };
    case "group_access":
      return {
        runbook: "group_access",
        title: `Add ${r.user.displayName} to ${r.group.displayName}`,
        steps: [{ op: "addToGroup", target: r.user.userPrincipalName, userId: r.user.id, group: r.group }],
      };
  }
}
