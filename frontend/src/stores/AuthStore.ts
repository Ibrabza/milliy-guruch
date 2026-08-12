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

  /**
   * Whether this user may correct or remove existing records.
   *
   * Everyone signed in can *add* — an accountant records sales, deliveries and
   * payments all day. Rewriting or deleting one is a different act: it changes
   * figures other people have already read and acted on, and every `PATCH` and
   * `DELETE` in the API requires the root permission for it. The controls are
   * absent, not disabled, for anyone else: a button guaranteed to come back
   * `403` should not be on the screen.
   *
   * The test mirrors the server's own (`hasRootPermission`), and it is
   * deliberately not `role === 'root_admin'`: the permission is a narrowing of
   * that role, so an administrator can hold the role with `is_root` withheld —
   * they maintain users and the catalogue but may not rewrite the books. Gating
   * on the role alone would offer all of them controls the server refuses.
   */
  get isRoot(): boolean {
    return this.user !== null && this.user.is_root && this.user.role === 'root_admin';
  }

  /**
   * Whether this user may see the buying side of the business: what goods cost
   * us, and who we buy them from.
   *
   * A different question from `isRoot` above, which asks what someone may
   * *change*. This one is about what they may *know* — an accountant records
   * sales and payments all day without ever needing the margin on a sack of
   * rice or a supplier's mobile number, and those are the two facts a person
   * needs in order to take the business elsewhere.
   *
   * It reads `isRoot` today because that is the line drawn: only root sees it.
   * Kept as its own name rather than spelling `isRoot` at each site so the two
   * rules can part company later without hunting for which of the checks meant
   * "may edit" and which meant "may see".
   *
   * **This hides, it does not protect.** `GET /api/wholesale` still returns
   * every item's price and `GET /wholesale/suppliers` still returns every
   * phone number, to whoever is signed in — so anybody who opens the network
   * tab reads both. Making this a real restriction means withholding the
   * fields server-side.
   */
  get canSeePurchasing(): boolean {
    return this.isRoot;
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
