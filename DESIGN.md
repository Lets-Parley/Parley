---
name: Parley (Tabletop)
description: A real table in a quiet room. Cool graphite chrome, green felt for tables only, marigold for you and now, thrown cards and stamped results.
colors:
  ground: "#F3F4F6"
  surface: "#FFFFFF"
  raised: "#FFFFFF"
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
  marigold-hi: "#F4C24E"
  marigold-wash: "#FDF3DA"
  stop: "#B8301F"
  stop-wash: "#FBE9E6"
  link: "#2B50C8"
  card-back: "#1B2440"
  card-face: "#FFFDF8"
  action: "#14171F"
  action-ink: "#FFFFFF"
  go: "#14594B"
  go-ink: "#F2F7F4"
  stop-solid: "#B8301F"
  stop-solid-ink: "#FFFFFF"
  signal-on: "#14171F"
  card-ink: "#14171F"
  dark-ground: "#101216"
  dark-surface: "#1A1D23"
  dark-raised: "#20242B"
  dark-sunken: "#0A0B0E"
  dark-line: "#2B303A"
  dark-line-strong: "#737C8C"
  dark-ink: "#F1F2F4"
  dark-ink-soft: "#B5BBC7"
  dark-ink-mute: "#8D95A4"
  dark-felt: "#12503F"
  dark-felt-hi: "#19604F"
  dark-felt-deep: "#0B362D"
  dark-action: "#F1F2F4"
  dark-action-ink: "#101216"
  dark-marigold-wash: "#2E2614"
  dark-go: "#5FC9A8"
  dark-go-ink: "#0B1512"
  dark-stop: "#F0796A"
  dark-stop-solid: "#C2412F"
  dark-stop-wash: "#2E1714"
  dark-link: "#8FA8FF"
  dark-card-face: "#F6F3EA"
typography:
  display:
    fontFamily: "Geist Variable, system-ui, sans-serif"
    fontSize: "2.5rem"
    fontWeight: 700
    lineHeight: "2.75rem"
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Geist Variable, system-ui, sans-serif"
    fontSize: "1.625rem"
    fontWeight: 700
    lineHeight: "1.875rem"
    letterSpacing: "-0.02em"
  heading:
    fontFamily: "Geist Variable, system-ui, sans-serif"
    fontSize: "1.1875rem"
    fontWeight: 700
    lineHeight: "1.5rem"
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Geist Variable, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: "1.375rem"
  ui:
    fontFamily: "Geist Variable, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 600
    lineHeight: "1.25rem"
  small:
    fontFamily: "Geist Variable, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: "1.125rem"
  micro:
    fontFamily: "Geist Variable, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: "1rem"
  small-strong:
    fontFamily: "Geist Variable, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    lineHeight: "1.125rem"
  field:
    fontFamily: "Geist Variable, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: "1.25rem"
  code:
    fontFamily: "Geist Mono Variable, ui-monospace, monospace"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: "1.125rem"
rounded:
  control: "8px"
  card: "12px"
  dialog: "16px"
  table: "28px"
  round: "999px"
  menu-row: "7px"
  tooltip: "6px"
  badge: "6px"
  toast: "10px"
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
  button-lead:
    backgroundColor: "{colors.action}"
    textColor: "{colors.action-ink}"
    typography: "{typography.ui}"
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
    backgroundColor: "{colors.go}"
    textColor: "{colors.go-ink}"
    rounded: "{rounded.control}"
    height: "36px"
  button-danger:
    backgroundColor: "{colors.stop-solid}"
    textColor: "{colors.stop-solid-ink}"
    rounded: "{rounded.control}"
    height: "36px"
  button-quiet:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "36px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "36px"
  button-ghost-hover:
    backgroundColor: "{colors.sunken}"
  button-disabled:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.ink-mute}"
  button-sm:
    typography: "{typography.small-strong}"
    height: "32px"
    padding: "0 10px"
  input:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    typography: "{typography.field}"
    rounded: "{rounded.control}"
    height: "36px"
    padding: "0 12px"
  input-lg:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "44px"
    padding: "10px 12px"
  code-cell:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    width: "46px"
    height: "54px"
  code-cell-filled:
    backgroundColor: "{colors.sunken}"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
    padding: "20px"
  badge:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.ink-soft}"
    typography: "{typography.micro}"
    rounded: "{rounded.badge}"
    height: "22px"
    padding: "0 8px"
  badge-stop:
    backgroundColor: "{colors.stop-wash}"
    textColor: "{colors.stop}"
  menu:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "6px"
  menu-item:
    textColor: "{colors.ink}"
    typography: "{typography.ui}"
    rounded: "{rounded.menu-row}"
    height: "36px"
    padding: "0 12px"
  menu-item-hover:
    backgroundColor: "{colors.sunken}"
  dialog:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.dialog}"
    padding: "24px"
  toast:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground}"
    typography: "{typography.ui}"
    rounded: "{rounded.toast}"
    padding: "10px 14px"
  tooltip:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground}"
    typography: "{typography.micro}"
    rounded: "{rounded.tooltip}"
    padding: "5px 8px"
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

