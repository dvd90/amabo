/**
 * repo/memory.ts — an in-memory Repository for tests (and a zero-setup local run).
 * It mirrors the owner-scoping contract exactly so handler tests exercise the real
 * 404-not-403 behaviour without a database.
 */

import type { SimEvent } from '@amabo/engine';
import {
  DEFAULT_ENTITLEMENTS,
  type EntitlementsT,
  type MannerT,
  type PersonaT,
  type UserPreferencesT,
} from '@amabo/shared';
import { randomUUID } from 'node:crypto';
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
  ShareLinkRecord,
  StarRecord,
  TranscriptLine,
  UserRecord,
  TelemetryRecord,
} from './types.js';

interface StoredEvent extends SimEvent {
  creatureId: string;
  source: string;
  text: string | null;
}

export class InMemoryRepository implements Repository {
  private creatures = new Map<string, CreatureRecord>();
  private events: StoredEvent[] = [];
  private stars: StarRecord[] = [];
  private interactions: { creatureId: string; action: string; at: number }[] = [];
  private users = new Map<string, UserRecord>();
  /** Every sign-in method linked to an account — see schema.ts `auth_identities`. */
  private identities: { provider: string; subject: string; userId: string }[] = [];
  private sessions = new Map<string, SessionRecord>();
  private memories: { creatureId: string; at: number; text: string; salience: number }[] = [];
  private shareLinks = new Map<string, ShareLinkRecord>();
  private rehomes = new Map<string, RehomeRecord>();
  private blocks: { userId: string; blockedUserId: string; at: number }[] = [];
  private reports: { reporterId: string; subject: string; reason: string | null; at: number }[] =
    [];
  private pushSubs = new Map<string, PushSubscriptionRecord>();
  private gatherings = new Map<string, GatheringRecord>();
  private bonds: BondRecord[] = [];
  private chronicle: ChronicleRecord[] = [];
  private standings: StandingRecord[] = [];
  private keepsakes: KeepsakeRecord[] = [];
  private letters: LetterRecord[] = [];
  private telemetry: TelemetryRecord[] = [];
  private stripeSeen = new Set<string>();

  async createCreature(input: NewCreature): Promise<CreatureRecord> {
    const rec: CreatureRecord = {
      id: randomUUID(),
      ownerId: input.ownerId,
      name: input.name,
      state: input.state,
      graduatedAt: null,
      archivedAt: null,
      lastSeenAt: null,
      persona: null,
      manner: null,
      createdAt: Date.now(),
    };
    this.creatures.set(rec.id, rec);
    return structuredClone(rec);
  }

  async getCreature(id: string, ownerId: string | null): Promise<CreatureRecord | null> {
    const rec = this.creatures.get(id);
    if (!rec) return null;
    // Cross-owner reads return null (→ 404), never leaking existence.
    if (rec.ownerId !== ownerId) return null;
    return structuredClone(rec);
  }

  async listCreaturesByOwner(ownerId: string | null): Promise<CreatureRecord[]> {
    return [...this.creatures.values()]
      .filter((c) => c.ownerId === ownerId)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((c) => structuredClone(c));
  }

  async saveCreature(rec: CreatureRecord): Promise<void> {
    this.creatures.set(rec.id, structuredClone(rec));
  }

  async commitCatchUp(
    prev: CreatureRecord,
    next: CreatureRecord,
    events: SimEvent[],
    star: Omit<StarRecord, 'id'> | null,
  ): Promise<{ star: StarRecord | null } | null> {
    const cur = this.creatures.get(prev.id);
    if (!cur || cur.graduatedAt !== null || cur.state.lastTickAt !== prev.state.lastTickAt) {
      return null;
    }
    cur.state = structuredClone(next.state);
    cur.graduatedAt = next.graduatedAt;
    await this.appendEvents(prev.id, events, 'sim');
    return { star: star ? await this.addStar(star) : null };
  }

  async markSeen(id: string, at: number): Promise<void> {
    const rec = this.creatures.get(id);
    if (rec) rec.lastSeenAt = at;
  }

  async archiveCreature(id: string, ownerId: string | null, at: number): Promise<void> {
    const rec = this.creatures.get(id);
    if (rec && rec.ownerId === ownerId) rec.archivedAt = at;
  }

  async appendEvents(creatureId: string, events: SimEvent[], source: 'sim' | 'ai' | 'user') {
    for (const e of events) {
      this.events.push({ ...e, creatureId, source, text: null });
    }
  }

