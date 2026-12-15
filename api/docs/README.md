# API docs — start here

You are connecting a frontend to this API. Read this page, then the one document
covering the screen you are building. Everything else is reference.

| Document | What it covers |
| --- | --- |
| **[api.md](./api.md)** | Auth, the error envelope, users, warehouses. The conventions every other endpoint inherits. |
| **[wholesale-api.md](./wholesale-api.md)** | The counter: items, deliveries, clients, sales, suppliers, payments. |
| **[staff-expenses-api.md](./staff-expenses-api.md)** | Staff and company expenses, with the filter contract. |
| **[statistics-api.md](./statistics-api.md)** | The statistics dashboard: KPI tiles, trends, pies — every `/api/stats/*` endpoint, with example responses and how to chart each. Filters by client / supplier / item type / staff, and `/series` for a chart with toggled lines. |
| **[audit-log-api.md](./audit-log-api.md)** | The audit log: who changed what and when, with before/after. Root permission only. |
| **[imports.md](./imports.md)** | **All six Excel imports** — start here. The shared contract, and which import to use. |
| [client-import.md](./client-import.md) | Client balances file (specifics only). |
| [supplier-import.md](./supplier-import.md) | The three supplier files (specifics only). |
| [sales-import.md](./sales-import.md) | Sales history file (specifics only). |
| **[client-balances.md](./client-balances.md)** | Debt vs. **предоплата** — what to render when a client has paid ahead. |
| **[client-report-export.md](./client-report-export.md)** | The client statement screen and its Excel download. |
| [telegram-notifications.md](./telegram-notifications.md) | Sale notifications to a Telegram group. Server-side only — nothing for the frontend to wire. |
| [schema.md](./schema.md) | The database. Read it when a response shape puzzles you and you want the reason. |
| [examples.sql](./examples.sql) | Query cookbook. Backend reference; you will not need it. |

**Reading order for someone starting cold:** the conventions below → the doc for
your screen → `schema.md` only if something surprises you.

---

## Nine conventions that will bite you

These hold across *every* endpoint. Most integration bugs are one of these.

**1. Ids are strings, never numbers.** Every id column is `bigint`, and the
driver returns bigint as text rather than risk precision loss above 2^53. So
`"id": "3"`. Never `parseInt` an id — compare and pass them as strings.

**2. Auth is a cookie, not a bearer token.** `POST /api/auth/login` sets an
`mg.sid` cookie (`HttpOnly`, `SameSite=Lax`). Send `credentials: 'include'` —
axios: `withCredentials: true`. There is no token to store, and no header to
attach. In dev the Vite proxy keeps everything same-origin, so this Just Works;
in production the origin must be in `CORS_ORIGINS`.

**3. Gate destructive controls on `is_root`, not on `role`.**
`GET /api/auth/me` returns `is_root`. Every `PATCH` and `DELETE` in the API
requires it. Gating on `role === 'root_admin'` is wrong — an administrator can
hold the role with the permission withheld, and you would offer them buttons the
server refuses. Mirror the server's own test:

```ts
get isRoot() {
  return this.user !== null && this.user.is_root && this.user.role === 'root_admin';
}
```

**4. One error envelope, everywhere.**

```json
{ "error": { "code": "conflict", "message": "…", "field": "code", "details": [ … ] } }
```

Branch on `code`, never on `message` — messages get reworded. `field` names the
single offending input; `details` appears instead when several are wrong.
Wholesale, staff and expense messages are in Russian and written for counter
staff, so you can surface them directly.

**5. A bad id *in the body* is `400`, not `404`.** `POST /api/expenses` with a
`staff_id` naming nobody returns `400` with `field: "staff_id"`. A 404 would
read as "this endpoint does not exist". Highlight the field; do not navigate to
a not-found page.

**6. Two list shapes.** Reference data and staff/expenses are paginated:

```json
{ "data": [ … ], "meta": { "page": 1, "pageSize": 50, "total": 0, "totalPages": 0 } }
```

The counter is not: `GET /api/wholesale` returns the entire dataset in one read,
because every figure those screens show is derived across the whole set.
`GET /api/expenses` adds a third key, `summary` — see its doc.

**7. Money is a plain number; dates come in two flavours.** Amounts are whole
UZS as JSON numbers. `spent_on`, `date`, `paid_on` are calendar dates
(`"2026-08-31"`, no time, no zone). `created_at`/`updated_at` are ISO 8601 UTC
timestamps. Do not put a calendar date through `new Date()` and back — you will
lose a day east of Greenwich.

