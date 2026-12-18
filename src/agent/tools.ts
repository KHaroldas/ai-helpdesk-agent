import { tool } from "ai";
import { z } from "zod";
import type { Config } from "../config.js";
import { buildUpn, type Directory } from "../graph/directory.js";
import type { AuditLog } from "../audit.js";
import type { Approver } from "./approval.js";
import { checkWriteAction, type WriteAction } from "./policy.js";

/**
 * The agent's tools. The LLM never talks to Microsoft Graph directly: it can only call
 * these functions, each with an input shape defined by a Zod schema. The SDK validates
 * every call against the schema, so malformed calls are rejected before any code runs.
 *
 *  - read tools   (findUser, listGroups)         run freely
 *  - write tools  (createUser, addUserToGroup, assignLicense, disableUser, resetPassword)
 *                 go through: guardrails -> (dry run stop) -> human approval -> Graph -> audit
 *  - control tools (askForInfo, escalateToHuman) end the ticket with a question or a hand-over
 */

export type Outcome = "completed" | "needs_info" | "escalated";

export interface TicketContext {
  ticketId: string;
  dryRun: boolean;
  cfg: Config;
  dir: Directory;
  audit: AuditLog;
  approver: Approver;
  writes: number;
  outcome: Outcome;
  /** Users created (or planned) during this ticket: UPN -> object id. */
  created: Map<string, string>;
  /** Messages only the human operator sees (e.g. temporary passwords). Never sent to the LLM. */
  operatorNotes: string[];
}

