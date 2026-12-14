import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, type OrgMembership, type Person, type SessionSummary, type SpaceView } from "../lib/api";
import { useAuthMode, useMe } from "../components/NameGate";
import { AppShell } from "../components/AppShell";
import { Avatar } from "../components/Avatar";
import { ActionMenu, MenuDivider, menuItem } from "../components/ActionMenu";
import { ConfirmDialog, Impact } from "../components/ConfirmDialog";
import { TtIcon, type TtIconName } from "../components/TtIcon";
import { DecksPanel } from "../components/DecksPanel";
import { StandupSchedulePanel } from "../components/StandupSchedulePanel";
import { JiraEstimateField } from "../components/JiraEstimateField";
import { useCopy, useToast } from "../lib/ui";
import { inviteLink } from "../lib/invite";
import { LINK_LIFETIME_MS, LINK_REDEMPTION_CAP, linkUrl, type MintedLink, type SessionLink } from "../lib/links";
import { pluginsPath, spaceApi, spacePath } from "../lib/paths";
import { safeDisplayName } from "../lib/displayName";
import { DeadEnd } from "../components/DeadEnd";
import { Pending } from "../components/Pending";

const SECTIONS: ReadonlyArray<readonly [string, string, TtIconName]> = [
  ["access", "Access", "lock"],
  ["people", "People", "users"],
  ["rooms", "Rooms", "shuffle"],
  ["integrations", "Integrations", "plug"],
  ["danger", "Danger zone", "alert"],
];

/** The server lists at most this many rooms per space (store ListBySpace). */
const ROOM_LIST_LIMIT = 50;

const errText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/**
 * The section index, in the shell's nav slot: the phone drawer for free, and
 * the current section marked as you scroll.
 */
