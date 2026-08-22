# Wholesale counter API

> New here? Start with **[README.md](./README.md)** — the conventions on that
> page (ids as strings, the cookie session, `is_root` gating, the error
> envelope) apply to every endpoint below.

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
- [Client statement / Excel export](#get-apiwholesaleclientsidreport--session-required)
- [Suppliers](#suppliers)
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
| `GET /wholesale/suppliers`, `GET /wholesale/suppliers/:id` | Any signed-in user |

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
                   "date": "2026-08-04",
                   "supplierId": "1", "paidAtIncome": 300000 } ],
  "clients":   [ { "id": "1", "name": "Джавлон", "phone": "+998901234567" } ],
  "sales":     [ { "id": "1", "clientId": "1", "date": "2026-08-05",
                   "paidAtSale": 50000,
                   "items": [ { "itemId": "1", "qty": 10, "price": 9000 } ] } ],
  "payments":  [ { "id": "1", "clientId": "1", "amount": 4000,
                   "date": "2026-08-06" } ],
  "suppliers": [ { "id": "1", "name": "Агро Импорт", "phone": "+998901112233" } ],
  "supplierPayments": [ { "id": "1", "supplierId": "1", "amount": 500000,
                          "date": "2026-08-07" } ],
  "settings":  { "clientLoanCutline": 750000,
                 "updatedAt": "2026-08-10T09:14:22.104Z", "updatedBy": "1" }
}
```

`suppliers` and `supplierPayments` are **new**. They carry raw rows only — the
arithmetic for the supplier page lives on `GET /api/wholesale/suppliers`, which
is documented below. `incomes` gained `supplierId` and `paidAtIncome`.

`settings` is **new** as well: the business-wide configuration, identical to
what `GET /api/settings` returns and produced by the same service call. It is
carried here because the clients screen cannot draw a row without it —
`clientLoanCutline` decides which clients are highlighted and where they sort —
and one number is not worth a second request with a second loading state.
Change it through `PATCH /api/settings`, which needs the root permission; see
[api.md](./api.md#settings).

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
{ "itemId": "1", "qty": 100, "price": 8000, "date": "2026-08-04",
  "supplierId": "1", "paidAtIncome": 300000 }
```

`201` → `{ "income": { … }, "item": { … } }` — the item comes back because the
delivery moved its stock and repointed its price.

**`supplierId` and `paidAtIncome` are new and both optional.**

- `supplierId` — who the goods came from. Omitting it keeps the old behaviour: a
  default supplier is resolved silently, so existing calls do not break. Naming
  a supplier that does not exist is a `400` rather than a silent fallback.
- `paidAtIncome` — what was handed over on arrival, defaulting to `0`. This is
  the exact mirror of a sale's `paidAtSale`: it settles *this delivery*, it
  counts towards the supplier's paid total, and it is **not** repeated in
  `supplierPayments` — so never add the two together.

### `PATCH /api/wholesale/incomes/:id` — root permission

At least one of `qty`, `price`, `date`, `supplierId`, `paidAtIncome`:

```json
{ "qty": 60, "price": 8500, "date": "2026-08-06",
  "supplierId": "2", "paidAtIncome": 100000 }
```

`200` → `{ "income": { … }, "item": { … } }`

A changed `qty` posts a stock correction in whichever direction the change goes.
A changed `price` re-prices the item if this is its most recent delivery.
A changed `supplierId` moves the delivery **and the money paid on arrival** to
the other supplier's balance — booking a delivery against the wrong supplier
overstates their debt and understates somebody else's, so correcting it has to
move both.

| Status | When |
| --- | --- |
| 400 | Empty body, non-positive `qty`, bad date, or `supplierId` naming nobody |
| 404 | No such delivery, or it has already been withdrawn |
| 409 | Reducing the quantity would need stock that is no longer there |

### `DELETE /api/wholesale/incomes/:id` — root permission

`200` → `{ "item": { … } }` — **not `204`**. The goods come off the shelf and the
item is re-priced from whatever delivery is now the most recent (or to `0` if
none is left), and the client needs both.

The supplier's balance drops by the delivery's total, and any money paid on
arrival is removed with it — the system now says the goods never arrived, so it
would be wrong to keep either the debt or the payment. Refresh the supplier page
after this.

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

### `GET /api/wholesale/clients/:id/report` — session required

A client's purchases over a date range: one row per sale **line**, plus the
total. This is what the Excel export is built from, and it exists separately so
a screen can preview the document before anyone downloads it.

Both `from` and `to` are **required** and **inclusive**.

```
GET /api/wholesale/clients/1/report?from=2026-08-01&to=2026-08-31
```

