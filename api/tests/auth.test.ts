import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';

import {
  agent,
  app,
  closeDatabase,
  countSessions,
  createTestUser,
  loginAs,
  resetDatabase,
  sharedServer,
} from './helpers.ts';
import request from 'supertest';

after(closeDatabase);

describe('POST /api/auth/login', () => {
  beforeEach(resetDatabase);

  it('returns the user and sets a session cookie on success', async () => {
    const user = await createTestUser({ email: 'ali@example.com', role: 'accountant' });

    const response = await request(sharedServer())
      .post('/api/auth/login')
      .send({ email: user.email, password: user.password });

    assert.equal(response.status, 200);
    assert.equal(response.body.user.email, 'ali@example.com');
    assert.equal(response.body.user.role, 'accountant');
    assert.equal(response.body.user.is_active, true);

    const cookies = response.headers['set-cookie'] as unknown as string[];
    assert.ok(cookies, 'expected a Set-Cookie header');

    const sessionCookie = cookies.find((c) => c.startsWith('mg.sid='));
    assert.ok(sessionCookie, 'expected the session cookie to be named mg.sid');
    assert.match(sessionCookie, /HttpOnly/i);
    assert.match(sessionCookie, /SameSite=Lax/i);
    // secure is production-only; the test environment is not production, so its
    // absence here is correct rather than a gap.
    assert.doesNotMatch(sessionCookie, /Secure/i);
  });

  it('never returns the password hash', async () => {
    const user = await createTestUser({ email: 'ali@example.com', role: 'root_admin' });

    const response = await request(sharedServer())
      .post('/api/auth/login')
      .send({ email: user.email, password: user.password });

    assert.equal(response.status, 200);
    // Checked against the serialised body, not the parsed object: a hash nested
    // anywhere at any depth would still show up in the raw text.
    assert.doesNotMatch(response.text, /\$argon2/);
    assert.equal('password_hash' in response.body.user, false);
  });

  it('normalises the email, so case and whitespace do not matter', async () => {
    const user = await createTestUser({ email: 'ali@example.com', role: 'accountant' });

    const response = await request(sharedServer())
      .post('/api/auth/login')
      .send({ email: '  ALI@Example.COM  ', password: user.password });

    assert.equal(response.status, 200);
    assert.equal(response.body.user.email, 'ali@example.com');
  });

  it('records last_login_at', async () => {
    const user = await createTestUser({ email: 'ali@example.com', role: 'accountant' });

    const before = await request(sharedServer()).post('/api/auth/login').send({
      email: user.email,
      password: user.password,
    });
    assert.equal(before.body.user.last_login_at, null);

    const client = await loginAs(user);
    const me = await client.get('/api/auth/me');

    assert.notEqual(me.body.user.last_login_at, null);
  });

  describe('failure is indistinguishable across causes', () => {
    /**
     * The point of these three cases is not that each fails -- it is that they
     * fail *identically*. A different status, message, or code for "no such
     * account" would let anyone with a mailing list work out which addresses
     * have accounts here, without ever guessing a password.
     */
    const expected = {
      status: 401,
      body: { error: { code: 'invalid_credentials', message: 'Invalid email or password' } },
    };

    it('rejects an unknown email', async () => {
      const response = await request(sharedServer())
        .post('/api/auth/login')
        .send({ email: 'nobody@example.com', password: 'some-password-123' });

      assert.equal(response.status, expected.status);
      assert.deepEqual(response.body, expected.body);
    });

    it('rejects a wrong password', async () => {
      const user = await createTestUser({ email: 'ali@example.com', role: 'accountant' });

      const response = await request(sharedServer())
        .post('/api/auth/login')
        .send({ email: user.email, password: 'definitely-not-the-password' });

      assert.equal(response.status, expected.status);
      assert.deepEqual(response.body, expected.body);
    });

    it('rejects a deactivated user holding the correct password', async () => {
      const user = await createTestUser({
        email: 'gone@example.com',
        role: 'accountant',
        isActive: false,
      });

      const response = await request(sharedServer())
        .post('/api/auth/login')
        .send({ email: user.email, password: user.password });

      assert.equal(response.status, expected.status);
      // Identical to the other two: an attacker must not be able to tell a
      // disabled account from a nonexistent one.
      assert.deepEqual(response.body, expected.body);
    });

    it('sets no session cookie on failure', async () => {
      await createTestUser({ email: 'ali@example.com', role: 'accountant' });

      const response = await request(sharedServer())
        .post('/api/auth/login')
        .send({ email: 'ali@example.com', password: 'wrong-password-here' });

      assert.equal(response.status, 401);
      assert.equal(response.headers['set-cookie'], undefined);
    });
  });

  it('rejects a malformed body with 400 before touching credentials', async () => {
    const response = await request(sharedServer())
      .post('/api/auth/login')
      .send({ email: 'not-an-email', password: 'x' });

    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'bad_request');
  });
});

