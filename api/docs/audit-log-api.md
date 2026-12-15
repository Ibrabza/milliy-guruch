# Audit log — `/api/audit-logs`

> Start with **[README.md](./README.md)** for the shared conventions (string ids,
> cookie auth, the error envelope, the `{ data, meta }` list envelope).

A record of **every data change** made through the API: who did it, when, to
which record, and what the record looked like before and after. Read-only.

**Who may read it:** users with the **root permission** only (`is_root` on
`GET /api/auth/me`, checked by `requireRoot`). An accountant, or an
administrator with the permission withheld, gets `403`. No session is `401`.
Gate the screen on `auth.isRoot`, as every destructive control already is.

---

## What gets a row

One row per successful **business action**:

- every `POST`, `PATCH` and `DELETE` that changes data under `/api/wholesale`,
  `/api/expenses`, `/api/staff`, `/api/settings`, `/api/warehouses`,
  `/api/products`, `/api/suppliers`, `/api/customers`;
- every Excel import (one row per file, not per line).

Not logged: sign-in/sign-out and sessions, user management (`/api/users`), and
reads. Those are access events, not data changes.

**One action, one row.** Deleting a sale cancels the order, removes the till
payment and posts a compensating stock adjustment — that is one row,
"Продажа #12 … удалена", not three. The stock movements themselves are already
recorded in the append-only stock ledger.

**Failed changes leave no row.** The log row is written in the same database
transaction as the change: a `409` (e.g. deleting a delivery whose goods have
been sold), a validation error or a crash rolls both back. A committed change
always has its row.

**No-ops are not logged:** deleting a record that was already retired returns
`204` and writes nothing (the first delete was logged). A dry-run import
(`?dryRun=true`) writes nothing.

**The log cannot be edited.** `UPDATE`, `DELETE` and `TRUNCATE` on the table are
refused by a database trigger, as on the stock ledger.

---

## Row fields

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | |
| `occurredAt` | ISO 8601 timestamp (UTC) | When the change committed. |
| `user` | `{ id, fullName, email }` | Who made it. The user's *current* name. |
| `action` | `create` \| `update` \| `delete` \| `import` | |
| `entity` | see below | The kind of record. |
| `entityId` | string \| null | The record's id. `null` for an import (many records). `"1"` for settings. |
| `summary` | string | One line in Russian, written at the time of the change (names as they were then). |
| `meta` | object \| null | Extra facts — see below. |
| `before` | object \| null | **Detail endpoint only.** The record before the change. `null` for `create` and `import`. |
| `after` | object \| null | **Detail endpoint only.** The record after the change. `null` for `delete` and `import`. |
| `changedFields` | string[] | **Detail endpoint only.** Top-level keys whose value differs between `before` and `after`. Empty for create/delete/import. |

### `entity` values

By **table**, not by route, so the whole history of one record is one filter
(`?entity=item&entity_id=7`) whichever screen it was edited from.

| `entity` | Written by | `before`/`after` shape |
| --- | --- | --- |
| `item_type` | `/api/wholesale/item-types` | `{ id, name }` |
| `item` | `/api/wholesale/items` (incl. `/min-qty`), **and** `/api/products` | counter `Item`; via `/api/products`: the `Product` shape, `meta.via = "/api/products"` |
| `income` | `/api/wholesale/incomes` | counter `Income` (`{ id, itemId, qty, price, date, supplierId, paidAtIncome }`) |
| `client` | `/api/wholesale/clients`, **and** `/api/customers` | counter `Client`; via `/api/customers`: the `Customer` shape, `meta.via` |
| `sale` | `/api/wholesale/sales` | counter `Sale` (`{ id, clientId, date, paidAtSale, items[] }`) |
| `client_payment` | `/api/wholesale/payments` | counter `Payment` |
| `supplier` | `/api/wholesale/suppliers`, **and** `/api/suppliers` | counter `Supplier`; via `/api/suppliers`: full shape, `meta.via` |
| `supplier_payment` | `/api/wholesale/supplier-payments` | counter `SupplierPayment` |
| `expense` | `/api/expenses` | `Expense` (with `staff_name`) |
| `staff` | `/api/staff` | `Staff` (with expense totals) |
| `settings` | `/api/settings` | `AppSettings` |
| `warehouse` | `/api/warehouses` | `Warehouse` |

Imports log against the entity they create: `client` (clients import), `sale`,
`client_payment`, `supplier` (supplier balances), `income` (deliveries),
`supplier_payment`.

### `before` / `after`: full snapshots, not a diff

They are the record **exactly as the API returned it** at that moment — the same
JSON the screen editing that record already renders, so you can reuse its
formatting. A diff was rejected because a sale whose lines were replaced is
unreadable as one; `changedFields` gives you what moved without losing the
rest.

