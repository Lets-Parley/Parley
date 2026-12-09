// ----------------------------------------------------------------- styles

// The Tabletop palette, mirrored from web/src/tabletop.css: the frame cannot
// read the host's stylesheet. The host still writes its own --color-* tokens
// on the root; the board reads --c-* so those cannot repaint it, and takes
// only the scheme from the host. Chrome is cool neutral; the lanes sit on the
// felt, the only saturated surface; notes are cream cards on it. Marigold
// (--signal) means "me / now" and nothing else.
export const LIGHT = [
  "--c-felt:#F3F4F6;--c-felt-deep:#E6E8EC;--c-surface:#FFFFFF;--c-surface-hi:#FFFFFF;",
  "--c-ink:#14171F;--c-ink-soft:#474F5E;--c-ink-faint:#5B6372;--c-line:#D3D7DE;",
  "--c-line-strong:#767E8D;--c-accent:#14171F;--c-accent-ink:#FFFFFF;--c-accent-soft:#E6E8EC;",
  "--c-brass:#725411;--c-settled:#5B3A63;--c-go:#14594B;--c-stop:#B8301F;--c-improve:var(--c-ink-soft);",
  "--table:#14594B;--table-hi:#1D6E5D;--table-deep:#0E4339;",
].join("");
export const DARK = [
  "--c-felt:#101216;--c-felt-deep:#0A0B0E;--c-surface:#1A1D23;--c-surface-hi:#20242B;",
  "--c-ink:#F1F2F4;--c-ink-soft:#B5BBC7;--c-ink-faint:#8D95A4;--c-line:#2B303A;",
  "--c-line-strong:#737C8C;--c-accent:#F1F2F4;--c-accent-ink:#101216;--c-accent-soft:#2B303A;",
  "--c-brass:#D9AE54;--c-settled:#C89BD1;--c-go:#5FC9A8;--c-stop:#F0796A;--c-improve:var(--c-ink-soft);",
  "--table:#17604F;--table-hi:#1E715F;--table-deep:#0F463A;",
].join("");
// Pieces stand on a hard edge, not a blur: the piece-edge shadow, as in core.
export const LIGHT_DEPTH = [
  "color-scheme:light;--sh:20 23 31;--st-edge:color-mix(in srgb,var(--c-ink) 45%,var(--c-line-strong));",
  "--shadow-rest:0 2px 0 rgb(20 23 31/.28);",
  "--shadow-lift:0 12px 32px rgb(20 23 31/.16),0 2px 6px rgb(20 23 31/.08);",
  "--shadow-well:inset 0 2px 6px rgb(20 23 31/.12);",
].join("");
export const DARK_DEPTH = [
  "color-scheme:dark;--sh:0 0 0;--st-edge:var(--c-line-strong);",
  "--shadow-rest:0 2px 0 rgb(0 0 0/.55);",
  "--shadow-lift:0 14px 36px rgb(0 0 0/.5),0 2px 6px rgb(0 0 0/.4);",
  "--shadow-well:inset 0 2px 6px rgb(0 0 0/.45);",
].join("");
// The same in both themes: the felt's ink, marigold, and the card a note is.
export const TABLE = "--table-ink:#F2F7F4;--table-ink-soft:#E3F0EA;--signal:#F0B429;--card:#FFFDF8;";
// Inside the lanes the chrome tokens are re-pointed at the felt, and inside
// a note back at the card, so every component rule reads right on both.
export const ON_FELT = [
  "--c-ink:var(--table-ink);--c-ink-soft:var(--table-ink-soft);--c-ink-faint:var(--table-ink-soft);",
  "--c-line:rgb(255 255 255/.16);--c-line-strong:rgb(255 255 255/.6);--c-felt-deep:rgb(0 0 0/.22);",
  "--c-accent:var(--table-ink);--c-accent-ink:var(--table-deep);--c-accent-soft:rgb(255 255 255/.16);",
  "--c-surface:transparent;--c-surface-hi:var(--card);",
].join("");
export const ON_CARD = [
  "--c-ink:#14171F;--c-ink-soft:#474F5E;--c-ink-faint:#5B6372;--c-line:#DDD7C6;--c-line-strong:#767E8D;",
  "--c-felt-deep:#ECE7D9;--c-accent:#14171F;--c-accent-ink:#FFFDF8;--c-accent-soft:#ECE7D9;",
  "--c-surface-hi:var(--card);--c-brass:#725411;--c-settled:#5B3A63;--c-go:#14594B;--c-stop:#B8301F;--c-improve:var(--c-ink-soft);",
  "--sh:0 0 0;--st-edge:color-mix(in srgb,#14171F 45%,#767E8D);color-scheme:light;",
].join("");
