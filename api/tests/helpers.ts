import { createServer, type Server } from 'node:http';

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

/**
 * ---------------------------------------------------------------------------
 * One server per test file, not one per request
 * ---------------------------------------------------------------------------
 *
 * `request(app)` hands supertest an Express application rather than a listening
 * server, so supertest calls `app.listen(0)` itself, issues the request, and
 * closes the socket -- for *every* request. A suite that makes a few hundred of
 * them churns a few hundred ephemeral listeners, and on macOS a fraction of
 * those close races with the client, which surfaces as
 *
 *     Error: socket hang up  { code: 'ECONNRESET' }
 *
 * on an arbitrary test. It was rare enough to look like background noise until
 * a suite that makes many small sequential calls pushed it to roughly two runs
 * in five, always on a different test, never on an assertion.
 *
 * Listening once and pointing every request at that one server removes the
 * churn and the race with it. The server binds to an ephemeral port, so files
 * cannot collide with each other or with a dev server on 3000.
 *
 * Exported so the files that call `request(...)` directly rather than through
 * `agent()` -- the ones testing unauthenticated access -- can share it too.
 * Passing `app` there would reintroduce the churn for those requests alone.
 */
let server: Server | undefined;

export function sharedServer(): Server {
  if (server === undefined) {
    server = createServer(app);
    server.listen(0);
    // Deliberately *not* unref'd. Unref'ing looks like cheap insurance against a
    // file that forgets to close the server, and it buys a worse problem: the
    // listening socket stops holding the process open, so the runner can exit
    // with requests still in flight and report a run that silently executed
    // fewer tests than it has. That was observed once in ten runs -- 314 of 319
    // executed, zero failures, nothing to read in the output.
    //
    // The hang it protects against cannot happen here: every test file that
    // reaches this function also registers `after(closeDatabase)`, and the two
    // that do not (stock, stockConcurrency) never make an HTTP request, so they
    // never create a server to leak.
  }
  return server;
}

/**
 * Close the pool, and the shared server with it.
 *
 * Every test file already registers this in an `after` hook, which is why the
 * server teardown lives here rather than in a hook of its own that each file
 * would have to remember to add.
 */
export async function closeDatabase(): Promise<void> {
  if (server !== undefined) {
    const listening = server;
    server = undefined;
    await new Promise<void>((resolve) => listening.close(() => resolve()));
  }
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
  return request.agent(sharedServer());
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
