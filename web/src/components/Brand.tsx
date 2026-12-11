import logoUrl from "../assets/logo.svg";

export function Logo({ size = 14 }: { size?: number }) {
  return (
    <img
      src={logoUrl}
      width={size}
      height={size}
      className="inline-block shrink-0"
      alt=""
      aria-hidden
    />
  );
}
