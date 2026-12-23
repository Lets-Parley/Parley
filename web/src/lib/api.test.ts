import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError, action, api, apiNoContent, errorText } from "./api";

function reply(status: number, body?: string, ok?: boolean) {
  return {
    status,
    ok: ok ?? (status >= 200 && status < 300),
    text: async () => body ?? "",
  } as Response;
}

const fetchMock = () => vi.spyOn(globalThis, "fetch");

/** Await a call that is supposed to fail, and hand back the error it threw. */
async function failure(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p;
  } catch (e) {
    return e as ApiError;
  }
  throw new Error("expected the call to fail, but it resolved");
}

afterEach(() => vi.restoreAllMocks());

describe("api", () => {
  it("parses a JSON body", async () => {
    fetchMock().mockResolvedValue(reply(200, '{"id":"u1","name":"Dana","avatarHue":40}'));
    await expect(api("GET", "/api/me")).resolves.toEqual({ id: "u1", name: "Dana", avatarHue: 40 });
  });

  it("sends no body and no content type on a bare GET", async () => {
    const f = fetchMock().mockResolvedValue(reply(200, "{}"));
    await api("GET", "/api/auth");
    const init = f.mock.calls[0][1]!;
    expect(init.body).toBeUndefined();
    expect(init.headers).toEqual({});
    expect(init.credentials).toBe("same-origin");
  });

  it("serializes a body and declares its type", async () => {
    const f = fetchMock().mockResolvedValue(reply(201, '{"id":"u1","name":"Dana","avatarHue":40}'));
    await api("POST", "/api/me", { name: "Dana" });
    const init = f.mock.calls[0][1]!;
    expect(init.body).toBe('{"name":"Dana"}');
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
  });

  it("returns without touching the body on 204", async () => {
    const text = vi.fn();
    fetchMock().mockResolvedValue({ status: 204, ok: true, text } as unknown as Response);
    await expect(apiNoContent("DELETE", "/api/me")).resolves.toBeUndefined();
    expect(text).not.toHaveBeenCalled();
  });

  it("requires the declared success status for a no-content route", async () => {
    fetchMock().mockResolvedValue(reply(200, ""));
    await expect(apiNoContent("DELETE", "/api/me")).rejects.toMatchObject({ name: "ApiProtocolError", status: 200 });
  });

  it.each([
    ["<html>private diagnostics</html>", "text/html"],
    ["", "application/json"],
    ["{", "application/json"],
    ['{"name":"Dana","avatarHue":40}', "application/json"],
    ['{"id":false,"name":"Dana","avatarHue":40}', "application/json"],
  ])("rejects an unreadable or invalid identity response", async (body, contentType) => {
    fetchMock().mockResolvedValue(new Response(body, { headers: { "Content-Type": contentType } }));
    const error = await failure(api("GET", "/api/me"));
    expect(error.name).toBe("ApiProtocolError");
    expect(error.message).toBe("The server sent an unreadable response.");
  });

  it("preserves status, field errors and retry timing on the legacy error media type", async () => {
    fetchMock().mockResolvedValue(new Response('{"error":"Try again","fields":{"name":"Choose a different name"}}', {
      status: 429, headers: { "Content-Type": "text/plain", "Retry-After": "7" },
    }));
    const error = await failure(api("POST", "/api/spaces"));
    expect(error).toMatchObject({
      status: 429, retryAfter: 7, message: "Try again", fields: { name: "Choose a different name" },
    });
  });

  it("rejects 204 for JSON reads and space creation", async () => {
    fetchMock().mockResolvedValue(new Response(null, { status: 204 }));
    await expect(api("GET", "/api/auth")).rejects.toMatchObject({ name: "ApiProtocolError", status: 204 });
    await expect(api("GET", "/api/spaces")).rejects.toMatchObject({ name: "ApiProtocolError", status: 204 });
    await expect(api("POST", "/api/spaces", { name: "Example" })).rejects.toMatchObject({ name: "ApiProtocolError", status: 204 });
  });

  it("raises the server's own message, carrying the status", async () => {
    fetchMock().mockResolvedValue(reply(403, '{"error":"That code didn\'t match."}'));
    const err = await failure(api("POST", "/api/orgs/acme/spaces/x/join"));
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(403);
    expect(err.message).toBe("That code didn't match.");
  });

  it("falls back to a plain message when the error body is not JSON", async () => {
    fetchMock().mockResolvedValue(reply(502, "<html>bad gateway</html>"));
    const err = await failure(api("GET", "/api/me"));
    expect(err.status).toBe(502);
    expect(err.message).toBe("Something went wrong talking to the server.");
  });

  it("falls back when the error body is JSON without an error field", async () => {
    fetchMock().mockResolvedValue(reply(500, '{"detail":"nope"}'));
    const err = await failure(api("GET", "/api/me"));
    expect(err.message).toBe("Something went wrong talking to the server.");
  });

  it("falls back on an empty error body", async () => {
    fetchMock().mockResolvedValue(reply(401, ""));
    const err = await failure(api("GET", "/api/me"));
    expect(err.status).toBe(401);
    expect(err.message).toBe("Something went wrong talking to the server.");
  });

  it("keeps a transport failure a TypeError, so callers discriminating on it still work", async () => {
    fetchMock().mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(api("GET", "/api/me")).rejects.toBeInstanceOf(TypeError);
  });

  it("retags a transport failure as NetworkError", async () => {
    fetchMock().mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(api("GET", "/api/me")).rejects.toBeInstanceOf(NetworkError);
  });

  it("is an Error, so existing catch blocks reading .message keep working", () => {
    const e = new ApiError(404, "gone");
    expect(e).toBeInstanceOf(Error);
    expect(e.message).toBe("gone");
    expect(e.status).toBe(404);
  });
});

