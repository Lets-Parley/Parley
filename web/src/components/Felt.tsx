import type { HTMLAttributes } from "react";

/** The table surface: the one saturated ground. Styled only under the Tabletop scope. */
export function Felt({
  variant = "table",
  ...rest
}: HTMLAttributes<HTMLDivElement> & { variant?: "table" | "slim" | "flat" }) {
  return <div data-felt={variant} {...rest} />;
}
