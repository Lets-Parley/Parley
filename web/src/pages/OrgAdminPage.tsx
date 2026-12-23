import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, errorText } from "../lib/api";
import { adminApi, adminPath, orgPath } from "../lib/paths";
import { orgInviteLink } from "../lib/invite";
import { useCopy, useDocumentTitle, useToast } from "../lib/ui";
import { dayWhen, seenWhen } from "../lib/seenWhen";
import { actionText, familyOf, type Family } from "../lib/auditActions";
import { AdminFrame } from "../components/AdminFrame";
import { TtIcon } from "../components/TtIcon";
import { TOUCH_HIT } from "../lib/breakpoints";
import { AdminTabs } from "../components/AdminTabs";
import { buttonPrimary, buttonQuiet, inputClass, labelClass, Modal } from "../components/Modal";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { useAuthMode, useMe } from "../components/NameGate";
import { NotFoundPage } from "./NotFoundPage";

// Exactly the CustodySpace and member fields the custody API answers with.
// Custody is management without access: nothing here is space-scoped, and a
// row never links into its space (AGENTS.md gotcha 26).
type CustodySpace = {
  id: string;
  slug: string;
  name: string;
  ownerIds: string[];
  visibility: "org" | "private";
  memberCount: number;
  archivedAt: string | null;
  /** A passcode is set; the passcode itself never reaches the browser. */
  protected: boolean;
};
type OrgMember = {
  userId: string;
  name: string;
  role: "admin" | "member";
  revokedAt: string | null;
  /** Spaces in this org they belong to, and when they were last in one. */
  spaceCount: number;
  lastSeenAt: string | null;
};

type AuditEntry = {
  id: string;
  createdAt: string;
  actorName: string | null;
  action: string;
  spaceSlug: string;
  detail: string;
};

// The server's default page size; a shorter page is the end of the log.
const auditPage = 50;

const quiet = `${TOUCH_HIT} ${buttonQuiet}`;
const field44 = `${TOUCH_HIT} ${inputClass}`;
/* Panel field labels: plain sans, as in the prototype, never mono capitals. */
const fieldLabel = "mb-2 mt-4 block text-[13px] font-semibold";
/** A table's sideways-scroll box, reachable by keyboard and named by its caption. */
function Scroll({ id, children }: { id: string; children: ReactNode }) {
  // A tab stop only while it actually scrolls: the phone cards never do.
  const ref = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(() => setScrolls(el.scrollWidth > el.clientWidth));
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild); // rows loaded later widen the table, not the box
    return () => ro.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className="overflow-x-auto"
      {...(scrolls ? { tabIndex: 0, role: "region", "aria-labelledby": id } : {})}
    >
      {children}
    </div>
  );
}
type Sort<K extends string> = { key: K; dir: 1 | -1 };

/** One sort per table: rows in, rows out, by the key's value; ties keep their order. */
function sortRows<T, K extends string>(rows: T[], sort: Sort<K>, by: Record<K, (r: T) => string | number>): T[] {
  const k = by[sort.key];
  return rows
    .map((r, i) => [r, i] as const)
    .sort(([a, i], [b, j]) => {
      const x = k(a);
      const y = k(b);
      const d = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
      return d * sort.dir || i - j;
    })
    .map(([r]) => r);
}

/** A sortable column header. A new column starts at `first`; the same one flips. */
function SortHead<K extends string>({
  k,
  label,
  sort,
  onSort,
  first = 1,
  className,
}: {
  k: K;
  label: string;
  sort: Sort<K>;
  onSort: (s: Sort<K>) => void;
  first?: 1 | -1;
  className?: string;
}) {
  const on = sort.key === k;
  return (
    <th scope="col" aria-sort={on ? (sort.dir === 1 ? "ascending" : "descending") : "none"} className={className}>
      <button type="button" onClick={() => onSort({ key: k, dir: on ? (sort.dir === 1 ? -1 : 1) : first })}>
        {label}
        <TtIcon name="sort" size={16} />
      </button>
    </th>
  );
}

/** One toolbar per tab: search first, then inline filters, then actions. */
function Toolbar({ children }: { children: ReactNode }) {
  return <div className="tt-toolbar">{children}</div>;
}

function Search({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="tt-search">
      <TtIcon name="search" size={16} />
      <input className={`tt-input ${TOUCH_HIT}`} type="search" placeholder={label} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function Pick<V extends string>({
  label,
  value,
  onChange,
  options,
  disabled,
}: {
  label: string;
  value: V;
  onChange: (v: V) => void;
  options: [V, string][];
  disabled?: boolean;
}) {
  return (
    <label className="tt-field">
      {label}
      <select className={`tt-select ${TOUCH_HIT}`} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as V)}>
        {options.map(([v, t]) => (
          <option key={v} value={v}>{t}</option>
        ))}
      </select>
    </label>
  );
}

