function proposal(topic) {
  return "#" + topic.id.slice(1) + " · " + person(topic.authorId);
}

function ballot(check) {
  const limit = check ? 1 : limits.votes;
  const noun = check ? "vote" : "ballot";
  const choices = check ? [{id: "continue", text: "Continue"}, {id: "move", text: "Move on"}] : state.topics;
  const options = el("div", check ? "pair" : "choices");
  for (const choice of choices) {
    const {id} = choice;
    const text = check ? choice.text : choice.text + " · " + proposal(choice);
    if (!writable) {
      options.append(el("p", "choice", text));
      continue;
    }
    const input = el("input", "");
    input.type = check ? "radio" : "checkbox";
    input.name = "pick";
    input.id = "pick-" + id;
    input.checked = picks.has(id);
    input.disabled = !!pending || (!input.checked && picks.size >= limit && !check);
    input.onchange = () => {
      if (check) picks.clear();
      if (input.checked) picks.add(id);
      else picks.delete(id);
      notify(picks.size + " of " + limit + " selected");
      render(input.id);
    };
    options.append(el("label", "choice", input, text));
  }

  function vote(withdraw) {
    const ids = withdraw ? [] : [...picks];
    send(check ? "set-check" : "set-ballot", check ? {round: state.round, choice: ids[0] || "none"} : {ids}, () => {
      submitted = withdraw ? "Vote withdrawn" : "Vote submitted";
    });
  }

  return stack(el("h2", "", check ? "Keep discussing?" : "Pick up to " + limit + " topics"),
    el("p", "", "Only totals are shared after voting closes. Each submission replaces your previous " + noun + "."),
    options,
    writable ? row(button((submitted === "Vote submitted" ? "Replace " : "Submit ") + noun, () => vote(false), "lead", !picks.size),
      button("Reset picks", () => {
        picks.clear();
        notify("Picks reset. Any submitted vote still counts.");
        render();
      }, "", !picks.size),
      button("Withdraw", () => vote(true)),
      label(picks.size + " / " + limit)) : null,
    submitted ? el("p", "", submitted + " in this tab. Reloading hides this receipt.") : null,
    facilitator ? row(button(check ? "Close check" : "Close voting", () => confirmAction(
      "Close voting for everyone?", "Unsubmitted picks will be lost. The totals will be visible to everyone.",
      check ? "Reveal result" : "Reveal agenda", () => check ? send("close-check", {round: state.round}) : send("close-voting")))) : null);
}
