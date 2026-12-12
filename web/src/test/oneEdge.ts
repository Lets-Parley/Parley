import { expect, waitFor } from "storybook/test";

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
export async function oneEdge(root: HTMLElement, label: RegExp) {
  const lead = await waitFor(
    async () => {
      const lit = edgedControls(root);
      await expect(lit.map((b) => b.textContent)).toHaveLength(1);
      await expect(lit[0].textContent).toMatch(label);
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
  return lead;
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
