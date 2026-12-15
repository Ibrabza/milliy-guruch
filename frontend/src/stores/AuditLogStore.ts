import { makeAutoObservable, runInAction } from 'mobx';

import { ApiError, AUDIT_ACTIONS, AUDIT_ENTITIES, auditService, usersService } from '../shared/api/index.ts';
import type { ApiUser, AuditAction, AuditEntity, AuditEntry, AuditFilters } from '../shared/api/index.ts';
import type { ListMeta } from '../shared/api/pagination.ts';
import type { Id, IsoDate } from '../shared/api/types.ts';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SEARCH_DEBOUNCE_MS = 300;

/**
 * The change log: server-paginated, newest first.
 *
 * Shaped like `ExpensesStore` (filters reset to page 1, a backwards range is
 * refused before it is sent) plus the two things a log needs and a ledger does
 * not: the filters live in the URL, so "the history of sale #12" is a link,
 * and a request sequence number, so typing in the search box can never let an
 * older answer overwrite a newer one.
 */
export class AuditLogStore {
  rows: AuditEntry[] = [];
  meta: ListMeta = { page: 1, pageSize: 50, total: 0, totalPages: 0 };

  userId: Id | '' = '';
  entity: AuditEntity | '' = '';
  /** Only ever set from a link («История изменений» on a record). */
  entityId = '';
  action: AuditAction | '' = '';
  from: IsoDate = '';
  to: IsoDate = '';
  search = '';

  users: ApiUser[] = [];

  loading = false;
  error: string | null = null;
  /** Root was revoked mid-session; the page reacts by leaving. */
  forbidden = false;

  private seq = 0;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    makeAutoObservable<this, 'seq' | 'searchTimer'>(this, { seq: false, searchTimer: false });
  }

  get hasFilters(): boolean {
    return (
      this.userId !== '' ||
      this.entity !== '' ||
      this.entityId !== '' ||
      this.action !== '' ||
      this.from !== '' ||
      this.to !== '' ||
      this.search.trim() !== ''
    );
  }

  get rangeIsBackwards(): boolean {
    return this.from !== '' && this.to !== '' && this.from > this.to;
  }

  private get filters(): AuditFilters {
    return {
      page: this.meta.page,
      pageSize: this.meta.pageSize,
      user_id: this.userId || undefined,
      entity: this.entity || undefined,
      entity_id: this.entityId || undefined,
      action: this.action || undefined,
      from: this.from || undefined,
      to: this.to || undefined,
      search: this.search.trim() || undefined,
    };
  }

  /** What the URL should say. Empty filters are left out. */
  get searchParams(): Record<string, string> {
    const out: Record<string, string> = {};
    if (this.userId) out.user = this.userId;
    if (this.entity) out.entity = this.entity;
    if (this.entityId) out.entity_id = this.entityId;
    if (this.action) out.action = this.action;
    if (this.from) out.from = this.from;
    if (this.to) out.to = this.to;
    if (this.search.trim()) out.q = this.search.trim();
    if (this.meta.page > 1) out.page = String(this.meta.page);
    return out;
  }

  /** Restores the filters from a URL. Anything malformed is ignored, not sent. */
  applySearch(search: URLSearchParams): void {
    const entity = search.get('entity') ?? '';
    const action = search.get('action') ?? '';
    const from = search.get('from') ?? '';
    const to = search.get('to') ?? '';
    const page = Number(search.get('page'));

    this.userId = /^\d+$/.test(search.get('user') ?? '') ? search.get('user')! : '';
    this.entity = (AUDIT_ENTITIES as readonly string[]).includes(entity) ? (entity as AuditEntity) : '';
    this.entityId = this.entity ? (search.get('entity_id') ?? '').slice(0, 40) : '';
    this.action = (AUDIT_ACTIONS as readonly string[]).includes(action) ? (action as AuditAction) : '';
    this.from = ISO_DATE.test(from) ? from : '';
    this.to = ISO_DATE.test(to) ? to : '';
    this.search = search.get('q') ?? '';
    this.meta.page = Number.isInteger(page) && page > 0 ? page : 1;
  }

  async load(): Promise<void> {
    clearTimeout(this.searchTimer);
    if (this.rangeIsBackwards) {
      this.error = 'Дата «с» не может быть позже даты «по»';
      return;
    }

    const seq = ++this.seq;
    this.loading = true;
    this.error = null;
    try {
      const result = await auditService.list(this.filters);
      if (seq !== this.seq) return;
      runInAction(() => {
        this.rows = result.data;
        this.meta = result.meta;
        this.loading = false;
      });
    } catch (cause) {
      if (seq !== this.seq) return;
      runInAction(() => {
        this.loading = false;
        if (cause instanceof ApiError && cause.status === 403) this.forbidden = true;
        else this.error = describe(cause, 'Не удалось загрузить журнал');
      });
    }
  }

  /** Inactive users too: someone who has left still made the changes they made. */
  async loadUsers(): Promise<void> {
    try {
      const users = await usersService.list({ includeInactive: true });
      runInAction(() => {
        this.users = [...users].sort((a, b) =>
          (a.full_name || a.email).localeCompare(b.full_name || b.email, 'ru'),
        );
      });
    } catch {
      // The picker stays empty; the log itself still works.
    }
  }

  /* ── filters. Every one resets to the first page. ───────────────────── */

  setUserId(userId: Id | ''): void {
    this.userId = userId;
    this.meta.page = 1;
  }

  /** Changing the section drops a single-record filter that belonged to the old one. */
  setEntity(entity: AuditEntity | ''): void {
    this.entity = entity;
    this.entityId = '';
    this.meta.page = 1;
  }

  /** The whole history of one record, and nothing else. */
  showRecord(entity: AuditEntity, entityId: string): void {
    this.clearFilters();
    this.entity = entity;
    this.entityId = entityId;
  }

  acknowledgeForbidden(): void {
    this.forbidden = false;
  }

  clearEntityId(): void {
    this.entityId = '';
    this.meta.page = 1;
  }

  setAction(action: AuditAction | ''): void {
    this.action = action;
    this.meta.page = 1;
  }

  setFrom(from: IsoDate): void {
    this.from = from;
    this.meta.page = 1;
  }

  setTo(to: IsoDate): void {
    this.to = to;
    this.meta.page = 1;
  }

  /** Debounced: one request when the typing stops, not one per key. */
  setSearch(search: string): void {
    this.search = search;
    this.meta.page = 1;
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => void this.load(), SEARCH_DEBOUNCE_MS);
  }

  setPage(page: number): void {
    this.meta.page = page;
  }

  clearFilters(): void {
    this.userId = '';
    this.entity = '';
    this.entityId = '';
    this.action = '';
    this.from = '';
    this.to = '';
    this.search = '';
    this.meta.page = 1;
    this.error = null;
  }
}

function describe(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message || fallback : fallback;
}