Recorded from the shipped app under `web/src`: `tabletop.css` (tokens and every component rule), `tokens.css` (base layer, keyframes, the public color tokens), `lib/ui.tsx`, `lib/motionPreference.ts`, `lib/motion/`, the components and pages, and the Storybook stories. Values here are the light theme unless a dark value is named; frontmatter keys prefixed `dark-` are the dark theme's overrides.

Named Rules and Words on screen are the target. Where shipped code differs, the code is the defect.

## Overview

**Creative North Star: "The Table in a Quiet Room"**

Parley is a physical table for a team ritual. The chrome around it is quiet: cool paper and graphite, hairline edges, nothing competing. Felt is the one saturated surface and it always means a table: faces in seats, a fanned hand, thrown cards, a result that lands like a stamp. Marigold is the only warm signal and always means you or now. Round shapes are reserved for people.

Density is operational: a fixed app frame (icon rail, 56px top bar, independent scroll regions) that stays out of the way during a video call, often screen-shared via the Present view. At most one control per view wears the raised edge: its lead, while it can be pressed. Motion is whimsical but physical: things are thrown, land, squash, settle, or leave the region. They never fade out in mid-air.

Owner pins (not open to redesign): the Tabletop direction; Geist as the one type family; whimsical physical motion, avatars, and one-step joining are protected.

Rejected: the earlier Maritime UI (anti-reference), and the category default of a beige card dashboard with pill buttons and counts written as captions.

**Key Characteristics:**
- Cool neutral chrome, felt only where there is a table, marigold as the single warm signal.
- Geist everywhere: card numerals, headings, body, labels and buttons; Geist Mono only for codes, refs, timers, never for words. Tailwind `font-mono` and `var(--tt-font-mono)` both resolve to Geist Mono.
- Hairline card edges; soft shadow only for floating layers. At most one control per view wears the raised edge: its lead, while it can be pressed.
- 8px controls, 12px cards, 16px dialogs, 28px table; circles only for people.
- One drawn 20px icon set at 1.75 stroke (`TtIcon`).
- Light and dark themes, plus System; reduced motion mirrored by `html.reduce`, celebrations gated by a calm switch.

### Adopting the Tabletop scope

- Every token is prefixed `--tt-` and declared only under `[data-world="tabletop"]` in `web/src/tabletop.css` (imported once from `tokens.css`). Every page root, the app shell (`AppShell`), the admin frame, the dead end and the name gate carry the attribute; the toast region takes it while a toast is showing. Every component selector in `tabletop.css` leads with the scope (`tabletopScope.test.ts`).
- Light/dark rides `<html data-theme>`: pinned `dark`, or the system preferring dark while `light` is not pinned. The two dark blocks must stay identical (`tokens.test.ts`). The preference (light | dark | system) lives in `useTheme()` (`web/src/lib/ui.tsx`, key `parley:theme`) and the control cycles all three.
- Motion: `useMotionPreference()` (`web/src/lib/motionPreference.ts`) returns `reduced` (the OS setting; gate view-level animation on it) and `calm` (`reduced` or the in-app switch, key `parley:calm`; gate celebrations on it). The hook mirrors `reduced` onto `<html class="reduce">`, and `tabletop.css` clamps animation and transition durations to 1ms inside the scope under either signal.
- Fonts are self-hosted from `@fontsource-variable/geist` and `@fontsource-variable/geist-mono` as `"Geist Variable"` and `"Geist Mono Variable"`. Tailwind `font-mono` and `var(--tt-font-mono)` both resolve to Geist Mono.
- Composite tokens (focus rings, felt rail, seat rings, the felt image) resolve at the scope root: overriding `--tt-focus` inside a component does not re-theme `--tt-focus-ring`; re-declare the composite.
- The phone breakpoint is `max-width: 760px`, written literally because a custom property cannot sit in a media query.
- New work uses `--tt-*` only. The `--color-*` tokens are for plugin frames; see below.
- A new solid color token joins `THEME_TOKENS` in `web/src/lib/theme.ts`, or is artwork and stays out; see "Theme packs".

