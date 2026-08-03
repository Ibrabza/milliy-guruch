import { makeAutoObservable, runInAction } from 'mobx';

import { ApiError, authService } from '../shared/api/index.ts';
import type { ApiUser } from '../shared/api/index.ts';

/**
 * Who is signed in, according to the server.
 *
 * Nothing about the session is stored here beyond the current user: the session
 * itself is an HttpOnly `mg.sid` cookie the browser carries and only the server
 * can mint or destroy. That is why `logout` is a request rather than a local
 * flag flip — clearing state alone would leave the session valid.
 */
export class AuthStore {
  user: ApiUser | null = null;
  error: string | null = null;
  /** True until the opening session probe answers, so the login screen does
   *  not flash in front of someone who is already signed in. */
  initialising = true;
  submitting = false;

  constructor() {
    makeAutoObservable(this);
  }

  get isAuthenticated(): boolean {
    return this.user !== null;
  }

  /** What the sidebar shows. Falls back to the address if no name is set. */
  get displayName(): string {
    if (!this.user) return '';
    return this.user.full_name.trim() || this.user.email;
  }

  /**
   * Asks the server whether the cookie we already hold is good. A 401 here is
   * the ordinary answer for "not signed in", not a failure worth reporting.
   */
  async restore(): Promise<void> {
    try {
      const user = await authService.me();
      runInAction(() => {
        this.user = user;
      });
    } catch {
      runInAction(() => {
        this.user = null;
      });
    } finally {
      runInAction(() => {
        this.initialising = false;
      });
    }
  }

  async login(email: string, password: string): Promise<boolean> {
    if (email.trim().length === 0 || password.length === 0) {
      this.error = 'Введите логин и пароль';
      return false;
    }

    this.submitting = true;
    this.error = null;

    try {
      const user = await authService.login({ email: email.trim(), password });
      runInAction(() => {
        this.user = user;
      });
      return true;
    } catch (cause) {
      runInAction(() => {
        this.error = describe(cause);
      });
      return false;
    } finally {
      runInAction(() => {
        this.submitting = false;
      });
    }
  }

  async logout(): Promise<void> {
    try {
      await authService.logout();
    } catch {
      // Already expired, or the server is unreachable. Either way the right
      // thing locally is to end the session rather than strand the user on a
      // screen they can no longer act on.
    } finally {
      runInAction(() => {
        this.user = null;
        this.error = null;
      });
    }
  }

  clearError(): void {
    this.error = null;
  }
}

/**
 * Turns a failure into something worth showing a person.
 *
 * The server's own messages are in English and written for API callers, so the
 * cases a user can actually hit get Russian copy here. `invalid_credentials`
 * covers unknown address, wrong password and deactivated account alike — the
 * API answers all three identically on purpose, and repeating that single
 * message is what keeps it impossible to tell which addresses have accounts.
 */
function describe(cause: unknown): string {
  if (!(cause instanceof ApiError)) return 'Не удалось войти. Попробуйте ещё раз';

  switch (cause.code) {
    case 'invalid_credentials':
      return 'Неверный логин или пароль';
    case 'rate_limited':
      return 'Слишком много попыток входа. Попробуйте через 15 минут';
    case 'bad_request':
      return 'Логин должен быть адресом электронной почты';
    case 'timeout':
      return 'Сервер не отвечает. Попробуйте ещё раз';
    case 'network_error':
      return 'Не удалось связаться с сервером';
    default:
      return cause.message;
  }
}
