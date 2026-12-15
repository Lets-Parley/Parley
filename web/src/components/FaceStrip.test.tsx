import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { presets } from "../lib/face";
import { FaceStrip } from "./FacePicker";

function Strip() {
  const [v, setV] = useState(presets[5].id);
  return <FaceStrip name="Levi" value={v} onChange={setV} />;
}

afterEach(() => document.querySelector("style[data-test]")?.remove());

it("keeps Home and End on the visible faces when the edges are hidden", async () => {
  // The 390 rule: edge faces are display:none.
  document.head.insertAdjacentHTML("beforeend", '<style data-test="">[data-edge]{display:none}</style>');
  render(<Strip />);
  const checked = () => document.querySelector<HTMLElement>('[data-strip] [aria-checked="true"]')!;
  checked().focus();
  await userEvent.keyboard("{Home}");
  // presets[5] sits at JOIN_FACES[6]; the first visible face is one to its left.
  expect(checked().getAttribute("aria-label")).toBe("Face 5 of 30: short curls, thin frames");
  await waitFor(() => expect(document.activeElement).toBe(checked()));
  await userEvent.keyboard("{End}");
  expect(checked().getAttribute("aria-label")).toBe("Face 6 of 30: straight, no glasses");
  await waitFor(() => expect(document.activeElement).toBe(checked()));
  expect(getComputedStyle(document.activeElement!).display).not.toBe("none");
});
