import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import request from 'supertest';

import {
  app,
  closeDatabase,
  countSessions,
  createTestUser,
  loginAs,
  resetDatabase,
  sharedServer,
} from './helpers.ts';

after(closeDatabase);

const NEW_PASSWORD = 'a-completely-new-password';

describe('role enforcement on protected routes', () => {
  beforeEach(resetDatabase);

  it('lets a root_admin list users', async () => {
    const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
    await createTestUser({ email: 'worker@example.com', role: 'accountant' });

    const client = await loginAs(admin);
    const response = await client.get('/api/users');

    assert.equal(response.status, 200);
    assert.equal(response.body.users.length, 2);
    assert.doesNotMatch(response.text, /\$argon2/);
    assert.equal('password_hash' in response.body.users[0], false);
  });

  it('rejects an accountant with 403, not 401', async () => {
    const worker = await createTestUser({ email: 'worker@example.com', role: 'accountant' });
    const client = await loginAs(worker);

    const response = await client.get('/api/users');

    // 403 and not 401: the caller is authenticated, they simply may not do
    // this. A 401 would tell a correctly-logged-in user to log in again.
    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, 'forbidden');
  });

  it('rejects an unauthenticated request with 401', async () => {
    const response = await request(sharedServer()).get('/api/users');

    assert.equal(response.status, 401);
    assert.equal(response.body.error.code, 'unauthorized');
  });

  it('enforces the role on every root_admin route', async () => {
    const worker = await createTestUser({ email: 'worker@example.com', role: 'accountant' });
    const target = await createTestUser({ email: 'other@example.com', role: 'accountant' });
    const client = await loginAs(worker);

    const attempts = [
      client.get('/api/users'),
      client.get(`/api/users/${target.id}`),
      client.post('/api/users').send({
        email: 'new@example.com',
        full_name: 'New Person',
        password: 'a-valid-long-password',
        role: 'root_admin',
      }),
      client.patch(`/api/users/${target.id}`).send({ role: 'root_admin' }),
    ];

    for (const response of await Promise.all(attempts)) {
      assert.equal(response.status, 403);
    }
  });
});

describe('POST /api/users', () => {
  beforeEach(resetDatabase);

  it('creates a user that can then log in', async () => {
    const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
    const client = await loginAs(admin);

    const created = await client.post('/api/users').send({
      email: 'Nodira@Example.com',
      full_name: 'Nodira',
      password: 'a-valid-long-password',
      role: 'accountant',
    });

    assert.equal(created.status, 201);
    assert.equal(created.body.user.email, 'nodira@example.com');
    assert.equal(created.body.user.role, 'accountant');
    assert.doesNotMatch(created.text, /\$argon2/);

    const login = await request(sharedServer())
      .post('/api/auth/login')
      .send({ email: 'nodira@example.com', password: 'a-valid-long-password' });

    assert.equal(login.status, 200);
  });

  it('rejects a password under 12 characters', async () => {
    const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
    const client = await loginAs(admin);

    const response = await client.post('/api/users').send({
      email: 'nodira@example.com',
      full_name: 'Nodira',
      password: 'short',
      role: 'accountant',
    });

    assert.equal(response.status, 400);
    assert.ok(
      response.body.error.details.some((d: { field: string }) => d.field === 'password'),
      'expected a validation error naming the password field',
    );
  });

  it('rejects a duplicate email with 409', async () => {
    const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
    const client = await loginAs(admin);

    const response = await client.post('/api/users').send({
      email: 'admin@example.com',
      full_name: 'Impostor',
      password: 'a-valid-long-password',
      role: 'accountant',
    });

    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, 'conflict');
  });

  it('strips unknown fields rather than trusting them', async () => {
    const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
    const client = await loginAs(admin);

    const response = await client.post('/api/users').send({
      email: 'nodira@example.com',
      full_name: 'Nodira',
      password: 'a-valid-long-password',
      role: 'accountant',
      is_active: false,
      last_login_at: '2020-01-01T00:00:00Z',
    });

    assert.equal(response.status, 201);
    // Neither smuggled field is in the schema, so zod drops them.
    assert.equal(response.body.user.is_active, true);
    assert.equal(response.body.user.last_login_at, null);
  });
});

