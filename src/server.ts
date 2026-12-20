import { loadConfig } from "./config.js";
import { createModel } from "./llm.js";
import { createGraphClient } from "./graph/client.js";
import { Directory } from "./graph/directory.js";
import { AuditLog } from "./audit.js";
import { executeTicket, planTicket } from "./pipeline/pipeline.js";
import { createApp } from "./web/app.js";
import { entraAuth } from "./web/auth.js";
import { TicketStore } from "./web/store.js";

/** Starts the operator dashboard:  npm start  ->  http://localhost:3000 */
const cfg = loadConfig();
const baseUrl = `http://localhost:${cfg.PORT}`;
const dir = new Directory(createGraphClient(cfg), cfg);
const audit = new AuditLog();
const model = createModel(cfg);

const app = createApp({
  store: new TicketStore(),
  audit,
  plan: ({ id, text, requester }) => planTicket({ id, text, requester }, { model, dir, cfg, audit }),
  execute: (ticket, decision) => executeTicket(ticket, { dir, audit, approver: { decide: async () => decision } }),
  auth: entraAuth(cfg, baseUrl),
  tenantDomain: cfg.TENANT_DOMAIN,
  baseUrl,
  allowedHosts: [`localhost:${cfg.PORT}`, `127.0.0.1:${cfg.PORT}`],
});

app.listen(cfg.PORT, cfg.HOST, () => console.log(`Helpdesk dashboard: ${baseUrl}  (listening on ${cfg.HOST} only)`));
