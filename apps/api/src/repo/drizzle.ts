/**
 * repo/drizzle.ts — the production Repository, backed by Postgres via Drizzle. Maps
 * rows ↔ domain records and enforces owner-scoping in SQL (cross-owner → null → 404).
 * The in-memory repo is the test double; this is what runs on Railway.
 */

import type { CreatureState, SimEvent } from '@amabo/engine';
import {
  DEFAULT_ENTITLEMENTS,
  type EntitlementsT,
  type MannerT,
  type PersonaT,
  type UserPreferencesT,
} from '@amabo/shared';
import { and, desc, eq, gte, isNull, or, sql, type AnyColumn } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import type { Db } from '../db/client.js';
import {
  authIdentities,
  blocks,
  bonds,
  chronicle,
  creatures,
  keepsakes,
  events as eventsTable,
  gatherings,
  interactions,
  letters,
  memories as memoriesTable,
  pushSubscriptions,
  rehomes,
  reports,
  sessions,
  shareLinks,
  standings,
  stars,
  users,
  telemetry,
  stripeEvents,
} from '../db/schema.js';
import type {
  BondRecord,
  ChronicleRecord,
  CreatureRecord,
  KeepsakeRecord,
  GatheringRecord,
  JournalEntry,
  LetterRecord,
  NewCreature,
  OAuthUpsert,
  PushSubscriptionRecord,
  RehomeRecord,
  Repository,
  SessionRecord,
  StandingRecord,
  ShareKind,
  ShareLinkRecord,
  StarRecord,
  TranscriptLine,
  UserRecord,
  TelemetryRecord,
} from './types.js';

type Row = typeof creatures.$inferSelect;

