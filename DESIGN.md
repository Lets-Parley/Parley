---
name: Parley (Tabletop)
description: A real table in a quiet room. Cool graphite chrome, one green felt surface, marigold for you and now, thrown cards and stamped results.
colors:
  ground: "#F3F4F6"
  surface: "#FFFFFF"
  sunken: "#E6E8EC"
  line: "#D3D7DE"
  line-strong: "#767E8D"
  ink: "#14171F"
  ink-soft: "#474F5E"
  ink-mute: "#5B6372"
  felt: "#14594B"
  felt-hi: "#1D6E5D"
  felt-deep: "#0E4339"
  felt-ink: "#F2F7F4"
  felt-ink-soft: "#E3F0EA"
  marigold: "#F0B429"
  marigold-ink: "#7A5200"
  marigold-wash: "#FDF3DA"
  stop: "#B8301F"
  stop-wash: "#FBE9E6"
  link: "#2B50C8"
  card-back: "#1B2440"
  card-face: "#FFFDF8"
  dark-ground: "#101216"
  dark-surface: "#1A1D23"
  dark-raised: "#20242B"
  dark-sunken: "#0A0B0E"
  dark-ink: "#F1F2F4"
  dark-go: "#5FC9A8"
  dark-stop: "#F0796A"
typography:
  display:
    fontFamily: "Geist, Instrument Sans, system-ui, sans-serif"
    fontSize: "2.5rem"
    fontWeight: 700
    lineHeight: "2.75rem"
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Geist, Instrument Sans, system-ui, sans-serif"
    fontSize: "1.625rem"
    fontWeight: 700
    lineHeight: "1.875rem"
    letterSpacing: "-0.02em"
  heading:
    fontFamily: "Geist, Instrument Sans, system-ui, sans-serif"
    fontSize: "1.1875rem"
    fontWeight: 700
    lineHeight: "1.5rem"
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: "1.375rem"
  ui:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 600
    lineHeight: "1.25rem"
  small:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: "1.125rem"
  micro:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: "1rem"
  code:
    fontFamily: "Geist Mono, ui-monospace, monospace"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: "1.125rem"
rounded:
  control: "8px"
  card: "12px"
  dialog: "16px"
  table: "28px"
  round: "999px"
spacing:
  s1: "4px"
  s2: "8px"
  s3: "12px"
  s4: "16px"
  s5: "20px"
  s6: "24px"
  s8: "32px"
  s10: "40px"
  s12: "48px"
components:
  button-piece:
    backgroundColor: "{colors.ink}"
    textColor: "#FFFFFF"
    rounded: "{rounded.control}"
    height: "36px"
    padding: "0 14px"
  button-signal:
    backgroundColor: "{colors.marigold}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "36px"
    padding: "0 14px"
  button-go:
    backgroundColor: "{colors.felt}"
    textColor: "{colors.felt-ink}"
    rounded: "{rounded.control}"
    height: "36px"
  button-danger-solid:
    backgroundColor: "{colors.stop}"
    textColor: "#FFFFFF"
    rounded: "{rounded.control}"
    height: "36px"
  button-quiet:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "36px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "40px"
    padding: "0 12px"
  code-cell:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    width: "42px"
    height: "50px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
    padding: "20px"
  badge:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.ink-soft}"
    rounded: "6px"
    height: "22px"
    padding: "0 8px"
  felt:
    backgroundColor: "{colors.felt}"
    textColor: "{colors.felt-ink}"
    rounded: "{rounded.table}"
  playing-card-back:
    backgroundColor: "{colors.card-back}"
    rounded: "17% of width"
    width: "46px"
  playing-card-face:
    backgroundColor: "{colors.card-face}"
    textColor: "{colors.ink}"
    width: "46px"
---

# Design System: Parley (Tabletop)

Recorded from the shipped prototype at `design/tabletop/` (`css/tokens.css`, `css/components.css`, `js/proto.js`, and 17 views), not from the plan. The prototype is the reference; production `web/src` has not adopted it yet.

## Overview

**Creative North Star: "The Table in a Quiet Room"**

Parley is a physical table for a team ritual. The chrome around it is quiet: cool paper and graphite, hairline edges, nothing competing. One surface is saturated, the deep green felt, and everything that matters happens on it: faces in seats, a fanned hand, thrown cards, a result that lands like a stamp. Marigold is the only warm signal and always means you, now, or the facilitator. Round shapes are reserved for people.

