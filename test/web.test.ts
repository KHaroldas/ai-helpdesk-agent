import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as httpRequest, type Server } from "node:http";
import express from "express";
import { createApp } from "../src/web/app.js";
import { requireRole } from "../src/web/auth.js";
import { TicketStore } from "../src/tickets/store.js";
import { TicketService } from "../src/tickets/service.js";
import { AuditLog } from "../src/audit.js";
import type { PlannedTicket } from "../src/pipeline/pipeline.js";

/**
 * The dashboard's HTTP layer with a fake planner/executor and a test-only sign-in route.
 * Real Entra sign-in is replaced, but the real role check (requireRole) is used.
 */
const ROLE = "Helpdesk.Operator";
const dataFile = join(mkdtempSync(join(tmpdir(), "helpdesk-")), "tickets.json");
let server: Server;
let base = "";
let host = "";
const allowedHosts: string[] = [];

const planned = (id: string): PlannedTicket => ({
  id, text: "x", requester: null, status: "awaiting_approval",
  triage: { requests: [], language: "en", suspicious: false, suspiciousReason: null },
  items: [{ kind: "plan", plan: { runbook: "password_reset", title: "Reset password for Ona", steps: [{ op: "resetPassword", target: "ona@contoso.com", userId: "u1" }] } }],
});

beforeAll(async () => {
  const testAuth = express.Router();
  testAuth.get("/test/login", (req, res) => {
    req.session.operator = { name: "Test", username: "op@contoso.com", roles: req.query.role === "none" ? [] : [ROLE] };
    res.json({ ok: true });
  });
  const app = createApp({
    tickets: new TicketService({
      store: new TicketStore(dataFile),
      plan: async ({ id }) => planned(id),
      execute: async (_t, d) => ({ status: d.approved ? "completed" : "rejected", approvedBy: d.by, runbooks: [], operatorNotes: d.approved ? ["Temporary password for ona@contoso.com: Secret-123!"] : [] }),
    }),
    audit: new AuditLog(null),
    auth: { routes: testAuth, requireOperator: requireRole(ROLE) },
    tenantDomain: "contoso.com",
    baseUrl: "http://localhost:0",
    allowedHosts, // filled in after listen, when the port is known
    publicDir: "public",
  });
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  const port = (server.address() as { port: number }).port;
  host = `localhost:${port}`;
  base = `http://${host}`;
  allowedHosts.push(host);
});
afterAll(() => server.close());

// tiny cookie-aware client
function client() {
  let cookie = "";
  return async (path: string, init: RequestInit = {}) => {
    const res = await fetch(base + path, { ...init, headers: { "content-type": "application/json", cookie, ...(init.headers ?? {}) } });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return res;
  };
}
const post = (body?: unknown) => ({ method: "POST", body: body ? JSON.stringify(body) : undefined, headers: { origin: base } });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("access control", () => {
  it("refuses the API without sign-in", async () => {
    expect((await client()("/api/tickets")).status).toBe(401);
  });

  it("refuses signed-in users without the operator role", async () => {
    const c = client();
    await c("/test/login?role=none");
    const res = await c("/api/tickets");
    expect(res.status).toBe(403);
  });

  it("refuses changing requests that do not come from the dashboard page", async () => {
    const c = client();
    await c("/test/login");
    const res = await c("/api/tickets", { method: "POST", body: JSON.stringify({ text: "Reset Ona's password" }), headers: { origin: "https://evil.example" } });
    expect(res.status).toBe(403);
  });

  it("refuses unexpected Host headers (DNS rebinding)", async () => {
    const port = Number(host.split(":")[1]);
    const status = await new Promise<number>((resolve) => {
      httpRequest({ host: "127.0.0.1", port, path: "/api/session", headers: { host: `evil.example:${port}` } }, (res) => resolve(res.statusCode!)).end();
    });
    expect(status).toBe(421);
  });

  it("sends a strict Content-Security-Policy", async () => {
    const res = await client()("/");
    expect(res.headers.get("content-security-policy")).toContain("script-src 'self'");
  });
});

describe("ticket flow", () => {
  it("plans, approves once, and never writes temporary passwords to disk", async () => {
    const c = client();
    await c("/test/login");
    const { id } = await (await c("/api/tickets", post({ text: "Ona forgot her password" }))).json();
    await wait(50);
    expect((await (await c(`/api/tickets/${id}`)).json()).state).toBe("awaiting_approval");

    expect((await c(`/api/tickets/${id}/approve`, post())).status).toBe(202);
    expect((await c(`/api/tickets/${id}/approve`, post())).status).toBe(409); // second click / second operator
    await wait(50);

    const t = await (await c(`/api/tickets/${id}`)).json();
    expect(t.state).toBe("completed");
    expect(t.execution.decidedBy).toBe("op@contoso.com");
    expect(t.operatorNotes[0]).toContain("Secret-123!");
    expect(readFileSync(dataFile, "utf8")).not.toContain("Secret-123!");
  });

  it("validates input", async () => {
    const c = client();
    await c("/test/login");
    expect((await c("/api/tickets", post({ text: "hi" }))).status).toBe(400);
    expect((await c("/api/tickets", post({ text: "Reset my password", requesterEmail: "me@gmail.com" }))).status).toBe(400);
  });
});
