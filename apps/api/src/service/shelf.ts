/**
 * service/shelf.ts — how wide a Light's shelf is, and how full (LAUNCH_PLAN.md L4/L5).
 * The till widens the shelf, never the soul; the Keeper's Key (users.unlocked, DB-only)
 * removes the cap. Endings never count.
 */

import { SLOTS } from '@amabo/shared';
import type { Repository, UserRecord } from '../repo/types.js';
import { isActive, preview } from './catchup.js';

export function shelfWidth(user: UserRecord | undefined): number {
  if (user?.unlocked) return Number.POSITIVE_INFINITY;
  return user?.entitlements.tier === 'lantern' ? SLOTS.lantern : SLOTS.free;
}

export async function shelfIsFull(
  repo: Repository,
  user: UserRecord | undefined,
  now: number,
): Promise<boolean> {
  const all = await repo.listCreaturesByOwner(user?.id ?? null);
  return all.filter((c) => isActive(preview(c, now))).length >= shelfWidth(user);
}
