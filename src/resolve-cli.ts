import { loadConfig } from "./config.js";
import { createModel } from "./agent/agent.js";
import { createGraphClient } from "./graph/client.js";
import { Directory } from "./graph/directory.js";
import { triageTicket } from "./triage/triage.js";
import { resolveTicket, type Requester } from "./resolve/resolver.js";
import type { ResolvedRequest } from "./resolve/types.js";

/**
 * Phase 2 check: triage + resolve against the real tenant. Reads only - nothing is changed.
 *   npm run resolve -- "Tomas Petrauskas left today"
 *   npm run resolve -- --from "Ona Kazlauskienė <onakazlauskiene@kaminskaslab.onmicrosoft.com>" "I forgot my password"
 */
const cfg = loadConfig();
const args = process.argv.slice(2);
let requester: Requester | null = null;
const fromIdx = args.indexOf("--from");
if (fromIdx >= 0) {
  const m = /^(.*)<(.+)>$/.exec(args[fromIdx + 1] ?? "");
  requester = m ? { name: m[1].trim(), email: m[2].trim() } : null;
  args.splice(fromIdx, 2);
}
const text = args.join(" ").trim();
if (!text) throw new Error('Usage: npm run resolve -- [--from "Name <email>"] "ticket text"');

const triage = await triageTicket(createModel(cfg), { text, requester });
console.log(`Triage: ${triage.requests.map((r) => r.runbook).join(", ")} (language: ${triage.language})`);
if (triage.suspicious) console.log(`⚠ Suspicious: ${triage.suspiciousReason} -> whole ticket goes to a human`);

const resolved = await resolveTicket(triage, new Directory(createGraphClient(cfg), cfg), cfg, requester);

const show = (r: ResolvedRequest) => {
  if (r.kind === "question") return `? QUESTION  ${r.runbook}: ${r.issue.code} ${JSON.stringify(r.issue.params)}`;
  if (r.kind === "escalate") return `↑ ESCALATE  ${r.runbook}: ${r.issue.code} ${JSON.stringify(r.issue.params)}`;
  switch (r.runbook) {
    case "onboarding":
      return `✔ READY     onboarding: create ${r.newUser.displayName} <${r.newUser.userPrincipalName}>, group ${r.group.displayName}`;
    case "group_access":
      return `✔ READY     group_access: ${r.user.displayName} <${r.user.userPrincipalName}> -> ${r.group.displayName}`;
    default:
      return `✔ READY     ${r.runbook}: ${r.user.displayName} <${r.user.userPrincipalName}>`;
  }
};
console.log("\nResolved:");
resolved.forEach((r) => console.log("  " + show(r)));