function SectionNav({ sections }: { sections: typeof SECTIONS }) {
  const [current, setCurrent] = useState(sections[0]?.[0] ?? "");
  // A clicked entry holds until the reader scrolls by hand, so the smooth
  // scroll it starts cannot mark a neighbor on the way.
  const held = useRef(false);
  useEffect(() => {
    const LINE = 160;
    const spy = (e: Event) => {
      if (held.current) return;
      const els = sections
        .map(([id]) => document.getElementById(id))
        .filter((el): el is HTMLElement => !!el)
        .sort((x, y) => (x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      if (!els.length) return;
      const box = e.target instanceof HTMLElement ? e.target : document.scrollingElement;
      if (box && box.scrollTop > 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 4) {
        setCurrent(els[els.length - 1].id);
        return;
      }
      // The first section, in reading order, that spans the line.
      const spanning = els.find((el) => {
        const r = el.getBoundingClientRect();
        return r.top <= LINE && r.bottom > LINE;
      });
      const passed = els.filter((el) => el.getBoundingClientRect().top <= LINE);
      setCurrent((spanning ?? passed[passed.length - 1] ?? els[0]).id);
    };
    const release = () => { held.current = false; };
    document.addEventListener("scroll", spy, { capture: true, passive: true });
    for (const t of ["wheel", "touchmove", "keydown"]) document.addEventListener(t, release, { passive: true });
    return () => {
      document.removeEventListener("scroll", spy, { capture: true });
      for (const t of ["wheel", "touchmove", "keydown"]) document.removeEventListener(t, release);
    };
  }, [sections]);
  return (
    <>
      <div data-nav-head="">Settings</div>
      {sections.map(([id, label, icon]) => [
        id === "danger" && <div key="rule" data-nav-rule="" aria-hidden="true" />,
        <a
          key={id}
          href={`#${id}`}
          data-nav-row=""
          data-bad={id === "danger" ? "" : undefined}
          aria-current={current === id ? "true" : undefined}
          onClick={() => { held.current = true; setCurrent(id); }}
        >
          <TtIcon name={icon} />
          <span>{label}</span>
        </a>,
      ])}
    </>
  );
}

/** A band: a heading and one purpose line on the left, its card on the right. */
function Band({ id, title, purpose, danger, children }: { id: string; title: string; purpose: string; danger?: boolean; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`h-${id}`} data-band="" data-danger={danger ? "" : undefined}>
      <header data-band-h="">
        <h2 id={`h-${id}`}>{danger && <TtIcon name="alert" size={16} />}{title}</h2>
        <p>{purpose}</p>
      </header>
      <div data-band-b="">{children}</div>
    </section>
  );
}

/** "Carrie Lawson", "Carrie Lawson and Derek Holt", or the first two "and N more". */
function ownerList(names: string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

/**
 * Everything that changes a space, on its own page. The query key is the
 * space page's, so arriving here serves from cache.
 */
export function SpaceSettingsPage() {
  const { org = "", slug = "" } = useParams();
  const qc = useQueryClient();
  const me = useMe();
  const auth = useAuthMode();
  const say = useToast();
  // Route changes do not move focus on their own.
  const column = useRef<HTMLDivElement>(null);

  const space = useQuery({
    queryKey: ["space", org, slug],
    queryFn: () => api<SpaceView>("GET", spaceApi(org, slug)),
    retry: false,
  });
  // The shell's own query: who is an org admin, and what the org is called.
  const orgs = useQuery({
    queryKey: ["my-orgs"],
    queryFn: () => api<OrgMembership[]>("GET", "/api/orgs"),
    staleTime: 60_000,
    retry: false,
  });
  const membership = Array.isArray(orgs.data) ? orgs.data.find((o) => o.slug === org) : undefined;
  const orgName = membership?.name || org;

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
  const owners = sp.members.filter((m) => m.role === "owner").map((m) => safeDisplayName(m.name));

  return (
    <AppShell
      orgSlug={org}
      spaceSlug={sp.slug}
      spaceName={sp.name}
      title="Settings"
      me={me.data ?? null}
      members={sp.members}
      presence={sp.members.filter((m) => m.at).map((m) => m.userId)}
      sessions={sp.sessions ?? []}
      canManage={canManage}
      crumbHeading={false}
      noNav={!canManage}
      navContent={canManage ? <SectionNav sections={SECTIONS} /> : undefined}
    >
      <div ref={column} tabIndex={-1} data-settings="" className="focus-target outline-none">
        <div data-pg="">
          {canManage ? (
            <>
              <PageHead org={org} slug={sp.slug} name={sp.name} onChanged={refresh} onError={say} />
              <AccessBand
                org={org}
                slug={sp.slug}
                orgName={orgName}
                passcode={sp.passcode ?? ""}
                visibility={sp.visibility ?? "private"}
                // Open auth: every visitor counts as the org, so the server refuses a listing.
                noSignin={auth.data?.mode === "open"}
                sessions={sp.sessions ?? []}
                onChanged={refresh}
                onError={say}
              />
              <Band id="people" title="People" purpose="Owners change everything on this page. Members play, and can pick a deck.">
                <MembersSection org={org} slug={sp.slug} name={sp.name} members={sp.members} meId={me.data?.id ?? ""} onChanged={refresh} onError={say} />
              </Band>
              <Band id="rooms" title="Rooms" purpose="What a new room starts with: the cards it deals and when a standup opens.">
                <div className="tt-card">
                  <DecksPanel org={org} slug={sp.slug} canManage onError={say} />
                  <StandupSchedulePanel org={org} slug={sp.slug} canManage />
                  {membership?.role === "admin" && (
                    <div className="tt-foot-row" data-plugins="">
                      <span>Ceremonies come from plugins.</span>
                      <Link className="tt-btn tt-btn-quiet" to={pluginsPath(org)} aria-label="Manage plugins">
                        <TtIcon name="plug" size={16} />Manage<TtIcon name="arrow-r" size={16} />
                      </Link>
                    </div>
                  )}
                </div>
              </Band>
              <Band id="integrations" title="Integrations" purpose="Where this space's standups are announced as they open, close and end.">
                <div className="tt-card">
                  {/* Keyed so a secret, draft or dialog never follows the owner to another space. */}
                  <StandupWebhook key={`${org}/${sp.slug}`} org={org} slug={sp.slug} />
                  <JiraEstimateField key={`jira/${org}/${sp.slug}`} org={org} slug={sp.slug} />
                </div>
              </Band>
              <DangerBand
                org={org}
                slug={sp.slug}
                name={sp.name}
                rooms={sp.sessions?.length ?? 0}
                members={sp.members.length}
                onError={say}
              />
            </>
          ) : (
            <>
              <header data-pg-head="">
                <div data-ttl="">
                  <h1>Decks and schedule</h1>
                  <p data-sub="">{sp.name}</p>
                </div>
              </header>
              <p className="tt-note" data-owner-note="">
                <TtIcon name="info" />
                <span>
                  <b>Only an owner can manage this space.</b>
                  {owners.length > 0 && ` Ask ${ownerList(owners)}.`} You can see the decks and the standup schedule here.
                </span>
              </p>
              {/* A member picks a deck and sees when the standup opens. */}
              <Band id="rooms" title="Rooms" purpose="What a new room starts with. Owners change these.">
                <div className="tt-card">
                  <DecksPanel org={org} slug={sp.slug} canManage={false} onError={say} />
                  <StandupSchedulePanel org={org} slug={sp.slug} canManage={false} />
                </div>
              </Band>
            </>
          )}
        </div>
      </div>
    </AppShell>
  );
}

type Common = { org: string; slug: string; onChanged: () => void; onError: (msg: string) => void };

/**
 * The space is the page's title. Rename swaps it for a field in place; the
 * address under it deliberately never changes with the name.
 */
function PageHead({ org, slug, name, onChanged, onError }: Common & { name: string }) {
  const say = useToast();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const hintId = useId();
  const trimmed = draft.trim();
  const hint = !trimmed ? "Enter a space name." : trimmed === name ? "Enter a different name to rename this space." : "";

  async function rename(e: FormEvent) {
    e.preventDefault();
    if (busy || hint) return;
    setBusy(true);
    setError("");
    try {
      await api("PATCH", spaceApi(org, slug), { name: trimmed });
      onChanged();
      setEditing(false);
      // The slug is in every invite already handed out, so it stays put.
      say(`Renamed — the link ${spacePath(org, slug)} still works`);
    } catch (err) {
      const msg = errText(err, "Could not rename this space.");
      setError(msg);
      onError(msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <header data-pg-head="">
      <div data-ttl="">
        {editing ? (
          <>
            <h1 className="sr-only">{name}</h1>
            <form onSubmit={(e) => void rename(e)} data-rowline="" data-rename="">
              <label className="tt-field">
                <span className="sr-only">Space name</span>
                <input
                  className="tt-input"
                  aria-describedby={hint ? hintId : undefined}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => e.key === "Escape" && (setEditing(false), setDraft(name))}
                  maxLength={64}
                  disabled={busy}
                  autoFocus
                />
              </label>
              <button type="submit" className="tt-btn tt-btn-quiet" disabled={busy || !!hint} aria-describedby={hint ? hintId : undefined}>
                {busy ? "Renaming…" : "Rename"}
              </button>
              {!busy && (
                <button type="button" className="tt-btn" onClick={() => (setEditing(false), setDraft(name), setError(""))}>Cancel</button>
              )}
            </form>
            {hint && !busy && <p id={hintId} className="tt-hint">{hint}</p>}
            {error && <p role="alert" className="tt-alert">{error}</p>}
          </>
        ) : (
          <div data-t1="">
            <h1>{name}</h1>
            <button type="button" className="tt-btn tt-btn-quiet" onClick={() => (setDraft(name), setEditing(true))}>
              <TtIcon name="pencil" size={16} />Rename
            </button>
          </div>
        )}
        <div data-t1="">
          <span data-slug=""><TtIcon name="link" size={16} /><span className="tt-mono">{spacePath(org, slug)}</span></span>
          <span className="tt-hint">Fixed, so invites already sent keep working.</span>
        </div>
      </div>
      <Link className="tt-btn tt-btn-quiet" data-hide-phone="" to={spacePath(org, slug)}>
        <TtIcon name="spaces" size={16} />Open space
      </Link>
    </header>
  );
}

/** Live guest links across the open rooms and those ended recently enough to hold one, judged against a clock that moves. */
function useLiveLinks(rooms: SessionSummary[]) {
  const lists = useQueries({
    queries: rooms.map((r) => ({
      queryKey: ["links", r.id],
      queryFn: () => api<{ links: SessionLink[] }>("GET", `/api/sessions/${r.id}/links`),
      retry: false,
    })),
  });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return rooms.flatMap((r, i) =>
    (lists[i]?.data?.links ?? [])
      .filter((l) => !l.revokedAt && new Date(l.expiresAt).getTime() > now)
      .map((link) => ({ link, title: r.title })),
  );
}

/** The door in one sentence: the join code crossed with the listing. */
function doorCopy(code: boolean, listed: boolean, org: string, links: number, noSignin = false) {
  const g = links ? ` ${links === 1 ? "One guest link is" : `${links} guest links are`} live, each for a single room.` : "";
  // Without sign-in every visitor counts as the org, so "the org" is everyone.
  const everyone = noSignin ? "Every visitor to this instance" : `Everyone in ${org}`;
  if (code && listed) return { title: "Behind a join code, and listed", line: `${everyone} can find it, but joining takes the code.${g}`, bad: false };
  if (code) return { title: "Behind a join code, and unlisted", line: `Only an invite link finds it, and joining takes the code. Org admins can still see that it exists.${g}`, bad: false };
  if (listed && noSignin) return { title: "Anyone who visits can walk in", line: `This instance has no sign-in, so every visitor can find it and join, with no code asked. Unlist it or add a join code.${g}`, bad: true };
  if (listed) return { title: `Anyone in ${org} can walk in`, line: `Everyone in ${org} can find it and join, with no code asked. Add a join code to change that.${g}`, bad: true };
  return { title: "Open, and unlisted", line: `Nobody finds it by browsing, but anyone holding the invite link can join.${g}`, bad: true };
}

/**
 * Two separate controls on purpose. The join code decides who gets in; the
 * listing decides who can find the space. Neither write touches the other, so
 * "listed but still behind its code" is a real state, and the door says so.
 */
function AccessBand({
  org,
  slug,
  orgName,
  passcode,
  visibility,
  noSignin,
  sessions,
  onChanged,
  onError,
}: Common & { orgName: string; passcode: string; visibility: "private" | "org"; noSignin: boolean; sessions: SessionSummary[] }) {
  const say = useToast();
  const copyText = useCopy();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<"rotate" | "remove" | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const listed = visibility === "org";
  const rooms = sessions.filter((s) => !s.endedAt);
  // A link is minted before its room ends and lives LINK_LIFETIME_MS, so a room
  // that ended longer ago than that cannot hold a usable one: skip the fetch.
  const linkable = sessions.filter((s) => !s.endedAt || Date.now() - Date.parse(s.endedAt) < LINK_LIFETIME_MS);
  const live = useLiveLinks(linkable);
  const door = doorCopy(!!passcode, listed, orgName, live.length, noSignin);

  const fail = (msg: string) => (setError(msg), onError(msg));

  async function copyInvite() {
    if (!(await copyText(inviteLink(org, slug, passcode), "Invite link copied", onError))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  async function setCode(open: boolean, done: string) {
    setAsking(null);
    setBusy(true);
    setError("");
    try {
      await api("POST", `${spaceApi(org, slug)}/passcode`, { open });
      onChanged();
      say(done);
    } catch (e) {
      fail(errText(e, "Could not update the join code."));
    } finally {
      setBusy(false);
    }
  }

  async function list(next: "private" | "org") {
    if (next === visibility) return;
    setBusy(true);
    setError("");
    try {
      await api("PATCH", `${spaceApi(org, slug)}/visibility`, { visibility: next });
      onChanged();
      say(next === "org" ? "Listed. Everyone in your org can find this space" : "Unlisted. Only a link or an invite finds this space");
    } catch (e) {
      fail(errText(e, "Could not change who can find this space."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Band id="access" title="Access" purpose="Two separate controls. The join code decides who gets in; listing decides who can find the space.">
      <div className="tt-card">
        <div data-door="" role="group" aria-labelledby="h-door">
          <div data-door-t="">
            <span data-door-ic="" data-bad={door.bad ? "" : undefined}><TtIcon name={passcode ? "lock" : "unlock"} /></span>
            <div>
              <h3 id="h-door">{door.title}</h3>
              <p>{door.line}</p>
            </div>
          </div>
          {passcode && (
            /* One row, never broken: it is the string people read aloud. */
            <p data-code-show="">
              <span className="sr-only">Join code {passcode}</span>
              {passcode.split("").map((c, i) => <span key={i} aria-hidden="true">{c}</span>)}
            </p>
          )}
          <div data-acts="">
            <button type="button" className="tt-btn tt-btn-piece" data-lead="" data-primary="invite" onClick={() => void copyInvite()}>
              <TtIcon name="link" size={16} />
              <span aria-live="polite">{copied ? "Copied" : "Copy invite link"}</span>
            </button>
            {passcode ? (
              <>
                <button type="button" className="tt-btn tt-btn-quiet" onClick={() => void copyText(passcode, "Join code copied", onError)}>
                  <TtIcon name="copy" size={16} />Copy code
                </button>
                <button type="button" className="tt-btn" disabled={busy} onClick={() => setAsking("rotate")}>
                  <TtIcon name="refresh" size={16} />New code…
                </button>
                <button type="button" className="tt-btn" disabled={busy} onClick={() => setAsking("remove")}>
                  <TtIcon name="unlock" size={16} />Remove join code…
                </button>
              </>
            ) : (
              <button type="button" className="tt-btn tt-btn-quiet" disabled={busy} onClick={() => void setCode(false, "Join code added. New members need it")}>
                <TtIcon name="lock" size={16} />Add a join code
              </button>
            )}
          </div>
          {error && <p role="alert" className="tt-alert">{error}</p>}
        </div>
        <div data-row="" data-split="" role="group" aria-labelledby="h-find">
          <div data-row-head="">
            <h3 id="h-find">Who can find it</h3>
            <p className="tt-hint">Being listed does not open the door. A space with a join code still asks for it.</p>
          </div>
          <div data-row-body="">
            <div data-btn-group="" role="group" aria-label="Listing">
              <button
                type="button"
                className="tt-btn"
                aria-pressed={listed}
                aria-describedby={noSignin && !listed ? "h-find-why" : undefined}
                disabled={busy || (noSignin && !listed)}
                onClick={() => void list("org")}
              >
                <TtIcon name="eye" size={16} />Listed
              </button>
              <button type="button" className="tt-btn" aria-pressed={!listed} disabled={busy} onClick={() => void list("private")}>
                <TtIcon name="eye-off" size={16} />Unlisted
              </button>
            </div>
            {noSignin && !listed ? (
              <p id="h-find-why" data-plain="">
                <TtIcon name="info" size={16} />
                Listing needs sign-in. This instance has no accounts, so every visitor would count as the org.
              </p>
            ) : (
              <p data-plain="">{listed ? `Shown in the ${orgName} directory.` : "Hidden from the directory."}</p>
            )}
          </div>
        </div>
        <GuestLinks rooms={rooms} live={live} onError={onError} />
      </div>
      {asking === "rotate" && (
        <ConfirmDialog
          title="Make a new join code?"
          action="New join code"
          danger={false}
          onConfirm={() => void setCode(false, "New join code, the old one stops working")}
          onCancel={() => setAsking(null)}
        >
          <Impact rows={[{ icon: "refresh", tone: "warn", text: "The old code stops working at once. People who already joined keep their seat; anyone still holding the old code is locked out." }]} />
        </ConfirmDialog>
      )}
      {asking === "remove" && (
        <ConfirmDialog
          title="Remove the join code?"
          action="Remove join code"
          onConfirm={() => void setCode(true, "Join code removed")}
          onCancel={() => setAsking(null)}
        >
          <Impact
            rows={[{
              icon: "unlock",
              tone: "warn",
              // Who walks in once the code goes follows the listing, and on an
              // instance without sign-in "the org" is every visitor.
              text: !listed
                ? "Anyone with the invite link can join without a code. You can add one again any time."
                : noSignin
                  ? "Every visitor to this instance can find it and join without a code. You can add one again any time."
                  : `Everyone in ${orgName} can find it and join without a code. You can add one again any time.`,
            }]}
          />
        </ConfirmDialog>
      )}
    </Band>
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
  const why = useId();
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
    <>
      <div className="tt-card tt-tcard">
        {members.length > 1 && owners === 1 && (
          <p className="tt-hint" data-card-hint="">Promote another member before removing or demoting the last owner.</p>
        )}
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
            {[...members].sort((x, y) => Number(y.role === "owner") - Number(x.role === "owner")).map((m) => {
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
                              aria-label={isOwner ? "Make member" : "Make owner"}
                              aria-describedby={last ? `${why}-role` : undefined}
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
                              {last && <small id={`${why}-role`} data-why="">Promote someone else first</small>}
                            </button>
                            <MenuDivider />
                            <button
                              type="button"
                              role="menuitem"
                              className={menuItem}
                              disabled={busy || last}
                              aria-label="Remove from space…"
                              aria-describedby={last ? `${why}-remove` : undefined}
                              onClick={() => (close(), setRemoving(m))}
                            >
                              Remove from space…
                              {last && <small id={`${why}-remove`} data-why="">A space needs an owner</small>}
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
          <div className="tt-foot-row">
            <span>Only you, for now.</span>
            <a className="tt-btn tt-btn-quiet" href="#access"><TtIcon name="link" size={16} />Copy the invite link</a>
          </div>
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
          <Impact rows={[{ icon: "door", tone: "warn", text: `${safeDisplayName(removing.name)} loses their seat in this space and any live room.` }]} />
        </ConfirmDialog>
      )}
    </>
  );
}

/** When a link dies, in the reader's own locale. */
const expiry = (iso: string) => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "soon" : at.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
};

/**
 * Guest links, one room each, through the per-session links API. Minting and
 * revoking are open to the room's facilitator or an owner of its space
 * (requireFacilitatorOrSpaceOwner, internal/api/authz.go); anyone else gets the
 * server's 403 message, inline and as a toast.
 */
function GuestLinks({
  rooms,
  live,
  onError,
}: {
  rooms: SessionSummary[];
  live: Array<{ link: SessionLink; title: string }>;
  onError: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const say = useToast();
  const copyText = useCopy();
  const [room, setRoom] = useState(rooms[0]?.id ?? "");
  const [minted, setMinted] = useState<{ id: string; url: string; title: string } | null>(null);
  const [revoking, setRevoking] = useState<{ link: SessionLink; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const roomId = useId();
  const urlId = useId();
  const chosen = rooms.find((r) => r.id === room) ?? rooms[0];
  // The room the picker shows now; a mint that answers after a change is dropped.
  const current = useRef(chosen?.id);
  useEffect(() => { current.current = chosen?.id; }, [chosen?.id]);
  const fail = (msg: string) => (setError(msg), onError(msg));

  async function create() {
    if (!chosen) return;
    setBusy(true);
    setError("");
    try {
      const id = chosen.id;
      const link = await api<MintedLink>("POST", `/api/sessions/${id}/links`);
      if (current.current === id) setMinted({ id: link.id, url: linkUrl(link.token), title: chosen.title });
      await qc.invalidateQueries({ queryKey: ["links", chosen.id] });
    } catch (e) {
      fail(errText(e, "Could not create a guest link."));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(link: SessionLink) {
    setRevoking(null);
    setError("");
    try {
      await api("DELETE", `/api/sessions/${link.sessionId}/links/${link.id}`);
      if (minted?.id === link.id) setMinted(null);
      await qc.invalidateQueries({ queryKey: ["links", link.sessionId] });
      say("Link revoked");
    } catch (e) {
      fail(errText(e, "Could not revoke that link."));
    }
  }

  return (
    <>
      <div data-row="">
        <div data-row-head="">
          <h3 id="h-guests">Guest links</h3>
          <p className="tt-hint">
            One room each. Seats whoever opens it in that room only, never as facilitator. Expires in 24 hours, up to {LINK_REDEMPTION_CAP} joins.
          </p>
        </div>
        <div data-row-body="">
          <div data-rowline="">
            <label className="tt-field" htmlFor={roomId}>
              Room
              <select id={roomId} className="tt-select" value={chosen?.id ?? ""} disabled={!rooms.length} onChange={(e) => (setRoom(e.target.value), setMinted(null))}>
                {rooms.length === 0 && <option value="">No open rooms</option>}
                {rooms.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
              </select>
            </label>
            <button type="button" className="tt-btn tt-btn-quiet" disabled={busy || !chosen} onClick={() => void create()}>
              <TtIcon name="plus" size={16} />Create link
            </button>
          </div>
          {error && <p role="alert" className="tt-alert"><TtIcon name="alert" size={16} />{error}</p>}
          {minted && (
            <div data-link-new="">
              <label className="tt-field" htmlFor={urlId}>Guest link for {minted.title}</label>
              <div data-rowline="">
                <input id={urlId} className="tt-input" readOnly value={minted.url} onFocus={(e) => e.target.select()} />
                <button type="button" className="tt-btn tt-btn-piece" data-lead="" onClick={() => void copyText(minted.url, "Guest link copied", onError).then((ok) => ok && setMinted(null))}>
                  <TtIcon name="copy" size={16} />Copy link
                </button>
              </div>
              <span className="tt-hint">Shown once: it goes when you copy it, change rooms or leave.</span>
            </div>
          )}
        </div>
      </div>
      <div data-row="" data-flush="">
        {live.length === 0 ? (
          <p data-empty-line="">
            <b>No guest links yet</b>
            <span>Create one above for a single room.</span>
          </p>
        ) : (
          <table className="tt-table">
            <caption className="sr-only">Live guest links</caption>
            <thead>
              <tr>
                <th scope="col">Room</th>
                <th scope="col" className="tt-hide-sm">Used</th>
                <th scope="col" className="tt-hide-sm">Expires</th>
                <th scope="col" className="tt-act"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {live.map(({ link, title }) => (
                <tr key={link.id}>
                  <td>
                    <div className="tt-nm">{title}</div>
                    <div className="tt-sub tt-only-sm">{link.redemptions} of {LINK_REDEMPTION_CAP} used · expires {expiry(link.expiresAt)}</div>
                  </td>
                  <td className="tt-hide-sm">{link.redemptions} of {LINK_REDEMPTION_CAP}</td>
                  <td className="tt-hide-sm">{expiry(link.expiresAt)}</td>
                  <td className="tt-act">
                    <button type="button" className="tt-btn tt-btn-quiet" aria-label={`Revoke the ${title} guest link`} onClick={() => setRevoking({ link, title })}>
                      <TtIcon name="x" size={16} />Revoke
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {revoking && (
        <ConfirmDialog
          title={`Revoke the ${revoking.title} guest link?`}
          action="Revoke link"
          onConfirm={() => void revoke(revoking.link)}
          onCancel={() => setRevoking(null)}
        >
          <Impact
            rows={[{
              icon: "key",
              tone: "warn",
              text: revoking.link.redemptions
                // The server ends every session the link seated; the count is lifetime use.
                ? `It stops working now, and anyone using it right now is removed from the room. It has been used ${revoking.link.redemptions} ${revoking.link.redemptions === 1 ? "time" : "times"}.`
                : "It stops working now. Nobody has used it yet.",
            }]}
          />
        </ConfirmDialog>
      )}
    </>
  );
}

/** What deleting removes, said with the counts the page actually has. */
/**
 * The space's standup webhook. Owner-only on the server, so it is only ever
 * rendered for an owner. Saving mints a new signing secret, shown once.
 */
function StandupWebhook({ org, slug }: { org: string; slug: string }) {
  const qc = useQueryClient();
  const say = useToast();
  const copyText = useCopy();
  const key = ["standup-webhook", org, slug];
  const url = `${spaceApi(org, slug)}/standup-webhook`;
  const hook = useQuery({ queryKey: key, queryFn: () => api<{ url: string | null }>("GET", url), retry: false });
  const current = hook.data?.url ?? null;
  const [draft, setDraft] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const [asking, setAsking] = useState<"rotate" | "remove" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fieldId = useId();
  const secretId = useId();
  const value = draft ?? current ?? "";

  async function save() {
    setAsking(null);
    setBusy(true);
    setError("");
    try {
      const out = await api<{ url: string; secret: string }>("PUT", url, { url: value.trim() });
      // A read started before the write must not land after it.
      await qc.cancelQueries({ queryKey: key });
      qc.setQueryData(key, { url: out.url });
      setDraft(null);
      setSecret(out.secret);
    } catch (e) {
      setError(errText(e, "Could not save the webhook."));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setAsking(null);
    setBusy(true);
    setError("");
    try {
      await api("DELETE", url);
      await qc.cancelQueries({ queryKey: key });
      qc.setQueryData(key, { url: null });
      setDraft(null);
      setSecret("");
      say("Webhook removed");
    } catch (e) {
      setError(errText(e, "Could not remove the webhook."));
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    // Saving over a live webhook rotates its secret; the receiver must learn the new one.
    if (current) return setAsking("rotate");
    // PUT is an upsert, so a cached "none set" could rotate a webhook another
    // owner just set. Ask the server first; a short race remains, since the
    // API has no conditional write.
    setBusy(true);
    const fresh = await hook.refetch();
    setBusy(false);
    if (fresh.status !== "success") return;
    if (fresh.data?.url) setAsking("rotate");
    else void save();
  }

  return (
    <div data-row="">
      <div data-row-head="">
        <h3>Standup webhook</h3>
        <p className="tt-hint">Parley posts each standup to one HTTPS address, signed with a secret only you see, once.</p>
      </div>
      <div data-row-body="">
        {hook.isLoading ? (
          <p className="tt-hint">Loading…</p>
        ) : hook.error instanceof ApiError && hook.error.status === 503 ? (
          <p className="tt-note" data-webhook-off="">
            <TtIcon name="info" />
            <span><b>Webhooks are off on this instance.</b> {hook.error.message}</span>
          </p>
        ) : (
          <>
            <form data-rowline="" onSubmit={(e) => void submit(e)}>
              <label className="tt-field" htmlFor={fieldId}>
                Webhook URL
                <input
                  id={fieldId}
                  className="tt-input"
                  type="url"
                  inputMode="url"
                  placeholder="https://hooks.example.com/standup"
                  value={value}
                  required
                  onChange={(e) => setDraft(e.target.value)}
                />
              </label>
              {/* No write until the server's answer is fresh: a stale "none set" would rotate without asking. */}
              <button type="submit" className="tt-btn tt-btn-quiet" disabled={busy || hook.status !== "success" || hook.fetchStatus !== "idle" || !value.trim()}>
                {current ? <><TtIcon name="refresh" size={16} />Save, new secret…</> : <><TtIcon name="plus" size={16} />Set webhook</>}
              </button>
              {current && (
                <button type="button" className="tt-btn" disabled={busy} onClick={() => setAsking("remove")}>
                  <TtIcon name="trash" size={16} />Remove…
                </button>
              )}
            </form>
            {hook.error && (
              <p role="alert" className="tt-alert">
                <TtIcon name="alert" size={16} />{errText(hook.error, "Could not load the webhook.")}
                <button type="button" className="tt-btn tt-btn-quiet" disabled={hook.fetchStatus !== "idle"} onClick={() => void hook.refetch()}>Retry</button>
              </p>
            )}
            {error && <p role="alert" className="tt-alert"><TtIcon name="alert" size={16} />{error}</p>}
            {secret && (
              <div data-link-new="" data-secret-new="">
                <label className="tt-field" htmlFor={secretId}>Signing secret</label>
                <div data-rowline="">
                  <input id={secretId} className="tt-input" readOnly value={secret} onFocus={(e) => e.target.select()} />
                  <button type="button" className="tt-btn tt-btn-piece" data-lead="" onClick={() => void copyText(secret, "Secret copied", say).then((ok) => ok && setSecret(""))}>
                    <TtIcon name="copy" size={16} />Copy secret
                  </button>
                </div>
                <span className="tt-hint">Shown once: Parley cannot show it again. Saving the webhook again makes a new one.</span>
              </div>
            )}
          </>
        )}
      </div>
      {asking === "rotate" && (
        <ConfirmDialog title="Make a new signing secret?" action="Save, new secret" danger={false} onConfirm={() => void save()} onCancel={() => setAsking(null)}>
          <Impact rows={[{ icon: "refresh", tone: "warn", text: "The old secret stops working. A delivery already on its way may still be signed with it; after that, deliveries fail the receiver's check until it has the new one." }]} />
        </ConfirmDialog>
      )}
      {asking === "remove" && (
        <ConfirmDialog title="Remove the standup webhook?" action="Remove webhook" onConfirm={() => void remove()} onCancel={() => setAsking(null)}>
          <Impact rows={[{ icon: "trash", tone: "warn", text: "Parley stops posting new standup events to it, though one already on its way may still arrive. You can set one again any time." }]} />
        </ConfirmDialog>
      )}
    </div>
  );
}

function deleteImpact(rooms: number, members: number): string {
  const people = `${members} ${members === 1 ? "member" : "members"}`;
  if (rooms === 0) return `Removes it for ${people}. It has no rooms or results yet. This cannot be undone.`;
  if (rooms >= ROOM_LIST_LIMIT) return `Removes at least ${ROOM_LIST_LIMIT} rooms and every result, for ${people}. This cannot be undone.`;
  return `Removes its ${rooms} ${rooms === 1 ? "room" : "rooms"} and every result, for ${people}. This cannot be undone.`;
}

/** Deleting the space. Nothing here is recoverable, so the name is typed back. */
function DangerBand({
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
  const impact = deleteImpact(rooms, members);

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
    <Band id="danger" title="Danger zone" purpose="Nothing here can be taken back." danger>
      <div className="tt-card">
        <div data-row="">
          <div data-row-head="">
            <h3>Delete this space</h3>
            <p className="tt-hint">{impact}</p>
          </div>
          <div data-row-body="">
            <div>
              <button type="button" className="tt-btn tt-btn-danger" onClick={() => setAsking(true)}>
                <TtIcon name="trash" size={16} />Delete space…
              </button>
            </div>
          </div>
        </div>
      </div>
      {asking && (
        <ConfirmDialog title={`Delete ${name}?`} action="Delete space" word={name} onConfirm={() => void destroy()} onCancel={() => setAsking(false)}>
          <Impact rows={[{ icon: "alert", tone: "warn", text: impact }]} />
        </ConfirmDialog>
      )}
    </Band>
  );
}
