export function SettingsPanelHeading({
  title,
  description,
  danger = false,
}: {
  title: string;
  description: string;
  danger?: boolean;
}) {
  return (
    <>
      <h2 className={`text-base font-bold ${danger ? "text-(color:--tt-stop)" : "text-(color:--tt-ink)"}`}>{title}</h2>
      <p className="mt-1 text-[13px] text-(color:--tt-ink-soft) text-pretty">{description}</p>
    </>
  );
}
