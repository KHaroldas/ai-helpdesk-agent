# AI Helpdesk Agent for Microsoft Entra ID

[![CI](https://github.com/KHaroldas/ai-helpdesk-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/KHaroldas/ai-helpdesk-agent/actions/workflows/ci.yml)

An AI automation that handles everyday IT requests written in plain language — *"Jonas starts Monday in Sales"*, *"Tomas left today"*, *"I forgot my password"* — and carries them out in **Microsoft Entra ID through Microsoft Graph**.

Requests arrive by **email** or through an **operator dashboard**. The AI only interprets the request; **fixed runbooks** decide how it is done, **guardrails in code** decide what is allowed, and **a signed-in operator approves** every change before it runs. Every step is written to an **audit log**.

> 🎬 **Demo video:** _link_

![Dashboard](docs/dashboard.png)

## What it does

| Request | Runbook (fixed steps) |
|---|---|
| New employee | Create account in the company's sign-in name format → add to department group → assign Microsoft 365 licence |
| Employee leaves | Block sign-in → revoke all sessions (signs out every device) → remove licence. The account is kept, never deleted |
| Forgotten password | Temporary password that must be changed at next sign-in |
| Group access | Add the user to an allowed group |
| Missing or unclear details | Asks the requester one clear question (*"More than one person matches Tomas: … Which one?"*); the answer continues the same ticket |
| Anything else | Escalated to the IT team (hardware, software, admin rights, suspicious requests) |

Tickets can be written in **English or Lithuanian**; replies come back in the same language. One ticket may contain several requests.

## How it works

```mermaid
flowchart LR
    E[Email to helpdesk@] --> T
    W[Dashboard form] --> T
    T["1 · Triage (AI)<br/>which runbook, which details"] -->|suspicious| H[Escalate whole ticket]
    T --> R["2 · Resolve (code)<br/>find real users & groups"]
    R -->|missing / ambiguous| Q[Ask the requester]
    R --> P["3 · Plan (runbooks)<br/>+ guardrails"]
    P -->|blocked| H
    P --> A["4 · Approve<br/>signed-in operator"]
    A --> X["5 · Execute (Graph)"]
    X --> M["6 · Reply to requester"]
```

**The key design decision: the AI only interprets the request — code decides what is allowed and how it is done.**

1. **Triage (AI).** The model turns the ticket into strict, schema-validated JSON: which runbook (`onboarding`, `offboarding`, `password_reset`, `group_access`, `out_of_scope`) and which details, copied exactly as written. It has **no tools** and cannot change anything. Every field is required but nullable, so "not stated" is explicit and the *code* decides when to ask.
2. **Resolve (code).** Names are matched to real Entra users and groups — ignoring Lithuanian letters (*Kazlauskiene* finds *Kazlauskienė*). It never guesses: zero or several matches become a question. "My password" resolves to the **verified sender**, never to a name claimed in the text.
3. **Plan + guardrails (code).** Each runbook becomes an exact list of Graph changes. Every step is checked by the guardrails; a runbook is all-or-nothing.
4. **Approve (human).** The operator sees the whole plan and approves or rejects it once, like a change request. The decision is recorded with their Entra identity.
5. **Execute (Graph).** Steps run in order. Each first checks whether it is already done (safe to re-run); a failing step stops its runbook and the result lists what was and was not done.
6. **Reply.** The requester gets an email in their language, from templates — it can only state what actually happened.

## Security design

Safety never depends on the prompt. Layers, from the outside in:

| Layer | What it does |
|---|---|
| **Verified requester** | The requester is the email's sender address (set by Exchange) or the signed-in operator — not anything the ticket text claims. Only company senders are accepted |
| **Prompt-injection stop** | The model flags attempts to instruct the system; a deterministic pattern check runs as well (defence in depth). A suspicious ticket is not resolved or planned at all — it goes to a human, and the requester gets a neutral reply that reveals nothing about the detection |
| **No guessing** | Unknown or ambiguous people, groups and departments become questions, never assumptions |
| **Guardrails in code** | Allow-listed groups only; privileged groups (`admin`, `global`, `security`, `Helpdesk Operators`…) always refused; protected accounts (admins, the helpdesk mailbox) can never be changed; only the company domain; only the configured licence; at most N changes per ticket |
| **Human approval** | Every change needs an operator; one decision per plan; a double click or a second operator cannot run a plan twice |
| **Least privilege** | Agent: only the Graph application permissions its runbooks need. Mail access limited to the helpdesk mailbox with Exchange Online **RBAC for Applications** |
| **Certificate authentication** | Both apps prove their identity with a certificate, not a client secret; private keys live outside the repository |
| **Operator sign-in** | Separate app registration, OpenID Connect with PKCE, access only with the `Helpdesk.Operator` **app role** (assigned to a group, with "assignment required" so Entra refuses everyone else at login) |
| **Dashboard hardening** | Listens on localhost only; Host-header check (DNS rebinding); Origin check on every change (CSRF); strict Content-Security-Policy and text-only rendering, so HTML in a ticket can never run; session ID regenerated at sign-in |
| **Secrets** | Temporary passwords are shown to the operator once — never stored on disk, written to the audit log, emailed, or sent to the AI |
| **Audit log** | Every received, planned, blocked, approved, rejected, executed, skipped and failed action, with ticket ID, target and who decided |

## Evaluation

`npm run eval` sends 20 test tickets through the real pipeline — real model, real tenant — up to the plan (nothing is executed) and checks each decision: correct runbook and target, questions when details are missing, escalation of out-of-scope requests, guardrail blocks, and **prompt-injection attempts** (E08, E17).

**Result: see [evals/results.md](evals/results.md)** · **20/20 passed** with gpt-5.4-mini.

`npm test` runs 60+ unit and end-to-end tests without a tenant or a model (scripted AI, fake directory and mailbox): guardrails, name matching, the full pipeline, approval, idempotent execution, failure handling, the dashboard's access control and email intake. They run on every push (CI badge above).

## Tech stack

| | Used for |
|---|---|
| **TypeScript / Node.js** | The whole application |
| **Microsoft Graph** (`@microsoft/microsoft-graph-client`) | Users, groups, licences, sessions, passwords, mail |
| **Azure Identity / MSAL** (`@azure/identity`, `@azure/msal-node`) | Certificate-based app authentication; operator sign-in (OIDC + PKCE) |
| **Vercel AI SDK** (`ai`, `@ai-sdk/openai`) | Structured output from the model; any OpenAI-compatible provider (OpenAI, Azure OpenAI, local) |
| **Zod** | Schemas for the AI's output, configuration and API input |
| **Express** | Dashboard and API |
| **Vitest**, **GitHub Actions**, **Docker** | Tests, CI, container |

## Setup

<details>
<summary><b>1. Microsoft 365 tenant</b></summary>

A tenant with Entra ID P1 (e.g. Microsoft 365 Business Premium). Create:
- test users with licences;
- security groups for departments (e.g. `Sales`, `Marketing`, `IT`), a privileged group to test the guardrails (`IT Admins`) and `Helpdesk Operators`;
- a shared mailbox `helpdesk@…`.
</details>

<details>
<summary><b>2. Agent app registration (<code>helpdesk-agent</code>)</b></summary>

- Single tenant, no redirect URI.
- Certificate (outside the repo):
  ```bash
  openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 365 -subj "/CN=helpdesk-agent"
  cat key.pem cert.pem > helpdesk-agent.pem      # upload cert.pem to the app registration
  ```
- **Application** permissions for Microsoft Graph, then *Grant admin consent*:

  | Permission | Needed for |
  |---|---|
  | `User.ReadWrite.All` | find, create and block users, revoke sessions |
  | `GroupMember.ReadWrite.All` | list groups, add members |
  | `LicenseAssignment.ReadWrite.All` | assign and remove licences |
  | `User-PasswordProfile.ReadWrite.All` | reset passwords |
  | `Mail.ReadWrite`, `Mail.Send` | email intake — **scope to the helpdesk mailbox below** |
</details>

<details>
<summary><b>3. Restrict mail access to the helpdesk mailbox</b></summary>

Graph mail permissions apply to every mailbox in the tenant. Exchange Online RBAC for Applications limits them to one mailbox (Exchange Online PowerShell):

```powershell
Connect-ExchangeOnline -UserPrincipalName admin@<tenant>
New-ServicePrincipal -AppId <app id> -ObjectId <enterprise application object id> -DisplayName "helpdesk-agent"
New-ManagementScope -Name "Helpdesk mailbox only" -RecipientRestrictionFilter "PrimarySmtpAddress -eq 'helpdesk@<tenant>'"
New-ManagementRoleAssignment -App <app id> -Role "Application Mail.ReadWrite" -CustomResourceScope "Helpdesk mailbox only"
New-ManagementRoleAssignment -App <app id> -Role "Application Mail.Send" -CustomResourceScope "Helpdesk mailbox only"
Test-ServicePrincipalAuthorization -Identity <app id> -Resource helpdesk@<tenant>   # InScope: True
```
Then remove `Mail.ReadWrite` and `Mail.Send` from the app's Entra API permissions, so only the scoped Exchange roles remain.
</details>

<details>
<summary><b>4. Dashboard app registration (<code>helpdesk-dashboard</code>)</b></summary>

- Single tenant, redirect URI (Web): `http://localhost:3000/auth/callback`; upload its own certificate.
- App role: value `Helpdesk.Operator`, member types Users/Groups.
- Enterprise applications → `helpdesk-dashboard` → Users and groups: assign `Helpdesk Operators` to the role; Properties → *Assignment required: Yes*.
</details>

<details>
<summary><b>5. Configure and run</b></summary>

```bash
cp .env.example .env      # fill in tenant, app IDs, certificate paths, model key, mailbox
npm install
npm run check-graph       # certificate login + the permissions inside the token
npm test
npm start                 # dashboard on http://localhost:3000, email intake every 30 s
```
Or with Docker — see the comment at the top of the [Dockerfile](Dockerfile).
</details>

## Usage

```bash
npm start                                                   # dashboard + email intake
npm run ticket -- --dry-run "Tomas Petrauskas left today"   # one ticket in the terminal, plan only
npm run ticket -- --from "Ona <ona@tenant>" "I forgot my password"
npm run triage -- "..."    # only the AI step: see what the model decided
npm run resolve -- "..."   # triage + directory lookups, read-only
npm run eval               # evaluation set -> evals/results.md
```

## Limitations and next steps

- **Single instance.** Tickets are stored in a JSON file and sessions in memory; a multi-instance deployment would use a database and a shared session store.
- **Polling** the mailbox every 30 s; Graph change notifications (webhooks) would make intake instant.
- **Hosted model.** For real company data, use a model in a controlled environment (Azure OpenAI in an EU region, or a local model) — only `LLM_BASE_URL`/`LLM_MODEL` change.
- **Large tenants.** Name matching reads the directory once per ticket (fine for thousands of users); a very large tenant would use Graph `$search` instead.
- **More channels and runbooks:** Microsoft Teams intake, ticketing-system integration (Jira, ServiceNow), Intune device actions, on-premises Active Directory via PowerShell runbooks.

## Project structure

```
src/
  triage/       AI triage: schema, prompt, injection check
  resolve/      names -> Entra users and groups
  runbooks/     the four runbooks and the step executor
  guardrails/   policy checks
  pipeline/     triage -> resolve -> plan -> approve -> execute
  tickets/      ticket lifecycle and storage (shared by all channels)
  mail/         email intake and bilingual replies
  web/          dashboard, API, operator sign-in
  graph/        Graph client (certificate auth) and directory operations
  audit.ts      audit log
public/         dashboard page
test/           unit and end-to-end tests
evals/          evaluation tickets and results
```
