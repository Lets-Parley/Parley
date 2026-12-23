import { expect, userEvent, waitFor } from "storybook/test";

/** A token's computed value, read off a probe inside the room's world. */
export function probe(root: HTMLElement, prop: "boxShadow" | "backgroundColor" | "color", value: string) {
  const el = document.createElement("div");
  el.style[prop] = value;
  (root.querySelector("[data-world]") ?? root).append(el);
  const out = getComputedStyle(el)[prop];
  el.remove();
  return out;
}

/** Visible controls that wear the theme's piece edge, disabled, inert or aria-disabled ones too: a painted edge is seen either way. Hand cards are pieces, not controls. */
export function edgedControls(root: HTMLElement) {
  const edge = probe(root, "boxShadow", "var(--tt-edge-piece)");
  return [...root.querySelectorAll<HTMLElement>("button, a, [data-lead]")].filter(
    (b) =>
      b.checkVisibility() &&
      !b.matches(".hand-card") &&
      getComputedStyle(b).boxShadow.startsWith(edge),
  );
}

/** A lead that cannot be pressed: disabled, or aria-disabled while not pending or held pressed (DESIGN.md: a lead keeps its
 *  edge while pending, pressed or focused). */
const isDisabled = (el: Element) => el.matches(':disabled, [aria-disabled="true"]:not([data-pending], [data-pressed])');

/** The amended One Edged Lead rule (DESIGN.md, 2026-12-14): the view's lead is the one `data-lead` control named `label`
 *  (in the open modal, if one is); it wears the edge only while it can be pressed, so a disabled lead leaves the view with
 *  no edge at all; and nothing else in the view is louder than it: no other control wears the ink fill. */
async function edgeOnLead(root: HTMLElement, label: RegExp) {
  const scope = topDialog() ?? root;
  const leads = [...scope.querySelectorAll<HTMLElement>("[data-lead]")].filter((b) => b.checkVisibility() && label.test(b.textContent ?? ""));
  await expect(leads.map((b) => b.textContent), "the view's lead").toHaveLength(1);
  const [lead] = leads;
  const lit = edgedControls(root);
  await expect(lit.map((b) => b.textContent), isDisabled(lead) ? "a disabled lead wears no edge" : "one edge, on the lead").toEqual(isDisabled(lead) ? [] : [lead.textContent]);
  if (!isDisabled(lead)) await expect(lit[0]).toBe(lead);
  // Louder than the lead: the ink fill on anything else in view (a flat primary, a selected segment, a pressed chip).
  const ink = probe(root, "backgroundColor", "var(--tt-action)");
  const louder = [...scope.querySelectorAll<HTMLElement>("button, a")].filter(
    (b) => b !== lead && b.checkVisibility() && !b.closest("[inert]") && !b.matches(".hand-card") && getComputedStyle(b).backgroundColor === ink,
  );
  await expect(louder.map((b) => b.textContent), "nothing in view is louder than the lead").toEqual([]);
  return lead;
}

/** Waits for motion to finish, so a box is read where it rests. */
async function settle() {
  await Promise.all(
    document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})),
  );
}

/** One lead per view, edged only while it can be pressed, nothing louder beside it (#1151, #1225, #1376); at a phone width nothing of it is clipped. */
export async function oneEdge(root: HTMLElement, label: RegExp, walk: boolean | RegExp[] = true) {
  const lead = await waitFor(
    async () => {
      const found = await edgeOnLead(root, label);
      await leadsKeepEdge(topDialog() ?? root, root);
      return found;
    },
    { timeout: 4000 },
  );
  if (window.innerWidth <= 390) {
    await settle();
    // Nothing clipped: the lead fits the width, and scrolled to, the height.
    lead.scrollIntoView({ block: "nearest" });
    const box = lead.getBoundingClientRect();
    await expect(box.left).toBeGreaterThanOrEqual(0);
    await expect(box.top).toBeGreaterThanOrEqual(0);
    // Scroll offsets are whole pixels while layout is fractional, so a lead
    // scrolled flush to the bottom can sit up to a pixel past it. Half a pixel
    // of slack is rounding, not clipping.
    await expect(box.right).toBeLessThanOrEqual(window.innerWidth + 0.5);
    await expect(box.bottom).toBeLessThanOrEqual(window.innerHeight + 0.5);
  }
  if (walk) await tabWalk(root, label, walk === true ? null : walk);
  return lead;
}

const finishTransitions = () => document.getAnimations().forEach((a) => a instanceof CSSTransition && a.finish());

/** The accessible name a focus stop is read by: its label, else its text. */
const stopName = (el: HTMLElement) => el.getAttribute("aria-label") ?? (el as HTMLInputElement).labels?.[0]?.textContent ?? el.textContent ?? "";

