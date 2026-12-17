function meetingStore(session) {
  const fns = Host.getFunctions();
  const host = createHost(MANIFEST.capabilities, (name, request) => {
    const mem = Memory.fromString(JSON.stringify(request));
    const response = JSON.parse(Memory.find(fns[name](mem.offset)).readString());
    if (!response.ok) throw new Error(response.error);
    return response.data;
  }, MANIFEST);
  const key = { scope: "meeting", key: session };
  return {
    load() {
      const data = host.kvGet(key);
      if (!data.found) return emptyMeeting();
      const bytes = Uint8Array.from(atob(data.value), c => c.charCodeAt(0));
      const meeting = JSON.parse(new TextDecoder().decode(bytes));
      if (!validateMeeting(meeting)) throw new Error("Invalid meeting");
      return meeting;
    },
    save(meeting) {
      const encoder = new TextEncoder();
      // Reserve space for scores, timers and counters even when another room
      // fills the install quota. JSON trailing whitespace spends the reserve.
      const content = {
        topics: meeting.topics.map(({id, text, authorId}) => ({id, text, authorId})),
        outcomes: meeting.outcomes,
      };
      const size = encoder.encode(JSON.stringify(content)).length + 5120;
      if (size > 32768) return false;
      const bytes = encoder.encode(JSON.stringify(meeting));
      const reserved = meeting.stage === "cleared" ? 0 :
        size + encoder.encode(JSON.stringify(meeting.ballots)).length;
      let binary = "";
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      try {
        host.kvSet({ scope: key.scope, key: session, value: btoa(binary.padEnd(reserved, " ")) });
        return true;
      } catch (error) {
        // Protocol v1 wraps quota refusals in a host error string.
        if (error.message.includes("plugin storage quota exceeded")) return false;
        throw error;
      }
    },
  };
}
