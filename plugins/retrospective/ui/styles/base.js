import { DARK, DARK_DEPTH, LIGHT, LIGHT_DEPTH, ON_CARD, ON_FELT, TABLE } from "./tokens.js";

export const BASE_STYLES = [
  ":root{" + LIGHT + LIGHT_DEPTH + TABLE,
  '--sans:"Instrument Sans",-apple-system,"Segoe UI",system-ui,sans-serif;',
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
  "body{background:var(--c-felt);color:var(--c-ink);font:16px/24px var(--sans);-webkit-font-smoothing:antialiased}",
  // Prose is the host's 16px. Controls, notes and rows are its 14px, as in the story queue and the kudos wall.
  ".progress,.authorship,.lane,.actions,.select-bar,.toast,.pop{font-size:14px;line-height:20px}",
  "::selection{background:var(--c-accent-soft);color:var(--c-ink)}",
  "::placeholder{color:var(--c-ink-faint);opacity:1}",
  ":focus-visible{outline:2px solid var(--c-accent);outline-offset:2px}",
  "[hidden],.room-ended [data-room-edit]{display:none!important}",
  ".ended-notice{padding:12px 16px;font-weight:600}",
  ".room-ended .note.editing .note-text{display:block}",
  ".room-ended .note,.room-ended .group-head{cursor:auto}",
  "h2,h3,p,ul,ol{margin:0;padding:0}",
  "ul,ol{list-style:none}",
  "svg{display:block;flex:none}",
  "#root{display:flex;min-height:100%;position:relative}",
  ".sr-only{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}",

  // Page: the poker room's gutters and gaps, and its main-plus-aside split.
  // On a very wide window the board stops growing: a lane wider than a line
  // of text can be read is no use to anybody.
  ".board{flex:1;display:flex;flex-direction:column;gap:20px;width:100%;max-width:1760px;min-width:0;margin:0 auto;padding:20px}",
  "@media (min-width:640px){.board{gap:24px;padding:28px}}",
  ".panel{background:var(--c-surface);border:1px solid var(--c-line);border-radius:20px;box-shadow:inset 0 0 0 1px var(--c-line)}",
  ".label{font:600 12px/16px var(--sans);color:var(--c-ink-faint)}",
  ".mono{font-family:var(--mono);font-variant-numeric:tabular-nums}",
  ".fine{font-size:13px;color:var(--c-ink-soft);text-wrap:pretty}",
  ".row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}",
  "h2,h3{font-family:var(--display)}",
  "h2{font-size:18px;font-weight:700;line-height:24px;letter-spacing:-.025em;overflow-wrap:anywhere}",

  "button{font:inherit;cursor:pointer}",
  "button:disabled{cursor:default}",
  ".btn{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:8px;border-radius:999px;font-size:14px;font-weight:700;line-height:20px;transition:box-shadow .15s,background-color .15s,opacity .15s}",
  '.btn:disabled,.btn[aria-disabled="true"]{opacity:.5;cursor:default}',
  ".btn-primary,.btn-brass{border:0;padding:10px 20px;color:var(--c-accent-ink);box-shadow:var(--shadow-rest)}",
  ".btn-primary{background:var(--c-accent)}",
  // Reveal is a facilitator step, not "me / now": ink, like every primary.
  ".btn-brass{background:var(--c-accent)}",
  // An Add button with nothing to add is a solid ghost, not a faded accent.
  '.composer-row .btn-primary[aria-disabled="true"],.action-form .btn-primary[aria-disabled="true"]{opacity:1;padding:9px 19px;border:1px solid var(--c-line-strong);background:transparent;color:var(--c-ink-soft);box-shadow:none;cursor:default}',
  // A solid button is a piece: it presses down on its edge, it never floats.
  '.btn-primary:hover:not(:disabled):not([aria-disabled="true"]),.btn-brass:hover:not(:disabled):not([aria-disabled="true"]){translate:0 1px;box-shadow:0 1px 0 rgb(0 0 0/.28)}',
  '.btn-primary:active:not(:disabled):not([aria-disabled="true"]),.btn-brass:active:not(:disabled):not([aria-disabled="true"]){translate:0 2px;box-shadow:none}',
  ".btn-quiet{border:1px solid var(--c-line-strong);padding:8px 16px;background:transparent;color:var(--c-ink-soft)}",
  ".btn-quiet:hover{background:var(--c-felt-deep)}",
  ".btn-small{min-height:32px;padding:5px 12px;font-size:13px}",
  // The red is mixed toward the ink so the words hold 4.5:1 in both themes.
  ".danger{border-color:var(--c-stop);color:color-mix(in srgb,var(--c-stop) 75%,var(--c-ink))}",
  ".field{display:block;width:100%;min-width:0;border:1px solid var(--c-line-strong);border-radius:8px;background:var(--c-surface-hi);color:var(--c-ink);padding:10px 14px;font:inherit;font-size:14px;line-height:20px;caret-color:var(--c-accent)}",
  ".field:focus-visible{outline-offset:1px;border-color:var(--c-accent)}",
  ".field:read-only{color:var(--c-ink-soft)}",
  "textarea.field{height:42px;max-height:122px;padding:10px 12px;resize:none;overflow-y:auto}",
];

