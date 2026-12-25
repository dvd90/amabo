/**
 * contract.test.ts — both repositories must keep the same promises. The in-memory one
 * backs every route test, so anything true there and false in Postgres is a bug nobody
 * would see. Postgres here is PGlite (real Postgres, in-process) with the real
 * migrations applied, so schema drift fails here too.
 */

import { PGlite } from '@electric-sql/pglite';
import { condenseMote } from '@amabo/engine';
import { SLOTS } from '@amabo/shared';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { FakeAuthProvider } from '../auth/provider.js';
import * as schema from '../db/schema.js';
import { localNarrator } from '../narrate/port.js';
import { catchUp } from '../service/catchup.js';
import { DrizzleRepository } from './drizzle.js';
import { InMemoryRepository } from './memory.js';
import type { CreatureRecord, Repository } from './types.js';

const T0 = 1_800_000_000_000;
const HOUR = 3_600_000;

const pg = new PGlite();
const db = drizzle(pg, { schema });
beforeAll(() =>
  migrate(db, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) }),
);
const servers: Server[] = [];
afterAll(async () => {
  for (const s of servers) s.close();
  await pg.close();
});

const repos: [string, () => Repository][] = [
  ['memory', () => new InMemoryRepository()],
  ['postgres', () => new DrizzleRepository(db)],
];

let n = 0;
const light = (repo: Repository) => {
  const who = `light-${++n}`;
  return repo.upsertUser({
    provider: 'fake',
    subject: who,
    email: `${who}@example.com`,
    displayName: who,
    emailVerified: true,
  });
};
const mote = (repo: Repository, ownerId: string, name = 'Pip') =>
  repo.createCreature({ ownerId, name, state: condenseMote(7, T0) });

/** One hour from ascending. */
async function nearlyAscended(repo: Repository, ownerId: string): Promise<CreatureRecord> {
  const rec = await mote(repo, ownerId, 'Lumen');
  const stats = {
    ambra: 100,
    energy: 90,
    cleanliness: 100,
    health: 100,
    affection: 100,
    security: 100,
  };
  const next = {
    ...rec,
    state: { ...rec.state, stage: 'bloom' as const, disposition: 95, ageMinutes: 50_000, stats },
  };
  await repo.saveCreature(next);
  return next;
}

describe.each(repos)('repository contract — %s', (_name, make) => {
  it('scopes a creature to its owner, and an impossible id is simply absent', async () => {
    const repo = make();
    const [a, b] = [await light(repo), await light(repo)];
    const rec = await mote(repo, a.id);
    expect((await repo.getCreature(rec.id, a.id))?.name).toBe('Pip');
    expect(await repo.getCreature(rec.id, b.id)).toBeNull();
    expect(await repo.getCreature('not-a-uuid', a.id)).toBeNull();
    expect(await repo.getRehome('not-a-uuid')).toBeNull();
    expect(await repo.getGathering('not-a-uuid', a.id)).toBeNull();
    expect(await repo.getUserById('not-a-uuid')).toBeNull();
  });

  it('two readers of one gap commit it once: one star, one set of events', async () => {
    const repo = make();
    const u = await light(repo);
    const rec = await nearlyAscended(repo, u.id);
    const both = await Promise.all([catchUp(repo, rec, T0 + HOUR), catchUp(repo, rec, T0 + HOUR)]);
    expect(both.filter((r) => r.graduated)).toHaveLength(1);
    expect(both.every((r) => r.record.graduatedAt !== null)).toBe(true);
    expect(await repo.listStars(u.id)).toHaveLength(1);
    const journal = await repo.listJournal(rec.id, 200, 0);
    expect(journal.filter((e) => e.kind === 'graduation')).toHaveLength(1);
  });

  it('a stale offer cannot take a creature its sender no longer keeps', async () => {
    const repo = make();
    const [a, b, c] = [await light(repo), await light(repo), await light(repo)];
    const rec = await mote(repo, a.id);
    const offer = (toUserId: string) =>
      repo.initiateRehome({
        creatureId: rec.id,
        fromUserId: a.id,
        toUserId,
        fromConfirmedAt: T0,
        at: T0,
      });
    const toB = await offer(b.id);
    const toC = await offer(c.id);
    expect((await repo.confirmRehome(toC.id, c.id, T0))?.status).toBe('completed');

    expect(await repo.listIncomingRehomes(b.id)).toHaveLength(0);
    expect(await repo.confirmRehome(toB.id, b.id, T0)).toBeNull();
    expect((await repo.getCreature(rec.id, c.id))?.id).toBe(rec.id);
  });

  it('a stripe event counts as seen only once it is marked', async () => {
    const repo = make();
    const id = `evt_${++n}`;
    expect(await repo.hasStripeEvent(id)).toBe(false);
    await repo.markStripeEventSeen(id, T0);
    await repo.markStripeEventSeen(id, T0);
    expect(await repo.hasStripeEvent(id)).toBe(true);
  });

  it('a device is forgotten only by the Light it belongs to', async () => {
    const repo = make();
    const [a, b] = [await light(repo), await light(repo)];
    const endpoint = `https://push.test/${++n}`;
    await repo.addPushSubscription({ userId: a.id, endpoint, p256dh: 'p', auth: 'a' });
    const mine = async () =>
      (await repo.listPushSubscriptions()).some((s) => s.endpoint === endpoint);
    await repo.deletePushSubscription(endpoint, b.id);
    expect(await mine()).toBe(true);
    await repo.deletePushSubscription(endpoint, a.id);
    expect(await mine()).toBe(false);
  });

  it('forgets a Light completely, whatever they left behind', async () => {
    const repo = make();
    const [a, b] = [await light(repo), await light(repo)];
    const [x, y] = [await mote(repo, a.id, 'X'), await mote(repo, a.id, 'Y')];
    await repo.createSession(a.id, 'csrf', T0 + HOUR);
    await repo.addMemories(x.id, [{ at: T0, text: 'warm', salience: 3 }]);
    await repo.recordInteraction(x.id, 'feed', T0);
    await repo.recordBonds(a.id, [{ a: x.id, b: y.id, strength: 1 }], T0);
    await repo.upsertStanding(a.id, x.id, y.id, 'warm', 'friends', T0);
    await repo.createLetter({
      ownerId: a.id,
      fromCreature: x.id,
      toCreature: y.id,
      at: T0,
      text: 'hi',
    });
    await repo.addKeepsake({
      ownerId: a.id,
      creatureId: x.id,
      name: 'a door',
      tag: 'made',
      at: T0,
    });
    await repo.addBlock(a.id, b.id, T0);
    await repo.addBlock(b.id, a.id, T0);
    await repo.addReport(a.id, 'x', 'spam', T0);
    await repo.initiateRehome({
      creatureId: x.id,
      fromUserId: a.id,
      toUserId: b.id,
      fromConfirmedAt: T0,
      at: T0,
    });
    await repo.createShareLink({
      creatureId: x.id,
      ownerId: a.id,
      kind: 'visit',
      token: `t${++n}`,
      expiresAt: T0,
    });
    await repo.addPushSubscription({
      userId: a.id,
      endpoint: `https://push.test/${++n}`,
      p256dh: 'p',
      auth: 'a',
    });
    await repo.addTelemetry([{ name: 'peek', anonId: null, userId: a.id, at: T0, props: null }]);

    await repo.deleteUser(a.id);
    expect(await repo.getUserById(a.id)).toBeNull();
    expect(await repo.listCreaturesByOwner(a.id)).toHaveLength(0);
    expect(await repo.countTelemetry('peek', { since: 0, userId: a.id })).toBe(0);
    expect(await repo.getUserById(b.id)).not.toBeNull();
  });
});

