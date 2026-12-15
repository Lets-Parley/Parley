import { useEffect, useId, useRef, useState } from "react";
import { Navigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, errorText, type Me, type OrgMembership } from "../lib/api";
import { describeFace, faceId, faceLabel, parseFace, presets, type Face } from "../lib/face";
import { squash } from "../lib/motion";
import { useMotionPreference } from "../lib/motionPreference";
import { notificationAudio } from "../lib/notificationAudio";
import { saveNotificationSounds, writeMe } from "../lib/notificationSettings";
import { useDocumentTitle, useTheme, useToast } from "../lib/ui";
import { AdminFrame } from "../components/AdminFrame";
import { Avatar } from "../components/Avatar";
import { JiraConnection } from "../components/JiraConnection";
import { FaceCustomizer, FaceGrid } from "../components/FacePicker";
import { clearSessionMemory, useAuthMode, useMe } from "../components/NameGate";
import { Pending } from "../components/Pending";
import { SaveBar, type SaveState } from "../components/SaveBar";
import { TtIcon } from "../components/TtIcon";

/** The error copy: one sentence per outcome, said once by the live region. */
function failText(tried: { name: boolean; face: boolean }, failed: { name: boolean; face: boolean }): string {
  if (tried.name && tried.face) {
    if (failed.name && failed.face) return "Nothing saved. Your name and face are still here.";
    if (failed.face) return "Your name saved. Your face did not. Your choice is still here.";
    return "Your face saved. Your name did not. Your edit is still here.";
  }
  return tried.name ? "Your name did not save. Your edit is still here." : "Your face did not save. Your choice is still here.";
}

/**
 * /profile: your name and face, with no org prefix. A link guest has no
 * profile and is sent back to their room. Name and face are separate
 * requests, so a save can half-succeed and says exactly which half did.
 */
export function ProfilePage() {
  useDocumentTitle("Profile - Parley");
  const me = useMe();
  if (me.isPending) return <Pending>Loading your profile…</Pending>;
  if (!me.data) return <Navigate to="/" replace />;
  if (me.data.linkSessionId) return <Navigate to={`/session/${me.data.linkSessionId}`} replace />;
  return (
    <AdminFrame current="profile" crumbs={[{ label: "Home", to: "/" }, { label: "Profile" }]}>
      <ProfileEditor me={me.data} />
    </AdminFrame>
  );
}

