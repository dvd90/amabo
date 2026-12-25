import { SLOTS } from '@amabo/shared';
import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../app.js';
import { FakeAuthProvider } from '../auth/provider.js';
import type { BillingPort, StripeEvent } from '../billing/port.js';
import { localNarrator } from '../narrate/port.js';
import { InMemoryRepository } from '../repo/memory.js';

/** A stand-in till: signature 'good:<json>' verifies; anything else is refused. */
function fakeBilling(over: Partial<BillingPort> = {}): BillingPort {
  return {
    async createCheckout(email, userId) {
      return { url: `https://checkout.test/${userId}?email=${encodeURIComponent(email)}` };
    },
    async createPortal(customerId) {
      return { url: `https://portal.test/${customerId}` };
    },
    async deleteCustomer() {},
    verifyWebhook(payload, signature) {
      if (signature !== 'good') return null;
      return JSON.parse(payload) as StripeEvent;
    },
    ...over,
  };
}

function setup(billing?: BillingPort) {
  const repo = new InMemoryRepository();
  const app = createApp({
    repo,
    clock: () => 1_000_000,
    seed: () => 1,
    narrator: localNarrator,
    authProvider: new FakeAuthProvider(),
    cookieSecure: false,
    baseUrl: 'http://localhost',
    billing,
  });
  return { repo, app };
}

async function login(app: Express, code: string) {
  const agent = request.agent(app);
  const start = await agent.get('/auth/google');
  const state = new URL(start.headers.location!).searchParams.get('state') ?? '';
  await agent.get('/auth/callback').query({ code, state });
  const me = await agent.get('/me');
  return { agent, csrf: me.body.csrfToken as string, userId: me.body.user.id as string };
}

function completedEvent(id: string, userId: string): string {
  return JSON.stringify({
    id,
    type: 'checkout.session.completed',
    data: { object: { client_reference_id: userId, customer: 'cus_1' } },
  });
}

describe('the till (L5) — checkout, webhook, and what the Lantern buys', () => {
  it('is politely closed when Stripe is not configured (503)', async () => {
    const { app } = setup();
    const u = await login(app, 'keeper');
    const res = await u.agent.post('/billing/checkout').set('x-csrf-token', u.csrf).send({});
    expect(res.status).toBe(503);
  });

  it('opens a checkout for the signed-in Light', async () => {
    const { app } = setup(fakeBilling());
    const u = await login(app, 'keeper');
    const res = await u.agent.post('/billing/checkout').set('x-csrf-token', u.csrf).send({});
    expect(res.status).toBe(200);
    expect(res.body.url).toContain(u.userId);
  });

  it('a verified webhook lights the Lantern; a bad signature never does', async () => {
    const { app } = setup(fakeBilling());
    const u = await login(app, 'keeper');

    const bad = await request(app)
      .post('/billing/webhook')
      .set('stripe-signature', 'forged')
      .set('content-type', 'application/json')
      .send(completedEvent('evt_1', u.userId));
    expect(bad.status).toBe(400);
    expect((await u.agent.get('/me')).body.user.entitlements.tier).toBe('free');

    const ok = await request(app)
      .post('/billing/webhook')
      .set('stripe-signature', 'good')
      .set('content-type', 'application/json')
      .send(completedEvent('evt_1', u.userId));
    expect(ok.status).toBe(200);
    expect((await u.agent.get('/me')).body.user.entitlements.tier).toBe('lantern');
  });

  it('webhooks are idempotent: the same event id lands once', async () => {
    const { repo, app } = setup(fakeBilling());
    const u = await login(app, 'keeper');
    for (let i = 0; i < 3; i++) {
      await request(app)
        .post('/billing/webhook')
        .set('stripe-signature', 'good')
        .set('content-type', 'application/json')
        .send(completedEvent('evt_same', u.userId));
    }
    const user = await repo.getUserById(u.userId);
    expect(user?.entitlements.tier).toBe('lantern');
    // A later cancellation still lands (different id) — replay of evt_same cannot resurrect it.
    await request(app)
      .post('/billing/webhook')
      .set('stripe-signature', 'good')
      .set('content-type', 'application/json')
      .send(
        JSON.stringify({
          id: 'evt_cancel',
          type: 'customer.subscription.deleted',
          data: { object: { customer: 'cus_1' } },
        }),
      );
    expect((await repo.getUserById(u.userId))?.entitlements.tier).toBe('free');
    await request(app)
      .post('/billing/webhook')
      .set('stripe-signature', 'good')
      .set('content-type', 'application/json')
      .send(completedEvent('evt_same', u.userId));
    expect((await repo.getUserById(u.userId))?.entitlements.tier).toBe('free');
  });

  it('the Lantern widens the shelf: eight lights, then the same kind refusal', async () => {
    const { app } = setup(fakeBilling());
    const u = await login(app, 'keeper');
    await request(app)
      .post('/billing/webhook')
      .set('stripe-signature', 'good')
      .set('content-type', 'application/json')
      .send(completedEvent('evt_up', u.userId));

    for (let i = 0; i < SLOTS.lantern; i++) {
      const r = await u.agent
        .post('/creatures')
        .set('x-csrf-token', u.csrf)
        .send({ name: `P${i}` });
      expect(r.status).toBe(201);
    }
    const ninth = await u.agent
      .post('/creatures')
      .set('x-csrf-token', u.csrf)
      .send({ name: 'One too many' });
    expect(ninth.status).toBe(403);
    expect(ninth.body.error).toMatch(/shelf/);
  });

  it('the portal opens only for a Light the till knows', async () => {
    const { repo, app } = setup(fakeBilling());
    const u = await login(app, 'keeper');
    expect((await u.agent.get('/billing/portal')).status).toBe(404);
    await request(app)
      .post('/billing/webhook')
      .set('stripe-signature', 'good')
      .set('content-type', 'application/json')
      .send(completedEvent('evt_up', u.userId));
    void repo;
    const res = await u.agent.get('/billing/portal');
    expect(res.status).toBe(200);
    expect(res.body.url).toContain('cus_1');
  });
});

