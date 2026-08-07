import { http } from './http.ts';

/**
 * `POST /api/users`, `GET /api/users`, … — user administration.
 *
 * Every route here is `root_admin` only, with one exception: `changePassword`,
 * which any authenticated user may call for their own account. A caller lacking
 * the role gets `403`, never `401` — they are logged in, they simply may not do
 * this.
 */

export const ROLES = ['root_admin', 'accountant'] as const;
export type Role = (typeof ROLES)[number];

/**
 * A user as every endpoint returns it. There is no `password_hash` field, in
 * this type or in any response — the server's `PublicUser` has no such column
 * in its select list.
 *
 * `id` is a string, not a number: the column is `bigint` and the driver returns
 * it as text rather than risk precision loss above 2^53. Timestamps are ISO
 * 8601 UTC strings, since that is what `res.json` makes of a `Date`.
 */
export interface ApiUser {
  id: string;
  email: string;
  full_name: string;
  role: Role;
  /**
   * The root permission: may this person change what has already been recorded?
   *
   * A narrowing of `root_admin`, not a synonym for it — an `accountant` cannot
   * hold it and a `root_admin` can have it withheld, which is how you make an
   * administrator who maintains users and the catalogue but may not rewrite the
   * books. Every `PATCH` and `DELETE` on an existing record requires it, so
   * this — never `role` — is what the edit and delete controls render against.
   */
  is_root: boolean;
  is_active: boolean;
  /** Reflects the *previous* login; the current one appears on the next request. */
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateUserInput {
  email: string;
  full_name: string;
  /** Minimum 12 characters. Length is the only rule — no composition checks. */
  password: string;
  /** Required: there is no default, because the other option is `root_admin`. */
  role: Role;
  /**
   * Defaults from the role — `true` for a `root_admin`, `false` otherwise — so
   * the common case needs no thought. `true` on an `accountant` is `400`.
   */
  is_root?: boolean;
}

/** A PATCH: omit a field to leave it alone. At least one is required. */
export interface UpdateUserInput {
  role?: Role;
  /**
   * Demotion carries the permission away with it: `{ role: 'accountant' }` on a
   * root user also clears this. Asking for both at once is `400`.
   */
  is_root?: boolean;
  is_active?: boolean;
}

export interface ChangePasswordInput {
  /**
   * Required when changing your own password, omitted when a `root_admin`
   * resets someone else's. Which rule applies is decided by the server from who
   * is acting on whom, not from whether this field is present.
   */
  current_password?: string;
  new_password: string;
}

export const usersService = {
  /** Active users only unless `includeInactive` is set. */
  async list(options: { includeInactive?: boolean } = {}): Promise<ApiUser[]> {
    const response = await http.get<{ users: ApiUser[] }>('/users', {
      // Sent only when true: the server's schema accepts the strings 'true' and
      // 'false', and omitting it is what selects the default.
      params: options.includeInactive ? { include_inactive: true } : undefined,
    });
    return response.data.users;
  },

  async get(id: string): Promise<ApiUser> {
    const response = await http.get<{ user: ApiUser }>(`/users/${id}`);
    return response.data.user;
  },

  async create(input: CreateUserInput): Promise<ApiUser> {
    const response = await http.post<{ user: ApiUser }>('/users', input);
    return response.data.user;
  },

  /**
   * Deactivating a user or changing their role takes effect immediately: it
   * destroys their sessions, so their very next request is rejected.
   *
   * There is no delete. Documents reference `users` under ON DELETE RESTRICT,
   * so removing one would either fail or destroy an audit trail — deactivate
   * with `{ is_active: false }` instead. You cannot demote or deactivate
   * yourself; the server answers 403.
   */
  async update(id: string, input: UpdateUserInput): Promise<ApiUser> {
    const response = await http.patch<{ user: ApiUser }>(`/users/${id}`, input);
    return response.data.user;
  },

  /**
   * Changing your own password destroys your other sessions but keeps this one.
   * An admin resetting someone else's destroys all of theirs.
   */
  async changePassword(id: string, input: ChangePasswordInput): Promise<void> {
    await http.post(`/users/${id}/password`, input);
  },
};
