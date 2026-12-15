export const HEADER_STYLES = [
  // Progress and authorship are two things, in two boxes.
  ".top{display:flex;flex-wrap:wrap;align-items:stretch;gap:16px 20px}",
  // The strip is a fixed grid: steps and timer above, hint and stage buttons
  // below. A viewer with stage buttons gets one fixed column, 16.5rem,
  // the width of the widest pair ("Back to Group" and "Move to Decide"), so
  // the hint wraps the same at every stage and never runs into them. A viewer
  // with none reserves nothing for them. Every cell keeps its size whatever it holds, so neither a stage
  // change nor a timer starting moves the board underneath.
  ".progress{flex:1 1 24rem;display:grid;grid-template-columns:minmax(0,1fr);align-items:center;gap:6px 12px;min-width:0;padding:12px 16px;border:1px solid var(--c-line);border-radius:12px;background:var(--c-felt-deep)}",
  "@media (min-width:640px){.progress{grid-template-columns:minmax(0,1fr) max-content}.progress:has(.stage-nav:not([hidden])){grid-template-columns:minmax(0,1fr) 16.5rem}}",
  ".steps-wrap{position:relative;min-width:0}",
  ".steps{display:flex;flex-wrap:wrap;align-items:center;gap:4px}",
  // The current stage is a pressed ink piece, as in the core rooms.
  ".thumb{position:absolute;border-radius:8px;background:var(--c-accent);box-shadow:var(--shadow-rest);transform-origin:0 0}",
  ".step{position:relative;display:flex;align-items:center;gap:6px;min-height:32px;padding:0 12px 0 8px;border-radius:8px;font-weight:700;color:var(--c-ink-faint)}",
  ".step.reached,.step.current{color:var(--c-ink)}",
  ".step.current,.step.current .step-mark,.step.current svg{color:var(--c-accent-ink)}",
  // In flight is not disabled: the stage buttons keep their full strength.
  '.stage-nav .btn[aria-disabled="true"]{opacity:1;cursor:progress}',
  ".stage-nav{flex-wrap:nowrap;justify-content:flex-end;align-self:end}",
  ".stage-next{gap:6px}",
  ".stage-back{gap:0;white-space:pre}",
  ".timer-slot{display:flex;align-items:center;justify-content:flex-end;gap:8px;min-height:34px}",
  ".timer-face{display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:0 10px 0 6px;border:1px solid transparent;border-radius:8px;font-size:16px;font-weight:500;color:var(--c-ink-soft);white-space:nowrap}",
  ".timer-face .track{stroke:var(--c-line-strong);opacity:.35}",
  ".timer-face .arc{stroke:var(--c-accent)}",
  // The core rooms' escalation: the last quarter is bold ink, and time up
  // is bold stop. The ring and the words say it too, not the color alone.
  ".timer-face.ending{font-weight:700;color:var(--c-ink)}",
  ".timer-face.over{color:color-mix(in srgb,var(--c-stop) 75%,var(--c-ink))}",
  ".timer-face.over .arc{stroke:var(--c-stop)}",
  ".timer-text{display:inline-block}",
  ".timer-open{padding:5px 9px}",
  ".step-mark{display:grid;place-items:center;width:16px;font:600 12px/16px var(--sans);color:var(--c-ink-faint)}",
  ".step svg{color:var(--c-go)}",
  ".hints{display:grid;margin:0 8px}",
  ".hint-more{display:none}",
  ".hint{grid-area:1/1;max-width:65ch;color:var(--c-ink-soft);text-wrap:pretty;visibility:hidden}",
  ".hint.shown{visibility:visible}",
  ".authorship{flex:0 1 27rem;display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;min-width:0;padding:12px 16px 12px 20px}",
  ".auth-text{flex:1 1 11rem;min-width:0}",
  // The confirmation needs more room than the resting control. It takes it
  // sideways, from the progress strip, so the board below does not move.
  ".authorship.armed{flex-basis:36rem}",
  ".auth-title{font-size:15px;font-weight:700;text-wrap:pretty}",
  ".reveal-dot{width:10px;height:10px;border-radius:50%;background:var(--c-accent)}",
];

