import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { provider } from "../../scripts/tests/oidc-provider.mjs";

const [gateway, bundle, key] = process.argv.slice(2);
const baseURL = process.env.BASE_URL;
const idp = await provider(gateway);
idp.secret = "";
const browser = await chromium.launch({args: ["--renderer-process-limit=4"]});
const button = (page, name) => page.getByRole("button", {name, exact: true});
const click = (page, name) => button(page, name).click();
const frame = page => page.frameLocator('iframe[title="lean-coffee plugin panel"]');

async function start(unsigned) {
  const env = {
    ...process.env, AUTH_MODE: "oidc", OIDC_CLIENT_ID: "parley-test", OIDC_ISSUER: idp.issuer,
    OIDC_ORG_CLAIM: "groups", PARLEY_DEFAULT_ORG_CLAIM: "dev", PARLEY_BOOTSTRAP_ADMIN: idp.issuer + "|Ada",
    PLUGIN_TRUSTED_KEYS: key ? readFileSync(key, "utf8").trim() : "",
    PLUGIN_ALLOW_UNSIGNED: String(unsigned),
  };
  await promisify(execFile)("docker", ["compose", "up", "-d", "--wait", "app"], {env, timeout: 120000});
}

async function login(name) {
  const page = await browser.newPage({baseURL, colorScheme: name === "Ada" ? "light" : "dark"});
  page.setDefaultTimeout(12000);
  const redirect = await page.request.get("/auth/login", {maxRedirects: 0});
  const params = new URL(redirect.headers().location).searchParams;
  idp.users.set(name, {name, sub: name, groups: ["dev"], nonce: params.get("nonce")});
  const response = await page.request.get("/auth/callback", {params: {code: name, state: params.get("state")}, maxRedirects: 0});
  assert.equal(response.status(), 302);
  return page;
}

async function post(page, path, data = {}) {
  const response = await page.request.post(path, {headers: {Origin: baseURL}, data});
  assert.ok(response.ok(), path + " returned " + response.status());
  return response;
}

async function upload(page) {
  return page.request.post("/api/catalog/bundles", {
    headers: {Origin: baseURL, "Content-Type": "application/vnd.parley.bundle"}, data: readFileSync(bundle),
  });
}

