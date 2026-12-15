# Statistics dashboard — `/api/stats`

> Start with **[README.md](./README.md)** for the shared conventions (string ids,
> cookie auth, the error envelope, calendar dates).

Read-only aggregates for a dashboard: KPI tiles, line/bar series, pies. Every
endpoint is `GET` and **admin only**: it needs the root permission
(`requireRoot`, where the router is mounted). Anyone else gets `403`; no
session is `401`. Non-admins still see the client debt total on the clients
screen, which is computed from the snapshot.

Every figure is a sum of documents another screen already lists, under that
screen's own rules — the dashboard and the sales list, the balances screen and
the suppliers screen cannot disagree. The rules are at the end of this page.

The example responses below come from the fixture in `tests/stats.test.ts`
(March 2026: two deliveries of rice, one of oil, three sales including one
imported, one cancelled sale, payments, expenses, opening balances).

---

## Query parameters

Shared by every **period-bound** endpoint (all except `debtors` and `inventory`).

| Param | Type | Default | Notes |
| --- | --- | --- | --- |
| `from` | `YYYY-MM-DD` | `to` − 29 days | Inclusive. Must be a real date (`2026-02-31` is a 400). |
| `to` | `YYYY-MM-DD` | today (server calendar) | Inclusive. |
| `granularity` | `day` \| `week` \| `month` | `day` if the range is ≤ 62 days, else `month` | Only affects `series` arrays. |
| `limit` | integer 1–50 | 10 | Top-N lists. |
| `sort` | `revenue` \| `qty` \| `profit` | `revenue` | `top-items` only. |
| `client_id` | id | — | Optional filter. See [Filters](#filters). |
| `supplier_id` | id | — | Optional filter. |
| `type_id` | id | — | Optional filter (item type). |
| `staff_id` | id | — | Optional filter. |

`debtors` and `inventory` are point-in-time ("now") and accept only `limit`.

**400 (`bad_request`)** when: `from` > `to`; the range is longer than five years;
a date is malformed or does not exist; `granularity`, `limit` or `sort` is out
of range; a filter id is not a positive integer. `details[].field` names the
parameter.

**400 (`unknown_reference`)** when a filter id is well formed but names nothing
— `field` is the parameter (`client_id`, …). Retired (deleted) clients,
suppliers and staff are accepted: their history is real.

### Series and buckets

- Every `series` has **one point per bucket with no gaps** — a quiet day is a
  zero, not a missing point. Draw it directly.
- `bucket` is the **start date of the bucket** as `YYYY-MM-DD`.
  - `day`: the day.
  - `week`: the **Monday** starting the ISO week.
  - `month`: the 1st of the month.
- The first and last buckets can be **partial**: `from=2026-03-01` with
  `granularity=week` starts at bucket `2026-02-23`, but only data from 1 March
  is counted in it. Label buckets by their start date, or clamp the label to
  `period.from`.
- Every period-bound response echoes the resolved `period`:
  `{ "from": "2026-03-01", "to": "2026-03-31", "granularity": "day" }` —
  use it for chart titles rather than re-deriving the defaults.

### Numbers

Money is whole UZS as a JSON number, like everywhere else. Percentages
(`*Pct`) are **0–100**, rounded to two decimals — not 0–1.

---

## Filters

Four optional query parameters narrow the period endpoints (`dashboard`,
`overview`, `sales-trend`, `cash-flow`, `sales-by-type`, `top-items`,
`top-clients`, `purchases-by-supplier`, `expenses-breakdown`, `series`). They
combine with AND. Options for the dropdowns come from
[`GET /api/stats/filters`](#get-apistatsfilters).

**The rule:** a filter narrows every figure it applies to, and is **ignored —
not zeroed — by every figure it does not apply to.** `?client_id=` leaves
`expenses` at the company's figure; it does not drop it to 0, which would read
as "spent nothing".

### Which filter applies to which figure

| Figure | `client_id` | `type_id` | `supplier_id` | `staff_id` |
| --- | :-: | :-: | :-: | :-: |
| `revenue`, `salesCount`, `averageSale`, `activeClients` | ✔ | ✔ | — | — |
| `cogs`, `grossProfit`, `grossMarginPct`, `costCoveragePct` | ✔ | ✔ | — | — |
| top items `qty`, `profit` | ✔ | ✔ | — | — |
| `cashIn` | ✔ | — | — | — |
| `purchases` | — | ✔ | ✔ | — |
| `supplierPayments` | — | — | ✔ | — |
| `expenses` | — | — | — | ✔ |
| `cashOut` = supplierPayments + expenses | — | — | ✔ | ✔ |
| `netProfit` = grossProfit − expenses | ✔ | ✔ | — | ✔ |
| cash-flow `net` = cashIn − supplierPayments − expenses | ✔ | — | ✔ | ✔ |
| client debt / prepayment (`now.totalClient*`, `clientDebt`, top-clients `debt`) | ✔ | — | — | — |
| supplier payable (`now.totalSupplierPayable`, `supplierDebt`, `supplierNetPayable`, `payable`) | — | — | ✔ | — |
| `now.stockValue`, `now.lowStockCount` | — | ✔ | — | — |

Why some cells are empty:

- **`supplier_id` does not narrow revenue or profit.** Stock is fungible here:
  nothing records which delivery a sold kilo came out of, so "revenue from this
  supplier's goods" would be an invention. Filter by `type_id` instead.
- **`type_id` does not narrow payments or balances.** A payment settles a
  balance, not an item.
- **Derived figures follow their parts**, so the tiles still add up under any
  filter: `cashOut = supplierPayments + expenses`, `netProfit = grossProfit −
  expenses`. Be careful presenting `netProfit` under `client_id`/`type_id`: it is
  that client's (or type's) gross profit **minus all company expenses**, because
  expenses are not allocated to clients or items. `appliedFilters` shows exactly
  this (`netProfit: ["client_id"]`, `expenses: []`).

### `appliedFilters`

Every period response now carries it (added field; nothing else changed):

```json
"appliedFilters": {
  "requested": { "client_id": "1" },
  "byMetric": {
    "revenue": ["client_id"],
    "cashIn": ["client_id"],
    "expenses": [],
    "netProfit": ["client_id"],
    "totalSupplierPayable": []
  }
}
```

`requested` echoes the filters as understood (only the ones given; `{}` when
none). `byMetric` lists, for each figure **in that response**, which of the
requested filters it reflects. An empty list while `requested` is not empty
means "company-wide figure" — show a small "без фильтра" note on that tile.
`dashboard.appliedFilters` is the overview's; each part also carries its own.

### `GET /api/stats/filters`

Options for the four dropdowns. Current records only (retired ones are not
offered, though they are still accepted as filters). Sorted by name.

```json
{
  "clients":   [{ "id": "1", "name": "Алишер" }, { "id": "2", "name": "Бобур" }],
  "suppliers": [{ "id": "1", "name": "Маслозавод" }],
  "itemTypes": [{ "id": "1", "name": "Крупы" }, { "id": "2", "name": "Масло" }],
  "staff":     [{ "id": "1", "name": "Хасан" }]
}
```

---

## Profit is an estimate

The system does not record what a sold unit cost. Profit uses the **all-time
weighted average delivery cost** of each product:

```
unit cost = Σ(quantity × unit_cost) / Σ quantity   over every posted, unvoided delivery of the product
```

- Products that **never had a delivery** have no cost. Their revenue counts as
  revenue, but is **left out of profit** (not counted at zero cost, which would
  report the whole price as margin).
- `costCoveragePct` = share of revenue whose cost is known. **When it is below
  100, show profit as an estimate** ("≈", a footnote, a muted colour).
- `grossMarginPct` is computed over the covered revenue only.
- Because the average is all-time, a past period's profit can shift slightly
  after a new delivery at a different price.

---

## Endpoints

| Endpoint | Shape | Chart |
| --- | --- | --- |
| [`/dashboard`](#get-apistatsdashboard) | `{ overview, salesTrend, salesByType, topItems, topClients }` | first screen in one request |
| [`/overview`](#get-apistatsoverview) | `{ period, current, previous, change, now }` | KPI tiles with % change |
| [`/sales-trend`](#get-apistatssales-trend) | `{ period, costCoveragePct, series[{bucket, revenue, salesCount, cashIn, grossProfit}] }` | line / bar |
| [`/cash-flow`](#get-apistatscash-flow) | `{ period, totals, series[{bucket, cashIn, supplierPayments, expenses, net}] }` | grouped / diverging bars |
| [`/sales-by-type`](#get-apistatssales-by-type) | `{ period, total, types[{id, name, revenue, sharePct}] }` | pie / donut |
| [`/top-items`](#get-apistatstop-items) | `{ period, sort, items[{id, name, unit, qty, revenue, profit}] }` | horizontal bar / table |
| [`/top-clients`](#get-apistatstop-clients) | `{ period, clients[{id, name, revenue, salesCount, debt, prepayment}] }` | horizontal bar / table |
| [`/debtors`](#get-apistatsdebtors) | `{ asOf, totalDebt, debtorCount, debtors[…], aging[{bucket, label, count, amount}] }` | table + aging pie |
| [`/purchases-by-supplier`](#get-apistatspurchases-by-supplier) | `{ period, total, totalPayable, suppliers[{id, name, purchases, sharePct, payable}] }` | pie + table |
| [`/expenses-breakdown`](#get-apistatsexpenses-breakdown) | `{ period, total, byStaff[…], series[{bucket, amount}] }` | pie + bar |
| [`/inventory`](#get-apistatsinventory) | `{ totalValue, counts, byType[…], lowStock[…] }` | KPI tiles + pie + list |
| [`/series`](#get-apistatsseries) | `{ period, buckets[], series{metric: number[]}, meta{metric: {kind, unit, label}}, costCoveragePct, appliedFilters }` | toggled lines / bars |
| [`/filters`](#get-apistatsfilters) | `{ clients[], suppliers[], itemTypes[], staff[] }` | filter dropdowns |

Every period-bound response also carries `appliedFilters` — see [Filters](#filters).

---

### `GET /api/stats/dashboard`

The first dashboard screen in one round trip. Takes the period params; `sort`
is ignored (top items are always by revenue). Each key is **exactly** the
response of the endpoint of the same name for the same query — the tests
assert this — so the same rendering code works for both.

```json
{
  "overview":    { "...": "as GET /api/stats/overview" },
  "salesTrend":  { "...": "as GET /api/stats/sales-trend" },
  "salesByType": { "...": "as GET /api/stats/sales-by-type" },
  "topItems":    { "...": "as GET /api/stats/top-items?sort=revenue" },
  "topClients":  { "...": "as GET /api/stats/top-clients" }
}
```

Use it on load; use the individual endpoints when the user changes one widget
(e.g. switches the top-items sort).

---

### `GET /api/stats/overview`

KPI tiles. `current` is the requested period; `previous` the **equal-length
period immediately before it** (31 days ending 28 Feb for March); `change` the
% change per field; `now` is point-in-time and ignores the period.

`GET /api/stats/overview?from=2026-03-01&to=2026-03-31`

```json
{
  "period": { "from": "2026-03-01", "to": "2026-03-31", "granularity": "day" },
  "current": {
    "from": "2026-03-01",
    "to": "2026-03-31",
    "revenue": 380000,
    "salesCount": 3,
    "averageSale": 126666.67,
    "cashIn": 150000,
    "supplierPayments": 700000,
    "expenses": 70000,
    "cashOut": 770000,
    "purchases": 3200000,
    "cogs": 210000,
    "grossProfit": 90000,
    "grossMarginPct": 30,
    "costCoveragePct": 78.95,
    "netProfit": 20000,
    "activeClients": 2
  },
  "previous": {
    "from": "2026-01-29",
    "to": "2026-02-28",
    "revenue": 0,
    "salesCount": 0,
    "averageSale": 0,
    "cashIn": 30000,
    "supplierPayments": 0,
    "expenses": 0,
    "cashOut": 0,
    "purchases": 0,
    "cogs": 0,
    "grossProfit": 0,
    "grossMarginPct": 0,
    "costCoveragePct": 100,
    "netProfit": 0,
    "activeClients": 0
  },
  "change": {
    "revenue": null,
    "salesCount": null,
    "averageSale": null,
    "cashIn": 400,
    "supplierPayments": null,
    "expenses": null,
    "cashOut": null,
    "purchases": null,
    "cogs": null,
    "grossProfit": null,
    "grossMarginPct": null,
    "costCoveragePct": -21.05,
    "netProfit": null,
    "activeClients": null
  },
  "now": {
    "totalClientDebt": 800000,
    "totalClientPrepayment": 50000,
    "totalSupplierPayable": 2500000,
    "stockValue": 3180000,
    "lowStockCount": 1
  }
}
```

| Field | Meaning |
| --- | --- |
| `revenue` | Σ sale line totals (discount applied). Cancelled sales excluded; imported sales included. |
| `salesCount`, `averageSale` | Number of sales; revenue / count (0 when none). |
| `cashIn` | **Every** customer payment in the period, including money taken at the till with a sale. |
| `supplierPayments` | **Every** supplier payment, including money handed over on delivery. |
| `expenses` | Company expenses by `spent_on`. |
| `cashOut` | `supplierPayments + expenses`. |
| `purchases` | Cost of goods delivered in the period (posted, not withdrawn). |
| `cogs`, `grossProfit`, `grossMarginPct`, `costCoveragePct` | See [Profit is an estimate](#profit-is-an-estimate). |
| `netProfit` | `grossProfit − expenses`. Supplier payments are *not* subtracted — they pay for stock, which `cogs` already accounts for as it is sold. |
| `activeClients` | Distinct clients with a sale in the period. |
| `change.*` | `(current − previous) / |previous| × 100`. **`null` when previous is 0** — show "—", not "+100 %". |
| `now.totalClientDebt` / `totalClientPrepayment` | Equal `totals.debt` / `totals.prepayment` of `GET /api/wholesale/clients/balances` (opening balances included; summed separately, never netted). |
| `now.totalSupplierPayable` | Equals `totals.balance` of `GET /api/wholesale/suppliers`. This total *is* netted across suppliers, as that screen nets it; an overpaid supplier reduces it. |
| `now.stockValue` | Σ on-hand quantity × the item's current `price` (the unit cost of its latest delivery). That is replacement cost, and it is the same `price` the warehouse screen shows. |
| `now.lowStockCount` | Items with `minQty > 0` and `quantity ≤ minQty`. Items with no threshold are never "low". Note this differs from the warehouse screen's `calc.ts`, which also flags `minQty = 0, quantity = 0`. |

**How to chart it:** one KPI tile per figure. Big number = `current.x`, small
badge = `change.x` (green/red by sign; for `expenses`, `cashOut`, `cogs`,
`purchases` a rise is *bad* — invert the colour). Profit tiles get an "≈" or
"estimate" note when `current.costCoveragePct < 100`. `now.*` tiles get no
badge — they have no previous value.

---

### `GET /api/stats/sales-trend`

`GET /api/stats/sales-trend?from=2026-03-01&to=2026-03-31` (31 points, abridged)

```json
{
  "period": { "from": "2026-03-01", "to": "2026-03-31", "granularity": "day" },
  "costCoveragePct": 78.95,
  "series": [
    { "bucket": "2026-03-01", "revenue": 0,      "salesCount": 0, "cashIn": 0,     "grossProfit": 0 },
    { "bucket": "2026-03-10", "revenue": 150000, "salesCount": 1, "cashIn": 50000, "grossProfit": 40000 },
    { "bucket": "2026-03-12", "revenue": 150000, "salesCount": 1, "cashIn": 0,     "grossProfit": 50000 },
    { "bucket": "2026-03-15", "revenue": 80000,  "salesCount": 1, "cashIn": 0,     "grossProfit": 0 },
    { "bucket": "2026-03-20", "revenue": 0,      "salesCount": 0, "cashIn": 100000,"grossProfit": 0 },
    { "bucket": "2026-03-31", "revenue": 0,      "salesCount": 0, "cashIn": 0,     "grossProfit": 0 }
  ]
}
```

`grossProfit` per bucket covers only the lines with a known cost (the 15 March
sale above is an item that was never delivered, so its profit is 0, not 80 000).
`costCoveragePct` is for the whole period.

**How to chart it:** line or area chart, x = `bucket`. Revenue and cash-in as
two lines on one money axis ("billed vs collected"); gross profit as a third
line or a bar underneath. `salesCount` on a secondary axis or as bars on its
own small chart — never on the money axis.

---

### `GET /api/stats/cash-flow`

`GET /api/stats/cash-flow?from=2026-03-01&to=2026-03-31` (abridged)

```json
{
  "period": { "from": "2026-03-01", "to": "2026-03-31", "granularity": "day" },
  "totals": { "cashIn": 150000, "supplierPayments": 700000, "expenses": 70000, "net": -620000 },
  "series": [
    { "bucket": "2026-03-01", "cashIn": 0,     "supplierPayments": 0,      "expenses": 0,     "net": 0 },
    { "bucket": "2026-03-02", "cashIn": 0,     "supplierPayments": 500000, "expenses": 0,     "net": -500000 },
    { "bucket": "2026-03-10", "cashIn": 50000, "supplierPayments": 0,      "expenses": 0,     "net": 50000 },
    { "bucket": "2026-03-31", "cashIn": 0,     "supplierPayments": 0,      "expenses": 70000, "net": -70000 }
  ]
}
```

`net = cashIn − supplierPayments − expenses`. Money only — no sales on credit,
no deliveries not yet paid for.

**How to chart it:** diverging bar chart — `cashIn` up, `supplierPayments` and
`expenses` stacked down — with `net` as a line over it. `totals` as three small
tiles above.

---

### `GET /api/stats/sales-by-type`

`GET /api/stats/sales-by-type?from=2026-03-01&to=2026-03-31`

```json
{
  "period": { "from": "2026-03-01", "to": "2026-03-31", "granularity": "day" },
  "total": 380000,
  "types": [
    { "id": "1", "name": "Крупы", "revenue": 230000, "sharePct": 60.53 },
    { "id": "2", "name": "Масло", "revenue": 150000, "sharePct": 39.47 }
  ]
}
```

Sorted by revenue, largest first. Only types with sales in the period appear;
an empty period returns `"total": 0, "types": []`. An `{ "id": null, "name":
"Без типа" }` slice is supported but cannot occur today (every item must have a
type).

**How to chart it:** pie / donut, `total` in the centre. With many types,
group everything after the 5th–6th slice into "Прочее" client-side.

---

### `GET /api/stats/top-items`

`GET /api/stats/top-items?from=2026-03-01&to=2026-03-31&sort=revenue&limit=10`

```json
{
  "period": { "from": "2026-03-01", "to": "2026-03-31", "granularity": "day" },
  "sort": "revenue",
  "items": [
    { "id": "1", "name": "Рис",                "unit": "кг", "qty": 10, "revenue": 150000, "profit": 40000 },
    { "id": "2", "name": "Масло подсолнечное", "unit": "л",  "qty": 5,  "revenue": 150000, "profit": 50000 },
    { "id": "3", "name": "Сахар",              "unit": "кг", "qty": 2,  "revenue": 80000,  "profit": null }
  ]
}
```

- `profit: null` = the item has never been delivered, so its cost is unknown.
  Show "—", not 0. With `sort=profit` those items come last.
- `sort=qty` ranks across units (10 кг and 10 шт are equal). Always show
  `unit` next to `qty`.

**How to chart it:** horizontal bar chart (names are long), bar = the sorted
field; or a table with a sort toggle that refetches with `sort=`.

---

### `GET /api/stats/top-clients`

`GET /api/stats/top-clients?from=2026-03-01&to=2026-03-31`

```json
{
  "period": { "from": "2026-03-01", "to": "2026-03-31", "granularity": "day" },
  "clients": [
    { "id": "2", "name": "Бобур",  "revenue": 230000, "salesCount": 2, "debt": 130000, "prepayment": 0 },
    { "id": "1", "name": "Алишер", "revenue": 150000, "salesCount": 1, "debt": 70000,  "prepayment": 0 }
  ]
}
```

`revenue` and `salesCount` are for the period; `debt` and `prepayment` are
**current** and equal the balances screen (one is always 0 — see
[client-balances.md](./client-balances.md)).

**How to chart it:** horizontal bars of revenue, with the current debt as a
red annotation or a second column in a table.

---

### `GET /api/stats/debtors`

Not period-bound. `?limit=` caps the `debtors` list only; `aging` and the
totals always cover every debtor.

`GET /api/stats/debtors?limit=10`

```json
{
  "asOf": "2026-12-13",
  "totalDebt": 800000,
  "debtorCount": 3,
  "debtors": [
    { "id": "3", "name": "Валижон", "phone": "12", "debt": 600000,
      "lastSaleDate": null, "lastPaymentDate": null, "daysSincePayment": null },
    { "id": "2", "name": "Бобур", "phone": "11", "debt": 130000,
      "lastSaleDate": "2026-03-15", "lastPaymentDate": "2026-03-20", "daysSincePayment": 268 },
    { "id": "1", "name": "Алишер", "phone": "10", "debt": 70000,
      "lastSaleDate": "2026-03-10", "lastPaymentDate": "2026-03-10", "daysSincePayment": 278 }
  ],
  "aging": [
    { "bucket": "0-30",  "label": "0–30 дней",     "count": 0, "amount": 0 },
    { "bucket": "31-60", "label": "31–60 дней",    "count": 0, "amount": 0 },
    { "bucket": "61-90", "label": "61–90 дней",    "count": 0, "amount": 0 },
    { "bucket": "90+",   "label": "Более 90 дней", "count": 2, "amount": 200000 },
    { "bucket": "never", "label": "Не платил",     "count": 1, "amount": 600000 }
  ]
}
```

- `debt` equals the client's `debt` on `GET /api/wholesale/clients/balances`
  (opening balances included). `totalDebt` equals that endpoint's `totals.debt`.
- Aging is by **days since the client's last payment** recorded in this system.
  `never` = no payment recorded here — including clients imported with an
  opening balance, whose old payments have no date.
- `lastSaleDate` ignores cancelled sales.

**How to chart it:** table of debtors (sortable, with a "days since payment"
column coloured by bucket); donut of `aging` by `amount` (or `count`), all five
buckets always present and always in this order — give them a fixed green →
red scale, `never` in grey.

---

### `GET /api/stats/purchases-by-supplier`

`GET /api/stats/purchases-by-supplier?from=2026-03-01&to=2026-03-31`

```json
{
  "period": { "from": "2026-03-01", "to": "2026-03-31", "granularity": "day" },
  "total": 3200000,
  "totalPayable": 2500000,
  "suppliers": [
    { "id": "1", "name": "Рисовый двор", "purchases": 2200000, "sharePct": 68.75, "payable": 2200000 },
    { "id": "2", "name": "Маслозавод",   "purchases": 1000000, "sharePct": 31.25, "payable": 300000 }
  ]
}
```

- `purchases` = cost of deliveries in the period, by delivery date (the `date`
  shown on the deliveries list). Imported deliveries count.
- `payable` is **current** and equals the supplier's `balance` on
  `GET /api/wholesale/suppliers`; negative means we overpaid. `totalPayable`
  equals that endpoint's `totals.balance`.
- Suppliers with a balance but no delivery in the period are listed **after**
  the others with `purchases: 0, sharePct: 0`.

**How to chart it:** pie of `purchases` (skip zero slices); a table beside it
with the `payable` column.

---

### `GET /api/stats/expenses-breakdown`

`GET /api/stats/expenses-breakdown?from=2026-03-01&to=2026-04-30&granularity=month`

```json
{
  "period": { "from": "2026-03-01", "to": "2026-04-30", "granularity": "month" },
  "total": 100000,
  "byStaff": [
    { "id": "1", "name": "Хасан", "amount": 70000, "count": 1, "sharePct": 70 },
    { "id": "2", "name": "Юсуф",  "amount": 30000, "count": 1, "sharePct": 30 }
  ],
  "series": [
    { "bucket": "2026-03-01", "amount": 70000 },
    { "bucket": "2026-04-01", "amount": 30000 }
  ]
}
```

Retired staff are included (their spending is still company spending).

**How to chart it:** donut of `byStaff` by `amount`; bar chart of `series`.

---

### `GET /api/stats/inventory`

Not period-bound. `?limit=` caps `lowStock`.

`GET /api/stats/inventory`

```json
{
  "totalValue": 3180000,
  "counts": { "totalItems": 3, "lowStock": 1, "outOfStock": 1 },
  "byType": [
    { "id": "1", "name": "Крупы", "value": 2280000, "itemCount": 2, "sharePct": 71.7 },
    { "id": "2", "name": "Масло", "value": 900000,  "itemCount": 1, "sharePct": 28.3 }
  ],
  "lowStock": [
    { "id": "2", "name": "Масло подсолнечное", "unit": "л", "quantity": 45, "minQty": 50 }
  ]
}
```

- Value = quantity × current item `price` (as `now.stockValue` on the overview).
- `lowStock`: `minQty > 0` and `quantity ≤ minQty`, most urgent first
  (lowest `quantity / minQty`). `outOfStock`: `quantity ≤ 0`, whatever the
  threshold. An item at 0 with a threshold counts in **both**.
- `byType` lists every type that has items, including those with zero value.

**How to chart it:** three KPI tiles from `counts` + `totalValue`; donut of
`byType` by `value`; a list of `lowStock` with a progress bar
`quantity / minQty`.

### `GET /api/stats/series`

Every requested metric as a plain array on **one shared set of buckets** —
built for a chart where the user toggles lines on and off and switches between
line and bar.

| Param | Notes |
| --- | --- |
| `metrics` | Comma list, any of: `revenue`, `grossProfit`, `netProfit`, `cashIn`, `cashOut`, `purchases`, `supplierPayments`, `expenses`, `clientDebt`, `supplierDebt`, `supplierNetPayable`. Absent or empty = all, in that order. Duplicates are dropped; the order you give is the order returned. An unknown name is a **400** naming it. |
| `from`, `to`, `granularity` | As every period endpoint. |
| `client_id`, `supplier_id`, `type_id`, `staff_id` | [Filters](#filters). |

```json
{
  "period": { "from": "2026-03-01", "to": "2026-03-31", "granularity": "day" },
  "buckets": ["2026-03-01", "2026-03-02", "…", "2026-03-31"],
  "series": {
    "revenue":    [0, 0, 0, 0, 0, 0, 0, 0, 0, 150000, 0, 150000, 0, 0, 80000, "…"],
    "clientDebt": [600000, "…", 600000, 670000, 670000, 820000, 820000, 820000, 900000, "…", 800000]
  },
  "meta": {
    "revenue":    { "kind": "flow",    "unit": "money", "label": "Выручка" },
    "clientDebt": { "kind": "balance", "unit": "money", "label": "Долг клиентов" }
  },
  "costCoveragePct": 78.95,
  "appliedFilters": { "requested": {}, "byMetric": { "revenue": [], "clientDebt": [] } }
}
```

(The `"…"` are elisions in this page, not in the response: every array has
exactly `buckets.length` numbers.)

**Two kinds of series** — `meta[metric].kind` says which:

- **`flow`** — a per-bucket sum (`revenue`, `grossProfit`, `netProfit`,
  `cashIn`, `cashOut`, `purchases`, `supplierPayments`, `expenses`). Summing a
  flow series over its buckets gives the overview tile for the same period and
  filters (to the tiyin). Bars are natural; stacked bars make sense for the
  parts of `cashOut`.
- **`balance`** — what was outstanding **at the end of each bucket**
  (`clientDebt`, `supplierDebt`, `supplierNetPayable`), opening balances from
  the old books included. Never sum a balance series. Draw it as a line (or a
  step line); bars are acceptable but read as "how much was owed then", not
  "how much was added".

Balance rules:

- `clientDebt` follows the balances screen exactly: **per client**, net rounded
  to the сум, and only a positive net counts. One client's prepayment is
  **never netted** against another's debt. For a period ending today the last
  point equals `totals.debt` of `GET /api/wholesale/clients/balances`.
- `supplierDebt` applies the same per-party rule to suppliers: what we owe,
  with an overpaid supplier counted as 0 rather than offsetting the others.
- `supplierNetPayable` is the **netted** total — the figure the suppliers
  screen shows (`totals.balance` of `GET /api/wholesale/suppliers`, and
  `now.totalSupplierPayable` on the overview). The two supplier figures differ
  exactly when some supplier has been overpaid; show `supplierDebt` as "наш
  долг" and `supplierNetPayable` as "сальдо", or pick one and say which.
- The last bucket ends on `to`, even when the bucket (a week, a month) runs
  past it. Documents dated after `to` are not counted, so a document
  deliberately dated in the future makes "now" on the balances screen differ
  from the last point until that date arrives.
- The first bucket of a `week` series can start before `from`; for a balance
  that does not matter (it is the balance at the bucket's end).
- Retired clients and suppliers are left out, as they are on the balances
  screens.

`costCoveragePct` is the share of the period's (filtered) revenue whose cost is
known — show an "оценка" marker on `grossProfit` / `netProfit` when it is below
100, as on `/sales-trend`.

#### How the UI should use it

1. **Fetch once per period/filter change, with every metric the chart can
   show** — not once per toggle. `GET /api/stats/series?from=…&to=…` with no
   `metrics` returns all eleven; the balance metrics are the only expensive
   ones, so drop them from `metrics` if the chart never offers them.
2. **Toggling a line is client-side.** Keep the response; show or hide
   `series[metric]` by a checkbox per metric. Use `meta[metric].label` for the
   legend and keep a fixed colour per metric so a line keeps its colour when
   others are toggled.
3. **Switching line ↔ bar is client-side** too: same `buckets` as the x axis,
   same arrays. Two cautions:
   - Do not stack or sum a `balance` series with a `flow` series; they are
     different quantities. If both kinds are visible, draw balances as lines on
     a second y-axis (or a separate small chart) and flows as bars.
   - With `granularity=day` over two months, bars get thin; offer `week`.
4. **Changing period, granularity or a filter is a new request.** Debounce the
   filter dropdowns; the response is a few KB.
5. **Show what each line reflects.** When a filter is active, mark every
   metric whose `appliedFilters.byMetric[metric]` is empty as "без фильтра", and
   explain `netProfit` under a client/type filter (see [Filters](#filters)).
6. **x-axis labels:** `buckets` are start dates. For `week` show
   "23 фев – 1 мар" or "нед. 9"; for `month`, the month name.


---

## The rules behind every figure

So the frontend never has to wonder why a number differs from another screen.

| Figure | Source | Filter | Date |
| --- | --- | --- | --- |
| Revenue, sales | `sales_order_lines.line_total` | order not `cancelled` (imported included) | `order_date` |
| Cash in | `customer_payments.amount` | all (till + standalone + imported) | `paid_on` |
| Supplier payments | `supplier_payments.amount` | all (on delivery + standalone + imported) | `paid_on` |
| Expenses | `expenses.amount` | all | `spent_on` |
| Purchases | `goods_receipt_lines.line_total` | receipt `posted`, line not voided (imported included) | `COALESCE(received_at, posted_at, created_at)` |
| Client debt / prepayment | `clientBalances()` itself (filtered: that client's row) | — | now |
| Supplier payable | `supplierBalances()` itself (filtered: that supplier's row) | — | now |
| `clientDebt` series | opening + sales − payments per client, `GREATEST(round(net), 0)`, summed | client not deleted | end of each bucket (≤ `to`) |
| `supplierDebt` / `supplierNetPayable` series | opening + unvoided posted receipt lines − supplier payments per supplier; positive-only / netted | supplier not deleted | end of each bucket (≤ `to`) |
| Stock | `stock_balances.quantity` × `products.base_price` | product not deleted | now |
| Unit cost (profit) | weighted average of `unit_cost` | as purchases, all time | — |

Imported sales (no stock moved) and imported deliveries (no stock moved) are
counted exactly like counter documents in every money figure — they are real
money owed and real goods bought. Stock figures read the current
`stock_balances`, which imports never touched.
