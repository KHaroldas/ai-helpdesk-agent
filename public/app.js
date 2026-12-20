// Operator dashboard. All ticket text is untrusted, so everything is rendered with textContent
// (never innerHTML) - combined with the server's Content-Security-Policy, injected HTML cannot run.

const STATE_LABEL = {
  planning: "Planning", awaiting_approval: "Awaiting approval", needs_info: "Needs info", escalated: "Escalated",
  executing: "Executing", completed: "Completed", partially_completed: "Partially completed", failed: "Failed",
  rejected: "Rejected", error: "Error",
};
const BUSY = new Set(["planning", "executing"]);
const STEP_ICON = { executed: "✔", skipped: "·", failed: "✖", not_run: "–" };

let selectedId = null;
let listTimer = null;
let detailTimer = null;

/** Small DOM helper: el("div", { class: "x" }, "text", childNode) */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}

async function api(path, options = {}) {
  const res = await fetch(path, { ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.message || (body.details || []).join(", ") || body.error || res.statusText), { status: res.status });
  return body;
}

const badge = (state) => el("span", { class: `badge ${state}` }, BUSY.has(state) ? el("span", { class: "spinner" }) : null, STATE_LABEL[state] || state);
const time = (iso) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

// ---------- screens ----------

async function start() {
  const root = document.getElementById("root");
  const session = await api("/api/session");
  if (!session.signedIn) {
    root.replaceChildren(
      el("div", { class: "card center" },
        el("h2", {}, "Sign in"),
        el("p", {}, "Use your company Microsoft account. Only members of Helpdesk Operators can use this dashboard."),
        el("a", { class: "btn primary", href: "/auth/login" }, "Sign in with Microsoft")));
    return;
  }
  document.getElementById("user").replaceChildren(
    el("span", {}, `${session.operator.name} (${session.operator.username})`),
    el("a", { href: "/auth/logout" }, "Sign out"));

  try {
    await api("/api/tickets");
  } catch (e) {
    if (e.status === 403) {
      root.replaceChildren(el("div", { class: "card center" }, el("h2", {}, "No access"), el("p", {}, e.message)));
      return;
    }
    throw e;
  }

  root.replaceChildren(
    el("div", { class: "layout" },
      el("div", {}, newTicketCard(), el("div", { class: "card" }, el("h2", {}, "Tickets"), el("ul", { class: "list", id: "tickets" }))),
      el("div", { class: "card", id: "detail" }, el("div", { class: "empty" }, "Select a ticket or create a new one."))));
  refreshList();
  listTimer = setInterval(refreshList, 4000);
}

function newTicketCard() {
  const text = el("textarea", { id: "ticket-text", placeholder: "e.g. Jonas Petraitis starts Monday in Sales as an account manager", maxlength: "4000" });
  const requester = el("input", { type: "email", id: "ticket-requester", placeholder: "name@company (optional)" });
  const error = el("div", { class: "error" });
  const submit = el("button", { class: "btn primary", type: "submit" }, "Submit ticket");
  const form = el("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      error.textContent = "";
      if (text.value.trim().length < 5) { error.textContent = "Describe the request first."; return; }
      submit.disabled = true;
      try {
        const { id } = await api("/api/tickets", { method: "POST", body: JSON.stringify({ text: text.value, requesterEmail: requester.value }) });
        text.value = ""; requester.value = "";
        await refreshList();
        select(id);
      } catch (err) {
        error.textContent = err.message;
      } finally {
        submit.disabled = false;
      }
    },
  },
    el("label", { for: "ticket-text" }, "Request"), text,
    el("label", { for: "ticket-requester" }, "Requester email (for \"my password\", \"add me\")"), requester,
    error, el("div", { class: "row" }, submit));
  text.addEventListener("input", () => (error.textContent = ""));
  return el("div", { class: "card" }, el("h2", {}, "New ticket"), form);
}

async function refreshList() {
  const list = document.getElementById("tickets");
  if (!list) return;
  const tickets = await api("/api/tickets");
  list.replaceChildren(
    ...(tickets.length
      ? tickets.map((t) =>
          el("li", { class: t.id === selectedId ? "active" : "", onclick: () => select(t.id) },
            el("div", { class: "meta" }, el("span", {}, `${t.id} · ${time(t.createdAt)}`), badge(t.state)),
            el("div", { class: "preview" }, t.preview)))
      : [el("li", { class: "empty" }, "No tickets yet.")]),
  );
}

function select(id) {
  selectedId = id;
  document.querySelectorAll("#tickets li").forEach((li) => li.classList.remove("active"));
  refreshDetail();
  refreshList();
}

