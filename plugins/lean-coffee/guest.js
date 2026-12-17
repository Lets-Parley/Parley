function on_session_state() {
  const input = JSON.parse(Host.inputString());
  const meeting = meetingStore(input.session).load();
  Host.outputString(JSON.stringify(projectMeeting(meeting, Date.now())));
}

function on_session_action() {
  const input = JSON.parse(Host.inputString());
  const store = meetingStore(input.session);
  const meeting = store.load();
  const now = Date.now();
  const answer = applyAction(meeting, input, now);
  if (!answer.refused && !store.save(meeting)) answer.refused = "conflict";
  Host.outputString(JSON.stringify(answer));
}

module.exports = { on_session_state, on_session_action };