```json
{
  "client": { "id": "1", "name": "Джавлон Ака", "phone": "+998901234567" },
  "from": "2026-08-01",
  "to": "2026-08-31",
  "rows": [
    { "date": "2026-08-01", "saleId": "1", "itemId": "1", "itemName": "Рис Лазер",
      "unit": "кг", "price": 12000, "qty": 25, "total": 300000 }
  ],
  "totals": { "total": 600000, "rows": 4 }
}
```

Rows are **ascending by date** — the opposite of every other list here. A
statement reads from the start of the period.

`totals.total` is summed from the rows the document contains, so it always
equals the column a reader can add up themselves. Sales that were deleted are
excluded, exactly as they are from the snapshot: a statement has to agree with
the app.

| Status | When |
| --- | --- |
| 400 | `from` or `to` missing, malformed, or `from` after `to` |
| 404 | No such client |

### `GET /api/wholesale/clients/:id/report.xlsx` — session required

The same data as a real `.xlsx`. Same query parameters, same validation.

```
Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet
Content-Disposition: attachment; filename="report.xlsx";
                     filename*=UTF-8''<client name>-<from>_<to>.xlsx  (percent-encoded)
```

Sheet layout — `Дата | Товар | Ед. | Цена | Количество | Сумма`, with a bold
**Итого** row directly beneath the last line, in the Сумма column.

**Download it with a plain link, not `fetch`.** It is an authenticated `GET`,
so an anchor or `window.open` carries the session cookie automatically:

```tsx
<a href={`/api/wholesale/clients/${id}/report.xlsx?from=${from}&to=${to}`} download>
  Скачать Excel
</a>
```

Fetching it as a blob and synthesising an anchor works too but buys nothing —
and loses the browser's own progress and error handling.

Money and quantities are **real numeric cells** with a `#,##0` format, not
pre-formatted strings. That is what lets the recipient select the column and see
Excel's own sum agree with the Итого row. The total is a literal value rather
than a `SUM()` formula, deliberately: a document whose total recalculates when
somebody clicks in it is no longer evidence of anything.


### `GET /api/wholesale/clients/balances` — session required

What every client owes, **or has paid in advance**. The counterpart of
`GET /api/wholesale/suppliers`.

```json
{
  "clients": [
    { "id": "1", "name": "Должник", "phone": "+998901111111",
      "openingTradeTotal": 0, "openingPaid": 0,
      "totalTrade": 100000, "totalPaid": 40000,
      "debt": 60000, "prepayment": 0 },
    { "id": "2", "name": "Предоплатил", "phone": "+998902222222",
      "openingTradeTotal": 0, "openingPaid": 0,
      "totalTrade": 100000, "totalPaid": 400000,
      "debt": 0, "prepayment": 300000 }
  ],
  "totals": { "totalTrade": 200000, "totalPaid": 440000,
              "debt": 60000, "prepayment": 300000 }
}
```

#### `debt` and `prepayment` are never both non-zero

A client who has paid ahead has `debt: 0` and a positive `prepayment` —
**предоплата**. There is no negative debt, and the excess is never floored away.
Render them as two different things:

```
Должник       Долг 60 000 сум
Предоплатил   Предоплата 300 000 сум
```

#### The totals do not net off

`totals.debt` is the sum of the debts and `totals.prepayment` the sum of the
credits — one client's prepayment does not reduce another's debt. Netting them
would understate what is actually out there to collect, which is the one figure
this page exists to show.

#### Use this instead of computing it in the browser

`shared/lib/calc.ts` derives a client's balance from sales and payments. This
endpoint does the same arithmetic **including the imported opening balances**,
in SQL, and splits the result. Switching to it fixes two things at once: the
opening figures that `calc.ts` would otherwise miss, and the prepayment case.

`calc.ts` is still what allocates payments across individual sales for the
detail screen — that is a different question and stays where it is.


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

## Suppliers

The mirror of clients, with the money flowing the other way. A **delivery**
creates debt to a supplier the way a sale creates debt to us; a **supplier
payment** settles it the way a customer payment does.

```
what we owe a supplier  =  their deliveries  −  what we have paid them
      (balance)              (totalToPay)          (totalPaid)
```

`totalPaid` includes both kinds of payment — money handed over on arrival
(`paidAtIncome` on the delivery) and money sent later against the balance.

### Where the arithmetic lives — read this first

Client balances are computed **in the browser**, in `shared/lib/calc.ts`,
because those screens hold the whole sales history in memory anyway.

**Supplier balances are computed on the server.** Do not reimplement them. The
supplier page asks for two numbers per supplier, and deriving them client-side
would mean shipping the entire receipt history and maintaining a second copy of
arithmetic that must agree with the first. `GET /api/wholesale/suppliers` is the
single source of truth, and it is cheap.

### `GET /api/wholesale/suppliers` — session required

