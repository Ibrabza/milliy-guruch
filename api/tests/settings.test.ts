import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type TestAgent from 'supertest/lib/agent.js';

import { query } from '../src/db/pool.ts';
import { closeDatabase, createTestUser, loginAs, resetDatabase } from './helpers.ts';

after(closeDatabase);

/**
 * Business-wide settings.
 *
 * Three things worth proving, and they are different in kind.
 *
 * The gate: reading is open to anyone signed in, writing needs the root
 * permission — including the case that matters, an administrator who holds the
 * role with the permission withheld.
 *
 * The row: there is exactly one, it always exists, and a truncate does not take
 * it away. The whole schema depends on readers never handling "no settings yet".
 *
 * The echo: `GET /api/wholesale` carries the same object as `GET /api/settings`.
 * The counter reads the snapshot and would otherwise draw the clients screen
 * against a cutline nobody set.
 */

let root: TestAgent;
let adminWithoutRoot: TestAgent;
let accountant: TestAgent;

/**
 * The three callers the gate distinguishes. Re-runnable, because one case below
 * resets the database and takes their sessions with it — the users table is
 * truncated, so every cookie held here stops resolving.
 */
async function signInEveryone(suffix = ''): Promise<void> {
  root = await loginAs(
    await createTestUser({ email: `root${suffix}@test.local`, role: 'root_admin' }),
  );
  adminWithoutRoot = await loginAs(
    await createTestUser({
      email: `admin${suffix}@test.local`,
      role: 'root_admin',
      isRoot: false,
    }),
  );
  accountant = await loginAs(
    await createTestUser({ email: `acc${suffix}@test.local`, role: 'accountant' }),
  );
}

before(async () => {
  await resetDatabase();
  await signInEveryone();
});

/**
 * Back to the default between cases, without a truncate: the users logged in
 * above have to survive, and `app_settings` is not a table the suite's reset is
 * allowed to empty anyway — see the "always exists" case below.
 */
beforeEach(async () => {
  await query(
    `UPDATE app_settings SET client_loan_cutline = 0, updated_at = now(), updated_by = NULL
      WHERE id = 1`,
  );
});

describe('GET /api/settings', () => {
  it('is readable by anyone signed in', async () => {
    for (const client of [root, adminWithoutRoot, accountant]) {
      const response = await client.get('/api/settings');
      assert.equal(response.status, 200);
      assert.equal(response.body.settings.clientLoanCutline, 0);
    }
  });

  it('requires a session', async () => {
    const { agent } = await import('./helpers.ts');
    const response = await agent().get('/api/settings');
    assert.equal(response.status, 401);
  });

  it('reports who last changed it', async () => {
    await root.patch('/api/settings').send({ clientLoanCutline: 250000 });

    const response = await accountant.get('/api/settings');
    assert.equal(response.body.settings.clientLoanCutline, 250000);
    assert.ok(response.body.settings.updatedBy, 'updatedBy should name the root user');
    assert.ok(Date.parse(response.body.settings.updatedAt) > 0);
  });
});

describe('PATCH /api/settings', () => {
  it('sets the cutline for the root user', async () => {
    const response = await root.patch('/api/settings').send({ clientLoanCutline: 1_500_000 });

    assert.equal(response.status, 200);
    assert.equal(response.body.settings.clientLoanCutline, 1_500_000);

    // And it stuck, rather than being echoed back from the request body.
    const reread = await root.get('/api/settings');
    assert.equal(reread.body.settings.clientLoanCutline, 1_500_000);
  });

  it('accepts zero, which is how the cutline is switched off', async () => {
    await root.patch('/api/settings').send({ clientLoanCutline: 900000 });
    const response = await root.patch('/api/settings').send({ clientLoanCutline: 0 });

    assert.equal(response.status, 200);
    assert.equal(response.body.settings.clientLoanCutline, 0);
  });

  it('refuses an accountant', async () => {
    const response = await accountant.patch('/api/settings').send({ clientLoanCutline: 5 });

    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, 'forbidden');
  });

  it('refuses an administrator whose root permission was withheld', async () => {
    const response = await adminWithoutRoot.patch('/api/settings').send({ clientLoanCutline: 5 });

    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, 'forbidden');
  });

  it('leaves the value alone when it refuses', async () => {
    await root.patch('/api/settings').send({ clientLoanCutline: 400000 });
    await accountant.patch('/api/settings').send({ clientLoanCutline: 1 });

    const response = await root.get('/api/settings');
    assert.equal(response.body.settings.clientLoanCutline, 400000);
  });

  it('rejects a negative cutline', async () => {
    const response = await root.patch('/api/settings').send({ clientLoanCutline: -1 });

    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'bad_request');
  });

  it('rejects a body that changes nothing', async () => {
    const response = await root.patch('/api/settings').send({});
    assert.equal(response.status, 400);
  });

  it('rejects a misspelled field rather than answering 200 having done nothing', async () => {
    // Unknown keys are stripped by zod, so this arrives as `{}` — which is
    // exactly what the non-empty refinement is there to catch.
    const response = await root.patch('/api/settings').send({ clientLoanCutoff: 100 });
    assert.equal(response.status, 400);
  });

  it('rejects a cutline finer than the column can hold', async () => {
    const response = await root.patch('/api/settings').send({ clientLoanCutline: 1.00005 });
    assert.equal(response.status, 400);
  });
});

describe('the settings row', () => {
  it('survives the reset every suite runs, because readers assume it exists', async () => {
    await resetDatabase();

    const { rows } = await query<{ count: string }>(
      `SELECT count(*)::text AS count FROM app_settings`,
    );
    assert.equal(rows[0]?.count, '1');

    // Sign everyone back in: the reset took the users, and their sessions with
    // them, so the cases after this one would all be 401 otherwise.
    await signInEveryone('2');

    const response = await root.get('/api/settings');
    assert.equal(response.status, 200);
  });

  it('cannot be duplicated', async () => {
    await assert.rejects(() => query(`INSERT INTO app_settings (id) VALUES (2)`));
  });
});

describe('GET /api/wholesale', () => {
  it('carries the same settings object', async () => {
    await root.patch('/api/settings').send({ clientLoanCutline: 750000 });

    const [snapshot, settings] = await Promise.all([
      accountant.get('/api/wholesale'),
      accountant.get('/api/settings'),
    ]);

    assert.equal(snapshot.status, 200);
    assert.deepEqual(snapshot.body.settings, settings.body.settings);
    assert.equal(snapshot.body.settings.clientLoanCutline, 750000);
  });
});
