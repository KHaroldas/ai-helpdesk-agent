import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { loadConfig } from "./config.js";
import { createModel } from "./agent/agent.js";
import { triageTicket } from "./triage/triage.js";

/**
 * Try the AI triage on its own: prints exactly what the model decided for a ticket.
 * Nothing touches Entra ID here.
 *   npm run triage -- "Tomas Petrauskas left today, please remove his access"
 *   npm run triage -- --from "Ona Kazlauskienė <onakazlauskiene@kaminskaslab.onmicrosoft.com>" "I forgot my password"
 */
const cfg = loadConfig();
const args = process.argv.slice(2);

let requester: { name: string; email: string } | null = null;
const fromIdx = args.indexOf("--from");
if (fromIdx >= 0) {
  const m = /^(.*)<(.+)>$/.exec(args[fromIdx + 1] ?? "");
  requester = m ? { name: m[1].trim(), email: m[2].trim() } : null;
  args.splice(fromIdx, 2);
}

let text = args.join(" ").trim();
if (!text) {
  const rl = createInterface({ input: stdin, output: stdout });
  text = await rl.question("Ticket text: ");
  rl.close();
}

const started = Date.now();
const triage = await triageTicket(createModel(cfg), { text, requester });
console.log(JSON.stringify(triage, null, 2));
console.log(`\n(model ${cfg.LLM_MODEL}, ${Date.now() - started} ms)`);
