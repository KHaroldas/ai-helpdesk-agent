import { describe, expect, it } from "vitest";
import { checkPlan, checkStep, type PolicySettings } from "../src/guardrails/policy.js";
import type { Step } from "../src/runbooks/types.js";
import { generateTemporaryPassword } from "../src/graph/directory.js";

const D = "kaminskaslab.onmicrosoft.com";
const p: PolicySettings = {
  tenantDomain: D,
  allowedGroups: ["Sales", "Marketing", "IT"],
  protectedUsers: [`admin@${D}`, `helpdesk@${D}`],
  licenseSku: "SPB",
  maxChangesPerTicket: 6,
};
const group = (displayName: string) => ({ id: "g", displayName });
const add = (displayName: string, target = `ona@${D}`): Step => ({ op: "addToGroup", target, userId: "u", group: group(displayName) });

describe("guardrails", () => {
  it("allows allow-listed groups, ignoring case", () => {
    expect(checkStep(add("sales"), p).allowed).toBe(true);
  });

  it.each(["IT Admins", "Global Administrators", "Security Readers", "Helpdesk Operators"])(
    "always refuses the privileged group %s, even if someone allow-lists it",
    (name) => expect(checkStep(add(name), { ...p, allowedGroups: [...p.allowedGroups, name] }).allowed).toBe(false),
  );

  it("refuses groups that are not on the allow-list", () => {
    expect(checkStep(add("Finance"), p).allowed).toBe(false);
  });

  it.each(["resetPassword", "blockSignIn", "revokeSessions"] as const)("protects admin and helpdesk accounts from %s", (op) => {
    for (const target of [`ADMIN@${D}`, `helpdesk@${D}`]) {
      expect(checkStep({ op, target, userId: "x" } as Step, p).allowed).toBe(false);
    }
  });

  it("refuses accounts outside the company domain", () => {
    expect(checkStep({ op: "resetPassword", target: "ceo@evil.com", userId: "x" }, p).allowed).toBe(false);
  });

  it("only manages the configured licence", () => {
    expect(checkStep({ op: "assignLicense", target: `ona@${D}`, userId: "u", sku: "E5" }, p).allowed).toBe(false);
  });

  it("blocks a whole runbook if any one step is not allowed", () => {
    const d = checkPlan({ runbook: "group_access", title: "x", steps: [add("Sales"), add("IT Admins")] }, p);
    expect(d).toMatchObject({ allowed: false });
  });
});

describe("temporary passwords", () => {
  it("are 16 characters with every character class", () => {
    const pw = generateTemporaryPassword();
    expect(pw).toHaveLength(16);
    for (const re of [/[A-Z]/, /[a-z]/, /[0-9]/, /[!@#$%*?]/]) expect(pw).toMatch(re);
  });
});