  async listJournal(creatureId: string, limit: number, offset: number): Promise<JournalEntry[]> {
    return this.events
      .filter((e) => e.creatureId === creatureId)
      .sort((a, b) => b.at - a.at)
      .slice(offset, offset + limit)
      .map((e) => ({
        at: e.at,
        kind: e.kind,
        tag: e.tag ?? null,
        text: e.text,
        salience: e.salience,
      }));
  }

  async recordInteraction(creatureId: string, action: string, at: number): Promise<void> {
    this.interactions.push({ creatureId, action, at });
  }

  async addStar(input: Omit<StarRecord, 'id'>): Promise<StarRecord> {
    const star: StarRecord = { ...input, id: randomUUID() };
    this.stars.push(star);
    return structuredClone(star);
  }

  async getStarByCreature(creatureId: string): Promise<StarRecord | null> {
    const star = this.stars.find((s) => s.creatureId === creatureId);
    return star ? structuredClone(star) : null;
  }

  async listStars(ownerId: string | null): Promise<StarRecord[]> {
    return this.stars.filter((s) => s.ownerId === ownerId).map((s) => structuredClone(s));
  }

  async addMemories(
    creatureId: string,
    memories: { at: number; text: string; salience: number }[],
  ): Promise<void> {
    for (const m of memories) this.memories.push({ creatureId, ...m });
  }

  async topMemories(
    creatureId: string,
    limit: number,
  ): Promise<{ text: string; salience: number }[]> {
    return this.memories
      .filter((m) => m.creatureId === creatureId)
      .sort((a, b) => b.salience - a.salience)
      .slice(0, limit)
      .map((m) => ({ text: m.text, salience: m.salience }));
  }

  async upsertUser(input: OAuthUpsert): Promise<UserRecord & { created?: boolean }> {
    // 1. This exact sign-in method is already linked to an account — use it.
    const identity = this.identities.find(
      (i) => i.provider === input.provider && i.subject === input.subject,
    );
    if (identity) return structuredClone(this.users.get(identity.userId)!);

    // 2. A verified email may join an EXISTING account under a different sign-in method
    // (the magic-link ⟷ Google merge) instead of spawning a duplicate.
    if (input.emailVerified !== false) {
      const lower = input.email.toLowerCase();
      for (const u of this.users.values()) {
        if (u.email.toLowerCase() === lower) {
          this.identities.push({ provider: input.provider, subject: input.subject, userId: u.id });
          return structuredClone(u);
        }
      }
    }

    // 3. Brand new Light.
    const user: UserRecord = {
      id: randomUUID(),
      email: input.email,
      displayName: input.displayName,
      oauthProvider: input.provider,
      oauthSubject: input.subject,
      ageBand: input.ageBand ?? null,
      preferences: {},
      entitlements: { ...DEFAULT_ENTITLEMENTS },
      stripeCustomerId: null,
      unlocked: false,
      chronicleSeenAt: null,
      createdAt: Date.now(),
    };
    this.users.set(user.id, user);
    this.identities.push({ provider: input.provider, subject: input.subject, userId: user.id });
    return { ...structuredClone(user), created: true };
  }

  async addChronicleEntries(rows: Omit<ChronicleRecord, 'id'>[]): Promise<void> {
    for (const row of rows) this.chronicle.push({ ...row, id: randomUUID() });
  }

  async listChronicle(ownerId: string | null, limit: number): Promise<ChronicleRecord[]> {
    return this.chronicle
      .filter((c) => c.ownerId === ownerId)
      .sort((x, y) => y.at - x.at)
      .slice(0, limit)
      .map((c) => structuredClone(c));
  }

  async lastChronicleAt(ownerId: string | null): Promise<number | null> {
    const mine = this.chronicle.filter((c) => c.ownerId === ownerId);
    return mine.length === 0 ? null : Math.max(...mine.map((c) => c.at));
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
    const found = this.standings.find((s) => s.ownerId === ownerId && s.a === lo && s.b === hi);
    if (found) {
      found.valence = valence;
      found.line = line;
      found.updatedAt = at;
      return;
    }
    this.standings.push({ id: randomUUID(), ownerId, a: lo, b: hi, valence, line, updatedAt: at });
  }