async function refreshDetail() {
  clearTimeout(detailTimer);
  if (!selectedId) return;
  const t = await api(`/api/tickets/${encodeURIComponent(selectedId)}`);
  document.getElementById("detail").replaceChildren(...renderTicket(t));
  if (BUSY.has(t.state)) detailTimer = setTimeout(refreshDetail, 1500);
}

// ---------- ticket detail ----------

function renderTicket(t) {
  const out = [
    el("div", { class: "ticket-head" }, el("h2", {}, el("span", { class: "ticket-id" }, t.id)), badge(t.state)),
    el("div", { class: "quote" }, t.text),
    el("dl", { class: "facts" },
      el("dt", {}, "Requester"), el("dd", {}, t.requester || "— (entered by IT)"),
      el("dt", {}, "Source"), el("dd", {}, t.source === "email" ? "Email" : `Dashboard, by ${t.createdBy}`),
      el("dt", {}, "Received"), el("dd", {}, time(t.createdAt)),
      t.triage ? [el("dt", {}, "AI triage"), el("dd", {}, `${t.triage.runbooks.join(", ")} · language: ${t.triage.language}`)] : null),
  ];

  if (t.error) out.push(el("div", { class: "item blocked" }, el("div", { class: "kind" }, "Error"), t.error));

  if (t.items.length) {
    out.push(el("h3", {}, "Plan"));
    for (const item of t.items) {
      if (item.kind === "plan") {
        out.push(el("div", { class: "item plan" }, el("div", { class: "title" }, item.title), el("ol", { class: "steps" }, item.steps.map((s) => el("li", {}, s)))));
      } else {
        const blocked = item.code === "BLOCKED_BY_POLICY";
        const kind = blocked ? "Blocked by guardrail" : item.kind === "question" ? "Question for requester" : "Escalated to IT";
        out.push(el("div", { class: `item ${blocked ? "blocked" : item.kind}` }, el("div", { class: "kind" }, kind), item.message));
      }
    }
  }

  if (t.state === "awaiting_approval") out.push(approveBar(t));

  if (t.execution) {
    out.push(el("h3", {}, `Result · decided by ${t.execution.decidedBy}`));
    if (t.execution.status === "rejected") out.push(el("div", { class: "item" }, "Rejected by the operator. Nothing was changed."));
    for (const rb of t.execution.runbooks) {
      out.push(el("div", { class: "item plan" },
        el("div", { class: "title" }, `${rb.title} — ${rb.outcome}`),
        rb.steps.map((s) => el("div", { class: "result-step" },
          el("span", { class: `st-${s.status}` }, STEP_ICON[s.status]),
          el("span", {}, s.text, s.detail ? el("span", { class: "detail" }, ` (${s.detail})`) : null)))));
    }
  }

  if (t.operatorNotes.length) {
    out.push(el("div", { class: "notes" },
      el("strong", {}, "For you only — give these to the user by phone or in person. They are not stored or emailed."),
      el("ul", {}, t.operatorNotes.map((n) => el("li", {}, el("code", {}, n)))),
      el("button", { class: "btn", onclick: async () => { await api(`/api/tickets/${t.id}/dismiss-notes`, { method: "POST" }); refreshDetail(); } }, "I've handed them over — hide")));
  }

  if (t.audit.length) {
    out.push(el("h3", {}, "Audit trail"));
    out.push(el("table", { class: "audit" }, el("tbody", {}, t.audit.map((a) =>
      el("tr", {}, el("td", {}, new Date(a.ts).toLocaleTimeString()), el("td", {}, a.status), el("td", {}, a.action),
        el("td", {}, [a.target, a.detail, a.by ? `by ${a.by}` : null].filter(Boolean).join(" · ")))))));
  }
  return out;
}

function approveBar(t) {
  const error = el("div", { class: "error" });
  const act = (verb) => async (e) => {
    e.target.closest(".approve-bar").querySelectorAll("button").forEach((b) => (b.disabled = true));
    try {
      await api(`/api/tickets/${t.id}/${verb}`, { method: "POST" });
      refreshDetail();
      refreshList();
    } catch (err) {
      error.textContent = err.message;
    }
  };
  const changes = t.items.filter((i) => i.kind === "plan").reduce((n, i) => n + i.steps.length, 0);
  return el("div", { class: "approve-bar" },
    el("div", {}, el("strong", {}, `${changes} change${changes === 1 ? "" : "s"} waiting for your approval.`), error),
    el("div", { class: "row", style: null },
      el("button", { class: "btn danger", onclick: act("reject") }, "Reject"),
      el("button", { class: "btn primary", onclick: act("approve") }, "Approve and run")));
}

start().catch((e) => {
  document.getElementById("root").replaceChildren(el("div", { class: "card center" }, el("h2", {}, "Something went wrong"), el("p", {}, e.message)));
});