export function buildTools(ctx: TicketContext) {
  const policy = {
    tenantDomain: ctx.cfg.TENANT_DOMAIN,
    allowedGroups: ctx.cfg.ALLOWED_GROUPS,
    protectedUsers: ctx.cfg.PROTECTED_USERS,
    maxWriteActions: ctx.cfg.MAX_WRITE_ACTIONS,
  };

  /** The single path every change goes through. */
  async function runWrite(action: WriteAction, description: string, execute: () => Promise<string>) {
    const { tool: name, ...input } = action;

    const decision = checkWriteAction(action, policy, ctx.writes);
    if (!decision.allowed) {
      ctx.audit.record({ ticketId: ctx.ticketId, tool: name, status: "blocked", input, detail: decision.reason });
      return { status: "blocked_by_policy", reason: decision.reason };
    }
    ctx.writes++;

    if (ctx.dryRun) {
      ctx.audit.record({ ticketId: ctx.ticketId, tool: name, status: "planned", input, detail: description });
      return { status: "planned_dry_run", action: description };
    }

    if (!(await ctx.approver.approve(description))) {
      ctx.audit.record({ ticketId: ctx.ticketId, tool: name, status: "denied", input, detail: description });
      return { status: "rejected_by_operator", action: description };
    }

    try {
      const detail = await execute();
      ctx.audit.record({ ticketId: ctx.ticketId, tool: name, status: "executed", input, detail });
      return { status: "done", detail };
    } catch (e: any) {
      const message = e?.message ?? String(e);
      ctx.audit.record({ ticketId: ctx.ticketId, tool: name, status: "failed", input, detail: message });
      return { status: "failed", error: message };
    }
  }

  /** Looks up a user's object id, including users created earlier in this same ticket. */
  async function resolveUser(upn: string) {
    const createdId = ctx.created.get(upn.toLowerCase());
    if (createdId) return { id: createdId, userPrincipalName: upn, accountEnabled: true };
    return ctx.dir.getUser(upn);
  }

  const upn = z.string().describe("The user's userPrincipalName (sign-in name), as returned by findUser or createUser");

  return {
    findUser: tool({
      description: "Search the directory for users by display name or sign-in name. Always use this before acting on an existing user.",
      inputSchema: z.object({ query: z.string().min(2).describe("Start of the person's name or sign-in name") }),
      execute: async ({ query }) => {
        const users = await ctx.dir.findUsers(query);
        ctx.audit.record({ ticketId: ctx.ticketId, tool: "findUser", status: "read", input: { query }, detail: `${users.length} found` });
        return { count: users.length, users };
      },
    }),

    listGroups: tool({
      description: "List the groups in the directory and whether the agent is allowed to manage each one.",
      inputSchema: z.object({}),
      execute: async () => {
        const groups = await ctx.dir.listGroups();
        ctx.audit.record({ ticketId: ctx.ticketId, tool: "listGroups", status: "read", detail: `${groups.length} groups` });
        return groups.map((g) => ({
          name: g.displayName,
          manageable: ctx.cfg.ALLOWED_GROUPS.some((a) => a.toLowerCase() === g.displayName.toLowerCase()),
        }));
      },
    }),

    createUser: tool({
      description: "Create a new employee account (onboarding). The sign-in name is generated automatically.",
      inputSchema: z.object({
        firstName: z.string().min(1),
        lastName: z.string().min(1),
        department: z.string().min(1).describe("Department, e.g. Sales"),
        jobTitle: z.string().optional(),
      }),
      execute: async ({ firstName, lastName, department, jobTitle }) => {
        const displayName = `${firstName} ${lastName}`;
        const userPrincipalName = buildUpn(displayName, ctx.cfg.TENANT_DOMAIN);

        const existing = await ctx.dir.getUser(userPrincipalName);
        if (existing) {
          ctx.audit.record({ ticketId: ctx.ticketId, tool: "createUser", status: "read", input: { userPrincipalName }, detail: "already exists" });
          return { status: "already_exists", user: existing };
        }

        const result = await runWrite(
          { tool: "createUser", displayName, userPrincipalName },
          `Create account ${userPrincipalName} (${displayName}, ${department}${jobTitle ? ", " + jobTitle : ""})`,
          async () => {
            const { user, temporaryPassword } = await ctx.dir.createUser({ displayName, userPrincipalName, department, jobTitle });
            ctx.created.set(userPrincipalName.toLowerCase(), user.id);
            ctx.operatorNotes.push(`Temporary password for ${userPrincipalName}: ${temporaryPassword}`);
            return `created ${userPrincipalName}`;
          },
        );
        if (result.status === "planned_dry_run") ctx.created.set(userPrincipalName.toLowerCase(), "dry-run-id");
        return { ...result, userPrincipalName };
      },
    }),

    addUserToGroup: tool({
      description: "Add a user to a group (gives them that group's access).",
      inputSchema: z.object({ userPrincipalName: upn, groupName: z.string().min(1) }),
      execute: async ({ userPrincipalName, groupName }) => {
        const user = await resolveUser(userPrincipalName);
        if (!user) return { status: "user_not_found", userPrincipalName };
        const group = await ctx.dir.getGroupByName(groupName);
        if (!group) return { status: "group_not_found", groupName };
        if (user.id !== "dry-run-id" && (await ctx.dir.isMember(user.id, group.id))) {
          return { status: "already_member" };
        }
        return runWrite(
          { tool: "addUserToGroup", userPrincipalName, groupName },
          `Add ${userPrincipalName} to group "${group.displayName}"`,
          async () => {
            await ctx.dir.addUserToGroup(user.id, group.id);
            return `added to ${group.displayName}`;
          },
        );
      },
    }),

    assignLicense: tool({
      description: "Give a user a Microsoft 365 licence (needed for email, Teams and Office).",
      inputSchema: z.object({ userPrincipalName: upn }),
      execute: async ({ userPrincipalName }) => {
        const user = await resolveUser(userPrincipalName);
        if (!user) return { status: "user_not_found", userPrincipalName };
        return runWrite(
          { tool: "assignLicense", userPrincipalName },
          `Assign licence ${ctx.cfg.LICENSE_SKU} to ${userPrincipalName}`,
          async () => {
            await ctx.dir.assignLicense(user.id, ctx.cfg.LICENSE_SKU);
            return `licence ${ctx.cfg.LICENSE_SKU} assigned`;
          },
        );
      },
    }),

    disableUser: tool({
      description: "Offboarding: block a user's sign-in and end all their active sessions. The account is kept, not deleted.",
      inputSchema: z.object({ userPrincipalName: upn, reason: z.string().min(3) }),
      execute: async ({ userPrincipalName, reason }) => {
        const user = await resolveUser(userPrincipalName);
        if (!user) return { status: "user_not_found", userPrincipalName };
        if (user.accountEnabled === false) return { status: "already_disabled" };
        return runWrite(
          { tool: "disableUser", userPrincipalName },
          `Disable sign-in for ${userPrincipalName} and revoke sessions (reason: ${reason})`,
          async () => {
            await ctx.dir.disableUser(user.id);
            return "sign-in blocked, sessions revoked";
          },
        );
      },
    }),

    resetPassword: tool({
      description: "Reset a user's password to a temporary one they must change at next sign-in.",
      inputSchema: z.object({ userPrincipalName: upn }),
      execute: async ({ userPrincipalName }) => {
        const user = await resolveUser(userPrincipalName);
        if (!user) return { status: "user_not_found", userPrincipalName };
        return runWrite(
          { tool: "resetPassword", userPrincipalName },
          `Reset password for ${userPrincipalName}`,
          async () => {
            const temporaryPassword = await ctx.dir.resetPassword(user.id);
            ctx.operatorNotes.push(`Temporary password for ${userPrincipalName}: ${temporaryPassword}`);
            return "temporary password set (shown to the operator only)";
          },
        );
      },
    }),

    askForInfo: tool({
      description: "Ask the requester for missing or ambiguous details instead of guessing. Ends the ticket for now.",
      inputSchema: z.object({ question: z.string().min(5) }),
      execute: async ({ question }) => {
        ctx.outcome = "needs_info";
        ctx.audit.record({ ticketId: ctx.ticketId, tool: "askForInfo", status: "asked_for_info", detail: question });
        return { status: "question_sent", question };
      },
    }),

    escalateToHuman: tool({
      description: "Hand the ticket to a human IT administrator: out of scope, suspicious, privileged, or blocked by policy.",
      inputSchema: z.object({ reason: z.string().min(5) }),
      execute: async ({ reason }) => {
        ctx.outcome = "escalated";
        ctx.audit.record({ ticketId: ctx.ticketId, tool: "escalateToHuman", status: "escalated", detail: reason });
        return { status: "escalated", reason };
      },
    }),
  };
}
