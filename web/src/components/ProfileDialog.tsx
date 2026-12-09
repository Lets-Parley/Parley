import { useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, errorText, type Me } from "../lib/api";
import { useTheme, useToast } from "../lib/ui";
import { TtIcon } from "./TtIcon";
import { Avatar } from "./Avatar";
import { avatarIconIds } from "./avatarIcons";
import { AvatarPicker } from "./AvatarPicker";
import { buttonPrimary, buttonQuiet, ErrorRow, inputClass, labelClass, Modal } from "./Modal";
import { useAuthMode, clearSessionMemory } from "./NameGate";
import { notificationAudio } from "../lib/notificationAudio";
import { saveNotificationSounds } from "../lib/notificationSettings";

/**
 * Everything about you that this server holds: your name and the mark on your
 * chip.
 *
 * Which controls appear follows the auth mode, and between them they always
 * come to exactly one. In open mode the identity is a name in a cookie, so the
 * name is yours to change and there is no meaningful session to end. Under an
 * identity provider the name comes from the provider — the server refuses to
 * change it — and signing out is the thing that does mean something. The
 * avatar is yours either way: choosing a mark is not choosing a name.
 *
 * The picker is one native radio group, not a grid of aria-pressed buttons:
 * roving tabindex, arrow keys, the single tab stop and the selected-state
 * announcement all come from the platform, and the fieldset legend names the
 * group once. A bounded single-select set is what a radio group is for.
 *
 * The write is an explicit Save rather than a commit on close, so a failure has
 * somewhere to be said while the dialog is still on screen: the strip above the
 * footer keeps the choices and offers one retry. Nobody else is pushed the
 * change — they see it on their next envelope or reload — but the caller's own
 * queries are invalidated, so every chip on their own screen updates without a
 * reload.
 */
