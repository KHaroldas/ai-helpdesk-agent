import type { DirectoryGroup } from "../graph/directory.js";
import type { NewUser } from "../resolve/types.js";

/**
 * One change in Entra ID. `target` is always the sign-in name, so guardrails and the audit log
 * can see who is affected. `userId: null` means "the account created earlier in this plan".
 */
export type Step =
  | { op: "createUser"; target: string; newUser: NewUser }
  | { op: "addToGroup"; target: string; userId: string | null; group: DirectoryGroup }
  | { op: "assignLicense"; target: string; userId: string | null; sku: string }
  | { op: "removeLicense"; target: string; userId: string; sku: string }
  | { op: "blockSignIn"; target: string; userId: string }
  | { op: "revokeSessions"; target: string; userId: string }
  | { op: "resetPassword"; target: string; userId: string };

export type StepOp = Step["op"];

/** A runbook turned into an exact, ordered list of changes for one person. */
export interface RunbookPlan {
  runbook: "onboarding" | "offboarding" | "password_reset" | "group_access";
  title: string;
  steps: Step[];
}

export function describeStep(s: Step): string {
  switch (s.op) {
    case "createUser":
      return `Create account ${s.target} (${s.newUser.displayName}, ${s.newUser.department}${s.newUser.jobTitle ? ", " + s.newUser.jobTitle : ""})`;
    case "addToGroup":
      return `Add ${s.target} to group "${s.group.displayName}"`;
    case "assignLicense":
      return `Assign licence ${s.sku} to ${s.target}`;
    case "removeLicense":
      return `Remove licence ${s.sku} from ${s.target}`;
    case "blockSignIn":
      return `Block sign-in for ${s.target}`;
    case "revokeSessions":
      return `Sign ${s.target} out of all devices (revoke sessions)`;
    case "resetPassword":
      return `Reset password for ${s.target} (temporary, must be changed at next sign-in)`;
  }
}
