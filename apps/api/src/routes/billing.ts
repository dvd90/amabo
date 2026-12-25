/**
 * routes/billing.ts — the till (LAUNCH_PLAN.md L5). Two small surfaces:
 *
 *  - authed: POST /billing/checkout (open a Keeper's Lantern subscription) and
 *    GET /billing/portal (manage/cancel) — both just mint hosted-page URLs;
 *  - public: POST /billing/webhook — signature-verified, idempotent by event id,
 *    and the ONLY writer of entitlements. Gates read the tier; nothing reads Stripe.
 *
 * With no BillingPort configured the till is politely closed (503) and the game is
 * simply free — nothing else changes. The soul is out of scope by construction:
 * entitlements touch the shelf and the voice, never souring/illness/death/redemption.
 */

import express, { Router, type Request, type Response } from 'express';
import type { Clock } from '../clock.js';
import type { BillingPort } from '../billing/port.js';
import { noopLogger, type Logger } from '../logger.js';
import type { Repository } from '../repo/types.js';

export interface BillingDeps {
  repo: Repository;
  clock: Clock;
  billing?: BillingPort;
  /** Where hosted pages return to (the web app). */
  webOrigin: string;
  /** Money moves silently otherwise — the till says what it did and what it refused. */
  logger?: Logger;
}

/** Authed till surfaces (mounted behind requireAuth + requireCsrf). */
export function billingRouter(deps: BillingDeps): Router {
  const { billing, webOrigin } = deps;
  const router = Router();

  router.post('/billing/checkout', (req: Request, res: Response, next) => {
    void (async () => {
      try {
        if (!billing) return res.status(503).json({ error: 'the till is not open yet' });
        const customerId = req.user!.stripeCustomerId;
        // Already lit: a second checkout would charge twice. Show the one they have.
        if (customerId && req.user!.entitlements.tier === 'lantern') {
          return res.json(await billing.createPortal(customerId, `${webOrigin}/`));
        }
        const { url } = await billing.createCheckout(
          req.user!.email,
          req.user!.id,
          {
            successUrl: `${webOrigin}/?lantern=lit`,
            cancelUrl: `${webOrigin}/?lantern=unlit`,
          },
          customerId,
        );
        return res.json({ url });
      } catch (err) {
        next(err);
      }
    })();
  });

  router.get('/billing/portal', (req: Request, res: Response, next) => {
    void (async () => {
      try {
        if (!billing) return res.status(503).json({ error: 'the till is not open yet' });
        const customerId = req.user!.stripeCustomerId;
        if (!customerId) return res.status(404).json({ error: 'no lantern to manage' });
        const { url } = await billing.createPortal(customerId, `${webOrigin}/`);
        return res.json({ url });
      } catch (err) {
        next(err);
      }
    })();
  });

  return router;
}

/** The webhook — PUBLIC, raw-bodied (the signature covers the exact bytes). */
export function billingWebhookRouter(deps: BillingDeps): Router {
  const { repo, clock, billing } = deps;
  const log = deps.logger ?? noopLogger;
  const router = Router();

  router.post(
    '/billing/webhook',
    express.raw({ type: () => true }),
    (req: Request, res: Response, next) => {
      void (async () => {
        try {
          if (!billing) return res.status(503).json({ error: 'the till is not open yet' });
          const payload = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
          const event = billing.verifyWebhook(
            payload,
            String(req.headers['stripe-signature'] ?? ''),
            clock(),
          );
          if (!event) {
            // Either Stripe's key rotated, the wrong STRIPE_WEBHOOK_SECRET is set, or
            // someone is knocking who is not Stripe. Worth a line every time.
            log.warn('stripe webhook rejected: bad signature');
            return res.status(400).json({ error: 'bad signature' });
          }

          // Idempotent: replays are acknowledged no-ops. The id is marked only AFTER the
          // write below lands — a failure answers 500 and Stripe's retry gets a real try.
          if (await repo.hasStripeEvent(event.id)) {
            return res.json({ received: true, replay: true });
          }

          const obj = event.data.object;
          if (event.type === 'checkout.session.completed') {
            const userId = String(obj['client_reference_id'] ?? '');
            const customer = String(obj['customer'] ?? '');
            if (userId) {
              await repo.setEntitlements(
                userId,
                { tier: 'lantern', renewsAt: null },
                customer || undefined,
              );
              log.info('lantern lit (checkout completed)', { userId });
            } else {
              // A paid checkout we cannot attribute — this loses a customer's upgrade.
              log.error('checkout completed WITHOUT client_reference_id — cannot grant lantern', {
                eventId: event.id,
              });
            }
          } else if (event.type === 'customer.subscription.updated') {
            const user = await repo.getUserByStripeCustomer(String(obj['customer'] ?? ''));
            if (user) {
              const status = String(obj['status'] ?? '');
              const lit = status === 'active' || status === 'trialing';
              // Newer Stripe API versions carry the period on the item, not the subscription.
              const items = obj['items'] as
                | { data?: { current_period_end?: number }[] }
                | undefined;
              const end = Number(obj['current_period_end'] ?? items?.data?.[0]?.current_period_end);
              await repo.setEntitlements(user.id, {
                tier: lit ? 'lantern' : 'free',
                renewsAt: lit && Number.isFinite(end) ? end * 1000 : null,
              });
              log.info('subscription updated', { userId: user.id, status });
            } else {
              log.warn('subscription update for an unknown stripe customer', {
                eventId: event.id,
              });
            }
          } else if (event.type === 'customer.subscription.deleted') {
            const user = await repo.getUserByStripeCustomer(String(obj['customer'] ?? ''));
            if (user) {
              await repo.setEntitlements(user.id, { tier: 'free', renewsAt: null });
              log.info('lantern out (subscription deleted)', { userId: user.id });
            }
          }
          await repo.markStripeEventSeen(event.id, clock());
          // Unknown event types are acknowledged so Stripe stops retrying them.
          return res.json({ received: true });
        } catch (err) {
          next(err);
        }
      })();
    },
  );

  return router;
}