### Public color tokens

Sixteen `--color-*` names are a published contract: every plugin frame receives them. They sit on `:root` in `tokens.css`, where `--tt-*` is out of reach, so each repeats the value of one Tabletop token. `tokens.test.ts` fails when the two differ in either theme. The table is also `PUBLIC_COLORS` in `web/src/lib/theme.ts`, which a theme pack goes through.

| `--color-*` | `--tt-*` |
|---|---|
| `felt` | `ground` |
| `felt-deep` | `sunken` |
| `surface` | `surface` |
| `surface-hi` | `raised` |
| `ink` | `ink` |
| `ink-soft` | `ink-soft` |
| `ink-faint` | `ink-mute` |
| `line` | `line` |
| `line-strong` | `line-strong` |
| `accent` | `action` |
| `accent-ink` | `action-ink` |
| `accent-soft` | `sunken` |
| `brass` | `signal-text` |
| `settled` | `ink` |
| `go` | `go` |
| `stop` | `stop` |

- `felt` is the page ground, not the green table. No public token stands for the table surface; `go` happens to share its green in light only.
- `settled` was a purple with no Tabletop role. The app draws an agreed estimate in ink, so it is `ink`.

### Theme packs

A pack (manifest version 2) sets the 33 solid `--tt-*` colors, named in `THEME_TOKENS`, for this browser only. Card back, face and ink are artwork; scrim, shadows, images, type, space, radii and motion are not themeable.
- `applyThemePack` writes the values through the CSSOM onto one fixed rule that outranks both dark blocks, so composites follow, and sets the `--color-*` names from the mapping above.
- `GATED_PAIRS` is the one list of color pairs. The built-in palette and every pack are measured against it.
- A color literal in a component does not follow a pack. Use a token, or keep the literal for artwork.
- Beacon (`web/src/themes/beacon.theme.json`) is the first-party pack: the same roles at higher contrast. Felt stays a green table and marigold stays you or now.

### Known gaps in shipped code

Each of these is a defect against the rules below, not precedent.
- A disabled dialog lead keeps its edge (`tabletop.css:2638-2639`).
- The signal, go and danger classes carry the edge by default (`tabletop.css:267,270,906`).
- Text sits under 12px (`tabletop.css:814,838,2274`, `KindChip.tsx:38`, `SpacePage.tsx:1368`).
- Pills sit on things that are not people (`tabletop.css:941,1342,1695`).
- "Session", "room code" and "passcode" appear in UI copy.
- The `EmptyTable` heading is 28px, not Heading (`EmptyTable.tsx:30`), and its pip is dimmed with opacity (`EmptyTable.tsx:25`).

## Colors

A restrained cool-gray field with green felt for tables and one warm accent.

### Primary
- **Graphite Ink** (`ink`): text, the fill of the lead and other piece buttons (`--tt-action`), the current-location bar and tab underline, toasts and tooltips, the focus ring on light chrome. In dark it inverts to `dark-ink`, and the piece fill inverts with it (text `dark-ground`).
- **Table Felt Green** (`felt`, light pool `felt-hi`, rail `felt-deep`): tables only, plus the `go` button, the on switch, live dots and affirmative badges through `--tt-go`. Text on felt is Felt Ink (`felt-ink`) or Felt Ink Soft (`felt-ink-soft`). The dark felt (`dark-felt`, `dark-felt-hi`, `dark-felt-deep`) is darker than the light one so it never glows; in dark `--tt-go` becomes a mint (`dark-go`) with `dark-go-ink` text.

