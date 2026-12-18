import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { loadConfig } from "./config.js";
import { createGraphClient } from "./graph/client.js";
import { Directory } from "./graph/directory.js";
import { AuditLog } from "./audit.js";
import { ConsoleApprover } from "./agent/approval.js";
import { createModel, runTicket } from "./agent/agent.js";

/**
 * Usage:
 *   npm run ticket -- "Jonas Petraitis starts in Sales on Monday"           (real run, asks for approval)
 *   npm run ticket -- --dry-run "Jonas Petraitis starts in Sales on Monday" (plans only, changes nothing)
 *   npm run ticket                                                           (type the ticket interactively)
 */
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
let text = args.filter((a) => a !== "--dry-run").join(" ").trim();

if (!text) {
  const rl = createInterface({ input: stdin, output: stdout });
  text = (await rl.question("Ticket text: ")).trim();
  rl.close();
}
if (!text) process.exit(0);

const cfg = loadConfig();
const result = await runTicket({
  text,
  cfg,
  dir: new Directory(createGraphClient(cfg), cfg),
  audit: new AuditLog(),
  approver: new ConsoleApprover(),
  model: createModel(cfg),
  dryRun,
});

const icon: Record<string, string> = {
  read: "·", planned: "○", executed: "✔", blocked: "⛔", denied: "✖", failed: "!", asked_for_info: "?", escalated: "↑",
};
console.log(`\n=== ${result.ticketId} ${dryRun ? "(DRY RUN) " : ""}→ ${result.outcome.toUpperCase()} ===`);
for (const a of result.actions) {
  if (a.status === "read") continue;
  console.log(`  ${icon[a.status] ?? "-"} ${a.status.padEnd(14)} ${a.tool.padEnd(16)} ${a.detail ?? ""}`);
}
console.log(`\n${result.summary}`);
if (result.operatorNotes.length) {
  console.log("\n--- For the operator only (not logged) ---");
  for (const n of result.operatorNotes) console.log("  " + n);
}