describe("errorText", () => {
  // Why this helper exists: fetch rejects with the browser's own TypeError when
  // the connection is dead, and every room renders .message straight to the
  // screen. That text differs per browser and tells the user nothing to do.
  it("never shows the browser's transport wording", async () => {
    for (const raw of [
      "Failed to fetch",
      "Load failed",
      "NetworkError when attempting to fetch resource.",
    ]) {
      fetchMock().mockRejectedValue(new TypeError(raw));
      let thrown: unknown;
      try {
        await api("GET", "/api/me");
      } catch (e) {
        thrown = e;
      }
      const shown = errorText(thrown);
      expect(shown).not.toBe(raw);
      expect(shown).toBe("Can't reach the server — check your connection and try again.");
      vi.restoreAllMocks();
    }
  });

  it("says room where the server says session", () => {
    expect(errorText(new ApiError(409, "this session has ended"))).toBe("This room has ended");
    expect(errorText(new ApiError(409, "story limit reached for this session"))).toBe("story limit reached for this room");
    expect(errorText(new ApiError(400, "that story is not in this session"))).toBe("that story is not in this room");
    expect(errorText(new ApiError(400, "an estimate has to be a card from this session's deck"))).toBe("an estimate has to be a card from this room's deck");
    expect(errorText(new ApiError(409, "that vote is not in this session's deck"))).toBe("that vote is not in this room's deck");
    expect(errorText(new ApiError(500, "could not update session config"))).toBe("could not update room settings");
    expect(errorText(new ApiError(422, "the bundle is not signed by a key this instance trusts"))).toBe("the bundle is not signed by a key this server trusts");
    expect(errorText(new ApiError(409, "that session kind name is already taken on this instance: retro"))).toBe("that room kind name is already taken on this server: retro");
    expect(errorText(new ApiError(422, "coffee: the stored bundle for this name and version is not trusted by this instance (bundle is signed by a key this instance does not trust)"))).toBe("coffee: the stored bundle for this name and version is not trusted by this server (bundle is signed by a key this server does not trust)");
    // Whole sentences only: a message that merely contains the word is the server's own.
    expect(errorText(new ApiError(400, "no instance of that room code exists on this instance yet"))).toBe("no instance of that room code exists on this instance yet");
  });

  it("passes the server's own message through untouched", () => {
    expect(errorText(new ApiError(403, "only the facilitator can do that"))).toBe(
      "only the facilitator can do that",
    );
  });

  // An ordinary TypeError from our own code — reading a field off a body that
  // came back without it — is a real bug. Blaming the network would hide it.
  it("does not blame the network for a plain TypeError from our own code", () => {
    const own = new TypeError("Cannot read properties of undefined (reading 'slug')");
    expect(errorText(own)).toBe(own.message);
  });

  it("falls back to actionable text for a non-Error throw", () => {
    expect(errorText("boom")).toBe("Something went wrong. Try again.");
    expect(errorText(undefined)).toBe("Something went wrong. Try again.");
    expect(errorText(new Error(""))).toBe("Something went wrong. Try again.");
  });
});

