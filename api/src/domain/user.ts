/**
 * User shapes and the single rule that keeps password hashes out of responses.
 *
 * The rule is structural rather than a matter of discipline: `PublicUser` has no
 * `password_hash` field at all, and everything that reaches a controller is
 * typed as `PublicUser`. A hash can only be observed by code that explicitly
 * asks for `UserWithSecret`, which exists in exactly one place
 * (src/services/authService.ts) and never leaves it.
 */

export const ROLES = ['root_admin', 'accountant'] as const;

export type Role = (typeof ROLES)[number];

/**
 * A user as the rest of the application sees it.
 *
 * `id` is a string because the column is `bigint` and node-postgres returns
 * bigint as text to avoid silent precision loss -- see src/db/pool.ts.
 */
export interface PublicUser {
  id: string;
  email: string;
  full_name: string;
  role: Role;
  /**
   * The "root" permission -- may edit and delete records that have already been
   * posted. See migrations/0016_root_permission.sql for why this is a column of
   * its own rather than a synonym for `role === 'root_admin'`.
   *
   * Part of PublicUser (and so of GET /api/auth/me) because the client has to
   * render against it: a screen that offers a delete button the server will
   * refuse is worse than one that never offered it.
   */
  is_root: boolean;
  is_active: boolean;
  last_login_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * The one question every destructive endpoint asks.
 *
 * A function rather than `user.is_root` at each call site so that the rule has
 * one definition -- including the invariant that the permission only exists on
 * a root_admin, which the database also enforces
 * (users_is_root_requires_root_admin). If the two ever disagree, this is the
 * side that fails closed.
 */
export function hasRootPermission(user: PublicUser): boolean {
  return user.is_root && user.role === 'root_admin';
}

/**
 * Only ever produced by the credential lookup in authService, only ever
 * consumed by the verify step immediately after, and never returned from a
 * service to a controller.
 */
export interface UserWithSecret extends PublicUser {
  password_hash: string | null;
}

/**
 * The exact column list for every query whose result can reach a response.
 *
 * Written out rather than `SELECT *` on purpose: `*` would start leaking
 * password_hash the moment anybody hands the row to res.json(), and the leak
 * would be invisible in the diff that caused it. Adding a column to `users`
 * now requires a deliberate edit here before it becomes public.
 */
export const PUBLIC_USER_COLUMNS = `
  id,
  email,
  full_name,
  role,
  is_root,
  is_active,
  last_login_at,
  created_at,
  updated_at
` as const;

/**
 * Strip the hash off a row that was read with it.
 *
 * Destructuring is what does the work; the discarded binding is named with a
 * leading underscore so lint rules for unused variables leave it alone.
 */
export function toPublicUser(user: UserWithSecret): PublicUser {
  const { password_hash: _password_hash, ...rest } = user;
  return rest;
}
