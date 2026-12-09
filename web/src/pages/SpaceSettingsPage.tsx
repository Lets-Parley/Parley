import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Person, type SpaceView } from "../lib/api";
import { useMe } from "../components/NameGate";
import { AppShell } from "../components/AppShell";
import { Avatar } from "../components/Avatar";
import { ActionMenu, MenuDivider, menuItem } from "../components/ActionMenu";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { TtIcon } from "../components/TtIcon";
import { DecksPanel } from "../components/DecksPanel";
import { StandupSchedulePanel } from "../components/StandupSchedulePanel";
import { useCopy, useToast } from "../lib/ui";
import { inviteLink } from "../lib/invite";
import { spaceApi, spacePath } from "../lib/paths";
import { safeDisplayName } from "../lib/displayName";
import { DeadEnd } from "../components/DeadEnd";
import { Pending } from "../components/Pending";

const SECTIONS = [
  ["general", "General"],
  ["access", "Access"],
  ["members", "Members"],
  ["decks", "Decks"],
  ["standup", "Standup schedule"],
  ["danger", "Danger zone"],
] as const;

const errText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/**
 * Everything that changes a space, on its own page, built from
 * space-settings.html: a section index beside General, Access, Members,
 * Decks, Standup schedule and the Danger zone.
 *
 * The query key is the space page's, so arriving here serves from cache.
 */
export function SpaceSettingsPage() {
  const { org = "", slug = "" } = useParams();
  const qc = useQueryClient();
  const me = useMe();
  const say = useToast();
  // Route changes do not move focus on their own.
  const column = useRef<HTMLDivElement>(null);

  const space = useQuery({
    queryKey: ["space", org, slug],
    queryFn: () => api<SpaceView>("GET", spaceApi(org, slug)),
    retry: false,
  });

  const ready = !!space.data;
  useEffect(() => {
    if (ready) column.current?.focus();
  }, [ready]);

  const refresh = () => void qc.invalidateQueries({ queryKey: ["space", org, slug] });

  if (space.isLoading || me.isLoading) return <Pending>Finding the table…</Pending>;
  if (!space.data) {
    return <DeadEnd title="No table here, or it isn't open to you." why="Check the link with your team." />;
  }

  const sp = space.data;
  // Settings is not a way in: somebody who has not joined belongs at the gate.
  if (sp.members === undefined) return <Navigate to={spacePath(org, slug)} replace />;

  // Hiding a control is a courtesy; the server answers 403 to a member anyway.
  const canManage = sp.members.find((m) => m.userId === me.data?.id)?.role === "owner";
  const sections = canManage ? SECTIONS : SECTIONS.filter(([id]) => id === "decks" || id === "standup");

  return (
    <AppShell
      tabletop
      orgSlug={org}
      spaceSlug={sp.slug}
      spaceName={sp.name}
      title="Settings"
      me={me.data ?? null}
      members={sp.members}
      presence={sp.members.filter((m) => m.at).map((m) => m.userId)}
      sessions={sp.sessions ?? []}
      canManage={canManage}
    >
      <div ref={column} tabIndex={-1} data-settings="" className="focus-target outline-none">
        <nav aria-label="Settings sections" data-settings-nav="">
          {sections.map(([id, label]) => (
            <a key={id} href={`#${id}`} data-bad={id === "danger" ? "" : undefined}>{label}</a>
          ))}
        </nav>
        <div data-settings-body="">
          {!canManage && (
            <p className="tt-note" data-wide="">
              Only an owner can manage this space. Ask one of them; the roster in the sidebar says who they are.
            </p>
          )}
          {canManage && (
            <>
              <GeneralSection org={org} slug={sp.slug} name={sp.name} onChanged={refresh} onError={say} />
              <AccessSection
                org={org}
                slug={sp.slug}
                passcode={sp.passcode ?? ""}
                visibility={sp.visibility ?? "private"}
                onChanged={refresh}
                onError={say}
              />
              <MembersSection org={org} slug={sp.slug} name={sp.name} members={sp.members} meId={me.data?.id ?? ""} onChanged={refresh} onError={say} />
            </>
          )}
          {/* A member picks a deck and sees when the standup opens; only the
              controls are an owner's. Both panels carry their own heading. */}
          <div id="decks" data-settings-sec="">
            <DecksPanel org={org} slug={sp.slug} canManage={canManage} onError={say} />
          </div>
          <div id="standup" data-settings-sec="">
            <StandupSchedulePanel org={org} slug={sp.slug} canManage={canManage} />
          </div>
          {canManage && (
            <DangerSection
              org={org}
              slug={sp.slug}
              name={sp.name}
              rooms={sp.sessions?.length ?? 0}
              members={sp.members.length}
              onError={say}
            />
          )}
        </div>
      </div>
    </AppShell>
  );
}