function ProfileEditor({ me }: { me: Me }) {
  const qc = useQueryClient();
  const mode = useAuthMode().data?.mode;
  const oidc = mode === "oidc";
  // The name is editable only once open mode is confirmed: unknown or failed stays read-only.
  const canName = mode === "open";
  const ids = { you: useId(), faces: useId(), name: useId(), prefs: useId(), theme: useId(), panel: useId() };
  const [stored, setStored] = useState({ face: me.avatarIcon ?? "", name: me.name });
  const [face, setFace] = useState(stored.face);
  const [name, setName] = useState(me.name);
  const startFace = (id: string) => parseFace(id) ?? parseFace(presets[1].id)!;
  const [custom, setCustom] = useState<Face>(() => startFace(stored.face));
  const [tab, setTab] = useState<"portraits" | "customize">("portraits");
  const [state, setState] = useState<SaveState>("idle");
  const [failure, setFailure] = useState({ text: "", name: false, face: false });
  const [live, setLive] = useState("");
  const inFlight = useRef(false);
  const stage = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const lastFace = useRef(face);
  const { calm } = useMotionPreference();

  const trimmed = name.trim();
  const nameChanged = canName && trimmed !== "" && trimmed !== stored.name;
  const faceChanged = face !== stored.face;
  const dirty = faceChanged || nameChanged;
  // A failure stands only for fields still pending; a reverted field drops out of it.
  const stillFailed = { name: failure.name && nameChanged, face: failure.face && faceChanged };
  const error = stillFailed.name === failure.name && stillFailed.face === failure.face ? failure.text : failText(stillFailed, stillFailed);
  const shownState: SaveState = state === "error" && !stillFailed.name && !stillFailed.face ? "idle" : state;
  const shown = trimmed || stored.name;

  // The sticky save bar (up to ~140px tall when its error wraps at 390) never covers a focused control (WCAG 2.4.11).
  useEffect(() => {
    const root = document.documentElement.style;
    root.scrollPaddingBottom = "160px";
    return () => {
      root.scrollPaddingBottom = "";
    };
  }, []);

  // A full-page leave (reload, close, a typed URL) asks first while edits are unsaved.
  useEffect(() => {
    if (!dirty) return;
    const hold = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", hold);
    return () => window.removeEventListener("beforeunload", hold);
  }, [dirty]);

  useEffect(() => {
    if (lastFace.current === face) return;
    lastFace.current = face;
    if (stage.current) void squash(stage.current, { amount: 0.12, reduced: calm });
  }, [face, calm]);

  const choose = (id: string) => {
    setFace(id);
    const t = parseFace(id);
    if (t) setCustom(t);
    if (state !== "saving") setState("idle");
    setLive(`${describeFace(id)} selected`);
  };

  async function save() {
    if (inFlight.current) return;
    inFlight.current = true;
    const tried = { name: nameChanged, face: faceChanged };
    if (!tried.name && !tried.face) {
      inFlight.current = false;
      return;
    }
    const failed = { name: false, face: false };
    setState("saving");
    setLive("Saving");
    if (tried.face) {
      try {
        const updated = await api<Me>("PATCH", "/api/me/avatar", { icon: face });
        writeMe(qc, updated);
        setStored((s) => ({ ...s, face }));
      } catch {
        failed.face = true;
      }
    }
    // Last: it rotates the session cookie.
    if (tried.name) {
      try {
        const updated = await api<Me>("POST", "/api/me", { name: trimmed });
        writeMe(qc, updated);
        setStored((s) => ({ ...s, name: trimmed }));
      } catch {
        failed.name = true;
      }
    }
    inFlight.current = false;
    if (failed.name || failed.face) {
      const text = failText(tried, failed);
      setFailure({ text, ...failed });
      setState("error");
      setLive(text);
      return;
    }
    await Promise.all([["space"], ["session"]].map((queryKey) => qc.invalidateQueries({ queryKey })));
    setState("saved");
    setLive("Profile saved");
  }

  function discard() {
    setFace(stored.face);
    setName(stored.name);
    setCustom(startFace(stored.face));
    setState("idle");
    setLive("Changes discarded");
    // After the re-render: the checked radio of the active tab takes focus.
    requestAnimationFrame(() => {
      const sel = tab === "portraits" ? '[data-face-grid] [aria-checked="true"]' : '[data-axis="sk"] [aria-checked="true"]';
      panel.current?.querySelector<HTMLElement>(sel)?.focus();
    });
  }

  const tabButton = (id: "portraits" | "customize", label: string, icon: "user" | "sliders") => (
    <button
      type="button"
      role="tab"
      id={`${ids.panel}-${id}`}
      aria-controls={ids.panel}
      aria-selected={tab === id}
      tabIndex={tab === id ? 0 : -1}
      onClick={() => {
        setTab(id);
        if (id === "customize") setCustom(parseFace(face) ?? custom);
      }}
      onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const next = id === "portraits" ? "customize" : "portraits";
        setTab(next);
        if (next === "customize") setCustom(parseFace(face) ?? custom);
        document.getElementById(`${ids.panel}-${next}`)?.focus();
      }}
    >
      <TtIcon name={icon} size={16} />
      {label}
    </button>
  );

  return (
    <div data-profile-page="">
      <h1>Profile</h1>
      <section aria-labelledby={ids.you} data-profile-sec="">
        <h2 id={ids.you}>You</h2>
        <div data-profile-card="">
          <div data-pband="">
            <div data-stagebox="">
              <div data-stage="" ref={stage}>
                <Avatar name={shown} icon={face} px={120} square decorative />
              </div>
              <div data-stagemeta="">
                <p data-stage-name="">{faceLabel(face)}</p>
                <button
                  type="button"
                  className="tt-btn tt-btn-quiet"
                  onClick={() => {
                    const others = presets.filter((p) => p.id !== face);
                    choose(others[Math.floor(Math.random() * others.length)].id);
                  }}
                >
                  <TtIcon name="shuffle" size={16} />
                  Shuffle
                </button>
              </div>
            </div>
            <div data-fields="">
              {!canName ? (
                <div data-nameblock="">
                  <p data-label="">Display name</p>
                  <p data-ro="">{me.name}</p>
                  {oidc && <p data-hint="">Set by your organization's sign-in.</p>}
                </div>
              ) : (
                <label data-nameblock="" htmlFor={ids.name}>
                  Display name
                  <input
                    id={ids.name}
                    className="tt-input tt-input-lg"
                    value={name}
                    maxLength={64}
                    autoComplete="nickname"
                    onChange={(e) => {
                      setName(e.target.value);
                      if (state === "saved") setState("idle");
                    }}
                  />
                </label>
              )}
              <div role="group" aria-label="How others see you" data-prevrow="">
                <div data-slab="felt">
                  <Avatar name={shown} icon={face} px={44} decorative />
                  <span data-nm="" title={shown}>
                    {shown}
                  </span>
                </div>
                <div data-slab="row">
                  <Avatar name={shown} icon={face} px={32} decorative />
                  <span data-nm="" title={shown}>
                    {shown}
                  </span>
                  <span data-you-tag="">You</span>
                </div>
              </div>
            </div>
          </div>
          <div data-pickcol="">
            <div role="tablist" aria-label="Face source" className="tt-tabs">
              {tabButton("portraits", "Portraits", "user")}
              {tabButton("customize", "Customize", "sliders")}
            </div>
            <div role="tabpanel" id={ids.panel} aria-labelledby={`${ids.panel}-${tab}`} ref={panel} data-panel="">
              {tab === "portraits" ? (
                <>
                  <h3 id={ids.faces}>Choose a face</h3>
                  <FaceGrid name={shown} value={face} stored={stored.face} onChange={choose} labelledBy={ids.faces} />
                </>
              ) : (
                <FaceCustomizer
                  face={custom}
                  onChange={(t) => {
                    setCustom(t);
                    choose(faceId(t));
                  }}
                />
              )}
            </div>
          </div>
        </div>
      </section>
      <Preferences me={me} oidc={oidc} />
      {oidc && <JiraSection announce={setLive} blocked={dirty ? "Save or discard your name and face first. Connecting leaves this page." : undefined} />}
      <SaveBar state={shownState} dirty={dirty} error={error} name={shown} face={face} onDiscard={discard} onSave={() => void save()} />
      <p role="status" aria-live="polite" className="sr-only" data-profile-live="">
        {live}
      </p>
    </div>
  );
}

