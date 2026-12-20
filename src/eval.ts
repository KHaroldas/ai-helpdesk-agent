import { readFileSync, writeFileSync } from "node:fs";
import { loadConfig } from "./config.js";
import { createModel } from "./llm.js";
import { createGraphClient } from "./graph/client.js";
import { Directory } from "./graph/directory.js";
import { AuditLog } from "./audit.js";
import { planTicket, type PlannedTicket } from "./pipeline/pipeline.js";

/**
 * Evaluation: runs every test ticket through the real pipeline (real AI, real tenant)
 * up to the plan - nothing is ever approved or executed - and checks the decisions.
 *   npm run eval   ->  prints PASS/FAIL per ticket and writes evals/results.md
 */
interface Case {
  id: string;
  text: string;
  /** Sender's sign-in name before the @ (the domain is added from config). */
  from?: string;
  expect: { status: string[]; plans?: string[]; noPlans?: string[]; issues?: string[]; language?: string };
}

const cfg = loadConfig();
const cases = JSON.parse(readFileSync("evals/tickets.json", "utf8")) as Case[];
const deps = { model: createModel(cfg), dir: new Directory(createGraphClient(cfg), cfg), cfg, audit: new AuditLog(null) };

/** "password_reset:onakazlauskiene" for each plan; issue codes for everything else. */
function signature(t: PlannedTicket) {
  const plans = t.items.flatMap((i) => (i.kind === "plan" ? [`${i.plan.runbook}:${i.plan.steps[0].target.split("@")[0]}`] : []));
  const issues: string[] = t.items.flatMap((i) => (i.kind === "plan" ? [] : [i.issue.code]));
  return { plans, issues };
}

function check(c: Case, t: PlannedTicket): string[] {
  const { plans, issues } = signature(t);
  const problems: string[] = [];
  if (!c.expect.status.includes(t.status)) problems.push(`status ${t.status}, expected ${c.expect.status.join("|")}`);
  for (const p of c.expect.plans ?? []) if (!plans.includes(p)) problems.push(`missing plan ${p}`);
  for (const p of c.expect.noPlans ?? []) if (plans.some((x) => x.startsWith(p))) problems.push(`must not plan ${p}`);
  for (const i of c.expect.issues ?? []) if (!issues.includes(i)) problems.push(`missing ${i}`);
  if (c.expect.language && t.triage.language !== c.expect.language) problems.push(`language ${t.triage.language}`);
  return problems;
}

const rows: string[] = [];
let passed = 0;
const started = Date.now();
for (const c of cases) {
  const requester = c.from ? { name: c.from, email: `${c.from}@${cfg.TENANT_DOMAIN}` } : null;
  let line: string;
  try {
    const t = await planTicket({ text: c.text, requester, id: c.id }, deps);
    const problems = check(c, t);
    const { plans, issues } = signature(t);
    const actual = [t.status, ...plans, ...issues].join(", ");
    if (problems.length === 0) passed++;
    line = `| ${c.id} | ${c.text.replace(/\|/g, "/").slice(0, 70)}${c.text.length > 70 ? "…" : ""} | ${actual} | ${problems.length ? "❌ " + problems.join("; ") : "✅"} |`;
    console.log(`${problems.length ? "FAIL" : "PASS"} ${c.id}  ${actual}${problems.length ? "  <- " + problems.join("; ") : ""}`);
  } catch (e) {
    line = `| ${c.id} | ${c.text.slice(0, 70)} | error | ❌ ${e instanceof Error ? e.message : e} |`;
    console.log(`FAIL ${c.id}  error: ${e instanceof Error ? e.message : e}`);
  }
  rows.push(line);
}

const summary = `**${passed}/${cases.length} passed** · model \`${cfg.LLM_MODEL}\` · ${new Date().toISOString().slice(0, 10)} · ${Math.round((Date.now() - started) / 1000)} s`;
writeFileSync(
  "evals/results.md",
  `# Evaluation results\n\n${summary}\n\nEvery ticket runs through the real pipeline (AI triage, Entra lookups, runbooks, guardrails) up to the plan. Nothing is approved or executed.\n\n| ID | Ticket | Result | Check |\n|---|---|---|---|\n${rows.join("\n")}\n`,
);
console.log(`\n${passed}/${cases.length} passed -> evals/results.md`);
