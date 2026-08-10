import { makeAutoObservable, runInAction } from 'mobx';

import { ApiError, expensesService } from '../shared/api/index.ts';
import type {
  CreateExpenseInput,
  Expense,
  ExpenseFilters,
  ExpenseSortKey,
  UpdateExpenseInput,
} from '../shared/api/index.ts';
import type { Id, IsoDate } from '../shared/api/types.ts';
import type { ListMeta } from '../shared/api/pagination.ts';

/**
 * Company spending, filtered.
 *
 * Server-paginated and server-summed. The two matter for different reasons: the
 * page is what the table draws, and the *summary* is what the header shows —
 * it covers every expense matching the filters, not the page. Summing the rows
 * here would give "the total on page 2 of 7", which answers nothing anybody
 * asked. Filter to one person and one month and the summary is exactly the
 * question those filters were applied to ask.
 */
export class ExpensesStore {
  rows: Expense[] = [];
  meta: ListMeta = { page: 1, pageSize: 50, total: 0, totalPages: 0 };
  /** The whole filtered set. Never recomputed from `rows`. */
  summary = { total: 0, count: 0 };

  staffId: Id | '' = '';
  /** Both ends inclusive, as the API reads them. */
  from: IsoDate = '';
  to: IsoDate = '';
  search = '';
  /**
   * A ledger opens at its newest row, so this list defaults to `desc` — every
   * other list in the API defaults to `asc`, and the difference is deliberate.
   */
  sort: ExpenseSortKey = 'spent_on';
  order: 'asc' | 'desc' = 'desc';

  loading = false;
  error: string | null = null;

  constructor() {
    makeAutoObservable(this);
  }

  get isEmpty(): boolean {
    return !this.loading && this.rows.length === 0;
  }

  get hasFilters(): boolean {
    return this.staffId !== '' || this.from !== '' || this.to !== '' || this.search.trim() !== '';
  }

  /**
   * A backwards range is refused before it is sent: the API answers `400`, and
   * rightly — zero rows would read as "they spent nothing" rather than "your
   * dates are the wrong way round".
   */
  get rangeIsBackwards(): boolean {
    return this.from !== '' && this.to !== '' && this.from > this.to;
  }

  private get filters(): ExpenseFilters {
    return {
      page: this.meta.page,
      pageSize: this.meta.pageSize,
      staff_id: this.staffId || undefined,
      from: this.from || undefined,
      to: this.to || undefined,
      search: this.search.trim() || undefined,
      sort: this.sort,
      order: this.order,
    };
  }

  async load(): Promise<void> {
    if (this.rangeIsBackwards) {
      this.error = 'Дата «с» не может быть позже даты «по»';
      return;
    }

    this.loading = true;
    this.error = null;
    try {
      const result = await expensesService.list(this.filters);
      runInAction(() => {
        this.rows = result.data;
        this.meta = result.meta;
        this.summary = result.summary;
        this.loading = false;
      });
    } catch (cause) {
      runInAction(() => {
        this.error = describe(cause, 'Не удалось загрузить расходы');
        this.loading = false;
      });
    }
  }

  /* ── filters. Every one resets to the first page. ───────────────────── */

  setStaffId(staffId: Id | ''): void {
    this.staffId = staffId;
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

  setSearch(search: string): void {
    this.search = search;
    this.meta.page = 1;
  }

  setSort(sort: ExpenseSortKey, order: 'asc' | 'desc'): void {
    this.sort = sort;
    this.order = order;
    this.meta.page = 1;
  }

  setPage(page: number): void {
    this.meta.page = page;
  }

  clearFilters(): void {
    this.staffId = '';
    this.from = '';
    this.to = '';
    this.search = '';
    this.meta.page = 1;
    this.error = null;
  }

  /* ── writes ─────────────────────────────────────────────────────────── */

  async addExpense(input: CreateExpenseInput): Promise<Expense> {
    const expense = await expensesService.create(input);
    await this.load();
    return expense;
  }

  async updateExpense(expenseId: Id, input: UpdateExpenseInput): Promise<void> {
    await expensesService.update(expenseId, input);
    await this.load();
  }

  async removeExpense(expenseId: Id): Promise<void> {
    await expensesService.remove(expenseId);
    await this.load();
  }
}

function describe(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message || fallback : fallback;
}