  async getStanding(ownerId: string | null, a: string, b: string): Promise<StandingRecord | null> {
    const [lo, hi] = a < b ? [a, b] : [b, a];
    const found = this.standings.find((s) => s.ownerId === ownerId && s.a === lo && s.b === hi);
    return found ? structuredClone(found) : null;
  }

  async listStandings(ownerId: string | null, limit: number): Promise<StandingRecord[]> {
    return this.standings
      .filter((s) => s.ownerId === ownerId)
      .sort((x, y) => y.updatedAt - x.updatedAt)
      .slice(0, limit)
      .map((s) => structuredClone(s));
  }

  async addKeepsake(row: Omit<KeepsakeRecord, 'id'>): Promise<void> {
    this.keepsakes.push({ ...row, id: randomUUID() });
  }

  async listKeepsakes(ownerId: string | null, limit: number): Promise<KeepsakeRecord[]> {
    return this.keepsakes
      .filter((k) => k.ownerId === ownerId)
      .sort((x, y) => y.at - x.at)
      .slice(0, limit)
      .map((k) => structuredClone(k));
  }

  async markChronicleSeen(userId: string, at: number): Promise<void> {
    const u = this.users.get(userId);
    if (u) u.chronicleSeenAt = at;
  }

  async setUnlocked(userId: string, unlocked: boolean): Promise<void> {
    const u = this.users.get(userId);
    if (u) u.unlocked = unlocked;
  }

  async getUserById(id: string): Promise<UserRecord | null> {
    const u = this.users.get(id);
    return u ? structuredClone(u) : null;
  }

  async getUserByEmail(email: string): Promise<UserRecord | null> {
    const lower = email.toLowerCase();
    for (const u of this.users.values()) {
      if (u.email.toLowerCase() === lower) return structuredClone(u);
    }
    return null;
  }

  async updatePreferences(userId: string, patch: UserPreferencesT): Promise<UserRecord> {
    const u = this.users.get(userId);
    if (!u) throw new Error('user not found');
    u.preferences = { ...u.preferences, ...patch };
    return structuredClone(u);
  }

  async createSession(
    userId: string,
    csrfToken: string,
    expiresAt: number,
  ): Promise<SessionRecord> {
    const session: SessionRecord = {
      id: randomUUID() + randomUUID(),
      userId,
      csrfToken,
      expiresAt,
    };
    this.sessions.set(session.id, session);
    return structuredClone(session);
  }

  async getSession(id: string): Promise<{ session: SessionRecord; user: UserRecord } | null> {
    const session = this.sessions.get(id);
    if (!session) return null;
    const user = this.users.get(session.userId);
    if (!user) return null;
    return { session: structuredClone(session), user: structuredClone(user) };
  }

  async deleteSession(id: string): Promise<void> {
    this.sessions.delete(id);
  }

  async createShareLink(
    input: Omit<ShareLinkRecord, 'id' | 'revokedAt'>,
  ): Promise<ShareLinkRecord> {
    const link: ShareLinkRecord = { ...input, id: randomUUID(), revokedAt: null };
    this.shareLinks.set(link.token, link);
    return structuredClone(link);
  }

  async getShareLink(token: string): Promise<ShareLinkRecord | null> {
    const link = this.shareLinks.get(token);
    return link ? structuredClone(link) : null;
  }

  async revokeShareLink(token: string, ownerId: string | null, at: number): Promise<boolean> {
    const link = this.shareLinks.get(token);
    if (!link || link.ownerId !== ownerId) return false; // owner-scoped
    link.revokedAt = at;
    return true;
  }

  async initiateRehome(
    input: Omit<RehomeRecord, 'id' | 'status' | 'toConfirmedAt'>,
  ): Promise<RehomeRecord> {
    const rehome: RehomeRecord = {
      ...input,
      id: randomUUID(),
      status: 'pending',
      toConfirmedAt: null,
    };
    this.rehomes.set(rehome.id, rehome);
    return structuredClone(rehome);
  }

  async getRehome(id: string): Promise<RehomeRecord | null> {
    const r = this.rehomes.get(id);
    return r ? structuredClone(r) : null;
  }

  async listIncomingRehomes(userId: string) {
    return [...this.rehomes.values()]
      .filter(
        (r) =>
          r.status === 'pending' &&
          r.toUserId === userId &&
          this.creatures.get(r.creatureId)?.ownerId === r.fromUserId,
      )
      .map((r) => ({
        id: r.id,
        creatureId: r.creatureId,
        creatureName: this.creatures.get(r.creatureId)?.name ?? 'a creature',
        fromEmail: this.users.get(r.fromUserId)?.email ?? 'someone',
        at: r.at,
      }));
  }