### Secondary
- **Marigold** (`marigold`): your seat's ring, your self dot and "You" tag, your picked card's band, the speaker's turn ring and arc, the baton in flight, the take-your-seat and your-turn buttons, the focus ring on felt in both themes and on chrome in dark.
- **Marigold Ink** (`marigold-ink`): marigold as text on light chrome (`--tt-signal-text`). In dark the text is marigold itself. Text on a marigold fill is always `ink` (`--tt-signal-on`).
- **Marigold Hi** (`marigold-hi`): declared and contrast-tested, with no shipped use. **Marigold Wash** (`marigold-wash`, dark `dark-marigold-wash`): the text selection, under ink text.

### Tertiary
- **Stop Red** (`stop`, wash `stop-wash`): the confirming step of a destructive action, errors, stop text on a destructive row or link, danger-band edges. Dark uses `dark-stop` for text and edges, `dark-stop-solid` for fills, `dark-stop-wash` for washes.
- **Link Blue** (`link`, dark `dark-link`): declared and contrast-tested, with no shipped use; inline links are ink with a Line Strong underline.
- **Card Navy** (`card-back`) and **Card Cream** (`card-face`, dark `dark-card-face`): playing cards, the logo (two cream cards, the front one an 8, on a navy tile; one drawing, `Logo` in `Brand.tsx`), and the dismiss chip on felt (a 6px rounded square, since round is for people).

### Neutral
- **Ground** (`ground`), **Surface** (`surface`), **Raised** (`raised`, equal to Surface in light), **Sunken** (`sunken`), **Line** (`line`, hairlines only), **Line Strong** (`line-strong`, the 3:1 boundary of a control), **Ink Soft** (`ink-soft`), **Ink Mute** (`ink-mute`).
- Dark: `dark-ground`, `dark-surface`, `dark-raised`, `dark-sunken`, `dark-line`, `dark-line-strong`, `dark-ink-soft`, `dark-ink-mute`.
- Offline and spectator avatars use a quiet disc (`--tt-dim-bg` on `--tt-dim-ink`: Sunken and Ink Mute in light, Raised and Ink Mute in dark), never opacity.
- Avatar discs are a pastel of the person's hue (`hsl(h 52% 72%)`) with ink initials in both themes.

### Named Rules
**The Marigold Means Me Rule.** Marigold marks you or now: your seat, your pick, your turn, the current speaker, focus on felt. It never marks the facilitator, a face-down card, the logo, a kind icon, a room's Join, or current location (rail, nav row, tab, queue row, current step), which are ink or neutral. The poker kind icon and the queue's current story are neutral. The 7px marigold dot means you alone; the speaker and your turn get the ring and the baton, never a dot.

**The No Small Marigold On Felt Rule.** Marigold is never small text on felt. Use Felt Ink text plus a marigold dot or ring.

**The One Surface Rule.** Felt is the only saturated surface, and it always is a table: the room's table, a live room's card, the join card's header, a room's tile. Never a band behind rows, and never generic emphasis.

**The Measured Contrast Rule.** AA in both themes including hover, disabled, felt, and chips: 4.5:1 for text, 3:1 for control boundaries, rings and edges. Add any new pair to `GATED_PAIRS` in `web/src/lib/theme.ts`; `tabletop-contrast.test.ts` measures the built-in palette and the pack gate measures a pack.

## Typography

**Display Font:** Geist Variable (with system-ui)
**Body Font:** Geist Variable (with system-ui, -apple-system, Segoe UI)
**Label/Mono Font:** Geist Mono Variable, for join codes, ticket refs, slugs, timers only

**Character:** One family. Geist is chunky and tight at 700-800 on headings and card numerals, and stays plain and legible at 400-600 for body and labels. Tailwind `font-mono` and `var(--tt-font-mono)` both resolve to Geist Mono.

