import type { Envelope, Person, Results, Story } from "../lib/api";
import { cardNumber } from "../lib/tally";

/** What a request gets back: a status, and the JSON body when there is one. */
export type Reply = { status: number; body?: unknown };

type VoteRequest = { storyId?: string; value?: string; expectedRoundVersion?: number };

/** Every field the poker room sends with the requests this room answers. */
type RoomRequest = VoteRequest & {
  expectedCurrentStoryId?: string;
  expectedRevision?: number;
  expectedScopeRevision?: number;
  acceptanceMode?: string;
  endRound?: boolean;
  estimate?: string;
  position?: number;
};

/** The fields this room has rules for. A request with any other is one the demo does not play. */
const FIELDS = new Set([
  "storyId", "value", "expectedRoundVersion", "expectedCurrentStoryId", "expectedRevision", "expectedScopeRevision",
  "acceptanceMode", "endRound", "estimate", "position",
]);

/** A story as it is kept: its cards live apart, and only `publish` may show them. */
type StoredStory = Omit<Story, "votedUserIds" | "votes" | "results"> &
  Required<Pick<Story, "contentRevision" | "scopeRevision">>;

export type RoomSetup = {
  id: string;
  title: string;
  /** Everyone at the table, the facilitator first. */
  people: Pick<Person, "userId" | "name" | "avatarHue" | "avatarIcon">[];
  /** The queue in order. The first story is already on the table. */
  stories: Pick<Story, "id" | "ref" | "title" | "notes">[];
};

const DECK = ["1", "2", "3", "5", "8", "13", "21", "34", "?", "coffee"];

const refuse = (status: number, error: string): Reply => ({ status, body: { error } });
const NOT_ANSWERED = refuse(404, "the demo does not answer that");
const NO_STORY = refuse(404, "no such story");
const ENDED = refuse(409, "this session has ended");
const STALE_ROUND = refuse(409, "review this round before switching, restarting or saving");
const STALE_STORY = refuse(409, "story or split changed; review latest and your input before saving");

function summarize(cards: string[]): Results {
  const histogram = DECK.map((value) => ({ value, count: cards.filter((card) => card === value).length })).filter((row) => row.count > 0);
  const numbers = cards.map(cardNumber).filter(Number.isFinite).sort((a, b) => a - b);
  if (numbers.length === 0) return { histogram, consensus: false };
  const middle = numbers.length >> 1;
  return {
    histogram,
    average: numbers.reduce((sum, n) => sum + n, 0) / numbers.length,
    median: numbers.length % 2 ? numbers[middle] : (numbers[middle - 1] + numbers[middle]) / 2,
    consensus: histogram.length === 1 && cards.length > 1,
  };
}

/**
 * A poker room held in the page, for the demo. It answers the requests
 * `PokerRoom` makes the way the server does, refusals included, for one deck
 * and stories that are never split. `transcript.json` is replayed on this room
 * and on the real handlers, which keeps the two giving the same answers.
 */
