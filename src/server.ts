import { loadConfig } from "./config.js";
import { createModel } from "./llm.js";
import { createGraphClient } from "./graph/client.js";
import { Directory } from "./graph/directory.js";
import { AuditLog } from "./audit.js";
import { executeTicket, planTicket } from "./pipeline/pipeline.js";
import { TicketService } from "./tickets/service.js";
import { TicketStore } from "./tickets/store.js";
import { GraphMailbox } from "./mail/mailbox.js";
import { MailIntake } from "./mail/intake.js";
import { createApp } from "./web/app.js";
import { entraAuth } from "./web/auth.js";

/** Starts the operator dashboard (and email intake, if HELPDESK_MAILBOX is set):  npm start */
const cfg = loadConfig();
const baseUrl = `http://localhost:${cfg.PORT}`;
const graph = createGraphClient(cfg);
const dir = new Directory(graph, cfg);
const audit = new AuditLog();
const model = createModel(cfg);
let intake: MailIntake | null = null;

const tickets = new TicketService({
  store: new TicketStore(),
  plan: ({ id, text, requester }) => planTicket({ id, text, requester }, { model, dir, cfg, audit }),
  execute: (ticket, decision) => executeTicket(ticket, { dir, audit, approver: { decide: async () => decision } }),
  notify: (t, event) => intake?.notify(t, event) ?? Promise.resolve(),
});

if (cfg.HELPDESK_MAILBOX) {
  intake = new MailIntake({ mailbox: new GraphMailbox(graph, cfg.HELPDESK_MAILBOX), tickets, audit, tenantDomain: cfg.TENANT_DOMAIN, mailboxAddress: cfg.HELPDESK_MAILBOX });
  const check = () => intake!.poll().catch((e) => console.error("Mailbox check failed:", e instanceof Error ? e.message : e));
  check();
  setInterval(check, cfg.MAIL_POLL_SECONDS * 1000);
}

const app = createApp({
  tickets,
  audit,
  auth: entraAuth(cfg, baseUrl),
  tenantDomain: cfg.TENANT_DOMAIN,
  baseUrl,
  allowedHosts: [`localhost:${cfg.PORT}`, `127.0.0.1:${cfg.PORT}`],
});

app.listen(cfg.PORT, cfg.HOST, () => {
  console.log(`Helpdesk dashboard: ${baseUrl}  (listening on ${cfg.HOST} only)`);
  console.log(intake ? `Email intake: ${cfg.HELPDESK_MAILBOX}, checked every ${cfg.MAIL_POLL_SECONDS}s` : "Email intake: off (set HELPDESK_MAILBOX to enable)");
});
