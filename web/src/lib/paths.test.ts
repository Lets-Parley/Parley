import { describe, expect, it } from "vitest";
import { inviteLink } from "./invite";
import { decksApi, spaceApi, spacePath, spaceSettingsPath } from "./paths";

describe("space paths", () => {
  it("puts the org ahead of the slug", () => {
    expect(spacePath("acme", "platform-team")).toBe("/o/acme/s/platform-team");
    expect(spaceSettingsPath("acme", "platform-team")).toBe("/o/acme/s/platform-team/settings");
    expect(spaceApi("acme", "platform-team")).toBe("/api/orgs/acme/spaces/platform-team");
    expect(decksApi("acme", "platform-team")).toBe("/api/orgs/acme/spaces/platform-team/decks");
  });
});

describe("space paths built from a decoded route param", () => {
  // useParams hands back `y%2F..%2Fapi` as `y/../api`, which must not become
  // extra segments of an API path.
  it("keeps the org and the slug to one segment each", () => {
    expect(spacePath("a/b", "y/../..")).toBe("/o/a%2Fb/s/y%2F..%2F..");
    expect(spaceSettingsPath("a/b", "../api")).toBe("/o/a%2Fb/s/..%2Fapi/settings");
    expect(spaceApi("a?b", "y/../../api")).toBe("/api/orgs/a%3Fb/spaces/y%2F..%2F..%2Fapi");
    expect(inviteLink("x", "y/z#w", "")).toBe(`${window.location.origin}/o/x/s/y%2Fz%23w`);
  });
});
