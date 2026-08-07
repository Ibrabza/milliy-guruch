import type { PoolClient } from 'pg';

import { query, withTransaction } from '../db/pool.ts';
import { PUBLIC_USER_COLUMNS, type PublicUser, type UserWithSecret } from '../domain/user.ts';
import { badRequest, conflict, forbidden, notFound } from '../errors.ts';
import { destroyUserSessions } from '../session.ts';
import { hashPassword, verifyPassword } from './passwords.ts';
import type { CreateUserInput, UpdateUserInput } from '../schemas/users.ts';

/** Postgres unique-violation SQLSTATE. */
const UNIQUE_VIOLATION = '23505';

/**
 * Used by requireAuth on every authenticated request.
 *
 * The `is_active` filter lives in the WHERE clause rather than in a caller-side
 * check so there is no version of "look up the session's user" that forgets it.
 */
export async function findActiveUserById(id: string): Promise<PublicUser | null> {
  const { rows } = await query<PublicUser>(
    `SELECT ${PUBLIC_USER_COLUMNS} FROM users WHERE id = $1 AND is_active = true`,
    [id],
  );
  return rows[0] ?? null;
}

/** Includes deactivated users -- for the admin views, which must show them. */
export async function findUserById(id: string): Promise<PublicUser | null> {
  const { rows } = await query<PublicUser>(
    `SELECT ${PUBLIC_USER_COLUMNS} FROM users WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

export async function listUsers(includeInactive: boolean): Promise<PublicUser[]> {
  const { rows } = await query<PublicUser>(
    `SELECT ${PUBLIC_USER_COLUMNS}
       FROM users
      ${includeInactive ? '' : 'WHERE is_active = true'}
      ORDER BY id`,
  );
  return rows;
}

export async function createUser(input: CreateUserInput): Promise<PublicUser> {
  const passwordHash = await hashPassword(input.password);

  // Omitted means "whatever the role implies": an administrator can edit and
  // delete records, an accountant cannot. Sending is_root explicitly is how you
  // create the one interesting case -- an administrator who maintains users and
  // the catalogue but may not rewrite what has been posted.
  const isRoot = input.is_root ?? input.role === 'root_admin';

  if (isRoot && input.role !== 'root_admin') {
    throw badRequest('is_root can only be granted to a root_admin');
  }

  try {
    const { rows } = await query<PublicUser>(
      `INSERT INTO users (email, full_name, password_hash, role, is_root)
            VALUES ($1, $2, $3, $4, $5)
         RETURNING ${PUBLIC_USER_COLUMNS}`,
      [input.email, input.full_name, passwordHash, input.role, isRoot],
    );

    // RETURNING with an explicit column list, so the hash that was just written
    // is never even read back into memory here.
    const user = rows[0];
    if (user === undefined) {
      throw new Error('INSERT ... RETURNING produced no row');
    }
    return user;
  } catch (err) {
    if (err instanceof Error && (err as { code?: string }).code === UNIQUE_VIOLATION) {
      throw conflict('A user with that email already exists');
    }
    throw err;
  }
}

/**
 * Change a user's role and/or active status.
 *
 * Both changes invalidate that user's existing sessions. requireAuth would
 * already pick up the new state on their next request, so this is not what
 * makes revocation correct -- it is what stops a deactivated account's session
 * rows lingering until they expire, and it means the guarantee does not rest on
 * a single mechanism.
 */
export async function updateUser(
  id: string,
  input: UpdateUserInput,
  actor: PublicUser,
): Promise<PublicUser> {
  // Self-lockout guard. Without it a root_admin can demote or deactivate
  // themselves, and if they were the last one the system has no route back to
  // user management short of running create-admin against the database.
  //
  // Combined with "you may only change other people", this keeps at least one
  // root_admin alive at all times: the last one standing cannot remove
  // themselves, and nobody else can remove them either.
  if (actor.id === id) {
    if (input.role !== undefined && input.role !== actor.role) {
      throw forbidden('You cannot change your own role');
    }
    if (input.is_active === false) {
      throw forbidden('You cannot deactivate your own account');
    }
    // Same reasoning as the role guard: the last root user revoking their own
    // permission leaves nobody able to grant it back, and the only route out is
    // an UPDATE run by hand against the database.
    if (input.is_root === false) {
      throw forbidden('You cannot revoke your own root permission');
    }
  }

  // Demotion takes the permission with it -- the database refuses an accountant
  // with is_root (users_is_root_requires_root_admin), and a PATCH that set only
  // `role` would otherwise fail with a constraint violation instead of doing
  // the obvious thing. Asking for both at once is contradictory and says so.
  const demoted = input.role !== undefined && input.role !== 'root_admin';

  if (demoted && input.is_root === true) {
    throw badRequest('is_root can only be granted to a root_admin');
  }

  const isRoot = demoted ? false : input.is_root;

  return withTransaction(async (client: PoolClient) => {
    const sets: string[] = [];
    const values: unknown[] = [];

    if (input.role !== undefined) {
      values.push(input.role);
      sets.push(`role = $${values.length}`);
    }
    if (isRoot !== undefined) {
      values.push(isRoot);
      sets.push(`is_root = $${values.length}`);
    }
    if (input.is_active !== undefined) {
      values.push(input.is_active);
      sets.push(`is_active = $${values.length}`);
    }

    // Guaranteed non-empty by the schema's refine(), but the array is built
    // dynamically and an empty SET is a syntax error rather than a no-op.
    if (sets.length === 0) {
      throw badRequest('Nothing to update');
    }

    values.push(id);

    const { rows } = await client.query<PublicUser>(
      `UPDATE users
          SET ${sets.join(', ')}
        WHERE id = $${values.length}
    RETURNING ${PUBLIC_USER_COLUMNS}`,
      values,
    );

    const updated = rows[0];
    if (updated === undefined) {
      throw notFound('User not found');
    }

    // updated_at is maintained by the trg_users_touch trigger from 0002, so it
    // is not set here.

    const roleChanged = input.role !== undefined || isRoot !== undefined;
    const deactivated = input.is_active === false;

    if (roleChanged || deactivated) {
      await destroyUserSessions(id);
    }

    return updated;
  });
}

/**
 * Set a user's password.
 *
 * Two callers, distinguished by *who is acting on whom* rather than by which
 * fields the request happened to include:
 *
 *   - self-service, which must prove knowledge of the current password;
 *   - a root_admin reset, which cannot.
 *
 * Deciding from the payload -- "verify current_password if it was supplied" --
 * would mean anyone could skip the check by leaving the field out.
 */
export async function changePassword(
  targetId: string,
  actor: PublicUser,
  input: { current_password?: string | undefined; new_password: string },
  currentSid: string,
): Promise<void> {
  const isSelf = actor.id === targetId;

  if (!isSelf && actor.role !== 'root_admin') {
    // Deliberately 403 and not 404: the caller is authenticated, so hiding the
    // existence of other users buys nothing here.
    throw forbidden("Only a root_admin can change another user's password");
  }

  // The one place in the application that reads password_hash. The row does not
  // leave this function.
  const { rows } = await query<UserWithSecret>(
    `SELECT ${PUBLIC_USER_COLUMNS}, password_hash FROM users WHERE id = $1`,
    [targetId],
  );
  const target = rows[0];

  if (target === undefined) {
    throw notFound('User not found');
  }

  if (isSelf) {
    if (input.current_password === undefined) {
      throw badRequest('current_password is required when changing your own password');
    }

    const ok = await verifyPassword(target.password_hash, input.current_password);
    if (!ok) {
      // 400, not 401: the session is perfectly valid, the supplied password is
      // not. A 401 here would tell a client to re-authenticate, which is the
      // wrong instruction and would log the user out of a working session.
      throw badRequest('Current password is incorrect');
    }
  }

  const newHash = await hashPassword(input.new_password);

  await query('UPDATE users SET password_hash = $1 WHERE id = $2', [newHash, targetId]);

  if (isSelf) {
    // Keep the session the user is changing their password from; kill the
    // others. That is the behaviour people expect from "change password", and
    // it evicts anyone who had piggybacked on a stolen cookie.
    await destroyUserSessions(targetId, currentSid);
  } else {
    // An admin reset is typically a response to a compromise or a departure, so
    // every session belonging to that account goes, with no exception.
    await destroyUserSessions(targetId);
  }
}