/** The topmost open modal: the innermost dialog holding whatever answers at a dialog's center, whatever the DOM order. */
export function topDialog() {
  const open = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")];
  for (const d of open) {
    const r = d.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest("dialog");
    if (hit && open.includes(hit as HTMLDialogElement)) return hit as HTMLDialogElement;
  }
  return open.at(-1) ?? null;
}

/** Every enabled, visible lead wears the edge or is quieted to the sunken fill: none is left bare. */
async function leadsKeepEdge(scope: HTMLElement, root: HTMLElement) {
  const edge = probe(root, "boxShadow", "var(--tt-edge-piece)");
  const quiet = probe(root, "backgroundColor", "var(--tt-sunken)");
  for (const lead of scope.querySelectorAll<HTMLElement>("[data-lead]")) {
    if (!lead.checkVisibility() || lead.closest("[inert]") || lead.matches(':disabled, [aria-disabled="true"]')) continue;
    const style = getComputedStyle(lead);
    await expect(style.boxShadow.startsWith(edge) || style.backgroundColor === quiet).toBe(true);
  }
}

/** A radio group is one Tab stop: its checked radio, else its first. */
function radioStop(el: HTMLElement) {
  if (!(el instanceof HTMLInputElement) || el.type !== "radio" || !el.name) return true;
  const group = [...(el.form ?? document).querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${CSS.escape(el.name)}"]`)].filter(
    (r) => r.checkVisibility() && !r.closest("[inert]") && !r.matches(":disabled"),
  );
  return el === (group.find((r) => r.checked) ?? group[0]);
}

/** Tabs through every control: after each press there is still one edge, on the lead, and the focused control draws the ring.
 *  With `order`, the stops are exactly those, in that order. */
async function tabWalk(root: HTMLElement, label: RegExp, order: RegExp[] | null) {
  const ring = probe(root, "boxShadow", "var(--tt-focus-ring)");
  // An open modal traps focus, so its controls are the stops.
  const dialog = topDialog();
  const scope = dialog ?? root;
  const stops = [...scope.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, [tabindex]')].filter(
    (el) => el.checkVisibility() && !el.closest("[inert]") && !el.matches(':disabled, [tabindex="-1"]') && radioStop(el),
  );
  const visited: string[] = [];
  const landed = new Set<Element>();
  (document.activeElement as HTMLElement | null)?.blur();
  // A dialog is entered from itself, so every stop, the first included, is reached by a real Tab.
  if (dialog) {
    dialog.tabIndex = -1;
    dialog.focus();
  }
  for (let i = 0; i < stops.length; i++) {
    await userEvent.tab();
    finishTransitions();
    const focused = document.activeElement as HTMLElement;
    // Focus lands on a new stop in scope each press: a control that traps Tab, or one that lets it escape, fails here.
    await expect(stops).toContain(focused);
    await expect(landed.has(focused)).toBe(false);
    landed.add(focused);
    visited.push(stopName(focused));
    await edgeOnLead(root, label);
    await leadsKeepEdge(scope, root);
    if (root.contains(focused) && focused.matches(".tt-btn:focus-visible")) await expect(getComputedStyle(focused).boxShadow.endsWith(ring)).toBe(true);
  }
  // One more Tab from the last stop: a control that swallows it, keeping focus, fails here. (user-event cannot step past
  // every last stop, a summary say, so an unmoved focus alone is not the failure; a swallowed key that held it is.)
  const last = document.activeElement;
  if (stops.length > 0) {
    // Caught first, in capture, so a handler that stops propagation cannot hide it; read once the press is done.
    let key: KeyboardEvent | null = null;
    const catchKey = (e: KeyboardEvent) => void (e.key === "Tab" && (key = e));
    document.addEventListener("keydown", catchKey, { capture: true });
    await userEvent.tab();
    document.removeEventListener("keydown", catchKey, { capture: true });
    await expect(!!(key as KeyboardEvent | null)?.defaultPrevented && document.activeElement === last, "the last stop swallowed Tab").toBe(false);
  }
  dialog?.removeAttribute("tabindex");
  if (order) {
    await expect(visited).toHaveLength(order.length);
    for (const [i, name] of order.entries()) await expect(visited[i]).toMatch(name);
  }
}

/** Focused from the keyboard, the lead draws the ring and keeps its edge. */
export async function focusKeepsEdge(root: HTMLElement, lead: HTMLElement) {
  lead.focus({ focusVisible: true } as FocusOptions);
  await expect(lead.matches(":focus-visible")).toBe(true);
  lead.getAnimations().forEach((a) => a.finish());
  const shadow = getComputedStyle(lead).boxShadow;
  await expect(shadow.startsWith(probe(root, "boxShadow", "var(--tt-edge-piece)"))).toBe(true);
  await expect(shadow.endsWith(probe(root, "boxShadow", "var(--tt-focus-ring)"))).toBe(true);
}

