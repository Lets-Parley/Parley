export const HEADER_STYLES = [
  // The header card, as the poker room's: the stage as the title, the lead
  // and its quiet companions on the right, and the stages under it as a
  // progress line, not a control: nothing in it can be pressed. Nothing in it moves when the stage or the timer does.
  ".top{min-width:0}",
  ".progress{display:flex;flex-direction:column;gap:12px;min-width:0;padding:16px 20px;border-radius:12px;background:var(--c-surface);box-shadow:inset 0 0 0 1px var(--c-line)}",
  ".head{display:flex;flex-wrap:wrap;align-items:center;gap:12px 16px}",
  ".head-title{flex:1 1 12rem;min-width:0}",
  ".kicker{font:500 13px/18px var(--sans);color:var(--c-ink-faint)}",
  ".room-title{font:700 26px/30px var(--display);letter-spacing:-.02em}",
  ".head-controls{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px}",
  ".stage-nav,.guest-nav{flex-wrap:nowrap;justify-content:flex-end}",
  ".stage-next{gap:6px}",
  ".stage-back{gap:0;white-space:pre}",
  // The stages: plain labels on the card; the current one is ringed with
  // 2px of ink, never an ink fill and never an edge.
  ".steps-wrap{position:relative;align-self:flex-start;max-width:100%}",
  ".steps{display:flex;flex-wrap:nowrap;align-items:center;gap:2px}",
  ".thumb{position:absolute;border-radius:8px;background:var(--c-surface);box-shadow:inset 0 0 0 2px var(--c-ink);transform-origin:0 0}",
  ".step{position:relative;display:flex;align-items:center;gap:6px;min-height:32px;padding:0 12px;border-radius:8px;font-weight:600;color:var(--c-ink-soft);white-space:nowrap}",
  ".step.reached{color:var(--c-ink-soft)}",
  ".step.current{color:var(--c-ink)}",
  ".step-mark{display:grid;place-items:center;width:16px;font:600 13px/18px var(--sans);color:var(--c-ink-faint)}",
  ".step.current .step-mark{color:var(--c-ink)}",
  ".step svg{color:var(--c-go)}",
  ".timer-slot{display:flex;align-items:center;gap:8px}",
  // The countdown: Geist Mono, as core's timers; the last quarter is bold
  // ink, time up is bold stop, and the ring says it too.
  ".timer-face{display:inline-flex;align-items:center;gap:6px;min-height:36px;padding:0 10px 0 6px;border-radius:8px;font:500 15px/20px var(--mono);font-variant-numeric:tabular-nums;color:var(--c-ink-soft);white-space:nowrap}",
  ".timer-face .track{stroke:var(--c-line-strong);opacity:.35}",
  ".timer-face .arc{stroke:var(--c-ink)}",
  ".timer-face.ending{font-weight:700;color:var(--c-ink)}",
  ".timer-face.over{font-weight:700;color:color-mix(in srgb,var(--c-stop) 75%,var(--c-ink))}",
  ".timer-face.over .arc{stroke:var(--c-stop)}",
  ".timer-paused{font-family:var(--sans)}",
  ".timer-text{display:inline-block}",
  ".timer-open{padding:0 10px}",
  // The stage's hint is the header's helper line, under the title, where
  // it is read at the moment of need; it wraps rather than being cut.
  ".hints{display:grid;min-width:0}",
  ".hint-more{display:none}",
  ".hints{margin-top:4px}.hint{grid-area:1/1;max-width:65ch;color:var(--c-ink-soft);text-wrap:pretty;visibility:hidden}",
  ".hint.shown{visibility:visible}",
  // Authorship is the aside's first section, said in a line and a quiet
  // button.
  ".authorship{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;min-width:0;padding:0 0 16px;border-bottom:1px solid var(--c-line)}",
  ".auth-text{flex:1 1 10rem;min-width:0}",
  ".auth-title{font:600 14px/20px var(--sans);text-wrap:pretty}",
  ".reveal-dot{width:8px;height:8px;border-radius:50%;background:var(--c-accent)}",
];
