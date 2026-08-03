import { query } from '../db/pool.ts';
import { PUBLIC_USER_COLUMNS, toPublicUser, type PublicUser, type UserWithSecret } from '../domain/user.ts';
import { HttpError } from '../errors.ts';
import { burnVerifyTime, verifyPassword } from './passwords.ts';

/**
 * The single failure returned by login, whatever actually went wrong.
 *
 * Built fresh each time rather than shared as a module constant so the stack
 * trace points at the real call site.
 */
function invalidCredentials(): HttpError {
  return new HttpError(401, 'Invalid email or password', { code: 'invalid_credentials' });
}

/**
 * Verify credentials.
 *
 * Three distinct things can go wrong -- no such account, wrong password,
 * account deactivated -- and all three produce the identical 401 with the
 * identical body. Anything else is an account-enumeration oracle: "unknown
 * email" versus "wrong password" tells an attacker which addresses are worth
 * attacking, and a distinguishable "deactivated" tells them which ex-employee
 * to target with a phishing mail.
 *
 * Timing is equalised the same way. Every path performs exactly one argon2
 * verification:
 *
 *   - no row found        -> verify against the dummy hash, discard the result
 *   - row with NULL hash  -> verify against the dummy hash inside verifyPassword
 *   - wrong password      -> a real, failing verification
 *   - deactivated         -> the password is verified *before* is_active is
 *                            consulted, so the expensive work happens either
 *                            way. Checking is_active first would make a
 *                            deactivated account answer in microseconds and
 *                            give the whole game away.
 */
export async function authenticate(email: string, password: string): Promise<PublicUser> {
  // lower(email) rather than a plain equality: the schema's UNIQUE constraint is
  // case-sensitive, and rows predating the auth work (created by the old
  // unauthenticated POST /api/users) may carry mixed case. Every write path now
  // normalises to lowercase, so this only matters for legacy rows. `users` is a
  // tens-of-rows table, so the unused index costs nothing measurable.
  const { rows } = await query<UserWithSecret>(
    `SELECT ${PUBLIC_USER_COLUMNS}, password_hash FROM users WHERE lower(email) = $1`,
    [email],
  );

  const user = rows[0];

  if (user === undefined) {
    await burnVerifyTime(password);
    throw invalidCredentials();
  }

  const passwordMatches = await verifyPassword(user.password_hash, password);

  if (!passwordMatches) {
    throw invalidCredentials();
  }

  if (!user.is_active) {
    throw invalidCredentials();
  }

  // The hash is dropped here, at the service boundary. Nothing above this line
  // ever receives a UserWithSecret.
  return toPublicUser(user);
}

/**
 * Stamp last_login_at.
 *
 * Separate from authenticate() and called only after the session has been
 * established, so a login that fails at the session-store step does not leave
 * a misleading timestamp.
 */
export async function recordLogin(userId: string): Promise<void> {
  await query('UPDATE users SET last_login_at = now() WHERE id = $1', [userId]);
}