/** One painted edge as a frame shows it: its control's text, whether it is a lead, and how opaque it reads through its ancestors. */
export type Painted = { name: string; lead: boolean; opacity: number; seen: boolean; contrast: number; inDialog?: boolean };

/** Stacking rank: the highest z-index on the way up. */
const zOf = (el: Element) => {
  let z = 0;
  for (let n: Element | null = el; n; n = n.parentElement) z = Math.max(z, Number(getComputedStyle(n).zIndex) || 0);
  return z;
};
/** Nothing covers the control: its center and three points in its piece shadow below it are on screen and hit it (hit testing
 *  skips inert content, so a point that falls through to an ancestor counts), and no inert or pointer-less element that
 *  paints after it, by stacking or DOM order, overlaps its box. */
const unoccluded = (el: Element) => {
  const r = el.getBoundingClientRect();
  const pts: [number, number][] = [
    [r.left + r.width / 2, r.top + r.height / 2],
    // Inside the piece shadow, which paints 2px below the box: a layer over the shadow hides the edge too.
    [r.left + 2, r.bottom + 1],
    [r.left + r.width / 2, r.bottom + 1],
    [r.right - 2, r.bottom + 1],
  ];
  for (const [x, y] of pts) {
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false;
    const hit = document.elementFromPoint(x, y);
    if (!hit || !(el === hit || el.contains(hit) || hit.contains(el))) return false;
  }
  const z = zOf(el);
  const modal = el.closest("dialog:modal");
  // A pointer-less layer is found by its computed style: a stylesheet rule hides a lead as surely as an inline one.
  const layers = [...document.querySelectorAll<HTMLElement>("body *")].filter((c) => c.inert || c.getAttribute("aria-hidden") === "true" || getComputedStyle(c).pointerEvents === "none");
  return !layers.some((c) => {
    if (c.contains(el) || el.contains(c) || !c.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    // An open modal is in the top layer: only what is inside it can cover its controls.
    if (modal && !modal.contains(c)) return false;
    // An empty, unfilled layer paints nothing.
    if (c.childElementCount === 0 && !c.textContent?.trim() && getComputedStyle(c).backgroundColor === "rgba(0, 0, 0, 0)" && getComputedStyle(c).backgroundImage === "none") return false;
    if (!c.inert && c.getAttribute("aria-hidden") !== "true" && getComputedStyle(c).pointerEvents !== "none") return false;
    const o = c.getBoundingClientRect();
    if (o.width === 0 || o.height === 0 || o.right <= r.left || o.left >= r.right || o.bottom <= r.top || o.top >= r.bottom + 2) return false;
    const zc = zOf(c);
    return zc > z || (zc === z && !!(el.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) && getComputedStyle(c).position !== "static");
  });
};

/** WCAG contrast of a control's text on its own fill, read off computed rgb(). */
export function contrastOf(el: Element) {
  const lum = (c: string) => {
    const [r, g, b] = (c.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => {
      const x = Number(v) / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const style = getComputedStyle(el);
  const [a, b] = [lum(style.color), lum(style.backgroundColor)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

const seenOpacity = (el: Element) => {
  let o = 1;
  for (let n: Element | null = el; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity);
  return o;
};

/** The edges painted right now. */
export const paintedNow = (root: HTMLElement): Painted[] =>
  edgedControls(root).map((b) => ({ name: b.textContent ?? "", lead: b.hasAttribute("data-lead"), opacity: seenOpacity(b), seen: unoccluded(b), contrast: contrastOf(b), inDialog: b.closest("dialog") !== null }));

/** The edges the first frame after the next click paints, so a handoff that fades, or paints two or none for a frame, is caught. */
export async function firstFrame(root: HTMLElement, act: () => Promise<void>) {
  const frame = new Promise<Painted[]>((resolve) =>
    document.addEventListener(
      "click",
      () => requestAnimationFrame(() => resolve(paintedNow(root))),
      { capture: true, once: true },
    ),
  );
  await act();
  return frame;
}

/** A frame with exactly one edge, on a data-lead control matching `label`, at full strength. */
export async function oneLeadPainted(frame: Painted[], label: RegExp) {
  await expect(frame.map((p) => p.name)).toHaveLength(1);
  await expect(frame[0].name).toMatch(label);
  await expect(frame[0]).toMatchObject({ lead: true, opacity: 1, seen: true });
  await expect(frame[0].contrast).toBeGreaterThanOrEqual(4.5);
}

/** The visible data-lead controls right now, painted or not: what a handoff's incoming lead is looked for in. */
export const leadsNow = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>("[data-lead]")].filter((b) => b.checkVisibility()).map((b) => b.textContent ?? "");

/** Every frame paints exactly one edge, on a lead, at full strength, uncovered and AA: never none, never two.
 *  With a handoff, from the first frame its incoming lead (`to`) is on screen, the edge is on it: the outgoing one may not linger. */
export async function oneLeadEveryFrame(frames: Painted[][], handoff?: { to: RegExp; leads: string[][] }) {
  await expect(frames.length).toBeGreaterThan(0);
  let arrived = false;
  for (const [i, f] of frames.entries()) {
    await expect(f.map((p) => p.name), `frame ${i}`).toHaveLength(1);
    await expect(f[0], `frame ${i}`).toMatchObject({ lead: true, opacity: 1, seen: true });
    await expect(f[0].contrast, `frame ${i}`).toBeGreaterThanOrEqual(4.5);
    if (!handoff) continue;
    arrived ||= handoff.leads[i].some((n) => handoff.to.test(n));
    if (arrived) await expect(f[0].name, `frame ${i}: the incoming lead is on screen`).toMatch(handoff.to);
  }
  if (handoff) await expect(arrived, "the incoming lead never came").toBe(true);
}

/** Entrance animations still playing: a finished one, or one that loops, is not waited on. */
const entering = () => document.getAnimations().some((a) => (a.playState === "running" || a.pending) && a.effect?.getTiming().iterations !== Infinity);

/** An entrance moves: what `selector` is at when it is drawn differs from where it is on a later frame, so a pop-in fails. It is
 *  read the moment it joins the page, before any frame is drawn, so a stalled runner cannot read it after its motion is over;
 *  then frames are drawn until it has moved or its animations are over. No sleep stands for that: a timer says nothing about
 *  frames, and a loaded runner can fire it before the next one is drawn. */
export async function entersWithMotion(act: () => Promise<void>, selector: string) {
  const at = (el: Element) => `${getComputedStyle(el).transform} ${el.getBoundingClientRect().top}`;
  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  let el: HTMLElement | null = null;
  let before = "";
  const watch = new MutationObserver(() => {
    const found = document.querySelector<HTMLElement>(selector);
    if (!el && found) {
      el = found;
      before = at(found);
    }
  });
  watch.observe(document, { childList: true, subtree: true, attributes: true });
  try {
    await act();
    await waitFor(() => expect(el, `${selector} never drawn`).not.toBeNull(), { timeout: 4000 });
  } finally {
    watch.disconnect();
  }
  let moved = false;
  do {
    await frame();
    moved = el!.isConnected && at(el!) !== before;
  } while (!moved && entering());
  await expect(moved, `${selector} entered without motion`).toBe(true);
}

/** The edges painted on the very frame the open dialog leaves the page, so a lead that fades back in is caught. */
export async function edgesAfterDismiss(dismiss: () => Promise<void>) {
  const dialog = topDialog()!;
  const frame = new Promise<(string | null)[]>((resolve) => {
    const watch = new MutationObserver(() => {
      if (dialog.isConnected && dialog.open) return;
      watch.disconnect();
      resolve(edgedControls(document.body).map((b) => b.textContent));
    });
    watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
  });
  await dismiss();
  return frame;
}

/** What Escape does to a modal: the browser's cancel event on the dialog (a synthetic key press never reaches it). */
export const pressEscape = async () => void topDialog()!.dispatchEvent(new Event("cancel", { cancelable: true }));

/** A dialog's one-edge story at 390 and at 1440 (each run in both themes): `open` brings the dialog up, then the dialog's
 *  one lead, `label`, carries data-lead and the only edge on the page, kept through a full keyboard walk, or with `walk`
 *  false, through focus on the lead. */
export function dialogLeads(label: RegExp, open?: (body: HTMLElement) => Promise<void>, walk = true) {
  const at = (value: "phone" | "wide1440") => ({
    globals: { viewport: { value, isRotated: false } },
    play: async ({ canvasElement }: { canvasElement: HTMLElement }) => {
      const body = canvasElement.ownerDocument.body;
      await open?.(body);
      await waitFor(() => expect(topDialog()).not.toBeNull());
      const lead = await oneEdge(body, label, walk);
      // The edge is seen: nothing covers the lead or its shadow, and an enabled lead's text is AA on its fill.
      await expect(unoccluded(lead), "the lead or its edge is covered").toBe(true);
      if (!lead.matches(':disabled, [aria-disabled="true"]')) await expect(contrastOf(lead)).toBeGreaterThanOrEqual(4.5);
      // Without the walk (user-event cannot step past a <summary>), focus is checked on the lead itself.
      if (!walk && !isDisabled(lead)) await focusKeepsEdge(body, lead);
    },
  });
  return [at("phone"), at("wide1440")] as const;
}