**The supplier page in one request.** Every supplier with their balance, plus
the same three figures summed across all of them.

```json
{
  "suppliers": [
    { "id": "1", "name": "Агро Импорт", "phone": "+998901112233",
      "totalToPay": 800000, "totalPaid": 300000, "balance": 500000 },
    { "id": "2", "name": "Бета Трейд", "phone": "+998907778899",
      "totalToPay": 300000, "totalPaid": 100000, "balance": 200000 }
  ],
  "totals": { "totalToPay": 1100000, "totalPaid": 400000, "balance": 700000 }
}
```

Ordered by name. Suppliers with no history appear with three zeros rather than
being omitted — a supplier you just created should show up immediately.

`totals` is guaranteed to equal the sum of the rows; there is a test asserting
it, because a summary that disagrees with the list it summarises is worse than
no summary at all.

**`balance` can be negative**, meaning the supplier has been overpaid and owes
*us*. It is not clamped to zero — clamping would hide a real overpayment. Render
the sign.

### `GET /api/wholesale/suppliers/:id` — session required

One supplier and the two lists their detail page is built from.

```json
{
  "supplier": { "id": "1", "name": "Агро Импорт", "phone": "+998901112233",
                "totalToPay": 10000, "totalPaid": 6000, "balance": 4000 },
  "incomes":  [ { "id": "1", "itemId": "1", "qty": 10, "price": 1000,
                  "date": "2026-08-04", "supplierId": "1", "paidAtIncome": 4000 } ],
  "payments": [ { "id": "1", "supplierId": "1", "amount": 4000,
                  "date": "2026-08-04", "incomeId": "7" },
                { "id": "2", "supplierId": "1", "amount": 2000,
                  "date": "2026-08-06", "incomeId": null } ]
}
```

`payments` here includes **both** kinds, unlike the snapshot's
`supplierPayments`. `incomeId` tells them apart:

- `incomeId: "7"` — paid on arrival, against that delivery. Not editable from
  the payments endpoints; change it through the delivery.
- `incomeId: null` — a standalone payment against the balance. Freely editable.

Showing only standalone payments here would leave the `totalPaid` looking
unexplained, which is why this endpoint is the exception.

`404` if the supplier does not exist or has been retired.

### `POST /api/wholesale/suppliers` — session required

```json
{ "name": "Агро Импорт", "phone": "+998901112233" }
```

`201` → `{ "supplier": { "id": "3", "name": "…", "phone": "…" } }`

Two fields, exactly like a client. The `code` every document prints is generated
server-side (`SUP-000001`) — the counter has no article number in mind and
asking for one would produce collisions and typos.

| Status | When |
| --- | --- |
| 400 | Empty `name` or `phone` |

### `PATCH /api/wholesale/suppliers/:id` — root permission

At least one of `name`, `phone` → `200` `{ "supplier": { … } }`.

### `DELETE /api/wholesale/suppliers/:id` — root permission

`204`. A supplier with no deliveries is removed outright; one that appears on a
receipt is retired so the receipt stays readable. Either way they leave the list.
Their past deliveries and payments remain.

| Status | When |
| --- | --- |
| 404 | No such supplier |

### `POST /api/wholesale/supplier-payments` — session required

Money sent to a supplier against their running balance.

```json
{ "supplierId": "1", "amount": 500000, "date": "2026-08-07" }
```

`201` → `{ "payment": { "id": "4", "supplierId": "1", "amount": 500000,
"date": "2026-08-07" } }`

| Status | When |
| --- | --- |
| 400 | `amount` zero or negative, bad date |
| 404 | No such supplier |

### `PATCH /api/wholesale/supplier-payments/:id` — root permission

At least one of `supplierId`, `amount`, `date` → `200` `{ "payment": { … } }`.

### `DELETE /api/wholesale/supplier-payments/:id` — root permission

`204`. A real delete — nothing references a payment row, and the balance is a
sum over them, so removing one is exactly "this payment never happened".

For both:

| Status | When |
| --- | --- |
| 400 | Empty body, non-positive `amount` |
| 404 | No such payment, or `supplierId` names nobody |
| 409 | It was paid on arrival — `field: "paidAtIncome"`. Edit the delivery instead |

---

## Wiring the supplier page

### Types to paste into `shared/api/types.ts`

