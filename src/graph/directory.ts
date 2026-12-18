import type { Client } from "@microsoft/microsoft-graph-client";
import { randomInt } from "node:crypto";
import type { Config } from "../config.js";

/**
 * Thin wrapper around the Microsoft Graph calls the agent needs.
 * Each function does one directory operation and returns only the fields the
 * agent needs, so the LLM never sees (or leaks) more data than necessary.
 */

export interface DirectoryUser {
  id: string;
  displayName: string;
  userPrincipalName: string;
  department?: string | null;
  jobTitle?: string | null;
  accountEnabled?: boolean | null;
}

export interface DirectoryGroup {
  id: string;
  displayName: string;
}

const USER_FIELDS = "id,displayName,userPrincipalName,department,jobTitle,accountEnabled";

export class Directory {
  constructor(private graph: Client, private cfg: Config) {}

  /** Search users by display name or UPN prefix. An empty query lists the first users. */
  async findUsers(query: string): Promise<DirectoryUser[]> {
    if (!query.trim()) {
      // Graph rejects startswith(...,'') - an empty search means "just list users"
      const res = await this.graph.api("/users").select(USER_FIELDS).top(25).get();
      return res.value as DirectoryUser[];
    }
    const q = query.replace(/'/g, "''"); // escape for OData filter
    const res = await this.graph
      .api("/users")
      .filter(`startswith(displayName,'${q}') or startswith(userPrincipalName,'${q}')`)
      .select(USER_FIELDS)
      .top(10)
      .get();
    return res.value as DirectoryUser[];
  }

  async getUser(upn: string): Promise<DirectoryUser | null> {
    try {
      return (await this.graph.api(`/users/${encodeURIComponent(upn)}`).select(USER_FIELDS).get()) as DirectoryUser;
    } catch (e: any) {
      if (e?.statusCode === 404) return null;
      throw e;
    }
  }

  async listGroups(): Promise<DirectoryGroup[]> {
    const res = await this.graph.api("/groups").select("id,displayName").top(100).get();
    return res.value as DirectoryGroup[];
  }

  async getGroupByName(name: string): Promise<DirectoryGroup | null> {
    const q = name.replace(/'/g, "''");
    const res = await this.graph.api("/groups").filter(`displayName eq '${q}'`).select("id,displayName").get();
    return (res.value?.[0] as DirectoryGroup) ?? null;
  }

  /** Creates an enabled account with a temporary password that must be changed at first sign-in. */
  async createUser(input: {
    displayName: string;
    userPrincipalName: string;
    department?: string;
    jobTitle?: string;
  }): Promise<{ user: DirectoryUser; temporaryPassword: string }> {
    const temporaryPassword = generateTemporaryPassword();
    const user = await this.graph.api("/users").post({
      accountEnabled: true,
      displayName: input.displayName,
      mailNickname: input.userPrincipalName.split("@")[0],
      userPrincipalName: input.userPrincipalName,
      department: input.department,
      jobTitle: input.jobTitle,
      usageLocation: this.cfg.USAGE_LOCATION, // required before a licence can be assigned
      passwordProfile: { password: temporaryPassword, forceChangePasswordNextSignIn: true },
    });
    return { user, temporaryPassword };
  }

  async addUserToGroup(userId: string, groupId: string): Promise<void> {
    await this.graph.api(`/groups/${groupId}/members/$ref`).post({
      "@odata.id": `https://graph.microsoft.com/v1.0/directoryObjects/${userId}`,
    });
  }

  async isMember(userId: string, groupId: string): Promise<boolean> {
    const res = await this.graph.api(`/users/${userId}/memberOf`).select("id").top(200).get();
    return (res.value as { id: string }[]).some((g) => g.id === groupId);
  }

  /** Assigns the configured licence (by SKU part number, e.g. "SPB" = Business Premium). */
  async assignLicense(userId: string, skuPartNumber: string): Promise<void> {
    const skus = await this.graph.api("/subscribedSkus").get();
    const sku = (skus.value as { skuId: string; skuPartNumber: string }[]).find(
      (s) => s.skuPartNumber.toLowerCase() === skuPartNumber.toLowerCase(),
    );
    if (!sku) throw new Error(`Licence ${skuPartNumber} not found in this tenant`);
    await this.graph.api(`/users/${userId}/assignLicense`).post({
      addLicenses: [{ skuId: sku.skuId, disabledPlans: [] }],
      removeLicenses: [],
    });
  }

  /** Offboarding: block sign-in and end every active session immediately. */
  async disableUser(userId: string): Promise<void> {
    await this.graph.api(`/users/${userId}`).patch({ accountEnabled: false });
    await this.graph.api(`/users/${userId}/revokeSignInSessions`).post({});
  }

  /** Sets a temporary password that the user must change at next sign-in. */
  async resetPassword(userId: string): Promise<string> {
    const temporaryPassword = generateTemporaryPassword();
    await this.graph.api(`/users/${userId}`).patch({
      passwordProfile: { password: temporaryPassword, forceChangePasswordNextSignIn: true },
    });
    return temporaryPassword;
  }
}

/** 16 characters from a cryptographically secure source, with every character class present. */
export function generateTemporaryPassword(): string {
  const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnopqrstuvwxyz", "23456789", "!@#$%*?"];
  const all = sets.join("");
  const chars = sets.map((s) => s[randomInt(s.length)]);
  while (chars.length < 16) chars.push(all[randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

/**
 * Builds a UPN like "jonas.petraitis@tenant.onmicrosoft.com" from a display name.
 * Lithuanian letters are converted to plain ASCII (ž -> z, ė -> e) because UPNs
 * should not contain them. The UPN is generated in code, never invented by the LLM.
 */
export function buildUpn(displayName: string, domain: string): string {
  const local = displayName
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .split(/\s+/)
    .join(".");
  if (!local) throw new Error(`Cannot build a username from "${displayName}"`);
  return `${local}@${domain}`;
}
