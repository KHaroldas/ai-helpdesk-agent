import { loadConfig } from "./config.js";
import { createModel } from "./llm.js";
import { createGraphClient } from "./graph/client.js";
import { Directory } from "./graph/directory.js";
import { AuditLog } from "./audit.js";
import { ConsoleApprover } from "./pipeline/approval.js";
import { executeTicket, planTicket } from "./pipeline/pipeline.js";
import type { Requester } from "./resolve/resolver.js";
import { describeStep } from "./runbooks/types.js";

/**
 * Run one ticket through the whole pipeline from the terminal.
 *   npm run ticket -- --dry-run "Tomas Petrauskas left today"        (plan only, nothing changes)
 *   npm run ticket -- --from "Name <email>" "I forgot my password"   (plan, approve, execute)
 */
const cfg = loadConfig();
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
let requester: Requester | null = null;
const fromIdx = args.indexOf("--from");
if (fromIdx >= 0) {
  const m = /^(.*)<(.+)>$/.exec(args[fromIdx + 1] ?? "");
  requester = m ? { name: m[1].trim(), email: m[2].trim() } : null;
  args.splice(fromIdx, 2);
}
const text = args.filter((a) => a !== "--dry-run").join(" ").trim();
if (!text) throw new Error('Usage: npm run ticket -- [--dry-run] [--from "Name <email>"] "ticket text"');

const dir = new Directory(createGraphClient(cfg), cfg);
const audit = new AuditLog();

const ticket = await planTicket({ text, requester }, { model: createModel(cfg), dir, cfg, audit });

console.log(`\nTicket ${ticket.id} -> ${ticket.status.toUpperCase()}`);
for (const item of ticket.items) {
  if (item.kind === "plan") {
    console.log(`  ✔ ${item.plan.title}`);
    item.plan.steps.forEach((s) => console.log(`      - ${describeStep(s)}`));
  } else {
    const icon = item.kind === "question" ? "?" : item.issue.code === "BLOCKED_BY_POLICY" ? "⛔" : "↑";
    console.log(`  ${icon} ${item.kind.toUpperCase()} (${item.runbook}): ${item.issue.code} ${JSON.stringify(item.issue.params)}`);
  }
}

if (ticket.status !== "awaiting_approval") {
  console.log("\nNothing to execute.");
} else if (dryRun) {
  console.log("\nDry run: nothing was changed.");
} else {
  const result = await executeTicket(ticket, { dir, approver: new ConsoleApprover(), audit });
  console.log(`\nResult: ${result.status.toUpperCase()} (decided by ${result.approvedBy})`);
  const icons = { executed: "✔", skipped: "·", failed: "✖", not_run: "-" } as const;
  for (const rb of result.runbooks) {
    console.log(`  ${rb.plan.title}: ${rb.outcome}`);
    rb.steps.forEach((s) => console.log(`      ${icons[s.status]} ${s.status.padEnd(8)} ${describeStep(s.step)}${s.detail ? ` (${s.detail})` : ""}`));
  }
  if (result.operatorNotes.length) {
    console.log("\nFor the operator only (never logged, never emailed):");
    result.operatorNotes.forEach((n) => console.log("  " + n));
  }
}
console.log(`\nAudit log: audit/audit.jsonl (${audit.forTicket(ticket.id).length} entries for this ticket)`);
