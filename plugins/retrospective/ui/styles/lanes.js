export const LANE_STYLES = [
  // The main column's second card is the table, as the poker room's: the
  // felt is its top band, railed as core's, and the stage's hint is its
  // foot. The lanes are regions of one felt, not boxes of their own.
  ".main{display:contents}",
  ".table{min-width:0;border-radius:28px;background:var(--c-surface);box-shadow:inset 0 0 0 1px var(--c-line);overflow:hidden}",
  ".lanes{display:grid;grid-template-columns:minmax(0,1fr);gap:0;padding:14px;border-radius:28px 28px 0 0;color:var(--c-ink);background-color:var(--table);background-image:radial-gradient(farthest-corner at 50% 42%,transparent 52%,rgb(0 0 0/.22) 100%),radial-gradient(closest-side,var(--table-hi),transparent);box-shadow:inset 0 1.5px 0 rgb(255 255 255/.16),inset 0 -1px 0 rgb(0 0 0/.3),inset 0 0 0 10px var(--table-deep),inset 0 0 2px 11px rgb(0 0 0/.32),inset 0 22px 30px -8px rgb(0 0 0/.3)}",
  "@media (min-width:860px){.lanes{grid-template-columns:repeat(3,minmax(0,1fr))}}",
  ".lanes .lane{border-radius:0;background:transparent;box-shadow:none}",
  ".lanes .lane-glyph{color:var(--table-ink);background:rgb(255 255 255/.16)}",
  ".table-foot{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;min-height:56px;padding:12px 24px}",
  // The aside: one card, 340px, beside both, as the poker room's queue.
  ".aside{display:flex;flex-direction:column;gap:16px;min-width:0;padding:20px 16px;border-radius:12px;background:var(--c-surface);box-shadow:inset 0 0 0 1px var(--c-line)}",
  ".aside>.panel{border-radius:0;background:transparent;box-shadow:none}",
  "@media (min-width:1200px){.board{grid-template-columns:minmax(0,1fr) 340px}.top{grid-column:1}.table{grid-column:1}.aside{grid-column:2;grid-row:1/span 2;position:sticky;top:24px;align-self:start;max-height:calc(100vh - 48px);overflow-y:auto}}",
  ".lane{display:flex;flex-direction:column;gap:12px;min-width:0;padding:16px}",
  ".lane-head{display:flex;align-items:center;gap:10px}",
  ".lane-title{flex:1;min-width:0}",
  ".prompt{font-size:13px;line-height:18px;color:var(--c-ink-soft);text-wrap:pretty}",
  ".lane-glyph{flex:none;display:grid;place-items:center;width:28px;height:28px;border-radius:8px;color:var(--hue);background:var(--c-felt-deep)}",
  // The lens says what it is in words wherever its lane has room for them.
  ".lane{container-type:inline-size}",
  ".sort{flex:none;display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 10px 0 8px;border:0;border-radius:8px;background:transparent;color:var(--c-ink-soft);font:600 13px/18px var(--sans);white-space:nowrap}",
  // Below a lane width where the title would wrap beside the words, the
  // lens is its icon alone; its name is still read, and shown on hover.
  "@container (max-width:319px){.sort{padding:0 6px}.sort-word{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}}",
  ".sort:hover{background:var(--c-felt-deep)}",
  '.sort[aria-pressed="true"]{background:var(--c-felt-deep);color:var(--c-ink);box-shadow:inset 0 0 0 2px var(--c-ink)}',
  ".sort-line .fine{flex:1 1 100%}",
  // Above the stickers: one that hangs over a note's edge must not sit on
  // top of the composer or the sort controls.
  ".composer,.sort-line{position:relative;z-index:2}",
  ".count{display:inline-block;font:600 13px/24px var(--sans);font-variant-numeric:tabular-nums;color:var(--c-ink-soft)}",
  ".composer-row{display:flex;align-items:flex-end;gap:8px}",
  ".composer-row .btn{min-height:38px}",
  // Three lanes, three Add buttons: quiet, so none of them outshouts the lead.
  '.composer-row .btn-primary:not([data-lead]):not([aria-disabled="true"]){background:var(--c-felt-deep);color:var(--c-ink)}',
  ".reopen{display:flex;align-items:center;gap:8px;width:100%;height:36px;padding:0 12px;border:0;border-radius:8px;background:var(--c-felt-deep);color:var(--c-ink);font:600 14px/20px var(--sans)}",
  ".reopen:hover{background:var(--c-felt-deep)}",
  ".left{margin-top:6px;font-size:13px;color:var(--c-ink-faint)}",
  ".empty{font-size:13px;color:var(--c-ink-faint);text-wrap:pretty}",
];

