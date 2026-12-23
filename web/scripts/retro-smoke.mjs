import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const baseURL = new URL(process.argv[2]).origin;
const button = (root, name) => root.getByRole("button", { name, exact: true });
const note = (page, text) => page.getByRole("article").filter({ hasText: text });
const composer = page => page.getByLabel("New note in Went well");

async function post(page, path, data = {}) {
  const response = await page.request.post(path, { data });
  assert.ok(response.ok(), `POST ${path} returned ${response.status()}`);
  return response;
}

async function start(page, space, title) {
  await page.goto(`/o/${space.orgSlug}/s/${space.slug}`);
  await button(page, "New room").click();
  await page.getByRole("radio", { name: "Retrospective" }).press("Space");
  await page.getByLabel("Title", { exact: true }).fill(title);
  await button(page, "Start room").click();
  await composer(page).waitFor();
  return new URL(page.url()).pathname;
}

// A note keeps its height when the board confirms it.
async function postSlowly(page, text) {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route("**/add-card", async route => { await held; await route.continue(); });
  await composer(page).fill(text);
  await composer(page).press("Enter");
  const saving = page.locator("[data-queued]").filter({ hasText: text });
  await saving.getByText("Saving…").waitFor();
  const before = await saving.evaluate(e => e.offsetHeight);
  release();
  await note(page, text).waitFor();
  assert.equal(await note(page, text).evaluate(e => e.offsetHeight), before);
  await page.unroute("**/add-card");
}

async function menu(page, name) {
  await button(page, "Room options").click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

async function end(page) {
  await menu(page, "End room");
  await button(page.getByRole("dialog"), "End room").click();
  await button(page, "Reopen it").waitFor();
}

async function csv(page) {
  const [download] = await Promise.all([page.waitForEvent("download"), menu(page, "Export CSV")]);
  return readFile(await download.path(), "utf8");
}

async function joinGuest(lead, guest, room) {
  const { token } = await (await post(lead, `/api/sessions/${room.split("/").at(-1)}/links`)).json();
  await guest.goto(`/link#t=${encodeURIComponent(token)}`);
  await guest.getByLabel("Your name", { exact: true }).fill("Gus");
  await button(guest, "Take a seat").click();
  await guest.waitForURL(room);
  await composer(guest).waitFor();
}

const browser = await chromium.launch({ args: ["--renderer-process-limit=4"] });
try {
  const lead = await browser.newPage({ baseURL });
  const member = await browser.newPage({ baseURL, viewport: { width: 820, height: 1180 }, colorScheme: "dark", reducedMotion: "reduce" });
  const guest = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  for (const page of [lead, member, guest]) page.setDefaultTimeout(15000);

  await post(lead, "/api/me", { name: "Ada" });
  await post(member, "/api/me", { name: "Mo" });
  const space = await (await post(lead, "/api/spaces", { name: `Retro ${Date.now()}` })).json();
  await post(member, `/api/orgs/${space.orgSlug}/spaces/${space.slug}/join`, { passcode: space.passcode });
  const room = await start(lead, space, "First retro");
  await member.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        window.disconnectRoom = () => this.close();
      }
    };
  });
  await member.goto(room);
  await composer(member).waitFor();
  await joinGuest(lead, guest, room);
  assert.equal(await button(guest, "Reveal authors").count(), 0);

  const topic = "=release";
  await composer(guest).tap();
  await postSlowly(guest, topic);
  await note(lead, topic).waitFor();
  await postSlowly(member, "Pairing");
  await note(guest, "Pairing").waitFor();
  await button(note(guest, topic), "Move note").press("Alt+ArrowRight");
  await note(lead.getByRole("region", { name: "To improve" }), topic).waitFor();

  await lead.getByText("Authors hidden").waitFor();
  assert.doesNotMatch(await note(lead, topic).innerText(), /Gus/);
  await button(lead, "Reveal authors").click();
  await button(lead, "Reveal to everyone").click();
  await note(member, topic).getByText("Gus").waitFor();
  // The phone shows one lane at a time, and followed the note it moved.
  await guest.getByRole("group", { name: "Show" }).getByRole("button", { name: "To improve", pressed: true }).waitFor();
  await guest.getByRole("group", { name: "Show" }).getByRole("button", { name: "Went well" }).tap();
  await note(guest, "Pairing").getByText("Mo", { exact: true }).waitFor();
  await guest.getByRole("group", { name: "Show" }).getByRole("button", { name: "To improve" }).tap();
  assert.match(await csv(lead), /'=release,false,Gus,/);
  await button(lead, "Hide authors").click();
  await member.getByText("Authors hidden").waitFor();
  assert.doesNotMatch(await note(member, topic).innerText(), /Gus/);

  await button(lead, "3 · Vote").click();
  await button(note(member, topic), "Vote up").click();
  await button(note(guest, topic), "Vote up").getByText("1", { exact: true }).waitFor();
  await Promise.all([member.waitForEvent("websocket"), member.evaluate(() => window.disconnectRoom())]);
  await member.locator("button[aria-label='Vote up']:enabled").first().waitFor();
  await button(note(guest, topic), "Vote up").tap();
  await button(note(member, topic), "Vote up").getByText("2", { exact: true }).waitFor();

  const task = "Schedule pairing";
  await button(note(lead, topic), "Note options").click();
  await lead.getByRole("menuitem", { name: "Add action" }).click();
  await lead.getByLabel("Action item", { exact: true }).fill(task);
  await lead.getByLabel("Action owner").fill("Team");
  await button(lead, "Add action item").click();
  await button(member, "Actions 1").click();
  await member.getByRole("checkbox", { name: task }).waitFor();
  await member.getByRole("group", { name: "Show" }).getByRole("button", { name: "Board" }).click();
  await end(lead);
  await composer(member).waitFor({ state: "hidden" });
  assert.ok(await button(note(member, topic), "Vote up").isDisabled());
  const hidden = await csv(lead);
  assert.doesNotMatch(hidden, /Gus|,Mo,/);
  assert.match(hidden, /'=release,false,,2,0,2,/);
  assert.match(hidden, /Schedule pairing,.*Team,open,c\d+/);
  await button(lead, "Reopen it").click();
  await composer(member).waitFor();
  await button(note(member, topic), "Vote up").getByText("2", { exact: true }).waitFor();
  await end(lead);

  const next = await start(lead, space, "Next retro");
  await lead.getByText("From last retro").waitFor();
  await lead.getByText(task, { exact: true }).waitFor();
  await joinGuest(lead, guest, next);
  assert.equal(await guest.getByText(task).count(), 0);
  await button(lead, "Carry forward").click();
  await lead.getByRole("button", { name: "Carry forward", pressed: true }).waitFor();
  await lead.reload();
  await lead.getByRole("button", { name: "Carry forward", pressed: true }).waitFor();
  console.log("Retro smoke passed");
} finally {
  await browser.close();
}