describe('PATCH /api/users/:id', () => {
  beforeEach(resetDatabase);

  it('deactivates rather than deletes, preserving the row', async () => {
    const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
    const worker = await createTestUser({ email: 'worker@example.com', role: 'accountant' });
    const client = await loginAs(admin);

    const patched = await client.patch(`/api/users/${worker.id}`).send({ is_active: false });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.user.is_active, false);

    // Still present -- historical documents reference users via created_by
    // under ON DELETE RESTRICT, so the row must survive.
    const fetched = await client.get(`/api/users/${worker.id}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.body.user.id, worker.id);

    // ...but hidden from the default listing.
    const listed = await client.get('/api/users');
    assert.equal(
      listed.body.users.some((u: { id: string }) => u.id === worker.id),
      false,
    );

    const listedAll = await client.get('/api/users?include_inactive=true');
    assert.equal(
      listedAll.body.users.some((u: { id: string }) => u.id === worker.id),
      true,
    );
  });

  it('refuses to let an admin deactivate themselves', async () => {
    const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
    const client = await loginAs(admin);

    const response = await client.patch(`/api/users/${admin.id}`).send({ is_active: false });

    // Without this guard the last root_admin can lock the organisation out of
    // its own user management, recoverable only by running create-admin again.
    assert.equal(response.status, 403);
  });

  it('refuses to let an admin demote themselves', async () => {
    const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
    const client = await loginAs(admin);

    const response = await client.patch(`/api/users/${admin.id}`).send({ role: 'accountant' });

    assert.equal(response.status, 403);
  });

  it('rejects an empty patch body', async () => {
    const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
    const worker = await createTestUser({ email: 'worker@example.com', role: 'accountant' });
    const client = await loginAs(admin);

    const response = await client.patch(`/api/users/${worker.id}`).send({});

    assert.equal(response.status, 400);
  });

  it('returns 404 for a user that does not exist', async () => {
    const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
    const client = await loginAs(admin);

    const response = await client.patch('/api/users/999999').send({ role: 'accountant' });

    assert.equal(response.status, 404);
  });

  it('rejects a non-numeric id at the boundary', async () => {
    const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
    const client = await loginAs(admin);

    const response = await client.patch('/api/users/not-an-id').send({ role: 'accountant' });

    assert.equal(response.status, 400);
  });

  it('rejects an id larger than a bigint at the boundary', async () => {
    const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
    const client = await loginAs(admin);

    // Would otherwise reach Postgres and come back as a 500 from a bigint
    // overflow rather than a 400 about a bad request.
    const response = await client
      .patch('/api/users/99999999999999999999999')
      .send({ role: 'accountant' });

    assert.equal(response.status, 400);
  });
});

describe('POST /api/users/:id/password', () => {
  beforeEach(resetDatabase);

  it('lets an accountant change their own password with the current one', async () => {
    const worker = await createTestUser({ email: 'worker@example.com', role: 'accountant' });
    const client = await loginAs(worker);

    const response = await client
      .post(`/api/users/${worker.id}/password`)
      .send({ current_password: worker.password, new_password: NEW_PASSWORD });

    assert.equal(response.status, 204);

    const oldPassword = await request(sharedServer())
      .post('/api/auth/login')
      .send({ email: worker.email, password: worker.password });
    assert.equal(oldPassword.status, 401);

    const newPassword = await request(sharedServer())
      .post('/api/auth/login')
      .send({ email: worker.email, password: NEW_PASSWORD });
    assert.equal(newPassword.status, 200);
  });

  it('rejects a self-change without the current password', async () => {
    const worker = await createTestUser({ email: 'worker@example.com', role: 'accountant' });
    const client = await loginAs(worker);

    const response = await client
      .post(`/api/users/${worker.id}/password`)
      .send({ new_password: NEW_PASSWORD });

    // Otherwise a borrowed unlocked laptop is a permanent account takeover.
    assert.equal(response.status, 400);
  });

  it('rejects a self-change with the wrong current password', async () => {
    const worker = await createTestUser({ email: 'worker@example.com', role: 'accountant' });
    const client = await loginAs(worker);

    const response = await client
      .post(`/api/users/${worker.id}/password`)
      .send({ current_password: 'not-the-right-one', new_password: NEW_PASSWORD });

    assert.equal(response.status, 400);
  });

  it('keeps the caller signed in but drops their other sessions', async () => {
    const worker = await createTestUser({ email: 'worker@example.com', role: 'accountant' });

    const first = await loginAs(worker);
    const second = await loginAs(worker);
    assert.equal(await countSessions(worker.id), 2);

    const response = await second
      .post(`/api/users/${worker.id}/password`)
      .send({ current_password: worker.password, new_password: NEW_PASSWORD });
    assert.equal(response.status, 204);

    // The session that made the change survives...
    assert.equal((await second.get('/api/auth/me')).status, 200);
    // ...every other one is evicted, which is what makes "change your password"
    // a useful response to a stolen cookie.
    assert.equal((await first.get('/api/auth/me')).status, 401);
    assert.equal(await countSessions(worker.id), 1);
  });

  it('lets a root_admin reset another user without the current password', async () => {
    const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
    const worker = await createTestUser({ email: 'worker@example.com', role: 'accountant' });

    const workerClient = await loginAs(worker);
    const adminClient = await loginAs(admin);

    const response = await adminClient
      .post(`/api/users/${worker.id}/password`)
      .send({ new_password: NEW_PASSWORD });

    assert.equal(response.status, 204);

    // An admin reset is usually a response to a compromise or a departure, so
    // every session belonging to that account goes, with no exception.
    assert.equal(await countSessions(worker.id), 0);
    assert.equal((await workerClient.get('/api/auth/me')).status, 401);

    const login = await request(sharedServer())
      .post('/api/auth/login')
      .send({ email: worker.email, password: NEW_PASSWORD });
    assert.equal(login.status, 200);
  });

  it("forbids an accountant changing someone else's password", async () => {
    const worker = await createTestUser({ email: 'worker@example.com', role: 'accountant' });
    const victim = await createTestUser({ email: 'victim@example.com', role: 'accountant' });
    const client = await loginAs(worker);

    const response = await client
      .post(`/api/users/${victim.id}/password`)
      .send({ new_password: NEW_PASSWORD });

    assert.equal(response.status, 403);

    // And the victim's password is untouched.
    const login = await request(sharedServer())
      .post('/api/auth/login')
      .send({ email: victim.email, password: victim.password });
    assert.equal(login.status, 200);
  });

  it('enforces the 12 character minimum on the new password', async () => {
    const worker = await createTestUser({ email: 'worker@example.com', role: 'accountant' });
    const client = await loginAs(worker);

    const response = await client
      .post(`/api/users/${worker.id}/password`)
      .send({ current_password: worker.password, new_password: 'short' });

    assert.equal(response.status, 400);
  });
});