### `meta`

| When | Content |
| --- | --- |
| delete through the retire rule (items, clients, suppliers, staff) | `{ "outcome": "hard_deleted" \| "soft_deleted" }`. `soft_deleted` = retired (`summary` says "удалён (в архив)"). |
| a write through `/api/products`, `/api/suppliers`, `/api/customers` | `{ "via": "/api/products" }` (plus `outcome` on delete) |
| import | The report's counts: `fileRows`, and e.g. `created`, `updated`, `skipped`, `salesCreated`, `linesImported`, `imported`, `totalValue`, `suppliersCreated` (a **count**), … **Never** the file's contents: lists in the report (created names, per-row results) are logged as their length. |

---

## `GET /api/audit-logs`

Paginated list, **newest first**. Rows omit `before`/`after`.

| Param | Type | Notes |
| --- | --- | --- |
| `page`, `pageSize` | integers | As every list: default 1 / 50, `pageSize` ≤ 200. |
| `order` | `desc` \| `asc` | Default `desc` (newest first). |
| `user_id` | id | Who made the change. |
| `entity` | see the table | |
| `entity_id` | string | Usually with `entity`: one record's history. |
| `action` | `create` \| `update` \| `delete` \| `import` | |
| `from`, `to` | `YYYY-MM-DD` | **Inclusive** calendar dates, server calendar. |
| `search` | string | Case-insensitive substring of `summary` — client names, item names, `#12`, `450 000` all work (amounts use ordinary spaces). |

**400** for an unknown `entity`/`action`, a malformed id or date, or `from` > `to`.

```json
{
  "data": [
    {
      "id": "42",
      "occurredAt": "2026-08-01T09:14:03.512Z",
      "user": { "id": "1", "fullName": "Шерзод", "email": "root@example.uz" },
      "action": "update",
      "entity": "sale",
      "entityId": "12",
      "summary": "Продажа #12 клиенту «Джавлон» изменена: 450 000 → 360 000",
      "meta": null
    },
    {
      "id": "41",
      "occurredAt": "2026-08-01T09:02:11.004Z",
      "user": { "id": "1", "fullName": "Шерзод", "email": "root@example.uz" },
      "action": "import",
      "entity": "client",
      "entityId": null,
      "summary": "Импорт клиентов: создано 2, обновлено 0, пропущено 0",
      "meta": { "created": 2, "updated": 0, "skipped": 0, "fileRows": 2 }
    }
  ],
  "meta": { "page": 1, "pageSize": 50, "total": 2, "totalPages": 1 }
}
```

## `GET /api/audit-logs/:id`

One row in full, under `entry`. `404` for an unknown id, `400` for a malformed one.

```json
{
  "entry": {
    "id": "42",
    "occurredAt": "2026-08-01T09:14:03.512Z",
    "user": { "id": "1", "fullName": "Шерзод", "email": "root@example.uz" },
    "action": "update",
    "entity": "sale",
    "entityId": "12",
    "summary": "Продажа #12 клиенту «Джавлон» изменена: 450 000 → 360 000",
    "meta": null,
    "before": { "id": "12", "clientId": "3", "date": "2026-08-01", "paidAtSale": 50000,
                "items": [{ "itemId": "7", "qty": 10, "price": 45000 }] },
    "after":  { "id": "12", "clientId": "3", "date": "2026-08-01", "paidAtSale": 50000,
                "items": [{ "itemId": "7", "qty": 8, "price": 45000 }] },
    "changedFields": ["items"]
  }
}
```

---

## Building the screen

- **List:** time (`occurredAt`, local time), `user.fullName`, an action badge
  (создание / изменение / удаление / импорт), `summary`. Filters: user
  dropdown (`GET /api/users` gives the options — root only, like this screen),
  entity, action, date range, search box.
- **Detail:** fetch `/api/audit-logs/:id` on click. For an update, render
  `before` and `after` side by side and highlight `changedFields`. Ids inside
  the snapshots (`clientId`, `itemId`, …) are ids — resolve names from the
  snapshot (`GET /api/wholesale`) and fall back to `#id` for records that no
  longer exist.
- **History of one record:** link from a sale/client/item page to
  `?entity=sale&entity_id=12`.
- `summary` is already human-readable Russian; show it as is.

## Implementation notes (backend)

- Table `audit_log`, migration `0025_audit_log.sql`; `user_id` is `NOT NULL`
  (`ON DELETE RESTRICT` — users are deactivated, not deleted).
- Written by `recordAudit(tx, …)` in `src/services/audit.ts`, which takes the
  change's own transaction and nothing else.
- Append-only by trigger (`audit_log_no_mutation`, `audit_log_no_truncate`).
  The test reset disables them around its `TRUNCATE`, as for `stock_movements`.
