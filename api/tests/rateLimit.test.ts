import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import request from 'supertest';

import { app, closeDatabase, createTestUser, resetDatabase,
  sharedServer,
} from './helpers.ts';

after(closeDatabase);

const LIMIT = 5;

function attemptLogin(email: string, password: string) {
  return request(sharedServer()).post('/api/auth/login').send({ email, password });
}

describe('login rate limiting', () => {
  beforeEach(resetDatabase);

  it('allows 5 failures then blocks the 6th with 429', async () => {
    await createTestUser({ email: 'ali@example.com', role: 'accountant' });

    for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
      const response = await attemptLogin('ali@example.com', 'wrong-password-here');
      assert.equal(response.status, 401, `attempt ${attempt} should still be a normal rejection`);
    }

    const blocked = await attemptLogin('ali@example.com', 'wrong-password-here');

    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error.code, 'rate_limited');
  });

  it('blocks the correct password too, once the limit is hit', async () => {
    const user = await createTestUser({ email: 'ali@example.com', role: 'accountant' });

    for (let attempt = 0; attempt < LIMIT; attempt += 1) {
      await attemptLogin(user.email, 'wrong-password-here');
    }

    // The whole point: an attacker who finds the password on attempt six still
    // cannot use it. A limiter that let a correct password through would only
    // slow guessing down, not stop it.
    const blocked = await attemptLogin(user.email, user.password);
    assert.equal(blocked.status, 429);
  });

  it('scopes the limit to the email, so one account cannot lock out another', async () => {
    await createTestUser({ email: 'ali@example.com', role: 'accountant' });
    const other = await createTestUser({ email: 'nodira@example.com', role: 'accountant' });

    for (let attempt = 0; attempt < LIMIT + 1; attempt += 1) {
      await attemptLogin('ali@example.com', 'wrong-password-here');
    }

    // Same IP -- both requests come from the test client -- but a different
    // email, so a different bucket. Keying on IP alone would fail this, and a
    // shared office NAT would take everyone down with one typo-prone user.
    const unaffected = await attemptLogin(other.email, other.password);
    assert.equal(unaffected.status, 200);
  });

  it('does not count successful logins against the limit', async () => {
    const user = await createTestUser({ email: 'ali@example.com', role: 'accountant' });

    for (let attempt = 0; attempt < LIMIT + 2; attempt += 1) {
      const response = await attemptLogin(user.email, user.password);
      assert.equal(response.status, 200, `successful attempt ${attempt + 1} should not be limited`);
    }
  });

  it('normalises the email so case variation cannot buy extra attempts', async () => {
    await createTestUser({ email: 'ali@example.com', role: 'accountant' });

    for (let attempt = 0; attempt < LIMIT; attempt += 1) {
      await attemptLogin('ali@example.com', 'wrong-password-here');
    }

    // Validation lowercases before the limiter sees the body, so this lands in
    // the bucket that is already exhausted rather than opening a fresh one.
    const blocked = await attemptLogin('ALI@EXAMPLE.COM', 'wrong-password-here');
    assert.equal(blocked.status, 429);
  });
});
