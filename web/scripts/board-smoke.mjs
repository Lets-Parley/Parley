import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseURL = new URL(process.argv[2]).origin;
const button = (page, name) => page.getByRole("button", { name, exact: true });
async function post(page, path, data) {
  const result = await page.request.post(path, { data, headers: { Origin: baseURL } });
  assert.ok(result.ok(), `POST ${path}: ${result.status()}`);
  if (result.status() !== 204) return result.json();
}

const browser = await chromium.launch({ args: ["--renderer-process-limit=4"] });
try {
  const lead = await browser.newPage({ baseURL });
  const member = await browser.newPage({ baseURL, colorScheme: "dark" });
  for (const page of [lead, member]) page.setDefaultTimeout(15000);
  await post(lead, "/api/me", { name: "Jules" });
  await post(member, "/api/me", { name: "Priya" });
  const space = await post(lead, "/api/spaces", { name: `Mapping ${Date.now()}` });
  const at = `/api/orgs/${space.orgSlug}/spaces/${space.slug}`;
  await post(member, at + "/join", { passcode: space.passcode });
  const room = await post(lead, at + "/sessions", { kind: "core.board", title: "Delivery", config: {} });
  await Promise.all([lead, member].map(async (page) => {
    await page.goto(`/session/${room.id}`);
    await page.getByRole("heading", { name: "Nothing on the board yet" }).waitFor();
  }));
  await button(lead, "Add a note").first().press("Enter");
  const editor = lead.getByRole("textbox", { name: "Edit text" });
  await editor.fill("Check the delivery address");
  await editor.press("Enter");
  const remote = member.getByText("Check the delivery address", { exact: true });
  await remote.waitFor();
  await remote.hover();
  await lead.locator(".board-cursor").filter({ hasText: "Priya" }).waitFor();
  await member.setViewportSize({ width: 390, height: 844 });
  await member.reload();
  await member.getByRole("region", { name: "Board list" }).waitFor();
  await member.getByRole("button", { name: /Check the delivery address/ }).click();
  const position = member.getByText(/^Position /);
  const from = await position.innerText();
  await button(member, "Move right").click();
  await member.getByText(from, { exact: true }).waitFor({ state: "hidden" });
  await button(member, "Undo").click();
  await member.getByText(from, { exact: true }).waitFor();
  await button(member, "Add a note").click();
  const phoneEditor = member.getByRole("textbox", { name: "Edit text" });
  await phoneEditor.fill("Confirm postcode");
  await button(member, "Done").click();
  const added = lead.getByText("Confirm postcode", { exact: true });
  await added.waitFor();
  await button(member, "Delete").click();
  await button(member, "Delete?").click();
  await added.waitFor({ state: "hidden" });
  await button(lead, "Room options").click();
  await lead.getByRole("menuitem", { name: "Deleted items…" }).click();
  await lead.getByRole("button", { name: /Restore .*Confirm postcode/ }).click();
  await added.waitFor();
  await button(lead, "Room options").click();
  await lead.getByRole("menuitem", { name: "Freeze board" }).click();
  await member.getByText("This board is frozen.").waitFor();
  assert.equal(await button(member, "Add a note").count(), 0);
  const snapshot = await (await member.request.get(`/api/sessions/${room.id}`)).json();
  assert.equal(snapshot.state.frozen, true);
  assert.deepEqual(snapshot.state.elements.map((e) => e.text).sort(), ["Check the delivery address", "Confirm postcode"]);
} finally {
  await browser.close();
}
