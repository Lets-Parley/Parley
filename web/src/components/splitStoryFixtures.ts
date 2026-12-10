import type { Envelope, Story } from "../lib/api";

const base = { notes: "", ref: "", position: 1, status: "pending" as const, votedUserIds: [] as string[], contentRevision: 1, splitRevision: 2, dependencyRevision: 0 };
const parent: Story = { ...base, id: "parent", title: "Rotate ingest credentials", ref: "PLAT-412", estimate: null, position: 0 };
const child = (id: string, title: string, over: Partial<Story> = {}): Story => ({ ...base, id, title, parentId: "parent", estimate: null, planningRole: "planning", ...over });

/** The split the design mock draws (design/tabletop/split.html), for stories only. */
export function splitEnv(phase: "draft" | "plan" | "rest" | "many", currentStoryId: string | null = null): Envelope {
  const drafting = phase === "draft";
  const role = drafting ? ("proposed" as const) : ("planning" as const);
  const children = [
    child("a", "Rotate credentials in staging", { planningRole: role, estimate: drafting ? null : "5", estimateProvenance: "poker", notes: drafting ? "Staging vault only. Production keeps the old key until cutover." : "" }),
    child("b", "Cut production over after the vault policy lands", { planningRole: role, estimate: phase === "rest" ? "8" : null, estimateProvenance: "poker" }),
    child("c", "Backfill the audit trail", { planningRole: role, estimate: drafting ? null : "8", estimateProvenance: "poker", estimateNeedsReview: phase === "plan" }),
    ...(drafting ? [] : [child("d", "Add a rollback runbook", { estimate: phase === "rest" ? "2" : null, estimateProvenance: "facilitator-set" })]),
    ...(phase === "many" ? [child("e", "Retire the old key", {}), child("f", "Tell the on-call rotation", {})] : []),
    ...(phase === "plan" ? [child("x", "Draft the rollout note", { removedAt: "2026-12-08T16:00:00Z" })] : []),
  ];
  return {
    id: "split-story",
    kind: "poker",
    version: 1,
    endedAt: null,
    revealed: false,
    facilitatorId: "carrie",
    state: {
      stories: [{ ...parent, planningRole: drafting ? undefined : "context", coverage: drafting ? undefined : "full" }, ...children],
      dependencies: [
        { id: "a->b", parentId: "parent", blockerId: "a", dependentId: "b", reviewState: "planning", retiredAt: null },
        ...(drafting ? [] : [{ id: "b->d", parentId: "parent", blockerId: "b", dependentId: "d", reviewState: "planning", retiredAt: null }]),
      ],
      currentStoryId,
      roundVersion: 1,
      deck: { name: "fibonacci", values: ["1", "2", "3", "5", "8", "13", "21"], ordinal: false },
      autoReveal: false,
      openVoting: false,
    },
  } as unknown as Envelope;
}
