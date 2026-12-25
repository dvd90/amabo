/**
 * routes/creatures.ts — the six endpoints (ARCHITECTURE.md §7). Each handler:
 * zod-validate in → engine/ai → persist → zod-validate out. The clock and seed are
 * injected from the edge. Every lookup is owner-scoped via `getOwner(req)`; a missing
 * or cross-owner creature returns 404 (never 403 — don't leak existence).
 */

import { MAX_MEMORIES, localDirection, type DirectInput, type Direction } from '@amabo/ai';
import {
  DAYPATH_MAKERS,
  applyDaypath,
  memoryDayIn,
  weatherFor,
  canMultiply,
  condenseMote,
  dealDaypaths,
  deriveSeed,
  interact,
  mulberry32,
  multiply,
  needs,
  summarizeGap,
  type InteractAction,
  type NeedFlag,
} from '@amabo/engine';
import {
  CreateCreatureRequest,
  CreatureView,
  InteractRequest,
  Manner,
  type CreatureViewT,
  type PersonaT,
} from '@amabo/shared';
import { Router, type Request } from 'express';
import type { Clock, SeedSource } from '../clock.js';
import type { Narrator } from '../narrate/port.js';
import type { CreatureRecord, Repository } from '../repo/types.js';
import { byIp, rateLimit } from '../rateLimit.js';
import { catchUp, isEnded, preview } from '../service/catchup.js';
import { serialize } from '../service/serial.js';
import { shelfIsFull, shelfWidth } from '../service/shelf.js';

/** Key a limiter by the signed-in Light (these routes all sit behind requireAuth). */
const byOwner =
  (getOwner: (req: Request) => string | null) =>
  (req: Request): string =>
    getOwner(req) ?? byIp(req);

// Generous for any real session (nobody condenses a dozen Motes a session), a wall
// against scripted account/DB flooding.
const CREATE_MAX = 10;
const CREATE_WINDOW_MS = 60 * 60 * 1000;
// Matches the client's own peek debounce (PEEK_DEBOUNCE_MS), now also enforced
// server-side — the real ceiling on AI spend once narration is model-backed.
const PEEK_MAX = 30;
const PEEK_WINDOW_MS = 60 * 60 * 1000;

export interface CreatureDeps {
  repo: Repository;
  clock: Clock;
  seed: SeedSource;
  narrator: Narrator;
  /** Resolves the owner for a request. v1 returns null; M5.5 returns the session user. */
  getOwner: (req: Request) => string | null;
  /** Condense the Soulmark (STORY.md §8½) for a newborn — seeded, maybe LLM-voiced. */
  condenseSoul: (input: {
    id: string;
    name: string;
    seed: number;
    ownerId: string | null;
  }) => Promise<PersonaT>;
  /**
   * The Little World director (STORY.md §8¾): picks one of the ENGINE-DEALT daypaths
   * and sets the manner — seeded by default, maybe LLM-voiced. Never trusted: the
   * pick is validated by the engine, the manner by zod, right here at the boundary.
   */
  direct?: (input: DirectInput & { ownerId: string | null }) => Promise<Direction>;
}

function toView(rec: CreatureRecord): CreatureViewT {
  return CreatureView.parse({
    id: rec.id,
    name: rec.name,
    state: rec.state,
    graduatedAt: rec.graduatedAt,
    archivedAt: rec.archivedAt,
    lastSeenAt: rec.lastSeenAt,
    persona: rec.persona,
    manner: rec.manner,
    createdAt: rec.createdAt,
  });
}

const asyncHandler =
  <T>(fn: (req: Request, res: import('express').Response) => Promise<T>) =>
  (req: Request, res: import('express').Response, next: import('express').NextFunction) =>
    fn(req, res).catch(next);

/** A paging number from the query: whole, in range, or the default. */
function pageParam(raw: unknown, fallback: number, max: number): number {
  const n = Math.floor(Number(raw ?? fallback));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : fallback;
}