### Hierarchy
- **Display** (700, 2.5rem/2.75rem, -0.03em): landing and the largest moments.
- **Title** (700, 1.625rem/1.875rem, -0.02em): page titles.
- **Heading** (700, 1.1875rem/1.5rem, -0.01em): dialog, card and empty-state heads.
- **Body** (400, 0.9375rem/1.375rem): running text.
- **UI** (600, 0.875rem/1.25rem): buttons, nav rows, menu rows, tabs, table cells (400).
- **Small** (400/600, 0.8125rem/1.125rem): hints, field labels, seat names.
- **Micro** (600, 0.75rem/1rem): the 12px floor; table headers, badges, rail and tab-bar labels, tooltips.
- **Code** (500, 0.8125rem Geist Mono); join code cells are 600 24px mono, the settings door's shown code 600 32px (42px on wide settings).
- Playing-card numerals: Geist 800 at half the card width, -0.03em.

### Named Rules
**The 12px Floor Rule.** No text under 12px anywhere, any view. `web/src/tokens.test.ts` fails on any literal px or rem size under 12px in `web/src` (Tailwind, CSS `font-size` and `font`, inline and SVG `fontSize`); em, clamp(), calc(), custom properties and zoom are not evaluated there and rest on the rendered stories.

**The No Eyebrow Rule.** No small label stacked above a heading, and labels are sentence case. A ticket ref sits inline before the title on the same line; context goes below the heading or into a presence line.

**The Mono Is For Machines Rule.** Geist Mono is for codes, refs, slugs and timers; never decorative labels, never a person's name. Tailwind `font-mono` and `var(--tt-font-mono)` both resolve to Geist Mono.

## Layout

Fixed app frame at `100dvh` with independent scroll regions: a 64px icon rail (logo tile, Spaces, Catalog, Admin, your avatar at the foot), a 56px top bar (breadcrumb left, tools right), an optional 248px space nav, then main; a room's side column is 340px. The frame is a grid, and closing the nav or entering as a guest collapses its columns; guests get no rail or nav and a guest banner. In a room the felt fills main with seats around it and the fanned hand docked below; the table seats on an ellipse only at 1024px wide and 880px tall or more, and wraps to ranks below that. The desktop hand is fully visible above the fold at 1440x900. With 12 seats and 30-character names, each card stays attached to its owner. Home is a 1120px column that grows with the window into a grid of cards on wide screens (up to 2400px); admin pages are a 1160px column (1240px for the catalog, 1600px for admin tables).

Settings pages are bands: heading and purpose in a 240px left column (300px from 1380px of main), one card of hairline rows on the right, stacking below 900px of main. Layout there follows the main column's container width, not the viewport.

Spacing is a 4px base (4, 8, 12, 16, 20, 24, 32, 40, 48). Avatar sizes 24, 32, 40, 56, 72, 120.

Phone (max 760px): the rail becomes a bottom tab bar, the top bar is 52px with a 44px back crumb, the space nav becomes a drawer, rooms get a Table | Queue pane switch, and every button grows to the 44px tap height. Tailwind's 640/768/1024 tiers (`lib/breakpoints.ts`) still gate some room layouts.

## Elevation & Depth

Flat by default. Cards are a 1px inset hairline, not a shadow. Floating layers (menus, dialogs, toasts) use the float shadow. Depth on the table comes from the felt itself: cloth nap, a vignette, a capped light pool, and an inner rail in felt-deep with a lit lip.

