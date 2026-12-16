import { colors, PIXEL, VINYL } from "./RetroRoomArt";

function pixels(rows: string[], symbol: string) {
  const left = Math.floor((14 - Math.max(...rows.map(row => row.length))) / 2);
  const top = Math.floor((14 - rows.length) / 2);
  return rows.flatMap((row, y) => [...row].map((cell, x) =>
    cell === symbol ? `M${left + x} ${top + y}h1v1h-1z` : "",
  )).join("");
}

export function Sticker({ kind }: { kind: string }) {
  const id = kind.replace(/^p-/, "");
  const color = colors.get(id);
  if (!color) return <>?</>;
  const paper = "var(--tt-card-face)";
  const ink = "var(--tt-card-ink)";
  if (kind !== id) {
    const rows = PIXEL[id].split("/");
    return <svg aria-hidden viewBox="0 0 14 14" shapeRendering="crispEdges">
      <path d={pixels(rows, "#")} fill={color} />
      <path d={pixels(rows, "o")} fill={ink} />
      <path d={pixels(rows, "+")} fill={paper} />
    </svg>;
  }
  const [outline, ...details] = VINYL[id];
  return <svg aria-hidden viewBox="0 0 40 40" strokeLinejoin="round" strokeLinecap="round">
    <path d={outline} stroke={paper} strokeWidth="6" />
    <path d={outline} fill={color} stroke={ink} strokeWidth="1.5" />
    {details.map((type, i) => i % 2 ? null :
      <path key={i} d={details[i + 1]} strokeWidth="2"
        stroke={type === "s" ? ink : type === "p" ? paper : "none"}
        fill={type === "f" ? ink : type === "q" ? paper : "none"} />)}
  </svg>;
}
