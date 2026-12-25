/**
 * db/client.ts — the Drizzle/Postgres client. Built from `DATABASE_URL` at the edge
 * (Railway injects it). Kept tiny so the engine never sees a database.
 */

import { drizzle } from 'drizzle-orm/node-postgres';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as schema from './schema.js';

export function makeDb(connectionString: string) {
  const pool = new pg.Pool({ connectionString });
  return drizzle(pool, { schema });
}

/** Any Postgres-speaking Drizzle handle: the pool, a transaction, or the tests' PGlite. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
