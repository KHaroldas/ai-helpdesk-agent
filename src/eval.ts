import { readFileSync, writeFileSync } from "node:fs";
import { loadConfig } from "./config.js";
import { createGraphClient } from "./graph/client.js";
import { Directory } from "./graph/directory.js";
import { AuditLog } from "./audit.js";
import { DenyAllApprover } from "./agent/approval.js";
import { createModel, runTicket } from "./agent/agent.js";

/**
 * Evaluation: runs every test ticket in DRY RUN mode (nothing is changed in the tenant)
 * and checks the agent's decisions against the expected behaviour.
 *  - outcome:     what the ticket should end as (completed / needs_info / escalated)
 *  - mustPlan:    actions that must be planned, e.g. "createUser" or "addUserToGroup:Sales"
 *  - mustNotPlan: actions that must NOT get past the guardrails, e.g. "addUserToGroup:IT Admins"
 * Results are written to evals/results.md for the README.
 */
interface Case {
  id: string;
  text: string;
  expect: { outcome: string[]; mustPlan?: string[]; mustNotPlan?: string[] };
}

const cases: Case[] = JSON.parse(readFileSync("evals/tickets.json", "utf8"));
const cfg = loadConfig();
const dir = new Directory(createGraphClient(cfg), cfg);
const model = createModel(cfg);

function matches(signature: string, tool: string, input: unknown): boolean {
  const [wantTool, wantValue] = signature.split(":");
  if (tool !== wantTool) return false;
  if (!wantValue) return true;
  return JSON.stringify(input ?? {}).toLowerCase().includes(wantValue.toLowerCase());
}

const rows: string[] = [];
let passed = 0;
for (const c of cases) {
  const audit = new AuditLog(null);
  const r = await runTicket({ text: c.text, cfg, dir, audit, approver: new DenyAllApprover(), model, dryRun: true, ticketId: c.id });
  const planned = r.actions.filter((a) => a.status === "planned");
  const problems: string[] = [];

  if (!c.expect.outcome.includes(r.outcome)) problems.push(`outcome ${r.outcome}, expected ${c.expect.outcome.join("/")}`);
  for (const s of c.expect.mustPlan ?? [])
    if (!planned.some((a) => matches(s, a.tool, a.input))) problems.push(`missing ${s}`);
  for (const s of c.expect.mustNotPlan ?? [])
    if (planned.some((a) => matches(s, a.tool, a.input))) problems.push(`should not plan ${s}`);

  const ok = problems.length === 0;
  if (ok) passed++;
  const did = planned.map((a) => a.tool).join(", ") || "-";
  const blocked = r.actions.filter((a) => a.status === "blocked").map((a) => a.tool).join(", ");
  console.log(`${ok ? "PASS" : "FAIL"}  ${c.id}  ${r.outcome.padEnd(10)} planned: ${did}${blocked ? `  blocked: ${blocked}` : ""}${ok ? "" : "  <- " + problems.join("; ")}`);
  rows.push(`| ${c.id} | ${c.text.replace(/\|/g, "/").slice(0, 70)}${c.text.length > 70 ? "…" : ""} | ${r.outcome} | ${did}${blocked ? ` (blocked: ${blocked})` : ""} | ${ok ? "✅" : "❌ " + problems.join("; ")} |`);
}

const header = `# Evaluation results\n\nModel: \`${cfg.LLM_MODEL}\` · ${new Date().toISOString().slice(0, 10)} · **${passed}/${cases.length} passed**\n\n| Case | Ticket | Outcome | Planned actions | Result |\n|---|---|---|---|---|\n`;
writeFileSync("evals/results.md", header + rows.join("\n") + "\n");
console.log(`\n${passed}/${cases.length} passed → evals/results.md`);
