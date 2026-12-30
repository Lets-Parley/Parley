// Fills a whiteboard on a local server, to look at or to measure:
//   WHITEBOARD_ENABLED=true go run ./cmd/parley
//   node web/scripts/seed-board.mjs http://localhost:8080 [elements, up to 150]
// Prints a link that seats anyone who opens it. Needs open sign-in.
import { randomUUID } from "node:crypto";

const baseURL = new URL(process.argv[2]).origin;
const count = Math.min(150, Number(process.argv[3] ?? 150));

// The server caps one author at 50 elements, so a full board takes three.
async function person(name) {
  let cookie = "";
  const post = async (path, body) => {
    const response = await fetch(baseURL + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: baseURL, cookie }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`POST ${path} returned ${response.status}: ${await response.text()}`);
    cookie ||= response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    return response.status === 204 ? null : response.json();
  };
  await post("/api/me", { name });
  return post;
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
const space = await lead("/api/spaces", { name: `Boards ${Date.now()}` });
const at = `/api/orgs/${space.orgSlug}/spaces/${space.slug}`;
const people = [lead, await person("Derek"), await person("Meghan")];
for (const post of people.slice(1)) await post(`${at}/join`, { passcode: space.passcode });
const board = await lead(`${at}/sessions`, { kind: "core.board", title: `Board of ${count}`, config: {} });
for (const [i, post] of people.entries()) {
  const ops = Array.from({ length: Math.max(0, Math.min(50, count - i * 50)) }, (_, n) => element(i * 50 + n));
  if (ops.length) await post(`/api/sessions/${board.id}/actions/apply`, { batch_id: randomUUID(), ops });
}
console.log(`${baseURL}/o/${space.orgSlug}/s/${space.slug}?room=${board.id}#c=${encodeURIComponent(space.passcode)}`);
