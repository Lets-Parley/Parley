import { DARK, DARK_DEPTH, LIGHT, LIGHT_DEPTH, ON_CARD, ON_FELT, TABLE } from "./tokens.js";

export const BASE_STYLES = [
  ":root{" + LIGHT + LIGHT_DEPTH + TABLE,
  '--sans:"Geist",-apple-system,"Segoe UI",system-ui,sans-serif;',
  '--display:"Geist","Instrument Sans",system-ui,sans-serif;',
  '--mono:"Geist Mono",ui-monospace,"SF Mono",Menlo,Consolas,monospace}',
  "@media (prefers-color-scheme:dark){:root{" + DARK + DARK_DEPTH + "}}",
  ':root[data-scheme="light"]{' + LIGHT + LIGHT_DEPTH + "}",
  ':root[data-scheme="dark"]{' + DARK + DARK_DEPTH + "}",
  // The felt and the cards on it, in both themes. The marigold ring is the
  // table's focus; on a card it is ink, which holds 3:1 on cream.
  ".lanes{" + ON_FELT + "}",
  ".note,.drag,.lanes .field{" + ON_CARD + "color:var(--c-ink)}",
  ".lanes :focus-visible{outline-color:var(--signal)}",
  ".lanes .note :focus-visible,.lanes .field:focus-visible{outline-color:var(--c-ink)}",

  "*,*::before,*::after{box-sizing:border-box}",
  "*{scrollbar-color:var(--c-line-strong) transparent;scrollbar-width:thin}",
  // The frame document sets 14px on the root; the host's rem is 16px.
  "html{background:var(--c-felt);font-size:16px}",
  "body{background:var(--c-felt);color:var(--c-ink);font:15px/22px var(--sans);-webkit-font-smoothing:antialiased}",
  // Prose is the host's 16px. Controls, notes and rows are its 14px, as in the story queue and the kudos wall.
  ".progress,.aside,.lane,.select-bar,.toast,.pop{font-size:14px;line-height:20px}",
  "::selection{background:var(--c-accent-soft);color:var(--c-ink)}",
  "::placeholder{color:var(--c-ink-faint);opacity:1}",
  ":focus-visible{outline:2px solid var(--c-accent);outline-offset:2px}",
  "[hidden],.room-ended [data-room-edit]{display:none!important}",
  ".ended-notice{margin-top:4px;font-weight:600;color:var(--c-ink)}",
  ".room-ended .note.editing .note-text{display:block}",
  ".room-ended .note,.room-ended .group-head{cursor:auto}",
  // With its controls gone, a note's words and author take the full width.
  ".room-ended .note>:not([data-room-edit]){grid-column:1/-1}.room-ended .note{padding:6px 12px}",
  "h2,h3,p,ul,ol{margin:0;padding:0}",
  "ul,ol{list-style:none}",
  "svg{display:block;flex:none}",
  "#root{display:flex;min-height:100%;position:relative}",
  ".sr-only{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}",

  // Page: the poker room's frame. A header card and the table card under it
  // make the main column; one aside, 340px, stands beside them. On a very
  // wide window the board stops growing.
  ".board{flex:1;display:grid;grid-template-columns:minmax(0,1fr);align-content:start;gap:16px;width:100%;max-width:1760px;min-width:0;margin:0 auto;padding:16px}",
  "@media (min-width:640px){.board{gap:24px;padding:24px}}",
  ".panel{background:var(--c-surface);border-radius:12px;box-shadow:inset 0 0 0 1px var(--c-line)}",
  ".label{font:600 13px/18px var(--sans);color:var(--c-ink)}",
  ".mono{font-family:var(--mono);font-variant-numeric:tabular-nums}",
  ".fine{font-size:13px;line-height:18px;color:var(--c-ink-soft);text-wrap:pretty}",
  ".row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}",
  "h2,h3{font-family:var(--display)}",
  "h2{font-size:19px;font-weight:700;line-height:24px;letter-spacing:-.01em;overflow-wrap:anywhere}",

  "button{font:inherit;cursor:pointer}",
  "button:disabled{cursor:default}",
  // Core's buttons: 36px, 8px corners, a press, and only the transform
  // moves; fills and edges change in one step.
  ".btn{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:36px;padding:0 14px;border:0;border-radius:8px;background:transparent;color:var(--c-ink);font:600 14px/20px var(--sans);transition:translate .14s}",
  ".btn:active{translate:0 2px}",
  // A filled button is a flat piece: the ink fill, no edge.
  ".btn-primary{background:var(--c-accent);color:var(--c-accent-ink)}",
  ".btn-primary:hover{background:color-mix(in srgb,var(--c-accent) 88%,var(--c-felt))}",
  ".btn-ghost{background:transparent;color:var(--c-ink-soft);padding-inline:8px;margin-inline:-8px}.btn-ghost:hover{color:var(--c-ink)}",
  ".btn-quiet{background:var(--c-felt-deep);color:var(--c-ink)}",
  ".btn-quiet:hover{background:color-mix(in srgb,var(--c-felt-deep) 92%,var(--c-line-strong))}",
  ".btn-small{min-height:32px;padding:0 12px}",
  // Disabled always reads disabled: a sunken fill and the muted ink.
  '.btn:disabled,.btn[aria-disabled="true"]{background:var(--c-felt-deep);color:var(--c-ink-faint);box-shadow:none;translate:none;cursor:default}',
  // The One Edged Lead: the view's lead, set by patchLead, wears the piece
  // edge, and nothing else does. A lead with nothing to do drops the edge
  // and is outlined dashed; dashed means that and nothing else.
  "[data-lead]{box-shadow:var(--shadow-rest)}",
  '[data-lead]:is(:disabled,[aria-disabled="true"]){box-shadow:none;outline:1px dashed var(--c-line-strong);outline-offset:-1px}',
  // A stage change in flight is not drawn as disabled: the lead keeps its
  // fill and its edge, Back its quiet fill.
  '.stage-nav .btn[aria-disabled="true"]{opacity:1;cursor:progress}',
  '.stage-nav .btn-primary[aria-disabled="true"]{background:var(--c-accent);color:var(--c-accent-ink)}',
  '.stage-nav [data-lead][aria-disabled="true"]{box-shadow:var(--shadow-rest);outline:0}',
  '.stage-nav .btn-quiet[aria-disabled="true"]{background:var(--c-felt-deep);color:var(--c-ink)}',
  // The red is mixed toward the ink so the words hold 4.5:1 in both themes.
  ".danger{color:color-mix(in srgb,var(--c-stop) 75%,var(--c-ink))}",
  ".field{display:block;width:100%;min-width:0;border:1px solid var(--c-line-strong);border-radius:8px;background:var(--c-surface-hi);color:var(--c-ink);padding:8px 12px;font:inherit;font-size:14px;line-height:20px;caret-color:var(--c-accent)}",
  ".field:focus-visible{outline-offset:1px;border-color:var(--c-accent)}",
  ".field:read-only{color:var(--c-ink-soft)}",
  "textarea.field{height:38px;max-height:122px;padding:8px 12px;resize:none;overflow-y:auto}",
];