### Shadow Vocabulary
- **Hairline** (`inset 0 0 0 1px` Line): cards, rows, menus (under the float shadow).
- **Float** (`0 12px 32px rgb(20 23 31 / .16), 0 2px 6px rgb(20 23 31 / .08)`; dark `0 14px 36px rgb(0 0 0 / .5), 0 2px 6px rgb(0 0 0 / .4)`): menus, popovers, dialogs, toasts.
- **Felt rail** (`inset 0 1.5px 0 rgb(255 255 255 / .16), inset 0 -1px 0 rgb(0 0 0 / .30), inset 0 0 0 10px` felt-deep`, inset 0 0 2px 11px rgb(0 0 0 / .32), inset 0 22px 30px -8px rgb(0 0 0 / .30)`): the table; the slim variant has a 6px rail, the flat variant a 1px edge.
- **Piece edge** (`0 2px 0 rgb(20 23 31 / .28)`; dark `rgb(0 0 0 / .55)`): the view's lead button only. A hard 2px underside like a game piece.
- **Card play** (`0 3px 0 rgb(0 0 0 / .28), 0 6px 14px rgb(0 0 0 / .18)`): playing cards.
- **Seat ring** (`0 0 0 3px` felt-deep`, 0 4px 0 rgb(0 0 0 / .22)`; yours adds a 2px marigold ring): avatars seated on felt.
- **Focus ring** (`0 0 0 2px` halo`, 0 0 0 4px` focus): white halo and ink ring in light, ground halo and marigold ring in dark; on felt a felt-deep halo and marigold ring in both themes. Text fields and code cells use a 2px outline instead.

Owner pin 2026-12-08: the hard piece edge and card-play shadow are a deliberate Tabletop world device. Never apply them to cards, panels or anything that is not the lead or a playing piece.

### Named Rules
**The Flat Until Floating Rule.** Surfaces are hairline-flat at rest; only layers that float above the page cast a soft shadow. The lead and playing pieces carry the hard edge instead; nothing else does.

**The One Edged Lead Rule.** At most one control per view wears the piece edge: its lead (`data-lead`), and only while it can be pressed. Every other filled button is flat. While a modal is open, its lead is the view's lead and nothing behind it keeps an edge. A lead keeps its edge while pending, pressed or focused; a disabled lead drops the edge and shows its role by position, label and a dashed outline that tells it from an enabled quiet button. The lead follows the state of the view, not the page: when a room is live its Join leads and New room goes quiet, and a facilitator's Start round leads from the moment they can press it. On a page of several bands, the lead belongs to the band that holds focus, else the topmost band in view. Beside the lead, other buttons are quiet or ghost. Everywhere, a destructive entry point is quiet (stop text at most, never a stop fill); a stop fill appears only on the confirming step. Everywhere, a selected segment is sunken with ink text and a 2px inset ink ring, never an ink fill; a pressed toggle (day chips included) wears the same ring. When two could lead, the outranked one goes quiet (sunken fill, no edge). Edges and fills change in one step, never through a transition.

Owner ruling 2026-12-14, after review (a lead that kept its edge while disabled, one static lead per view, no limit on louder fills). Shipped code still follows the earlier wording in places; treat those as defects, not precedent.

## Shapes

Controls 8px, cards 12px, dialogs 16px, the table 28px (slim 20px, flat 12px), menu rows 7px, tooltips and badges 6px (`--tt-r-badge`, on every badge and kind chip), toasts 10px. Circles are reserved for people (avatars, presence dots, the turn ring, the baton, the facilitator puck); everything else is rounded-rectangular. Switch tracks are the one capsule that is not a person. Playing cards use a radius at 17% of their width on a 46:64 face.

### Named Rules
**The Round Is For People Rule.** Pills and circles are for avatars, presence, and the puck, never for buttons or chips.

## Components

Shared components each have a Storybook story (`web/.storybook`, `*.stories.tsx`); `Foundations` lists every color and radius token and `Foundations/Library variants` every control class.

### Buttons
- **Shape:** 8px radius, 36px high (32px compact, 44px minimum on phones), 14px side padding, UI type. Only the transform transitions (140ms).
- **Lead:** any filled variant marked `data-lead` wears the piece edge. Ink is the default lead fill. A danger lead appears only on a confirming step. Signal, Go and Danger are flat whenever they are not the lead.
- **Piece:** ink fill, white text. **Flat piece:** the same fill with no edge, for every other filled action. **Signal:** marigold fill, ink text, for taking your seat and your turn. **Go:** felt fill. **Danger:** stop fill, white text, on a confirming step only. **Quiet:** sunken fill. **Ghost:** transparent, sunken on hover or while its menu is open. **Icon:** a 36px square ghost with a tooltip. **Row:** full width, left aligned, 44px minimum.
- **Press:** translates down 2px. **Disabled:** sunken fill, muted text, no edge, in every variant including destructive.
- **On felt:** a plain button takes Felt Ink.
- The shared class strings live in `components/Modal.tsx` (`buttonLead`, `buttonPrimary`, `buttonQuiet`, `buttonDanger`, `buttonGo`).

