function time(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
}

let clock;
function tick() {
  const display = document.getElementById("clock");
  if (!display || !clock) return;
  const remaining = clock.paused ? clock.remainingMs : clock.deadline - performance.now();
  const value = time(remaining);
  if (display.textContent !== value) {
    display.textContent = value;
    const pause = document.getElementById("Pause");
    if (pause && remaining <= 0) pause.disabled = true;
    document.getElementById("timing").textContent = clock.snapshot ? "Time at last update" : remaining <= 0 ? "Time’s up" : clock.paused ? "Paused" : "Time left";
  }
}

function discussion() {
  const topic = state.topics.find(t => t.id === state.activeId);
  const round = state.round;
  const table = el("section", "felt stack", el("h2", "", topic.text),
    label(person(topic.authorId) + " · " + topic.score + (topic.score === 1 ? " vote" : " votes") +
      " · " + topic.extensions + (topic.extensions === 1 ? " extension" : " extensions")));
  const notes = el("section", "stack panel", el("h2", "", "Decisions & actions"));
  if (state.stage === "discuss") {
    const timer = el("div", "timer");
    timer.setAttribute("role", "timer");
    timer.id = "clock";
    const timing = label("");
    timing.id = "timing";
    timing.setAttribute("role", "status");
    table.append(timer, timing);
    const paused = state.timer.paused;
    if (facilitator) table.append(row(
      button(paused ? "Resume" : "Pause", () => send("timer", {round, rev: state.timer.rev, op: paused ? "resume" : "pause"})),
      button("Open check", () => send("open-check", {round}), "lead")));
    else table.append(el("p", "", "The facilitator opens the vote to continue or move on."));
  } else if (state.stage === "result") {
    const result = state.result;
    table.append(row(el("strong", "", result.continue + " continue"), el("strong", "", result.move + " move on")));
    if (facilitator) table.append(row(
      button("Extend " + limits.extension + " min", () => send("extend-topic", {round})),
      button("Complete topic", () => send("complete-topic", {round}), "lead")));
    else table.append(el("p", "", "The facilitator decides whether to extend or move on."));
  }
  if (writable) notes.append(state.outcomes.length < limits.notes ? editor(null, topic.id) : hint("The meeting has reached its limit of " + limits.notes + " notes."));
  notes.append(...outcomes(topic.id));
  return stack(table, state.stage === "check" ? el("section", "panel", ballot(true)) : null, notes);
}

function outcomes(id) {
  return state.outcomes.filter(o => o.topicId === id).map(o => {
    if (editing === o.id) return editor(o, id);
    const action = o.type === "action";
    return el("div", "entry", stack(label(action ? (o.done ? "Done" : "Action") + " · " + (o.owner || "Unassigned") : "Decision"),
      el("p", "", o.text)), row(
      action && writable && session.selfId === o.authorId
        ? button(o.done ? "Reopen" : "Mark done", () => send("set-action-done", {id: o.id, done: !o.done}), "", false, "done-" + o.id)
        : null, manage(o, false)));
  });
}

function agenda() {
  const next = state.topics.find(t => !t.done);
  const list = el("aside", "panel stack", state.stage === "agenda" ? el("h2", "", "Agenda") : null, hint("Most votes first. Ties follow submission order."));
  state.topics.forEach((t, i) => {
    const status = t.done ? "Done · " + time(t.elapsedMs) : t.id === state.activeId ? "Discussing" : "Waiting";
    const entry = el("div", "entry", label(String(i + 1).padStart(2, "0")),
      stack(el("strong", "", t.text), hint(proposal(t)), hint(t.score + (t.score === 1 ? " vote" : " votes") + " · " + status)));
    if (t.id === state.activeId) entry.setAttribute("aria-current", "true");
    list.append(entry);
  });
  if (state.stage !== "agenda") {
    const agenda = el("details", "", el("summary", "", "Agenda · " + state.topics.length), list);
    agenda.open = document.querySelector("details")?.open ?? !matchMedia("(max-width: 760px)").matches;
    return el("div", "layout", discussion(), agenda);
  }

  const table = el("section", "felt stack", label(next ? "Up next · " + limits.minutes + " min" : "Agenda complete"),
    el("h2", "", next ? next.text : "Ready to recap"));
  if (facilitator) table.append(row(
    next ? button("Start topic", () => send("start-topic", {id: next.id}), "lead") : null,
    button("Finish meeting", () => next
      ? confirmAction("Finish early?", "Undiscussed topics will appear in the recap. You can resume the agenda later.", "Show recap", () => send("finish-meeting"))
      : send("finish-meeting"), next ? "" : "lead")));
  else table.append(el("p", "", "Waiting for the facilitator."));
  const notes = el("section", "panel stack", el("h2", "", "Decisions & actions"));
  for (const t of state.topics) {
    const entries = outcomes(t.id);
    if (entries.length) notes.append(el("h3", "", t.text), ...entries);
  }
  return el("div", "layout", stack(table, state.outcomes.length ? notes : null), list);
}

function recap() {
  const lines = [session.title || "Lean Coffee"];
  for (const t of state.topics) {
    lines.push("", t.text, t.score + (t.score === 1 ? " vote · " : " votes · ") + (t.done ? time(t.elapsedMs) + " · Extensions: " + t.extensions : "Undiscussed"));
    for (const o of state.outcomes.filter(o => o.topicId === t.id && o.type === "decision")) {
      lines.push("Decision — " + o.text);
    }
  }
  const actions = state.outcomes.filter(o => o.type === "action").sort((a, b) => a.owner.localeCompare(b.owner));
  if (actions.length) lines.push("", "Actions by owner");
  for (const a of actions) {
    lines.push((a.done ? "[x] " : "[ ] ") + (a.owner || "Unassigned") + " — " + a.text);
  }
  const summary = el("textarea", "summary");
  summary.id = "recap";
  summary.readOnly = true;
  summary.setAttribute("aria-label", "Meeting recap");
  summary.value = lines.join("\n");
  return el("section", "panel stack", row(button("Select recap", () => {
    summary.focus();
    summary.select();
  }), hint("Use Ctrl+C or ⌘C to copy.")), summary,
  facilitator ? row(state.topics.some(t => !t.done) ? button("Resume meeting", () => send("resume-meeting")) : null,
    button("Clear meeting", () => confirmAction("Clear meeting permanently?",
      "Everyone will lose the topics, votes, decisions and actions. This cannot be undone.",
      "Clear permanently", () => send("clear-meeting"), true), "stop")) : null);
}
