import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { MemoryRouter } from "react-router-dom";
import { Logo } from "../components/Brand";
import { buttonLead, buttonPrimary, buttonQuiet } from "../components/Modal";
import { ToastProvider } from "../lib/ui";
import { PokerRoom } from "../pages/PokerRoom";
import type { DemoRoom } from "./room";
import { createDemo, SETUP, VISITOR } from "./script";
import "./demo.css";

const ME = { id: VISITOR, name: SETUP.people[0].name, avatarHue: SETUP.people[0].avatarHue };
const queries = new QueryClient();

/** A `fetch` that only ever asks this room. */
const fetchFrom = (room: DemoRoom): typeof fetch => (input, init) => {
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
  const reply = room.answer(init?.method ?? "GET", String(input), body);
  return Promise.resolve(new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status }));
};

/** The app's own poker room, with a simulated server in the page and a guide above the table. */
export function DemoPage() {
  const [demo, setDemo] = useState(createDemo);
  const env = useSyncExternalStore(demo.room.subscribe, demo.room.snapshot);
  const guide = useSyncExternalStore(demo.room.subscribe, demo.guide);
  const title = useRef<HTMLHeadingElement>(null);
  const line = useRef<HTMLParagraphElement>(null);
  const table = useRef<HTMLElement>(null);

  // A layout effect, so both are in place before anything in the room asks or listens.
  useLayoutEffect(() => {
    const outside = window.fetch;
    window.fetch = fetchFrom(demo.room);
    const leave = demo.play();
    return () => {
      leave();
      window.fetch = outside;
    };
  }, [demo]);

  function voteAgain() {
    const { currentStoryId: storyId, roundVersion } = env.state;
    demo.room.answer("POST", `/api/sessions/${env.id}/actions/reset`, { storyId, expectedRoundVersion: roundVersion });
    // The button is going, so focus moves to the story the new round is about,
    // or to the guide when a phone is showing the queue in place of the table.
    const story = table.current?.querySelector<HTMLElement>("h2[tabindex]");
    story?.focus();
    if (document.activeElement !== story) line.current?.focus();
  }

  function playAgain() {
    flushSync(() => setDemo(createDemo()));
    title.current?.focus();
  }

  return (
    <QueryClientProvider client={queries}>
      <MemoryRouter>
        <ToastProvider>
          <div data-world="tabletop" data-demo-page="">
            <header>
              <a href="/" data-demo-home=""><Logo size={20} /><span>Parley</span></a>
              <div data-demo-title="">
                {/* The room's summary brings its own h1. */}
                {env.endedAt ? <p>Planning poker demo</p> : <h1 ref={title} tabIndex={-1}>Planning poker demo</h1>}
                <p>Teammates are simulated</p>
              </div>
              <a href="/quickstart/" className={buttonQuiet}>Set up your own</a>
            </header>
            <section aria-label="Guide" data-demo-guide="" data-covers-top="">
              <p ref={line} tabIndex={-1} role="status">{guide.text}</p>
              {guide.canVoteAgain && <button type="button" className={buttonPrimary} onClick={voteAgain}>Let them vote again</button>}
            </section>
            <main ref={table}>
              <PokerRoom key={env.id} env={env} me={ME} demo />
              {env.endedAt && (
                <section aria-labelledby="demo-next" data-demo-next="">
                  <h2 id="demo-next">Play the next one with your team</h2>
                  <p>Parley is free to run on your own server.</p>
                  <div>
                    <a href="/quickstart/" className={buttonLead}>Set up your own table</a>
                    <a href="/operations/single-server/" className={buttonQuiet}>What it takes to run</a>
                    <a href="https://github.com/Lets-Parley/Parley/discussions" className={buttonQuiet}>Tell us what’s missing</a>
                    <button type="button" className={buttonQuiet} onClick={playAgain}>Play again</button>
                  </div>
                </section>
              )}
            </main>
          </div>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}
