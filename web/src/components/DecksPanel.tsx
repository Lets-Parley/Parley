import { useId, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, errorText, type Deck } from "../lib/api";
import { Modal } from "./Modal";
import { ConfirmDialog, Impact } from "./ConfirmDialog";
import { ActionMenu, MenuDivider, menuItem } from "./ActionMenu";
import { TtIcon } from "./TtIcon";
import { decksApi } from "../lib/paths";
import { useToast } from "../lib/ui";

/** The server's built-in decks (internal/poker/deck.go), shown for reference. */
const BUILT_IN: Array<{ name: string; cards: string[]; ordinal?: boolean }> = [
  { name: "Fibonacci", cards: ["1", "2", "3", "5", "8", "13", "21", "34"] },
  { name: "Modified Fibonacci", cards: ["0", "½", "1", "2", "3", "5", "8", "13", "20", "40", "100"] },
  { name: "T-shirt", cards: ["XS", "S", "M", "L", "XL"], ordinal: true },
  { name: "Powers of 2", cards: ["1", "2", "4", "8", "16", "32"] },
];

function Cards({ cards }: { cards: string[] }) {
  return (
    <span data-cards="">
      {cards.map((c, i) => <span key={i} data-dc="">{c}</span>)}
      <span data-dc="" data-coffee="" role="img" aria-label="coffee"><TtIcon name="coffee" size={16} /></span>
    </span>
  );
}

function DeckRow({ name, cards, ordinal, menu }: { name: string; cards: string[]; ordinal?: boolean; menu?: ReactNode }) {
  return (
    <li data-deck="">
      <div>
        <b>{name}{ordinal && <span className="tt-badge">Ordinal</span>}</b>
        <Cards cards={cards} />
      </div>
      {menu}
    </li>
  );
}

/**
 * A space's saved decks beside the four built-ins. A deck is a template: a
 * session copies its cards, so editing or deleting one never changes a room
 * already dealing them. Members see the list; only owners get the controls,
 * and the server answers 403 to a member anyway.
 */
