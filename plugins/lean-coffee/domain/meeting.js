export const limits = {
  votes: 3, topics: 40, perPerson: 10, notes: 40,
  topicLength: 160, noteLength: 240, ownerLength: 64,
  minutes: 5, extension: 2,
};

const invalid = { refused: "invalid" };
const conflict = { refused: "conflict" };
const missing = { refused: "not-found" };
const forbidden = { refused: "forbidden" };
const maxBallots = 200;

export function emptyMeeting() {
  return {
    schemaVersion: 1, stage: "collect", sequence: 0, round: 0,
    topics: [], outcomes: [], ballots: [], activeId: null, timer: null, result: null,
  };
}

function validText(value, limit) {
  return typeof value === "string" && value.trim() !== "" && value.length <= limit;
}

function validBallot(m, ids) {
  return Array.isArray(ids) && ids.length <= limits.votes && new Set(ids).size === ids.length &&
    ids.every(id => m.topics.some(t => t.id === id));
}

function natural(n) {
  return Number.isSafeInteger(n) && n >= 0;
}

export function validateMeeting(m) {
  if (!m || m.schemaVersion !== 1 || !natural(m.sequence) || !natural(m.round) ||
      !["collect", "vote", "agenda", "discuss", "check", "result", "recap", "cleared"].includes(m.stage) ||
      !Array.isArray(m.topics) || m.topics.length > limits.topics ||
      !Array.isArray(m.outcomes) || m.outcomes.length > limits.notes ||
      !Array.isArray(m.ballots) || m.ballots.length > maxBallots) return false;

  if (m.stage === "cleared" && (m.topics.length || m.outcomes.length)) return false;
  function validId(id, prefix) {
    return typeof id === "string" && id.startsWith(prefix) &&
      /^[1-9][0-9]*$/.test(id.slice(1)) && Number(id.slice(1)) <= m.sequence;
  }
  const ranked = !["collect", "vote", "cleared"].includes(m.stage);
  const ids = new Set();
  for (const t of m.topics) {
    if (!t || !validId(t.id, "t") || ids.has(t.id) || !validText(t.authorId, 128) ||
        !validText(t.text, limits.topicLength) || typeof t.done !== "boolean" ||
        !natural(t.elapsedMs) || !natural(t.extensions) ||
        (ranked ? !natural(t.score) : t.score !== undefined)) return false;
    ids.add(t.id);
  }
  for (const o of m.outcomes) {
    if (!o || !validId(o.id, "o") || ids.has(o.id) || !m.topics.some(t => t.id === o.topicId) ||
        !validText(o.authorId, 128) || !["decision", "action"].includes(o.type) ||
        !validText(o.text, limits.noteLength) || typeof o.owner !== "string" || o.owner.length > limits.ownerLength ||
        (o.type === "decision" && (o.owner || o.done)) || typeof o.done !== "boolean") return false;
    ids.add(o.id);
  }
  const voters = new Set();
  for (const b of m.ballots) {
    if (!b || !validText(b.user, 128) || voters.has(b.user)) return false;
    if (m.stage === "vote" ? !validBallot(m, b.value) :
        m.stage !== "check" || !["continue", "move"].includes(b.value)) return false;
    voters.add(b.user);
  }
  if (["discuss", "check", "result"].includes(m.stage)) {
    const next = m.topics.find(t => !t.done);
    if (!next || m.activeId !== next.id) return false;
  } else if (m.activeId !== null) return false;
  const { timer, result } = m;
  if (m.stage === "discuss") {
    if (!timer || !natural(timer.remainingMs) || !natural(timer.rev) ||
        !natural(timer.startedAt) || typeof timer.paused !== "boolean") return false;
  } else if (timer !== null) return false;
  if (m.stage === "result") return !!result && natural(result.continue) && natural(result.move);
  return result === null;
}

function runningMs(timer, now) {
  if (!timer || timer.paused) return 0;
  return Math.min(timer.remainingMs, Math.max(0, now - timer.startedAt));
}

export function projectMeeting(m, now) {
  const { stage, activeId, round, timer, result } = m;
  const elapsed = runningMs(timer, now);
  return {
    stage, activeId, round,
    timer: timer && { remainingMs: timer.remainingMs - elapsed, paused: timer.paused, rev: timer.rev },
    result: result && { continue: result.continue, move: result.move },
    topics: m.topics.map(({ id, text, authorId, score, done, elapsedMs, extensions }) => {
      const topic = { id, text, authorId, done, elapsedMs, extensions };
      if (id === activeId) topic.elapsedMs += elapsed;
      if (score !== undefined) topic.score = score;
      return topic;
    }),
    outcomes: m.outcomes.map(({ id, topicId, type, text, owner, authorId, done }) =>
      ({ id, topicId, type, text, owner, authorId, done })),
  };
}

function replaceBallot(m, user, value) {
  const index = m.ballots.findIndex(b => b.user === user);
  if (value === null) {
    if (index >= 0) m.ballots.splice(index, 1);
  } else if (index >= 0) {
    m.ballots[index].value = value;
  } else {
    if (m.ballots.length >= maxBallots) return conflict;
    m.ballots.push({ user, value });
  }
  return {};
}

