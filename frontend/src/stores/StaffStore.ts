import { makeAutoObservable, runInAction } from 'mobx';

import { ApiError, staffService } from '../shared/api/index.ts';
import type {
  CreateStaffInput,
  ListStaffParams,
  Staff,
  StaffSortKey,
  UpdateStaffInput,
} from '../shared/api/index.ts';
import type { Id } from '../shared/api/types.ts';
import type { ListMeta } from '../shared/api/pagination.ts';

/**
 * The people whose spending is on the company books.
 *
 * Server-paginated, unlike the counter's screens: staff and expenses grow
 * without bound, so there is no snapshot to derive them from and every filter
 * change is a request. The store therefore holds one page at a time plus the
 * query that produced it.
 *
 * `expenses_total` on each row is the server's, and goes stale the moment an
 * expense is written anywhere — which is why writing an expense reloads this
 * list too. There is no partial update to apply: the expense endpoints return
 * the expense, not the recomputed person.
 */
export class StaffStore {
  rows: Staff[] = [];
  meta: ListMeta = { page: 1, pageSize: 50, total: 0, totalPages: 0 };

  search = '';
  /** Undefined shows both; `false` is "no longer works here", not "deleted". */
  activeOnly: boolean | undefined = undefined;
  sort: StaffSortKey = 'full_name';
  order: 'asc' | 'desc' = 'asc';

  loading = false;
  error: string | null = null;

  constructor() {
    makeAutoObservable(this);
  }

  get isEmpty(): boolean {
    return !this.loading && this.rows.length === 0;
  }

  /** What the whole filtered set has spent, for the page header. */
  get totalSpent(): number {
    return this.rows.reduce((sum, person) => sum + person.expenses_total, 0);
  }

  /** Options for the expense form's person picker, already excluding retired staff. */
  get staffOptions() {
    return this.rows.map((person) => ({
      value: person.id,
      label: person.position ? `${person.full_name} — ${person.position}` : person.full_name,
      // A retired colleague cannot receive new spending; the server answers 400.
      disabled: !person.is_active,
    }));
  }

  private get params(): ListStaffParams {
    return {
      page: this.meta.page,
      pageSize: this.meta.pageSize,
      // Axios drops undefined, so a blank search is simply not sent.
      search: this.search.trim() || undefined,
      is_active: this.activeOnly,
      sort: this.sort,
      order: this.order,
    };
  }

  async load(): Promise<void> {
    this.loading = true;
    this.error = null;
    try {
      const result = await staffService.list(this.params);
      runInAction(() => {
        this.rows = result.data;
        this.meta = result.meta;
        this.loading = false;
      });
    } catch (cause) {
      runInAction(() => {
        this.error = describe(cause, 'Не удалось загрузить сотрудников');
        this.loading = false;
      });
    }
  }

  /**
   * Every filter resets to the first page.
   *
   * Staying on page 4 of a result set that now has two pages shows an empty
   * table and reads as "nothing matched", which is the single most common bug
   * in a filtered list.
   */
  setSearch(value: string): void {
    this.search = value;
    this.meta.page = 1;
  }

  setActiveOnly(value: boolean | undefined): void {
    this.activeOnly = value;
    this.meta.page = 1;
  }

  setSort(sort: StaffSortKey, order: 'asc' | 'desc'): void {
    this.sort = sort;
    this.order = order;
    this.meta.page = 1;
  }

  setPage(page: number): void {
    this.meta.page = page;
  }

  /* ── writes ─────────────────────────────────────────────────────────── */

  async addStaff(input: CreateStaffInput): Promise<Staff> {
    const person = await staffService.create(input);
    await this.load();
    return person;
  }

  async updateStaff(staffId: Id, input: UpdateStaffInput): Promise<void> {
    await staffService.update(staffId, input);
    await this.load();
  }

  /** Their expenses stay — see `staffService.remove`. */
  async removeStaff(staffId: Id): Promise<void> {
    await staffService.remove(staffId);
    await this.load();
  }
}

function describe(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message || fallback : fallback;
}
