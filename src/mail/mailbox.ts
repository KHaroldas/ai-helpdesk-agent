import type { Client } from "@microsoft/microsoft-graph-client";

export interface MailMessage {
  id: string;
  conversationId: string;
  subject: string;
  /** Only the NEW text of the message - Graph's uniqueBody leaves out the quoted thread below a reply. */
  body: string;
  from: { name: string; address: string };
  receivedDateTime: string;
}

export interface MailboxApi {
  fetchUnread(): Promise<MailMessage[]>;
  markRead(id: string): Promise<void>;
  reply(id: string, text: string): Promise<void>;
}

/**
 * The helpdesk shared mailbox through Microsoft Graph (Mail.ReadWrite + Mail.Send).
 * In Exchange Online these permissions are scoped to this one mailbox (RBAC for Applications),
 * so the agent cannot read anyone else's mail.
 */
export class GraphMailbox implements MailboxApi {
  constructor(private graph: Client, private address: string) {}

  async fetchUnread(): Promise<MailMessage[]> {
    const res = await this.graph
      .api(`/users/${this.address}/mailFolders/inbox/messages`)
      .header("Prefer", 'outlook.body-content-type="text"')
      .filter("isRead eq false")
      .select("id,conversationId,subject,uniqueBody,from,receivedDateTime")
      .top(25)
      .get();
    return (res.value as any[])
      .map((m) => ({
        id: m.id,
        conversationId: m.conversationId,
        subject: m.subject ?? "",
        body: (m.uniqueBody?.content ?? "").trim(),
        from: { name: m.from?.emailAddress?.name ?? "", address: m.from?.emailAddress?.address ?? "" },
        receivedDateTime: m.receivedDateTime,
      }))
      .sort((a, b) => a.receivedDateTime.localeCompare(b.receivedDateTime)); // oldest first
  }

  async markRead(id: string): Promise<void> {
    await this.graph.api(`/users/${this.address}/messages/${id}`).patch({ isRead: true });
  }

  /** Replies in the same email thread, so the requester sees one conversation per ticket. */
  async reply(id: string, text: string): Promise<void> {
    await this.graph.api(`/users/${this.address}/messages/${id}/reply`).post({ comment: text });
  }
}