type Common = { org: string; slug: string; onChanged: () => void; onError: (msg: string) => void };

/** The name, and the address that deliberately never changes with it. */
function GeneralSection({ org, slug, name, onChanged, onError }: Common & { name: string }) {
  const say = useToast();
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const fieldId = useId();
  const hintId = useId();
  const trimmed = draft.trim();
  const hint = !trimmed ? "Enter a space name." : trimmed === name ? "Enter a different name to rename this space." : "";

  async function rename(e: FormEvent) {
    e.preventDefault();
    if (busy || hint) return;
    setBusy(true);
    try {
      await api("PATCH", spaceApi(org, slug), { name: trimmed });
      onChanged();
      // The slug is in every invite already handed out, so it stays put.
      say(`Renamed — the link ${spacePath(org, slug)} still works`);
    } catch (err) {
      onError(errText(err, "Could not rename this space."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="general" aria-labelledby="h-general" data-settings-sec="">
      <h2 id="h-general">General</h2>
      <div className="tt-card" data-block="">
        <form onSubmit={(e) => void rename(e)} data-rowline="">
          <label htmlFor={fieldId} className="tt-field">
            Space name
            <input
              id={fieldId}
              className="tt-input"
              aria-describedby={hint ? hintId : undefined}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={64}
            />
          </label>
          <button type="submit" className="tt-btn tt-btn-quiet" disabled={busy || !!hint} aria-describedby={hint ? hintId : undefined}>
            {busy ? "Renaming…" : "Rename"}
          </button>
        </form>
        {hint && <p id={hintId} className="tt-hint">{hint}</p>}
        <div className="tt-field">
          Address
          <span data-slug=""><TtIcon name="link" size={16} /><span className="tt-mono">{spacePath(org, slug)}</span></span>
          <span className="tt-hint">Fixed, so invites already sent keep working.</span>
        </div>
      </div>
    </section>
  );
}

/**
 * Two separate controls on purpose. The join code decides who gets in; the
 * listing decides who can find the space. Neither write touches the other, so
 * "listed but still behind its code" is a real state, and the copy says so.
 */
function AccessSection({
  org,
  slug,
  passcode,
  visibility,
  onChanged,
  onError,
}: Common & { passcode: string; visibility: "private" | "org" }) {
  const say = useToast();
  const copyText = useCopy();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<"rotate" | "remove" | null>(null);
  const [copied, setCopied] = useState(false);
  const listed = visibility === "org";

  async function copyInvite() {
    if (!(await copyText(inviteLink(org, slug, passcode), "Invite link copied", onError))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  async function door(open: boolean, done: string) {
    setAsking(null);
    setBusy(true);
    try {
      await api("POST", `${spaceApi(org, slug)}/passcode`, { open });
      onChanged();
      say(done);
    } catch (e) {
      onError(errText(e, "Could not update the join code."));
    } finally {
      setBusy(false);
    }
  }

  async function list(next: "private" | "org") {
    if (next === visibility) return;
    setBusy(true);
    try {
      await api("PATCH", `${spaceApi(org, slug)}/visibility`, { visibility: next });
      onChanged();
      say(next === "org" ? "Listed. Everyone in your org can find this space" : "Unlisted. Only a link or an invite finds this space");
    } catch (e) {
      onError(errText(e, "Could not change who can find this space."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="access" aria-labelledby="h-access" data-settings-sec="">
      <h2 id="h-access">Access</h2>
      <div className="tt-card" data-block="" aria-labelledby="h-join" role="group">
        <h3 id="h-join">Who can join</h3>
        <p data-status="">
          <TtIcon name="lock" />
          {passcode ? "Protected: new members need the join code" : "No join code: anyone with the link can join"}
        </p>
        {passcode && (
          /* Never broken across lines: it is the string people read aloud. */
          <p data-code-show="">
            <span className="sr-only">Join code {passcode}</span>
            {passcode.split("").map((c, i) => <span key={i} aria-hidden="true">{c}</span>)}
          </p>
        )}
        <div data-acts="">
          <button type="button" className="tt-btn tt-btn-piece" onClick={() => void copyInvite()}>
            <TtIcon name="link" size={16} />
            <span aria-live="polite">{copied ? "Copied" : "Copy invite link"}</span>
          </button>
          {passcode ? (
            <>
              <button type="button" className="tt-btn tt-btn-quiet" onClick={() => void copyText(passcode, "Join code copied", onError)}>
                Copy code
              </button>
              <button type="button" className="tt-btn tt-btn-quiet" disabled={busy} onClick={() => setAsking("rotate")}>
                <TtIcon name="refresh" size={16} />
                New code…
              </button>
              <button type="button" className="tt-btn tt-btn-quiet" disabled={busy} onClick={() => setAsking("remove")}>
                Remove join code…
              </button>
            </>
          ) : (
            <button type="button" className="tt-btn tt-btn-quiet" disabled={busy} onClick={() => void door(false, "Join code added. New members need it")}>
              <TtIcon name="lock" size={16} />
              Add a join code
            </button>
          )}
        </div>
      </div>
      <div className="tt-card" data-block="" aria-labelledby="h-find" role="group">
        <h3 id="h-find">Who can find it</h3>
        <div data-btn-group="" role="group" aria-label="Listing">
          <button type="button" className="tt-btn" aria-pressed={listed} disabled={busy} onClick={() => void list("org")}>Listed</button>
          <button type="button" className="tt-btn" aria-pressed={!listed} disabled={busy} onClick={() => void list("private")}>Unlisted</button>
        </div>
        <p>
          {listed
            ? "Everyone in your org sees this space in the directory."
            : "Only a link or an invite finds this space. Org admins can still see that it exists, its name and its size, never what is said in it."}
        </p>
        <p className="tt-hint">Being listed does not open the door. A space with a join code still asks for it.</p>
      </div>
      {asking === "rotate" && (
        <ConfirmDialog
          title="Make a new join code?"
          action="New join code"
          danger={false}
          onConfirm={() => void door(false, "New join code, the old one stops working")}
          onCancel={() => setAsking(null)}
        >
          The old code stops working at once. People who already joined keep their seat; anyone still holding the old code is locked out.
        </ConfirmDialog>
      )}
      {asking === "remove" && (
        <ConfirmDialog
          title="Remove the join code?"
          action="Remove join code"
          onConfirm={() => void door(true, "Join code removed")}
          onCancel={() => setAsking(null)}
        >
          Anyone with the link can join without a code. You can add one again any time.
        </ConfirmDialog>
      )}
    </section>
  );
}

/** Who is in the space and who runs it. The server enforces every rule here too. */
function MembersSection({
  org,
  slug,
  name,
  members,
  meId,
  onChanged,
  onError,
}: Common & { name: string; members: Person[]; meId: string }) {
  const say = useToast();
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<Person | null>(null);
  const owners = members.filter((m) => m.role === "owner").length;

  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await work();
      onChanged();
      say(done);
    } catch (e) {
      onError(errText(e, "Could not update that member."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="members" aria-labelledby="h-members" data-settings-sec="">
      <h2 id="h-members">Members</h2>
      {members.length > 1 && owners === 1 && (
        <p className="tt-hint">Promote another member before removing or demoting the last owner.</p>
      )}
      <div className="tt-card tt-tcard">
        <table className="tt-table">
          <caption className="sr-only">Members of {name}</caption>
          <thead>
            <tr>
              <th scope="col">Member</th>
              <th scope="col">Role</th>
              <th scope="col" className="tt-act"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => {
              const shown = safeDisplayName(m.name);
              const isOwner = m.role === "owner";
              // The server refuses to strand a space without an owner.
              const last = isOwner && owners < 2;
              return (
                <tr key={m.userId}>
                  <td>
                    <div className="tt-who">
                      <Avatar name={m.name} hue={m.avatarHue} icon={m.avatarIcon} size="sm" decorative />
                      <div className="tt-nm">
                        {shown}
                        {m.userId === meId && <span className="tt-sub"> (you)</span>}
                      </div>
                    </div>
                  </td>
                  <td><span className="tt-badge">{isOwner ? "Owner" : "Member"}</span></td>
                  <td className="tt-act">
                    {members.length > 1 && (
                      <ActionMenu label={`Actions for ${shown}`} triggerTip="Actions" trigger={<TtIcon name="more" />} triggerClassName="tt-btn tt-btn-icon" menu>
                        {(close) => (
                          <>
                            <button
                              type="button"
                              role="menuitem"
                              className={menuItem}
                              disabled={busy || last}
                              onClick={() => {
                                close();
                                const role = isOwner ? "member" : "owner";
                                void run(
                                  () => api("POST", `${spaceApi(org, slug)}/members/${m.userId}/role`, { role }),
                                  role === "owner" ? `${shown} can now manage this space` : `${shown} is a member again`,
                                );
                              }}
                            >
                              {isOwner ? "Make member" : "Make owner"}
                            </button>
                            <MenuDivider />
                            <button
                              type="button"
                              role="menuitem"
                              className={menuItem}
                              disabled={busy || last}
                              onClick={() => (close(), setRemoving(m))}
                            >
                              Remove from space…
                            </button>
                          </>
                        )}
                      </ActionMenu>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {members.length === 1 && (
          <p className="tt-foot-row">Only you, for now. Copy the invite link under Access to bring the team in.</p>
        )}
      </div>
      {removing && (
        <ConfirmDialog
          title={`Remove ${safeDisplayName(removing.name)}?`}
          action={`Remove ${safeDisplayName(removing.name)}`}
          onConfirm={() => {
            const m = removing;
            setRemoving(null);
            void run(() => api("DELETE", `${spaceApi(org, slug)}/members/${m.userId}`), `${safeDisplayName(m.name)} no longer has a seat here`);
          }}
          onCancel={() => setRemoving(null)}
        >
          {safeDisplayName(removing.name)} loses their seat in this space and any live room.
        </ConfirmDialog>
      )}
    </section>
  );
}

/** Deleting the space. Nothing here is recoverable, so the name is typed back. */
function DangerSection({
  org,
  slug,
  name,
  rooms,
  members,
  onError,
}: Omit<Common, "onChanged"> & { name: string; rooms: number; members: number }) {
  const navigate = useNavigate();
  const say = useToast();
  const [asking, setAsking] = useState(false);
  const impact = `Removes its ${rooms} ${rooms === 1 ? "room" : "rooms"} and every result, for ${members} ${members === 1 ? "member" : "members"}. This cannot be undone.`;

  async function destroy() {
    setAsking(false);
    try {
      await api("DELETE", spaceApi(org, slug));
      say(`${name} is gone`);
      void navigate("/");
    } catch (err) {
      onError(errText(err, "Could not delete this space."));
    }
  }

  return (
    <section id="danger" aria-labelledby="h-danger" data-settings-sec="" data-wide="">
      <h2 id="h-danger">Danger zone</h2>
      <div className="tt-card" data-danger-block="">
        <div>
          <h3>Delete this space</h3>
          <p>{impact}</p>
        </div>
        <button type="button" className="tt-btn tt-btn-danger" onClick={() => setAsking(true)}>
          Delete space…
        </button>
      </div>
      {asking && (
        <ConfirmDialog title={`Delete ${name}?`} action="Delete space" word={name} onConfirm={() => void destroy()} onCancel={() => setAsking(false)}>
          {impact}
        </ConfirmDialog>
      )}
    </section>
  );
}
