# Fix batch 1: merged adversarial review findings

Sources (read the ones your lane cites; full evidence and file:line there):
`~/.cache/parley-scratch/tabletop-review/report-{finish-reviewer,fable-craft-motion,opus-flows,gpt62sol,grok47}.md`
Line numbers in reports refer to the pre-fix files; search by content.

## Already done in the shared layer (USE these; never re-implement per page)
- **Tokens**: `--focus` ring (ink on light, marigold on dark; marigold automatically on `.felt`/`.on-felt`). `--stop-solid` for danger fills. `html.reduce` (`?motion=reduced`) mirrors reduced motion for review.
- **Marigold ruling (default, owner may override)**: marigold = you / now / your turn / facilitator puck / card frame / primary Join / focus on felt. Current-location markers (rail, nav row, tabs, queue row, current step) are ink or neutral, never marigold. Marigold is never small text on felt: use `--felt-ink` text plus a marigold dot or ring.
- **Type floor**: 12px minimum everywhere (rail, tab bar, puck now 12). No 10–11px in views.
- **Icons** (`TT.icon(name)` or `<svg class="i"><use href="#name"/></svg>`): new `skip thumb-up thumb-down chat stack pause arrow-u arrow-d org`. `admin` is now a shield (no longer equals `sliders`); `door` is a door (no longer equals `signout`). Strokes no longer scale with size.
- **Roles**: `?role=owner|member|guest` → `body[data-role]`. Add `data-roles` to `<body>` on any page where role changes the UI (prototype bar gets an Owner/Member/Guest switch). Hide controls with `data-hide="guest"`, `data-hide="member"`, or `data-hide="guest member"`. Guest gets no rail, no space nav, no tab bar, and an automatic guest banner (`body[data-guest-scope]` overrides "this room only"). Rail hides Admin for non-owners.
- **Phone back crumb**: automatic. The last `<a>` before `[aria-current=page]` in `.crumbs` becomes "‹ Parent" on phone. Make sure every page's crumbs have that parent as an `<a>`.
- **Org switcher**: one shared `#org-menu`. In crumbs use `<button class="org-switch" data-menu="org-menu">Default <svg class="i s16"><use href="#chev-d"/></svg></button>`. The user menu no longer lists orgs and shows the real role.
- **Menus**: `[data-menu]` now sets aria-expanded/haspopup, focuses the first item, arrow/Home/End navigation for `role="menu"`, Esc returns focus. Use `role="menu"` + `role="menuitem"` only for command lists; popovers with fields use `role="dialog"`.
- **Dialogs**: `aria-labelledby` wired automatically from the first heading.
- **Copy**: `[data-copy]` confirms only after the clipboard accepts; on failure it selects `data-copy-select="#input"` and says so.
- **`TT.confirm({title, body, word, action, icon, danger})` → Promise<bool>**: the one destructive-confirm dialog (typed word optional). Replace every per-page confirmDlg/mkMenu-confirm.
- **`TT.consent({plugin, version, from, org, mode:"install"|"upgrade", grants:[{name, desc, added, icon}]})` → Promise<bool>**: the one install/upgrade consent; marks added grants and shows the keep-running note.
- **Shared room toolbar**: put `<div data-room-tools data-kind="poker|standup|retro" data-room="Sprint 34 planning"></div>` at the end of `.top` in every room. It renders, in this order: Invite (popover: one invite link with the code built in, join code chip, "Guest link for this room" → in-room guest-link dialog using `/link#t=`), Present (new tab, `present.html?kind=<kind>`), Sounds, Theme, Room options menu (Export CSV, Calm celebrations, Hand off the room…, End room). Listen for `document.addEventListener("roomaction", e => …)` with `e.detail.action` in `csv|handoff|end|calm|sound`; call `e.preventDefault()` if you handle it yourself (otherwise a default toast shows). Delete each room's own Invite/Present/sound/theme/more buttons and menus.
- **Join code cells**: `<div class="code-cells" data-code-input>` + 6 `<input>` (optional `<span class="gap">`) gets typing, backspace, arrows and paste of a code or invite link; listen for `codecomplete` (`e.detail.code`); `box.reset()`. Delete per-page cell handlers.
- **Physics**: `TT.throwTo` is now a true projectile (linear time, constant gravity, one angular velocity) and squashes the TARGET on landing (`land:true`), so drop canned landing hops. `TT.squash(el)`. `TT.flip` is in perspective and returns a Promise that resolves when the card settles: sequence reveals off it. `TT.confetti(x, y, {within})` is clipped to the felt, uses marigold/felt-ink/card-face, falls out of bounds (no mid-air fade), and is skipped under `TT.calm()` (Calm celebrations or reduced motion). Gate every view-level `el.animate` on `TT.reduced()`; gate celebratory motion on `TT.calm()`. Nothing fades out mid-air: things land, settle, or leave the region.