try {
  await start(false);
  if (!key) {
    assert.equal((await upload(await login("Ada"))).status(), 422);
    await start(true);
  }
  const lead = await login("Ada");
  const member = await login("Mo");
  const uploaded = await upload(lead);
  assert.equal(uploaded.status(), 201);
  const [{digest, key_id}] = (await uploaded.json()).versions;
  const admin = "/api/orgs/default/admin/plugins";
  const install = await (await post(lead, admin, {digest, key_id, grantsAccepted: true})).json();
  const enable = enabled => post(lead, admin + "/" + install.id + "/enabled", {enabled});
  if (!install.enabled) await enable(true);
  await post(lead, "/api/orgs", {name: "Second", slug: "second", claimValue: "second"});
  const duplicate = await lead.request.post("/api/orgs/second/admin/plugins", {
    headers: {Origin: baseURL}, data: {digest, key_id, grantsAccepted: true},
  });
  assert.equal(duplicate.status(), 400);
  const space = await (await post(lead, "/api/spaces", {name: "Coffee"})).json();
  const path = "/o/default/s/" + space.slug;
  await post(member, "/api/orgs/default/spaces/" + space.slug + "/join", {passcode: space.passcode});
  await lead.goto(path);
  await click(lead, "New room");
  await lead.getByRole("radio", {name: "Lean Coffee"}).press("Space");
  await lead.getByLabel("Title", {exact: true}).fill("Friday");
  await click(lead, "Start room");
  const chair = frame(lead);
  const topic = "How can we improve handoffs?";
  await chair.getByPlaceholder("What should we discuss?").fill(topic);
  await click(chair, "Add topic");
  const room = new URL(lead.url()).pathname;
  const api = "/api/sessions/" + room.split("/").at(-1);
  const snapshots = [];
  member.on("websocket", socket => socket.on("framereceived", ({payload}) => {
    const {state} = JSON.parse(payload);
    if (state) snapshots.push(state);
  }));
  await member.goto(room);
  const guest = await browser.newPage({baseURL, viewport: {width: 390, height: 844}, reducedMotion: "reduce"});
  const {token} = await (await post(lead, api + "/links")).json();
  await guest.goto("/link#t=" + encodeURIComponent(token));
  await guest.getByLabel("Your name", {exact: true}).fill("Gus");
  await click(guest, "Take a seat");
  const mobile = frame(guest);
  await mobile.getByText(topic).waitFor();
  await mobile.getByPlaceholder("What should we discuss?").fill(topic);
  await click(mobile, "Add topic");
  await chair.getByText("Gus", {exact: true}).waitFor();
  const me = async page => (await page.request.get("/api/me")).json();
  await post(lead, api + "/facilitator", {userId: (await me(member)).id});
  await button(frame(member), "Open voting").waitFor();
  await post(member, api + "/facilitator", {userId: (await me(lead)).id});
  await click(chair, "Open voting");
  const refused = await member.request.post(api + "/actions/close-voting", {
    headers: {Origin: baseURL}, data: {},
  });
  assert.equal(refused.status(), 403);
  for (let i = 0; i < 2; i++) {
    if (i) await guest.reload();
    await mobile.getByRole("checkbox").first().waitFor();
    assert.equal(await mobile.getByRole("checkbox", {name: /#2 · Gus/}).count(), 1);
    await mobile.getByRole("checkbox", {name: /#1 · Ada/}).press("Space");
    await click(mobile, "Submit ballot");
    await mobile.getByText(/Vote submitted in this tab/).waitFor();
    const {state} = await (await member.request.get(api)).json();
    assert.equal(state.stage, "vote");
    assert.ok(!("ballots" in state) && !("score" in state.topics[0]));
  }
  const csv = await member.request.get(api + "/export.csv");
  assert.ok(csv.ok());
  assert.doesNotMatch(await csv.text(), /ballots|score/);
  const end = await lead.request.delete(api, {headers: {Origin: baseURL}});
  assert.ok(end.ok());
  await chair.getByText("This room has ended").waitFor();
  await post(lead, api + "/reopen");
  for (const name of ["Close voting", "Reveal agenda", "Start topic", "Pause", "Resume"]) await click(chair, name);
  await mobile.getByText("Agenda · 2", {exact: true}).click();
  await mobile.getByText("1 vote · Discussing", {exact: true}).waitFor();
  await chair.getByPlaceholder("What did we agree?").fill("Write a checklist");
  await click(chair, "Add note");
  await mobile.getByText("Write a checklist").first().waitFor();
  await chair.getByLabel("Note type").selectOption("action");
  await chair.getByPlaceholder("Owner (optional)").fill("Ada");
  await chair.getByPlaceholder("What did we agree?").fill("Send the checklist");
  await click(chair, "Add note");
  await click(chair, "Mark done");
  // Hold the HTTP acknowledgment until a stage change has arrived over the socket.
  const receipt = Promise.withResolvers();
  await guest.route("**/actions/add-outcome", async route => {
    const response = await route.fetch();
    await receipt.promise;
    await route.fulfill({response});
  }, {times: 1});
  const draft = mobile.getByPlaceholder("What did we agree?");
  await draft.fill("Pair on the first handoff");
  await click(mobile, "Add note");
  await chair.getByText("Pair on the first handoff").waitFor();
  for (const decision of ["Extend 2 min", "Complete topic"]) {
    await click(chair, "Open check");
    const choice = mobile.getByRole("radio", {name: "Continue"});
    await choice.waitFor();
    receipt.resolve();
    await mobile.locator("input[placeholder='What did we agree?']:enabled").waitFor();
    assert.equal(await draft.inputValue(), "");
    await choice.press("Space");
    await click(mobile, "Submit vote");
    await mobile.getByText(/Vote submitted in this tab/).waitFor();
    for (const name of ["Close check", "Reveal result", decision]) await click(chair, name);
  }
  await click(chair, "Finish meeting");
  await click(chair, "Show recap");
  await mobile.getByRole("heading", {name: /Meeting recap/}).waitFor();
  const summary = await mobile.getByRole("textbox", {name: "Meeting recap"}).inputValue();
  assert.match(summary, /1 vote ·/);
  assert.match(summary, /\[x\] Ada — Send the checklist/);
  for (const stage of ["vote", "check"]) {
    const votes = snapshots.filter(s => s.stage === stage);
    assert.ok(votes.length > 0);
    for (const s of votes) {
      assert.ok(!("ballots" in s) && !s.result);
      if (stage === "vote") assert.ok(s.topics.every(t => !("score" in t)));
    }
  }
  await enable(false);
  await enable(true);
  await lead.reload();
  await click(chair, "Clear meeting");
  await click(chair, "Clear permanently");
  await chair.getByRole("heading", {name: /Meeting cleared/}).waitFor();
} finally {
  await browser.close();
  idp.close();
}
