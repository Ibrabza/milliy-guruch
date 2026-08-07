import request from 'supertest';
import type TestAgent from 'supertest/lib/agent.js';

import app from '../src/app.ts';
import { pool, query } from '../src/db/pool.ts';
import type { Role } from '../src/domain/user.ts';
import { resetLoginRateLimit } from '../src/middleware/rateLimit.ts';
import { hashPassword } from '../src/services/passwords.ts';
// Importing this also installs the NODE_ENV=test guard: the module throws at
// import time rather than let a suite empty a non-test database.
import { truncateAllTables } from './resetTables.ts';

export { app };

const TEST_PASSWORD = 'correct-horse-battery-staple';

/**
 * Clear the database between tests.
 *
 * Delegates to the shared reset in ./resetTables.ts rather than deleting the
 * handful of tables this suite happens to write. That distinction matters: the
 * runner executes every test file against one database, so rows left by the
 * stock suite are still there when this one starts, and a users-only reset hits
 * stock_movements_created_by_fkey the moment anything else has written a ledger
 * row. One reset for every suite is the only version that stays correct as
 * suites are added.
 */
export async function resetDatabase(): Promise<void> {
  await truncateAllTables();
  // Rate-limit counters live in process memory, not in Postgres, so truncating
  // does not clear them and a previous test's failed logins would leak into the
  // next one's budget.
  await resetLoginRateLimit();
}

/**
 * Kept as a named entry point for suites that only care about reference data.
 *
 * It is the same full reset -- the reference tables cannot be cleared in
 * isolation anyway, since every FK into them is ON DELETE RESTRICT and the
 * document tables above them have to go first regardless.
 */
export const resetCatalog = truncateAllTables;

export async function closeDatabase(): Promise<void> {
  await pool.end();
}

export interface TestUser {
  id: string;
  email: string;
  password: string;
  role: Role;
}

export async function createTestUser(options: {
  email: string;
  role: Role;
  password?: string;
  fullName?: string;
  isActive?: boolean;
  /**
   * The root permission. Defaults from the role, matching createUser: an
   * administrator can edit and delete records unless somebody says otherwise.
   * Pass `false` with role 'root_admin' to get the interesting case -- an
   * administrator without it.
   */
  isRoot?: boolean;
}): Promise<TestUser> {
  const password = options.password ?? TEST_PASSWORD;
  const passwordHash = await hashPassword(password);
  const isRoot = options.isRoot ?? options.role === 'root_admin';

  const { rows } = await query<{ id: string; email: string }>(
    `INSERT INTO users (email, full_name, password_hash, role, is_active, is_root)
          VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, email`,
    [
      options.email,
      options.fullName ?? 'Test User',
      passwordHash,
      options.role,
      options.isActive ?? true,
      isRoot,
    ],
  );

  const row = rows[0];
  if (row === undefined) {
    throw new Error('Failed to create test user');
  }

  return { id: row.id, email: row.email, password, role: options.role };
}

/**
 * A supertest agent holds the session cookie across requests, which is what
 * makes "log in, then call a protected route" testable at all.
 */
export function agent(): TestAgent {
  return request.agent(app);
}

/** Log in and return an agent carrying the resulting session cookie. */
export async function loginAs(user: TestUser): Promise<TestAgent> {
  const client = agent();

  const response = await client
    .post('/api/auth/login')
    .send({ email: user.email, password: user.password });

  if (response.status !== 200) {
    throw new Error(`Login failed for ${user.email}: ${response.status} ${response.text}`);
  }

  return client;
}

/** How many session rows exist for a user -- used to prove revocation happened. */
export async function countSessions(userId: string): Promise<number> {
  const { rows } = await query<{ count: string }>(
    `SELECT count(*)::text AS count FROM session WHERE sess ->> 'userId' = $1`,
    [userId],
  );
  return Number(rows[0]?.count ?? '0');
}