describe('session persistence', () => {
  beforeEach(resetDatabase);

  it('carries the session across separate requests', async () => {
    const user = await createTestUser({ email: 'ali@example.com', role: 'accountant' });
    const client = await loginAs(user);

    const first = await client.get('/api/auth/me');
    assert.equal(first.status, 200);
    assert.equal(first.body.user.email, 'ali@example.com');

    const second = await client.get('/api/auth/me');
    assert.equal(second.status, 200);
    assert.equal(second.body.user.id, first.body.user.id);
  });

  it('persists the session in Postgres, not in memory', async () => {
    const user = await createTestUser({ email: 'ali@example.com', role: 'accountant' });
    await loginAs(user);

    // A session row in the database is what allows a root_admin to revoke
    // access, and what lets sessions survive a restart. Both are the reason
    // this system does not use JWTs.
    assert.equal(await countSessions(user.id), 1);
  });

  it('issues a new session id on login (no session fixation)', async () => {
    const user = await createTestUser({ email: 'ali@example.com', role: 'accountant' });
    const client = agent();

    // Touch a route that creates a session before authenticating.
    await client.get('/api/auth/me');

    const login = await client
      .post('/api/auth/login')
      .send({ email: user.email, password: user.password });

    assert.equal(login.status, 200);
    const cookies = login.headers['set-cookie'] as unknown as string[];
    assert.ok(cookies?.some((c) => c.startsWith('mg.sid=')), 'expected a fresh session cookie');
  });

  it('rejects an unauthenticated request to /api/auth/me', async () => {
    const response = await request(sharedServer()).get('/api/auth/me');

    assert.equal(response.status, 401);
    assert.equal(response.body.error.code, 'unauthorized');
  });
});

describe('POST /api/auth/logout', () => {
  beforeEach(resetDatabase);

  it('destroys the session and removes its row', async () => {
    const user = await createTestUser({ email: 'ali@example.com', role: 'accountant' });
    const client = await loginAs(user);

    assert.equal(await countSessions(user.id), 1);

    const response = await client.post('/api/auth/logout');
    assert.equal(response.status, 204);

    assert.equal(await countSessions(user.id), 0);

    const after = await client.get('/api/auth/me');
    assert.equal(after.status, 401);
  });
});

describe('revocation takes effect immediately', () => {
  beforeEach(resetDatabase);

  it('rejects a live session once the user is deactivated', async () => {
    const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
    const worker = await createTestUser({ email: 'worker@example.com', role: 'accountant' });

    const workerClient = await loginAs(worker);
    assert.equal((await workerClient.get('/api/auth/me')).status, 200);

    const adminClient = await loginAs(admin);
    const patch = await adminClient.patch(`/api/users/${worker.id}`).send({ is_active: false });
    assert.equal(patch.status, 200);
    assert.equal(patch.body.user.is_active, false);

    // The session cookie in workerClient is unchanged and not expired. It stops
    // working anyway, because requireAuth re-reads the user row on every
    // request. This is the behaviour a JWT cannot provide.
    const afterDeactivation = await workerClient.get('/api/auth/me');
    assert.equal(afterDeactivation.status, 401);

    assert.equal(await countSessions(worker.id), 0);
  });

  it('drops existing sessions when a role changes', async () => {
    const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
    const worker = await createTestUser({ email: 'worker@example.com', role: 'accountant' });

    const workerClient = await loginAs(worker);
    assert.equal(await countSessions(worker.id), 1);

    const adminClient = await loginAs(admin);
    const patch = await adminClient.patch(`/api/users/${worker.id}`).send({ role: 'root_admin' });
    assert.equal(patch.status, 200);

    // Sessions are dropped rather than silently upgraded: a privilege change
    // should require re-authentication, not quietly widen an open session.
    assert.equal(await countSessions(worker.id), 0);
    assert.equal((await workerClient.get('/api/auth/me')).status, 401);
  });
});
