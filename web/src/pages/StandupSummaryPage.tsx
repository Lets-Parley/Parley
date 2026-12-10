import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Avatar } from "../components/Avatar";
import { DeadEnd } from "../components/DeadEnd";
import { endedAtText } from "../components/EndedBanner";
import { Felt } from "../components/Felt";
import { Pending } from "../components/Pending";
import { Seat } from "../components/Seat";
import { BatonArt } from "../components/StandupCircle";
import { api, type Envelope } from "../lib/api";
import { safeDisplayName } from "../lib/displayName";
import { useDocumentTitle } from "../lib/ui";
import type { StandupEntry } from "./StandupRoom";

/**
 * The read-only record of an ended standup: who spoke, the blockers, and every
 * update on file, laid out as the room's own ended state with no controls.
 */
export function StandupSummaryPage({ id }: { id: string }) {
  const encodedId = encodeURIComponent(id);
  // A room socket records attendance. The summary only uses the protected read.
  const summary = useQuery({
    queryKey: ["standup-summary", id],
    queryFn: () => api<Envelope>("GET", `/api/sessions/${encodedId}`),
    gcTime: 0,
    retry: false,
  });
  const env = summary.data;
  const endedAt = !summary.isError && env?.kind === "standup" && !env.kindUnavailable ? env.endedAt : null;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (endedAt) heading.current?.focus();
  }, [endedAt]);
  useDocumentTitle(endedAt ? `${env?.title} summary - Parley` : undefined);

  if (summary.isPending) return <Pending>Opening the summary…</Pending>;
  if (summary.isError || !env || env.kind !== "standup" || env.kindUnavailable) {
    return <DeadEnd title="Summary unavailable" why="Check that you have access to this standup and try again." home={false} />;
  }
  const back = (
    <Link to={`/session/${encodedId}`} className="inline-flex min-h-11 items-center font-bold underline underline-offset-4">
      Back to the room
    </Link>
  );
  if (!endedAt) {
    return (
      <DeadEnd title="Summary unavailable" why="The summary is available after the standup ends." home={false}>
        {back}
      </DeadEnd>
    );
  }

  const { entries } = env.state as unknown as { entries: StandupEntry[] };
  const person = (e: StandupEntry) => env.participants.find((p) => p.userId === e.userId);
  const nameOf = (e: StandupEntry) => {
    const p = person(e);
    const name = safeDisplayName(p?.name || e.name || "Someone");
    return p?.guest ? `${name} (guest)` : name;
  };
  const face = (e: StandupEntry) => (
    <Avatar name={person(e)?.name || e.name || "Someone"} hue={person(e)?.avatarHue ?? 0} icon={person(e)?.avatarIcon} size="md" decorative />
  );
  const spoke = entries.filter((e) => !e.skipped);
  const skipped = entries.filter((e) => e.skipped);
  const blockers = spoke.filter((e) => e.blockers?.trim());

  return (
    <main data-world="tabletop" className="tt-su-summary">
      <header className="tt-su-summary-head">
        <h1 ref={heading} tabIndex={-1}>{env.title}</h1>
        <p className="tt-su-sub">
          Standup summary · Ended <time dateTime={endedAt}>{endedAtText(endedAt)}</time>
        </p>
      </header>
      {entries.length === 0 ? (
        <section className="tt-card tt-su-card" aria-labelledby="summary-empty">
          <h2 id="summary-empty">Nobody posted an update</h2>
          <p className="tt-su-mute">This standup ended before anyone wrote in. There is nothing on file.</p>
        </section>
      ) : (
      <>
      <Felt variant="slim" className="tt-su-recap" role="region" aria-label="Who spoke">
        <div className="tt-su-recap-tally">
          <div className="tt-su-recap-row">
            <span className="tt-su-baton tt-su-baton-rest" aria-hidden="true"><BatonArt /></span>
            <p className="tt-su-tally">{spoke.length} <small>of {entries.length} spoke</small></p>
          </div>
          {skipped.length > 0 && (
            <p className="tt-su-recap-line">
              <span className="font-bold">Skipped:</span> {skipped.map(nameOf).join(", ")}
            </p>
          )}
        </div>
        <div className="tt-su-recap-seats" aria-hidden="true">
          {entries.map((e) => (
            <div key={e.userId} className="tt-su-spot" data-st={e.skipped ? "skipped" : "spoken"}>
              <Seat name={nameOf(e).split(/\s+/)[0]} hue={person(e)?.avatarHue ?? 0} icon={person(e)?.avatarIcon} offline={e.skipped} state={e.skipped ? "Skipped" : "Spoke"} />
            </div>
          ))}
        </div>
      </Felt>
      <div className="tt-su-sum">
        <section className="tt-card tt-su-card" aria-labelledby="summary-blockers">
          <div className="tt-su-sec-head">
            <h2 id="summary-blockers">Blockers</h2>
            {blockers.length > 0 && <span className="tt-su-badge" data-tone="stop" aria-label={`${blockers.length} raised`}>{blockers.length}</span>}
          </div>
          {blockers.length > 0 ? (
            <ul className="tt-su-list">
              {blockers.map((e) => (
                <li key={e.userId} className="tt-su-blk">
                  {face(e)}
                  <div className="wrap-anywhere"><b>{nameOf(e)}</b><p>{e.blockers.trim()}</p></div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="tt-su-mute">No blockers were raised.</p>
          )}
        </section>
        <section className="tt-card tt-su-card" aria-labelledby="summary-updates">
          <div className="tt-su-sec-head">
            <h2 id="summary-updates">Updates</h2>
            <span className="tt-su-mute">{spoke.length} on file</span>
          </div>
          <ul aria-labelledby="summary-updates" className="tt-su-list">
            {spoke.map((e) => (
              <li key={e.userId} className="tt-su-upd">
                {face(e)}
                <div className="tt-su-upd-name"><b>{nameOf(e)}</b></div>
                <div className="wrap-anywhere"><h3>Yesterday</h3><p>{e.yesterday?.trim() || "Nothing written"}</p></div>
                <div className="wrap-anywhere"><h3>Today</h3><p>{e.today?.trim() || "Nothing written"}</p></div>
              </li>
            ))}
          </ul>
        </section>
      </div>
      </>
      )}
      <div>{back}</div>
    </main>
  );
}