  async confirmRehome(id: string, userId: string, at: number): Promise<RehomeRecord | null> {
    const r = this.rehomes.get(id);
    if (!r || r.status !== 'pending') return null;
    const creature = this.creatures.get(r.creatureId);
    if (creature?.ownerId !== r.fromUserId) return null; // no longer theirs to give
    if (userId === r.fromUserId) r.fromConfirmedAt = at;
    else if (userId === r.toUserId) r.toConfirmedAt = at;
    else return null; // a third party cannot confirm
    // Ownership moves ONLY after BOTH sides have confirmed.
    if (r.fromConfirmedAt && r.toConfirmedAt) {
      creature.ownerId = r.toUserId;
      r.status = 'completed';
    }
    return structuredClone(r);
  }

  async addBlock(userId: string, blockedUserId: string, at: number): Promise<void> {
    this.blocks.push({ userId, blockedUserId, at });
  }

  async blockedBetween(userA: string, userB: string): Promise<boolean> {
    return this.blocks.some(
      (b) =>
        (b.userId === userA && b.blockedUserId === userB) ||
        (b.userId === userB && b.blockedUserId === userA),
    );
  }

  async addReport(
    reporterId: string,
    subject: string,
    reason: string | null,
    at: number,
  ): Promise<void> {
    this.reports.push({ reporterId, subject, reason, at });
  }

  async addPushSubscription(
    input: Omit<PushSubscriptionRecord, 'id' | 'createdAt' | 'lastNotifiedAt'>,
  ): Promise<PushSubscriptionRecord> {
    const existing = this.pushSubs.get(input.endpoint);
    const rec: PushSubscriptionRecord = existing
      ? { ...existing, ...input }
      : { ...input, id: randomUUID(), lastNotifiedAt: null, createdAt: Date.now() };
    this.pushSubs.set(rec.endpoint, rec);
    return structuredClone(rec);
  }

  async listPushSubscriptions(): Promise<PushSubscriptionRecord[]> {
    return [...this.pushSubs.values()].map((s) => structuredClone(s));
  }

  async deletePushSubscription(endpoint: string, userId?: string): Promise<void> {
    if (userId !== undefined && this.pushSubs.get(endpoint)?.userId !== userId) return;
    this.pushSubs.delete(endpoint);
  }

  async touchPushNotified(id: string, at: number): Promise<void> {
    for (const s of this.pushSubs.values()) if (s.id === id) s.lastNotifiedAt = at;
  }

  // ── The Symposium (M-S) ─────────────────────────────────────────────────────────
  async createGathering(input: Omit<GatheringRecord, 'id'>): Promise<GatheringRecord> {
    const rec: GatheringRecord = { ...structuredClone(input), id: randomUUID() };
    this.gatherings.set(rec.id, rec);
    return structuredClone(rec);
  }

  async getGathering(id: string, ownerId: string | null): Promise<GatheringRecord | null> {
    const rec = this.gatherings.get(id);
    if (!rec || rec.ownerId !== ownerId) return null;
    return structuredClone(rec);
  }

  async setGatheringTranscript(id: string, transcript: TranscriptLine[]): Promise<void> {
    const rec = this.gatherings.get(id);
    if (rec) rec.transcript = structuredClone(transcript);
  }

