/**
 * routes/share.ts — sharing & resonance, off-chain (STORY.md §7¾, ARCHITECTURE.md §14).
 * Visits and postcards are PUBLIC capability-token reads (mounted before the auth gate);
 * minting/revoking links, resonance meetings, rehoming, and report/block are owner
 * actions (mounted after auth + CSRF). Share links are scoped, revocable, expiring.
 */

import {
  clamp,
  clampDisposition,
  deriveSeed,
  deriveUncanny,
  mulberry32,
  resonate,
  visitDelta,
  RESONANCE,
  type CreatureState,
  type ResonanceDelta,
} from '@amabo/engine';
import { Router, type Request } from 'express';
import type { Clock } from '../clock.js';
import { newToken } from '../auth/session.js';
import type { CreatureRecord, Repository, ShareKind } from '../repo/types.js';
import { byIp, rateLimit } from '../rateLimit.js';
import { catchUp, isActive, preview } from '../service/catchup.js';
import { serialize } from '../service/serial.js';
import { shelfIsFull } from '../service/shelf.js';

export interface ShareDeps {
  repo: Repository;
  clock: Clock;
  baseUrl: string;
  getOwner: (req: Request) => string | null;
  /** Where share links should open (the web app); falls back to baseUrl. */
  webOrigin?: string;
}

const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Share links are expiring by law (ARCHITECTURE.md §14) — a month at the very most. */
const MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// Visits are public and each one warms the creature and writes rows: plenty for a friend
// looking in, a wall against a script pumping affection.
const VISIT_MAX = 10;
const VISIT_WINDOW_MS = 60 * 60 * 1000;
const RESTING = { error: 'only a living light can be met' };

function applyDelta(state: CreatureState, delta: ResonanceDelta): CreatureState {
  const stats = { ...state.stats };
  for (const key of Object.keys(delta.stats) as (keyof typeof stats)[]) {
    stats[key] = clamp(stats[key] + (delta.stats[key] ?? 0), 0, 100);
  }
  const disposition = clampDisposition(state.disposition + delta.disposition);
  return { ...state, stats, disposition, uncanny: deriveUncanny(disposition) };
}

function isLive(link: { revokedAt: number | null; expiresAt: number }, now: number): boolean {
  return link.revokedAt === null && link.expiresAt > now;
}

/** Public, capability-token reads — no session required. */
export function publicShareRouter(deps: ShareDeps): Router {
  const { repo, clock } = deps;
  const router = Router();

  const visitLimiter = rateLimit({
    windowMs: VISIT_WINDOW_MS,
    max: VISIT_MAX,
    keyOf: byIp,
    clock,
    message: 'the glass is warm already — look in again a little later',
  });

  // A visit: another Light looks in (read-mostly) and gently warms the creature.
  router.post('/visit/:token', visitLimiter, (req, res, next) => {
    void (async () => {
      try {
        const link = await repo.getShareLink(req.params.token!);
        if (!link || link.kind !== 'visit' || !isLive(link, clock())) {
          return res.status(404).json({ error: 'not found' });
        }
        const warmed = await serialize(link.ownerId, async (): Promise<CreatureRecord | null> => {
          const rec = await repo.getCreature(link.creatureId, link.ownerId);
          if (!rec) return null;
          const { record } = await catchUp(repo, rec, clock());
          if (!isActive(record)) return null; // an ended light has no glass to look into
          const next = { ...record, state: applyDelta(record.state, visitDelta()) };
          await repo.saveCreature(next);
          return next;
        });
        if (!warmed) return res.status(404).json({ error: 'not found' });
        await repo.appendEvents(
          warmed.id,
          [{ at: clock(), kind: 'visit', statDeltas: {}, dispositionDelta: 0, salience: 2 }],
          'user',
        );
        // A single optional kind word becomes part of the creature's inner life.
        const word = typeof req.body?.word === 'string' ? req.body.word.slice(0, 140) : null;
        if (word) await repo.addMemories(warmed.id, [{ at: clock(), text: word, salience: 5 }]);

        return res.json({
          creature: {
            name: warmed.name,
            stage: warmed.state.stage,
            uncanny: warmed.state.uncanny,
            ambra: warmed.state.stats.ambra,
          },
          warmed: true,
        });
      } catch (err) {
        next(err);
      }
    })();
  });

  // A postcard: a public, read-only moment. Never exposes account data.
  router.get('/postcard/:token', (req, res, next) => {
    void (async () => {
      try {
        const link = await repo.getShareLink(req.params.token!);
        if (!link || link.kind !== 'postcard' || !isLive(link, clock())) {
          return res.status(404).json({ error: 'not found' });
        }
        const stored = await repo.getCreature(link.creatureId, link.ownerId);
        if (!stored) return res.status(404).json({ error: 'not found' });
        const rec = preview(stored, clock());
        return res.json({
          name: rec.name,
          stage: rec.state.stage,
          uncanny: rec.state.uncanny,
          graduated: rec.graduatedAt !== null,
        });
      } catch (err) {
        next(err);
      }
    })();
  });

  return router;
}

