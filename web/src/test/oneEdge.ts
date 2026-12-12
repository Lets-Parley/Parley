import { expect, userEvent, waitFor } from "storybook/test";

/** A token's computed value, read off a probe inside the room's world. */
export function probe(root: HTMLElement, prop: "boxShadow" | "backgroundColor", value: string) {
  const el = document.createElement("div");
  el.style[prop] = value;
  (root.querySelector("[data-world]") ?? root).append(el);
  const out = getComputedStyle(el)[prop];
  el.remove();
  return out;
}

/** Visible, operable controls that wear the theme's piece edge. Hand cards are pieces, not controls. */
export function edgedControls(root: HTMLElement) {
  const edge = probe(root, "boxShadow", "var(--tt-edge-piece)");
  return [...root.querySelectorAll<HTMLElement>("button, a")].filter(
    (b) =>
      b.checkVisibility() &&
      !b.closest("[inert]") &&
      !b.matches(':disabled, [aria-disabled="true"], .hand-card') &&
      getComputedStyle(b).boxShadow.startsWith(edge),
  );
}

/** Waits for motion to finish, so a box is read where it rests. */
async function settle() {
  await Promise.all(
    document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})),
  );
}

/** Exactly one control per view wears the piece edge (#1151, #1225); at a phone width nothing of it is clipped. */
export async function oneEdge(root: HTMLElement, label: RegExp, walk: boolean | RegExp[] = true) {
  const lead = await waitFor(
    async () => {
      const lit = edgedControls(root);
      await expect(lit.map((b) => b.textContent)).toHaveLength(1);
      await expect(lit[0].textContent).toMatch(label);
      await expect(lit[0]).toHaveAttribute("data-lead");
      return lit[0];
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
    await expect(box.right).toBeLessThanOrEqual(window.innerWidth);
    await expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
  }
  if (walk) await tabWalk(root, label, walk === true ? [] : walk);
  return lead;
}

const finishTransitions = () => document.getAnimations().forEach((a) => a instanceof CSSTransition && a.finish());

/** Tabs through every control: after each press there is still one edge, on the lead, and the focused control draws the ring.
 *  Every control in `named` must take focus on the way, so the walk cannot pass by skipping one. */
async function tabWalk(root: HTMLElement, label: RegExp, named: RegExp[]) {
  const ring = probe(root, "boxShadow", "var(--tt-focus-ring)");
  // An open modal traps focus, so its controls are the stops.
  const scope = document.querySelector<HTMLElement>("dialog[open]") ?? root;
  const stops = [...scope.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(
    (el) => el.checkVisibility() && !el.closest("[inert]"),
  );
  const visited: string[] = [];
  (document.activeElement as HTMLElement | null)?.blur();
  for (let i = 0; i < stops.length; i++) {
    // A dialog's stops sit together, so the walk starts on its first.
    if (scope !== root && i === 0) stops[0].focus();
    else await userEvent.tab();
    finishTransitions();
    const focused = document.activeElement as HTMLElement;
    visited.push(focused.getAttribute("aria-label") ?? focused.textContent ?? "");
    const lit = edgedControls(root);
    await expect(lit.map((b) => b.textContent)).toHaveLength(1);
    await expect(lit[0].textContent).toMatch(label);
    await expect(lit[0]).toHaveAttribute("data-lead");
    if (root.contains(focused) && focused.matches(".tt-btn:focus-visible")) await expect(getComputedStyle(focused).boxShadow.endsWith(ring)).toBe(true);
  }
  for (const name of named) await expect(visited.some((v) => name.test(v))).toBe(true);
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