  async recordBonds(
    ownerId: string | null,
    pairs: { a: string; b: string; strength: number }[],
    at: number,
  ): Promise<void> {
    for (const { a, b, strength } of pairs) {
      const [ca, cb] = a < b ? [a, b] : [b, a];
      const existing = this.bonds.find(
        (x) => x.ownerId === ownerId && x.creatureA === ca && x.creatureB === cb,
      );
      if (existing) {
        existing.strength += strength;
        existing.metCount += 1;
        existing.lastMetAt = at;
      } else {
        this.bonds.push({
          id: randomUUID(),
          ownerId,
          creatureA: ca,
          creatureB: cb,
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
    const user = this.users.get(userId);
    if (!user) return;
    user.entitlements = structuredClone(entitlements);
    if (stripeCustomerId !== undefined) user.stripeCustomerId = stripeCustomerId;
  }

  async getUserByStripeCustomer(customerId: string): Promise<UserRecord | null> {
    for (const u of this.users.values()) {
      if (u.stripeCustomerId === customerId) return structuredClone(u);
    }
    return null;
  }

  async hasStripeEvent(id: string): Promise<boolean> {
    return this.stripeSeen.has(id);
  }

  async markStripeEventSeen(id: string): Promise<void> {
    this.stripeSeen.add(id);
  }

  async setManner(id: string, manner: MannerT): Promise<void> {
    const rec = this.creatures.get(id);
    if (rec) rec.manner = structuredClone(manner);
  }

  async setPersona(id: string, persona: PersonaT): Promise<void> {
    const rec = this.creatures.get(id);
    if (rec) rec.persona = structuredClone(persona);
  }

  async setAgeBand(userId: string, band: string): Promise<void> {
    const user = this.users.get(userId);
    if (user) user.ageBand = band;
  }

  async deleteUser(userId: string): Promise<void> {
    const mine = [...this.creatures.values()].filter((c) => c.ownerId === userId);
    const creatureIds = new Set(mine.map((c) => c.id));
    for (const id of creatureIds) this.creatures.delete(id);
    this.events = this.events.filter((e) => !creatureIds.has(e.creatureId));
    this.memories = this.memories.filter((m) => !creatureIds.has(m.creatureId));
    this.interactions = this.interactions.filter((i) => !creatureIds.has(i.creatureId));
    this.stars = this.stars.filter((s) => s.ownerId !== userId);
    this.bonds = this.bonds.filter((b) => b.ownerId !== userId);
    this.chronicle = this.chronicle.filter((c) => c.ownerId !== userId);
    this.standings = this.standings.filter((st) => st.ownerId !== userId);
    this.keepsakes = this.keepsakes.filter((k) => k.ownerId !== userId);
    this.letters = this.letters.filter((l) => l.ownerId !== userId);
    this.gatherings = new Map(
      [...this.gatherings.entries()].filter(([, g]) => g.ownerId !== userId),
    );
    this.shareLinks = new Map(
      [...this.shareLinks.entries()].filter(([, l]) => l.ownerId !== userId),
    );
    this.rehomes = new Map(
      [...this.rehomes.entries()].filter(
        ([, r]) => r.fromUserId !== userId && r.toUserId !== userId,
      ),
    );
    this.pushSubs = new Map([...this.pushSubs.entries()].filter(([, p]) => p.userId !== userId));
    this.telemetry = this.telemetry.filter((t) => t.userId !== userId);
    this.sessions = new Map([...this.sessions.entries()].filter(([, x]) => x.userId !== userId));
    this.identities = this.identities.filter((i) => i.userId !== userId);
    this.users.delete(userId);
  }

  async addTelemetry(rows: Omit<TelemetryRecord, 'id'>[]): Promise<void> {
    for (const r of rows) this.telemetry.push({ ...structuredClone(r), id: randomUUID() });
  }

  async countTelemetry(name: string, opts: { since: number; userId?: string }): Promise<number> {
    return this.telemetry.filter(
      (t) =>
        t.name === name &&
        t.at >= opts.since &&
        (opts.userId === undefined || t.userId === opts.userId),
    ).length;
  }

  async listBonds(ownerId: string | null, creatureId: string): Promise<BondRecord[]> {
    return this.bonds
      .filter(
        (x) => x.ownerId === ownerId && (x.creatureA === creatureId || x.creatureB === creatureId),
      )
      .sort((p, q) => q.strength - p.strength)
      .map((x) => structuredClone(x));
  }

  async listAllBonds(ownerId: string | null, limit: number): Promise<BondRecord[]> {
    return this.bonds
      .filter((x) => x.ownerId === ownerId)
      .sort((p, q) => q.strength - p.strength)
      .slice(0, limit)
      .map((x) => structuredClone(x));
  }

  async createLetter(input: Omit<LetterRecord, 'id'>): Promise<LetterRecord> {
    const rec: LetterRecord = { ...input, id: randomUUID() };
    this.letters.push(rec);
    return structuredClone(rec);
  }

  async listLetters(ownerId: string | null, limit: number): Promise<LetterRecord[]> {
    return this.letters
      .filter((l) => l.ownerId === ownerId)
      .sort((a, b) => b.at - a.at)
      .slice(0, limit)
      .map((l) => structuredClone(l));
  }
}
