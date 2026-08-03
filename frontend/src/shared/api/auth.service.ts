import { http } from './http.ts';
import type { ApiUser } from './users.service.ts';

/**
 * `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`.
 *
 * Auth is a session cookie (`mg.sid`, HttpOnly), not a bearer token, so there
 * is nothing for this module to store or attach: the browser carries the cookie
 * and `http` is configured with `withCredentials`. Logging out is a server call
 * because only the server can destroy the session row — clearing a token client
 * side would leave it valid.
 */

export interface LoginCredentials {
  /** Trimmed and lowercased server-side, so `  BOSS@Example.COM ` works. */
  email: string;
  password: string;
}

export const authService = {
  /**
   * On success the `mg.sid` cookie is set with a 12-hour rolling idle expiry —
   * every authenticated request pushes the expiry back, so an active user is
   * never logged out mid-shift.
   *
   * Failure is deliberately uniform: unknown email, wrong password and
   * deactivated account all reject with `invalid_credentials`, so nothing here
   * can be used to work out which addresses have accounts. More than five
   * failures in fifteen minutes for one (IP, email) pair rejects with
   * `rate_limited` until the window expires, even for the correct password.
   */
  async login(credentials: LoginCredentials): Promise<ApiUser> {
    const response = await http.post<{ user: ApiUser }>('/auth/login', credentials);
    return response.data.user;
  },

  /** Clears the cookie and destroys the session. Requires one to begin with. */
  async logout(): Promise<void> {
    await http.post('/auth/logout');
  },

  /**
   * The current user, or an `ApiError` with `isUnauthorized` when there is no
   * valid session — which is how a client decides whether to show the app or
   * the login screen on boot.
   *
   * The row is re-read from the database on every authenticated request, so
   * this always reflects the current role and active status rather than a copy
   * taken at login.
   */
  async me(): Promise<ApiUser> {
    const response = await http.get<{ user: ApiUser }>('/auth/me');
    return response.data.user;
  },
};
