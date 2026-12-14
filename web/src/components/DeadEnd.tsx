import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { TtIcon } from "./TtIcon";
import { Felt } from "./Felt";
import { Logo } from "./Brand";
import { buttonLead } from "./Modal";
import { useTheme } from "../lib/ui";

/**
 * Every page that says "there is nothing here": a headline, one line of why,
 * and one way onward. `home={false}` is for a signed-link guest, who belongs
 * to one room and has no spaces to go back to; the sentence is their way on.
 */
export function DeadEnd({
  title,
  why,
  home = true,
  children,
}: {
  title: string;
  why: ReactNode;
  home?: boolean;
  children?: ReactNode;
}) {
  // Standalone pages mount no theme control; this applies the saved choice.
  useTheme();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const previous = document.title;
    document.title = title;
    heading.current?.focus();
    return () => {
      document.title = previous;
    };
  }, [title]);
  return (
    <div data-world="tabletop" className="flex min-h-dvh flex-col">
    {/* The brand row the link door uses: a stranger on a dead link still knows whose page this is. */}
    <header data-lp-top className="flex min-h-14 items-center gap-2 px-4">
      <span data-brand className="inline-flex items-center gap-2.5 font-display text-lg font-bold tracking-[-0.02em]">
        <Logo size={26} />
        Parley
      </span>
    </header>
    <main data-dead-end className="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-10 text-center">
      {/* An empty place at the table. */}
      <div aria-hidden data-dead-art className="mb-2 grid h-[132px] place-items-center">
        <Felt variant="slim" className="grid h-[120px] w-[196px] place-items-center">
          <span data-pcard="slot" style={{ "--w": "54px" } as CSSProperties} />
        </Felt>
      </div>
      <h1 ref={heading} tabIndex={-1} className="focus-target font-display text-3xl outline-none">{title}</h1>
      <p role="status" className="max-w-prose text-sm text-(color:--tt-ink-soft) text-pretty">{why}</p>
      {children}
      {home && (
        <Link to="/" data-lead="" className={buttonLead + " mt-2 inline-flex items-center gap-2"}>
          <TtIcon name="spaces" />
          Go to your spaces
        </Link>
      )}
    </main>
    </div>
  );
}
