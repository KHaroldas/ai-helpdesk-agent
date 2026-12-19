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
  mail?: string | null;
  department?: string | null;
  jobTitle?: string | null;
  accountEnabled?: boolean | null;
}

export interface DirectoryGroup {
  id: string;
  displayName: string;
}

const USER_FIELDS = "id,displayName,userPrincipalName,mail,department,jobTitle,accountEnabled";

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

  /**
   * All users in the tenant, following Graph's paging (@odata.nextLink).
   * Matching is then done in code, so "Kazlauskiene" finds "Kazlauskienė" - Graph's own
   * filters compare characters exactly. Capped for safety; large tenants would use $search instead.
   */
  async listAllUsers(max = 5000): Promise<DirectoryUser[]> {
    const users: DirectoryUser[] = [];
    let res = await this.graph.api("/users").select(USER_FIELDS).top(999).get();
    users.push(...res.value);
    while (res["@odata.nextLink"] && users.length < max) {
      res = await this.graph.api(res["@odata.nextLink"]).get();
      users.push(...res.value);
    }
    return users.slice(0, max);
  }

  async listGroups(): Promise<DirectoryGroup[]> {
    const res = await this.graph.api("/groups").select("id,displayName").top(999).get();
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

  private skuIds = new Map<string, string>();

  /** Looks up a licence's ID by its part number (e.g. "SPB" = Business Premium). Cached. */
  async getSkuId(skuPartNumber: string): Promise<string> {
    const key = skuPartNumber.toLowerCase();
    if (!this.skuIds.has(key)) {
      const skus = await this.graph.api("/subscribedSkus").select("skuId,skuPartNumber").get();
      for (const s of skus.value as { skuId: string; skuPartNumber: string }[]) {
        this.skuIds.set(s.skuPartNumber.toLowerCase(), s.skuId);
      }
    }
    const id = this.skuIds.get(key);
    if (!id) throw new Error(`Licence ${skuPartNumber} not found in this tenant`);
    return id;
  }

  async hasLicense(userId: string, skuPartNumber: string): Promise<boolean> {
    const skuId = await this.getSkuId(skuPartNumber);
    const user = await this.graph.api(`/users/${userId}`).select("assignedLicenses").get();
    return (user.assignedLicenses as { skuId: string }[]).some((l) => l.skuId === skuId);
  }

  async assignLicense(userId: string, skuPartNumber: string): Promise<void> {
    const skuId = await this.getSkuId(skuPartNumber);
    await this.graph.api(`/users/${userId}/assignLicense`).post({ addLicenses: [{ skuId, disabledPlans: [] }], removeLicenses: [] });
  }

  async removeLicense(userId: string, skuPartNumber: string): Promise<void> {
    const skuId = await this.getSkuId(skuPartNumber);
    await this.graph.api(`/users/${userId}/assignLicense`).post({ addLicenses: [], removeLicenses: [skuId] });
  }

  /** Offboarding step 1: the account can no longer sign in (it is kept, never deleted). */
  async blockSignIn(userId: string): Promise<void> {
    await this.graph.api(`/users/${userId}`).patch({ accountEnabled: false });
  }

  /** Offboarding step 2: sessions already open on phones and laptops are ended immediately. */
  async revokeSessions(userId: string): Promise<void> {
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
export type UpnFormat = "first.last" | "firstlast" | "f.last";

/**
 * Builds the sign-in name for a new employee in the company's existing format,
 * e.g. Rūta Vasiliauskaitė -> ruta.vasiliauskaite@ / rutavasiliauskaite@ / r.vasiliauskaite@
 */
export function makeUpn(firstName: string, lastName: string, domain: string, format: UpnFormat): string {
  const part = (s: string) =>
    s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const f = part(firstName);
  const l = part(lastName);
  if (!f || !l) throw new Error(`Cannot build a sign-in name from "${firstName} ${lastName}"`);
  const local = format === "firstlast" ? f + l : format === "f.last" ? `${f[0]}.${l}` : `${f}.${l}`;
  return `${local}@${domain}`;
}

/** Legacy helper used by the first (tool-calling) version; replaced by makeUpn. */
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
