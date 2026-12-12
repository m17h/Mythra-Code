"use strict";
// No storage, service worker, external requests, markup from a model, or
// credentials in URLs. A refresh requires a fresh desktop session.
const el = (id) => document.getElementById(id);
let token, pending, draftText, current, previousStatus, polling;
let lastRender = "", lastChallenge = "", lastQuestion = "", failures = 0, submitting = false, alerts = false;
let lease, clearNotice;
const notice = (text) => {
  clearTimeout(clearNotice);
  el("notice").textContent = text;
  clearNotice = setTimeout(() => { el("notice").textContent = ""; }, 7000);
};

function disconnect() {
  if (!token) return;
  clearInterval(polling);
  clearTimeout(lease);
  token = pending = draftText = current = previousStatus = null;
  lastRender = lastChallenge = "";
  el("thread").remove();
  el("pair").remove();
  el("time").textContent = "Disconnected";
  clearTimeout(clearNotice);
  el("notice").textContent = "Session ended. Start another session on your computer to reconnect.";
}

async function request(pair, action) {
  const signal = AbortSignal.timeout(8000);
  const response = await fetch("/session", {
    method: "POST", cache: "no-store", credentials: "omit", redirect: "error", signal,
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + (pair ? el("code").value : token) },
    body: JSON.stringify({ pair, action }),
  });
  if (!response.ok) {
    if (!pair && [401, 403, 410].includes(response.status)) disconnect();
    throw new Error("Session unavailable");
  }
  return response.json();
}

function update(view) {
  if (!token) return;
  clearTimeout(lease);
  lease = setTimeout(disconnect, Math.max(1000, view.seconds * 1000));
  el("time").textContent = Math.ceil(view.seconds / 60) + " min left";
  if (pending && view.receipt?.[0] === pending) {
    notice(view.receipt[1]);
    if (draftText && view.receipt[1] === "Draft ready for desktop review." && el("text").value === draftText) el("text").value = "";
    pending = draftText = null;
  }
  current = view.snapshot;
  if (!current) return;
  el("title").textContent = current.title;
  el("status").textContent = current.status;
  el("progress").textContent = current.progress;
  if (previousStatus && previousStatus !== current.status && alerts) {
    notice("Thread update · " + current.status);
    if ("Notification" in window && Notification.permission === "granted") {
      try { new Notification("Mythra Code", { body: current.status, tag: "mythra-thread" }); } catch { /* inline alert remains */ }
    }
    navigator.vibrate?.(100);
  }
  previousStatus = current.status;
  const rendered = JSON.stringify(current.messages);
  if (lastRender !== rendered) {
    lastRender = rendered;
    const messages = current.messages.map(({role, text}) => {
      const card = document.createElement("article");
      const author = document.createElement("small"), content = document.createElement("div");
      author.textContent = role === "user" ? "You" : "Assistant";
      content.textContent = text;
      card.append(author, content);
      return card;
    });
    el("messages").replaceChildren(...messages);
  }
  const question = current.question;
  el("question").hidden = !question;
  if (lastQuestion !== (question?.challenge ?? "")) {
    lastQuestion = question?.challenge ?? "";
    el("answer").value = "";
    el("prompt").textContent = question?.title ?? "";
    el("choices").replaceChildren(...(question?.options ?? []).map((option) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = option.label;
      if (option.description) {
        const note = document.createElement("small");
        note.textContent = option.description;
        button.append(note);
      }
      button.onclick = () => { el("answer").value = option.label; };
      return button;
    }));
  }
  el("reply").disabled = Boolean(view.pending || pending);
  const approval = current.approval;
  el("approval").hidden = !approval;
  if (approval && lastChallenge !== approval.challenge) {
    lastChallenge = approval.challenge;
    el("command").textContent = approval.command;
    el("folder").textContent = approval.cwd;
    el("reason").textContent = approval.reason;
  }
  el("deny").disabled = el("allow").disabled = Boolean(view.pending || pending);
  el("send").disabled = Boolean(view.pending || pending || current.hasDraft);
  el("send").textContent = current.hasDraft ? "Desktop review pending" : "Send draft to desktop";
}

let reading = false;
async function refresh() {
  if (!token || reading || submitting) return;
  reading = true;
  try {
    const view = await request(false);
    if (!submitting && token) { update(view); failures = 0; }
  } catch {
    if (!token) return;
    if (++failures >= 3) disconnect();
    else notice("Waiting for the desktop…");
  } finally { reading = false; }
}

async function send(action) {
  if (submitting || pending || !token) return;
  submitting = true;
  el("reply").disabled = el("deny").disabled = el("allow").disabled = el("send").disabled = true;
  try {
    const view = await request(false, action);
    if (!token) return;
    pending = view.pending;
    draftText = action.text;
    update(view);
    notice("Waiting for desktop confirmation…");
  } catch {
    if (token) notice("Delivery unconfirmed. Check the desktop before trying again.");
  } finally { submitting = false; }
}

el("pair").onsubmit = async (e) => {
  e.preventDefault();
  const button = el("pair").querySelector("button");
  button.disabled = true;
  try {
    token = (await request(true)).token;
    el("code").value = "";
    el("pair").hidden = true;
    el("thread").hidden = false;
    polling = setInterval(refresh, 2000);
    await refresh();
  } catch { notice("Couldn’t connect. Check the code and SSH forward."); }
  finally { button.disabled = false; }
};

el("alerts").onclick = async () => {
  alerts = !alerts;
  el("alerts").textContent = alerts ? "Mute alerts" : "Enable alerts";
  if (alerts && "Notification" in window && Notification.permission === "default") {
    try { await Notification.requestPermission(); } catch { /* inline only */ }
  }
  if (alerts) notice("Status alerts are active while this page is running.");
};
el("draft").onsubmit = (e) => {
  e.preventDefault();
  if (el("text").value.trim()) void send({ kind: "draft", text: el("text").value });
};
el("question").onsubmit = (event) => {
  event.preventDefault();
  const question = current?.question;
  const text = el("answer").value.trim();
  if (!question || !text || !confirm("Send this answer to the agent?\n\n" + question.title + "\n\n" + text)) return;
  void send({ kind: "answer", challenge: question.challenge, text });
};
for (const allow of [false, true]) {
  el(allow ? "allow" : "deny").onclick = () => {
    const approval = current?.approval;
    if (!approval || !confirm((allow ? "Allow once?" : "Deny?") + "\n\n" + approval.cwd + "\n" + approval.command)) return;
    void send({ kind: "decision", allow, challenge: approval.challenge });
  };
}
addEventListener("pagehide", () => { if (token) disconnect(); });
