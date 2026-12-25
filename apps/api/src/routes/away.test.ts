import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../app.js';
import { FakeAuthProvider } from '../auth/provider.js';
import type { NarrateContext } from '../narrate/port.js';
import { LETHE_STEPS, type SimEvent } from '@amabo/engine';
import { InMemoryRepository } from '../repo/memory.js';

const HOUR = 3_600_000;

/** A shelf with one light, plus a record of every event the narrator was handed. */
async function setup() {
  const repo = new InMemoryRepository();
  let now = 1_000_000;
  const heard: SimEvent[][] = [];
  const app = createApp({
    repo,
    clock: () => now,
    seed: () => 1,
    narrator: {
      narrate: async (_ctx: NarrateContext, events: SimEvent[]) => {
        heard.push([...events]);
        return { journal: 'a day', mood: 'calm' };
      },
    },
    authProvider: new FakeAuthProvider(),
    cookieSecure: false,
    baseUrl: 'http://localhost',
  });
  const agent = request.agent(app);
  const start = await agent.get('/auth/google');
  const state = new URL(start.headers.location!).searchParams.get('state') ?? '';
  await agent.get('/auth/callback').query({ code: 'light', state });
  const me = await agent.get('/me');
  const csrf = me.body.csrfToken as string;
  const userId = me.body.user.id as string;
  const post = (path: string, body: object = {}) =>
    agent.post(path).set('x-csrf-token', csrf).send(body);
  const id = (await post('/creatures', { name: 'Pip' })).body.id as string;
  return { repo, agent, post, id, userId, heard, tick: (ms: number) => (now += ms) };
}

describe('the magic beat (STORY.md §2) survives the walk through the dashboard', () => {
  it('opening a light after the roster loaded still tells what happened in the dark', async () => {
    const s = await setup();
    s.tick(30 * HOUR);
    // What the app really does: the roster (and its glance) load first, then a card is opened.
    await s.agent.get('/creatures');
    await s.agent.get('/chronicle/pulse');
    const peek = await s.post(`/creatures/${s.id}/peek`);

    expect(peek.body.away.deltas.ambra).toBeLessThan(0);
    expect(s.heard.at(-1)!.some((e) => e.kind === 'fellAsleep' || e.kind === 'ambient')).toBe(true);
  });

  it('a light that ascended in the dark still gets its ceremony', async () => {
    const s = await setup();
    const rec = (await s.repo.getCreature(s.id, s.userId))!;
    await s.repo.saveCreature({
      ...rec,
      state: {
        ...rec.state,
        stage: 'bloom',
        disposition: 95,
        ageMinutes: 5000,
        stats: { ...rec.state.stats, ambra: 100, security: 100, affection: 100 },
      },
    });
    s.tick(HOUR);
    await s.agent.get('/creatures');
    const peek = await s.post(`/creatures/${s.id}/peek`);
    expect(peek.body.graduated?.name).toBe('Pip');
    expect(await s.repo.listStars(s.userId)).toHaveLength(1);
  });

  it('a light that went out in the dark can be let go straight from the roster', async () => {
    const s = await setup();
    // Almost forgotten already: the last of the Lethe steps pass while nobody looks.
    const rec = (await s.repo.getCreature(s.id, s.userId))!;
    await s.repo.saveCreature({
      ...rec,
      state: {
        ...rec.state,
        disposition: -100,
        stats: { ...rec.state.stats, ambra: 0, affection: 0, security: 0 },
        careHistory: { ...rec.state.careHistory, neglectedSteps: LETHE_STEPS - 1 },
      },
    });
    s.tick(HOUR);
    const roster = await s.agent.get('/creatures');
    expect(roster.body.creatures[0].state.alive).toBe(false);
    expect((await s.post(`/creatures/${s.id}/archive`)).status).toBe(200);
  });
});