**8. Deleting rarely deletes.** A record with history is *retired*: it stops
appearing in lists, and the documents referencing it stay readable. Some deletes
return `200` with a body instead of `204` because they moved stock — see
`wholesale-api.md`. And some legitimately fail with `409`.

**9. `409` means nothing changed.** Every mutation is one transaction. After a
`409` the world is exactly as it was; no need to re-sync.

---

## Every endpoint, and who may call it

Generated from the live route table.

| Method | Path | Who |
| --- | --- | --- |
| POST | `/api/auth/login` | **public** |
| GET | `/api/health` | **public** |
| POST | `/api/auth/logout` | session |
| GET | `/api/auth/me` | session |
| GET | `/api/users`, `/api/users/:id` | root_admin |
| ~~POST~~ | `/api/users` | **removed** — accounts are created on the server with `npm run create-user` |
| PATCH | `/api/users/:id` | root_admin |
| POST | `/api/users/:id/password` | session (own) / root_admin (anyone) |
| GET | `/api/wholesale` | session |
| POST | `/api/wholesale/{item-types,items,incomes,clients,sales,payments}` | session |
| POST | `/api/wholesale/{suppliers,supplier-payments}` | session |
| GET | `/api/wholesale/suppliers`, `/api/wholesale/suppliers/:id` | session |
| GET | `/api/wholesale/clients/balances` | session — debt vs. **предоплата** |
| GET | `/api/wholesale/clients/:id/report`, `…/report.xlsx` | session |
| POST | `/api/wholesale/clients/import` | **root permission** |
| POST | `/api/wholesale/sales/import`, `…/payments/import` | **root permission** |
| POST | `/api/wholesale/suppliers/import`, `…/incomes/import`, `…/supplier-payments/import` | **root permission** |
| PATCH | `/api/wholesale/items/:id/min-qty` | session — *the one edit an accountant may make* |
| PATCH, DELETE | everything else under `/api/wholesale/*` | **root permission** |
| GET | `/api/staff`, `/api/staff/:id` | session |
| POST | `/api/staff` | root_admin |
| PATCH, DELETE | `/api/staff/:id` | **root permission** |
| GET | `/api/expenses`, `/api/expenses/:id` | session |
| POST | `/api/expenses` | session |
| PATCH, DELETE | `/api/expenses/:id` | **root permission** |
| GET | `/api/{warehouses,products,suppliers,customers}` (+ `/:id`) | session |
| POST | `/api/{warehouses,products,suppliers,customers}` | root_admin |
| PATCH, DELETE | `/api/{warehouses,products,suppliers,customers}/:id` | **root permission** |
| GET | `/api/settings` | session |
| GET | `/api/stats/{dashboard,overview,sales-trend,cash-flow,sales-by-type,top-items,top-clients,debtors,purchases-by-supplier,expenses-breakdown,inventory,series,filters}` | root permission — read-only aggregates |
| GET | `/api/audit-logs`, `/api/audit-logs/:id` | **root permission** — read-only |
| PATCH | `/api/settings` | **root permission** |

The rule behind the table: **adding is the day job, rewriting is not.** Anyone
signed in can post a sale, a delivery, a payment or an expense. Creating
reference data is `root_admin`. Changing or removing anything that already
exists needs the root permission.

Two endpoint groups reach the same rows by different routes —
`/api/wholesale/clients` and `/api/customers`, `/api/wholesale/suppliers` and
`/api/suppliers`. The wholesale ones are the counter's two-field view (name,
phone); the others carry the full commercial record (code, tax id, credit
limit). Both sit behind the same permission, so neither is a way around the
other. Use the wholesale pair for counter screens.

> `/api/settings` is not documented in detail here — it was added separately.
> Read `src/routes/settingsRoutes.ts`; it is short.

---

## Getting a session in dev

```bash
# from api/
npm run dev                      # :3000
# from frontend/
npm run dev                      # :5173, proxies /api to :3000

curl -s -c c.jar -X POST localhost:3000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"…","password":"…"}'
curl -s -b c.jar localhost:3000/api/auth/me     # confirm is_root
```

If login returns `500`, the server cannot reach the database — check `api/.env`.
A wrong password is `401`. Five failures in 15 minutes is `429`, and restarting
the server clears that counter.

---

## Checklist before you call an integration done

- [ ] Every destructive control is behind `auth.isRoot`.
- [ ] `field` on a `400` highlights the right input.
- [ ] Ids are compared as strings.
- [ ] Calendar dates are never round-tripped through `Date`.
- [ ] Responses that return affected entities are merged into the store, not
      discarded in favour of a full refetch.
- [ ] A `409` shows its message and leaves local state alone.