/** The empty state: a card, a heading, one line, and the way back to rows. */
function EmptyCard({ title, line, onClear }: { title: string; line: string; onClear?: () => void }) {
  return (
    <div className="tt-card" data-empty="">
      <div className="tt-empty">
        <h2>{title}</h2>
        <p>{line}</p>
        {onClear && (
          <button type="button" className={`${quiet} inline-flex items-center gap-1.5`} onClick={onClear}>
            <TtIcon name="x" size={16} />
            Clear filters
          </button>
        )}
      </div>
    </div>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// "Mar 4, 2026", never 3/4/2026: which is the month depends on who is reading.
/** Listed or unlisted, and protected, as separate badges, as in the prototype. */
function AccessBadges({ s }: { s: CustodySpace }) {
  return (
    <>
      {s.archivedAt && <span className="tt-badge">Archived</span>}
      <span className="tt-badge tt-badge-outline">
        <TtIcon name={s.visibility === "org" ? "eye" : "eye-off"} size={16} />
        {s.visibility === "org" ? "Listed" : "Unlisted"}
      </span>
      {s.protected && (
        <span className="tt-badge tt-badge-outline">
          <TtIcon name="lock" size={16} />
          Join code
        </span>
      )}
    </>
  );
}

/** A member record's detail is "<user id>" or "<user id> to <role>"; the id is shown as the person. */
function memberDetail(detail: string, names: Map<string, string>) {
  const [id, ...rest] = detail.split(" ");
  return [names.get(id) ?? "Unknown or removed account", ...rest].join(" ");
}
// A 4xx will answer the same again; a 5xx or a dropped connection gets one more try.
const retry = (n: number, e: unknown) => n < 1 && !(e instanceof ApiError && e.status < 500);

/** The org admin hub: custody tables for spaces and members. */
export function OrgAdminPage() {
  const { org = "", tab } = useParams();
  const known = tab === "spaces" || tab === "members" || tab === "audit";
  useDocumentTitle(`Org admin - ${org} - Parley`);
  const spaces = useQuery({
    queryKey: ["admin", org, "spaces"],
    queryFn: () => api<CustodySpace[]>("GET", `${adminApi(org)}/spaces`),
    retry,
    enabled: known && tab === "spaces",
  });
  // Spaces need it too, to name their owners.
  const members = useQuery({
    queryKey: ["admin", org, "members"],
    queryFn: () => api<OrgMember[]>("GET", `${adminApi(org)}/members`),
    retry,
    enabled: known,
  });
  const audit = useInfiniteQuery({
    queryKey: ["admin", org, "audit"],
    queryFn: ({ pageParam }) =>
      api<AuditEntry[]>(
        "GET",
        `${adminApi(org)}/audit${
          pageParam ? `?before=${encodeURIComponent(pageParam.createdAt)}&beforeId=${pageParam.id}` : ""
        }`,
      ),
    initialPageParam: null as AuditEntry | null,
    getNextPageParam: (last) => (last.length < auditPage ? undefined : last[last.length - 1]),
    retry,
    enabled: tab === "audit",
  });
  // The bare hub opens on Spaces at its own URL, so its tab reads as current.
  if (tab === undefined) return <Navigate to={adminPath(org, "spaces")} replace />;
  if (!known) return <NotFoundPage />;

  const active = tab === "spaces" ? spaces : tab === "audit" ? audit : members;
  const error = active.error ?? members.error;
  // A foreign or unknown org answers 404, a non-admin 403; both read the same.
  const refused = error instanceof ApiError && (error.status === 403 || error.status === 404);
  const tryAgain = () => {
    if (active.error) void active.refetch();
    if (members.error) void members.refetch();
  };

  return (
    <AdminFrame
      org={org}
      current="admin"
      crumbs={[
        { label: "Spaces", to: orgPath(org) },
        { label: "Admin", to: adminPath(org, "spaces") },
        { label: tab === "spaces" ? "Spaces" : tab === "audit" ? "Audit log" : "Members" },
      ]}
    >
      <div data-admin-head="">
        <h1>Admin</h1>
      </div>
      {refused ? (
        <p role="status" className="tt-note">
          <span>
            You are not an administrator of {org}, so this page is not available to you. Ask an administrator of {org}, or{" "}
            <Link to={orgPath(org)} className="tt-link">go back to {org}</Link>.
          </span>
        </p>
      ) : (
        <>
          <AdminTabs org={org} />
          {!!error && !!active.data && !!members.data && tab !== "audit" && (
            <div role="alert" className="tt-alert flex flex-wrap items-center gap-2">
              <span>{errorText(error)}</span>
              <button type="button" className={quiet} disabled={active.isFetching || members.isFetching} onClick={tryAgain}>Try again</button>
            </div>
          )}
          {error && (!active.data || (members.error && !members.data)) ? (
            <div role="alert" className="tt-alert flex flex-wrap items-center gap-2">
              {errorText(error)}{" "}
              <button type="button" className={quiet} onClick={tryAgain}>
                Try again
              </button>
            </div>
          ) : active.isLoading || members.isLoading ? (
            <p role="status" className="tt-sub">Loading…</p>
          ) : tab === "spaces" ? (
            <SpacesTable org={org} spaces={spaces.data ?? []} members={members.data ?? []} />
          ) : tab === "audit" ? (
            <AuditTable
              org={org}
              members={members.data ?? []}
              entries={audit.data?.pages.flat() ?? []}
              more={audit.hasNextPage}
              loading={audit.isFetchingNextPage}
              error={audit.error}
              onMore={() => void audit.fetchNextPage()}
            />
          ) : (
            <MembersTable org={org} members={members.data ?? []} />
          )}
        </>
      )}
    </AdminFrame>
  );
}

function SpacesTable({ org, spaces, members }: { org: string; spaces: CustodySpace[]; members: OrgMember[] }) {
  const [query, setQuery] = useState("");
  // A stranded revoke sends the admin here with the space to open.
  const want = (useLocation().state as { open?: string } | null)?.open;
  const [openId, setOpenId] = useState<string | null>(() => spaces.find((s) => s.slug === want)?.id ?? null);
  // By id, so the panel follows the refetched row after a rename.
  const opened = spaces.find((s) => s.id === openId);
  const [show, setShow] = useState<"active" | "archived">("active");
  const [sort, setSort] = useState<Sort<"name" | "members">>({ key: "name", dir: 1 });
  const names = new Map(members.map((m) => [m.userId, m.name]));
  const archived = spaces.filter((s) => s.archivedAt !== null).length;
  const q = query.trim().toLowerCase();
  const shown = spaces.filter((s) => (show === "archived") === (s.archivedAt !== null));
  const rows = sortRows(
    shown.filter((s) => !q || s.name.toLowerCase().includes(q)),
    sort,
    { name: (s) => s.name.toLowerCase(), members: (s) => s.memberCount },
  );
  const filtered = !!q;
  return (
    <>
      <Toolbar>
        <Search label="Find a space" value={query} onChange={setQuery} />
        <Pick
          label="Show"
          value={show}
          onChange={setShow}
          options={[
            ["active", `Active (${spaces.length - archived})`],
            ["archived", `Archived (${archived})`],
          ]}
        />
      </Toolbar>
      {rows.length === 0 ? (
        filtered ? (
          <EmptyCard title="No spaces match" line={`Nothing in ${show === "archived" ? "Archived" : "Active"} is named like “${query.trim()}”.`} onClear={() => setQuery("")} />
        ) : spaces.length === 0 ? (
          <EmptyCard title="This org has no spaces yet" line="A space appears here once somebody in the org starts one." />
        ) : (
          <EmptyCard
            title={show === "archived" ? "Nothing is archived" : "Every space is archived"}
            line={show === "archived" ? "Archived spaces land here, and can be unarchived." : "Switch Show to Archived to see them."}
          />
        )
      ) : (
        <div className="tt-card tt-tcard">
          <Scroll id="spaces-caption">
            <table className="tt-table">
              <caption id="spaces-caption" className="sr-only">Spaces in this org</caption>
              <thead>
                <tr>
                  <SortHead k="name" label="Space" sort={sort} onSort={setSort} />
                  <th scope="col" className="tt-fix tt-hide-sm">Slug</th>
                  <th scope="col" className="tt-fix tt-hide-sm">Access</th>
                  <SortHead k="members" label="Members" sort={sort} onSort={setSort} first={-1} className="tt-fix tt-num" />
                  <th scope="col" className="tt-fix-lg tt-hide-sm">Owners</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id} aria-current={s.id === openId || undefined}>
                    <td>
                      <div className="tt-who">
                        <div>
                          <button type="button" data-row-open className={`tt-nm ${TOUCH_HIT}`} onClick={() => setOpenId(s.id)}>
                            <span className="sr-only">Manage</span> <span>{s.name}</span>
                          </button>
                          {/* On a phone the Access column folds into this line. */}
                          <div data-subline="" className="tt-badges tt-only-sm">
                            <AccessBadges s={s} />
                          </div>
                        </div>
                      </div>
                    </td>
                    <td data-label="Slug" className="tt-hide-sm tt-mono">{s.slug}</td>
                    <td data-label="Access" className="tt-hide-sm">
                      <div className="tt-badges">
                        <AccessBadges s={s} />
                      </div>
                    </td>
                    <td data-label="Members" className="tt-num">{s.memberCount}</td>
                    <td data-label="Owners" className="tt-hide-sm">
                      {s.ownerIds.length ? s.ownerIds.map((id) => names.get(id) ?? "Unknown").join(", ") : "None"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
          <div className="tt-foot-row">
            {rows.length === shown.length ? plural(rows.length, "space") : `${rows.length} of ${plural(shown.length, "space")}`}
          </div>
        </div>
      )}
      {opened && <SpacePanel org={org} space={opened} members={members} onClose={() => setOpenId(null)} />}
    </>
  );
}

const retentionChoices: [string, string][] = [
  ["forever", "Forever"],
  ["365", "1 year"],
  ["90", "90 days"],
  ["30", "30 days"],
];

/** "Keep records for": shortening deletes history, so it waits on a confirm. */
function RetentionSetting({ org }: { org: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const url = `${adminApi(org)}/audit/settings`;
  const key = ["admin", org, "audit", "settings"];
  const saved = useQuery({ queryKey: key, queryFn: () => api<{ retentionDays: number | null }>("GET", url) });
  const save = useMutation({
    mutationFn: (days: number | null) => api("PATCH", url, { retentionDays: days }),
    onSuccess: (_, days) => {
      setPending(undefined);
      toast(days === null ? "Keeping records forever" : `Keeping records for ${days} days`);
      void qc.invalidateQueries({ queryKey: ["admin", org, "audit"] });
    },
  });
  const [pending, setPending] = useState<number | undefined>();
  const current = saved.data?.retentionDays ?? null;
  const choose = (v: string) => {
    const days = v === "forever" ? null : Number(v);
    if (days !== null && (current === null || days < current)) setPending(days);
    else save.mutate(days);
  };
  return (
    <section aria-labelledby="retention" className="tt-card tt-pad mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0 max-w-prose">
        <h2 id="retention" className="tt-h2">Retention</h2>
        <p className="mt-1 text-[13px] text-(color:--tt-ink-soft) text-pretty">
          How long this log keeps its records. Shortening it deletes every older record, and asks first.
        </p>
      </div>
      <Pick
        label="Keep records for"
        value={current === null ? "forever" : String(current)}
        disabled={!saved.data || save.isPending}
        onChange={choose}
        options={retentionChoices}
      />
      {pending !== undefined && (
        <ConfirmDialog
          title="Delete older records?"
          action="Delete older records"
          onCancel={() => setPending(undefined)}
          onConfirm={() => save.mutate(pending)}
          blocked={save.isPending}
        >
          Records older than {pending} days will be deleted and cannot be recovered.
        </ConfirmDialog>
      )}
      {(saved.error || save.error) && (
        <p role="alert" className="tt-alert w-full">{errorText(saved.error ?? save.error)}</p>
      )}
    </section>
  );
}

type InviteLink = { createdAt: string; createdBy: string | null };

/** The org's saved invite link: that there is one, and since when. Never the link. */
function useInviteLink(org: string) {
  return useQuery({
    queryKey: ["admin", org, "invites", "link"],
    queryFn: () => api<{ link: InviteLink | null }>("GET", `${adminApi(org)}/invites/link`),
  });
}

/**
 * The org's one invite link. The server keeps only a hash, so the link itself
 * is readable once, here, right after it is made: it lives in this component's
 * state and never in the query cache.
 */
function OrgInviteLink({ org, enrolls }: { org: string; enrolls: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const copy = useCopy();
  const me = useMe().data;
  const open = useAuthMode().data?.mode === "open";
  const url = `${adminApi(org)}/invites/link`;
  const key = ["admin", org, "invites", "link"];
  const saved = useInviteLink(org);
  const [minted, setMinted] = useState<{ token: string; createdAt: string } | null>(null);
  const [confirm, setConfirm] = useState<"" | "replace" | "revoke">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fieldId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const makeButton = useRef<HTMLButtonElement>(null);
  const revoked = useRef(false);
  const link = saved.data?.link;
  // Another admin may have replaced the link since; then this one is dead.
  const fresh = minted && link?.createdAt === minted.createdAt ? orgInviteLink(minted.token) : "";
  const works = enrolls && !open;
  const paused = !!link && !works;

  // The button that revoked the link goes with it, so focus moves on.
  useEffect(() => {
    if (link || !revoked.current) return;
    revoked.current = false;
    (makeButton.current ?? heading.current)?.focus();
  }, [link]);

  // The buttons stay focusable while a write runs, so a failed one leaves
  // focus on the button that asked for it.
  async function act(write: () => Promise<void>) {
    setConfirm("");
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await write();
      void qc.invalidateQueries({ queryKey: ["admin", org, "audit"] });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const make = () =>
    act(async () => {
      const made = await api<{ token: string; createdAt: string }>("POST", url);
      setMinted(made);
      qc.setQueryData(key, { link: { createdAt: made.createdAt, createdBy: me?.name ?? null } });
      if (link) toast("Org invite link replaced. Copy the new one.");
    });
  const revoke = () =>
    act(async () => {
      await api("DELETE", url);
      setMinted(null);
      revoked.current = true;
      qc.setQueryData(key, { link: null });
      toast("Org invite link revoked");
    });

  const made = link && `Made ${seenWhen(link.createdAt).replace(/^[TY]/, (c) => c.toLowerCase())}${link.createdBy ? ` by ${link.createdBy}` : ""}.`;
  const about = "One link that adds people to this org without putting them in a space.";
  const turnOn = "set “Invite links add people to” to “Their space and this org”";
  let text = "";
  if (open) text = "This server has no sign-in, so nobody can join an org by link.";
  else if (saved.isPending) text = "Checking for a link…";
  else if (paused) text = `This link is paused and adds nobody. To turn it back on, ${turnOn}. Revoke it to end it for good. ${made}`;
  else if (link) text = `${made} Anyone signed in who opens it can join this org as a member. It has no expiry: it works until you replace or revoke it.${fresh ? "" : " It was shown once, when it was made. To share it again, replace it."}`;
  else if (saved.data) text = works ? `${about} Anyone signed in who opens it can join as a member, until you replace or revoke it. You see the link once, when you make it.` : `${about} To make one, first ${turnOn}.`;
  return (
    <div data-org-invite="" className="mt-2 w-full border-t border-(--tt-line) pt-3">
      <div className="flex items-center gap-2">
        <h3 ref={heading} tabIndex={-1} className="focus-target text-sm font-semibold outline-none">Org invite link</h3>
        {paused && <span className="tt-badge">Paused</span>}
      </div>
      {text && <p role={saved.isPending ? "status" : undefined} className="mt-1 max-w-prose text-[13px] text-(color:--tt-ink-soft) text-pretty">{text}</p>}
      {fresh && works && (
        <div className="mt-3">
          <label htmlFor={fieldId} className={labelClass + " mt-0"}>New org invite link</label>
          <div className="flex flex-wrap items-center gap-2">
            <input key={fresh} id={fieldId} className={`${field44} min-w-0 flex-1`} readOnly value={fresh} onFocus={(e) => e.currentTarget.select()} autoFocus aria-describedby={`${fieldId}-hint`} />
            <button type="button" data-lead="" className={`${TOUCH_HIT} ${buttonPrimary}`} onClick={() => void copy(fresh, "Org invite link copied", setError).then((ok) => ok && setError(""))}>
              Copy link
            </button>
          </div>
          <p id={`${fieldId}-hint`} className="mt-1 text-[13px] text-(color:--tt-ink-soft)">Copy it now. You won't see it again after you leave this page or switch Admin tabs.</p>
        </div>
      )}
      {saved.data && !open && (link || works) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {works && !link && (
            <button ref={makeButton} type="button" className={`${TOUCH_HIT} ${buttonPrimary}`} aria-disabled={busy} onClick={() => void make()}>Make an org invite link</button>
          )}
          {works && link && (
            <button type="button" className={quiet} aria-disabled={busy} onClick={() => !busy && setConfirm("replace")}>Replace link…</button>
          )}
          {link && (
            <button type="button" className={quiet} aria-disabled={busy} onClick={() => !busy && setConfirm("revoke")}>Revoke link…</button>
          )}
        </div>
      )}
      {(saved.error || error) && (
        <p role="alert" className="tt-alert mt-3">{error || errorText(saved.error)}</p>
      )}
      {saved.error && (
        <button type="button" className={`${quiet} mt-3`} aria-disabled={saved.isFetching} onClick={() => {
          // This button goes as soon as the new load starts, so focus moves first.
          heading.current?.focus();
          void saved.refetch();
        }}>Try again</button>
      )}
      {confirm && (
        <ConfirmDialog
          title={confirm === "replace" ? "Replace the org invite link?" : "Revoke the org invite link?"}
          action={confirm === "replace" ? "Replace link" : "Revoke link"}
          onConfirm={() => void (confirm === "replace" ? make() : revoke())}
          onCancel={() => setConfirm("")}
        >
          {paused
            ? "Once revoked, this link can't be turned back on."
            : confirm === "replace"
              ? "Every copy already sent stops working right away. You get a new link to send instead."
              : "Every copy already sent stops working right away. Nobody can join this org by its link until you make a new one."}{" "}
          People who already joined stay.
        </ConfirmDialog>
      )}
    </div>
  );
}

/**
 * Whether a space or room invite also adds its holder to this org. A
 * self-service org always does (it has no sign-in group to join by), so the
 * control shows that and stays put; a claimed org or the default org starts
 * off and an admin turns it on here. The org's own link depends on the same
 * switch, so it sits under it.
 */
function InviteSetting({ org }: { org: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const url = `${adminApi(org)}/invites/settings`;
  const key = ["admin", org, "invites", "settings"];
  const saved = useQuery({ queryKey: key, queryFn: () => api<{ invitesEnroll: boolean; selfService: boolean }>("GET", url) });
  const save = useMutation({
    mutationFn: (on: boolean) => api("PATCH", url, { invitesEnroll: on }),
    onSuccess: (_, on) => {
      toast(on ? "Invites now add people to this org" : "Invites now add people to their space only");
      void qc.invalidateQueries({ queryKey: key });
    },
  });
  const selfService = !!saved.data?.selfService;
  // Org policy, not a filter: a card of its own, shaped like Retention.
  return (
    <section aria-labelledby="invites" data-invite-policy className="tt-card tt-pad mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0 max-w-prose">
        <h2 id="invites" className="tt-h2">Invites</h2>
        <p data-invite-setting className="mt-1 text-[13px] text-(color:--tt-ink-soft) text-pretty">
          {selfService
            ? "Invite links always add people to this org. This can't be changed: nobody's sign-in puts them here, so an invite is how people join."
            : "With “Their space and this org”, anyone signed in who has a space's join code or invite link becomes a member of this org. The org invite link needs this too."}
        </p>
      </div>
      {!selfService && (
        <Pick
          label="Invite links add people to"
          value={saved.data?.invitesEnroll ? "org" : "space"}
          disabled={!saved.data || save.isPending}
          onChange={(v) => save.mutate(v === "org")}
          options={[["space", "Their space only"], ["org", "Their space and this org"]]}
        />
      )}
      {(saved.error || save.error) && (
        <p role="alert" className="tt-alert w-full">{errorText(saved.error ?? save.error)}</p>
      )}
      {saved.data && <OrgInviteLink key={org} org={org} enrolls={selfService || saved.data.invitesEnroll} />}
    </section>
  );
}

// The family filter is client-side over the pages loaded so far;
// move it to a server param if a busy log makes "Load older" tedious.
function AuditTable({
  org,
  members,
  entries,
  more,
  loading,
  onMore,
  error,
}: {
  org: string;
  members: OrgMember[];
  entries: AuditEntry[];
  more: boolean;
  loading: boolean;
  onMore: () => void;
  error: unknown;
}) {
  const [family, setFamily] = useState<Family>("all");
  // Kept across filter changes and newly loaded pages: the filter narrows, the sort orders.
  const [sort, setSort] = useState<Sort<"when" | "who" | "action">>({ key: "when", dir: -1 });
  const names = new Map(members.map((m) => [m.userId, m.name]));
  const rows = sortRows(family === "all" ? entries : entries.filter((e) => familyOf(e.action) === family), sort, {
    when: (e) => Date.parse(e.createdAt),
    who: (e) => (e.actorName ?? "").toLowerCase(),
    action: (e) => actionText[e.action] ?? e.action,
  });
  return (
    <>
      <RetentionSetting org={org} />
      <Toolbar>
        <Pick
          label="Show"
          value={family}
          onChange={setFamily}
          options={[
            ["all", "Everything"],
            ["spaces", "Spaces"],
            ["members", "Members"],
            ["plugins", "Plugins"],
          ]}
        />
      </Toolbar>
      {rows.length === 0 ? (
        <EmptyCard
          title={entries.length === 0 ? "Nothing recorded yet" : "No records match"}
          line={
            entries.length === 0
              ? "Changes to spaces, members and plugins are recorded here."
              : more
                ? "No matches in the records loaded so far"
                : "No records match."
          }
          onClear={family === "all" ? undefined : () => setFamily("all")}
        />
      ) : (
        <div className="tt-card tt-tcard">
          <Scroll id="audit-caption">
            <table className="tt-table">
              <caption id="audit-caption" className="sr-only">Audit log for this org</caption>
              <thead>
                <tr>
                  <SortHead k="when" label="When" sort={sort} onSort={setSort} first={-1} />
                  <SortHead k="who" label="Who" sort={sort} onSort={setSort} />
                  <SortHead k="action" label="Action" sort={sort} onSort={setSort} />
                  <th scope="col" className="tt-hide-sm">Space</th>
                  <th scope="col" className="tt-hide-sm">Detail</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id}>
                    <td className="whitespace-nowrap tabular-nums">
                      {new Date(e.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                    </td>
                    <td data-label="Who">{e.actorName ?? <span className="tt-sub">Unknown or removed account</span>}</td>
                    <td data-label="Action">
                      {actionText[e.action] ?? e.action}
                      {actionText[e.action] && <span className="sr-only"> (code: {e.action})</span>}
                    </td>
                    <td data-label="Space" className="tt-hide-sm tt-mono">{e.spaceSlug}</td>
                    <td data-label="Detail" className="tt-hide-sm">
                      {familyOf(e.action) === "members" && e.action !== "member.enroll" ? memberDetail(e.detail, names) : e.detail}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
          <div className="tt-foot-row">
            <span>{plural(rows.length, "record")}{more ? " loaded" : ""}</span>
            {more && (
              <button type="button" className={`${quiet} ml-auto`} disabled={loading} onClick={onMore}>
                {loading ? "Loading older…" : error ? "Retry older records" : "Load older"}
              </button>
            )}
          </div>
        </div>
      )}
      {rows.length === 0 && more && (
        <button type="button" className={`${quiet} self-start`} disabled={loading} onClick={onMore}>
          {loading ? "Loading older…" : error ? "Retry older records" : "Load older"}
        </button>
      )}
      {!!error && <p role="alert" className="tt-alert">{errorText(error)}</p>}
    </>
  );
}

function MembersTable({ org, members }: { org: string; members: OrgMember[] }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [role, setRole] = useState<"" | "admin" | "member">("");
  const [status, setStatus] = useState<"all" | "active" | "revoked">("all");
  const [sort, setSort] = useState<Sort<"name" | "role" | "status" | "spaces" | "seen">>({ key: "name", dir: 1 });
  const me = useMe().data;
  const opened = members.find((m) => m.userId === openId);
  const q = query.trim().toLowerCase();
  const filtered = !!q || role !== "" || status !== "all";
  // Active sorts before every revoked member; revoked ones by when they were revoked.
  const rows = sortRows(
    members.filter(
      (m) =>
        (!q || m.name.toLowerCase().includes(q)) &&
        (!role || m.role === role) &&
        (status === "all" || (status === "revoked") === !!m.revokedAt),
    ),
    sort,
    {
      name: (m) => m.name.toLowerCase(),
      role: (m) => m.role,
      status: (m) => (m.revokedAt ? Date.parse(m.revokedAt) : 0),
      spaces: (m) => m.spaceCount,
      seen: (m) => (m.lastSeenAt ? Date.parse(m.lastSeenAt) : 0),
    },
  );
  const roleText = (m: OrgMember) => (m.role === "admin" ? "Admin" : "Member");
  const statusText = (m: OrgMember) => (m.revokedAt ? `Revoked ${dayWhen(m.revokedAt)}` : "Active");
  const seenText = (m: OrgMember) => (m.lastSeenAt ? seenWhen(m.lastSeenAt) : "Never");
  return (
    <>
      <InviteSetting org={org} />
      <Toolbar>
        <Search label="Find a member" value={query} onChange={setQuery} />
        <Pick label="Role" value={role} onChange={setRole} options={[["", "Everyone"], ["admin", "Admins"], ["member", "Members"]]} />
        <Pick label="Status" value={status} onChange={setStatus} options={[["all", "All"], ["active", "Active"], ["revoked", "Revoked"]]} />
      </Toolbar>
      {rows.length === 0 ? (
        <EmptyCard
          title="No members match"
          line="Clear the filters to see everyone in this org."
          onClear={() => {
            setQuery("");
            setRole("");
            setStatus("all");
          }}
        />
      ) : (
        <div className="tt-card tt-tcard">
          <Scroll id="members-caption">
            <table className="tt-table">
              <caption id="members-caption" className="sr-only">Members of this org</caption>
              <thead>
                <tr>
                  <SortHead k="name" label="Member" sort={sort} onSort={setSort} />
                  <SortHead k="role" label="Role" sort={sort} onSort={setSort} className="tt-fix tt-hide-sm" />
                  <SortHead k="spaces" label="Spaces" sort={sort} onSort={setSort} first={-1} className="tt-fix tt-num tt-hide-sm" />
                  <SortHead k="seen" label="Last seen" sort={sort} onSort={setSort} first={-1} className="tt-fix tt-hide-sm" />
                  <SortHead k="status" label="Status" sort={sort} onSort={setSort} className="tt-fix-lg tt-hide-sm" />
                  <th scope="col" className="tt-act">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={m.userId} aria-current={m.userId === openId || undefined}>
                    <td>
                      <div className="tt-who">
                        <div>
                          <button type="button" data-row-open className={`tt-nm ${TOUCH_HIT}`} onClick={() => setOpenId(m.userId)}>
                            <span className="sr-only">Manage</span> <span>{m.name}</span>
                          </button>
                          {m.userId === me?.id && <span className="tt-sub ml-2">(you)</span>}
                          <div data-subline="" className="tt-badges tt-only-sm">
                            <span className="tt-badge">{roleText(m)}</span>
                            <span className={m.revokedAt ? "tt-badge tt-badge-stop" : "tt-badge"}>{statusText(m)}</span>
                          </div>
                          <div className="tt-sub tt-only-sm">
                            {plural(m.spaceCount, "space")} · {m.lastSeenAt ? `Seen ${seenWhen(m.lastSeenAt)}` : "Never seen"}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td data-label="Role" className="tt-hide-sm">{roleText(m)}</td>
                    <td data-label="Spaces" className="tt-num tt-hide-sm">{m.spaceCount}</td>
                    <td data-label="Last seen" className="tt-hide-sm">{seenText(m)}</td>
                    <td data-label="Status" className="tt-hide-sm">{m.revokedAt ? <span className="tt-badge tt-badge-stop">{statusText(m)}</span> : statusText(m)}</td>
                    <td className="tt-act">
                      {/* Opens the same panel as the name: no action here that the panel lacks. */}
                      <button
                        type="button"
                        className="tt-btn tt-btn-ghost tt-btn-icon"
                        disabled={m.userId === me?.id}
                        aria-label={m.userId === me?.id ? "No actions on your own account" : `Actions for ${m.name}`}
                        onClick={() => setOpenId(m.userId)}
                      >
                        <TtIcon name="more" size={16} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
          <div className="tt-foot-row">{filtered ? `${rows.length} of ${plural(members.length, "member")}` : plural(rows.length, "member")}</div>
        </div>
      )}
      {opened && <MemberPanel org={org} member={opened} onClose={() => setOpenId(null)} />}
    </>
  );
}

/** Role, revoke and restore for one org member. The admin's own row offers none of them. */
function MemberPanel({ org, member, onClose }: { org: string; member: OrgMember; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const me = useMe().data;
  const [confirm, setConfirm] = useState<"" | "admin" | "revoke">("");
  // In the panel, not the page toast: a modal dialog makes the page behind it inert.
  const [said, setSaid] = useState("");
  // Null once it is known there is no link; undefined while it is not known.
  const inviteLink = useInviteLink(org).data?.link;
  const url = `${adminApi(org)}/members/${encodeURIComponent(member.userId)}`;
  const act = useMutation({
    mutationFn: ({ method, path = "", body }: { method: string; path?: string; body?: unknown; done: string }) =>
      api(method, url + path, body),
    // The confirm closes either way: a refusal reads in the panel behind it.
    onSettled: () => setConfirm(""),
    onSuccess: (_, v) => {
      setSaid(v.done);
      void qc.invalidateQueries({ queryKey: ["admin", org, "members"] });
      // A revoke can promote a replacement owner in any space it touched.
      void qc.invalidateQueries({ queryKey: ["admin", org, "spaces"] });
      void qc.invalidateQueries({ queryKey: ["admin", org, "audit"] });
      // Nor does the org invite link survive a revoke.
      void qc.invalidateQueries({ queryKey: ["admin", org, "invites"] });
    },
  });
  const busy = act.isPending;
  // Until we know who is signed in, every row is treated as their own.
  const self = !me || member.userId === me.id;
  const stranded =
    act.error instanceof ApiError && act.error.status === 409
      ? (act.error.body as { spaces?: string[] } | undefined)?.spaces
      : undefined;
  // Only to name the stranded spaces; the slug stands in until it arrives.
  const spaces = useQuery({
    queryKey: ["admin", org, "spaces"],
    queryFn: () => api<CustodySpace[]>("GET", `${adminApi(org)}/spaces`),
    enabled: !!stranded?.length,
  });
  const spaceName = (slug: string) => spaces.data?.find((s) => s.slug === slug)?.name ?? slug;
  const role = (r: OrgMember["role"]) => (r === "admin" ? "an admin" : "a member");
  return (
    <Modal title={member.name} onClose={onClose} anchor="side" width="24rem" passThrough>
      <p className="text-sm text-(color:--tt-ink-soft)">
        {member.role === "admin" ? "Admin" : "Member"} ·{" "}
        {member.revokedAt ? `Revoked ${dayWhen(member.revokedAt)}` : "Active"}
      </p>
      <p role="status" className="mt-2 text-sm font-bold">{said}</p>
      {act.error && (
        <div role="alert" className="tt-alert mt-3">
          {stranded?.length ? (
            <>
              <p>
                {member.name} is the only owner of {stranded.length === 1 ? "this space" : "these spaces"}, and nobody
                else in {stranded.length === 1 ? "it" : "them"} can take over:
              </p>
              <ul className="mt-2 font-normal">
                {stranded.map((slug) => (
                  <li key={slug} className="mt-1 flex flex-wrap items-center gap-2">
                    <span>{spaceName(slug)}</span>
                    <button
                      type="button"
                      className="tt-link"
                      aria-label={`Open ${spaceName(slug)} on the Spaces tab`}
                      onClick={() => void navigate(adminPath(org, "spaces"), { state: { open: slug } })}
                    >
                      Open on Spaces
                    </button>
                  </li>
                ))}
              </ul>
              <p className="mt-2 font-normal">
                Admins cannot add people to a space, and a new owner can only be promoted from its existing members.
                Archiving does not help. Either delete {stranded.length === 1 ? "it" : "each one"} on the Spaces
                tab, which destroys its rooms and history for good, or wait until somebody joins, then try again.
              </p>
            </>
          ) : act.error instanceof ApiError && act.error.status === 404 ? (
            "That person is not in this org any more."
          ) : (
            errorText(act.error)
          )}
        </div>
      )}
      {!me ? null : self ? (
        <p className="mt-4 text-sm">
          You cannot change your own role or revoke yourself here. Ask another admin of {org}.
        </p>
      ) : member.revokedAt ? (
        <div className="mt-4">
          <p className="text-sm">Restoring returns them as {role(member.role)}. It does not put them back in any space.</p>
          <button
            type="button"
            className={`${quiet} mt-2`}
            disabled={busy}
            onClick={() => act.mutate({ method: "POST", path: "/restore", done: `${member.name} restored` })}
          >
            Restore
          </button>
        </div>
      ) : (
        <>
          <button
            type="button"
            className={`${quiet} mt-4`}
            disabled={busy}
            onClick={() =>
              member.role === "admin"
                ? act.mutate({ method: "POST", path: "/role", body: { role: "member" }, done: `${member.name} is now a member` })
                : setConfirm("admin")
            }
          >
            {member.role === "admin" ? "Make member" : "Make admin…"}
          </button>
          <section aria-labelledby="member-danger" className="tt-danger-zone">
            <h3 id="member-danger">Danger zone</h3>
            <button type="button" className={`${quiet} mt-3`} onClick={() => setConfirm("revoke")}>Revoke…</button>
          </section>
          {confirm === "admin" && (
            <ConfirmDialog
              title={`Make ${member.name} an admin?`}
              action="Make admin"
              danger={false}
              blocked={busy}
              onConfirm={() => {
                setConfirm("");
                act.mutate({ method: "POST", path: "/role", body: { role: "admin" }, done: `${member.name} is now an admin` });
              }}
              onCancel={() => setConfirm("")}
            >
              Admins manage every space, member and plugin in this org, including other admins.
            </ConfirmDialog>
          )}
          {confirm === "revoke" && (
            <ConfirmDialog
              title={`Revoke ${member.name}?`}
              action="Revoke"
              blocked={busy || !!stranded?.length}
              describedBy={stranded?.length ? "revoke-stranded" : undefined}
              onConfirm={() => act.mutate({ method: "DELETE", done: `${member.name} revoked` })}
              onCancel={() => {
                setConfirm("");
                act.reset();
              }}
            >
              Revoking removes {member.name} from every space in this org and disconnects them from any open room.
              Each of those spaces that uses a join code gets a new one, so links already sent for it stop working.
              {inviteLink !== null &&
                ` ${inviteLink ? "The org invite link" : "If there is an org invite link, it"} stops working too, because they may still have it. You can make a new one.`}
              {!!stranded?.length && (
                <p id="revoke-stranded" className="tt-alert mt-2">
                  {member.name} is still the only owner of {stranded.map(spaceName).join(", ")}. Delete{" "}
                  {stranded.length === 1 ? "it" : "them"} on the Spaces tab, or wait until somebody joins.
                </p>
              )}
            </ConfirmDialog>
          )}
        </>
      )}
    </Modal>
  );
}

/** Plain words for a refused custody call; a 404 means the space left this org. */
const failText = (e: unknown) =>
  e instanceof ApiError && e.status === 404 ? "That space is not in this org any more." : errorText(e);

/**
 * The custody actions on one space, and nothing else: no roster, no sessions,
 * no link into the room (AGENTS.md gotcha 26). Visibility only ever narrows.
 */
function SpacePanel({
  org,
  space,
  members,
  onClose,
}: {
  org: string;
  space: CustodySpace;
  members: OrgMember[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMe().data;
  const [name, setName] = useState(space.name);
  const [owner, setOwner] = useState("");
  const [confirm, setConfirm] = useState<"private" | "archive" | "claim" | "delete" | null>(null);
  const [said, setSaid] = useState("");
  const url = `${adminApi(org)}/spaces/${encodeURIComponent(space.slug)}`;
  const act = useMutation({
    mutationFn: ({ method, path = "", body }: { method: string; path?: string; body?: unknown; done: string }) =>
      api(method, url + path, body),
    onSettled: () => setConfirm(null),
    onSuccess: (_, v) => {
      if (v.path === "/owners") setOwner("");
      void qc.invalidateQueries({ queryKey: ["admin", org, "spaces"] });
      void qc.invalidateQueries({ queryKey: ["admin", org, "audit"] });
      // Delete closes the panel, so only it can use the page toast.
      if (v.method === "DELETE") {
        toast(v.done);
        onClose();
      } else setSaid(v.done);
    },
  });
  // Org members who are not owners yet; whether they are in this space only the server knows.
  const candidates = members.filter(
    (m) => !m.revokedAt && m.userId !== me?.id && !space.ownerIds.includes(m.userId),
  );
  const busy = act.isPending;
  // An add-owner refusal sits under its own field; everything else at the top.
  const ownerFailed = act.error && act.variables?.path === "/owners";
  return (
    <Modal title={space.name} onClose={onClose} anchor="side" width="24rem" passThrough focusClose>
      <p className="tt-mono text-(color:--tt-ink-mute)">{space.slug}</p>
      <p className="mt-1 text-sm text-(color:--tt-ink-soft)">{space.visibility === "org" ? "Listed to the org" : "Unlisted"}</p>
      <p role="status" className="mt-2 text-sm font-bold">{said}</p>
      {act.error && !ownerFailed && (
        <p role="alert" className="tt-alert mt-3">{failText(act.error)}</p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          act.mutate({ method: "PATCH", body: { name: name.trim() }, done: `Renamed to ${name.trim()}` });
        }}
      >
        <label className={fieldLabel} htmlFor="space-name">Name</label>
        <div className="flex gap-2">
          <input id="space-name" autoComplete="off" data-1p-ignore data-lpignore="true" className={`${field44} min-w-0`} value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
          <button type="submit" className={`${quiet} shrink-0 whitespace-nowrap`} disabled={busy}>Rename</button>
        </div>
      </form>
      {/* Custody may only narrow visibility; private to org is the owner's alone. */}
      {space.visibility === "org" && (
        <div className="mt-4">
          <button type="button" className={quiet} onClick={() => setConfirm("private")}>Make unlisted…</button>
        </div>
      )}
      {space.memberCount - space.ownerIds.length <= 0 || candidates.length === 0 ? (
        <>
          <h3 className={fieldLabel}>Add owner</h3>
          <p className="text-sm">
            Owners are chosen from a space's existing members, and everyone in this one already owns it or nobody is left.
          </p>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const who = candidates.find((m) => m.userId === owner)?.name;
            if (owner) act.mutate({ method: "POST", path: "/owners", body: { userId: owner }, done: `${who} is now an owner` });
          }}
        >
          <label className={fieldLabel} htmlFor="space-owner">Add owner</label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <select
              id="space-owner"
              className={`${TOUCH_HIT} tt-select tt-input-lg`}
              value={owner}
              aria-describedby="space-owner-help"
              onChange={(e) => {
                setOwner(e.target.value);
                if (ownerFailed) act.reset();
              }}
            >
              <option value="">Choose a member</option>
              {candidates.map((m) => (
                <option key={m.userId} value={m.userId}>{m.name}</option>
              ))}
            </select>
            <button type="submit" className={`${quiet} whitespace-nowrap`} disabled={busy || !owner}>Add owner</button>
          </div>
          {ownerFailed ? (
            <p id="space-owner-help" role="alert" className="tt-alert mt-1">
              {/* The /owners call answers 403 only for somebody outside the space. */}
              {act.error instanceof ApiError && act.error.status === 403
                ? "They need to be a member of this space first."
                : failText(act.error)}
            </p>
          ) : (
            <p id="space-owner-help" className="mt-1 text-[13px] text-(color:--tt-ink-mute)">They must already be a member of this space.</p>
          )}
        </form>
      )}
      {space.memberCount === 0 && (
        <div className="mt-4">
          <p className="text-sm">
            Nobody is left in this space. Claiming it makes you its owner, with full access to its rooms and
            their history.
          </p>
          <button type="button" className={`${quiet} mt-2`} onClick={() => setConfirm("claim")}>Claim this space…</button>
        </div>
      )}
      <section aria-labelledby="danger-zone" className="tt-danger-zone">
        <h3 id="danger-zone">Danger zone</h3>
        <div className="mt-3 border-b border-(--tt-line) pb-4">
          <p className="mb-2 text-sm">
            {space.archivedAt
              ? "Moves it back to Active."
              : "Hides it from the org's list; you can unarchive it here."}
          </p>
          <button type="button" className={quiet} onClick={() => setConfirm("archive")}>
            {space.archivedAt ? "Unarchive…" : "Archive…"}
          </button>
        </div>
        <p className="mt-4 text-sm">
          Deleting removes every room in this space and its history too. This cannot be undone.
        </p>
        <button type="button" className={`${quiet} mt-3`} onClick={() => setConfirm("delete")}>
          Delete this space…
        </button>
      </section>
      {confirm === "delete" && (
        <ConfirmDialog
          title={`Delete ${space.name}?`}
          action="Delete this space"
          word={space.name}
          blocked={busy}
          onConfirm={() => {
            setConfirm(null);
            act.mutate({ method: "DELETE", done: `${space.name} deleted` });
          }}
          onCancel={() => setConfirm(null)}
        >
          Deleting removes every room in this space and its history too. This cannot be undone.
        </ConfirmDialog>
      )}
      {confirm === "private" && (
        <ConfirmDialog
          title={`Make ${space.name} unlisted?`}
          action="Make unlisted"
          danger={false}
          blocked={busy}
          onConfirm={() => act.mutate({ method: "PATCH", body: { visibility: "private" }, done: `${space.name} is now unlisted` })}
          onCancel={() => setConfirm(null)}
        >
          Only its members will see it listed. Only a space owner can list it again.
        </ConfirmDialog>
      )}
      {confirm === "claim" && (
        <ConfirmDialog
          title={`Claim ${space.name}?`}
          action="Claim this space"
          danger={false}
          blocked={busy}
          onConfirm={() => act.mutate({ method: "POST", path: "/claim", done: `You now own ${space.name}` })}
          onCancel={() => setConfirm(null)}
        >
          Claiming it makes you its owner, with full access to its rooms and their history.
        </ConfirmDialog>
      )}
      {confirm === "archive" && (
        <ConfirmDialog
          title={`${space.archivedAt ? "Unarchive" : "Archive"} ${space.name}?`}
          action={space.archivedAt ? "Unarchive" : "Archive"}
          danger={false}
          blocked={busy}
          onConfirm={() =>
            act.mutate({
              method: "PATCH",
              body: { archived: !space.archivedAt },
              done: `${space.name} ${space.archivedAt ? "unarchived" : "archived"}`,
            })
          }
          onCancel={() => setConfirm(null)}
        >
          {space.archivedAt ? "Moves it back to Active." : "Hides it from the org's list; you can unarchive it here."}
        </ConfirmDialog>
      )}
    </Modal>
  );
}
