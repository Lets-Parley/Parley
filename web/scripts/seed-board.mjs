// Fills a whiteboard on a local server, to look at or to measure:
//   WHITEBOARD_ENABLED=true go run ./cmd/parley
//   node web/scripts/seed-board.mjs http://localhost:8080 [elements, up to 150]
//   node web/scripts/seed-board.mjs http://localhost:8080 150 --cursors 60
// --cursors N adds sections, arrows and 30 active senders for N seconds.
// Use --overload N for 20 Hz per sender, above the room budget.
// Run against a disposable single replica. Reuse the printed link for trials.
// Prints a link that seats anyone who opens it. Needs open sign-in.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";

const baseURL = new URL(process.argv[2]).origin;
const count = Math.min(150, Number(process.argv[3] ?? 150));

const mode = process.argv[4];
const seconds = Number(process.argv[5] ?? 30);
if (mode) {
  assert.ok(["--cursors", "--overload"].includes(mode) && count === 150 && Number.isInteger(seconds) && seconds > 0,
    "Expected 150 --cursors seconds or 150 --overload seconds");
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseURL).hostname), "Cursor load requires a local server");
}

// The server caps one author at 50 elements, so a full board takes three.
async function person(name) {
  let cookie = "";
  const post = async (path, body) => {
    const response = await fetch(baseURL + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: baseURL, cookie }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`POST ${path} returned ${response.status}: ${await response.text()}`);
    cookie ||= response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    return response.status === 204 ? null : response.json();
  };
  const { id } = await post("/api/me", { name });
  const connect = (session) => new WebSocket(baseURL.replace(/^http/, "ws") + "/ws?session=" + session, {
    headers: { Origin: baseURL, cookie },
  });
  return { post, connect, id };
}

const colors = ["yellow", "orange", "red", "pink", "purple", "blue", "green", "gray"];
const emotes = ["thumbs-up", "party", "laugh", "thinking", "heart"];
const kinds = ["rect", "ellipse", "diamond"];
const phrases = [
  "Flaky tests", "Slow builds", "On-call was quiet", "Pairing helped", "Docs gap",
  "The release stayed calm because we shipped it in small pieces", "Reviews wait too long on Fridays",
  "Nobody knew who owned the billing alerts", "Deploys take twenty minutes and block everyone behind them",
];
// Long enough that a note has to cut them.
const long = {
  1: "The queue backed up on Tuesday because one retry loop had no limit. We raised the worker count, which hid it until Thursday, when the database ran out of connections and checkout slowed for everyone. ".repeat(3).slice(0, 497) + "...",
  2: "リリースの前にテストをもう一度実行する 🎉 部署流程需要二十分钟，大家都在等待 🚀 ".repeat(6),
};
const columns = Math.ceil(Math.sqrt(count * 1.4));

function element(i) {
  const at = (w, h) => ({ x: (i % columns) * 220 + ((i * 37) % 30), y: Math.floor(i / columns) * 190 + ((i * 53) % 30), w, h });
  const text = long[i] ?? phrases[(i * 7) % phrases.length];
  const base = { op: "create", id: randomUUID(), z: `a${String(i).padStart(3, "0")}` };
  if (i % 15 === 3) return { ...base, type: "sticker", ...at(72, 72), props: { name: emotes[Math.floor(i / 15) % 5] } };
  if (i % 10 === 5) return { ...base, type: "text", ...at(190, 60), text: phrases[Math.floor(i / 10) % 5], props: { size: ["s", "m"][i % 2] } };
  if (i % 10 === 8) return { ...base, type: "shape", ...at(170, 140), text: "Why?", props: { kind: kinds[i % 3], color: colors[i % 8] } };
  return { ...base, type: "note", ...at(180, 140), text, props: { color: colors[(i * 3) % 8] } };
}

