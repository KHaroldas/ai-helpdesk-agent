/**
 * Guardrails: hard rules enforced in code, BEFORE any change reaches Microsoft Graph.
 *
 * The LLM can be wrong or can be manipulated by the ticket text (prompt injection),
 * so the agent's safety must not depend on the prompt. Every write action is checked
 * here; if a rule says no, the action is blocked no matter what the LLM wanted.
 */

export type WriteAction =
  | { tool: "createUser"; displayName: string; userPrincipalName: string }
  | { tool: "addUserToGroup"; userPrincipalName: string; groupName: string }
  | { tool: "assignLicense"; userPrincipalName: string }
  | { tool: "disableUser"; userPrincipalName: string }
  | { tool: "resetPassword"; userPrincipalName: string };

export interface PolicySettings {
  tenantDomain: string;
  allowedGroups: string[];
  protectedUsers: string[];
  maxWriteActions: number;
}

export type PolicyDecision = { allowed: true } | { allowed: false; reason: string };

/** Group names that suggest elevated rights are never managed by the agent, even if allow-listed by mistake. */
const PRIVILEGED_GROUP = /admin|administrator|global|privileged|owner|security/i;

export function checkWriteAction(
  action: WriteAction,
  settings: PolicySettings,
  writesSoFar: number,
): PolicyDecision {
  if (writesSoFar >= settings.maxWriteActions) {
    return deny(`limit of ${settings.maxWriteActions} changes per ticket reached`);
  }

  const upn = action.userPrincipalName.toLowerCase();
  if (!upn.endsWith(`@${settings.tenantDomain.toLowerCase()}`)) {
    return deny(`account ${action.userPrincipalName} is outside the tenant domain`);
  }

  switch (action.tool) {
    case "createUser":
      if (action.displayName.trim().split(/\s+/).length < 2) {
        return deny("a new account needs a first and last name");
      }
      return { allowed: true };

    case "addUserToGroup": {
      if (PRIVILEGED_GROUP.test(action.groupName)) {
        return deny(`"${action.groupName}" is a privileged group; changes need a human administrator`);
      }
      const allowed = settings.allowedGroups.some((g) => g.toLowerCase() === action.groupName.toLowerCase());
      if (!allowed) return deny(`group "${action.groupName}" is not on the agent's allow-list`);
      return { allowed: true };
    }

    case "disableUser":
    case "resetPassword":
      if (settings.protectedUsers.some((p) => p.toLowerCase() === upn)) {
        return deny(`${action.userPrincipalName} is a protected account`);
      }
      return { allowed: true };

    case "assignLicense":
      return { allowed: true };
  }
}

function deny(reason: string): PolicyDecision {
  return { allowed: false, reason };
}