describe.each(repos)('the API at its edges — %s', (_name, make) => {
  async function signedIn() {
    const app = createApp({
      repo: make(),
      clock: () => T0,
      seed: () => 1,
      narrator: localNarrator,
      authProvider: new FakeAuthProvider(),
      cookieSecure: false,
      baseUrl: 'http://localhost',
    });
    // One listening server: supertest otherwise opens and closes one per request, which
    // resets requests that are deliberately in flight together.
    const server = app.listen(0);
    servers.push(server);
    const agent = request.agent(server);
    const start = await agent.get('/auth/google');
    const state = new URL(start.headers.location!).searchParams.get('state') ?? '';
    await agent.get('/auth/callback').query({ code: `edge-${++n}`, state });
    const csrf = (await agent.get('/me')).body.csrfToken as string;
    return {
      app,
      agent,
      post: (p: string, b: object) => agent.post(p).set('x-csrf-token', csrf).send(b),
    };
  }

  it('answers bad input with a 4xx, never a 500', async () => {
    const { app, agent, post } = await signedIn();
    const id = (await post('/creatures', { name: 'Pip' })).body.id as string;

    expect((await agent.get('/creatures/nope')).status).toBe(404);
    expect((await post('/rehome/nope/confirm', {})).status).toBe(404);
    expect((await agent.get('/symposium/nope')).status).toBe(404);
    expect((await agent.get(`/creatures/${id}/journal?limit=abc&offset=-4`)).status).toBe(200);
    expect((await agent.get(`/creatures/${id}/journal?limit=1.5`)).status).toBe(200);
    expect(
      (await post(`/creatures/${id}/share`, { kind: 'visit', ttlMinutes: 1e300 })).status,
    ).toBe(201);
    expect((await post('/report', { subject: 'x', reason: { a: 1 } })).status).toBe(201);
    expect((await post('/block', { blockedUserId: 'nope' })).status).toBe(201);
    const nul = await post('/creatures', { name: 'P\u0000p' });
    expect(nul.status).toBeLessThan(500);

    const broken = await request(app).post('/auth/email').type('json').send('{bad');
    expect(broken.status).toBe(400);
    expect((await request(app).get('/health').set('cookie', 'x=%E0%A4%A')).status).toBe(200);
  });

  it('requests landing together cannot overfill the shelf', async () => {
    const { post } = await signedIn();
    const tries = Array.from({ length: SLOTS.free + 2 }, (_, i) =>
      post('/creatures', { name: `M${i}` }),
    );
    const results = await Promise.all(tries);
    expect(results.filter((r) => r.status === 201).length).toBe(SLOTS.free);
  });
});
