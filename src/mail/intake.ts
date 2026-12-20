import type { AuditLog } from "../audit.js";
import type { TicketEvent, TicketService } from "../tickets/service.js";
import type { TicketRecord } from "../tickets/store.js";
import type { MailboxApi, MailMessage } from "./mailbox.js";
import { buildReply } from "./replies.js";

const AUTO_REPLY = /^(automatic reply|auto(matic)?[- ]?reply|out of office|undeliverable|delivery status|automatinis atsakymas)/i;
const MAX_TEXT = 4000;

/**
 * Email intake: turns messages in the helpdesk mailbox into tickets and answers in the same thread.
 * - Only company senders are accepted; the sender's address becomes the VERIFIED requester
 *   (the ticket text can claim anything, the From address is set by Exchange).
 * - Each message is marked as read BEFORE it is processed, so it is handled at most once even if
 *   something fails, and the agent never answers its own mail or auto-replies (no mail loops).
 * - A reply to a "needs info" ticket continues that ticket - but only from the original requester.
 */
export class MailIntake {
  private running = false;

  constructor(
    private deps: { mailbox: MailboxApi; tickets: TicketService; audit: AuditLog; tenantDomain: string; mailboxAddress: string },
  ) {}

  /** Checks the mailbox once. Returns the planning promises (tests wait for them). */
  async poll(): Promise<Promise<void>[]> {
    if (this.running) return []; // a slow poll is never overlapped by the next one
    this.running = true;
    const work: Promise<void>[] = [];
    try {
      for (const msg of await this.deps.mailbox.fetchUnread()) {
        await this.deps.mailbox.markRead(msg.id);
        const p = this.handle(msg);
        if (p) work.push(p);
      }
    } finally {
      this.running = false;
    }
    return work;
  }

  private handle(msg: MailMessage): Promise<void> | null {
    const sender = msg.from.address.toLowerCase();
    const ignore = (why: string) => {
      this.deps.audit.record({ ticketId: "-", action: "email", status: "ignored", target: sender, detail: `${why}: "${msg.subject}"` });
      return null;
    };
    if (sender === this.deps.mailboxAddress.toLowerCase()) return ignore("sent by the helpdesk mailbox itself");
    if (!sender.endsWith(`@${this.deps.tenantDomain.toLowerCase()}`)) return ignore("external sender");
    if (AUTO_REPLY.test(msg.subject)) return ignore("automatic reply");

    const email = { messageId: msg.id, conversationId: msg.conversationId, subject: msg.subject };
    const existing = this.deps.tickets.store.list().find((t) => t.email?.conversationId === msg.conversationId);
    if (existing) {
      if (existing.requester?.email.toLowerCase() !== sender) return ignore(`reply in ${existing.id} from someone other than the requester`);
      if (existing.state !== "needs_info") return ignore(`reply in ${existing.id}, which is ${existing.state}`);
      this.deps.audit.record({ ticketId: existing.id, action: "email", status: "received", by: sender, detail: "follow-up from requester" });
      return this.deps.tickets.followUp(existing.id, msg.body.slice(0, MAX_TEXT), email);
    }

    const text = [msg.subject.trim(), msg.body].filter(Boolean).join("\n\n").slice(0, MAX_TEXT);
    if (text.length < 5) return ignore("empty message");
    const { done } = this.deps.tickets.create({
      source: "email",
      text,
      requester: { name: msg.from.name || sender, email: sender },
      createdBy: sender,
      email,
    });
    return done;
  }

  /** TicketService hook: answer the requester after planning and after execution. */
  notify = async (t: TicketRecord, event: TicketEvent) => {
    if (t.source !== "email" || !t.email) return;
    const text = buildReply(t, event);
    if (!text) return;
    await this.deps.mailbox.reply(t.email.messageId, text);
    this.deps.audit.record({ ticketId: t.id, action: "email", status: "replied", target: t.requester?.email, detail: `${event}: ${t.state}` });
  };
}
