import type { KeyboardEvent } from "react";

/**
 * Arrow keys for a radiogroup of role="radio" buttons. One wrapped row moves
 * linearly; a wrapped group moves by row to the nearest column on Up and Down.
 * Home and End jump to the ends; in a `data-letters` group a letter jumps to
 * the next name starting with it. The move selects (click) and focuses.
 */
export function radioKeys(e: KeyboardEvent<HTMLElement>) {
  const me = e.target as HTMLElement;
  if (me.getAttribute("role") !== "radio") return;
  const group = e.currentTarget;
  // A CSS-hidden radio (the 390 guest strip's edge faces) is not a stop.
  const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"]')].filter((r) => getComputedStyle(r).display !== "none");
  const i = radios.indexOf(me);
  const top = (r: HTMLElement) => Math.round(r.getBoundingClientRect().top);
  const left = (r: HTMLElement) => r.getBoundingClientRect().left;
  const tops = [...new Set(radios.map(top))].sort((a, b) => a - b);
  const wrapped = tops.length > 1;
  let j = -1;
  if (e.key === "ArrowRight" || (e.key === "ArrowDown" && !wrapped)) j = (i + 1) % radios.length;
  else if (e.key === "ArrowLeft" || (e.key === "ArrowUp" && !wrapped)) j = (i - 1 + radios.length) % radios.length;
  else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const row = tops[tops.indexOf(top(me)) + (e.key === "ArrowDown" ? 1 : -1)];
    if (row === undefined) return;
    const x = left(me);
    const near = radios.filter((r) => top(r) === row).reduce((a, b) => (Math.abs(left(b) - x) < Math.abs(left(a) - x) ? b : a));
    j = radios.indexOf(near);
  } else if (e.key === "Home") j = 0;
  else if (e.key === "End") j = radios.length - 1;
  else if (e.currentTarget.hasAttribute("data-letters") && /^[a-z]$/i.test(e.key)) {
    const starts = (r: HTMLElement) => (r.getAttribute("aria-label") ?? "").toLowerCase().startsWith(e.key.toLowerCase());
    j = radios.findIndex((r, n) => n > i && starts(r));
    if (j < 0) j = radios.findIndex(starts);
  }
  if (j < 0) return;
  e.preventDefault();
  radios[j].click();
  radios[j].focus();
  // A group that recenters on its choice re-renders; focus follows the checked radio.
  requestAnimationFrame(() => group.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus());
}
