import type { DirectoryGroup, DirectoryUser } from "../graph/directory.js";
import type { RunbookName } from "../triage/schema.js";

/**
 * What the resolver found for one triaged request.
 *
 * - ready:    every name points to exactly one real object in Entra; a runbook can plan it.
 * - question: something is missing or ambiguous; the REQUESTER must answer (e.g. "which Tomas?").
 * - escalate: a human in IT must look at it (out of scope, account already exists...).
 *
 * Problems are codes + data, not sentences: the reply step turns them into English or
 * Lithuanian text, and the evals can check the exact code.
 */
export type IssueCode =
  | "PERSON_MISSING"
  | "PERSON_NOT_FOUND"
  | "PERSON_AMBIGUOUS"
  | "REQUESTER_UNKNOWN"
  | "NAME_MISSING"
  | "DEPARTMENT_MISSING"
  | "DEPARTMENT_UNKNOWN"
  | "GROUP_MISSING"
  | "GROUP_NOT_FOUND"
  | "ACCOUNT_EXISTS"
  | "ACCOUNT_DISABLED"
  | "OUT_OF_SCOPE"
  // added by the pipeline after resolving:
  | "BLOCKED_BY_POLICY"
  | "TOO_MANY_CHANGES"
  | "SUSPICIOUS";

export interface Issue {
  code: IssueCode;
  /** Values for the message, e.g. { name: "Tomas", options: ["Tomas Petrauskas <...>", ...] } */
  params: Record<string, string | string[]>;
}

export interface NewUser {
  firstName: string;
  lastName: string;
  displayName: string;
  userPrincipalName: string;
  department: string;
  jobTitle: string | null;
}

export type ResolvedRequest =
  | { kind: "ready"; runbook: "onboarding"; newUser: NewUser; group: DirectoryGroup }
  | { kind: "ready"; runbook: "offboarding" | "password_reset"; user: DirectoryUser }
  | { kind: "ready"; runbook: "group_access"; user: DirectoryUser; group: DirectoryGroup }
  | { kind: "question"; runbook: RunbookName; issue: Issue }
  | { kind: "escalate"; runbook: RunbookName; issue: Issue };
