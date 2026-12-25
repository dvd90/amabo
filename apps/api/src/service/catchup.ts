/**
 * service/catchup.ts — the lazy "simulate-on-read" core (ARCHITECTURE.md §3, §8).
 * Two ways to bring a creature to now, both pure engine inside:
 *
 *  - `preview` — glance at it (the roster, the Chronicle, the cron). Nothing is saved,
 *    so the gap stays whole for the moment the Light actually opens the creature.
 *  - `catchUp` — open or tend it (peek, care). Replays the gap and commits it: state,
 *    events and, if it graduated in the dark, its Star — together or not at all.
 *
 * `advance` is chunk-independent, so a preview always agrees with the later commit.
 */

import { advance, graduate, type SimEvent } from '@amabo/engine';
import type { CreatureRecord, Repository, StarRecord } from '../repo/types.js';

export interface CatchUpResult {
  record: CreatureRecord;
  events: SimEvent[];
  graduated: StarRecord | null;
}

/** The creature as it is right now, without saving anything. */
export function preview(rec: CreatureRecord, now: number): CreatureRecord {
  if (rec.graduatedAt !== null) return rec;
  return { ...rec, state: advance(rec.state, now).state };
}

/** Its story in the glass is over: ascended, or its light went out (STORY.md §7). */
export function isEnded(rec: CreatureRecord): boolean {
  return rec.graduatedAt !== null || !rec.state.alive;
}

/** Living and on the shelf — the ones that count against its width and can meet. */
export function isActive(rec: CreatureRecord): boolean {
  return !isEnded(rec) && rec.archivedAt === null;
}

export async function catchUp(
  repo: Repository,
  rec: CreatureRecord,
  now: number,
): Promise<CatchUpResult> {
  // A creature that has already ascended into Elysium no longer ticks.
  if (rec.graduatedAt !== null) {
    return { record: rec, events: [], graduated: null };
  }

  const { state, events } = advance(rec.state, now);
  // Less than one sim-step has passed (or the light is out): nothing to save.
  if (state === rec.state) return { record: rec, events: [], graduated: null };

  const gradEvent = events.find((e) => e.kind === 'graduation');
  const record: CreatureRecord = {
    ...rec,
    state,
    graduatedAt: gradEvent ? gradEvent.at : rec.graduatedAt,
  };
  const star = gradEvent
    ? { ...graduate(state, rec.name, gradEvent.at).star, creatureId: rec.id, ownerId: rec.ownerId }
    : null;

  const committed = await repo.commitCatchUp(rec, record, events, star);
  if (!committed) {
    // Someone else replayed this same gap first. Theirs stands; ours is discarded, so
    // no event is written twice and no soul becomes two stars.
    const fresh = await repo.getCreature(rec.id, rec.ownerId);
    return { record: fresh ?? rec, events: [], graduated: null };
  }

  if (gradEvent) {
    // The deep weave (M-O): news of an ascension reaches the rest of the shelf —
    // each sibling's next diary may glance up at the new star. Story, never stats.
    const siblings = (await repo.listCreaturesByOwner(rec.ownerId)).filter(
      (c) => c.id !== rec.id && isActive(c),
    );
    for (const sib of siblings) {
      await repo.appendEvents(
        sib.id,
        [
          {
            at: gradEvent.at,
            kind: 'echo',
            tag: 'newStar',
            statDeltas: {},
            dispositionDelta: 0,
            salience: 3,
          },
        ],
        'sim',
      );
    }
  }
  return { record, events, graduated: committed.star };
}