export function createRoom(setup: RoomSetup) {
  const cards = new Map(setup.stories.map((story) => [story.id, new Map<string, string>()]));
  const listeners = new Set<() => void>();
  let stories: StoredStory[] = setup.stories.map((story, i) => ({
    ...story,
    position: i + 1,
    estimate: null,
    status: i === 0 ? "voting" : "pending",
    scopeRevision: 0,
    acceptedScopeRevision: null,
    acceptedRoundVersion: null,
    estimateProvenance: null,
    estimateNeedsReview: false,
    parentId: null,
    planningRole: "planning",
    contentRevision: 0,
    dependencyRevision: 0,
    splitRevision: 0,
    creationOperation: null,
    removedAt: null,
    isRemainder: false,
    coverage: null,
    draftsParked: false,
    parentEstimateAnsweredRevision: null,
  }));
  let currentStoryId: string | null = stories[0].id;
  let roundVersion = 1;
  let revealed = false;
  let endedAt: string | null = null;
  let version = 1;
  let env = publish();

  /** The room as everyone may see it: before the reveal, who played and never what. */
  function publish(): Envelope {
    return {
      id: setup.id,
      kind: "poker",
      title: setup.title,
      phase: "",
      revealed,
      version,
      facilitatorId: setup.people[0].userId,
      facilitatorConnected: true,
      endedAt,
      presence: setup.people.map((person) => person.userId),
      spaceSlug: "",
      // Empty, so the room never asks for a Jira connection.
      orgSlug: "",
      throwsEnabled: false,
      participants: setup.people.map((person) => ({ ...person, spectator: false })),
      serverTime: new Date().toISOString(),
      state: {
        dependencies: [],
        dependencyNotice: "Planning dependency · Completion not checked",
        deck: { name: "fibonacci", values: DECK, ordinal: false },
        autoReveal: false,
        openVoting: false,
        antics: false,
        roundVersion,
        currentStoryId,
        stories: [...stories].sort((a, b) => a.position - b.position).map((story) => {
          const played = [...cards.get(story.id)!];
          return {
            ...story,
            votedUserIds: played.map(([userId]) => userId),
            ...(revealed && story.id === currentStoryId && {
              // Left out when nobody played, as on the wire.
              ...(played.length > 0 && { votes: played.map(([userId, value]) => ({ userId, value })) }),
              results: summarize(played.map(([, value]) => value)),
            }),
          };
        }),
      },
    };
  }

  function commit(): Reply {
    version++;
    env = publish();
    for (const listener of listeners) listener();
    return { status: 204 };
  }

  const edit = (id: string, change: Partial<StoredStory>) => {
    stories = stories.map((story) => (story.id === id ? { ...story, ...change } : story));
  };

  /** Whether a request names a round other than the one on the table. */
  const isStale = (req: RoomRequest) =>
    req.expectedRoundVersion !== undefined && (req.expectedRoundVersion !== roundVersion || (req.storyId ?? "") !== (currentStoryId ?? ""));
  /** Whether a request shows it saw the round it is about to end. */
  const hasReviewed = (req: RoomRequest) =>
    req.expectedRoundVersion === roundVersion && req.expectedCurrentStoryId === (currentStoryId ?? "");

  /** Plays or changes one person's card, as their own vote request would. */
  function vote(userId: string, req: VoteRequest): Reply {
    if (endedAt) return ENDED;
    const played = cards.get(req.storyId ?? "");
    if (!played) return NO_STORY;
    if (isStale(req)) return STALE_ROUND;
    if (revealed) return refuse(409, "votes are revealed — wait for the next round");
    if (req.storyId !== currentStoryId) return refuse(409, "voting is not open on this story");
    if (!req.value || !DECK.includes(req.value)) return refuse(409, "that vote is not in this session's deck");
    played.set(userId, req.value);
    return commit();
  }

  function reveal(req: RoomRequest): Reply {
    if (isStale(req)) return STALE_ROUND;
    revealed = true;
    return commit();
  }

  function reset(req: RoomRequest): Reply {
    if (isStale(req)) return STALE_ROUND;
    if (currentStoryId) cards.get(currentStoryId)!.clear();
    revealed = false;
    roundVersion++;
    return commit();
  }

  function select(req: RoomRequest): Reply {
    const story = stories.find((s) => s.id === req.storyId);
    if (!story) return refuse(400, "that story is not in this session");
    const isReviewing = req.expectedRoundVersion !== undefined || req.expectedCurrentStoryId !== undefined;
    if (isReviewing && !hasReviewed(req)) return STALE_ROUND;
    // The cards already on this story stay: only a reset clears them.
    if (story.status === "pending") edit(story.id, { status: "voting" });
    currentStoryId = story.id;
    revealed = false;
    roundVersion++;
    return commit();
  }

  /** Saves an estimate, moves a story in the queue, or both. */
  function patchStory(req: RoomRequest): Reply {
    const story = stories.find((s) => s.id === req.storyId);
    if (!story) return NO_STORY;
    if (req.expectedRevision !== undefined && req.expectedRevision !== story.contentRevision) return STALE_STORY;
    const change: Partial<StoredStory> = { contentRevision: story.contentRevision + 1 };
    if (req.position !== undefined) change.position = req.position;
    let isEndingRound = false;
    // Clearing an estimate and any other way of accepting one are not played here.
    if (req.estimate === "" || ![undefined, "poker", "facilitator-set"].includes(req.acceptanceMode)) return NOT_ANSWERED;
    if (req.estimate !== undefined) {
      if (!DECK.includes(req.estimate) || !Number.isFinite(cardNumber(req.estimate))) {
        return refuse(400, "an estimate has to be a card from this session's deck");
      }
      const isOnTable = story.id === currentStoryId;
      if (req.acceptanceMode === "poker") {
        const isRoundReviewed = req.expectedRevision !== undefined && req.expectedScopeRevision === story.scopeRevision && req.expectedRoundVersion !== undefined && !isStale(req);
        if (!revealed || !isRoundReviewed || cards.get(story.id)!.size === 0) return STALE_ROUND;
      } else {
        if (req.expectedScopeRevision !== undefined && req.expectedScopeRevision !== story.scopeRevision) return STALE_ROUND;
        isEndingRound = isOnTable && !revealed;
        if (isEndingRound && !(req.endRound && hasReviewed(req))) return STALE_ROUND;
      }
      Object.assign(change, {
        estimate: req.estimate,
        status: "estimated",
        acceptedScopeRevision: story.scopeRevision,
        acceptedRoundVersion: isOnTable && revealed ? roundVersion : null,
        estimateProvenance: req.acceptanceMode === "poker" ? "poker" : "facilitator-set",
      } satisfies Partial<StoredStory>);
    }
    edit(story.id, change);
    if (isEndingRound) {
      cards.get(story.id)!.clear();
      currentStoryId = null;
      roundVersion++;
    }
    return commit();
  }

  function end(): Reply {
    // Ending twice is one ending, so a double press changes nothing.
    if (endedAt) return { status: 204 };
    endedAt = new Date().toISOString();
    return commit();
  }

  const act = (run: (req: RoomRequest) => Reply, body: unknown): Reply => {
    const req = (body ?? {}) as RoomRequest;
    if (Object.keys(req).some((field) => !FIELDS.has(field))) return NOT_ANSWERED;
    return endedAt ? ENDED : run(req);
  };

  /** Answers one of the visitor's requests. The visitor is the facilitator. */
  function answer(method: string, path: string, body?: unknown): Reply {
    const room = `/api/sessions/${setup.id}`;
    switch (`${method} ${path}`) {
      case `GET ${room}`: return { status: 200, body: env };
      case `GET ${room}/plugins/panels`: return { status: 200, body: [] };
      case `DELETE ${room}`: return end();
      case `POST ${room}/actions/vote`: return act((req) => vote(env.facilitatorId, req), body);
      case `POST ${room}/actions/reveal`: return act(reveal, body);
      case `POST ${room}/actions/reset`: return act(reset, body);
      case `POST ${room}/actions/select`: return act(select, body);
      case `PATCH ${room}/actions/story`: return act(patchStory, body);
      default: return NOT_ANSWERED;
    }
  }

  return {
    answer,
    vote,
    /** The room as it stands: the same object until something changes. */
    snapshot: () => env,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type DemoRoom = ReturnType<typeof createRoom>;
