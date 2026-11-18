import { useDocumentTitle, useTheme } from "../lib/ui";
import { useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { useSession } from "../lib/useSession";
import type { Envelope, Person } from "../lib/api";
import { useFanReflow } from "../lib/fanMotion";
import type { ConnectionStatus } from "../lib/socket";
import { focusedParentId, splitFanOf } from "../lib/splitFan";
import { SplitStrip, StoryTree } from "../components/StoryTree";
import { safeDisplayName } from "../lib/displayName";
import { faceOf } from "../components/Table";
import { heroOf, spreadOf, spreadText } from "../components/ResultsPanel";
import { resultStampsAt } from "../lib/motion";
import { Timer } from "./StandupRoom";
import { sessionTally } from "../lib/derive";

// The same guest tell every other roster shows — PokerRoom, StandupRoom and
// Table all render " · guest" the same way, so this page matches rather than
// inventing its own.
function GuestMark({ person }: { person: Person }) {
  return person.guest ? <span className="font-normal text-ink-faint"> · guest</span> : null;
}

/**
 * A read-only view of a room for a shared screen or a meeting's main stage.
 * It depends on nothing but the session id and the envelope every participant
 * is already sent, so it can never show more than a seat at the table would.
 */
export function PresentPage({ id: given }: { id?: string } = {}) {
  const params = useParams();
  const id = given ?? params.id ?? "";
  const session = useSession(id);
  const env = session.data;
  useDocumentTitle(env ? `${env.title} - Parley` : undefined);
  // This page has no theme control. useTheme is what copies the saved
  // light/dark choice onto <html>; a direct load otherwise follows the OS.
  useTheme();
  if (session.isLoading) {
    return <p className="p-8 text-center text-ink-faint">Pulling up a chair…</p>;
  }
  if (!env) {
    return (
      <main className="flex min-h-dvh items-center justify-center p-8 text-center">
        <h1 className="font-display text-3xl">This room can't be shown</h1>
      </main>
    );
  }
  return (
    <main className="min-h-dvh bg-felt p-6 text-ink sm:p-12">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-lg text-ink-soft wrap-anywhere">{env.title}</p>
        {env.endedAt && <p className="font-semibold text-ink-soft">Session ended</p>}
      </header>
      {session.status !== "live" && (
        <p role="status" className="mt-4 rounded-chip bg-surface px-4 py-3 font-semibold text-stop">
          {session.status === "removed" || session.status === "kicked"
            ? "Access ended — this display is no longer updating."
            : session.status === "stale"
              ? "Connection lost — showing the last received state. It may be out of date."
              : "Reconnecting — showing the last received state until the connection returns."}
        </p>
      )}
      {env.kind === "poker" && env.endedAt ? (
        <PokerEnded env={env} />
      ) : env.kind === "poker" ? (
        <Poker env={env} status={session.status} />
      ) : env.kind === "standup" ? (
        <Standup env={env} live={session.status === "live"} />
      ) : (
        <h1 className="mt-6 font-display text-4xl">This ceremony has no presenter view</h1>
      )}
    </main>
  );
}

const isNeverHeld = () => false;

function PokerEnded({ env }: { env: Envelope }) {
  const { planning, estimated, line } = sessionTally(env.state.stories);
  const left = planning.length - estimated.length;
  return (
    <>
      <h1 className="mt-4 text-3xl font-bold tracking-tight sm:text-5xl">{line}</h1>
      {left > 0 && <p className="mt-3 text-2xl text-ink-soft">{left} not estimated</p>}
      {estimated.length > 0 && (
        <ul aria-label="Estimated" className="mt-6 flex flex-col gap-2 text-2xl">
          {estimated.map((s) => (
            <li key={s.id} className="flex justify-between gap-6 rounded-panel bg-surface px-6 py-3 shadow-rest">
              <span className="min-w-0 font-semibold wrap-anywhere">{s.title || s.ref || "Ad hoc round"}</span>
              <span className="font-mono">{faceOf(s.estimate!)}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Poker({ env, status }: { env: Envelope; status: ConnectionStatus }) {
  const st = env.state;
  const story = st.stories.find((s) => s.id === st.currentStoryId);
  const fan = splitFanOf(st, focusedParentId(st, null));
  const isParentOnTable = Boolean(fan && !fan.isAdopted && story?.id === fan.parent.id);
  const stage = useRef<HTMLDivElement>(null);
  const reflowFan = useFanReflow(stage, isNeverHeld);
  const voted = new Set(story?.votedUserIds ?? []);
  const votes = env.revealed ? (story?.votes ?? []) : [];
  const valueOf = (userId: string) => votes.find((v) => v.userId === userId)?.value;
  const hero = env.revealed && story?.results ? heroOf(story.results, st.deck.values) : null;
  const spread = hero && story?.results ? spreadOf(story.results, st.deck.values) : undefined;
  // Stamp the answer in only when this mount watched the reveal happen; a view
  // opened, reloaded or reconnected after it renders the number at once.
  const [wasHidden] = useState(!env.revealed);
  const seats = env.participants.filter((p) => !p.spectator);
  return (
    <div ref={stage} data-fan-scope className="relative flex flex-col gap-5">
      {fan && (
        <>
          <div data-fan-item="strip" data-fan-strip="slim" className="fan-strip mt-6 flex flex-wrap items-center gap-x-4 px-5 py-3">
            <span className="fan-plate" data-fan-plate data-fan-origin aria-hidden="true" />
            <SplitStrip fan={fan} />
          </div>
          <StoryTree
            env={env}
            parentId={fan.parent.id}
            canEdit={false}
            status={status}
            onReflow={reflowFan}
            isCollapsed={fan.isAdopted && story?.parentId === fan.parent.id && env.endedAt === null}
          />
        </>
      )}
      {!isParentOnTable && (
        <div>
          <h1 className="mt-4 text-3xl font-bold tracking-tight text-balance wrap-anywhere sm:text-4xl">
            {story ? story.title || story.ref || "Ad hoc round" : fan ? "Nothing on the table" : "No story on the table"}
          </h1>
          {story?.ref && story.title && <p className="mt-2 font-mono text-2xl text-ink-soft">{story.ref}</p>}
        </div>
      )}
      {hero && !isParentOnTable && (
        <p className="mt-3 text-2xl text-ink-soft">
          <span
            data-present-answer
            className="block font-mono font-bold leading-none text-ink"
            style={{
              fontSize: "clamp(8rem, 22vh, 16rem)",
              animation: wasHidden ? `stamp-in 350ms var(--ease-settle) ${resultStampsAt(seats.length)}ms both` : undefined,
            }}
          >
            {hero.value}
          </span>
          {hero.label} · {hero.sub}
          {spread && (
            <span className="mt-2 block text-3xl font-bold" style={{ color: "var(--color-brass)" }}>
              {spreadText(spread)}
            </span>
          )}
        </p>
      )}
      {story && !env.revealed && !isParentOnTable && (
        <p className="mt-3 text-3xl font-semibold text-ink-soft">
          {voted.size} of {seats.length} voted
        </p>
      )}
      {story && !isParentOnTable && (
        <ul className="mt-5 flex flex-wrap gap-4 [&>li]:min-w-40 [&>li]:text-center">
          {env.participants
            .filter((p) => !p.spectator)
            .map((p) => {
              const value = valueOf(p.userId);
              return (
                <li
                  key={p.userId}
                  className="rounded-panel border border-line bg-surface px-6 py-4 text-2xl shadow-rest"
                >
                  <span className="font-bold">
                    {safeDisplayName(p.name)}
                    <GuestMark person={p} />
                  </span>{" "}
                  <span className="font-mono text-ink-soft">
                    {value !== undefined ? faceOf(value) : voted.has(p.userId) ? "voted" : "not yet"}
                  </span>
                </li>
              );
            })}
        </ul>
      )}
    </div>
  );
}

type StandupView = {
  currentSpeakerId: string | null;
  speakerStartedAt: string | null;
  speakerWrapUntil?: string;
  secondsPerPerson: number;
  // Text fields are read only as "is anything there" — never rendered here.
  entries?: { userId: string; ready?: boolean; skipped?: boolean; yesterday?: string; today?: string; blockers?: string }[];
};

function Standup({ env, live }: { env: Envelope; live: boolean }) {
  // Only the presence of written entries is reported when a room ends.
  const st = env.state as unknown as StandupView;
  const speaker = env.participants.find((p) => p.userId === st.currentSpeakerId);
  const name = (id: string) => safeDisplayName(env.participants.find((p) => p.userId === id)?.name ?? "Someone");
  const entries = st.entries ?? [];
  const order = entries.filter((e) => env.participants.some((p) => p.userId === e.userId && !p.spectator));
  const at = order.findIndex((e) => e.userId === st.currentSpeakerId);
  const next = order.slice(at + 1).find((e) => !e.skipped);
  const waiting = order.filter((e) => !e.ready);
  const speaking = env.phase === "speaking";
  const ended = Boolean(env.endedAt);
  const done = env.phase === "done" || ended;
  if (ended) {
    const has = (t?: string) => Boolean(t?.trim());
    const gave = order.filter((e) => !e.skipped && (has(e.yesterday) || has(e.today) || has(e.blockers))).length;
    const skipped = order.filter((e) => e.skipped).length;
    const blocked = order.filter((e) => !e.skipped && has(e.blockers)).length;
    return (
      <>
        <h1 className="mt-4 text-3xl font-bold tracking-tight sm:text-5xl">
          {env.phase === "done" ? "Round complete" : speaking ? "Round ended early" : "Updates on file"}
        </h1>
        <p className="mt-4 text-2xl text-ink-soft">
          {gave} gave updates · {skipped} skipped · {blocked} reported blockers
        </p>
      </>
    );
  }
  return (
    <>
      <h1 className="mt-4 text-3xl font-bold tracking-tight wrap-anywhere sm:text-5xl">
        {speaker ? (
          <>
            {safeDisplayName(speaker.name)}
            <GuestMark person={speaker} /> is speaking
          </>
        ) : done ? (
          "Round complete"
        ) : speaking ? (
          "Nobody is speaking"
        ) : (
          "Gathering updates"
        )}
      </h1>
      {!speaking && !done && order.length > 0 && (
        <p className="mt-4 text-2xl text-ink-soft">
          {order.length - waiting.length} of {order.length} ready
          {waiting.length > 0 && <> · still writing: {waiting.map((e) => name(e.userId)).join(", ")}</>}
        </p>
      )}
      {speaker && st.speakerStartedAt && (
        <p className="mt-8">
          <Timer
            startedAt={st.speakerStartedAt}
            wrapUntil={st.speakerWrapUntil}
            seconds={st.secondsPerPerson}
            serverTime={env.serverTime}
            live={live}
          />
        </p>
      )}
      {speaking && at >= 0 && (
        <div className="mt-6">
          <p className="text-2xl text-ink-soft">
            {next ? `Next: ${name(next.userId)}` : "Last turn"} · {at + 1} of {order.length}
          </p>
          <div
            role="progressbar"
            aria-label="Turn progress"
            aria-valuenow={at + 1}
            aria-valuemax={order.length}
            className="mx-auto mt-3 flex max-w-sm flex-wrap justify-center gap-2"
          >
            {order.map(({ userId }, index) => (
              <span
                key={userId}
                className={`size-2.5 rounded-full border border-current ${index < at ? "bg-current text-ink-soft" : index === at ? "bg-current text-accent" : "text-ink-faint"}`}
              />
            ))}
          </div>
        </div>
      )}
    </>
  );
}
