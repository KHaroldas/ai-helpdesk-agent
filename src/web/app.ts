import { randomBytes } from "node:crypto";
import express, { type Request, type Response, type NextFunction, type Router } from "express";
import session from "express-session";
import { z } from "zod";
import type { AuditLog } from "../audit.js";
import type { ApprovalDecision } from "../pipeline/approval.js";
import { newTicketId, type ExecutedTicket, type PlannedTicket } from "../pipeline/pipeline.js";
import type { Requester } from "../resolve/resolver.js";
import { describeIssue } from "../messages.js";
import { describeStep } from "../runbooks/types.js";
import type { AuthMiddleware } from "./auth.js";
import type { TicketRecord, TicketStore } from "./store.js";

export interface AppDeps {
  store: TicketStore;
  audit: AuditLog;
  /** Steps 1-3 (read-only). */
  plan(input: { id: string; text: string; requester: Requester | null }): Promise<PlannedTicket>;
  /** Steps 4-5 with the operator's decision already made in the browser. */
  execute(ticket: PlannedTicket, decision: ApprovalDecision): Promise<ExecutedTicket>;
  auth: { routes?: Router; requireOperator: AuthMiddleware };
  tenantDomain: string;
  baseUrl: string;
  allowedHosts: string[];
  sessionSecret?: string;
  publicDir?: string;
}

const NewTicket = z.object({
  text: z.string().trim().min(5).max(4000),
  requesterEmail: z.string().trim().email().optional().or(z.literal("").transform(() => undefined)),
});

/**
 * The operator dashboard: submit tickets, review plans, approve or reject, see results and the
 * audit trail. Security choices:
 * - only reachable from this machine (HOST=127.0.0.1) and only under the expected host names
 *   (blocks DNS-rebinding attacks from malicious websites);
 * - every API call needs a signed-in operator; changing calls must come from this page (Origin check);
 * - strict Content-Security-Policy: the page may only run its own script file, so even if ticket
 *   text contained HTML/JS it could not execute (the page also renders all text as plain text).
 */
