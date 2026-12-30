import { createRoom, type RoomSetup } from "./room";

/** The visitor, who runs the table. */
export const VISITOR = "you";
const FIRST_STORY = "plat-412";
const SECOND_STORY = "plat-418";

/** The visitor and four of the people on the landing page's felt, as they look there. */
export const SETUP: Omit<RoomSetup, "id"> = {
  title: "Sprint planning",
  people: [
    { userId: VISITOR, name: "You", avatarHue: 30 },
    { userId: "kyle", name: "Kyle", avatarHue: 200, avatarIcon: "a-4113030" },
    { userId: "yolanda", name: "Yolanda", avatarHue: 120, avatarIcon: "a-7060352" },
    { userId: "derek", name: "Derek", avatarHue: 280, avatarIcon: "a-4053021" },
    { userId: "meghan", name: "Meghan", avatarHue: 340, avatarIcon: "a-8200342" },
  ],
  stories: [
    { id: FIRST_STORY, ref: "PLAT-412", title: "Retry failed webhook deliveries", notes: "" },
    { id: SECOND_STORY, ref: "PLAT-418", title: "Rotate signing keys without downtime", notes: "" },
  ],
};

/** When each teammate plays, counted from the start of the round. Yolanda is last. */
const PLAYS_AT = { kyle: 900, meghan: 1700, derek: 2700, yolanda: 4000 };

type Teammate = keyof typeof PLAYS_AT;
type Plays = Record<Teammate, string>;

const SPLIT: Plays = { kyle: "5", meghan: "5", derek: "5", yolanda: "13" };
const AGREED: Plays = { kyle: "8", meghan: "8", derek: "8", yolanda: "8" };
const UNSURE: Plays = { kyle: "3", meghan: "3", derek: "?", yolanda: "coffee" };

/** The line above the table, and whether "Let them vote again" goes with it. */
export type Guide = { text: string; canVoteAgain: boolean };

const line = (text: string, canVoteAgain = false): Guide => ({ text, canVoteAgain });

export const GUIDE = {
  start: line("Your four teammates are simulated. Pick a card, then reveal. Nothing you play leaves this page."),
  next: line("Pick a card, then reveal when everyone has played."),
  reason: line("Yolanda: “A retry can deliver the same event twice, so we’d have to remove duplicates.”", true),
  early: line("You revealed early. Let them vote again to hear from everyone.", true),
  moved: line("One good reason moved the estimate. Save it and deal the next story."),
  movedLast: line("One good reason moved the estimate. Save it, then end the room."),
  unsure: line("“?” means unsure, the cup means a break, and neither counts. Save an estimate to go on."),
  saved: line("Saved. Deal the next story when you’re ready."),
  savedLast: line("Saved. End the room to see its summary."),
  ended: line("That’s a whole round. In a real room, your server holds every vote back until the reveal."),
  endedUnplayed: line("In a real room, your server holds every vote back until the reveal."),
};

/**
 * A fresh room with four teammates who play into each round as it opens and
 * stop when it closes. They split over the first story until Yolanda's card has
 * been seen, because her reason is what brings the others to 8.
 */
export function createDemo() {
  // Its own id each time: the poker room remembers your card by room and round.
  const room = createRoom({ ...SETUP, id: `demo-${Date.now().toString(36)}` });
  let guide = GUIDE.start;
  let guidedStory = FIRST_STORY;
  let isReasonHeard = false;
  let hasRevealed = false;
  let openRound: number | null = null;
  let waiting: ReturnType<typeof setTimeout>[] = [];

  function dropWaiting() {
    for (const timer of waiting) clearTimeout(timer);
    waiting = [];
  }

  function deal(storyId: string, round: number) {
    const plays = storyId === SECOND_STORY ? UNSURE : isReasonHeard ? AGREED : SPLIT;
    waiting = (Object.keys(plays) as Teammate[]).map((who) =>
      setTimeout(() => room.vote(who, { storyId, value: plays[who], expectedRoundVersion: round }), PLAYS_AT[who]),
    );
  }

  /** The line for a story whose cards are up. */
  function readCards(storyId: string): Guide {
    hasRevealed = true;
    const { stories, roundVersion } = room.snapshot().state;
    const story = stories.find((s) => s.id === storyId);
    const isLast = stories.every((s) => s.id === storyId || s.estimate);
    if (story?.acceptedRoundVersion === roundVersion) return isLast ? GUIDE.savedLast : GUIDE.saved;
    const last = story?.votes?.find((v) => v.userId === "yolanda")?.value;
    if (!last) return GUIDE.early;
    if (storyId === SECOND_STORY) return GUIDE.unsure;
    if (last === AGREED.yolanda) return isLast ? GUIDE.movedLast : GUIDE.moved;
    isReasonHeard = true;
    return GUIDE.reason;
  }

  function follow() {
    const { state, revealed, endedAt } = room.snapshot();
    const { currentStoryId: storyId, roundVersion = 0 } = state;
    const round = storyId && !revealed && !endedAt ? roundVersion : null;
    if (round !== openRound) {
      openRound = round;
      dropWaiting();
      if (storyId && round !== null) deal(storyId, round);
    }
    if (endedAt) guide = hasRevealed ? GUIDE.ended : GUIDE.endedUnplayed;
    else if (storyId && revealed) guide = readCards(storyId);
    // A new round starts over, since the last line was about cards no longer up.
    else if (storyId && (storyId !== guidedStory || guide.text !== GUIDE.reason.text)) guide = hasRevealed ? GUIDE.next : GUIDE.start;
    // Except Yolanda's reason, which stays while the others vote on it. The button has done its work.
    else if (guide.canVoteAgain) guide = { ...guide, canVoteAgain: false };
    if (storyId) guidedStory = storyId;
  }

  return {
    room,
    /** The same object until the line or its button changes. */
    guide: () => guide,
    /**
     * Seats the teammates, and returns what sends them away again. Call it before
     * anything else subscribes, so the guide has moved on before a page reads it.
     */
    play() {
      const unsubscribe = room.subscribe(follow);
      follow();
      return () => {
        unsubscribe();
        dropWaiting();
        openRound = null;
      };
    },
  };
}