## Global rules for every lane (from the reviews)
1. Icon + short label on every non-universal button (Open, Install, Details, Upgrade, Done, Dropped, Use, Cancel is exempt only as a dialog dismiss). Icon-only only for universal verbs, with `aria-label` + `data-tip`.
2. No eyebrows above headings. A ticket ref goes inline before the title on the same line (`<span class="ref">PLAT-412</span> Rotate ingest credentials`). Context lines go below the heading or into a presence line.
3. Glossary: Join = room; Open = space; Invite = share. Never "Open" on a room, never "Join" on a space. "Open the space…" meaning remove the code → "Remove join code…".
4. Contrast AA everywhere, both themes, including hover, disabled, felt, chips. Measure any new pair.
5. Cut verbose explanations to one short line; the rest goes to a tooltip or nowhere.
6. Phone 390px: the page's primary job above the fold; nothing clipped; primary room action reachable at the bottom (sticky action bar in the main region above the tab bar).
7. Keyboard: every drag has a click alternative; replacing a focused control re-focuses its replacement; hidden things are not tabbable (`inert` or `hidden`).
8. Charts state their data in text; no decorative minis posing as data; counts on bins; one encoding per value; same series = same color and same numbers across views.

## Lane assignments
### A — poker.html, present.html
- P0 vote race: keep the LATEST intent; a click during a flight retargets/queues; commit against a round id at click time; deal/reveal cancels stale flights. (gpt #1, fable #1)
- P0 tablet ~800px: hand fan sized to its container; all cards reachable; 24px targets. (gpt #2)
- P1 desktop hand fully visible above the fold at 1440x900 (cap felt height); after reveal the dock collapses to its status bar (fixes phone histogram fold). (finish #1, fable #17, grok #9)
- P0 honest result: unanimous = "Consensus"; otherwise name the split ("3 on 5 · spread 3 to 8"), no mean of the deck, no marigold "Near consensus" badge (neutral ink chip). Present uses the same result model. (grok #1, gpt #4)
- P1 histogram: count numeral on each occupied bin, faces not occluding, axis inside first viewport on phone. Ended table: write the distribution ("3×5, 1×3, 1×8"), "1 unsure, 1 coffee", keep round count on phone, cell wraps. (grok #2, #6, #11, fable #19)
- P1 reveal sequencing: head, roster, queue chip, Accept button update only after the stamp lands (use `TT.flip` promises); stagger by seat distance from the facilitator. (fable #8, #15)
- P1 consensus: confetti via new `TT.confetti` (clipped), emotes land/settle not fade, high-five uses the actual nearest pair not hard-coded, honor Calm celebrations. (fable #7, #9, #20)
- P1 throw: drop the canned seat-card hop; rely on `throwTo` squash. Spectator hand `inert`. Queue rows get Move up / Move down actions (single pointer). Grip tooltip → `aria-describedby`. (fable #5/#6, gpt #9, #11)
- P1 shared room toolbar replaces poker's header buttons; PLAT-412 inline with the title (no eyebrow). Marigold small text on felt (`.hcol.win .n`) fixed. zzz visible under reduced motion and not colliding on phone; phone empty slots don't overlap avatars. (finish #4, #6, fable #4, #20)
- Present: `?kind=poker|standup` variants (standup shows speaker + round + join code); Exit closes the tab (`window.close()` with fallback link to the room); same result model as poker.
- Roles: `data-roles`; guest/member hide facilitator controls (Reveal, Deal, Accept, Split, Re-vote, queue edit) with `data-hide`.
### B — standup.html, retro.html
- Shared room toolbar (adds Invite to standup); Present → `present.html?kind=standup` new tab. Uniform "Hand off the room…" / "End room". (opus #7, #8, #15, fable #14)
- P0 live region: one dedicated `role=status` for "Priya is speaking", "Your turn", "Over time" (once each); timer ticks silent. (gpt #7)
- P0 marigold small text on felt ("Speaking", "Your turn") → felt-ink + marigold dot/ring. (fable #4)
- Sprite ID collisions: rename page element ids `#clock`, `#sun` (and any other id equal to an icon name). Icon + label on Use, Done, Still on it, Dropped. Remove the repeating-stripe gradient and pulsing typing dot (detector).
- Participation chart: one bar color (label "this week" in text, not a second hue); the SAME series and numbers as space's rhythm card (coordinate: use 80, 80, 70, missing, 90, 100 with dates; space lane uses the same). (grok #4, #5)
- Retro: down count muted when 0, one encoding per tally (pips + net), groups ranked by SUM and show the sum, tied score contrast fixed, verbose copy cut to one line, focus preserved after sort/lane switch, retro owner face-picking kept. (finish #5, #8, grok #12, gpt #8, #16)
- Roles: `data-roles`; guest/member hide facilitator controls.
### C — landing.html, join.html, home.html, profile.html, errors.html
- P0 landing demo: plays once, rests on the result, Replay button (icon + label); reuse the real felt/seat/slot look at small scale (or caption it honestly). Replace the default icon/heading/text triad row with something specific. (fable #2, #10, gpt #14, finish ceiling)
- P0 returning member on landing: "Your spaces" strip for a recognized visitor (state `returning` on landing) linking to home and the space. Keep `open`/`oidc`/`wrong` states. The "Have a code?" lookup decision is still open with the owner: keep the design as-is. (opus #5)
- Join: guest state lands in `poker.html?state=voting&role=guest`; eyebrow folded into the presence line; the empty presence circle becomes "you" previewing the picked face; logo links to landing/home; "returning" copy no longer contradicts; join-room hover contrast; Room choice/Shuffle keep focus; migrate cells to `data-code-input`; side-tab stripe removed. (opus #1, #18, finish #4, #7, gpt #8, #16)
- Home: Browse rows say Open and go to the right space (or that space's join card for protected); live rows neutral with a felt chip (no full-width felt bands); live status wraps (space name ellipsizes instead). (opus #9, fable #12, grok #8)
- Profile: theme choice offers Light / Dark / System via `TT.setTheme("system")`.
- Errors: logo links home; crumbs consistent; clipped overflow fixed (detector).
- Org switcher crumb per the shared pattern on home.
### D — space.html, space-settings.html
- P0 New room dialog: kind-dependent fields (standup: no deck, schedule hint; retro: template) and routing to `poker.html?state=idle` / `standup.html?state=gathering` / `retro.html?state=write`; real `<form>`; default name per kind. Kudos: real radios with focus; toast names the chosen person. (opus #4, gpt #5)
- Invite: header Invite popover uses the ONE link with the code built in (same as the room toolbar; reuse its markup pattern or a `data-room-tools`-like popover); invite fields labeled; "Guest link…" opens the in-room style dialog (or links to settings for the space-wide list). (opus #6, gpt #10)
- Logbook: "All 23 ended rooms" opens a real History state (`?state=history`, kind filter + search); Run again works; agreement column states "11 of 14 agreed first vote" as text with a labeled proportion bar; turn pills replaced by text or a real time axis; Agreement kept on phone. Idle rooms say Join, not Open. (opus #16, grok #3, fable #19)
- Rhythm card: 0–100 scale, a date per week, legend for the last-week tick, SAME series as standup (80, 80, 70, missing, 90, 100). Dark bars ≥3:1. (grok #4, fable #16)
- Phone: "Invite"/"New room" keep labels (or move to a bottom action bar); tablist → real tabs pattern with arrows. (gpt #10, #16, opus #17)
- Settings: guest link format `/link#t=`; "Open the space…" → "Remove join code…"; "Open an async standup" → "Start…"; cramped padding fixed; join code clears the tab bar on phone; owner-only list of guest links keeps Revoke. Use `TT.confirm` for delete. (opus #10, glossary, grok #10)
- Roles: `data-roles` on space; member hides owner-only controls (settings gear, New room stays).
### E — catalog.html, admin-spaces.html, admin-members.html, admin-plugins.html, admin-audit.html
- Use `TT.confirm` and `TT.consent` everywhere; delete per-page confirmDlg/mkMenu/grants code; one sortable-table implementation per page with timestamps (audit "Newest first" must actually sort; filtering keeps sort). (gpt #13, #15, opus #13)
- Catalog is instance-wide: crumbs "Catalog" (no org); upgrade picks the org explicitly and the outcome/badge is scoped to that org; one labeled file input, success only after validation; no felt headers on plugin cards (neutral art); no nested cards; icon + label on Details/Install/Upgrade. (opus #14, gpt #13, fable #12, finish #3)
- Admin spaces: purge copy says the audit log KEEPS a record of the purge and earlier actions; phone subline shows Listed/Unlisted + Protected (icon + word); disabled destructive buttons look disabled. (opus #11, grok #7, gpt #8)
- Admin members: drop the non-existent `/o/default/join` invite route (invite = copy the space invite link or a note that org invites need server work; prefer removing); "Open on Spaces" deep-links to that member's spaces filter, and rename to "Show spaces". (opus #12, glossary)
- Admin plugins: upload shares one labeled file input; nested cards removed; consent via `TT.consent`.
- Org switcher crumb per the shared pattern.