### Cards / Containers
Surface fill, 12px radius, hairline edge, 20px padding. A card that is a link gains a Line Strong edge on hover and a 2px ink edge when current. Notes are an 8px sunken strip. No nested cards.

### Inputs / Fields
36px high in toolbars, 44px minimum in forms, 40px in settings rows; 8px radius, 1px Line Strong border, Raised fill, 12px padding. Label above in Small 600, hint in Ink Soft 400. Focus is a 2px outline in the focus color with an ink border. Errors are stop text with an icon. Checkboxes and radios are the native control at 18px tinted ink. Switches are one component: a 36x22 track, Line Strong when off, go when on, with a 16px thumb (white, or go-ink when checked); `.tt-switch` on a native checkbox, or trailing a menu row that carries `aria-checked`.

### Join code cells
`CodeInput`: eight mono cells in two groups of four (`length` defaults to 8; `acceptLengths` lets a door take 6 or 8). Cells are fluid up to 46x54 (52px high on phones) so eight fit a 390px phone. Typing, backspace, arrows, and paste of a code or an invite link all work. Filled cells go sunken, an invalid cell takes a stop border, a recognized code takes a go border and tint. `JoinCodeBox` wraps it on the landing page.

### Navigation
Rail items are 56px wide with 12px labels; the current item has a sunken tile and a 3px ink bar. Space nav rows are 40px with 8px corners; the current row is sunken and bold. The breadcrumb's current page is Geist 700 15px; the org switcher is a sunken chip at the head of the breadcrumb that opens a menu, including creating an org. Tabs are underlined in ink, 44px tall, with an optional count. Presence is an 8px go dot on the avatar, or a hollow ring when away.

### Menus, dialogs, toasts
- **Menus** (`ActionMenu`, `CardMenu`): a Raised panel, 12px radius, 6px padding, float shadow over a hairline. Rows are 36px (44px on phones), 7px radius, UI type, sunken on hover or focus; a destructive row is stop text; optional Micro heading and Small footer.
- **Dialogs** (`Modal`): Raised fill, 16px radius, float shadow, a 45% scrim with no blur, Heading type for the title; anchors are center, top, or a side panel. It drops in 6px with no fade. `ConfirmDialog` is the single destructive confirm (optional typed word, one row per consequence); `ConsentDialog` is the single install and upgrade consent, two labeled lists with nothing in the error color.
- **Toasts** (`ToastProvider`): ink fill, ground text, 10px radius, bottom center, one at a time for 3.4s, in an always-mounted polite live region.
- **Tooltips** (`data-tip`): ink fill, ground text, 6px radius, Micro type, below the control.
- **Save bar** (`SaveBar`): sticky; while changes are pending its Save is the lead, ahead of the band rule. It asks before a link or a full-page leave drops the changes. The browser's Back and Forward are not held.

### Badges and tables
Badges are 22px high, 6px radius, Micro type, sunken with Ink Soft text; variants are go, stop, outline, wrapping, and a 28px large. Data tables have 44px Micro headers in Ink Mute, hairline row rules, a half-sunken hover, and right-aligned tabular numerals. A revoked row is a stop badge in its Status cell, never a sunken row band. A destructive settings nav row is ink with a stop icon.

### Dialog footers, errors, saved and empty states
- **Dialog footer:** actions right-aligned in one row on wide, Cancel left of the action; stacked on phone with the action on top. One footer per dialog.
- **Errors outside fields:** a banner or toast names what failed, says what state was kept, and offers one retry. A banner uses stop text with the alert icon; a toast keeps ground text and adds the alert icon. A toast that offers a retry stays until dismissed.
- **Saved state:** a row that applies at once says so and confirms with a toast; a form shows unsaved changes beside its Save. One `SaveBar` covers only the fields it saves.
- **Empty states:** one motif: the `EmptyTable` card stack on sunken, a heading, one lead.