export function DecksPanel({
  org,
  slug,
  canManage,
  onError,
}: {
  org: string;
  slug: string;
  canManage: boolean;
  onError: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const say = useToast();
  /** The deck being edited, "" for a new one, null for no form. */
  const [editing, setEditing] = useState<Deck | "" | null>(null);
  const [deleting, setDeleting] = useState<Deck | null>(null);
  const [busy, setBusy] = useState(false);

  const decks = useQuery({
    queryKey: ["decks", org, slug],
    queryFn: () => api<Deck[]>("GET", decksApi(org, slug)),
    retry: false,
  });

  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await work();
      await qc.invalidateQueries({ queryKey: ["decks", org, slug] });
      setEditing(null);
      setDeleting(null);
      say(done);
    } catch (e) {
      onError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const rows = decks.data ?? [];

  return (
    <div data-row="" data-flush="">
      <div data-row-head="">
        <h3 id="h-decks">Decks</h3>
        <p className="tt-hint">A deck is a template: a room copies its cards, so editing one never changes a round already dealing.</p>
      </div>
      {/* The four never change, so they fold to one line until asked for. */}
      <details data-built="">
        <summary>
          <span>Built in</span>
          <span data-built-names="">{BUILT_IN.map((d) => d.name).join(", ")}</span>
          <TtIcon name="chev-d" size={16} />
        </summary>
        <ul data-decks="" aria-label="Built-in decks">
          {BUILT_IN.map((d) => <DeckRow key={d.name} {...d} />)}
        </ul>
      </details>
      <div data-deck-label="">This space</div>
      {decks.isLoading ? (
        <p role="status" data-empty-line="">Counting the cards…</p>
      ) : decks.error ? (
        <div role="alert" data-empty-line="">
          <span className="tt-alert">{errorText(decks.error)}</span>
          <button type="button" className="tt-btn tt-btn-quiet" disabled={decks.isFetching} onClick={() => void decks.refetch()}>Retry decks</button>
        </div>
      ) : rows.length === 0 ? (
        <p data-empty-line="">
          <b>No decks of your own yet</b>
          <span>The built-in four are always on offer. Add one for your team’s scale.</span>
        </p>
      ) : (
        <ul data-decks="" aria-label="This space’s decks">
          {rows.map((d) => (
            <DeckRow
              key={d.id}
              name={d.name}
              cards={d.cards}
              ordinal={d.ordinal}
              menu={canManage && (
                <ActionMenu label={`Actions for ${d.name}`} triggerTip="Actions" trigger={<TtIcon name="more" />} triggerClassName="tt-btn tt-btn-icon" menu>
                  {(close) => (
                    <>
                      <button type="button" role="menuitem" className={menuItem} disabled={busy} onClick={() => (close(), setEditing(d))}>
                        <TtIcon name="pencil" size={16} />Edit…
                      </button>
                      <MenuDivider />
                      <button type="button" role="menuitem" className={menuItem} disabled={busy} onClick={() => (close(), setDeleting(d))}>
                        <TtIcon name="trash" size={16} />Delete…
                      </button>
                    </>
                  )}
                </ActionMenu>
              )}
            />
          ))}
        </ul>
      )}
      <div className="tt-foot-row">
        {canManage && (
          <button type="button" className="tt-btn tt-btn-quiet" onClick={() => setEditing("")}>
            <TtIcon name="plus" size={16} />New deck
          </button>
        )}
        <span>A coffee card and ? are always dealt.</span>
      </div>
      {canManage && editing !== null && (
        <DeckForm
          key={editing ? editing.id : "new"}
          deck={editing || null}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={(name, cards, ordinal) =>
            void run(
              () =>
                editing
                  ? api("PATCH", `${decksApi(org, slug)}/${editing.id}`, { name, cards, ordinal })
                  : api("POST", decksApi(org, slug), { name, cards, ordinal }),
              editing ? `${name} updated` : `${name} is ready to deal`,
            )
          }
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.name}?`}
          action="Delete deck"
          onConfirm={() => void run(() => api("DELETE", `${decksApi(org, slug)}/${deleting.id}`), `${deleting.name} is no longer on offer`)}
          onCancel={() => setDeleting(null)}
        >
          <Impact rows={[{ icon: "info", text: "Sessions already created keep their cards. Only this template goes." }]} />
        </ConfirmDialog>
      )}
    </div>
  );
}

/**
 * One deck being written. Cards are typed as a list; the server owns the
 * rules about what is legal, so this only splits and trims.
 */
function DeckForm({
  deck,
  busy,
  onSave,
  onCancel,
}: {
  deck: Deck | null;
  busy: boolean;
  onSave: (name: string, cards: string[], ordinal: boolean) => void;
  onCancel: () => void;
}) {
  const nameId = useId();
  const cardsId = useId();
  const [name, setName] = useState(deck?.name ?? "");
  const [cards, setCards] = useState((deck?.cards ?? []).join(", "));
  const [ordinal, setOrdinal] = useState(deck?.ordinal ?? false);
  const list = cards.split(",").map((c) => c.trim()).filter(Boolean);

  function submit(e: FormEvent) {
    e.preventDefault();
    onSave(name.trim(), list, ordinal);
  }

  return (
    <Modal title={deck ? `Edit ${deck.name}` : "New deck"} onClose={onCancel}>
      <form onSubmit={submit} data-deck-form="">
        <label className="tt-field" htmlFor={nameId}>
          Deck name
          <input id={nameId} className="tt-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={64} autoComplete="off" data-autofocus />
        </label>
        <label className="tt-field" htmlFor={cardsId}>
          Cards, separated by commas
          <input id={cardsId} className="tt-input" value={cards} onChange={(e) => setCards(e.target.value)} placeholder="1, 2, 3, 5, 8" autoComplete="off" />
        </label>
        <p className="tt-hint">? and coffee are always dealt, so leave them out.</p>
        {list.length > 0 && <Cards cards={list} />}
        <label data-check="">
          <input type="checkbox" className="tt-check" checked={ordinal} onChange={(e) => setOrdinal(e.target.checked)} />
          <span>
            <b>These cards are an order, not numbers</b>
            <span>Like T-shirt sizes. A round reports the mode and the range instead of an average.</span>
          </span>
        </label>
        <div data-dialog-foot="">
          <button type="button" className="tt-btn tt-btn-quiet" disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="submit" data-lead="" className="tt-btn tt-btn-piece" disabled={busy || !name.trim() || list.length === 0}>Save deck</button>
        </div>
      </form>
    </Modal>
  );
}
