import pg from 'pg';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import { config } from '../config/env.ts';

const { Pool } = pg;

// Prefer DATABASE_URL when provided, otherwise fall back to individual PG* vars.
export const pool = config.databaseUrl
  ? new Pool({ connectionString: config.databaseUrl })
  : new Pool(config.db);

pool.on('error', (err) => {
  console.error('Unexpected error on idle PostgreSQL client', err);
  // Killing the process on an idle-client error is right for a long-running
  // server (the pool is unusable) but would abort the test runner mid-suite.
  if (!config.isTest) {
    process.exit(-1);
  }
});

/**
 * Run a parameterized query against the pool.
 *
 * Note on ids: every id column in this schema is `bigint`, and node-postgres
 * returns bigint as a *string* rather than risk silent precision loss above
 * 2^53. That is deliberate and left alone -- ids therefore travel through the
 * application and out to JSON as strings.
 *
 * @param text SQL query text with $1, $2 placeholders.
 * @param params Values for the placeholders.
 */
export function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> {
  return pool.query<T>(text, params);
}

/**
 * Acquire a client for transactions. Remember to call client.release().
 */
export function getClient(): Promise<PoolClient> {
  return pool.connect();
}

/**
 * Run `fn` inside a transaction, committing on return and rolling back on
 * throw. Used by the multi-statement user mutations, where changing a role and
 * dropping that user's sessions must not be separable.
 */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
