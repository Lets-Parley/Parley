export const LANE_STYLES = [
  ".main{flex:1;display:grid;grid-template-columns:minmax(0,1fr);gap:20px}",
  ".lanes{display:grid;grid-template-columns:minmax(0,1fr);gap:16px}",
  "@media (min-width:860px){.lanes{grid-template-columns:repeat(3,minmax(0,1fr))}}",
  // The table: the lanes share one felt, lifted in the middle and ringed by
  // its rail, and stand apart by a hairline, not by boxes of their own.
  ".lanes{gap:0;padding:12px;border-radius:28px;color:var(--c-ink);background:radial-gradient(120% 90% at 50% 38%,var(--table-hi) 0%,var(--table) 55%,var(--table-deep) 100%);box-shadow:inset 0 0 0 6px var(--table-deep),inset 0 0 0 7px rgb(0 0 0/.22),inset 0 12px 28px rgb(0 0 0/.2)}",
  ".lanes .lane{border:0;border-radius:16px;background:transparent;box-shadow:none}",
  ".lanes .lane+.lane{box-shadow:0 -1px 0 rgb(255 255 255/.12)}",
  "@media (min-width:860px){.lanes .lane+.lane{box-shadow:-1px 0 0 rgb(255 255 255/.12)}}",
  ".lanes .lane-glyph{color:var(--table-ink);background:rgb(255 255 255/.14)}",
  ".lane{display:flex;flex-direction:column;gap:12px;min-width:0;padding:16px}",
  ".lane-head{display:flex;align-items:flex-start;gap:10px}",
  ".lane-title{flex:1;min-width:0}",
  ".prompt{font-size:13px;line-height:18px;color:var(--c-ink-soft);text-wrap:pretty}",
  ".lane-glyph{flex:none;display:grid;place-items:center;width:28px;height:28px;border-radius:8px;color:var(--hue);background:color-mix(in srgb,var(--hue) 14%,transparent)}",
  // The lens says what it is in words wherever its lane has room for them.
  ".lane{container-type:inline-size}",
  ".sort{flex:none;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px 0 6px;border:1px solid var(--c-line-strong);border-radius:999px;background:transparent;color:var(--c-ink-soft);font-size:12px;font-weight:700;line-height:16px;white-space:nowrap;transition:background-color .15s,border-color .15s}",
  // Below a lane width where the title would wrap beside the words, the
  // lens is its icon alone; its name is still read, and shown on hover.
  "@container (max-width:319px){.sort{padding:0 6px}.sort-word{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}}",
  ".sort:hover{background:var(--c-felt-deep)}",
  '.sort[aria-pressed="true"]{border-color:var(--c-accent);background:var(--c-accent-soft);color:var(--c-ink)}',
  ".sort-line .fine{flex:1 1 100%}",
  // Above the stickers: one that hangs over a note's edge must not sit on
  // top of the composer or the sort controls.
  ".composer,.sort-line{position:relative;z-index:2}",
  ".count{display:inline-block;font:12px/24px var(--mono);font-variant-numeric:tabular-nums;color:var(--c-ink-soft)}",
  ".composer-row{display:flex;align-items:flex-end;gap:8px}",
  ".composer-row .btn{padding:11px 18px}",
  ".reopen{display:flex;align-items:center;gap:8px;width:100%;height:42px;padding:0 12px;border:1px dashed var(--c-line-strong);border-radius:8px;background:transparent;color:var(--c-ink-soft);font-weight:700;transition:background-color .15s}",
  ".reopen:hover{background:var(--c-felt-deep)}",
  ".left{margin-top:6px;font-size:13px;color:var(--c-ink-faint)}",
  ".empty{font-size:13px;color:var(--c-ink-faint);text-wrap:pretty}",
];