const lead = await person("Carrie");
const space = await lead.post("/api/spaces", { name: `Boards ${Date.now()}` });
const at = `/api/orgs/${space.orgSlug}/spaces/${space.slug}`;
const people = [lead, await person("Derek"), await person("Meghan")];
for (const member of people.slice(1)) await member.post(`${at}/join`, { passcode: space.passcode });
const board = await lead.post(`${at}/sessions`, { kind: "core.board", title: `Board of ${count}`, config: {} });
const elements = Array.from({ length: count }, (_, i) => element(i));
if (mode) {
  // One section, four children and an attached arrow per row.
  for (let i = 0; i < count; i += columns) {
    const section = elements[i];
    Object.assign(section, { type: "section", text: `Topic ${i / columns + 1}`, x: 200, y: section.y - 45, w: 900, h: 188, props: { color: "green" } });
    for (const child of elements.slice(i + 1, i + 5)) child.parentId = section.id;
    elements[i + 9] = { op: "create", id: elements[i + 9].id, z: elements[i + 9].z, type: "arrow",
      sourceId: elements[i + 6].id, targetId: elements[i + 8].id, props: { color: "blue" } };
  }
}
const apply = `/api/sessions/${board.id}/actions/apply`;
for (const [i, author] of people.entries()) {
  const ops = elements.slice(i * 50, (i + 1) * 50);
  if (ops.length) await author.post(apply, { batch_id: randomUUID(), ops });
}
console.log(`${baseURL}/o/${space.orgSlug}/s/${space.slug}?room=${board.id}#c=${encodeURIComponent(space.passcode)}`);

if (mode) {
  while (people.length < 31) {
    const member = await person(`Participant ${people.length}`);
    await member.post(`${at}/join`, { passcode: space.passcode });
    people.push(member);
  }
  await exercise(people.slice(1), mode === "--overload" ? 20 : 10);
}

async function exercise(senders, hz) {
  const sockets = [];
  const moved = elements[11];
  const seen = new Map(senders.map(({ id }) => [id, new Set()]));
  assert.equal(seen.size, 30);
  const connect = async (member) => {
    const socket = member.connect(board.id);
    sockets.push(socket);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("No initial board snapshot")), 10000);
      socket.onclose = () => {
        clearTimeout(timeout);
        reject(new Error("Socket closed before snapshot"));
      };
      socket.onmessage = ({ data }) => {
        const frame = JSON.parse(data);
        if (frame.id !== board.id || frame.state.delta) return;
        clearTimeout(timeout);
        socket.onmessage = socket.onclose = null;
        resolve({ socket, rows: frame.state.elements });
      };
    });
  };

  try {
    for (const sender of senders) await connect(sender);
    const { socket, rows } = await connect(lead);
    assert.equal(rows.length, 150);
    assert.deepEqual([...new Set(rows.map((e) => e.type))].sort(), ["arrow", "note", "section", "shape", "sticker", "text"]);
    assert.equal(rows.filter((e) => e.parentId).length, 40);
    let delivered;
    socket.onmessage = ({ data }) => {
      const frame = JSON.parse(data);
      for (const entry of frame.cursors ?? []) {
        if (!entry.gone) seen.get(entry.userId)?.add(entry.x);
      }
      const row = frame.state?.elements.find((e) => e.id === moved.id);
      if (row?.x === moved.x + 1) delivered ??= frame.version;
    };

    let tick = 0;
    const active = () => [...seen.values()].filter((positions) => positions.size >= 2).length;
    const interval = 1000 / (hz * senders.length);
    let due = performance.now();
    async function drive(until, warming = false) {
      while (performance.now() < until) {
        if (warming && active() === 30) break;
        const i = (tick + Math.floor(tick / senders.length)) % senders.length;
        tick++;
        const cursor = { x: (i * 103 + tick) % 3000, y: 50 + (i * 53 + tick) % 1700 };
        sockets[i].send(JSON.stringify({ cursor }));
        due += interval;
        await delay(Math.max(0, due - performance.now()));
      }
      assert.ok(sockets.every((ws) => ws.readyState === WebSocket.OPEN), "A participant disconnected");
      assert.equal(active(), 30, "Every sender must move at the observer");
    }
    await drive(performance.now() + 10000, true);
    console.log(`Ready: 30 active cursors at ${hz} Hz each for ${seconds}s`);
    const start = performance.now();
    const initial = tick;
    const update = senders[0].post(apply, { batch_id: randomUUID(), ops: [{ op: "move", id: moved.id, x: moved.x + 1, y: moved.y }] });
    const [receipt] = await Promise.all([update, (async () => {
      for (let second = 1; second <= seconds; second++) {
        const before = tick;
        const from = performance.now();
        for (const positions of seen.values()) positions.clear();
        await drive(start + second * 1000);
        const rate = (tick - before) * 1000 / (performance.now() - from);
        assert.ok(Math.abs(rate / (hz * senders.length) - 1) <= 0.05, `Offered load outside 5% tolerance: ${rate} frames per second`);
      }
    })()]);
    assert.ok(delivered >= receipt.version, "Committed move did not reach observer");
    console.log(`Verified 30 active cursors and a committed move, ${tick - initial} sends in ${Math.round(performance.now() - start)} ms`);
  } finally {
    for (const ws of sockets) ws.close();
  }
}