/** Postgres throws on a malformed uuid; to a caller, an id that cannot exist is just absent. */
const isUuid = (id: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

function rowToRecord(row: Row): CreatureRecord {
  const state: CreatureState = {
    seed: row.seed,
    stage: row.stage as CreatureState['stage'],
    disposition: row.disposition,
    ageMinutes: row.ageMinutes,
    stats: row.stats,
    asleep: row.asleep,
    ill: row.ill,
    uncanny: row.uncanny,
    alive: row.alive,
    mortality: row.mortality as CreatureState['mortality'],
    traits: row.traits,
    careHistory: row.careHistory,
    lastTickAt: row.lastTickAt,
  };
  return {
    id: row.id,
    ownerId: row.ownerId,
    name: row.name,
    state,
    graduatedAt: row.graduatedAt,
    archivedAt: row.archivedAt,
    lastSeenAt: row.lastSeenAt,
    persona: (row.persona as PersonaT | null) ?? null,
    manner: (row.manner as MannerT | null) ?? null,
    createdAt: row.createdAt.getTime(),
  };
}

/** Owner filter that treats a null owner as "the single-user world" (IS NULL). */
function ownedBy(ownerId: string | null) {
  return ownerId === null ? isNull(creatures.ownerId) : eq(creatures.ownerId, ownerId);
}

/** The same null-aware owner scope, for any table's owner column. */
function ownerScope(col: AnyColumn, ownerId: string | null) {
  return ownerId === null ? isNull(col) : eq(col, ownerId);
}

function stateColumns(state: CreatureState) {
  return {
    seed: state.seed,
    stage: state.stage,
    disposition: state.disposition,
    ageMinutes: state.ageMinutes,
    stats: state.stats,
    asleep: state.asleep,
    ill: state.ill,
    uncanny: state.uncanny,
    alive: state.alive,
    mortality: state.mortality,
    traits: state.traits,
    careHistory: state.careHistory,
    lastTickAt: state.lastTickAt,
  };
}

export class DrizzleRepository implements Repository {
  constructor(private db: Db) {}

  async createCreature(input: NewCreature): Promise<CreatureRecord> {
    const [row] = await this.db
      .insert(creatures)
      .values({ ownerId: input.ownerId, name: input.name, ...stateColumns(input.state) })
      .returning();
    return rowToRecord(row!);
  }

  async getCreature(id: string, ownerId: string | null): Promise<CreatureRecord | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.db
      .select()
      .from(creatures)
      .where(and(eq(creatures.id, id), ownedBy(ownerId)))
      .limit(1);
    return row ? rowToRecord(row) : null;
  }

  async listCreaturesByOwner(ownerId: string | null): Promise<CreatureRecord[]> {
    const rows = await this.db
      .select()
      .from(creatures)
      .where(ownedBy(ownerId))
      .orderBy(creatures.createdAt);
    return rows.map(rowToRecord);
  }

  async saveCreature(rec: CreatureRecord): Promise<void> {
    await this.db
      .update(creatures)
      .set({ ...stateColumns(rec.state), graduatedAt: rec.graduatedAt })
      .where(eq(creatures.id, rec.id));
  }

  async commitCatchUp(
    prev: CreatureRecord,
    next: CreatureRecord,
    events: SimEvent[],
    star: Omit<StarRecord, 'id'> | null,
  ): Promise<{ star: StarRecord | null } | null> {
    return this.db.transaction(async (tx) => {
      // The row lock + the tick guard: a second reader waits, then matches nothing.
      const claimed = await tx
        .update(creatures)
        .set({ ...stateColumns(next.state), graduatedAt: next.graduatedAt })
        .where(
          and(
            eq(creatures.id, prev.id),
            eq(creatures.lastTickAt, prev.state.lastTickAt),
            isNull(creatures.graduatedAt),
          ),
        )
        .returning({ id: creatures.id });
      if (claimed.length === 0) return null;
      const inTx = new DrizzleRepository(tx);
      await inTx.appendEvents(prev.id, events, 'sim');
      return { star: star ? await inTx.addStar(star) : null };
    });
  }

  async markSeen(id: string, at: number): Promise<void> {
    await this.db.update(creatures).set({ lastSeenAt: at }).where(eq(creatures.id, id));
  }

  async archiveCreature(id: string, ownerId: string | null, at: number): Promise<void> {
    await this.db
      .update(creatures)
      .set({ archivedAt: at })
      .where(and(eq(creatures.id, id), ownedBy(ownerId)));
  }

  async appendEvents(creatureId: string, list: SimEvent[], source: 'sim' | 'ai' | 'user') {
    if (list.length === 0) return;
    await this.db.insert(eventsTable).values(
      list.map((e) => ({
        creatureId,
        at: e.at,
        kind: e.kind,
        source,
        statDeltas: e.statDeltas,
        dispositionDelta: e.dispositionDelta,
        salience: e.salience,
        tag: e.tag ?? null,
      })),
    );
  }

  async listJournal(creatureId: string, limit: number, offset: number): Promise<JournalEntry[]> {
    const rows = await this.db
      .select()
      .from(eventsTable)
      .where(eq(eventsTable.creatureId, creatureId))
      .orderBy(desc(eventsTable.at))
      .limit(limit)
      .offset(offset);
    return rows.map((e) => ({
      at: e.at,
      kind: e.kind,
      tag: e.tag,
      text: e.text,
      salience: e.salience,
    }));
  }

  async recordInteraction(creatureId: string, action: string, at: number): Promise<void> {
    await this.db.insert(interactions).values({ creatureId, action, at });
  }

  async addStar(input: Omit<StarRecord, 'id'>): Promise<StarRecord> {
    const [row] = await this.db
      .insert(stars)
      .values({
        creatureId: input.creatureId,
        ownerId: input.ownerId,
        name: input.name,
        bornAt: input.bornAt,
        graduatedAt: input.graduatedAt,
        finalTraits: input.finalTraits,
        constellationPos: input.constellationPos,
      })
      .returning();
    return {
      id: row!.id,
      creatureId: row!.creatureId,
      ownerId: row!.ownerId,
      name: row!.name,
      bornAt: row!.bornAt,
      graduatedAt: row!.graduatedAt,
      finalTraits: row!.finalTraits,
      constellationPos: row!.constellationPos,
    };
  }

  async getStarByCreature(creatureId: string): Promise<StarRecord | null> {
    const [row] = await this.db
      .select()
      .from(stars)
      .where(eq(stars.creatureId, creatureId))
      .limit(1);
    if (!row) return null;
    return {
      id: row.id,
      creatureId: row.creatureId,
      ownerId: row.ownerId,
      name: row.name,
      bornAt: row.bornAt,
      graduatedAt: row.graduatedAt,
      finalTraits: row.finalTraits,
      constellationPos: row.constellationPos,
    };
  }

  async listStars(ownerId: string | null): Promise<StarRecord[]> {
    const rows = await this.db
      .select()
      .from(stars)
      .where(ownerId === null ? isNull(stars.ownerId) : eq(stars.ownerId, ownerId));
    return rows.map((row) => ({
      id: row.id,
      creatureId: row.creatureId,
      ownerId: row.ownerId,
      name: row.name,
      bornAt: row.bornAt,
      graduatedAt: row.graduatedAt,
      finalTraits: row.finalTraits,
      constellationPos: row.constellationPos,
    }));
  }

  async addMemories(
    creatureId: string,
    memories: { at: number; text: string; salience: number }[],
  ): Promise<void> {
    if (memories.length === 0) return;
    await this.db.insert(memoriesTable).values(memories.map((m) => ({ creatureId, ...m })));
  }

  async topMemories(
    creatureId: string,
    limit: number,
  ): Promise<{ text: string; salience: number }[]> {
    const rows = await this.db
      .select()
      .from(memoriesTable)
      .where(eq(memoriesTable.creatureId, creatureId))
      .orderBy(desc(memoriesTable.salience))
      .limit(limit);
    return rows.map((m) => ({ text: m.text, salience: m.salience }));
  }

  async upsertUser(input: OAuthUpsert): Promise<UserRecord & { created?: boolean }> {
    return this.db.transaction(async (tx) => {
      // 1. This exact sign-in method is already linked to an account — use it.
      const [identity] = await tx
        .select()
        .from(authIdentities)
        .where(
          and(
            eq(authIdentities.provider, input.provider),
            eq(authIdentities.subject, input.subject),
          ),
        )
        .limit(1);
      if (identity) {
        const [row] = await tx.select().from(users).where(eq(users.id, identity.userId)).limit(1);
        return toUser(row!);
      }

      // 2. A verified email may join an EXISTING account under a different sign-in
      // method (the magic-link ⟷ Google merge) instead of spawning a duplicate.
      if (input.emailVerified !== false) {
        const [existingUser] = await tx
          .select()
          .from(users)
          .where(sql`lower(${users.email}) = ${input.email.toLowerCase()}`)
          .limit(1);
        if (existingUser) {
          await tx
            .insert(authIdentities)
            .values({ userId: existingUser.id, provider: input.provider, subject: input.subject })
            .onConflictDoNothing();
          return toUser(existingUser);
        }
      }

      // 3. Brand new Light.
      const [row] = await tx
        .insert(users)
        .values({
          email: input.email,
          displayName: input.displayName,
          oauthProvider: input.provider,
          oauthSubject: input.subject,
          ageBand: input.ageBand ?? null,
          preferences: {},
        })
        .returning();
      await tx
        .insert(authIdentities)
        .values({ userId: row!.id, provider: input.provider, subject: input.subject })
        .onConflictDoNothing();
      return { ...toUser(row!), created: true };
    });
  }

  async getUserById(id: string): Promise<UserRecord | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.db.select().from(users).where(eq(users.id, id)).limit(1);
    return row ? toUser(row) : null;
  }

  async getUserByEmail(email: string): Promise<UserRecord | null> {
    const [row] = await this.db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = ${email.toLowerCase()}`)
      .limit(1);
    return row ? toUser(row) : null;
  }

  async updatePreferences(userId: string, patch: UserPreferencesT): Promise<UserRecord> {
    const [current] = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!current) throw new Error('user not found');
    const merged = { ...((current.preferences as UserPreferencesT | null) ?? {}), ...patch };
    const [row] = await this.db
      .update(users)
      .set({ preferences: merged })
      .where(eq(users.id, userId))
      .returning();
    return toUser(row!);
  }

  async createSession(
    userId: string,
    csrfToken: string,
    expiresAt: number,
  ): Promise<SessionRecord> {
    const id = randomBytes(32).toString('hex');
    const [row] = await this.db
      .insert(sessions)
      .values({ id, userId, csrfToken, expiresAt })
      .returning();
    return {
      id: row!.id,
      userId: row!.userId,
      csrfToken: row!.csrfToken,
      expiresAt: row!.expiresAt,
    };
  }

  async getSession(id: string): Promise<{ session: SessionRecord; user: UserRecord } | null> {
    const [row] = await this.db
      .select()
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(eq(sessions.id, id))
      .limit(1);
    if (!row) return null;
    return {
      session: {
        id: row.sessions.id,
        userId: row.sessions.userId,
        csrfToken: row.sessions.csrfToken,
        expiresAt: row.sessions.expiresAt,
      },
      user: toUser(row.users),
    };
  }

  async deleteSession(id: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.id, id));
  }

  async createShareLink(
    input: Omit<ShareLinkRecord, 'id' | 'revokedAt'>,
  ): Promise<ShareLinkRecord> {
    const [row] = await this.db.insert(shareLinks).values(input).returning();
    return toShareLink(row!);
  }

  async getShareLink(token: string): Promise<ShareLinkRecord | null> {
    const [row] = await this.db
      .select()
      .from(shareLinks)
      .where(eq(shareLinks.token, token))
      .limit(1);
    return row ? toShareLink(row) : null;
  }

  async revokeShareLink(token: string, ownerId: string | null, at: number): Promise<boolean> {
    const link = await this.getShareLink(token);
    if (!link || link.ownerId !== ownerId) return false;
    await this.db.update(shareLinks).set({ revokedAt: at }).where(eq(shareLinks.token, token));
    return true;
  }

  async initiateRehome(
    input: Omit<RehomeRecord, 'id' | 'status' | 'toConfirmedAt'>,
  ): Promise<RehomeRecord> {
    const [row] = await this.db
      .insert(rehomes)
      .values({ ...input, status: 'pending', toConfirmedAt: null })
      .returning();
    return toRehome(row!);
  }

  async getRehome(id: string): Promise<RehomeRecord | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.db.select().from(rehomes).where(eq(rehomes.id, id)).limit(1);
    return row ? toRehome(row) : null;
  }

  async listIncomingRehomes(userId: string) {
    return this.db
      .select({
        id: rehomes.id,
        creatureId: rehomes.creatureId,
        creatureName: creatures.name,
        fromEmail: users.email,
        at: rehomes.at,
      })
      .from(rehomes)
      .innerJoin(creatures, eq(rehomes.creatureId, creatures.id))
      .innerJoin(users, eq(rehomes.fromUserId, users.id))
      .where(
        and(
          eq(rehomes.toUserId, userId),
          eq(rehomes.status, 'pending'),
          eq(creatures.ownerId, rehomes.fromUserId), // a stale offer is no offer
        ),
      );
  }

  async confirmRehome(id: string, userId: string, at: number): Promise<RehomeRecord | null> {
    if (!isUuid(id)) return null;
    return this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(rehomes).where(eq(rehomes.id, id)).for('update');
      if (!row || row.status !== 'pending') return null;
      const r = toRehome(row);
      const patch: Partial<typeof rehomes.$inferInsert> = {};
      if (userId === r.fromUserId) patch.fromConfirmedAt = at;
      else if (userId === r.toUserId) patch.toConfirmedAt = at;
      else return null;

      const bothConfirmed =
        (r.fromConfirmedAt ?? patch.fromConfirmedAt) && (r.toConfirmedAt ?? patch.toConfirmedAt);
      if (bothConfirmed) patch.status = 'completed';
      // Only the one who still keeps it can give it: an older offer must never pull a
      // creature out of the glass it has since moved to.
      const kept = await tx
        .update(creatures)
        .set({ ownerId: bothConfirmed ? r.toUserId : r.fromUserId })
        .where(and(eq(creatures.id, r.creatureId), eq(creatures.ownerId, r.fromUserId)))
        .returning({ id: creatures.id });
      if (kept.length === 0) return null;
      const [done] = await tx.update(rehomes).set(patch).where(eq(rehomes.id, id)).returning();
      return toRehome(done!);
    });
  }

  async addBlock(userId: string, blockedUserId: string, at: number): Promise<void> {
    await this.db.insert(blocks).values({ userId, blockedUserId, at });
  }

  async blockedBetween(userA: string, userB: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: blocks.id })
      .from(blocks)
      .where(
        or(
          and(eq(blocks.userId, userA), eq(blocks.blockedUserId, userB)),
          and(eq(blocks.userId, userB), eq(blocks.blockedUserId, userA)),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async addReport(
    reporterId: string,
    subject: string,
    reason: string | null,
    at: number,
  ): Promise<void> {
    await this.db.insert(reports).values({ reporterId, subject, reason, at });
  }

  async addPushSubscription(
    input: Omit<PushSubscriptionRecord, 'id' | 'createdAt' | 'lastNotifiedAt'>,
  ): Promise<PushSubscriptionRecord> {
    const [row] = await this.db
      .insert(pushSubscriptions)
      .values(input)
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: { userId: input.userId, p256dh: input.p256dh, auth: input.auth },
      })
      .returning();
    return toPushSub(row!);
  }

  async listPushSubscriptions(): Promise<PushSubscriptionRecord[]> {
    const rows = await this.db.select().from(pushSubscriptions);
    return rows.map(toPushSub);
  }

  async deletePushSubscription(endpoint: string, userId?: string): Promise<void> {
    await this.db
      .delete(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.endpoint, endpoint),
          userId === undefined ? undefined : eq(pushSubscriptions.userId, userId),
        ),
      );
  }

  async touchPushNotified(id: string, at: number): Promise<void> {
    await this.db
      .update(pushSubscriptions)
      .set({ lastNotifiedAt: at })
      .where(eq(pushSubscriptions.id, id));
  }

  // ── The Symposium (M-S) ─────────────────────────────────────────────────────────
  async createGathering(input: Omit<GatheringRecord, 'id'>): Promise<GatheringRecord> {
    const [row] = await this.db
      .insert(gatherings)
      .values({
        ownerId: input.ownerId,
        at: input.at,
        participantIds: input.participantIds,
        outline: input.outline,
        transcript: input.transcript,
      })
      .returning();
    return toGathering(row!);
  }

  async getGathering(id: string, ownerId: string | null): Promise<GatheringRecord | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.db
      .select()
      .from(gatherings)
      .where(and(eq(gatherings.id, id), ownerScope(gatherings.ownerId, ownerId)))
      .limit(1);
    return row ? toGathering(row) : null;
  }

  async setGatheringTranscript(id: string, transcript: TranscriptLine[]): Promise<void> {
    await this.db.update(gatherings).set({ transcript }).where(eq(gatherings.id, id));
  }

  async recordBonds(
    ownerId: string | null,
    pairs: { a: string; b: string; strength: number }[],
    at: number,
  ): Promise<void> {
    for (const { a, b, strength } of pairs) {
      const [ca, cb] = a < b ? [a, b] : [b, a];
      const [existing] = await this.db
        .select()
        .from(bonds)
        .where(
          and(
            ownerScope(bonds.ownerId, ownerId),
            eq(bonds.creatureA, ca!),
            eq(bonds.creatureB, cb!),
          ),
        )
        .limit(1);
      if (existing) {
        await this.db
          .update(bonds)
          .set({
            strength: existing.strength + strength,
            metCount: existing.metCount + 1,
            lastMetAt: at,
          })
          .where(eq(bonds.id, existing.id));
      } else {
        await this.db.insert(bonds).values({
          ownerId,
          creatureA: ca!,
          creatureB: cb!,
          strength,
          metCount: 1,
          lastMetAt: at,
        });
      }
    }
  }

  async setEntitlements(
    userId: string,
    entitlements: EntitlementsT,
    stripeCustomerId?: string,
  ): Promise<void> {
    const patch: Record<string, unknown> = { entitlements };
    if (stripeCustomerId !== undefined) patch['stripeCustomerId'] = stripeCustomerId;
    await this.db.update(users).set(patch).where(eq(users.id, userId));
  }

  async getUserByStripeCustomer(customerId: string): Promise<UserRecord | null> {
    const [row] = await this.db
      .select()
      .from(users)
      .where(eq(users.stripeCustomerId, customerId))
      .limit(1);
    return row ? toUser(row) : null;
  }

  async hasStripeEvent(id: string): Promise<boolean> {
    const rows = await this.db.select().from(stripeEvents).where(eq(stripeEvents.id, id)).limit(1);
    return rows.length > 0;
  }

  async markStripeEventSeen(id: string, at: number): Promise<void> {
    await this.db.insert(stripeEvents).values({ id, at }).onConflictDoNothing();
  }

  async setPersona(id: string, persona: PersonaT): Promise<void> {
    await this.db.update(creatures).set({ persona }).where(eq(creatures.id, id));
  }

  async setManner(id: string, manner: MannerT): Promise<void> {
    await this.db.update(creatures).set({ manner }).where(eq(creatures.id, id));
  }

  async setUnlocked(userId: string, unlocked: boolean): Promise<void> {
    await this.db.update(users).set({ unlocked }).where(eq(users.id, userId));
  }

  async markChronicleSeen(userId: string, at: number): Promise<void> {
    await this.db.update(users).set({ chronicleSeenAt: at }).where(eq(users.id, userId));
  }

  async addKeepsake(row: Omit<KeepsakeRecord, 'id'>): Promise<void> {
    await this.db.insert(keepsakes).values(row);
  }

  async listKeepsakes(ownerId: string | null, limit: number): Promise<KeepsakeRecord[]> {
    return this.db
      .select()
      .from(keepsakes)
      .where(ownerId === null ? isNull(keepsakes.ownerId) : eq(keepsakes.ownerId, ownerId))
      .orderBy(desc(keepsakes.at))
      .limit(limit);
  }

  async addChronicleEntries(rows: Omit<ChronicleRecord, 'id'>[]): Promise<void> {
    if (rows.length === 0) return;
    await this.db.insert(chronicle).values(rows);
  }

  async listChronicle(ownerId: string | null, limit: number): Promise<ChronicleRecord[]> {
    const rows = await this.db
      .select()
      .from(chronicle)
      .where(ownerId === null ? isNull(chronicle.ownerId) : eq(chronicle.ownerId, ownerId))
      .orderBy(desc(chronicle.at))
      .limit(limit);
    return rows.map((r) => ({ ...r, valence: r.valence as 'warm' | 'strained' }));
  }

  async lastChronicleAt(ownerId: string | null): Promise<number | null> {
    const rows = await this.db
      .select({ at: chronicle.at })
      .from(chronicle)
      .where(ownerId === null ? isNull(chronicle.ownerId) : eq(chronicle.ownerId, ownerId))
      .orderBy(desc(chronicle.at))
      .limit(1);
    return rows[0]?.at ?? null;
  }

  async upsertStanding(
    ownerId: string | null,
    a: string,
    b: string,
    valence: 'warm' | 'strained',
    line: string,
    at: number,
  ): Promise<void> {
    const [lo, hi] = a < b ? [a, b] : [b, a];
    const existing = await this.getStanding(ownerId, lo, hi);
    if (existing) {
      await this.db
        .update(standings)
        .set({ valence, line, updatedAt: at })
        .where(eq(standings.id, existing.id));
      return;
    }
    await this.db.insert(standings).values({ ownerId, a: lo, b: hi, valence, line, updatedAt: at });
  }

  async getStanding(ownerId: string | null, a: string, b: string): Promise<StandingRecord | null> {
    const [lo, hi] = a < b ? [a, b] : [b, a];
    const rows = await this.db
      .select()
      .from(standings)
      .where(
        and(
          ownerId === null ? isNull(standings.ownerId) : eq(standings.ownerId, ownerId),
          eq(standings.a, lo),
          eq(standings.b, hi),
        ),
      )
      .limit(1);
    const r = rows[0];
    return r ? { ...r, valence: r.valence as 'warm' | 'strained' } : null;
  }

  async listStandings(ownerId: string | null, limit: number): Promise<StandingRecord[]> {
    const rows = await this.db
      .select()
      .from(standings)
      .where(ownerId === null ? isNull(standings.ownerId) : eq(standings.ownerId, ownerId))
      .orderBy(desc(standings.updatedAt))
      .limit(limit);
    return rows.map((r) => ({ ...r, valence: r.valence as 'warm' | 'strained' }));
  }

  async setAgeBand(userId: string, band: string): Promise<void> {
    await this.db.update(users).set({ ageBand: band }).where(eq(users.id, userId));
  }

  async deleteUser(userId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      // Creatures cascade their events/memories/interactions/share links via FKs.
      await tx.delete(creatures).where(eq(creatures.ownerId, userId));
      await tx.delete(stars).where(eq(stars.ownerId, userId));
      await tx.delete(bonds).where(eq(bonds.ownerId, userId));
      await tx.delete(chronicle).where(eq(chronicle.ownerId, userId));
      await tx.delete(standings).where(eq(standings.ownerId, userId));
      await tx.delete(keepsakes).where(eq(keepsakes.ownerId, userId));
      await tx.delete(letters).where(eq(letters.ownerId, userId));
      await tx.delete(gatherings).where(eq(gatherings.ownerId, userId));
      await tx
        .delete(rehomes)
        .where(or(eq(rehomes.fromUserId, userId), eq(rehomes.toUserId, userId)));
      await tx.delete(blocks).where(eq(blocks.userId, userId));
      await tx.delete(telemetry).where(eq(telemetry.userId, userId));
      // Sessions, auth identities and push subscriptions cascade from the user row.
      await tx.delete(users).where(eq(users.id, userId));
    });
  }

  async addTelemetry(rows: Omit<TelemetryRecord, 'id'>[]): Promise<void> {
    if (rows.length === 0) return;
    await this.db.insert(telemetry).values(
      rows.map((r) => ({
        name: r.name,
        anonId: r.anonId,
        userId: r.userId,
        at: r.at,
        props: r.props ?? null,
      })),
    );
  }

  async countTelemetry(name: string, opts: { since: number; userId?: string }): Promise<number> {
    const conds = [eq(telemetry.name, name), gte(telemetry.at, opts.since)];
    if (opts.userId !== undefined) conds.push(eq(telemetry.userId, opts.userId));
    const [row] = await this.db
      .select({ n: sql<number>`count(*)` })
      .from(telemetry)
      .where(and(...conds));
    return Number(row?.n ?? 0);
  }

  async listBonds(ownerId: string | null, creatureId: string): Promise<BondRecord[]> {
    const rows = await this.db
      .select()
      .from(bonds)
      .where(
        and(
          ownerScope(bonds.ownerId, ownerId),
          sql`(${bonds.creatureA} = ${creatureId} OR ${bonds.creatureB} = ${creatureId})`,
        ),
      )
      .orderBy(desc(bonds.strength));
    return rows.map(toBond);
  }

  async listAllBonds(ownerId: string | null, limit: number): Promise<BondRecord[]> {
    const rows = await this.db
      .select()
      .from(bonds)
      .where(ownerScope(bonds.ownerId, ownerId))
      .orderBy(desc(bonds.strength))
      .limit(limit);
    return rows.map(toBond);
  }

  async createLetter(input: Omit<LetterRecord, 'id'>): Promise<LetterRecord> {
    const [row] = await this.db
      .insert(letters)
      .values({
        ownerId: input.ownerId,
        fromCreature: input.fromCreature,
        toCreature: input.toCreature,
        at: input.at,
        text: input.text,
      })
      .returning();
    return toLetter(row!);
  }

  async listLetters(ownerId: string | null, limit: number): Promise<LetterRecord[]> {
    const rows = await this.db
      .select()
      .from(letters)
      .where(ownerScope(letters.ownerId, ownerId))
      .orderBy(desc(letters.at))
      .limit(limit);
    return rows.map(toLetter);
  }
}

function toLetter(row: typeof letters.$inferSelect): LetterRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    fromCreature: row.fromCreature,
    toCreature: row.toCreature,
    at: row.at,
    text: row.text,
  };
}

function toGathering(row: typeof gatherings.$inferSelect): GatheringRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    at: row.at,
    participantIds: row.participantIds,
    outline: row.outline as GatheringRecord['outline'],
    transcript: (row.transcript as TranscriptLine[] | null) ?? null,
  };
}

function toBond(row: typeof bonds.$inferSelect): BondRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    creatureA: row.creatureA,
    creatureB: row.creatureB,
    strength: row.strength,
    metCount: row.metCount,
    lastMetAt: row.lastMetAt,
  };
}

function toPushSub(row: typeof pushSubscriptions.$inferSelect): PushSubscriptionRecord {
  return {
    id: row.id,
    userId: row.userId,
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    lastNotifiedAt: row.lastNotifiedAt,
    createdAt: row.createdAt.getTime(),
  };
}

function toShareLink(row: typeof shareLinks.$inferSelect): ShareLinkRecord {
  return {
    id: row.id,
    creatureId: row.creatureId,
    ownerId: row.ownerId,
    kind: row.kind as ShareKind,
    token: row.token,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
  };
}

function toRehome(row: typeof rehomes.$inferSelect): RehomeRecord {
  return {
    id: row.id,
    creatureId: row.creatureId,
    fromUserId: row.fromUserId,
    toUserId: row.toUserId,
    status: row.status as RehomeRecord['status'],
    fromConfirmedAt: row.fromConfirmedAt,
    toConfirmedAt: row.toConfirmedAt,
    at: row.at,
  };
}

function toUser(row: typeof users.$inferSelect): UserRecord {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    oauthProvider: row.oauthProvider,
    oauthSubject: row.oauthSubject,
    ageBand: row.ageBand,
    preferences: (row.preferences as UserPreferencesT | null) ?? {},
    entitlements: (row.entitlements as EntitlementsT | null) ?? { ...DEFAULT_ENTITLEMENTS },
    stripeCustomerId: row.stripeCustomerId,
    unlocked: row.unlocked ?? false,
    chronicleSeenAt: row.chronicleSeenAt ?? null,
    createdAt: row.createdAt.getTime(),
  };
}