### The Felt Table (signature)
Seats are avatar, name and state on the felt; your seat wears a marigold ring and a 7px marigold dot beside your name. The facilitator wears a 22px ink puck marked D. Playing cards: navy back with a Felt Ink Soft frame and diamond; cream faces with Geist numerals; an empty slot is a white 60% ring. Your picked card wears a marigold band inside a card-ink edge; a played card stays as a dashed outline with its value. Results show the top card as a numeral with a "Most" line and a people strip per value (`VoteDistribution`); a unanimous round is badged "Consensus". Charts state their data in text.

### Motion (real physics)
- **Throw:** a true projectile under constant gravity (620ms, 120px arc); the target squashes on landing.
- **Squash / stamp:** damped springs sampled into keyframes (stiffness 700 / damping 18 for squash, 520 / 20 for the stamp).
- **Flip:** in perspective (500px), 170ms to edge-on, the face swapped there, 300ms out with a small landing squash; it resolves when settled so reveals sequence off it. A seat's card at the reveal turns in about 300ms, plus or minus 20% per seat.
- **Seat drop and card hop:** ballistic keyframes with one bounce at restitution 0.35, linear timing; gravity is in the stops, not in a bezier.
- **Confetti:** ballistic and linear; skipped when calm.
- **UI easing:** `cubic-bezier(.16, 1, .3, 1)`; quick 140ms, move 320ms.
- Gate every view-level animation on `reduced` and celebratory motion on `calm`.

### Words on screen
One word per thing, in every view that shows it. API names and stored values keep their own spelling; this is UI copy only. This list is the reference for app copy.
- **Space:** a team's standing place, with its members, rooms and history. Open is its verb.
- **Room:** one poker round set or one standup. Join is its verb, including when nobody is in it yet, and Join is the verb on the join-code button. Ending reads "End room" and "This room has ended". "Session" is the API and operator-docs word for the same object and does not appear in app copy; "table" is the felt inside a room, not a name for it.
- **Join code:** the code that opens a space. Not "room code" or "passcode". A space that needs one is labeled "Join code", not "Protected".
- **Facilitator:** the person running the room.
- **Estimate states:** To go (not dealt yet), Not estimated (dealt, no number), Estimated (shown as its value), Needs review. One word each in the queue, the split rail and the summary.
- **Commitment states:** Landed, Still on it, Dropped. The button, the result line and the badge use the same word.
- **Invite:** the verb for sharing a space or room.

### Named Rules
**The Real Physics Rule.** Motion is simulated, not eased: no freeze-and-fade, no uniform timing. Things land, settle, or leave the region; nothing fades out mid-air.

**The Click Alternative Rule.** Every drag or throw has a click alternative; hidden things are `inert`; replacing a focused control re-focuses its replacement.

## Do's and Don'ts

### Do:
- **Do** use the `--tt-*` tokens in `web/src/tabletop.css` as the single source; no per-page values.
- **Do** mark the lead `data-lead` and make every other filled button flat. At most one control per view wears the raised edge: its lead, while it can be pressed.
- **Do** keep felt for tables and keep chrome neutral.
- **Do** reserve Join for rooms and the join-code button, Open for spaces, Invite for sharing.
- **Do** keep a polite live region for turn changes, once each; timer ticks stay silent.
- **Do** keep the same series and numbers across views that show the same data: the room, Present and the summary show the same counts and labels.
- **Do** keep avatars, one-step joining, and physical motion intact when changing any view.
- **Do** add a story for every new shared component, and a contrast pair for every new color pairing.

### Don't:
- **Don't** use marigold for the facilitator, a face-down card, a room's Join, the poker kind icon, the queue's current story, or current location, or as small text on felt.
- **Don't** put the piece edge on a second button, a card, or a panel.
- **Don't** write eyebrows, uppercase tracked labels, mono labels, or counts as captions.
- **Don't** use pill buttons, pill chips, felt row bands, nested cards, or decorative minis posing as data.
- **Don't** fade, freeze, or time uniformly any motion that represents a physical thing.
- **Don't** drop below 12px text or below AA contrast in either theme.
- **Don't** dim with opacity; use the dim disc tokens.
- **Don't** reach for the public `--color-*` tokens or their Tailwind utilities in new work.