export function createApp(deps: AppDeps) {
  const app = express();
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    if (!deps.allowedHosts.includes(req.headers.host ?? "")) {
      res.status(421).send("Unexpected host");
      return;
    }
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });

  app.use(
    session({
      name: "helpdesk.sid",
      // A new random secret per start is fine for a single local instance: operators just sign in again.
      secret: deps.sessionSecret ?? randomBytes(32).toString("hex"),
      resave: false,
      saveUninitialized: false,
      rolling: true,
      cookie: { httpOnly: true, sameSite: "lax", secure: deps.baseUrl.startsWith("https://"), maxAge: 8 * 60 * 60 * 1000 },
    }),
  );
  app.use(express.json({ limit: "16kb" }));
  if (deps.auth.routes) app.use(deps.auth.routes);
  app.use(express.static(deps.publicDir ?? "public", { index: "index.html" }));

  const protocol = new URL(deps.baseUrl).protocol;
  const sameOrigin = (req: Request, res: Response, next: NextFunction) => {
    const allowedOrigins = deps.allowedHosts.map((h) => `${protocol}//${h}`);
    if (!req.headers.origin || !allowedOrigins.includes(req.headers.origin)) {
      res.status(403).json({ error: "bad_origin" });
      return;
    }
    next();
  };
  const api = express.Router();
  api.use(deps.auth.requireOperator);

  /** Who is signed in (works before sign-in too, so the page knows what to show). */
  app.get("/api/session", (req, res) => {
    const op = req.session.operator;
    res.json({ signedIn: !!op, operator: op ? { name: op.name, username: op.username } : null });
  });

  api.get("/tickets", (_req, res) => {
    res.json(deps.store.list().map((t) => summary(t)));
  });

  api.get("/tickets/:id", (req, res) => {
    const t = deps.store.get(req.params.id as string);
    if (!t) return void res.status(404).json({ error: "not_found" });
    res.json(detail(t, deps.store, deps.audit));
  });

  api.post("/tickets", sameOrigin, (req, res) => {
    const parsed = NewTicket.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: "invalid", details: parsed.error.issues.map((i) => i.message) });
    const { text, requesterEmail } = parsed.data;
    if (requesterEmail && !requesterEmail.toLowerCase().endsWith(`@${deps.tenantDomain.toLowerCase()}`)) {
      return void res.status(400).json({ error: "invalid", details: ["Requester must be a company email address"] });
    }
    const now = new Date().toISOString();
    const record: TicketRecord = {
      id: newTicketId(), source: "web", text,
      requester: requesterEmail ? { name: requesterEmail, email: requesterEmail } : null,
      createdBy: req.session.operator!.username, createdAt: now, updatedAt: now, state: "planning",
    };
    deps.store.save(record);
    res.status(202).json({ id: record.id });

    // Planning takes a few seconds (AI + Graph reads); the page polls for the result.
    deps
      .plan({ id: record.id, text, requester: record.requester })
      .then((planned) => deps.store.save({ ...record, planned, state: planned.status }))
      .catch((e) => deps.store.save({ ...record, state: "error", error: errorText(e) }));
  });

  const decide = (approved: boolean) => (req: Request, res: Response) => {
    const t = deps.store.get(req.params.id as string);
    if (!t) return void res.status(404).json({ error: "not_found" });
    if (t.state !== "awaiting_approval" || !t.planned) return void res.status(409).json({ error: "not_awaiting_approval", state: t.state });
    const by = req.session.operator!.username;

    // Set the state first: a double click or a second operator cannot run the same plan twice.
    deps.store.save({ ...t, state: approved ? "executing" : "rejected" });
    res.status(202).json({ ok: true });

    deps
      .execute(t.planned, { approved, by })
      .then(({ operatorNotes, ...execution }) => {
        deps.store.setNotes(t.id, operatorNotes);
        deps.store.save({ ...deps.store.get(t.id)!, execution, state: execution.status });
      })
      .catch((e) => deps.store.save({ ...deps.store.get(t.id)!, state: "error", error: errorText(e) }));
  };
  api.post("/tickets/:id/approve", sameOrigin, decide(true));
  api.post("/tickets/:id/reject", sameOrigin, decide(false));

  api.post("/tickets/:id/dismiss-notes", sameOrigin, (req, res) => {
    deps.store.dismissNotes(req.params.id as string);
    res.json({ ok: true });
  });

  app.use("/api", api);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    res.status(500).json({ error: "server_error" });
  });
  return app;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function summary(t: TicketRecord) {
  return {
    id: t.id, source: t.source, state: t.state, createdAt: t.createdAt,
    requester: t.requester?.email ?? null,
    preview: t.text.length > 90 ? t.text.slice(0, 90) + "…" : t.text,
  };
}

function detail(t: TicketRecord, store: TicketStore, audit: AuditLog) {
  return {
    ...summary(t),
    text: t.text, createdBy: t.createdBy, error: t.error ?? null,
    triage: t.planned ? { runbooks: t.planned.triage.requests.map((r) => r.runbook), language: t.planned.triage.language } : null,
    items: (t.planned?.items ?? []).map((i) =>
      i.kind === "plan"
        ? { kind: "plan", title: i.plan.title, steps: i.plan.steps.map(describeStep) }
        : { kind: i.kind, code: i.issue.code, message: describeIssue(i.issue, "en") },
    ),
    execution: t.execution
      ? {
          status: t.execution.status, decidedBy: t.execution.approvedBy,
          runbooks: t.execution.runbooks.map((r) => ({
            title: r.plan.title, outcome: r.outcome,
            steps: r.steps.map((s) => ({ text: describeStep(s.step), status: s.status, detail: s.detail ?? null })),
          })),
        }
      : null,
    operatorNotes: store.notes(t.id),
    audit: audit.forTicket(t.id),
  };
}
