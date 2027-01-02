import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ThrowsProvider, TouchHint } from "../components/Throws";
import { safeDisplayName } from "../lib/displayName";
import { Felt } from "../components/Felt";
import { Seat } from "../components/Seat";
import { useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { BoardState } from "../lib/socket";
import { action, api, downloadRoomCSV, getBearer, type Me, type Person, type SpaceView } from "../lib/api";
import { forgetLinkGuest, linkGuestFor } from "../lib/links";
import { useSession } from "../lib/useSession";
import { useMe, NameGate } from "../components/NameGate";
import { AppShell } from "../components/AppShell";
import { LinkPanel } from "../components/LinkPanel";
import { Modal, buttonQuiet } from "../components/Modal";
import { RoomToolbar } from "../components/RoomToolbar";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { FacilitatorClaim, FacilitatorHandoff } from "../components/FacilitatorControls";
import { TtIcon } from "../components/TtIcon";
import { RoomHeaderContext } from "../lib/roomHeader";
import { getKind } from "../lib/kinds";
import { spaceApi } from "../lib/paths";
import { scrubSpaceAfterRemint } from "../lib/spaceCache";
import { roomInviteLink } from "../lib/invite";
import { ActionMenu, menuItem } from "../components/ActionMenu";
import { useCopy, useToast } from "../lib/ui";
import { EndedBanner } from "../components/EndedBanner";
import { usePluginPanels } from "../lib/usePluginPanels";
import { PluginPanel } from "../components/PluginPanel";
import { PluginChrome } from "../components/PluginChrome";
import { useNotificationSoundControls } from "../lib/useNotificationSoundControls";
import { notificationAudio } from "../lib/notificationAudio";
import { saveAnnounceThrows } from "../lib/notificationSettings";
import { useImpactSounds } from "../lib/useImpactSounds";
import { notificationCue } from "../lib/notifications";
import { DeadEnd } from "../components/DeadEnd";
import { Pending } from "../components/Pending";
import { StandupSummaryPage } from "./StandupSummaryPage";

export function SessionPage() {
  const { id = "" } = useParams();
  const [searchParams] = useSearchParams();
  if (searchParams.get("view") === "summary") return <StandupSummaryPage id={id} />;
  return <SessionRoom id={id} />;
}

function SessionRoom({ id }: { id: string }) {
  const qc = useQueryClient();
  // A link guest's name and hue come from the redemption it already did, kept
  // in session storage. Read once: the room must not change identity under a
  // re-render.
  const [stored] = useState(() => linkGuestFor(id));
  // Session storage is a cache, not the identity — a private window, a cleared
  // site or a second device has none of it, and the cookie is still perfectly
  // good. GET /api/me is open to a link principal for exactly this: without it
  // that guest resolves as nobody and lands in a name gate whose POST the
  // server refuses, which is a dead end rather than a lost preference.
  const me = useMe(!stored);
  const guest =
    stored ??
    (me.data?.linkSessionId === id
      ? { sessionId: id, me: me.data, expiresAt: me.data.linkExpiresAt ?? "" }
      : null);
  // A link principal is a guest of one room, whichever room this URL names;
  // `guest` above is only the match for this room.
  const isLinkPrincipal = !!guest || !!me.data?.linkSessionId;
  // Closing the tab drops the cached identity — session storage is per tab —
  // but not the seat: the cookie is scoped to the browsing session, so it
  // outlives the tab for as long as any window of this browser stays open, and
  // the recovery above seats the next person from it. Leaving is the reliable
  // version — it deletes the token server-side, so the seat ends whatever the
  // browser keeps. What the guest already said — votes, standup entries, CSV
  // attribution — stays in the room.
  const [left, setLeft] = useState(false);
  const liveIdentity = guest?.me ?? me.data ?? null;
  const [audioBlocked, setAudioBlocked] = useState(false);
  const onTransition = useCallback(
    (previous: import("../lib/api").Envelope, next: import("../lib/api").Envelope) => {
      if (!liveIdentity?.notificationSounds) return;
      const cue = notificationCue(previous, next, liveIdentity.id);
      if (cue) {
        void notificationAudio.play(cue).then((ready) => setAudioBlocked(!ready));
      }
    },
    [liveIdentity],
  );
  const session = useSession(id, !left, onTransition, liveIdentity?.id ?? "");
  useEffect(() => {
    if (!liveIdentity?.notificationSounds || left) notificationAudio.stop();
    return () => notificationAudio.stop();
  }, [id, liveIdentity?.id, liveIdentity?.notificationSounds, left]);
  useImpactSounds(!!liveIdentity?.notificationSounds && !left);
  const slug = session.data?.spaceSlug;
  const org = session.data?.orgSlug;
  const [linksOpen, setLinksOpen] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [deletedBoardId, setDeletedBoardId] = useState<string | null>(null);
  const current = session.data;
  useEffect(() => {
    if (current?.id !== deletedBoardId || current?.facilitatorId !== liveIdentity?.id || current?.endedAt ||
      session.status !== "live" || (current?.state as unknown as BoardState | undefined)?.disabled) setDeletedBoardId(null);
  }, [current, deletedBoardId, liveIdentity?.id, session.status]);
  const [boardBusy, setBoardBusy] = useState(false);
  const [endError, setEndError] = useState<string | null>(null);
  const toast = useToast();
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const inviteActions = useRef<HTMLSpanElement>(null);
  const copyInvite = useCopy();
  async function leave() {
    // Best effort on the wire, unconditional locally: whatever the server
    // says, this browser must stop presenting itself as the guest. Leave is
    // link-guest only; rememberOpenSession already skips link principals, so
    // clearing open-mode last-name here would wipe an unrelated prior seat.
    window.dispatchEvent(new Event("parley:session-cleared"));
    await api("DELETE", "/api/me").catch(() => {});
    forgetLinkGuest();
    qc.clear();
    setLeft(true);
  }

  // The sidebar's roster and session list come from the space, not the session
  // envelope — one cached query, shared with the space page. A guest is refused
  // the space view, so it is never asked for.
  const space = useQuery({
    queryKey: ["space", org, slug],
    queryFn: () => api<SpaceView>("GET", spaceApi(org ?? "", slug ?? "")),
    // Not while identity is still in flight: a guest recovering from the
    // cookie alone is not yet known to be one, and the space route is the one
    // request that must never be made on its behalf.
    enabled: !!slug && !!org && !guest && !me.isLoading,
    retry: false,
    // The roster's "in <room>" and its dot come from this read for anyone not
    // in this room; same cadence as the space page, so neither outlives ~30s.
    refetchInterval: 30_000,
  });

  // Hold the last known seat across a mid-room 401 so the expired-session
  // NameGate can overlay the room instead of unmounting half-typed standup
  // text or an estimate in progress. Adjusting state during render is the
  // React-documented way to keep a previous value without reading a ref.
  const [keptIdentity, setKeptIdentity] = useState<Me | null>(null);
  if (liveIdentity && liveIdentity !== keptIdentity) {
    setKeptIdentity(liveIdentity);
  }
  const needsName = !guest && !me.isLoading && me.data === null;
  const identity = liveIdentity ?? (needsName ? keptIdentity : null);
  // Bound to the person the toggle renders for, which under the expired-session overlay is the kept identity.
  const setAnnounceOthers = useCallback(
    (on: boolean) => void saveAnnounceThrows(qc, on, identity?.id).catch(() => toast("Couldn't change that. Try again.")),
    [qc, toast, identity?.id],
  );
  const roomPanels = usePluginPanels("room", session.data?.plugin ? session.data : undefined);
  const sounds = useNotificationSoundControls(identity, setAudioBlocked);

  async function prepareRemint() {
    if (org && slug) await scrubSpaceAfterRemint(qc, org, slug);
  }

  if (left) {
    return (
      <DeadEnd
        title="No seat in this room"
        home={false}
        why="You've left this room. The guest link is spent on this browser — ask whoever shared it for a new one if you need to come back."
      />
    );
  }
  if ((!stored && me.isLoading) || session.isLoading) {
    return <Pending>Pulling up a chair…</Pending>;
  }
  if (needsName && !identity) {
    return (
      <NameGate beforePublish={prepareRemint} onDone={() => void session.refetch()} />
    );
  }
  // An envelope with no org is broken for a member — a slug alone addresses no
  // space, so treating it as a failed session read keeps the regression
  // visible. For a link guest it is normal: RedactForGuest blanks OrgSlug and
  // SpaceSlug so the room never leaks tenancy the guest is not part of. The
  // sidebar lookup stays disabled either way (enabled: !!slug && !!org &&
  // !guest); only the room itself must still render for the guest.
  //
  // isError alone is not enough to tear the room down: useSession invalidates
  // on every reconnect with retry:false, so a single failed background refetch
  // keeps prior data. Unmounting Room here would destroy an unsaved standup
  // draft that lives in useState inside the room. Gate on data presence only.
  if (!session.data || (!guest && !session.data.orgSlug) || !identity) {
    return (
      <DeadEnd
        title="No seat in this room"
        home={!isLinkPrincipal}
        why={
          isLinkPrincipal
            ? "This link no longer works. Ask whoever shared it for a new one."
            : "This room doesn't exist, or you're not a member of its space. Ask a teammate for the space link — it seats you with just a display name."
        }
      />
    );
  }

  const env = session.data;
  const Room = getKind(env.kind)?.Room;
  const retro = env.kind === "core.retro";
  // The rooms whose toolbar, ended banner and chair controls this page draws.
  const hosted = retro || env.kind === "core.board";
  if (hosted && (session.status === "kicked" || session.status === "removed")) {
    return <DeadEnd title="You’ve left this room" home={!guest} why={`You no longer have access to this ${retro ? "retrospective" : "whiteboard"}.`} />;
  }
  const pluginUI = env.plugin;
  // A guest is never the facilitator, so the panel is never offered to one —
  // and the server refuses it either way.
  const isFacilitator = !guest && env.facilitatorId === identity.id;

  const isLive = env.endedAt === null;
  // An embedded principal is never handed the room code, so on a protected
  // space its copied link would dead-end at the code gate: offer none.
  const canInviteTeam = !guest && !!space.data && !!env.orgSlug && isLive && !(space.data.protected && !space.data.passcode);
  const canLink = isFacilitator && isLive;
  const canSetSounds = !guest && (env.kind === "poker" || env.kind === "standup");
  const copyTeamLink = () =>
    void copyInvite(
      roomInviteLink(env.orgSlug ?? "", env.spaceSlug, space.data?.passcode ?? "", env.id),
      "Invite link copied — it seats them in one click",
    );
  // The session URL only seats people already in the space, so the room hands
  // out the space's invite link with this room named: once they are in, they
  // land here. Passcode inside for members who can see it.
  const invite = (
    <>
      {(canInviteTeam || canLink) && (
        <span ref={inviteActions} className="contents">
          <ActionMenu
            label="Invite"
            triggerClassName={buttonQuiet + " tt-room-invite inline-flex items-center gap-1.5"}
            trigger={<><TtIcon name="link" /><span>Invite</span></>}
          >
            {(close) => (
              <>
                {canInviteTeam && (
                  <button type="button" className={menuItem} onClick={() => { close(); copyTeamLink(); }}>
                    Copy invite link for teammates
                  </button>
                )}
                {canLink && (
                  <button type="button" className={menuItem} onClick={() => { close(); setLinksOpen(true); }}>
                    Guest links for outsiders…
                  </button>
                )}
              </>
            )}
          </ActionMenu>
        </span>
      )}
      {canSetSounds && sounds.enabled && audioBlocked && (
        <button type="button" className={buttonQuiet + " shrink-0 whitespace-nowrap"} onClick={() => void sounds.recover()}>
          Enable audio in this tab
        </button>
      )}
    </>
  );
  // The header keeps Invite, Celebration animations and the theme while no room toolbar is
  // mounted: a plugin room, a switched-off ceremony, or a room still loading.
  // A plugin room has no room component to carry End and Hand off, so this
  // toolbar does. The server refuses both to anyone but the facilitator and
  // to every link principal; this only decides who is offered them.
  const canManage = isFacilitator && env.endedAt === null;
  // Each chair action clears a failure left by an earlier one.
  const chair = (fn: () => Promise<unknown>, failed: string) => {
    setEndError(null);
    return fn().then(
      () => true,
      () => (setEndError(failed), false),
    );
  };
  const board = env.kind === "core.board" ? env.state as unknown as BoardState : null;
  const bareToolbar = (
    <RoomToolbar
      kind="retro"
      presentHref=""
      present={false}
      canManage={canManage}
      canExport={!guest && (retro || (!!board && !getBearer()))}
      board={board && !board.disabled && session.status === "live" ? {
        frozen: board.frozen,
        busy: boardBusy,
        deleted: canManage ? () => setDeletedBoardId(env.id) : undefined,
        toggle: () => {
          setBoardBusy(true);
          const verb = board.frozen ? "unfreeze" : "freeze";
          void chair(() => action(env.id, verb, {}), `Could not ${verb} the board. Try again in Room options.`)
            .finally(() => setBoardBusy(false));
        },
      } : undefined}
      onAction={(a) => {
        if (a === "csv" && board) void chair(() => downloadRoomCSV(env.id), "Could not download the board. Try Export CSV again in Room options.");
        else if (a === "csv") window.location.assign(`/api/sessions/${env.id}/export.csv`);
        else if (a === "end") setConfirmEnd(true);
        else if (a === "handoff") setHandoffOpen(true);
      }}
    />
  );
  const closeLinks = () => {
    setLinksOpen(false);
    // Modal restores the original opener. A viewport change can replace it.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        inviteActions.current?.querySelector("button")?.focus();
      }
    });
  };

  const here = env.participants.filter((p) => env.presence.includes(p.userId));
  const first = (p: Person) => safeDisplayName(p.name).split(/\s+/)[0];
  // A shared first name shows in full, so two Carries are two people.
  const seats = here.map((p) => (
    <Seat key={p.userId} userId={p.userId} name={here.some((o) => o !== p && first(o) === first(p)) ? safeDisplayName(p.name) : first(p)} hue={p.avatarHue} icon={p.avatarIcon} me={p.userId === identity.id} facilitator={p.userId === env.facilitatorId} state={p.guest ? "guest" : undefined} size="md" />
  ));
  return (
    <>
      <RoomHeaderContext.Provider value={{ slot: headerSlot, lead: invite, sound: canSetSounds ? { on: sounds.enabled, toggle: () => void sounds.toggle(), busy: sounds.saving, label: sounds.enabled ? "Mute notification sounds" : "Unmute notification sounds" } : undefined }}>
      <AppShell
        room
        orgSlug={env.orgSlug}
        spaceSlug={env.spaceSlug}
        spaceName={space.data?.name ?? env.spaceSlug}
        title={env.title}
        me={identity}
        guest={!!guest}
        status={session.status}
        ended={env.endedAt !== null}
        onRetry={session.retryConnection}
        // In a room the roster is the room's, not the space's. Handing the
        // shell every space member put people in the header who had never
        // opened the meeting — the same confusion the table just stopped
        // causing, one row higher up.
        //
        // `at` is stitched on here because only the space endpoint fills it,
        // and the shell's member card reads it to answer "can I go sit with
        // them?". Without it the card told you somebody was "not in a session
        // right now" while you were both looking at them across this table.
        // Presence is the right source for someone seated here: the room
        // already knows who has a socket open, and a seat with no socket
        // genuinely is not here. For someone seated elsewhere, the space's
        // roster is the fallback: it is where a different session already
        // stitched its own `at` on for this person. A link guest is never in
        // space.data.members — it has no membership row — so this fallback
        // never fabricates a seat for one.
        //
        // Rebuilt each render rather than memoised: it is one map over a
        // roster the shell is about to walk twice anyway, and useMemo cannot
        // go here in any case — the early returns above it are conditional,
        // and a hook after them is a hook that does not always run.
        members={env.participants.map((p) => ({
          ...p,
          at: env.presence.includes(p.userId)
            ? { sessionId: env.id, title: env.title }
            : space.data?.members?.find((s) => s.userId === p.userId)?.at,
        }))}
        presence={env.presence}
        sessions={space.data?.sessions}
        kindOptions={space.data?.kindOptions}
        activeSessionId={env.id}
        guestNote={
          guest && (
            /* Say what the link is and when it runs out, so nobody discovers
               the second half by being dropped mid-round. */
            <span data-testid="link-guest-banner" className="contents">
              <strong>Guest link</strong>
              <span aria-hidden>·</span>
              <span>
this room only, until {new Date(guest.expiresAt).toLocaleString()}
              </span>
              <button type="button" onClick={leave}>
                Leave room
              </button>
            </span>
          )
        }
        navExtra={!guest && env.orgSlug ? <PluginChrome slot="nav" orgSlug={env.orgSlug} /> : null}
        actionsSlot={setHeaderSlot}
        actions={<PluginChrome slot="toolbar" env={env} selfId={identity.id} />}
      >
        <ThrowsProvider
          sessionId={env.id}
          meId={identity.id}
          people={env.participants}
          reactions={session.reactions}
          live={session.status === "live" && env.endedAt === null}
          throwsOn={env.throwsEnabled !== false}
          canSwitch={env.facilitatorId === identity.id && !guest}
          announceOthers={!guest && !!identity.announceThrows}
          setAnnounceOthers={guest ? undefined : setAnnounceOthers}
        >
        {!env.kindUnavailable && (hosted || (!Room && pluginUI)) && <>
          {!hosted && <Felt variant="slim" className="tt-throw-strip" role="group" aria-label="People in the room">{seats}</Felt>}
          <TouchHint />
          {env.endedAt !== null && (
            <div className="mx-auto w-full max-w-2xl p-4">
              <EndedBanner
                env={env}
                guest={!!guest}
                isFacilitator={isFacilitator}
                announce={false}
                onReopen={() => void chair(() => api("POST", `/api/sessions/${env.id}/reopen`), "Could not reopen the room. Try again.")}
              />
            </div>
          )}
          {hosted && isLive && <FacilitatorClaim compact env={env} isFacilitator={isFacilitator} guest={!!guest}
            onClaim={() => chair(() => api("POST", `/api/sessions/${env.id}/facilitator/claim`), "Could not take the chair. Try again.")} />}
        </>}
        {env.kindUnavailable ? (
          // The ceremony's plugin is switched off. Say so plainly: the room is
          // still here and comes back the moment somebody switches it on.
          //
          // This is asked first, before a Room component is looked for. The
          // server has already said this room's ceremony is not running and has
          // sent no state to run it with, so a component that happened to be
          // registered under the name would be a room's controls pointed at
          // nothing. A plugin kind's iframe is the same: without a live kind
          // there is no install to frame.
          <p
            data-testid="kind-unavailable"
            className="p-8 text-center text-(color:--tt-ink-soft) text-pretty"
          >
            This ceremony isn't running. The plugin that provides
            “{env.kind}” has been switched off — the room and everything in it
            are still here, and come back when an admin switches it on again.
          </p>
        ) : Room ? (
          <Suspense fallback={<><Pending>Opening the room…</Pending>{!hosted && bareToolbar}</>}>
            <Room
              key={`${env.id}:${identity.id}`}
              env={env}
              me={identity}
              status={session.status}
              guest={!!guest}
              kickReason={session.kickReason}
              kicked={session.kicked}
              seats={hosted && seats}
              deletedItemsOpen={canManage && deletedBoardId === env.id}
              onCloseDeletedItems={() => setDeletedBoardId(null)}
              cursors={env.kind === "core.board" ? session.cursors : undefined}
              catchUp={session.catchUp === env}
            />
          </Suspense>
        ) : pluginUI ? (
          <>
          <PluginPanel
            slot="room"
            name={pluginUI.name}
            display={roomPanels.find((p) => p.name === pluginUI.name)?.display}
            version={pluginUI.version}
            bundle={pluginUI.bundle}
            grants={pluginUI.grants}
            env={env}
            selfId={identity.id}
            onAction={(name, payload) =>
              action(env.id, name, payload, { "X-Parley-Plugin-Route": pluginUI.name })
            }
          />
          </>
        ) : (
          // Falling through to a room here would point one kind's controls at
          // another kind's state, so an unknown kind gets no room at all.
          <p className="p-8 text-center text-(color:--tt-ink-soft) text-pretty">
            This Parley doesn't know how to open a “{env.kind}” room. It may
            need a newer version.
          </p>
        )}
        </ThrowsProvider>
        {linksOpen && (
          <Modal title="Guest links" onClose={closeLinks} width="34rem">
            <div className="mt-4">
              <LinkPanel sessionId={env.id} ended={env.endedAt !== null} />
            </div>
          </Modal>
        )}
        {!Room && <PluginChrome slot="export-menu" env={env} selfId={identity.id} />}
        {(hosted || !Room || env.kindUnavailable) && bareToolbar}
        {endError && <p role="alert" className="p-4 text-center text-(color:--tt-ink-soft)">{endError}</p>}
        {canManage && (
          <FacilitatorHandoff
            env={env}
            open={handoffOpen}
            onOpenChange={setHandoffOpen}
            onTransfer={(p) =>
              chair(() => api("POST", `/api/sessions/${env.id}/facilitator`, { userId: p.userId }), "Could not hand off the room. Try again.")
            }
          />
        )}
        {confirmEnd && (
          <ConfirmDialog
            title="End this room?"
            action="End room"
            cancel="Keep going"
            onCancel={() => setConfirmEnd(false)}
            onConfirm={() => {
              setConfirmEnd(false);
              void chair(() => api("DELETE", `/api/sessions/${env.id}`), "Could not end the room. Try again.").then(
                (ok) => ok && toast("Room ended — members can still open the results"),
              );
            }}
          >
            This ends the room for everyone in it right now. What was said stays in
            the space, and you can reopen the room afterwards.
          </ConfirmDialog>
        )}
      </AppShell>
      </RoomHeaderContext.Provider>
      {needsName && (
        <NameGate beforePublish={prepareRemint} onDone={() => void session.refetch()} />
      )}
    </>
  );
}
