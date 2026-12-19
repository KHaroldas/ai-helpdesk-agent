import type { DirectoryGroup, DirectoryUser } from "../graph/directory.js";
import { normalize, tokens } from "../util/text.js";

/**
 * Pure matching functions (no Graph calls), so they are easy to test.
 */

/**
 * Finds users matching what was written in the ticket.
 * - an email / sign-in name must match exactly;
 * - a name matches when every written word is a word of the display name,
 *   ignoring case and Lithuanian letters: "tomas", "Petrauskas", "Ona Kazlauskiene" all work.
 */
export function matchUsers(query: string, users: DirectoryUser[]): DirectoryUser[] {
  const q = normalize(query);
  if (q.includes("@")) {
    return users.filter((u) => normalize(u.userPrincipalName) === q || (u.mail && normalize(u.mail) === q));
  }
  const words = tokens(query);
  if (words.length === 0) return [];
  return users.filter((u) => {
    const nameWords = tokens(u.displayName);
    return words.every((w) => nameWords.includes(w));
  });
}

/** Exact group name, ignoring case and accents ("it admins" = "IT Admins"). */
export function matchGroup(name: string, groups: DirectoryGroup[]): DirectoryGroup | null {
  const n = normalize(name);
  return groups.find((g) => normalize(g.displayName) === n) ?? null;
}

/** Words people add to department names that are not part of the group name. */
const FILLER = new Set(["team", "department", "dept", "skyrius", "skyriuje", "komanda", "the"]);

/** Maps a written department ("the sales team") to one of the department groups ("Sales"). */
export function departmentToGroup(department: string, groups: DirectoryGroup[], departmentGroups: string[]): DirectoryGroup | null {
  const wanted = tokens(department).filter((w) => !FILLER.has(w)).join(" ");
  const allowed = departmentGroups.find((d) => normalize(d) === wanted);
  return allowed ? matchGroup(allowed, groups) : null;
}

export const describeUser = (u: DirectoryUser) => `${u.displayName} <${u.userPrincipalName}>`;
