import { describe, expect, it } from "vitest";
import { resolveTicket, type DirectoryReader } from "../src/resolve/resolver.js";
import { makeUpn, type DirectoryUser } from "../src/graph/directory.js";
import type { Triage, TriagedRequest } from "../src/triage/schema.js";

const D = "kaminskaslab.onmicrosoft.com";
const u = (id: string, displayName: string, upn: string, accountEnabled = true): DirectoryUser => ({
  id, displayName, userPrincipalName: `${upn}@${D}`, accountEnabled,
});
const users = [
  u("1", "Ona Kazlauskienė", "onakazlauskiene"),
  u("2", "Tomas Petrauskas", "tomaspetrauskas"),
  u("3", "Lukas Jonaitis", "lukasjonaitis"),
  u("4", "Tomas Vaitkus", "tomasvaitkus"),
  u("5", "Petras Old", "petrasold", false),
];
const groups = [
  { id: "g1", displayName: "Sales" }, { id: "g2", displayName: "Marketing" },
  { id: "g3", displayName: "IT" }, { id: "g4", displayName: "IT Admins" },
];
const dir: DirectoryReader = { listAllUsers: async () => users, listGroups: async () => groups };
const cfg = { TENANT_DOMAIN: D, ALLOWED_GROUPS: ["Sales", "Marketing", "IT"], UPN_FORMAT: "firstlast" as const };
const ona = { name: "Ona Kazlauskienė", email: `onakazlauskiene@${D}` };

const empty = { person: null, firstName: null, lastName: null, department: null, jobTitle: null, group: null, note: null };
const req = (r: Partial<TriagedRequest> & Pick<TriagedRequest, "runbook">): TriagedRequest => ({ ...empty, ...r });
const triage = (...requests: TriagedRequest[]): Triage => ({ requests, language: "en", suspicious: false, suspiciousReason: null });
const resolve = (t: Triage, requester: typeof ona | null = null) => resolveTicket(t, dir, cfg, requester);

describe("finding people", () => {
  it("matches names without Lithuanian letters", async () => {
    const [r] = await resolve(triage(req({ runbook: "password_reset", person: "ona kazlauskiene" })));
    expect(r).toMatchObject({ kind: "ready", user: { id: "1" } });
  });

  it("matches by email", async () => {
    const [r] = await resolve(triage(req({ runbook: "offboarding", person: `lukasjonaitis@${D}` })));
    expect(r).toMatchObject({ kind: "ready", user: { id: "3" } });
  });

  it("asks which one when two people match", async () => {
    const [r] = await resolve(triage(req({ runbook: "offboarding", person: "Tomas" })));
    expect(r).toMatchObject({ kind: "question", issue: { code: "PERSON_AMBIGUOUS" } });
    if (r.kind === "question") expect(r.issue.params.options).toHaveLength(2);
  });

  it("asks when nobody matches instead of guessing", async () => {
    const [r] = await resolve(triage(req({ runbook: "password_reset", person: "Mantas Žukauskas" })));
    expect(r).toMatchObject({ kind: "question", issue: { code: "PERSON_NOT_FOUND" } });
  });

  it("uses the verified sender for REQUESTER", async () => {
    const [r] = await resolve(triage(req({ runbook: "password_reset", person: "REQUESTER" })), ona);
    expect(r).toMatchObject({ kind: "ready", user: { id: "1" } });
  });

  it("asks when REQUESTER is used but the sender is unknown", async () => {
    const [r] = await resolve(triage(req({ runbook: "password_reset", person: "REQUESTER" })));
    expect(r).toMatchObject({ kind: "question", issue: { code: "REQUESTER_UNKNOWN" } });
  });

  it("escalates a password reset for a disabled account", async () => {
    const [r] = await resolve(triage(req({ runbook: "password_reset", person: "Petras Old" })));
    expect(r).toMatchObject({ kind: "escalate", issue: { code: "ACCOUNT_DISABLED" } });
  });
});

describe("onboarding", () => {
  it("prepares a new account in the company's sign-in name format", async () => {
    const [r] = await resolve(triage(req({ runbook: "onboarding", firstName: "Rūta", lastName: "Vasiliauskaitė", department: "the marketing team" })));
    expect(r).toMatchObject({
      kind: "ready",
      newUser: { userPrincipalName: `rutavasiliauskaite@${D}`, displayName: "Rūta Vasiliauskaitė" },
      group: { displayName: "Marketing" },
    });
  });

  it("asks for the department when it is missing", async () => {
    const [r] = await resolve(triage(req({ runbook: "onboarding", firstName: "Paulius", lastName: "Vaitkus" })));
    expect(r).toMatchObject({ kind: "question", issue: { code: "DEPARTMENT_MISSING" } });
  });

  it("does not turn a privileged group into a department", async () => {
    const [r] = await resolve(triage(req({ runbook: "onboarding", firstName: "Jonas", lastName: "Petraitis", department: "IT Admins" })));
    expect(r).toMatchObject({ kind: "question", issue: { code: "DEPARTMENT_UNKNOWN" } });
  });

  it("escalates when the person already has an account", async () => {
    const [r] = await resolve(triage(req({ runbook: "onboarding", firstName: "Ona", lastName: "Kazlauskiene", department: "Sales" })));
    expect(r).toMatchObject({ kind: "escalate", issue: { code: "ACCOUNT_EXISTS" } });
  });
});

describe("groups and multiple requests", () => {
  it("resolves the group but leaves the permission decision to the guardrails", async () => {
    const [r] = await resolve(triage(req({ runbook: "group_access", person: "REQUESTER", group: "it admins" })), ona);
    expect(r).toMatchObject({ kind: "ready", group: { displayName: "IT Admins" } });
  });

  it("resolves each request in a ticket on its own", async () => {
    const out = await resolve(triage(
      req({ runbook: "onboarding", firstName: "Rūta", lastName: "Vasiliauskaitė", department: "Marketing" }),
      req({ runbook: "offboarding", person: "Tomas Petrauskas" }),
      req({ runbook: "out_of_scope", note: "Printer jam" }),
    ));
    expect(out.map((r) => r.kind)).toEqual(["ready", "ready", "escalate"]);
  });
});

describe("sign-in name formats", () => {
  it.each([
    ["first.last", "ruta.vasiliauskaite"],
    ["firstlast", "rutavasiliauskaite"],
    ["f.last", "r.vasiliauskaite"],
  ] as const)("%s", (format, local) => {
    expect(makeUpn("Rūta", "Vasiliauskaitė", D, format)).toBe(`${local}@${D}`);
  });
});
