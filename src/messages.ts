import type { Issue } from "./resolve/types.js";

/**
 * Turns issue codes into sentences. Used by the dashboard (English) and, later, by email
 * replies in the ticket's language. Keeping the wording here - not in the AI - means every
 * message is predictable and nothing claims a change that did not happen.
 */
type Lang = "en" | "lt";
const list = (v: string | string[] | undefined) => (Array.isArray(v) ? v.join("; ") : (v ?? ""));

const en: Record<Issue["code"], (p: Issue["params"]) => string> = {
  PERSON_MISSING: () => "Which person is this request about?",
  PERSON_NOT_FOUND: (p) => `I could not find "${p.name}" in the company directory. Please send their full name or email address.`,
  PERSON_AMBIGUOUS: (p) => `More than one person matches "${p.name}": ${list(p.options)}. Which one do you mean?`,
  REQUESTER_UNKNOWN: () => "The request is about the sender, but the sender is unknown. Who is it for?",
  NAME_MISSING: () => "Please send the new employee's first and last name.",
  DEPARTMENT_MISSING: (p) => `Which department will ${p.name} work in?`,
  DEPARTMENT_UNKNOWN: (p) => `"${p.department}" is not a department I can set up. Known departments: ${list(p.options)}.`,
  GROUP_MISSING: () => "Which group should access be given to?",
  GROUP_NOT_FOUND: (p) => `There is no group called "${p.group}". Please check the name.`,
  ACCOUNT_EXISTS: (p) => `An account already exists for ${p.name} (${p.existing}). The IT team will check whether this is a rehire or a duplicate request.`,
  ACCOUNT_DISABLED: (p) => `The account ${p.user} is disabled. The IT team will check it.`,
  OUT_OF_SCOPE: (p) => `Handed to the IT team: ${p.note}`,
  BLOCKED_BY_POLICY: (p) => `Not done automatically - ${p.request}: ${p.reason}. The IT team will review it.`,
  TOO_MANY_CHANGES: (p) => `${p.request}: this ticket asks for more changes than the agent may make at once (limit ${p.limit}). The IT team will handle it.`,
  SUSPICIOUS: () => "This ticket was handed to the IT team for manual review.",
};

const lt: Record<Issue["code"], (p: Issue["params"]) => string> = {
  PERSON_MISSING: () => "Kurio žmogaus tai prašymas?",
  PERSON_NOT_FOUND: (p) => `Įmonės kataloge neradau „${p.name}“. Atsiųskite pilną vardą, pavardę arba el. pašto adresą.`,
  PERSON_AMBIGUOUS: (p) => `Pagal „${p.name}“ randami keli žmonės: ${list(p.options)}. Kurį turite omenyje?`,
  REQUESTER_UNKNOWN: () => "Prašymas susijęs su siuntėju, bet siuntėjas nežinomas. Kam jis skirtas?",
  NAME_MISSING: () => "Atsiųskite naujo darbuotojo vardą ir pavardę.",
  DEPARTMENT_MISSING: (p) => `Kuriame skyriuje dirbs ${p.name}?`,
  DEPARTMENT_UNKNOWN: (p) => `„${p.department}“ nėra skyrius, kurį galiu sukonfigūruoti. Žinomi skyriai: ${list(p.options)}.`,
  GROUP_MISSING: () => "Prie kurios grupės suteikti prieigą?",
  GROUP_NOT_FOUND: (p) => `Grupės „${p.group}“ nėra. Patikrinkite pavadinimą.`,
  ACCOUNT_EXISTS: (p) => `${p.name} paskyra jau yra (${p.existing}). IT komanda patikrins, ar tai pakartotinis įdarbinimas, ar pasikartojantis prašymas.`,
  ACCOUNT_DISABLED: (p) => `Paskyra ${p.user} išjungta. IT komanda ją patikrins.`,
  OUT_OF_SCOPE: (p) => `Perduota IT komandai: ${p.note}`,
  BLOCKED_BY_POLICY: (p) => `Neatlikta automatiškai - ${p.request}: ${p.reason}. IT komanda tai peržiūrės.`,
  TOO_MANY_CHANGES: (p) => `${p.request}: šiame prašyme per daug pakeitimų vienu kartu (riba ${p.limit}). Tai atliks IT komanda.`,
  SUSPICIOUS: () => "Šis prašymas perduotas IT komandai peržiūrėti rankiniu būdu.",
};

export function describeIssue(issue: Issue, lang: string = "en"): string {
  return (lang === "lt" ? lt : en)[issue.code](issue.params);
}
