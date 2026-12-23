function collect() {
  const topics = state.topics;
  const mine = topics.filter(t => t.authorId === session.selfId).length;
  const full = topics.length >= limits.topics || mine >= limits.perPerson;
  const table = el("section", "felt stack", el("h2", "", "What’s on your mind?"),
    el("p", "", "Share a question or idea. Everyone gets up to " + limits.votes + " votes to shape the agenda."),
    writable && !full ? editor() : null, writable ? el("p", "", full ? "Topic limit reached." : mine + " of " + limits.perPerson + " topics added by you") : null);
  const list = el("section", "panel stack",
    el("div", "entry", el("h2", "", "Topics · " + topics.length + " / " + limits.topics),
      facilitator ? button("Open voting", () => send("open-voting"), "", !topics.length) : null));
  if (!topics.length) list.append(hint("Your team’s topics will appear here."));
  for (const t of topics) {
    if (editing === t.id) list.append(editor(t));
    else list.append(el("div", "entry",
      stack(el("strong", "", t.text), hint(t.authorId === session.selfId ? "You" : person(t.authorId))), manage(t, true)));
  }
  return stack(table, list);
}

function person(id) {
  return session.participants.find(p => p.userId === id)?.name || "Participant";
}

const titles = {
  collect: "Collect topics", vote: "Private voting", agenda: "Ranked agenda", discuss: "Discussion",
  check: "Private check", result: "Check result", recap: "Meeting recap", cleared: "Meeting cleared",
};

function view() {
  switch (state.stage) {
    case "collect": return collect();
    case "vote": return el("section", "panel", ballot(false));
    case "recap": return recap();
    case "cleared": return hint("The meeting data was cleared. Start a new room for another meeting.");
    default: return agenda();
  }
}

function render(target) {
  const active = document.activeElement;
  const restore = target || (main.contains(active) && active.id);
  const title = el("h1", "", "Lean Coffee · " + titles[state.stage]);
  title.id = "stage";
  title.tabIndex = -1;
  const leader = facilitator ? "You’re facilitating" : session.presence.includes(session.facilitatorId)
    ? "Facilitator · " + person(session.facilitatorId)
    : "Waiting for the facilitator to reconnect.";
  const status = session.endedAt ? "This room has ended" : !session.selfId ? "Read only" : leader;
  main.replaceChildren(el("header", "entry", title, hint(status)), view());
  tick();
  if (restore) {
    focus(restore);
    const field = document.activeElement;
    if (field.id === active.id && active.selectionStart != null) {
      field.setSelectionRange(active.selectionStart, active.selectionEnd);
      field.scrollTop = active.scrollTop;
      field.scrollLeft = active.scrollLeft;
    }
  }
}

function receive(next) {
  const data = next?.state;
  if (!Object.hasOwn(titles, data?.stage)) {
    session = state = pending = clock = editing = submitted = null;
    dialog.close();
    picks.clear();
    drafts.clear();
    notify("Waiting for meeting data…");
    main.replaceChildren();
    return;
  }
  const identity = !session || next.id !== session.id || next.selfId !== session.selfId;
  if (!identity && next.version < session.version) return;
  const changed = identity || next.endedAt !== session.endedAt || data.stage !== state.stage || data.round !== state.round;
  if (changed || next.facilitatorId !== session.facilitatorId) {
    dialog.close();
    const savingNote = pending?.action.endsWith("-outcome") && !identity && !next.endedAt &&
      data.activeId && data.activeId === state.activeId;
    if (!savingNote) {
      editing = null;
      notify(!changed && pending ? "Facilitator changed. Your last change is unconfirmed." : "", !changed && !!pending);
      pending = null;
    }
  }
  if (changed) {
    submitted = null;
    picks.clear();
    if (identity || next.endedAt || data.stage === "cleared") drafts.clear();
  }
  if (editing && ![...data.topics, ...data.outcomes].some(item => item.id === editing)) {
    drafts.delete(editing);
    editing = null;
  }
  if (data.timer && !next.endedAt) {
    const deadline = performance.now() + data.timer.remainingMs;
    const same = !changed && clock && data.timer.rev === clock.rev;
    clock = {...data.timer, deadline: same ? Math.min(clock.deadline, deadline) : deadline};
  } else {
    clock = data.timer ? {...data.timer, paused: true, snapshot: true} : null;
  }
  session = next;
  state = data;
  writable = !!session.selfId && !session.endedAt && data.stage !== "cleared";
  facilitator = writable && session.selfId === session.facilitatorId;
  render(changed && main.childElementCount ? "stage" : null);
}

bridge.onTokens(() => {
  const theme = bridge.scheme();
  if (theme) document.documentElement.dataset.theme = theme;
});
bridge.onState(receive);
setInterval(tick, 250);
bridge.ready();
