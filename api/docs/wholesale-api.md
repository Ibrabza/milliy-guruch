# Wholesale counter API

Everything under `/api/wholesale` — the endpoints the counter screens are built
on. Session rules, the error envelope and the id/date conventions are in
[api.md](./api.md); only what is specific to these routes is repeated here.

- [Permissions at a glance](#permissions-at-a-glance)
- [What "delete" actually does](#what-delete-actually-does)
- [The snapshot](#the-snapshot)
- [Item types](#item-types)
- [Items](#items)
- [Incomes (deliveries)](#incomes-deliveries)
- [Clients](#clients)
- [Sales](#sales)
- [Payments](#payments)
- [Errors worth handling by name](#errors-worth-handling-by-name)
- [Notes for the client](#notes-for-the-client)

---

## Permissions at a glance

| Operation | Who |
| --- | --- |
| `GET /api/wholesale` | Any signed-in user |
| Every `POST` below | Any signed-in user |
| Every `PATCH` and `DELETE` below | The **root permission** (`is_root`) |
| `PATCH /wholesale/items/:id/min-qty` | Any signed-in user — the one exception |

Adding to the ledger is the day job; changing or removing something already
recorded is not. Read `is_root` off `GET /api/auth/me` and hide the edit and
delete affordances when it is `false` — the server returns `403` with
`code: "forbidden"` either way, but a button that is guaranteed to fail should
not be on the screen.

> **Change of behaviour.** `PATCH /api/wholesale/items/:id` used to be open to
> everyone and accepted only `{ minQty }`. It now requires the root permission
> and accepts `name`, `typeId`, `minQty` and `price`.
>
> The low-stock threshold kept its old audience on a **new URL**:
> `PATCH /api/wholesale/items/:id/min-qty`, open to anyone signed in. Point the
> accountant-facing threshold control at that one; point the full edit dialog at
> `PATCH /api/wholesale/items/:id`.

---

## What "delete" actually does

Worth understanding before wiring the buttons, because it shapes what the
responses contain.

The stock ledger is append-only and enforces it in the database: movements
cannot be updated or deleted, and a document that has produced movements cannot
be deleted either. So deleting a sale does not remove anything. What happens is:

1. a compensating **inventory adjustment** is posted, moving the stock back;
2. the original document is marked so the counter stops listing it — a sale
   becomes `cancelled`, a delivery line is marked void.

Consequences for the client:

- **A delete can fail with `409`.** Withdrawing a delivery whose goods have
  already been sold would drive the balance negative, so it is refused. Show the
  message; it names what is actually on the shelf.
- **A delete changes stock**, so the endpoints that move stock return the
  affected items rather than `204`. Merge them into local state exactly as you
  already do for `POST /sales` and `POST /incomes`.
- **The whole operation is one transaction.** A failed edit leaves nothing
  half-applied; re-reading the snapshot after a `409` will show the world
  unchanged.

---

## The snapshot

### `GET /api/wholesale` — session required

The entire dataset in one response. Unchanged by this work.

```json
{
  "itemTypes": [ { "id": "1", "name": "Фрукты" } ],
  "items":     [ { "id": "1", "name": "Яблоки", "typeId": "1", "unit": "кг",
                   "quantity": 100, "minQty": 0, "price": 8000 } ],
  "incomes":   [ { "id": "1", "itemId": "1", "qty": 100, "price": 8000,
                   "date": "2026-08-04" } ],
  "clients":   [ { "id": "1", "name": "Джавлон", "phone": "+998901234567" } ],
  "sales":     [ { "id": "1", "clientId": "1", "date": "2026-08-05",
                   "paidAtSale": 50000,
                   "items": [ { "itemId": "1", "qty": 10, "price": 9000 } ] } ],
  "payments":  [ { "id": "1", "clientId": "1", "amount": 4000,
                   "date": "2026-08-06" } ]
}
```

Deleted records simply stop appearing: a cancelled sale is absent from `sales`,
a withdrawn delivery from `incomes`, a retired client from `clients`. There is no
`deleted` flag to filter on.

---

## Item types

### `POST /api/wholesale/item-types` — session required

`{ "name": "Фрукты" }` → `201` `{ "itemType": { "id": "1", "name": "Фрукты" } }`

### `PATCH /api/wholesale/item-types/:id` — root permission

```json
{ "name": "Овощи" }
```

`200` → `{ "itemType": { … } }`

| Status | When |
| --- | --- |
| 400 | Empty or missing `name` |
| 404 | No such type |
| 409 | `field: "name"` — another type already has that name |

### `DELETE /api/wholesale/item-types/:id` — root permission

`204`. A real delete — types carry no history of their own.

| Status | When |
| --- | --- |
| 404 | No such type |
| 409 | `code: "referenced"` — items are filed under it. Move or delete them first |

---

## Items

### `POST /api/wholesale/items` — session required

`{ "name": "Яблоки", "typeId": "1", "unit": "кг" }` → `201` `{ "item": { … } }`

A new item starts with no stock, no threshold and no price; all three are
consequences of what happens to it later.

### `PATCH /api/wholesale/items/:id` — root permission

At least one of:

```json
{ "name": "Груши", "typeId": "2", "minQty": 15, "price": 9500 }
```

`200` → `{ "item": { … } }`. Moves no stock.

**`unit` cannot be changed.** It is what every quantity ever recorded against
the item means; switching кг to шт would silently reinterpret a hundred
kilograms as a hundred pieces across the whole ledger. If the unit is wrong, the
item is wrong — create a new one.

**`price` is overwritten by the next delivery**, and also by editing or deleting
an existing one: the item's price is defined as what the most recent delivery
cost. Setting it here is a manual override that survives only until then.

| Status | When |
| --- | --- |
| 400 | Empty body, or `typeId` naming a type that does not exist |
| 404 | No such item |

### `PATCH /api/wholesale/items/:id/min-qty` — any signed-in user

```json
{ "minQty": 20 }
```

`200` → `{ "item": { … } }`

The one carve-out from "editing needs the root permission", and deliberately a
separate URL rather than a special case of the route above. A threshold is not a
record of anything that happened — it appears on no document and changes as the
season and the shelf do — so making an accountant find an administrator to say
"warn me at 20 kg instead of 10" would be bureaucracy with no accounting behind
it.

`minQty` is the **only** field this route reads. Anything else in the body is
stripped, so it cannot be used to reach `name`, `typeId` or `price`.

| Status | When |
| --- | --- |
| 400 | Missing or negative `minQty` |
| 404 | No such item |

### `DELETE /api/wholesale/items/:id` — root permission

`204`. An item nothing has ever referenced is removed outright; one that appears
on a delivery or a sale is retired instead, so those documents stay readable.
Either way it disappears from `items`.

Its remaining stock is **not** written off — that is a different statement about
the world and would need its own document.

| Status | When |
| --- | --- |
| 404 | No such item |

---

## Incomes (deliveries)

An income is one line of one posted goods receipt. `id` is the line id, which is
what the snapshot returns.

### `POST /api/wholesale/incomes` — session required

```json
{ "itemId": "1", "qty": 100, "price": 8000, "date": "2026-08-04" }
```

`201` → `{ "income": { … }, "item": { … } }` — the item comes back because the
delivery moved its stock and repointed its price.

### `PATCH /api/wholesale/incomes/:id` — root permission

At least one of `qty`, `price`, `date`:

```json
{ "qty": 60, "price": 8500, "date": "2026-08-06" }
```

`200` → `{ "income": { … }, "item": { … } }`

A changed `qty` posts a stock correction in whichever direction the change goes.
A changed `price` re-prices the item if this is its most recent delivery.

| Status | When |
| --- | --- |
| 400 | Empty body, non-positive `qty`, bad date |
| 404 | No such delivery, or it has already been withdrawn |
| 409 | Reducing the quantity would need stock that is no longer there |

### `DELETE /api/wholesale/incomes/:id` — root permission

`200` → `{ "item": { … } }` — **not `204`**. The goods come off the shelf and the
item is re-priced from whatever delivery is now the most recent (or to `0` if
none is left), and the client needs both.

| Status | When |
| --- | --- |
| 404 | No such delivery, or already withdrawn |
| 409 | The goods have since been sold — there is nothing to take back |

---

## Clients

### `POST /api/wholesale/clients` — session required

`{ "name": "Джавлон", "phone": "+998901234567" }` → `201` `{ "client": { … } }`

### `PATCH /api/wholesale/clients/:id` — root permission

At least one of `name`, `phone` → `200` `{ "client": { … } }`.

| Status | When |
| --- | --- |
| 400 | Empty body or empty field |
| 404 | No such client |

### `DELETE /api/wholesale/clients/:id` — root permission

`204`. A client with no history is removed outright; one with sales or payments
is retired, so their documents still resolve. Their past sales stay in the
snapshot either way — only the client disappears from `clients`.

| Status | When |
| --- | --- |
| 404 | No such client |

---

## Sales

### `POST /api/wholesale/sales` — session required

```json
{ "clientId": "1", "date": "2026-08-05", "paidAtSale": 50000,
  "items": [ { "itemId": "1", "qty": 10, "price": 9000 } ] }
```

`201` → `{ "sale": { … }, "items": [ … ] }` — every item the sale decremented.

### `PATCH /api/wholesale/sales/:id` — root permission

At least one of:

```json
{ "clientId": "2", "date": "2026-08-07", "paidAtSale": 90000,
  "items": [ { "itemId": "1", "qty": 8, "price": 9000 } ] }
```

`200` → `{ "sale": { … }, "items": [ … ] }` — items affected by the change, old
and new.

**`items` replaces the whole list.** It is not a merge: send the lines the user
is looking at. The difference against what was stored is posted as one stock
correction, so reducing a line puts goods back, adding one takes them off, and
swapping an item does both.

**Money and dates follow the sale.** Changing `clientId` moves the till payment
to the new client; changing `date` moves the payment's date with it.

| Status | When |
| --- | --- |
| 400 | Empty body, empty `items` array, a line priced at zero |
| 404 | No such sale (or it was already deleted), or `clientId` names no client |
| 409 | The new quantities need more stock than is available — nothing is changed |

### `DELETE /api/wholesale/sales/:id` — root permission

`200` → `{ "items": [ … ] }` — **not `204`** — the items whose stock came back.

The goods return to the shelf and the money taken at the till goes with the
sale. A **standalone payment** the client made against their balance is a
separate record and is left alone.

| Status | When |
| --- | --- |
| 404 | No such sale, or it was already deleted |
| 409 | Can only happen if the reversal would collide with the ledger; rare |

---

## Payments

These are payments against a client's running balance. Money handed over at the
till belongs to its sale and is reported as that sale's `paidAtSale` — it never
appears in `payments`.

### `POST /api/wholesale/payments` — session required

`{ "clientId": "1", "amount": 4000, "date": "2026-08-06" }` → `201`
`{ "payment": { … } }`

### `PATCH /api/wholesale/payments/:id` — root permission

At least one of `clientId`, `amount`, `date` → `200` `{ "payment": { … } }`.

### `DELETE /api/wholesale/payments/:id` — root permission

`204`. A real delete: nothing references a payment row, and the client's balance
is a sum over them, so removing one is exactly "this payment never happened".

For both:

| Status | When |
| --- | --- |
| 400 | Empty body, non-positive `amount` |
| 404 | No such payment, or `clientId` names no client |
| 409 | It is a till payment — `field: "paidAtSale"`. Edit the sale instead |

---

## Errors worth handling by name

Everything uses the standard envelope (`{ "error": { "code", "message", "field",
"details" } }`). Three cases are worth branching on rather than showing a generic
banner:

| `code` | Where | What to say |
| --- | --- | --- |
| `forbidden` | Any `PATCH`/`DELETE` | The user lacks the root permission. Better: never offer the action |
| `conflict` | Delete/edit of a delivery or sale | Not enough stock to reverse. The message names the quantities |
| `referenced` | `DELETE /item-types/:id` | Still in use; the user must move the items first |

Messages on the wholesale routes are in Russian and written for the counter
staff, so they can be surfaced directly.

---

## Notes for the client

**Responses that carry `items` are authoritative for those items.** Merge them
rather than re-fetching the snapshot; they are the post-transaction state.

**A `409` means nothing changed.** No need to re-sync after one — the whole
operation rolled back.

**Ids never change under an edit.** Editing a sale keeps its id, so optimistic
updates keyed on id stay valid.

**Deleting is not undoable through the API.** Re-creating the record is the only
way back, and it will get a new id. Confirm destructive actions in the UI.