/** Owner actions — require a session + CSRF (applied by the app before mounting). */
export function authedShareRouter(deps: ShareDeps): Router {
  const { repo, clock, baseUrl, getOwner } = deps;
  const linkBase = deps.webOrigin ?? baseUrl;
  const router = Router();

  // Mint a scoped, revocable, expiring share link.
  router.post('/creatures/:id/share', (req, res, next) => {
    void (async () => {
      try {
        const owner = getOwner(req);
        const rec = await repo.getCreature(req.params.id!, owner);
        if (!rec) return res.status(404).json({ error: 'not found' });
        const kind = req.body?.kind as ShareKind;
        if (kind !== 'visit' && kind !== 'meet' && kind !== 'postcard' && kind !== 'gather') {
          return res.status(400).json({ error: 'invalid share kind' });
        }
        const asked = Number(req.body?.ttlMinutes) * 60_000;
        const ttl = asked > 0 ? Math.min(asked, MAX_TTL_MS) : DEFAULT_TTL_MS;
        const link = await repo.createShareLink({
          creatureId: rec.id,
          ownerId: owner,
          kind,
          token: newToken(),
          expiresAt: clock() + ttl,
        });
        // Open in the web app's public viewer (not the raw JSON API endpoint).
        const url = `${linkBase}/look/${link.token}?k=${kind}`;
        return res.status(201).json({ token: link.token, kind, expiresAt: link.expiresAt, url });
      } catch (err) {
        next(err);
      }
    })();
  });

  router.delete('/share/:token', (req, res, next) => {
    void (async () => {
      try {
        const ok = await repo.revokeShareLink(req.params.token!, getOwner(req), clock());
        if (!ok) return res.status(404).json({ error: 'not found' });
        return res.json({ revoked: true });
      } catch (err) {
        next(err);
      }
    })();
  });

  // The same settling time as a duet at home: a pass is a gift, not a pump.
  const meetLimiter = rateLimit({
    windowMs: RESONANCE.pairCooldownMinutes * 60_000,
    max: 1,
    keyOf: (req) => `${req.params.id}:${String(req.body?.token ?? '')}`,
    clock,
    message: 'they have just met — let it settle',
  });

  // A resonance meeting: my creature meets another via its owner's 'meet' token.
  router.post('/creatures/:id/meet', meetLimiter, (req, res, next) => {
    void (async () => {
      try {
        const owner = getOwner(req);
        const mine = await repo.getCreature(req.params.id!, owner);
        if (!mine) return res.status(404).json({ error: 'not found' });
        const link = await repo.getShareLink(String(req.body?.token ?? ''));
        if (!link || link.kind !== 'meet' || !isLive(link, clock())) {
          return res.status(404).json({ error: 'meeting not found' });
        }
        // A block (either way) closes the door — answered as 404, never "you are blocked".
        if (owner && link.ownerId && (await repo.blockedBetween(owner, link.ownerId))) {
          return res.status(404).json({ error: 'meeting not found' });
        }
        if (link.creatureId === mine.id)
          return res.status(400).json({ error: 'a creature cannot meet itself' });

        return await serialize([owner, link.ownerId], async () => {
          const a0 = await repo.getCreature(mine.id, owner);
          const b0 = await repo.getCreature(link.creatureId, link.ownerId);
          if (!a0 || !b0) return res.status(404).json({ error: 'meeting not found' });
          const now = clock();
          const a = (await catchUp(repo, a0, now)).record;
          const b = (await catchUp(repo, b0, now)).record;
          if (!isActive(a) || !isActive(b)) return res.status(409).json(RESTING);
          const rng = mulberry32(deriveSeed(a.state.seed, b.state.seed));
          const { events, deltasA, deltasB } = resonate(a.state, b.state, rng);

          await repo.saveCreature({ ...a, state: applyDelta(a.state, deltasA) });
          await repo.saveCreature({ ...b, state: applyDelta(b.state, deltasB) });
          await repo.appendEvents(a.id, events, 'sim');
          await repo.appendEvents(b.id, events, 'sim');
          return res.json({ result: events[0]?.tag, events });
        });
      } catch (err) {
        next(err);
      }
    })();
  });

  // A meeting between two of your OWN creatures — a duet within one Amarium (M-H).
  // A harmony hangs a THIN thread in the friendship sky and must settle before the
  // same pair meets again (M-I) — the disposition pull is a gift, not a pump.
  router.post('/creatures/:id/meet/:otherId', (req, res, next) => {
    void (async () => {
      try {
        const owner = getOwner(req);
        if (req.params.id === req.params.otherId) {
          return res.status(400).json({ error: 'a creature cannot meet itself' });
        }
        return await serialize(owner, async () => {
          const a0 = await repo.getCreature(req.params.id!, owner);
          const b0 = await repo.getCreature(req.params.otherId!, owner);
          if (!a0 || !b0) return res.status(404).json({ error: 'not found' });

          const now = clock();
          const bonds = await repo.listBonds(owner, a0.id);
          const prior = bonds.find(
            (x) =>
              (x.creatureA === a0.id && x.creatureB === b0.id) ||
              (x.creatureA === b0.id && x.creatureB === a0.id),
          );
          if (prior && now - prior.lastMetAt < RESONANCE.pairCooldownMinutes * 60_000) {
            return res.status(429).json({ error: 'they have just met — let it settle' });
          }

          const a = (await catchUp(repo, a0, now)).record;
          const b = (await catchUp(repo, b0, now)).record;
          if (!isActive(a) || !isActive(b)) return res.status(409).json(RESTING);
          const rng = mulberry32(deriveSeed(a.state.seed, b.state.seed));
          const { events, deltasA, deltasB } = resonate(a.state, b.state, rng);

          await repo.saveCreature({ ...a, state: applyDelta(a.state, deltasA) });
          await repo.saveCreature({ ...b, state: applyDelta(b.state, deltasB) });
          await repo.appendEvents(a.id, events, 'sim');
          await repo.appendEvents(b.id, events, 'sim');
          if (events[0]?.tag === 'harmony') {
            await repo.recordBonds(
              owner,
              [{ a: a.id, b: b.id, strength: RESONANCE.bondStrength }],
              now,
            );
          }
          return res.json({ result: events[0]?.tag ?? 'harmony', names: [a.name, b.name] });
        });
      } catch (err) {
        next(err);
      }
    })();
  });

  // The accept inbox: pending rehomes addressed to me.
  router.get('/rehomes/incoming', (req, res, next) => {
    void (async () => {
      try {
        const owner = getOwner(req);
        if (!owner) return res.status(401).json({ error: 'authentication required' });
        return res.json({ incoming: await repo.listIncomingRehomes(owner) });
      } catch (err) {
        next(err);
      }
    })();
  });

  // Rehoming: a deliberate, two-sided act of entrusting — addressed by email. The sender
  // confirms by initiating; ownership only moves once the recipient accepts (confirm).
  router.post('/creatures/:id/rehome', (req, res, next) => {
    void (async () => {
      try {
        const owner = getOwner(req);
        const rec = await repo.getCreature(req.params.id!, owner);
        if (!rec || !owner) return res.status(404).json({ error: 'not found' });
        const toEmail = String(req.body?.toEmail ?? '').trim();
        if (!toEmail) return res.status(400).json({ error: 'a recipient email is required' });
        const recipient = await repo.getUserByEmail(toEmail);
        if (!recipient) return res.status(404).json({ error: 'no Light with that email yet' });
        if (recipient.id === owner)
          return res.status(400).json({ error: 'you already keep this one' });
        if (!isActive(preview(rec, clock())))
          return res.status(409).json({ error: 'only a living light can be entrusted' });
        // Blocked either way reads the same as no such Light: a block is never revealed.
        if (await repo.blockedBetween(owner, recipient.id))
          return res.status(404).json({ error: 'no Light with that email yet' });
        const rehome = await repo.initiateRehome({
          creatureId: rec.id,
          fromUserId: owner,
          toUserId: recipient.id,
          fromConfirmedAt: clock(),
          at: clock(),
        });
        return res.status(201).json({ rehome });
      } catch (err) {
        next(err);
      }
    })();
  });

  router.post('/rehome/:id/confirm', (req, res, next) => {
    void (async () => {
      try {
        const owner = getOwner(req);
        if (!owner) return res.status(404).json({ error: 'not found' });
        const offer = await repo.getRehome(req.params.id!);
        if (!offer) return res.status(404).json({ error: 'not found' });
        return await serialize([owner, offer.fromUserId], async () => {
          // A gift needs a place to stand; the offer keeps until there is one.
          if (offer.toUserId === owner && (await shelfIsFull(repo, req.user, clock()))) {
            return res
              .status(403)
              .json({ error: 'no room on the shelf — lay a light to rest to make room ✦' });
          }
          const rehome = await repo.confirmRehome(offer.id, owner, clock());
          if (!rehome) return res.status(404).json({ error: 'not found' });
          return res.json({ rehome });
        });
      } catch (err) {
        next(err);
      }
    })();
  });

  // Safety surfaces.
  router.post('/report', (req, res, next) => {
    void (async () => {
      try {
        const owner = getOwner(req);
        await repo.addReport(
          owner ?? 'anon',
          String(req.body?.subject ?? '').slice(0, 200),
          typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 2000) : null,
          clock(),
        );
        return res.status(201).json({ reported: true });
      } catch (err) {
        next(err);
      }
    })();
  });

  router.post('/block', (req, res, next) => {
    void (async () => {
      try {
        const owner = getOwner(req);
        if (!owner) return res.status(401).json({ error: 'authentication required' });
        const blockedUserId = String(req.body?.blockedUserId ?? '');
        // An unknown id answers the same as a known one: never say who exists.
        if (await repo.getUserById(blockedUserId))
          await repo.addBlock(owner, blockedUserId, clock());
        return res.status(201).json({ blocked: true });
      } catch (err) {
        next(err);
      }
    })();
  });

  return router;
}
