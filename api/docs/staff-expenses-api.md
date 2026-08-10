# Staff & expenses API

> New here? Start with **[README.md](./README.md)** — the conventions on that
> page (ids as strings, the cookie session, `is_root` gating, the error
> envelope) apply to every endpoint below.

Two endpoints groups: `/api/staff` (who works here) and `/api/expenses` (what
they spent). Session rules, the error envelope and the id conventions are in
[api.md](./api.md); only what is specific to these routes is here.

- [The model in one paragraph](#the-model-in-one-paragraph)
- [Permissions](#permissions)
- [Staff](#staff)
- [Expenses](#expenses)
- [Filtering](#filtering)
- [Wiring the pages](#wiring-the-pages)
- [Traps](#traps)

---

## The model in one paragraph

A **staff member** is a person whose spending is on the company books. An
**expense** is one payment, attributed to exactly one staff member. A staff
member's total is the sum of their expenses — derived on read, never stored, so
it cannot drift from the rows it claims to summarise.

**Staff are not users.** `/api/users` is "who may sign in to this system";
`/api/staff` is "whose spending we track". A driver who fuels the van has a
staff record and no login; a bookkeeper may have both. The two sets overlap
without either containing the other, so they are separate tables with separate
endpoints. Do not try to resolve one from the other.

---

## Permissions

| Operation | Who |
| --- | --- |
| `GET /api/staff`, `GET /api/staff/:id` | Any signed-in user |
| `GET /api/expenses`, `GET /api/expenses/:id` | Any signed-in user |
| `POST /api/expenses` | Any signed-in user |
| `POST /api/staff` | `root_admin` |
| `PATCH` / `DELETE` on either | **Root permission** (`is_root`) |

The asymmetry is deliberate. A staff member is reference data that expenses hang
off, so creating one is administrative. An expense is an event, and recording an
event is the day job — an accountant who could not enter a fuel receipt could
not do their job. Rewriting either after the fact is an edit, and every edit in
this API needs the root permission.

Gate the controls on `auth.isRoot`, same as everywhere else.

---

## Staff

### `GET /api/staff` — session required

The standard `{ data, meta }` list envelope. Each row carries the person **and
their expense rollup**, so the list screen needs no request per person.

```json
{
  "data": [
    { "id": "1", "full_name": "Акмал Рахимов", "position": "Водитель",
      "phone": "+998901112233", "is_active": true,
      "expenses_total": 470000, "expenses_count": 2,
      "created_at": "…", "updated_at": "…" }
  ],
  "meta": { "page": 1, "pageSize": 50, "total": 1, "totalPages": 1 }
}
```

| Query param | Default | Notes |
| --- | --- | --- |
| `page` | `1` | |
| `pageSize` | `50` | Max 200; above it is a `400`, not a silent clamp |
| `search` | — | Case-insensitive over name, position and phone |
| `is_active` | — | `true` / `false`. Absent means both |
| `sort` | `full_name` | `full_name`, `position`, `is_active`, `expenses_total`, `created_at`, `updated_at` |
| `order` | `asc` | `asc` / `desc` |

`sort=expenses_total&order=desc` answers "who spends the most", which is usually
the first thing anyone wants from this screen.

Retired staff never appear, regardless of filters. `is_active: false` is a
different thing — "no longer working here", still visible, still attributable.

### `GET /api/staff/:id` — session required

`200` → `{ "staff": { … } }` with the same rollup fields. `404` if absent or
retired.

### `POST /api/staff` — root_admin

```json
{ "full_name": "Акмал Рахимов", "position": "Водитель", "phone": "+998901112233" }
```

`201` → `{ "staff": { … } }`. Only `full_name` is required; `position` and
`phone` are optional and come back `null` when unset.

**Names are not unique.** Two people called Акмал Рахимов is a fact about the
world, not a data-entry error — use `position`/`phone` to tell them apart in the
UI.

| Status | When |
| --- | --- |
| 400 | Blank `full_name`, or a field over its length limit |
| 403 | Caller is not a `root_admin` |

### `PATCH /api/staff/:id` — root permission

At least one of `full_name`, `position`, `phone`, `is_active`. An explicit
`null` clears `position` or `phone`; an omitted key leaves it alone. Empty body
is `400`.

Renaming re-labels every expense — `staff_name` is joined on read, never copied.

### `DELETE /api/staff/:id` — root permission

`204`. Someone who has never recorded an expense is removed outright; someone
who has is retired so their expenses stay attributable. Either way they leave
every list.

**Their expenses are not deleted.** Money the company spent stays spent when the
person who spent it leaves. A delete that quietly reduced the expense total
would be the most damaging kind of convenience.

---

## Expenses

### `POST /api/expenses` — session required

```json
{ "staff_id": "1", "title": "Бензин для доставки", "amount": 150000,
  "spent_on": "2026-08-03", "note": "Чек №42" }
```

`201` → `{ "expense": { … } }`

`staff_id`, `title`, `amount` and `spent_on` are required; `note` is optional.

- **`amount` must be positive.** Zero is not an expense and a negative one is a
  refund — a different event that would need its own record.
- **`spent_on` is when the money was spent**, not when the row was typed.
  Receipts arrive late; every filter and total keys on this date.

| Status | When |
| --- | --- |
| 400 | Bad amount, blank title, malformed date, or `staff_id` naming nobody (`field: "staff_id"`) |

Note that an unknown `staff_id` is a **`400`, not a `404`** — the thing that was
not found is named by the body, not the URL. Highlight the field.

### `GET /api/expenses/:id` — session required

`200` → `{ "expense": { … } }`, `404` if absent.

### `PATCH /api/expenses/:id` — root permission

At least one of `staff_id`, `title`, `amount`, `spent_on`, `note`. Changing
`staff_id` moves the expense — and its contribution to the total — to the other
person.

### `DELETE /api/expenses/:id` — root permission

`204`. A real delete: nothing references an expense row and the totals are sums
over them, so removing one is exactly "this expense never happened".

---

## Filtering

### `GET /api/expenses` — session required

This is the endpoint the expenses page is built on. The response is the standard
list envelope **plus a `summary` key**:

```json
{
  "data": [
    { "id": "3", "staff_id": "1", "staff_name": "Акмал Рахимов",
      "title": "Парковка", "amount": 20000, "spent_on": "2026-08-31",
      "note": null, "created_at": "…", "updated_at": "…" }
  ],
  "meta":    { "page": 1, "pageSize": 50, "total": 3, "totalPages": 1 },
  "summary": { "total": 620000, "count": 3 }
}
```

| Query param | Default | Notes |
| --- | --- | --- |
| `staff_id` | — | One person |
| `from` | — | `YYYY-MM-DD`, **inclusive** |
| `to` | — | `YYYY-MM-DD`, **inclusive** |
| `min_amount` | — | Inclusive |
| `max_amount` | — | Inclusive |
| `search` | — | Case-insensitive over title, note **and staff name** |
| `sort` | `spent_on` | `spent_on`, `amount`, `title`, `staff_name`, `created_at` |
| `order` | `desc` | Note: **`desc`**, unlike every other list. A ledger opens at the newest row |
| `page` / `pageSize` | `1` / `50` | Max 200 |

All filters combine with AND.

### `summary` is the whole filtered set, not the page

This is the key thing. `summary.total` is what **every expense matching the
filters** adds up to, ignoring pagination. Filter to one person and one month
and it answers "what did they spend that month" — the only reason anyone applies
those filters.

Do **not** sum `data` yourself: that gives "total on page 2 of 7", which is not
a number anybody wants. `summary.count` always equals `meta.total`.

### Dates are inclusive on both ends

`from=2026-08-01&to=2026-08-31` includes both the 1st and the 31st. An exclusive
upper bound would silently drop the last day of every month, which is the
classic version of this bug — there is a test pinning it.

A backwards range (`from` after `to`) is a **`400`**, not an empty list.
Answering it with zero rows would read as "they spent nothing".

---

## Wiring the pages

### Types

```ts
export interface Staff {
  id: Id;
  full_name: string;
  position: string | null;
  phone: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  /** Sum of their expenses. Derived server-side; never store or recompute it. */
  expenses_total: number;
  expenses_count: number;
}

export interface Expense {
  id: Id;
  staff_id: Id;
  /** Joined on read, so it always matches the staff member's current name. */
  staff_name: string;
  title: string;
  amount: number;
  spent_on: IsoDate;
  note: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExpenseListResult {
  data: Expense[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
  /** The whole filtered set, not this page. */
  summary: { total: number; count: number };
}

export interface ExpenseFilters {
  staff_id?: Id;
  from?: IsoDate;
  to?: IsoDate;
  min_amount?: number;
  max_amount?: number;
  search?: string;
  sort?: 'spent_on' | 'amount' | 'title' | 'staff_name' | 'created_at';
  order?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface CreateStaffInput {
  full_name: string;
  position?: string | null;
  phone?: string | null;
  is_active?: boolean;
}
export interface UpdateStaffInput {
  full_name?: string;
  position?: string | null;
  phone?: string | null;
  is_active?: boolean;
}

export interface CreateExpenseInput {
  staff_id: Id;
  title: string;
  amount: number;
  spent_on: IsoDate;
  note?: string | null;
}
export type UpdateExpenseInput = Partial<CreateExpenseInput>;
```

### Repository methods

```ts
async listStaff(params: { search?: string; is_active?: boolean } = {}) {
  const response = await http.get<{ data: Staff[]; meta: ListMeta }>('/staff', { params });
  return response.data;
}

async createStaff(input: CreateStaffInput): Promise<Staff> {
  const response = await http.post<{ staff: Staff }>('/staff', input);
  return response.data.staff;
}

async updateStaff(staffId: Id, input: UpdateStaffInput): Promise<Staff> {
  const response = await http.patch<{ staff: Staff }>(`/staff/${staffId}`, input);
  return response.data.staff;
}

async deleteStaff(staffId: Id): Promise<void> {
  await http.delete(`/staff/${staffId}`);
}

async listExpenses(filters: ExpenseFilters = {}): Promise<ExpenseListResult> {
  // Axios drops undefined params, so passing the filter object straight through
  // is safe — no need to strip empties by hand.
  const response = await http.get<ExpenseListResult>('/expenses', { params: filters });
  return response.data;
}

async createExpense(input: CreateExpenseInput): Promise<Expense> {
  const response = await http.post<{ expense: Expense }>('/expenses', input);
  return response.data.expense;
}

async updateExpense(expenseId: Id, input: UpdateExpenseInput): Promise<Expense> {
  const response = await http.patch<{ expense: Expense }>(`/expenses/${expenseId}`, input);
  return response.data.expense;
}

async deleteExpense(expenseId: Id): Promise<void> {
  await http.delete(`/expenses/${expenseId}`);
}
```

### The two screens

**Staff page** — `GET /api/staff`. One row per person with `full_name`,
`position`, `phone` and `expenses_total`. Clicking a row opens their expenses:
`GET /api/expenses?staff_id=<id>`, whose `summary.total` will match that
person's `expenses_total`.

**Expenses page** — `GET /api/expenses` with the filter bar bound to the query
params above. Render `summary.total` as the headline figure and re-request on
every filter change; the server does the arithmetic.

### When to refetch

| After | Refetch |
| --- | --- |
| creating / editing / deleting an **expense** | the expense list **and** the staff list (a total changed) |
| creating / editing / deleting a **staff member** | the staff list |
| any filter change | the expense list |

`expenses_total` on the staff list goes stale the moment an expense is written,
and there is no partial-update shortcut — the write endpoints return the expense,
not the recomputed staff row.

---

## Traps

1. **Never sum `data` to get a total.** Use `summary.total`. `data` is one page.
2. **`staff_id` naming nobody is a `400`, not a `404`**, with
   `field: "staff_id"`. Highlight the select, don't show a "not found" page.
3. **Date filters are inclusive.** Don't add a day to `to` to compensate — that
   would include a day the user did not ask for.
4. **The expense list defaults to `order=desc`.** Every other list in this API
   defaults to `asc`. If you share a generic list component, pass `order`
   explicitly rather than relying on its default.
5. **Deleting a staff member does not delete their expenses.** The expense total
   on the expenses page will not change. That is correct.
6. **A retired staff member cannot receive new expenses** (`400`). Build the
   staff select from `GET /api/staff`, which already excludes them, rather than
   from a cached list that might not.