describe("action", () => {
  it("sends each action with the verb the server routes it on", async () => {
    const f = fetchMock().mockResolvedValue(reply(204, "", true));
    const cases: [string, string][] = [
      ["reveal", "POST"],
      ["stories", "POST"],
      ["select", "POST"],
      ["reset", "POST"],
      ["vote", "POST"],
      ["start", "POST"],
      ["next", "POST"],
      ["skip", "POST"],
      ["story", "PATCH"],
      ["config", "PATCH"],
      ["standup", "PUT"],
      ["ready", "PUT"],
      ["mention", "PUT"],
      ["drop", "POST"],
    ];
    for (const [name, method] of cases) {
      f.mockClear();
      await action("s1", name, {});
      expect(f.mock.calls[0][0]).toBe(`/api/sessions/s1/actions/${name}`);
      expect(f.mock.calls[0][1]!.method).toBe(method);
    }
  });

  // The name is a path segment, and an unscreened one is a path expression:
  // dot segments are resolved by the same URL parser fetch uses, so a name of
  // "../../../me" leaves the actions path entirely and POSTs to /api/me on the
  // user's own cookie. The screen is here as well as in the bridge because
  // this is the construction site: whatever reaches it, no request is built
  // from a name that is not a plain action name.
  it("builds no request at all from an action name that is not a plain name", async () => {
    const f = fetchMock().mockResolvedValue(reply(204, "", true));
    for (const name of [
      "../../../me",
      "../../OTHER/actions/vote",
      "../../../orgs/acme/spaces/eng/passcode",
      "reveal/../../me",
      "reveal?x=1",
      "reveal#x",
      "",
      // Alphabet-legal but not a name: an action is a short identifier, and a
      // screen that bounds only the character set lets a novel become a URL.
      "a".repeat(65),
      "a".repeat(60000),
    ]) {
      f.mockClear();
      await expect(action("s1", name, {})).rejects.toThrow();
      expect(f, `action ${JSON.stringify(name)} reached the network`).not.toHaveBeenCalled();
    }
  });

  // The bound is on length, not on being long-ish: the longest name any kind
  // actually registers has to keep working, and so does the edge of the range.
  it("still builds a request from a long-but-plausible action name", async () => {
    const f = fetchMock().mockResolvedValue(reply(204, "", true));
    await action("s1", "a".repeat(64), {});
    expect(f).toHaveBeenCalledOnce();
    expect(String(f.mock.calls[0][0])).toContain(`/actions/${"a".repeat(64)}`);
  });

  // Belt to the screen's braces: even if a name somehow got through, it is
  // percent-encoded rather than interpolated raw, so it cannot be read as a
  // path.
  it("escapes the session id and the action name into their own path segments", async () => {
    const f = fetchMock().mockResolvedValue(reply(204, "", true));
    await action("a/b", "reveal", {});
    expect(f.mock.calls[0][0]).toBe("/api/sessions/a%2Fb/actions/reveal");
  });
});