Density is operational: a fixed app frame (icon rail, 56px top bar, independent scroll regions) that stays out of the way during a video call, often screen-shared via the Present view. Motion is whimsical but physical: things are thrown, land, squash, settle, or leave the region. They never fade out in mid-air.

Owner pins (not open to redesign): the Tabletop direction; Geist as the display face; whimsical physical motion, avatars, and one-step joining are protected. Cast, plugin, and theme data in the prototype is synthetic placeholder, not product truth. Decided 2026-12-08 (owner): build the landing "Have a code?" entry with an unauthenticated join-code lookup, rate-limited, that resolves protected spaces only.

Rejected: the incumbent web UI (anti-reference), and the category default of a beige card dashboard with pill buttons and counts written as captions.

**Key Characteristics:**
- Cool neutral chrome, one saturated felt surface, marigold as the single warm signal.
- Geist numerals on cream card faces; Instrument Sans for UI; Geist Mono only for codes, refs, timers.
- Hairline card edges; shadow only for floating layers.
- 8px controls, 12px cards, 28px table; circles only for people.
- One drawn 20px icon set at 1.75 stroke; icon plus label on every non-universal button.
- Light and dark themes, plus System; reduced motion mirrored by `html.reduce`.

## Colors

A restrained cool-gray field with one green surface and one warm accent.