export function creaturesRouter(deps: CreatureDeps): Router {
  const { repo, clock, seed, narrator, getOwner, condenseSoul } = deps;
  const direct = deps.direct ?? (async (input) => localDirection(input));
  const router = Router();
  const createLimiter = rateLimit({
    windowMs: CREATE_WINDOW_MS,
    max: CREATE_MAX,
    keyOf: byOwner(getOwner),
    clock,
    message: 'too many new amabos at once — slow down and try again shortly',
  });
  const peekLimiter = rateLimit({
    windowMs: PEEK_WINDOW_MS,
    max: PEEK_MAX,
    keyOf: byOwner(getOwner),
    clock,
    message: 'too many peeks at once — slow down and try again shortly',
  });

  // The dashboard: all of the signed-in Light's creatures as they are now. A glance, not
  // a look-in — nothing is saved, so opening one still finds its whole away-gap to tell.
  router.get(
    '/creatures',
    asyncHandler(async (req, res) => {
      const owner = getOwner(req);
      const recs = await repo.listCreaturesByOwner(owner);
      const now = clock();
      const creatures: (CreatureViewT & { needs: NeedFlag[] })[] = [];
      for (const rec of recs) {
        const record = preview(rec, now);
        creatures.push({ ...toView(record), needs: needs(record.state) });
      }
      return res.json({ creatures });
    }),
  );

  // Condense a Mote.
  router.post(
    '/creatures',
    createLimiter,
    asyncHandler(async (req, res) => {
      // The age gate (L2): no stated band, no creatures — 13+ and meant.
      if ((req.user?.ageBand ?? null) === null) {
        return res.status(403).json({ error: 'age confirmation required' });
      }
      const parsed = CreateCreatureRequest.safeParse(req.body);
      const now = clock();
      // The shelf (L4/L5): capacity per tier, kindly enforced. Counted and filled under
      // one hold, so two requests cannot both take the last place.
      const rec = await serialize(getOwner(req), async () => {
        if (await shelfIsFull(repo, req.user, now)) return 'full' as const;
        if (!parsed.success) return null;
        return repo.createCreature({
          ownerId: getOwner(req),
          name: parsed.data.name,
          // Honour the seed of the Mote met at the door, if the client passed one (§ funnel).
          state: condenseMote(parsed.data.seed ?? seed(), now),
        });
      });
      if (rec === 'full') {
        const cap = shelfWidth(req.user);
        return res.status(403).json({
          error:
            req.user?.entitlements.tier === 'lantern'
              ? `your shelf holds ${cap} lights — lay one to rest to make room ✦`
              : `your shelf holds ${cap} — the Keeper's Lantern widens it ✦`,
        });
      }
      if (!rec) return res.status(400).json({ error: parsed.error!.flatten() });
      // Condensing it is the first look-in, so the away-gap starts from now (not null).
      await repo.markSeen(rec.id, now);
      rec.lastSeenAt = now;
      // The Soulmark (STORY.md §8½): set once, right here at condensation — seeded so
      // no two are alike, elaborated by the narrator's model when one is awake.
      rec.persona = await condenseSoul({
        id: rec.id,
        name: rec.name,
        seed: rec.state.seed,
        ownerId: getOwner(req),
      });
      await repo.setPersona(rec.id, rec.persona);
      await repo.addTelemetry([
        { name: 'creature_created', anonId: null, userId: getOwner(req), at: now, props: null },
      ]);
      return res.status(201).json(toView(rec));
    }),
  );

  // Catch-up read: the device already has this creature open.
  router.get(
    '/creatures/:id',
    asyncHandler(async (req, res) => {
      return serialize(getOwner(req), async () => {
        const rec = await repo.getCreature(req.params.id!, getOwner(req));
        if (!rec) return res.status(404).json({ error: 'not found' });
        const { record } = await catchUp(repo, rec, clock());
        return res.json({ ...toView(record), needs: needs(record.state) });
      });
    }),
  );

  // Catch-up + narrate the gap.
  router.post(
    '/creatures/:id/peek',
    peekLimiter,
    asyncHandler(async (req, res) => {
      const now = clock();
      // Only the replay is held; the model call below must not keep care waiting.
      const opened = await serialize(getOwner(req), async () => {
        const rec = await repo.getCreature(req.params.id!, getOwner(req));
        return rec && { rec, ...(await catchUp(repo, rec, now)) };
      });
      if (!opened) return res.status(404).json({ error: 'not found' });
      const { rec, record, events, graduated } = opened;
      // The away-gap is measured from the last explicit LOOK-IN (lastSeenAt), not
      // lastTickAt — a visit or a gathering also advances lastTickAt.
      const prevSeen = rec.lastSeenAt;
      const before = rec.state;
      // Record this as an explicit "look in" so the roster can show "Xh ago".
      await repo.markSeen(rec.id, now);
      record.lastSeenAt = now;
      await repo.addTelemetry([
        { name: 'peek', anonId: null, userId: getOwner(req), at: now, props: null },
      ]);
      const elapsedMs = prevSeen == null ? 0 : now - prevSeen;
      const away = summarizeGap(before, record.state, events, elapsedMs);

      // The Little World (STORY.md §8¾): a long-enough absence deals the creature a
      // small hand of EQUAL days; the soul picks one; the engine records pure flavor.
      // The dealer's law twice over: the engine collapses an off-hand pick, and an
      // invalid manner is refused right here — an untrusted director bends nothing.
      if (record.graduatedAt === null) {
        const dealt = dealDaypaths(
          record.state,
          elapsedMs,
          mulberry32(deriveSeed(record.state.seed, now)),
        );
        if (dealt.length > 0) {
          const direction = await direct({
            id: record.id,
            name: record.name,
            seed: record.state.seed,
            stage: record.state.stage,
            disposition: record.state.disposition,
            uncanny: record.state.uncanny,
            persona: record.persona,
            options: dealt,
            ownerId: getOwner(req),
          });
          const chosenDay = applyDaypath(dealt, direction.choiceId, now);
          events.push(chosenDay);
          await repo.appendEvents(record.id, [chosenDay], 'sim');
          // Made things stay (STORY.md §8¾): a makerly chosen day leaves a keepsake.
          if (chosenDay.tag && (DAYPATH_MAKERS as readonly string[]).includes(chosenDay.tag)) {
            await repo.addKeepsake({
              ownerId: getOwner(req),
              creatureId: record.id,
              name: (direction.made ?? 'a small made thing').slice(0, 60),
              tag: chosenDay.tag,
              at: now,
            });
          }
          const manner = Manner.safeParse(direction.manner);
          if (manner.success) {
            record.manner = manner.data;
            await repo.setManner(record.id, manner.data);
          }
        }
      }

      // The deep weave (M-O): a whole-week naming-day that fell inside the gap is
      // remembered — a pure story mark, zero deltas, noticed quietly in the diary.
      if (record.graduatedAt === null && prevSeen != null) {
        // Born-at from the engine's own age (sim-time), not the row's wall clock.
        const bornAt = now - record.state.ageMinutes * 60_000;
        const week = memoryDayIn(bornAt, prevSeen, now);
        if (week != null) {
          const mark = {
            at: now,
            kind: 'memoryDay' as const,
            statDeltas: {},
            dispositionDelta: 0,
            salience: 3,
            tag: `week-${week}`,
          };
          events.push(mark);
          await repo.appendEvents(record.id, [mark], 'sim');
        }
      }

      const mode = events.some((e) => e.salience >= 4) ? 'milestone' : 'peek';
      // Only the top-N memories by salience are sent — keeps the prompt flat (M7).
      const memories = await repo.topMemories(record.id, MAX_MEMORIES);
      const narration = await narrator.narrate(
        {
          name: record.name,
          state: record.state,
          memories,
          ownerId: getOwner(req),
          persona: record.persona,
          // The glass shares one sky today (M-O) — engine-derived, story only.
          weather: weatherFor(now),
        },
        events,
        mode,
      );
      if (narration.newMemories && narration.newMemories.length > 0) {
        await repo.addMemories(
          record.id,
          narration.newMemories.map((m) => ({ at: clock(), text: m.text, salience: m.salience })),
        );
      }
      return res.json({
        ...narration,
        creature: toView(record),
        graduated,
        away,
        needs: needs(record.state),
      });
    }),
  );

  // The museum of made things (STORY.md §8¾): what the shelf kept, most recent first.
  router.get(
    '/keepsakes',
    asyncHandler(async (req, res) => {
      const owner = getOwner(req);
      const rows = await repo.listKeepsakes(owner, 100);
      const recs = await repo.listCreaturesByOwner(owner);
      const nameOf = new Map(recs.map((r) => [r.id, r.name]));
      return res.json({
        keepsakes: rows.map((k) => ({
          id: k.id,
          name: k.name,
          tag: k.tag,
          at: k.at,
          creatureName: nameOf.get(k.creatureId) ?? 'a passing light',
        })),
      });
    }),
  );

  // Lay an ENDED light to rest (STORY.md §7 "Endings leave the shelf"): only an
  // ascended (graduated) or faded (light gone out) creature can be archived — the
  // ceremony's confirm calls this. A living creature answers 409; never a deletion.
  router.post(
    '/creatures/:id/archive',
    asyncHandler(async (req, res) => {
      const owner = getOwner(req);
      const now = clock();
      return serialize(owner, async () => {
        const rec = await repo.getCreature(req.params.id!, owner);
        if (!rec) return res.status(404).json({ error: 'not found' });
        if (!isEnded(preview(rec, now))) {
          return res.status(409).json({ error: 'only an ended light can be laid to rest' });
        }
        // It may have gone out in the dark, unopened: save that ending before the farewell.
        await catchUp(repo, rec, now);
        await repo.archiveCreature(rec.id, owner, now);
        return res.json({ archived: true });
      });
    }),
  );

  // Care.
  router.post(
    '/creatures/:id/interact',
    asyncHandler(async (req, res) => {
      const parsed = InteractRequest.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
      const now = clock();
      return serialize(getOwner(req), async () => {
        const rec = await repo.getCreature(req.params.id!, getOwner(req));
        if (!rec) return res.status(404).json({ error: 'not found' });
        const { record } = await catchUp(repo, rec, now);
        if (record.graduatedAt !== null) {
          return res.status(409).json({ error: 'this creature has graduated' });
        }
        const action = parsed.data.action as InteractAction;
        const { state, events } = interact(record.state, action);
        const updated: CreatureRecord = { ...record, state };
        await repo.saveCreature(updated);
        await repo.appendEvents(updated.id, events, 'user');
        await repo.recordInteraction(updated.id, action, now);
        await repo.addTelemetry([
          { name: 'care_action', anonId: null, userId: getOwner(req), at: now, props: { action } },
        ]);
        return res.json({ creature: toView(updated), events, needs: needs(updated.state) });
      });
    }),
  );

  // The Symposium split — a creature overflowing with Ambra shares its light (M-F).
  router.post(
    '/creatures/:id/multiply',
    asyncHandler(async (req, res) => {
      const owner = getOwner(req);
      const now = clock();
      const split = await serialize(owner, async () => {
        const rec = await repo.getCreature(req.params.id!, owner);
        if (!rec) return { status: 404, error: 'not found' };
        const { record } = await catchUp(repo, rec, now);
        if (isEnded(record) || !canMultiply(record.state)) {
          return { status: 409, error: 'not overflowing yet' };
        }
        // The split needs room too (L4) — overflow keeps; it simply waits for a shelf.
        if (await shelfIsFull(repo, req.user, now)) {
          return {
            status: 403,
            error: 'no room on the shelf — lay a light to rest, or widen it one day ✦',
          };
        }
        const { parent, child } = multiply(record.state);
        const updatedParent: CreatureRecord = { ...record, state: parent };
        await repo.saveCreature(updatedParent);
        const childRec = await repo.createCreature({
          ownerId: owner,
          name: `${record.name}'s half`,
          state: child,
        });
        return { updatedParent, childRec };
      });
      if ('error' in split) return res.status(split.status!).json({ error: split.error });
      const { updatedParent, childRec } = split;
      await repo.markSeen(childRec.id, now);
      childRec.lastSeenAt = now;
      // The other half condenses with its own soulmark — kin, never a copy.
      childRec.persona = await condenseSoul({
        id: childRec.id,
        name: childRec.name,
        seed: childRec.state.seed,
        ownerId: owner,
      });
      await repo.setPersona(childRec.id, childRec.persona);
      return res.status(201).json({
        parent: { ...toView(updatedParent), needs: needs(updatedParent.state) },
        child: { ...toView(childRec), needs: needs(childRec.state) },
      });
    }),
  );

  // Journal feed (paginated).
  router.get(
    '/creatures/:id/journal',
    asyncHandler(async (req, res) => {
      const rec = await repo.getCreature(req.params.id!, getOwner(req));
      if (!rec) return res.status(404).json({ error: 'not found' });
      const limit = pageParam(req.query.limit, 50, 200);
      const offset = pageParam(req.query.offset, 0, 1_000_000);
      const entries = await repo.listJournal(rec.id, limit, offset);
      return res.json({ entries });
    }),
  );

  // The constellation of graduated souls.
  router.get(
    '/creatures/:id/stars',
    asyncHandler(async (req, res) => {
      // Stars are owner-scoped; the :id keeps the URL shape per ARCHITECTURE §7.
      const owner = getOwner(req);
      const rec = await repo.getCreature(req.params.id!, owner);
      if (!rec) return res.status(404).json({ error: 'not found' });
      const stars = await repo.listStars(owner);
      return res.json({ stars });
    }),
  );

  return router;
}
