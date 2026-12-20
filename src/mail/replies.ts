import { describeIssue } from "../messages.js";
import type { RunbookResult } from "../runbooks/executor.js";
import type { RunbookPlan } from "../runbooks/types.js";
import type { TicketEvent } from "../tickets/service.js";
import type { TicketRecord } from "../tickets/store.js";

/**
 * Emails to the requester, in the ticket's language (English or Lithuanian).
 * Written from templates, not by the AI: a reply can only say what actually happened.
 * Temporary passwords are NEVER emailed - the IT team hands them over in person or by phone.
 */
type Lang = "en" | "lt";

const T = {
  en: {
    hello: "Hello,",
    bye: "IT helpdesk",
    received: (id: string) => `We received your request (ticket ${id}).`,
    planned: "The following will be done after the IT team approves it:",
    willEmail: "You will get another email when it is done.",
    needInfo: (id: string) => `To continue with ticket ${id}, I need a bit more information:`,
    replyHere: "Just reply to this email.",
    handedOver: (id: string) => `Your request (ticket ${id}) has been passed to the IT team. They will contact you.`,
    done: (id: string) => `Ticket ${id} is done:`,
    rejected: (id: string) => `The IT team reviewed ticket ${id} and did not make the change automatically. They will contact you.`,
    failed: "could not be completed. The IT team has been notified and will follow up.",
    onboarding: (p: RunbookPlan) => `Onboarding of ${name(p)}`,
    offboarding: (p: RunbookPlan) => `Removing access for ${p.steps[0].target}`,
    password_reset: (p: RunbookPlan) => `Password reset for ${p.steps[0].target}`,
    group_access: (p: RunbookPlan) => `Access to the group "${group(p)}" for ${p.steps[0].target}`,
    ok: {
      onboarding: (p: RunbookPlan) => `Account ${p.steps[0].target} was created for ${name(p)}, added to ${group(p)} and given a Microsoft 365 licence. The IT team will hand over the temporary password.`,
      offboarding: (p: RunbookPlan) => `Access for ${p.steps[0].target} was removed: sign-in blocked, all sessions ended, licence removed. The account itself is kept.`,
      password_reset: (p: RunbookPlan) => `The password for ${p.steps[0].target} was reset. The IT team will give you the temporary password by phone or in person; you will choose a new one at first sign-in.`,
      group_access: (p: RunbookPlan) => `${p.steps[0].target} was added to the group "${group(p)}".`,
    },
  },
  lt: {
    hello: "Sveiki,",
    bye: "IT pagalba",
    received: (id: string) => `Gavome jūsų prašymą (užklausa ${id}).`,
    planned: "IT komandai patvirtinus bus atlikta:",
    willEmail: "Kai tai bus padaryta, gausite dar vieną laišką.",
    needInfo: (id: string) => `Kad galėčiau tęsti užklausą ${id}, reikia daugiau informacijos:`,
    replyHere: "Tiesiog atsakykite į šį laišką.",
    handedOver: (id: string) => `Jūsų prašymas (užklausa ${id}) perduotas IT komandai. Su jumis susisieks.`,
    done: (id: string) => `Užklausa ${id} atlikta:`,
    rejected: (id: string) => `IT komanda peržiūrėjo užklausą ${id} ir pakeitimo automatiškai neatliko. Su jumis susisieks.`,
    failed: "nepavyko atlikti. IT komanda informuota ir su jumis susisieks.",
    onboarding: (p: RunbookPlan) => `Naujo darbuotojo ${name(p)} paskyros sukūrimas`,
    offboarding: (p: RunbookPlan) => `Prieigos panaikinimas ${p.steps[0].target}`,
    password_reset: (p: RunbookPlan) => `Slaptažodžio atkūrimas ${p.steps[0].target}`,
    group_access: (p: RunbookPlan) => `Prieiga prie grupės „${group(p)}“ ${p.steps[0].target}`,
    ok: {
      onboarding: (p: RunbookPlan) => `Sukurta paskyra ${p.steps[0].target} (${name(p)}), pridėta prie grupės ${group(p)} ir priskirta Microsoft 365 licencija. Laikiną slaptažodį perduos IT komanda.`,
      offboarding: (p: RunbookPlan) => `Prieiga ${p.steps[0].target} panaikinta: prisijungimas užblokuotas, visos sesijos baigtos, licencija pašalinta. Pati paskyra išsaugota.`,
      password_reset: (p: RunbookPlan) => `Slaptažodis ${p.steps[0].target} atkurtas. Laikiną slaptažodį IT komanda perduos telefonu arba asmeniškai; prisijungę pirmą kartą susikursite naują.`,
      group_access: (p: RunbookPlan) => `${p.steps[0].target} pridėtas (-a) prie grupės „${group(p)}“.`,
    },
  },
};

function name(p: RunbookPlan) {
  const s = p.steps[0];
  return s.op === "createUser" ? s.newUser.displayName : s.target;
}
function group(p: RunbookPlan) {
  const s = p.steps.find((x) => x.op === "addToGroup");
  return s && s.op === "addToGroup" ? s.group.displayName : "";
}

export function buildReply(t: TicketRecord, event: TicketEvent): string | null {
  const lang: Lang = t.planned?.triage.language === "lt" ? "lt" : "en";
  const L = T[lang];
  const lines: string[] = [L.hello, ""];
  const items = t.planned?.items ?? [];
  const issues = items.flatMap((i) => (i.kind === "plan" ? [] : [describeIssue(i.issue, lang)]));
  const suspicious = items.some((i) => i.kind !== "plan" && i.issue.code === "SUSPICIOUS");

  if (event === "planned") {
    if (t.state === "needs_info") {
      lines.push(L.needInfo(t.id), ...items.filter((i) => i.kind === "question").map((i) => `- ${describeIssue((i as any).issue, lang)}`), "", L.replyHere);
    } else if (t.state === "awaiting_approval") {
      const plans = items.flatMap((i) => (i.kind === "plan" ? [i.plan] : []));
      lines.push(L.received(t.id), "", L.planned, ...plans.map((p) => `- ${L[p.runbook](p)}`));
      if (issues.length) lines.push("", ...issues.map((m) => `- ${m}`));
      lines.push("", L.willEmail);
    } else if (t.state === "escalated" || t.state === "error") {
      lines.push(L.handedOver(t.id));
      // A suspicious ticket gets no details back: they would tell an attacker what tripped the filter.
      if (!suspicious && issues.length) lines.push("", ...issues.map((m) => `- ${m}`));
    } else return null;
  } else {
    if (t.state === "rejected") lines.push(L.rejected(t.id));
    else if (t.execution) {
      lines.push(L.done(t.id), "");
      for (const r of t.execution.runbooks as RunbookResult[]) {
        lines.push(r.outcome === "done" ? `- ${L.ok[r.plan.runbook](r.plan)}` : `- ${L[r.plan.runbook](r.plan)}: ${L.failed}`);
      }
    } else lines.push(L.handedOver(t.id));
  }
  lines.push("", L.bye);
  return lines.join("\n");
}