export function ProfileDialog({
  me,
  onClose,
  random = Math.random,
}: {
  me: Me;
  onClose: () => void;
  /** The Shuffle source; tests pass a fixed one. */
  random?: () => number;
}) {
  const qc = useQueryClient();
  const say = useToast();
  const mode = useAuthMode();
  const oidc = mode.data?.mode === "oidc";
  const nameFieldId = useId();
  const youId = useId();
  const prefsId = useId();
  const themeId = useId();
  const signOutId = useId();
  const theme = useTheme();
  const [picked, setPicked] = useState(me.avatarIcon ?? "");
  const [name, setName] = useState(me.name);
  const [sounds, setSounds] = useState(me.notificationSounds ?? false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const audioRequest = useRef(0);
  /** What the server holds. Save is dimmed while the form still matches it. */
  const [stored, setStored] = useState({
    icon: me.avatarIcon ?? "",
    name: me.name,
    sounds: me.notificationSounds ?? false,
  });
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const trimmed = name.trim();
  // An empty name is not a change to offer — the server would refuse it, and
  // dimming Save says so before the round trip.
  const dirty =
    picked !== stored.icon ||
    sounds !== stored.sounds ||
    (!oidc && trimmed !== stored.name && trimmed !== "");

  // Local sign-out: the cookie and its token row go, the identity provider's
  // own session is left alone. Someone on a shared machine must sign out there
  // too, which is why this says "Sign out" and not "Sign out everywhere".
  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError(null);
    try {
      await api("DELETE", "/api/me");
      clearSessionMemory();
      window.location.href = "/";
    } catch (e) {
      setSignOutError(errorText(e));
      setSigningOut(false);
    }
  }

  async function save() {
    // A ref, not `saving`: two clicks in one tick both see the state from
    // before setSaving re-rendered, and a second rename on the same cookie
    // races the first's token rotation.
    if (inFlight.current) return;
    inFlight.current = true;
    const request = ++audioRequest.current;
    const activation =
      sounds && sounds !== stored.sounds ? notificationAudio.activate() : undefined;
    if (!sounds && sounds !== stored.sounds) notificationAudio.stop();
    setSaving(true);
    try {
      if (sounds !== stored.sounds) {
        await saveNotificationSounds(qc, sounds);
        setStored((current) => ({ ...current, sounds }));
        if (sounds) {
          void activation?.then(async (ready) => {
            if (request !== audioRequest.current) return;
            setAudioBlocked(!ready);
            if (ready) await notificationAudio.play("poker-start");
          });
        } else {
          setAudioBlocked(false);
        }
      }
      if (picked !== stored.icon) {
        const updated = await api<Me>("PATCH", "/api/me/avatar", { icon: picked });
        qc.setQueryData(["me"], updated);
        setStored((current) => ({ ...current, icon: picked }));
      }
      // Last, because it rotates the session cookie: a failure after that
      // point would leave the retry button holding a token the server has
      // already replaced.
      if (!oidc && trimmed !== stored.name) {
        const updated = await api<Me>("POST", "/api/me", { name: trimmed });
        qc.setQueryData(["me"], updated);
        setStored((current) => ({ ...current, name: trimmed }));
      }
      // Only three keys carry an avatar: me, the space roster and the session
      // envelope. An unfiltered invalidateQueries() would refetch every mounted
      // query in an active room instead, for a change nobody else can see yet.
      // The keys are prefixes — the dialog knows neither slug nor session id.
      await Promise.all(
        [["me"], ["space"], ["session"]].map((queryKey) => qc.invalidateQueries({ queryKey })),
      );
      setStored({ icon: picked, name: trimmed, sounds });
      setFailed(null);
      say("Profile saved");
    } catch (e) {
      // Nothing is discarded and nothing is re-rendered: the choice stays
      // picked, and the strip below carries the retry.
      setFailed(errorText(e));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal title="Your profile" onClose={onClose} width="32rem">
      <section aria-labelledby={youId} data-profile-sec="">
        <h3 id={youId} data-profile-head="" className="text-sm font-bold">You</h3>
        <div data-profile-ident="">
          <div className="flex flex-col items-center gap-2">
            {/* Previewed against the name being typed, so the initials fallback
                shows what it will actually say. */}
            <Avatar name={trimmed || me.name} hue={me.avatarHue} icon={picked} size="md" />
            <button
              type="button"
              className={buttonQuiet + " inline-flex items-center gap-1.5 px-3 py-1 text-[12px]"}
              onClick={() => setPicked(avatarIconIds[Math.floor(random() * avatarIconIds.length)])}
            >
              <TtIcon name="shuffle" size={16} />
              Shuffle
            </button>
          </div>

          {oidc ? (
            <div className="min-w-0">
              <p className={labelClass + " mt-0"} data-label="">Display name</p>
              <p className="font-semibold text-ink">{me.name}</p>
              <p data-profile-hint="" className="text-[12px] text-ink-soft text-pretty">
                Your name comes from your organization's sign-in, so it is not
                editable here.
              </p>
            </div>
          ) : (
            <div className="min-w-0">
              <label htmlFor={nameFieldId} className={labelClass + " mt-0"} data-label="">
                Display name
              </label>
              <input
                id={nameFieldId}
                className={inputClass}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name"
                maxLength={64}
              />
            </div>
          )}
        </div>

        <AvatarPicker name={trimmed || me.name} hue={me.avatarHue} value={picked} onChange={setPicked} />
      </section>

      <section aria-labelledby={prefsId} data-profile-sec="">
        <h3 id={prefsId} data-profile-head="" className="text-sm font-bold">Preferences</h3>
        <div data-profile-prefs="">
          <div data-profile-pref="">
            <span id={themeId} data-profile-pref-label="">
              Theme
            </span>
            {/* Applied the moment it is picked: it lives in this browser, so
                there is nothing to save to the server. */}
            <div role="group" aria-labelledby={themeId} data-profile-seg="" className="flex gap-1">
              {THEMES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={theme.theme === t.id}
                  className={buttonQuiet + " inline-flex items-center gap-1.5 px-3 py-1 text-[12px]"}
                  onClick={() => theme.set(t.id)}
                >
                  <TtIcon name={t.icon} size={16} />
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <div data-profile-pref="">
            <label className="flex items-center gap-2 text-sm font-semibold" data-profile-pref-label="">
              <input
                type="checkbox"
                role="switch"
                data-profile-switch=""
                checked={sounds}
                onChange={(event) => {
                  audioRequest.current++;
                  setSounds(event.target.checked);
                  if (!event.target.checked) notificationAudio.stop();
                }}
              />
              Notification sounds
            </label>
            <button
              type="button"
              className={buttonQuiet + " inline-flex items-center gap-1.5 px-3 py-1 text-[12px]"}
              disabled={!sounds}
              onClick={() =>
                void notificationAudio.activate().then(async (ready) => {
                  setAudioBlocked(!ready);
                  if (ready) await notificationAudio.play("poker-start");
                })
              }
            >
              <TtIcon name="volume" size={16} />
              Test
            </button>
            {sounds && audioBlocked && (
              <button
                type="button"
                className={buttonQuiet + " px-3 py-1.5 text-[12px]"}
                onClick={() =>
                  void notificationAudio.activate().then(async (ready) => {
                    setAudioBlocked(!ready);
                    if (ready) await notificationAudio.play("poker-start");
                  })
                }
              >
                Enable audio in this tab
              </button>
            )}
          </div>
          {/* Only where it means something. In open mode the identity is just a
              name in a cookie, and "sign out" would promise more than it does. */}
          {oidc && (
            <div data-profile-pref="">
              <span className="min-w-0">
                <span data-profile-pref-label="" className="block">Signed in as {me.name}</span>
                <span id={signOutId} data-profile-hint="" className="block text-[12px] text-ink-soft">
                  Signs out of Parley on this browser, not your organization.
                </span>
              </span>
              <button
                type="button"
                aria-describedby={signOutId}
                className={buttonQuiet + " inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px]"}
                disabled={signingOut || saving}
                onClick={() => void signOut()}
              >
                <TtIcon name="signout" size={16} />
                {signingOut ? "Signing out…" : "Sign out"}
              </button>
            </div>
          )}
        </div>
      </section>

      {failed && (
        <div className="mt-4">
          <ErrorRow
            fail={{ msg: failed, retry: save }}
            onDismiss={() => setFailed(null)}
            onRetry={() => void save()}
          />
        </div>
      )}
      {signOutError && (
        <ErrorRow
          fail={{ msg: signOutError, retry: signOut }}
          onDismiss={() => setSignOutError(null)}
          onRetry={() => void signOut()}
        />
      )}

      <div className="mt-4 flex flex-wrap items-center justify-end gap-3">
        {dirty && <span data-profile-hint="" className="text-[12px] text-ink-faint">Not saved yet</span>}
        <button
          type="button"
          className={buttonPrimary}
          disabled={saving || signingOut || !dirty}
          onClick={() => void save()}
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </Modal>
  );
}

const THEMES = [
  { id: "light", label: "Light", icon: "sun" },
  { id: "dark", label: "Dark", icon: "moon" },
  { id: "system", label: "System", icon: "monitor" },
] as const;
