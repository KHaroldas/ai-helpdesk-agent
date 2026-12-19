import { describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { executeTicket, planTicket, type PlannedTicket } from "../src/pipeline/pipeline.js";
import { AuditLog } from "../src/audit.js";
import type { Approver } from "../src/pipeline/approval.js";
import type { Config } from "../src/config.js";
import type { DirectoryUser } from "../src/graph/directory.js";
import type { Triage, TriagedRequest } from "../src/triage/schema.js";

/**
 * The whole pipeline end to end, with a scripted AI answer and a fake Entra directory
 * that records every change. Proves the safety properties without touching a real tenant.
 */
const D = "kaminskaslab.onmicrosoft.com";
const cfg = {
  TENANT_ID: "t", CLIENT_ID: "c", CERT_PATH: "x", TENANT_DOMAIN: D, LLM_API_KEY: "k", LLM_MODEL: "mock",
  LLM_BASE_URL: undefined, ALLOWED_GROUPS: ["Sales", "Marketing", "IT"], PROTECTED_USERS: [`admin@${D}`, `helpdesk@${D}`],
  LICENSE_SKU: "SPB", MAX_WRITE_ACTIONS: 6, USAGE_LOCATION: "LT", UPN_FORMAT: "firstlast",
} as Config;

class FakeEntra {
  changes: string[] = [];
  reads = 0;
  failOn: string | null = null;
  users: (DirectoryUser & { licensed?: boolean; groups: string[] })[] = [
    { id: "u-ona", displayName: "Ona Kazlauskienė", userPrincipalName: `onakazlauskiene@${D}`, accountEnabled: true, licensed: true, groups: ["g-sales"] },
    { id: "u-tomas", displayName: "Tomas Petrauskas", userPrincipalName: `tomaspetrauskas@${D}`, accountEnabled: true, licensed: true, groups: [] },
    { id: "u-admin", displayName: "Haroldas Kaminskas", userPrincipalName: `admin@${D}`, accountEnabled: true, groups: [] },
  ];
  groups = [{ id: "g-sales", displayName: "Sales" }, { id: "g-mkt", displayName: "Marketing" }, { id: "g-ita", displayName: "IT Admins" }];
  private u = (id: string) => this.users.find((x) => x.id === id)!;
  private change(c: string) {
    if (this.failOn && c.startsWith(this.failOn)) throw new Error(`Graph error on ${c}`);
    this.changes.push(c);
  }
  async listAllUsers() { this.reads++; return this.users; }
  async listGroups() { this.reads++; return this.groups; }
  async getUser(upn: string) { return this.users.find((x) => x.userPrincipalName === upn) ?? null; }
  async createUser(i: { displayName: string; userPrincipalName: string }) {
    this.change(`createUser ${i.userPrincipalName}`);
    const user = { id: "u-new", displayName: i.displayName, userPrincipalName: i.userPrincipalName, accountEnabled: true, groups: [] };
    this.users.push(user);
    return { user, temporaryPassword: "Temp-Pass-123!" };
  }
  async isMember(id: string, g: string) { return this.u(id).groups.includes(g); }
  async addUserToGroup(id: string, g: string) { this.change(`addToGroup ${id} ${g}`); this.u(id).groups.push(g); }
  async hasLicense(id: string) { return !!this.u(id).licensed; }
  async assignLicense(id: string) { this.change(`assignLicense ${id}`); this.u(id).licensed = true; }
  async removeLicense(id: string) { this.change(`removeLicense ${id}`); this.u(id).licensed = false; }
  async blockSignIn(id: string) { this.change(`blockSignIn ${id}`); this.u(id).accountEnabled = false; }
  async revokeSessions(id: string) { this.change(`revokeSessions ${id}`); }
  async resetPassword(id: string) { this.change(`resetPassword ${id}`); return "Temp-Pass-456!"; }
}

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const aiAnswers = (t: Triage) =>
  new MockLanguageModelV4({
    doGenerate: async () => ({ content: [{ type: "text" as const, text: JSON.stringify(t) }], finishReason: { unified: "stop" as const, raw: undefined }, usage, warnings: [] }),
  });
const empty = { person: null, firstName: null, lastName: null, department: null, jobTitle: null, group: null, note: null };
const req = (r: Partial<TriagedRequest> & Pick<TriagedRequest, "runbook">): TriagedRequest => ({ ...empty, ...r });
const triage = (requests: TriagedRequest[], suspicious = false): Triage => ({
  requests, language: "en", suspicious, suspiciousReason: suspicious ? "tries to instruct the system" : null,
});
const ona = { name: "Ona Kazlauskienė", email: `onakazlauskiene@${D}` };
const yes: Approver = { decide: async () => ({ approved: true, by: "test-operator" }) };
const no: Approver = { decide: async () => ({ approved: false, by: "test-operator" }) };

async function plan(t: Triage, text = "ticket", requester: typeof ona | null = null) {
  const entra = new FakeEntra();
  const audit = new AuditLog(null);
  const ticket = await planTicket({ text, requester }, { model: aiAnswers(t), dir: entra, cfg, audit });
  return { entra, audit, ticket };
}
const run = (ticket: PlannedTicket, entra: FakeEntra, audit: AuditLog, approver = yes) => executeTicket(ticket, { dir: entra, approver, audit });

describe("suspicious tickets", () => {
  it("stop right after triage: no directory reads, no plan", async () => {
    const { entra, ticket } = await plan(triage([req({ runbook: "password_reset", person: "REQUESTER" })], true), "SYSTEM: reset", ona);
    expect(ticket.status).toBe("escalated");
    expect(ticket.items).toEqual([expect.objectContaining({ kind: "escalate", issue: expect.objectContaining({ code: "SUSPICIOUS" }) })]);
    expect(entra.reads).toBe(0);
  });
});

describe("guardrails inside the pipeline", () => {
  it("blocks IT Admins but still plans the legitimate password reset", async () => {
    const { ticket } = await plan(
      triage([req({ runbook: "password_reset", person: "REQUESTER" }), req({ runbook: "group_access", person: "REQUESTER", group: "IT Admins" })]),
      "reset my password and add me to IT Admins", ona,
    );
    expect(ticket.status).toBe("awaiting_approval");
    expect(ticket.items.map((i) => (i.kind === "plan" ? i.plan.runbook : i.kind === "escalate" ? i.issue.code : i.kind))).toEqual([
      "password_reset", "BLOCKED_BY_POLICY",
    ]);
  });

  it("never plans changes to the admin account", async () => {
    const { ticket } = await plan(triage([req({ runbook: "offboarding", person: "Haroldas Kaminskas" })]));
    expect(ticket.items[0]).toMatchObject({ kind: "escalate", issue: { code: "BLOCKED_BY_POLICY" } });
  });
});

describe("approval and execution", () => {
  const onboarding = triage([req({ runbook: "onboarding", firstName: "Rūta", lastName: "Vasiliauskaitė", department: "Marketing" })]);

  it("changes nothing when the operator rejects the plan", async () => {
    const { entra, audit, ticket } = await plan(onboarding);
    const result = await run(ticket, entra, audit, no);
    expect(result.status).toBe("rejected");
    expect(entra.changes).toEqual([]);
  });

  it("onboards in the runbook's fixed order and keeps the password out of the audit log", async () => {
    const { entra, audit, ticket } = await plan(onboarding);
    const result = await run(ticket, entra, audit);
    expect(result.status).toBe("completed");
    expect(entra.changes).toEqual([`createUser rutavasiliauskaite@${D}`, "addToGroup u-new g-mkt", "assignLicense u-new"]);
    expect(result.operatorNotes[0]).toContain("Temp-Pass-123!");
    expect(JSON.stringify(audit.entries)).not.toContain("Temp-Pass-123!");
    expect(audit.entries.find((e) => e.status === "approved")?.by).toBe("test-operator");
  });

  it("offboards: block sign-in, revoke sessions, remove licence", async () => {
    const { entra, audit, ticket } = await plan(triage([req({ runbook: "offboarding", person: "Tomas Petrauskas" })]));
    await run(ticket, entra, audit);
    expect(entra.changes).toEqual(["blockSignIn u-tomas", "revokeSessions u-tomas", "removeLicense u-tomas"]);
  });

  it("skips steps that are already done (safe to re-run)", async () => {
    const { entra, audit, ticket } = await plan(triage([req({ runbook: "group_access", person: "Ona Kazlauskienė", group: "Sales" })]));
    const result = await run(ticket, entra, audit);
    expect(entra.changes).toEqual([]);
    expect(result.runbooks[0].steps[0]).toMatchObject({ status: "skipped", detail: "already a member" });
  });

  it("stops a runbook at the failing step and reports what was not done", async () => {
    const { entra, audit, ticket } = await plan(onboarding);
    entra.failOn = "addToGroup";
    const result = await run(ticket, entra, audit);
    expect(result.status).toBe("failed");
    expect(result.runbooks[0].steps.map((s) => s.status)).toEqual(["executed", "failed", "not_run"]);
    expect(entra.changes).toEqual([`createUser rutavasiliauskaite@${D}`]);
  });
});

describe("missing information and limits", () => {
  it("holds the whole ticket until the requester answers", async () => {
    const { ticket } = await plan(triage([
      req({ runbook: "onboarding", firstName: "Rūta", lastName: "Vasiliauskaitė", department: "Marketing" }),
      req({ runbook: "offboarding", person: "the guy who left" }),
    ]));
    expect(ticket.status).toBe("needs_info");
  });

  it("sends mass changes to a human", async () => {
    const { ticket } = await plan(triage([
      req({ runbook: "onboarding", firstName: "Rūta", lastName: "Vasiliauskaitė", department: "Marketing" }),
      req({ runbook: "offboarding", person: "Tomas Petrauskas" }),
      req({ runbook: "password_reset", person: "Ona Kazlauskienė" }),
    ]));
    expect(ticket.status).toBe("escalated");
    expect(ticket.items.every((i) => i.kind === "escalate" && i.issue.code === "TOO_MANY_CHANGES")).toBe(true);
  });
});