function changeOutcome(m, action, user, body) {
  const { id, type, topicId, text, owner = "", done } = body;
  if (action === "add-outcome") {
    if (!m.activeId || topicId !== m.activeId) return conflict;
    if (!["decision", "action"].includes(type)) return invalid;
    if (m.outcomes.length >= limits.notes) return conflict;
  }
  const item = action === "add-outcome" ? null : m.outcomes.find(o => o.id === id);
  if (action !== "add-outcome") {
    if (!item) return missing;
    if (action !== "moderate-outcome" && item.authorId !== user) return forbidden;
    if (action === "delete-outcome" || (action === "moderate-outcome" && body.remove === true)) {
      m.outcomes = m.outcomes.filter(o => o.id !== id);
      return {};
    }
    if (action === "set-action-done") {
      if (item.type !== "action" || typeof done !== "boolean") return invalid;
      item.done = done;
      return {};
    }
  }
  if (!validText(text, limits.noteLength) || typeof owner !== "string" || owner.length > limits.ownerLength) return invalid;
  if ((item?.type ?? type) === "decision" && owner.trim()) return invalid;
  const fields = { text: text.trim(), owner: owner.trim() };
  if (action === "add-outcome") {
    m.outcomes.push({ id: "o" + ++m.sequence, topicId, authorId: user, type, done: false, ...fields });
  } else {
    Object.assign(item, fields);
  }
  return {};
}

function startRound(m, now, remainingMs) {
  m.round++;
  m.stage = "discuss";
  m.timer = { remainingMs, startedAt: now, paused: false, rev: 0 };
  m.result = null;
}

export function applyAction(m, input, now) {
  const { action, user, body = {} } = input;
  if (!validText(user, 128) || !body || typeof body !== "object" || Array.isArray(body)) return invalid;
  const { stage } = m;
  if (stage === "cleared") return conflict;
  if (stage === "recap" && action !== "resume-meeting" && action !== "clear-meeting") return conflict;
  const { id, text, ids, choice, round, op } = body;
  const next = m.topics.find(t => !t.done);
  switch (action) {
    case "add-topic":
      if (stage !== "collect") return conflict;
      if (!validText(text, limits.topicLength)) return invalid;
      if (m.topics.length >= limits.topics || m.topics.filter(t => t.authorId === user).length >= limits.perPerson) return conflict;
      m.topics.push({ id: "t" + ++m.sequence, text: text.trim(), authorId: user,
        done: false, elapsedMs: 0, extensions: 0 });
      break;
    case "edit-topic":
    case "delete-topic":
    case "moderate-topic": {
      if (stage !== "collect") return conflict;
      const topic = m.topics.find(t => t.id === id);
      if (!topic) return missing;
      if (action !== "moderate-topic" && topic.authorId !== user) return forbidden;
      if (action === "edit-topic") {
        if (!validText(text, limits.topicLength)) return invalid;
        topic.text = text.trim();
      } else {
        m.topics = m.topics.filter(t => t.id !== id);
      }
      break;
    }
    case "open-voting":
      if (stage !== "collect" || !next) return conflict;
      m.stage = "vote";
      break;
    case "set-ballot":
      if (stage !== "vote") return conflict;
      if (!validBallot(m, ids)) return invalid;
      return replaceBallot(m, user, ids.length ? ids.slice() : null);
    case "close-voting":
      if (stage !== "vote") return conflict;
      for (const t of m.topics) t.score = m.ballots.filter(b => b.value.includes(t.id)).length;
      m.topics.sort((a, b) => b.score - a.score);
      m.ballots = [];
      m.stage = "agenda";
      break;
    case "start-topic":
      if (stage !== "agenda" || !next || id !== next.id) return conflict;
      m.activeId = id;
      startRound(m, now, limits.minutes * 60000);
      break;
    case "timer":
    case "open-check": {
      if (stage !== "discuss" || round !== m.round) return conflict;
      const timer = m.timer;
      const elapsed = runningMs(timer, now);
      if (action === "timer") {
        if (body.rev !== timer.rev) return conflict;
        if (op !== "pause" && op !== "resume") return invalid;
        if (timer.paused === (op === "pause") || elapsed >= timer.remainingMs) return conflict;
        timer.remainingMs -= elapsed;
        timer.startedAt = now;
        timer.paused = op === "pause";
        timer.rev++;
      } else {
        m.timer = null;
        m.stage = "check";
      }
      next.elapsedMs += elapsed;
      break;
    }
    case "set-check":
      if (stage !== "check" || round !== m.round) return conflict;
      if (!["continue", "move", "none"].includes(choice)) return invalid;
      return replaceBallot(m, user, choice === "none" ? null : choice);
    case "close-check":
      if (stage !== "check" || round !== m.round) return conflict;
      m.result = { continue: 0, move: 0 };
      for (const b of m.ballots) m.result[b.value]++;
      m.ballots = [];
      m.stage = "result";
      break;
    case "extend-topic":
      if (stage !== "result" || round !== m.round) return conflict;
      next.extensions++;
      startRound(m, now, limits.extension * 60000);
      break;
    case "complete-topic":
      if (stage !== "result" || round !== m.round) return conflict;
      next.done = true;
      m.activeId = null;
      m.result = null;
      m.stage = "agenda";
      break;
    case "add-outcome":
    case "edit-outcome":
    case "delete-outcome":
    case "moderate-outcome":
    case "set-action-done":
      return changeOutcome(m, action, user, body);
    case "finish-meeting":
      if (stage !== "agenda") return conflict;
      m.stage = "recap";
      break;
    case "resume-meeting":
      if (stage !== "recap" || !next) return conflict;
      m.stage = "agenda";
      break;
    case "clear-meeting":
      if (stage !== "recap") return conflict;
      Object.assign(m, emptyMeeting(), { stage: "cleared" });
      break;
    default:
      return invalid;
  }
  return {};
}
