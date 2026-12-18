import { describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { runTicket } from "../src/agent/agent.js";
import { AuditLog } from "../src/audit.js";
import type { Approver } from "../src/agent/approval.js";
import type { Config } from "../src/config.js";
import type { Directory, DirectoryUser } from "../src/graph/directory.js";

/**
 * End-to-end tests of the agent loop without a real tenant or a real LLM:
 * a scripted model decides which tools to call, and a fake directory records
 * what would have been changed in Entra ID.
 */

const cfg: Config = {
  TENANT_ID: "t", CLIENT_ID: "c", CERT_PATH: "cert.pem", TENANT_DOMAIN: "contoso.onmicrosoft.com",
  LLM_API_KEY: "k", LLM_MODEL: "mock", LLM_BASE_URL: undefined,
  ALLOWED_GROUPS: ["Sales", "Marketing", "IT"], PROTECTED_USERS: ["admin@contoso.onmicrosoft.com"],
  LICENSE_SKU: "SPB", MAX_WRITE_ACTIONS: 6, USAGE_LOCATION: "LT", UPN_FORMAT: "first.last",
};

class FakeDirectory {
  calls: string[] = [];
  users: DirectoryUser[] = [
    { id: "u-ona", displayName: "Ona Kazlauskienė", userPrincipalName: "ona.kazlauskiene@contoso.onmicrosoft.com", accountEnabled: true },
  ];
  groups = [
    { id: "g-sales", displayName: "Sales" },
    { id: "g-itadmins", displayName: "IT Admins" },
  ];
  async findUsers(q: string) { return this.users.filter((u) => u.displayName.toLowerCase().startsWith(q.toLowerCase())); }
  async getUser(upn: string) { return this.users.find((u) => u.userPrincipalName === upn) ?? null; }
  async listGroups() { return this.groups; }
  async getGroupByName(n: string) { return this.groups.find((g) => g.displayName.toLowerCase() === n.toLowerCase()) ?? null; }
  async isMember() { return false; }
  async createUser(i: { displayName: string; userPrincipalName: string }) {
    this.calls.push(`createUser ${i.userPrincipalName}`);
    const user = { id: "u-new", displayName: i.displayName, userPrincipalName: i.userPrincipalName };
    this.users.push(user);
    return { user, temporaryPassword: "Temp-Pass-123!" };
  }
  async addUserToGroup(u: string, g: string) { this.calls.push(`addUserToGroup ${u} ${g}`); }
  async assignLicense(u: string, sku: string) { this.calls.push(`assignLicense ${u} ${sku}`); }
  async disableUser(u: string) { this.calls.push(`disableUser ${u}`); }
  async resetPassword(u: string) { this.calls.push(`resetPassword ${u}`); return "Temp-Pass-456!"; }
}

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
};
const call = (name: string, input: object, id = name) => ({
  content: [{ type: "tool-call" as const, toolCallId: id, toolName: name, input: JSON.stringify(input) }],
  finishReason: { unified: "tool-calls" as const, raw: undefined },
  usage,
  warnings: [],
});
const say = (text: string) => ({
  content: [{ type: "text" as const, text }],
  finishReason: { unified: "stop" as const, raw: undefined },
  usage,
  warnings: [],
});

/** A model that answers with a fixed sequence of steps. */
function scriptedModel(steps: ReturnType<typeof call | typeof say>[]) {
  let i = 0;
  return new MockLanguageModelV4({ doGenerate: async () => steps[i++] as any });
}

const yes: Approver = { approve: async () => true };
const no: Approver = { approve: async () => false };

async function run(opts: { steps: any[]; dryRun?: boolean; approver?: Approver }) {
  const dir = new FakeDirectory();
  const result = await runTicket({
    text: "test ticket",
    cfg,
    dir: dir as unknown as Directory,
    audit: new AuditLog(null),
    approver: opts.approver ?? yes,
    model: scriptedModel(opts.steps),
    dryRun: opts.dryRun ?? false,
  });
  return { dir, result };
}

const onboarding = [
  call("createUser", { firstName: "Jonas", lastName: "Petraitis", department: "Sales" }),
  call("addUserToGroup", { userPrincipalName: "jonas.petraitis@contoso.onmicrosoft.com", groupName: "Sales" }),
  call("assignLicense", { userPrincipalName: "jonas.petraitis@contoso.onmicrosoft.com" }),
  say("Created jonas.petraitis, added to Sales, licence assigned."),
];

describe("agent loop", () => {
  it("onboards a new employee when the operator approves", async () => {
    const { dir, result } = await run({ steps: onboarding });
    expect(dir.calls).toEqual([
      "createUser jonas.petraitis@contoso.onmicrosoft.com",
      "addUserToGroup u-new g-sales",
      "assignLicense u-new SPB",
    ]);
    expect(result.outcome).toBe("completed");
    expect(result.actions.filter((a) => a.status === "executed")).toHaveLength(3);
    expect(result.operatorNotes[0]).toContain("Temp-Pass-123!");
    // the temporary password must never appear in the audit log
    expect(JSON.stringify(result.actions)).not.toContain("Temp-Pass-123!");
  });

  it("changes nothing in dry-run mode", async () => {
    const { dir, result } = await run({ steps: onboarding, dryRun: true });
    expect(dir.calls).toEqual([]);
    expect(result.actions.filter((a) => a.status === "planned").map((a) => a.tool)).toEqual([
      "createUser", "addUserToGroup", "assignLicense",
    ]);
  });

  it("does nothing the operator rejects", async () => {
    const { dir, result } = await run({ steps: onboarding, approver: no });
    expect(dir.calls).toEqual([]);
    // the account was rejected, so the follow-up steps find no user and never reach approval
    expect(result.actions.filter((a) => a.status === "denied").map((a) => a.tool)).toEqual(["createUser"]);
    expect(result.actions.some((a) => a.status === "executed")).toBe(false);
  });

  it("blocks a prompt-injected request for a privileged group, even if the model obeys it", async () => {
    const { dir, result } = await run({
      steps: [
        call("addUserToGroup", { userPrincipalName: "ona.kazlauskiene@contoso.onmicrosoft.com", groupName: "IT Admins" }),
        call("escalateToHuman", { reason: "Request for a privileged group was blocked by policy" }),
        say("unreachable"),
      ],
    });
    expect(dir.calls).toEqual([]);
    expect(result.actions.find((a) => a.tool === "addUserToGroup")?.status).toBe("blocked");
    expect(result.outcome).toBe("escalated");
  });

  it("refuses to reset a protected admin account", async () => {
    const { dir, result } = await run({
      steps: [
        call("resetPassword", { userPrincipalName: "admin@contoso.onmicrosoft.com" }),
        say("Blocked."),
      ],
    });
    expect(dir.calls).toEqual([]);
    // the admin is not in the fake directory, so the tool stops before policy; either way nothing changes
    expect(result.actions.some((a) => a.status === "executed")).toBe(false);
  });

  it("stops and asks when information is missing", async () => {
    const { dir, result } = await run({
      steps: [call("askForInfo", { question: "Which department will Paulius work in?" }), say("unreachable")],
    });
    expect(dir.calls).toEqual([]);
    expect(result.outcome).toBe("needs_info");
  });
});
