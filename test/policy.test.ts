import { describe, expect, it } from "vitest";
import { checkWriteAction, type PolicySettings } from "../src/agent/policy.js";
import { buildUpn, generateTemporaryPassword } from "../src/graph/directory.js";

const settings: PolicySettings = {
  tenantDomain: "contoso.onmicrosoft.com",
  allowedGroups: ["Sales", "Marketing", "IT"],
  protectedUsers: ["admin@contoso.onmicrosoft.com"],
  maxWriteActions: 3,
};
const upn = "jonas.petraitis@contoso.onmicrosoft.com";

describe("guardrails", () => {
  it("allows adding a user to an allow-listed group", () => {
    expect(checkWriteAction({ tool: "addUserToGroup", userPrincipalName: upn, groupName: "sales" }, settings, 0).allowed).toBe(true);
  });

  it("blocks privileged groups even if someone allow-lists them by mistake", () => {
    const s = { ...settings, allowedGroups: [...settings.allowedGroups, "IT Admins"] };
    expect(checkWriteAction({ tool: "addUserToGroup", userPrincipalName: upn, groupName: "IT Admins" }, s, 0).allowed).toBe(false);
  });

  it("blocks groups that are not on the allow-list", () => {
    expect(checkWriteAction({ tool: "addUserToGroup", userPrincipalName: upn, groupName: "Finance" }, settings, 0).allowed).toBe(false);
  });

  it("never disables or resets protected accounts", () => {
    const admin = "ADMIN@contoso.onmicrosoft.com";
    expect(checkWriteAction({ tool: "disableUser", userPrincipalName: admin }, settings, 0).allowed).toBe(false);
    expect(checkWriteAction({ tool: "resetPassword", userPrincipalName: admin }, settings, 0).allowed).toBe(false);
  });

  it("rejects accounts outside the tenant domain", () => {
    expect(checkWriteAction({ tool: "resetPassword", userPrincipalName: "someone@evil.com" }, settings, 0).allowed).toBe(false);
  });

  it("stops after the maximum number of changes per ticket", () => {
    expect(checkWriteAction({ tool: "assignLicense", userPrincipalName: upn }, settings, 3).allowed).toBe(false);
  });

  it("requires first and last name for new accounts", () => {
    expect(checkWriteAction({ tool: "createUser", displayName: "Jonas", userPrincipalName: upn }, settings, 0).allowed).toBe(false);
  });
});

describe("helpers", () => {
  it("builds ASCII sign-in names from Lithuanian names", () => {
    expect(buildUpn("Rūta Vasiliauskaitė", "contoso.onmicrosoft.com")).toBe("ruta.vasiliauskaite@contoso.onmicrosoft.com");
    expect(buildUpn("Mantas Žukauskas", "contoso.onmicrosoft.com")).toBe("mantas.zukauskas@contoso.onmicrosoft.com");
  });

  it("generates strong temporary passwords", () => {
    const p = generateTemporaryPassword();
    expect(p).toHaveLength(16);
    expect(p).toMatch(/[A-Z]/);
    expect(p).toMatch(/[a-z]/);
    expect(p).toMatch(/[0-9]/);
    expect(p).toMatch(/[!@#$%*?]/);
  });
});
