import type { Config } from "../config.js";
import { makeUpn, type DirectoryGroup, type DirectoryUser } from "../graph/directory.js";
import type { Triage, TriagedRequest } from "../triage/schema.js";
import { normalize } from "../util/text.js";
import { departmentToGroup, describeUser, matchGroup, matchUsers } from "./match.js";
import type { Issue, IssueCode, ResolvedRequest } from "./types.js";

/** The only Graph reads the resolver needs (a fake can stand in for it in tests). */
export interface DirectoryReader {
  listAllUsers(): Promise<DirectoryUser[]>;
  listGroups(): Promise<DirectoryGroup[]>;
}

export interface Requester {
  name: string;
  email: string;
}

const issue = (code: IssueCode, params: Issue["params"] = {}): Issue => ({ code, params });

/**
 * Step 2 of the pipeline: turns the names the AI copied from the ticket into real Entra objects.
 * Pure code, no AI. It never guesses: zero matches or several matches become a question.
 * It does not decide what is ALLOWED - that is the guardrails' job in step 3.
 */
export async function resolveTicket(
  triage: Triage,
  dir: DirectoryReader,
  cfg: Pick<Config, "TENANT_DOMAIN" | "ALLOWED_GROUPS" | "UPN_FORMAT">,
  requester: Requester | null,
): Promise<ResolvedRequest[]> {
  // One directory read per ticket, shared by all requests in it.
  const [users, groups] = await Promise.all([dir.listAllUsers(), dir.listGroups()]);

  function findPerson(written: string | null, runbook: TriagedRequest["runbook"]):
    | { user: DirectoryUser }
    | { result: ResolvedRequest } {
    if (!written) return { result: { kind: "question", runbook, issue: issue("PERSON_MISSING") } };
    const query = written === "REQUESTER" ? requester?.email : written;
    if (!query) return { result: { kind: "question", runbook, issue: issue("REQUESTER_UNKNOWN") } };

    const found = matchUsers(query, users);
    if (found.length === 0) {
      return { result: { kind: "question", runbook, issue: issue("PERSON_NOT_FOUND", { name: written }) } };
    }
    if (found.length > 1) {
      return {
        result: { kind: "question", runbook, issue: issue("PERSON_AMBIGUOUS", { name: written, options: found.map(describeUser) }) },
      };
    }
    return { user: found[0] };
  }

  return triage.requests.map((r): ResolvedRequest => {
    switch (r.runbook) {
      case "out_of_scope":
        return { kind: "escalate", runbook: r.runbook, issue: issue("OUT_OF_SCOPE", { note: r.note ?? "" }) };

      case "onboarding": {
        if (!r.firstName || !r.lastName) return { kind: "question", runbook: r.runbook, issue: issue("NAME_MISSING") };
        if (!r.department) {
          return { kind: "question", runbook: r.runbook, issue: issue("DEPARTMENT_MISSING", { name: `${r.firstName} ${r.lastName}` }) };
        }
        const group = departmentToGroup(r.department, groups, cfg.ALLOWED_GROUPS);
        if (!group) {
          return {
            kind: "question",
            runbook: r.runbook,
            issue: issue("DEPARTMENT_UNKNOWN", { department: r.department, options: cfg.ALLOWED_GROUPS }),
          };
        }
        const displayName = `${r.firstName.trim()} ${r.lastName.trim()}`;
        const upn = makeUpn(r.firstName, r.lastName, cfg.TENANT_DOMAIN, cfg.UPN_FORMAT);
        // Same sign-in name or same full name already in Entra: a human decides (rehire? duplicate ticket?)
        const existing = users.find(
          (u) => normalize(u.userPrincipalName) === normalize(upn) || normalize(u.displayName) === normalize(displayName),
        );
        if (existing) {
          return { kind: "escalate", runbook: r.runbook, issue: issue("ACCOUNT_EXISTS", { name: displayName, existing: describeUser(existing) }) };
        }
        return {
          kind: "ready",
          runbook: "onboarding",
          newUser: { firstName: r.firstName.trim(), lastName: r.lastName.trim(), displayName, userPrincipalName: upn, department: group.displayName, jobTitle: r.jobTitle },
          group,
        };
      }

      case "offboarding":
      case "password_reset": {
        const p = findPerson(r.person, r.runbook);
        if ("result" in p) return p.result;
        if (r.runbook === "password_reset" && p.user.accountEnabled === false) {
          return { kind: "escalate", runbook: r.runbook, issue: issue("ACCOUNT_DISABLED", { user: describeUser(p.user) }) };
        }
        return { kind: "ready", runbook: r.runbook, user: p.user };
      }

      case "group_access": {
        const p = findPerson(r.person, r.runbook);
        if ("result" in p) return p.result;
        if (!r.group) return { kind: "question", runbook: r.runbook, issue: issue("GROUP_MISSING") };
        const group = matchGroup(r.group, groups);
        if (!group) return { kind: "question", runbook: r.runbook, issue: issue("GROUP_NOT_FOUND", { group: r.group }) };
        return { kind: "ready", runbook: "group_access", user: p.user, group };
      }
    }
  });
}