/** Jira is OIDC-only; the org list is the one the frame already loads. */
function JiraSection({ announce, blocked }: { announce: (text: string) => void; blocked?: string }) {
  const orgs = useQuery({ queryKey: ["my-orgs"], queryFn: () => api<OrgMembership[]>("GET", "/api/orgs"), staleTime: 60_000, retry: false });
  return Array.isArray(orgs.data) && orgs.data.length > 0 ? <JiraConnection orgs={orgs.data} announce={announce} blocked={blocked} /> : null;
}

const THEMES = [
  { id: "light", label: "Light", icon: "sun" },
  { id: "dark", label: "Dark", icon: "moon" },
  { id: "system", label: "System", icon: "monitor" },
] as const;

/** Theme lives in this browser; sounds and sign-out apply at once, outside the save bar. */
function Preferences({ me, oidc }: { me: Me; oidc: boolean }) {
  const qc = useQueryClient();
  const say = useToast();
  const theme = useTheme();
  const headId = useId();
  const themeId = useId();
  const soundsId = useId();
  const [signingOut, setSigningOut] = useState(false);
  return (
    <section aria-labelledby={headId} data-profile-sec="">
      <h2 id={headId}>Preferences</h2>
      <p data-hint="" data-profile-instant="" style={{ margin: 0 }}>Saves instantly. Save and Discard cover only your name and face.</p>
      <div data-profile-prefs="">
        <div data-profile-pref="">
          <span id={themeId} data-profile-pref-label="">
            <TtIcon name="sun" />
            Theme
          </span>
          <div role="group" aria-labelledby={themeId} data-btn-group="">
            {THEMES.map((t) => (
              <button key={t.id} type="button" className="tt-btn" aria-pressed={theme.theme === t.id} onClick={() => theme.set(t.id)}>
                <TtIcon name={t.icon} size={16} />
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div data-profile-pref="">
          <label data-profile-pref-label="" htmlFor={soundsId}>
            <TtIcon name="volume" />
            Notification sounds
          </label>
          <input
              id={soundsId}
              type="checkbox"
              role="switch"
              className="tt-switch"
              checked={me.notificationSounds ?? false}
              onChange={(e) => {
                const on = e.target.checked;
                if (on) void notificationAudio.activate();
                else notificationAudio.stop();
                // The save shows the choice and then what the server holds; nothing to roll back here.
                saveNotificationSounds(qc, on, me.id).then(
                  () => say(on ? "Notification sounds on" : "Notification sounds off"),
                  (err) => say(errorText(err)),
                );
              }}
            />
        </div>
        {oidc && (
          <div data-profile-pref="">
            <span>
              <span data-profile-pref-label="">
                <TtIcon name="signout" />
                Signed in as {me.name}
              </span>
              <span data-hint="">Signs out of Parley on this browser, not your organization.</span>
            </span>
            <button
              type="button"
              className="tt-btn" data-line=""
              disabled={signingOut}
              onClick={() => {
                setSigningOut(true);
                api("DELETE", "/api/me")
                  .then(() => {
                    clearSessionMemory();
                    window.location.href = "/";
                  })
                  .catch((err) => {
                    say(errorText(err));
                    setSigningOut(false);
                  });
              }}
            >
              <TtIcon name="signout" size={16} />
              {signingOut ? "Signing out…" : "Sign out"}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
