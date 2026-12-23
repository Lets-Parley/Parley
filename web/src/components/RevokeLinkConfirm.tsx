import { ConfirmDialog, Impact } from "./ConfirmDialog";

/**
 * The one guest-link revoke confirm, shared by the room's link panel and the
 * space settings: the same act asks the same question in both places.
 * `label` names the link, as in "the Sprint 34 planning guest link".
 */
export function RevokeLinkConfirm({
  label,
  redemptions,
  onConfirm,
  onCancel,
}: {
  label: string;
  redemptions: number;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <ConfirmDialog title={`Revoke ${label}?`} action="Revoke link" onConfirm={onConfirm} onCancel={onCancel}>
      <Impact
        rows={[{
          icon: "key",
          tone: "warn",
          text: redemptions
            // The server ends every session the link seated; the count is lifetime use.
            ? `It stops working now, and anyone using it right now is removed from the room. It has been used ${redemptions} ${redemptions === 1 ? "time" : "times"}.`
            : "It stops working now. Nobody has used it yet.",
        }]}
      />
    </ConfirmDialog>
  );
}