describe('the till keeps its promises when things go wrong', () => {
  const hook = (app: Express, body: string) =>
    request(app)
      .post('/billing/webhook')
      .set('stripe-signature', 'good')
      .set('content-type', 'application/json')
      .send(body);

  it('a payment whose write failed is granted on Stripe’s retry', async () => {
    const { repo, app } = setup(fakeBilling());
    const u = await login(app, 'payer');
    const event = completedEvent('evt_retry', u.userId);

    vi.spyOn(repo, 'setEntitlements').mockRejectedValueOnce(new Error('db blinked'));
    expect((await hook(app, event)).status).toBe(500);
    expect((await repo.getUserById(u.userId))?.entitlements.tier).toBe('free');

    expect((await hook(app, event)).status).toBe(200);
    expect((await repo.getUserById(u.userId))?.entitlements.tier).toBe('lantern');
  });

  it('a lit Light is shown their Lantern, never a second checkout', async () => {
    const createCheckout = vi.fn();
    const { app } = setup(fakeBilling({ createCheckout }));
    const u = await login(app, 'payer');
    await hook(app, completedEvent('evt_1', u.userId));
    const res = await u.agent.post('/billing/checkout').set('x-csrf-token', u.csrf).send({});
    expect(res.body.url).toContain('portal.test/cus_1');
    expect(createCheckout).not.toHaveBeenCalled();
  });

  it('reads the renewal date from the subscription item (newer Stripe API versions)', async () => {
    const { repo, app } = setup(fakeBilling());
    const u = await login(app, 'payer');
    await hook(app, completedEvent('evt_1', u.userId));
    const object = {
      customer: 'cus_1',
      status: 'active',
      items: { data: [{ current_period_end: 1_900_000_000 }] },
    };
    await hook(
      app,
      JSON.stringify({ id: 'evt_2', type: 'customer.subscription.updated', data: { object } }),
    );
    expect((await repo.getUserById(u.userId))?.entitlements.renewsAt).toBe(1_900_000_000_000);
  });

  it('deleting an account ends its subscription first — or deletes nothing', async () => {
    const deleteCustomer = vi.fn().mockRejectedValueOnce(new Error('stripe is down'));
    const { repo, app } = setup(fakeBilling({ deleteCustomer }));
    const u = await login(app, 'leaver');
    await hook(app, completedEvent('evt_1', u.userId));
    const leave = () =>
      u.agent.delete('/me').set('x-csrf-token', u.csrf).send({ confirm: 'leaver@example.com' });

    expect((await leave()).status).toBe(502);
    expect(await repo.getUserById(u.userId)).not.toBeNull();

    expect((await leave()).status).toBe(204);
    expect(deleteCustomer).toHaveBeenLastCalledWith('cus_1');
    expect(await repo.getUserById(u.userId)).toBeNull();
  });
});