```ts
export interface Supplier {
  id: Id;
  name: string;
  phone: string;
}

/** A supplier row on the supplier page: the entity plus its two totals. */
export interface SupplierBalance extends Supplier {
  /** Total of every posted, unvoided delivery from them. */
  totalToPay: number;
  /** Everything paid to them, on arrival or since. */
  totalPaid: number;
  /** totalToPay − totalPaid. Negative means they have been overpaid. */
  balance: number;
}

export interface SupplierPayment {
  id: Id;
  supplierId: Id;
  amount: number;
  date: IsoDate;
}

/** On the detail endpoint only: which delivery this settled, if any. */
export interface SupplierPaymentDetail extends SupplierPayment {
  incomeId: Id | null;
}

export interface SupplierSummary {
  suppliers: SupplierBalance[];
  totals: { totalToPay: number; totalPaid: number; balance: number };
}

export interface SupplierDetail {
  supplier: SupplierBalance;
  incomes: Income[];
  payments: SupplierPaymentDetail[];
}

export interface CreateSupplierInput { name: string; phone: string }
export interface UpdateSupplierInput { name?: string; phone?: string }
export interface CreateSupplierPaymentInput {
  supplierId: Id;
  amount: number;
  date: IsoDate;
}
export interface UpdateSupplierPaymentInput {
  supplierId?: Id;
  amount?: number;
  date?: IsoDate;
}
```

`Income` gains two fields:

```ts
export interface Income {
  id: Id;
  itemId: Id;
  qty: number;
  price: number;
  date: IsoDate;
  supplierId: Id;      // new
  paidAtIncome: number; // new
}

export interface CreateIncomeInput {
  itemId: Id;
  qty: number;
  price: number;
  date: IsoDate;
  supplierId?: Id;       // new, optional
  paidAtIncome?: number; // new, optional
}
```

And `Snapshot` gains `suppliers: Supplier[]` and
`supplierPayments: SupplierPayment[]`.

### Repository methods

```ts
async loadSuppliers(): Promise<SupplierSummary> {
  const response = await http.get<SupplierSummary>('/wholesale/suppliers');
  return response.data;
}

async loadSupplier(supplierId: Id): Promise<SupplierDetail> {
  const response = await http.get<SupplierDetail>(`/wholesale/suppliers/${supplierId}`);
  return response.data;
}

async createSupplier(input: CreateSupplierInput): Promise<Supplier> {
  const response = await http.post<{ supplier: Supplier }>('/wholesale/suppliers', input);
  return response.data.supplier;
}

async updateSupplier(supplierId: Id, input: UpdateSupplierInput): Promise<Supplier> {
  const response = await http.patch<{ supplier: Supplier }>(
    `/wholesale/suppliers/${supplierId}`, input);
  return response.data.supplier;
}

async deleteSupplier(supplierId: Id): Promise<void> {
  await http.delete(`/wholesale/suppliers/${supplierId}`);
}

async createSupplierPayment(input: CreateSupplierPaymentInput): Promise<SupplierPayment> {
  const response = await http.post<{ payment: SupplierPayment }>(
    '/wholesale/supplier-payments', input);
  return response.data.payment;
}

async updateSupplierPayment(
  paymentId: Id, input: UpdateSupplierPaymentInput,
): Promise<SupplierPayment> {
  const response = await http.patch<{ payment: SupplierPayment }>(
    `/wholesale/supplier-payments/${paymentId}`, input);
  return response.data.payment;
}

async deleteSupplierPayment(paymentId: Id): Promise<void> {
  await http.delete(`/wholesale/supplier-payments/${paymentId}`);
}
```

### The delivery form

The income form needs two new inputs:

- **Поставщик** — a select over `snapshot.suppliers`. Send `supplierId`.
- **Оплачено** — how much was handed over now. Send `paidAtIncome`, default `0`.

Both are optional on the wire, so you can ship the select first and the payment
field later without breaking anything.

### When to refetch the supplier summary

`GET /wholesale/suppliers` is derived, so it goes stale after any write that
touches a delivery or a payment. Refetch after:

| Action | Why |
| --- | --- |
| create / edit / delete an **income** | changes `totalToPay`, and `paidAtIncome` changes `totalPaid` |
| create / edit / delete a **supplier payment** | changes `totalPaid` |
| create / edit / delete a **supplier** | changes the list |

It does **not** go stale on anything to do with sales, clients, items or stock.

### Gating the controls

Same rule as everywhere else — `auth.isRoot`:

| Control | Needs `is_root` |
| --- | --- |
| Add supplier, record a payment, record a delivery | no |
| Edit / delete a supplier | yes |
| Edit / delete a supplier payment | yes |
| Edit / delete a delivery | yes |

### Three traps

1. **Never add `paidAtIncome` to the `supplierPayments` total yourself.** The
   server already counts it in `totalPaid`. The snapshot's `supplierPayments`
   deliberately excludes paid-on-arrival money so the two can be summed
   separately without overlap — but `totalPaid` covers both, so just use it.
2. **A paid-on-arrival payment cannot be edited from the payment endpoints.**
   `409` with `field: "paidAtIncome"`. Route the user to the delivery.
3. **`balance` may be negative.** Overpaid suppliers are real; do not
   `Math.max(0, …)` it.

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
