import { http } from './http.ts';
import type { Id, IsoDate } from './types.ts';
import type { ListMeta, Paginated } from './pagination.ts';

/**
 * `/api/staff` — the people whose spending is on the company books.
 *
 * **Staff are not users.** `/api/users` is "who may sign in"; this is "whose
 * spending we track". A driver who fuels the van has a staff record and no
 * login; a bookkeeper may have both. Neither set contains the other, so there is
 * no resolving one from the other — they are separate tables on purpose.
 *
 * Reading is open to anyone signed in. Creating needs `root_admin`; editing and
 * deleting need the root permission, like every other edit in this API.
 */

export interface Staff {
  id: Id;
  full_name: string;
  position: string | null;
  phone: string | null;
  is_active: boolean;
  /**
   * The sum of their expenses, derived server-side on every read.
   *
   * Never stored and never recomputed here: it goes stale the moment an expense
   * is written, and the write endpoints return the expense rather than the
   * recalculated person — so the fix is to re-read the list, not to patch this
   * figure locally.
   */
  expenses_total: number;
  expenses_count: number;
  created_at: string;
  updated_at: string;
}

export interface CreateStaffInput {
  full_name: string;
  position?: string | null;
  phone?: string | null;
}

/** A PATCH: an explicit `null` clears a field, an omitted key leaves it alone. */
export interface UpdateStaffInput {
  full_name?: string;
  position?: string | null;
  phone?: string | null;
  is_active?: boolean;
}

export const STAFF_SORT_KEYS = [
  'full_name',
  'position',
  'is_active',
  'expenses_total',
  'created_at',
  'updated_at',
] as const;

export type StaffSortKey = (typeof STAFF_SORT_KEYS)[number];

export interface ListStaffParams {
  page?: number;
  pageSize?: number;
  /** Case-insensitive over name, position and phone. */
  search?: string;
  /** Absent means both. `false` is "no longer works here", not "deleted". */
  is_active?: boolean;
  sort?: StaffSortKey;
  order?: 'asc' | 'desc';
}

export const staffService = {
  /**
   * Each row carries the person *and* their expense rollup, so a list screen
   * needs no request per person. Retired staff never appear, whatever the
   * filters say.
   */
  async list(params: ListStaffParams = {}): Promise<Paginated<Staff>> {
    // Axios drops undefined params, so the filter object passes straight
    // through and empty fields need no stripping by hand.
    const response = await http.get<{ data: Staff[]; meta: ListMeta }>('/staff', { params });
    return response.data;
  },

  async get(id: Id): Promise<Staff> {
    const response = await http.get<{ staff: Staff }>(`/staff/${id}`);
    return response.data.staff;
  },

  /**
   * `root_admin` only — a staff member is reference data that expenses hang
   * off, so creating one is administrative rather than part of the day job.
   *
   * Names are not unique: two people called Акмал Рахимов is a fact about the
   * world, not a data-entry error.
   */
  async create(input: CreateStaffInput): Promise<Staff> {
    const response = await http.post<{ staff: Staff }>('/staff', input);
    return response.data.staff;
  },

  /** Renaming re-labels every expense — the name is joined on read, not copied. */
  async update(id: Id, input: UpdateStaffInput): Promise<Staff> {
    const response = await http.patch<{ staff: Staff }>(`/staff/${id}`, input);
    return response.data.staff;
  },

  /**
   * Removes someone with no expenses, retires anyone who has some so their
   * spending stays attributable. Either way they leave every list.
   *
   * **Their expenses are not deleted.** Money the company spent stays spent
   * when the person who spent it leaves, so the expenses total does not move.
   */
  async remove(id: Id): Promise<void> {
    await http.delete(`/staff/${id}`);
  },
};

/* ── expenses ─────────────────────────────────────────────────────────── */

export interface Expense {
  id: Id;
  staff_id: Id;
  /** Joined on read, so it always matches the person's current name. */
  staff_name: string;
  title: string;
  amount: number;
  /** When the money was spent, not when the row was typed. */
  spent_on: IsoDate;
  note: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateExpenseInput {
  staff_id: Id;
  title: string;
  amount: number;
  spent_on: IsoDate;
  note?: string | null;
}

export type UpdateExpenseInput = Partial<CreateExpenseInput>;

export const EXPENSE_SORT_KEYS = [
  'spent_on',
  'amount',
  'title',
  'staff_name',
  'created_at',
] as const;

export type ExpenseSortKey = (typeof EXPENSE_SORT_KEYS)[number];

export interface ExpenseFilters {
  staff_id?: Id;
  /** `YYYY-MM-DD`, **inclusive** — as is `to`. */
  from?: IsoDate;
  to?: IsoDate;
  min_amount?: number;
  max_amount?: number;
  /** Case-insensitive over title, note and staff name. */
  search?: string;
  sort?: ExpenseSortKey;
  order?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface ExpenseListResult {
  data: Expense[];
  meta: ListMeta;
  /**
   * **The whole filtered set, not this page.**
   *
   * This is the figure a screen shows. Summing `data` would give "the total on
   * page 2 of 7", which is not a number anybody wants — filter to one person
   * and one month and `total` answers what they spent that month, which is the
   * only reason those filters exist. `count` always equals `meta.total`.
   */
  summary: { total: number; count: number };
}

export const expensesService = {
  async list(filters: ExpenseFilters = {}): Promise<ExpenseListResult> {
    const response = await http.get<ExpenseListResult>('/expenses', { params: filters });
    return response.data;
  },

  async get(id: Id): Promise<Expense> {
    const response = await http.get<{ expense: Expense }>(`/expenses/${id}`);
    return response.data.expense;
  },

  /**
   * Open to anyone signed in: recording an event is the day job, and an
   * accountant who could not enter a fuel receipt could not do it.
   *
   * A `staff_id` naming nobody is a `400` with `field: "staff_id"`, not a
   * `404` — the thing that was not found is named by the body, not the URL.
   */
  async create(input: CreateExpenseInput): Promise<Expense> {
    const response = await http.post<{ expense: Expense }>('/expenses', input);
    return response.data.expense;
  },

  /** Changing `staff_id` moves the expense, and its total, to the other person. */
  async update(id: Id, input: UpdateExpenseInput): Promise<Expense> {
    const response = await http.patch<{ expense: Expense }>(`/expenses/${id}`, input);
    return response.data.expense;
  },

  /** A real delete: nothing references an expense and the totals are sums. */
  async remove(id: Id): Promise<void> {
    await http.delete(`/expenses/${id}`);
  },
};