### Primary
- **Graphite Ink** (#14171F): text, the primary "piece" button fill, focus ring on light chrome. In dark it inverts to #F1F2F4.
- **Table Felt Green** (#14594B, lit #1D6E5D, rail #0E4339): the table only, plus the `go` button and affirmative states. Text on felt is Felt Ink (#F2F7F4) or Felt Ink Soft (#E3F0EA).

### Secondary
- **Marigold** (#F0B429): your turn, facilitator puck, card frame and card-back diamond, primary Join, focus ring on felt and in dark, selection tint. Marigold Ink (#7A5200) is the only form allowed as text on light; in dark, text uses marigold itself.
- **Marigold Wash** (#FDF3DA): added-grant rows in consent.

### Tertiary
- **Stop Red** (#B8301F, wash #FBE9E6): destructive actions and errors. Dark uses #F0796A text and #C2412F fills.
- **Link Blue** (#2B50C8, dark #8FA8FF): inline links only.
- **Card Navy** (#1B2440) and **Card Cream** (#FFFDF8, dark #F6F3EA): playing cards and the logo mark only.

### Neutral
- **Ground** (#F3F4F6), **Surface** (#FFFFFF), **Sunken** (#E6E8EC), **Line** (#D3D7DE), **Line Strong** (#767E8D, control borders), **Ink Soft** (#474F5E), **Ink Mute** (#5B6372).
- Dark: ground #101216, surface #1A1D23, raised #20242B, sunken #0A0B0E, line #2B303A, ink-soft #B5BBC7, ink-mute #8D95A4.

### Named Rules
**The Marigold Means Me Rule.** Marigold marks you, now, your turn, the facilitator, the card frame, primary Join, and focus on felt. Current-location markers (rail, nav row, tab, queue row, current step) are ink or neutral, never marigold. (Owner confirmed 2026-12-08.)

**The No Small Marigold On Felt Rule.** Marigold is never small text on felt. Use Felt Ink text plus a marigold dot or ring.

**The One Surface Rule.** Felt is the only saturated surface. No felt bands as row backgrounds; live rows are neutral with a small felt chip.

**The Measured Contrast Rule.** AA in both themes including hover, disabled, felt, and chips; measure any new pair.

## Typography

**Display Font:** Geist (with Instrument Sans, system-ui)
**Body Font:** Instrument Sans (with system-ui, Segoe UI)
**Label/Mono Font:** Geist Mono, for join codes, ticket refs, timers only

**Character:** Geist is chunky and tight on headings and card numerals; Instrument Sans keeps the UI humane and legible. Tabular numerals globally.

### Hierarchy
- **Display** (700, 2.5rem/2.75rem, -0.03em): landing and the largest moments.
- **Title** (700, 1.625rem/1.875rem, -0.02em): h1, page titles.
- **Heading** (700, 1.1875rem/1.5rem, -0.01em): h2, dialog and card heads. Crumb current page is Geist 700 15px.
- **Body** (400, 0.9375rem/1.375rem): running text.
- **UI** (600, 0.875rem/1.25rem): buttons, nav rows, h3, table cells.
- **Small** (400/600, 0.8125rem/1.125rem): hints, field labels, seat names.
- **Micro** (600, 0.75rem/1rem): the 12px floor; table headers, badges, rail and tab-bar labels.
- **Code** (500, 0.8125rem Geist Mono); join code cells 600 22px mono.
- Playing-card numerals: Geist 800 at half the card width, -0.03em.

### Named Rules
**The 12px Floor Rule.** No text under 12px anywhere, any view.

**The No Eyebrow Rule.** No small label stacked above a heading. A ticket ref sits inline before the title on the same line (`PLAT-412 Rotate ingest credentials`); context goes below the heading or into a presence line.

**The Mono Is For Machines Rule.** Geist Mono is for codes, refs, and timers; never decorative labels.

## Layout

Fixed app frame, `100dvh`, independent scroll regions: 64px icon rail (Spaces, Catalog, Admin, user avatar), 56px top bar (breadcrumbs left, icon+label actions right), optional 248px space nav, main, optional 340px aside. In a room the felt fills main with seats around it, the fanned hand docked below, queue/roster in the aside; the primary action sits top-right beside the story title. The desktop hand must be fully visible above the fold at 1440x900.

Spacing is a 4px base (4, 8, 12, 16, 20, 24, 32, 40, 48). Avatar sizes 24, 32, 40, 56, 72, 120.

Phone (max 760px): rail becomes a bottom tab bar, top bar 52px with a "‹ Parent" back crumb (derived from the last link before the current crumb), the aside becomes a pane switch, rooms get a sub-bar, and the primary room action sits in a sticky bar above the tab bar. Tap targets 44px (36px small). Guests get no rail, nav, or tab bar and an automatic guest banner. Roles (`owner|member|guest`) hide controls via `data-hide`.

Glossary is part of layout copy: Join = room, Open = space, Invite = share.

## Elevation & Depth

Flat by default. Cards are a 1px inset hairline (`inset 0 0 0 1px var(--line)`), not a shadow. Floating layers (menus, dialogs) use the float shadow. Depth on the table comes from the felt itself: a radial lift, an inner rail ring in felt-deep, and an inner top shadow.

### Shadow Vocabulary
- **Hairline** (`inset 0 0 0 1px #D3D7DE`): cards, selected segments.
- **Float** (`0 12px 32px rgb(20 23 31 / .16), 0 2px 6px rgb(20 23 31 / .08)`; dark `0 14px 36px rgb(0 0 0 / .5), 0 2px 6px rgb(0 0 0 / .4)`): menus, popovers, dialogs.
- **Felt rail** (`inset 0 0 0 10px #0E4339` plus inner depth): the table; slim variant 6px.
- **Piece edge** (`0 2px 0 rgb(20 23 31 / .28)`; dark `rgb(0 0 0 / .55)`): solid action buttons only (piece, signal, go, danger solid). A hard 2px underside like a game piece; it collapses when pressed (translate 2px, edge to 0).
- **Card play** (`0 3px 0 rgb(0 0 0 / .28), 0 6px 14px rgb(0 0 0 / .18)`): playing cards and seat avatars on the felt.

Owner pin 2026-12-08: the hard piece edge and card-play shadow are a deliberate Tabletop world device, kept despite the craft floor's hard-offset-shadow default. Never apply them to cards, panels or anything that is not a pressable piece or a playing piece.

### Named Rules
**The Flat Until Floating Rule.** Surfaces are hairline-flat at rest; only layers that float above the page cast a soft shadow. Pieces (solid buttons, playing cards) carry the hard piece edge instead; nothing else does.

## Shapes

Controls 8px, cards 12px, dialogs 16px, the table 28px (slim 20px, flat 12px), badges 6px. Circles are reserved for people (avatars, presence dots, the facilitator puck); everything else is rounded-rectangular. Playing cards use radius at 17% of width.

### Named Rules
**The Round Is For People Rule.** Pills and circles are for avatars, presence, and the puck, never for buttons or chips.

## Components

### Buttons
- **Shape:** 8px radius, 36px high (30px small, 46px large), 14px side padding, UI type 14px 600.
- **Piece (primary):** ink fill, white text. **Signal:** marigold fill, ink text, for Join and your turn. **Go:** felt fill. **Danger solid:** stop fill, white text; plain danger is red text on wash hover. **Quiet:** sunken fill. **Ghost:** transparent, sunken on hover.
- **Press:** active translates down 2px. Disabled drops to sunken with muted text and no shadow (must look disabled, including destructive).
- **Disabled vs quiet:** a disabled destructive button and a quiet button share the sunken fill on purpose; they differ by text color (muted for disabled, ink for quiet).
- Icon plus a short label on every non-universal action; icon-only only for universal verbs, with `aria-label` and `data-tip`.

### Cards / Containers
Surface fill, 12px radius, hairline edge, 20px padding. No nested cards, no icon-tile bands as filler.

### Inputs / Fields
40px high, 8px radius, 1px Line Strong border, 12px padding; label above in small 600, hint in ink-soft. Focus: 2px ink outline (marigold on dark and felt). Error: stop border plus an icon and text message.

### Join code cells
Eight mono cells in two groups of four (`CodeInput` `length` defaults to 8; doors that still take older codes pass `acceptLengths={[6, 8]}`, and a 6-cell input groups 3+3). Cells are fluid up to 46x54 so eight fit a 390px phone, 8px radius, `data-code-input` behavior: typing, backspace, arrows, paste of a code or an invite link (`#c=`); filled cells go sunken, a recognized code goes green.

### Navigation
Rail items are 56px wide with 12px labels; the current item has a sunken tile and a 3px ink bar. Space nav rows are 40px, current row sunken and bold. Tabs are underlined in ink. Org switcher is a shared menu.

### Menus, dialogs, toasts
Menus are `role=menu` command lists with arrow/Home/End and Esc returning focus; popovers with fields are dialogs. Dialogs 16px radius, 520px max. `TT.confirm` is the single destructive confirm (optional typed word); `TT.consent` is the single install/upgrade consent that marks added grants. Toasts are ink pills at bottom center, announced only on change.

### The Felt Table (signature)
Seats are avatar plus name plus state on the felt; the facilitator wears a 22px marigold puck. Playing cards: navy back with a marigold frame and diamond; cream faces with Geist numerals. Result model: unanimous is "Consensus"; otherwise name the split ("3 on 5, spread 3 to 8"), no mean of the deck, neutral chip. A histogram puts a count numeral on each occupied bin; charts state their data in text.

### Motion (real physics)
- **Throw:** a true projectile, linear time, constant gravity, one angular velocity (default 620ms, 120px arc); the target squashes on landing.
- **Squash / spring:** damped spring sampled into keyframes (stiffness 700 / 520, damping 18 / 20).
- **Flip:** in perspective, 170ms in, 300ms out, resolves a promise so reveals sequence off it.
- **Stamp:** drops with gravity, squashes on contact, neighbors hop outward.
- **Confetti:** clipped to the felt in marigold, felt-ink, and card-face, falls out of bounds; skipped under Calm celebrations.
- **UI easing:** `cubic-bezier(.16,1,.3,1)`; quick 140ms, move 320ms.
- Latest vote intent wins; a click during a flight retargets. Gate every view-level animation on `TT.reduced()` and celebratory motion on `TT.calm()`.

### Named Rules
**The Real Physics Rule.** Motion is simulated, not eased: no freeze-and-fade, no uniform timing. Things land, settle, or leave the region; nothing fades out mid-air.

**The Click Alternative Rule.** Every drag or throw has a click alternative; hidden things are `inert`; replacing a focused control re-focuses its replacement.

## Do's and Don'ts

### Do:
- **Do** use the tokens in `design/tabletop/css/tokens.css` as the single source; no per-page values.
- **Do** put felt on exactly one surface per view and keep chrome neutral.
- **Do** label every action with icon plus short text; reserve Join for rooms, Open for spaces, Invite for sharing.
- **Do** keep a polite live region for turn changes ("Priya is speaking", "Your turn", "Over time"), once each; timer ticks stay silent.
- **Do** keep the same series and numbers across views that show the same data (standup participation and the space rhythm card).
- **Do** keep avatars, one-step joining, and physical motion intact when changing any view.

### Don't:
- **Don't** use marigold for current location, or as small text on felt.
- **Don't** write eyebrows, mono small-caps labels, or counts as captions.
- **Don't** use pill buttons, felt row bands, nested cards, or decorative minis posing as data.
- **Don't** fade, freeze, or time uniformly any motion that represents a physical thing.
- **Don't** drop below 12px text or below AA contrast in either theme.
- **Don't** treat prototype cast, plugin, or theme data as product truth, and don't build the landing code lookup without its rate limit or let it resolve open spaces.

## Adopting the Tabletop scope (implementation)

The Tabletop tokens ship opt-in so unmigrated pages render exactly as before.

- `web/src/tabletop.css` (imported once from `tokens.css`) declares every token with a `--tt-` prefix, only under `[data-world="tabletop"]`. A page opts in by putting `data-world="tabletop"` on its root element; nothing outside that subtree sees a `--tt-*` value.
- Light/dark rides the existing `<html data-theme>` switch: pinned `dark`, or the system preferring dark while `light` is not pinned. The theme preference (light | dark | system) stays in `useTheme()` (`web/src/lib/ui.tsx`, key `parley:theme`).
- Motion: `useMotionPreference()` (`web/src/lib/motionPreference.ts`) returns `reduced` (the OS asks for reduced motion; gate view-level animation on it) and `calm` (`reduced` or the in-app calm toggle, `parley:calm`; gate celebrations on it). The toggle persists where storage allows and holds for the session where it does not. The hook mirrors `reduced` onto `<html class="reduce">`, and `tabletop.css` clamps animation and transition durations to 1ms inside the scope under either signal.
- Fonts: Geist and Geist Mono are self-hosted from `@fontsource-variable/geist` and `@fontsource-variable/geist-mono` (OFL-1.1) as `"Geist Variable"` / `"Geist Mono Variable"`; `@font-face` downloads only when a scoped element uses them.
- Offline/spectator chips use `--tt-dim-bg` + `--tt-dim-ink` (4.5:1 in both themes) instead of opacity.
- Focus: `--tt-focus-ring` is two-tone (halo + ring); on felt use `--tt-focus-ring-felt` (felt-deep halo, marigold `--tt-focus-felt` ring). Composite tokens (focus rings, felt rail, seat ring, felt gradient) resolve at the scope root: overriding `--tt-focus` or `--tt-focus-halo` inside a component does not re-theme them. Dark `felt-hi` is #1E715F, one step darker than the prototype's #1F7562, so the marigold ring clears 3:1 on it.
- Signal: `--tt-signal-text` is marigold as text on chrome (#7A5200 light, marigold in dark); `--tt-signal-on` (#14171F, both themes) is text on a marigold fill; `--tt-signal-hi` (#F4C24E) is the fill on hover. Every other `-ink` token means text on its own fill.
- Ported from the prototype for later phases: frame (`--tt-rail-w` 64, `--tt-top-h` 56, `--tt-top-h-phone` 52, `--tt-nav-w` 248, `--tt-aside-w` 340), avatars (`--tt-av-xs` to `--tt-av-2xl`), tap targets (`--tt-tap` 44, `--tt-tap-sm` 36), dialog (`--tt-scrim`, `--tt-dialog-max` 520px), stacking (`--tt-z-aside-head` 1, `-nav` 30, `-tooltip` 40, `-menu` 50, `-toast` 90), table (`--tt-felt-bg`, `--tt-felt-rail`, `--tt-felt-rail-slim`, `--tt-seat-ring`), off-scale radii (`--tt-r-menu-row` 7, `--tt-r-tooltip` 6, `--tt-r-toast` 10), and tracking (`--tt-track-display` -0.03em, `-title` -0.02em, `-heading` -0.01em, `--tt-track-code` 0.12em).
- The phone breakpoint is `max-width: 760px`. A custom property cannot appear in a media query, so write 760px literally.

Maritime → Tabletop mapping. The names overlap but the meanings do not: Maritime `felt` is the page ground, not the green table.

| Maritime | Tabletop |
| --- | --- |
| `--color-felt` (page ground) | `--tt-ground` |
| `--color-felt-deep` | `--tt-sunken` |
| `--color-surface` | `--tt-surface` |
| `--color-surface-hi` | `--tt-raised` |
| `--color-ink` / `-ink-soft` / `-ink-faint` | `--tt-ink` / `--tt-ink-soft` / `--tt-ink-mute` |
| `--color-line` / `-line-strong` | `--tt-line` / `--tt-line-strong` |
| `--color-accent` | `--tt-action` (fills), `--tt-link` (inline links) |
| `--color-brass` (facilitator) | `--tt-signal`, `--tt-signal-text` |
| `--color-go` / `--color-stop` | `--tt-go` / `--tt-stop` |
| `--color-card-back` | `--tt-card-back` |
| (none) | `--tt-felt`, `--tt-felt-hi`, `--tt-felt-deep`: the green table only |

- The Beacon theme pack (`web/src/themes/beacon.theme.json`) keeps targeting the sixteen Maritime `--color-*` tokens; it does not theme the Tabletop scope.
