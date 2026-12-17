const bridge = window.parley;
const root = document.getElementById("root");
root.dataset.world = "tabletop";

function el(tag, style, ...children) {
  const node = document.createElement(tag);
  node.className = style;
  node.append(...children.filter(child => child != null));
  return node;
}

const stack = (...items) => el("div", "stack", ...items);
const row = (...items) => el("div", "row", ...items);
const hint = text => el("p", "hint", text);
const label = text => el("span", "label", text);
const main = el("main", "stack");
const feedback = el("div", "feedback");
feedback.setAttribute("role", "status");
const dialog = el("dialog", "panel");
dialog.setAttribute("aria-labelledby", "question");
dialog.onclose = () => { if (!dialog.open) dialog.replaceChildren(); };
root.replaceChildren(feedback, main, dialog);

let session, state, facilitator, writable, pending;
let editing, submitted;
const picks = new Set();
const drafts = new Map();

function button(text, click, style = "", disabled = false, id = text) {
  const node = el("button", style, text);
  node.type = "button";
  node.id = id.replaceAll(" ", "-");
  node.disabled = disabled || !!pending;
  node.onclick = click;
  return node;
}

function focus(id) {
  const target = document.getElementById(id);
  if (target && !target.disabled) target.focus({preventScroll: id !== "stage" || !!pending});
  else document.getElementById("stage").focus({preventScroll: !!pending});
}

function confirmAction(title, detail, yes, proceed, destructive = false) {
  const question = el("h2", "", title);
  question.id = "question";
  dialog.replaceChildren(stack(question, el("p", "", detail),
    row(button("Cancel", () => dialog.close(), "", false, "dismiss"),
      button(yes, () => {
        dialog.close();
        proceed();
      }, destructive ? "danger" : "lead", false, "confirm"))));
  dialog.showModal();
}

function notify(message, error = false) {
  feedback.classList.toggle("error", error);
  feedback.textContent = message;
}

async function send(action, payload = {}, saved) {
  if (pending || !writable) return;
  const privateVote = action === "set-ballot" || action === "set-check";
  const previous = privateVote ? [...picks] : [];
  if (privateVote) picks.clear();
  const request = {action, focus: document.activeElement.id};
  pending = request;
  notify("Saving…");
  render();
  let reply;
  try {
    reply = await bridge.act(action, payload);
  } catch {
    reply = {reason: "unknown"};
  }
  if (pending !== request) return;
  pending = null;
  if (reply?.ok) {
    saved?.();
    notify(privateVote ? submitted : "Saved");
  } else if (!reply || ["unknown", "unreachable", "failed"].includes(reply.reason)) {
    if (privateVote) submitted = null;
    notify(privateVote
      ? "Vote unconfirmed. Submit again to replace any previous vote, or withdraw."
      : "Save unconfirmed. Check the room before trying again.", true);
  } else {
    for (const pick of previous) picks.add(pick);
    notify(reply.reason === "conflict"
      ? "Change refused. The stage may have changed or the room may be full. Check before trying again."
      : "Change refused. Check the current stage, limits and permissions before trying again.", true);
  }
  render(document.activeElement.id === "stage" || document.activeElement === document.body ? request.focus : null);
}

function editor(item, topicId) {
  const topic = !topicId;
  const key = item?.id || (topic ? "topic" : "note-" + topicId);
  if (!drafts.has(key)) drafts.set(key, {
    text: item?.text || "", owner: item?.owner || "", type: item?.type || "decision",
  });
  const draft = drafts.get(key);
  function field(name, prompt, max) {
    const input = el("input", "grow");
    input.id = key + name;
    input.setAttribute("aria-label", prompt);
    input.placeholder = prompt;
    input.maxLength = max;
    input.value = draft[name];
    input.disabled = !!pending;
    input.oninput = () => { draft[name] = input.value; };
    input.onkeydown = e => {
      if (e.key === "Enter" && !e.isComposing) save.click();
    };
    return input;
  }
  const text = field("text", topic ? "What should we discuss?" : "What did we agree?", topic ? limits.topicLength : limits.noteLength);
  const owner = field("owner", "Owner (optional)", limits.ownerLength);
  const owners = el("datalist", "");
  owners.id = key + "-owners";
  owner.setAttribute("list", owners.id);
  for (const name of new Set(session.participants.map(p => p.name))) owners.append(new Option(name, name));
  const type = el("select", "");
  type.id = key + "type";
  type.setAttribute("aria-label", "Note type");
  type.add(new Option("Decision", "decision"));
  type.add(new Option("Action", "action"));
  type.value = draft.type;
  type.disabled = !!pending;
  type.onchange = () => {
    draft.type = type.value;
    render();
  };
  const save = button(item ? "Save" : topic ? "Add topic" : "Add note", () => {
    if (!draft.text.trim()) {
      text.focus();
      notify("Enter some text first.", true);
      return;
    }
    const payload = {text: draft.text.trim()};
    if (!topic) payload.owner = draft.type === "action" ? draft.owner.trim() : "";
    if (item) payload.id = item.id;
    else if (!topic) Object.assign(payload, {topicId, type: draft.type});
    const op = !item ? "add" : item.authorId === session.selfId ? "edit" : "moderate";
    send(op + (topic ? "-topic" : "-outcome"), payload, () => {
      drafts.delete(key);
      if (item) editing = null;
    });
  }, topic && !editing ? "lead" : "");
  const cancel = item && button("Cancel", () => {
    drafts.delete(key);
    editing = null;
    render("edit-" + key);
  });
  return row(!item && !topic ? type : null, text, !topic && draft.type === "action" ? owner : null,
    topic ? null : owners, save, cancel);
}

function manage(item, topic) {
  const mine = item.authorId === session.selfId;
  if (!writable || (!mine && !facilitator)) return null;
  const id = item.id;
  const kind = topic ? "topic" : "outcome";
  return row(mine || !topic ? button("Edit", () => {
    editing = id;
    render(id + "text");
  }, "ghost", false, "edit-" + id) : null,
  button("Remove", () => confirmAction("Remove this " + kind + "?", item.text, "Remove", () =>
    send((mine ? "delete-" : "moderate-") + kind, mine || topic ? {id} : {id, remove: true}), true),
  "ghost stop", false, "remove-" + id));
}
