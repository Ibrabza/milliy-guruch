# Supplier imports (Excel) — frontend guide

> **Read [imports.md](./imports.md) first.** It owns everything the six
> Excel imports share — the upload mechanic, `dryRun`, the report shape, the
> parsing rules and the doubling warning. This page covers only what is
> specific to this file.

Three uploads on the supplier side. Each is a separate endpoint with its own
file shape, and all three share one response shape, one upload mechanic and one
preview flag.

| Button | Endpoint | File |
| --- | --- | --- |
| Импорт поставщиков | `POST /api/wholesale/suppliers/import` | Name, phone, loan, paid, total |
| Импорт поступлений | `POST /api/wholesale/incomes/import` | Date, Supplier, item, amount, price, total |
| Импорт оплат | `POST /api/wholesale/supplier-payments/import` | Date, Supplier, amount |

**Root permission only** (`auth.isRoot`) for all three.

Separate endpoints rather than one with a `type` parameter: three file shapes,
three sets of rules, and sending the wrong file to the wrong endpoint gives a
clear "columns not found" instead of a plausible-looking import of the wrong
thing.

---

## Matching: the phone is the identity

This is the rule to understand, and it is **the opposite of the client import**.

| Row | Existing supplier | Result |
| --- | --- | --- |
| phone `998901234567`, name "Агро Импорт ООО" | phone `998901234567`, name "Агро Импорт" | **added to the existing one**, name kept, warning reported |
| phone `998905555555`, name "Агро Импорт" | phone `998901234567`, name "Агро Импорт" | **new supplier** |
| no phone, name "Агро Импорт" | name "Агро Импорт" | added to the existing one |
| no phone, name unknown | — | new supplier |

A row whose phone matches is added to that supplier **even when the name
differs**. A row whose phone is present and matches nothing is a **new
supplier, even when the name already exists**.

Two businesses can share a name and one business is routinely written three
ways, so the name is the unreliable field. The phone is the one somebody dials.

Only a row with **no phone at all** falls back to matching on the name.

When a phone matches under a different name the row carries a `warning` naming
both. It is not an error — it is the case the rule exists for — but it is also
what a mistyped phone number looks like, so **show it**.

---

## ⚠ Imported deliveries do not move stock

Same design as the sales import, and it matters more here.

An imported delivery is a `goods_receipts` document with lines and **no stock
movements**. The goods arrived before this system existed; the shelves already
count them. Writing movements would add the same stock twice.

Note the asymmetry: an over-large *sales* import fails loudly, because stock
cannot go negative. An over-large *purchase* import has no such backstop — it
would silently inflate every balance in the warehouse and nobody would find out
until somebody counted. That is why this is enforced rather than left to care.

So an imported delivery:

- **appears** in the deliveries list;
- **raises** what the supplier is owed;
- **changes no stock levels**;
- does **not** repoint the item's price — a historical cost must not overwrite
  what the item costs today;
- is marked `imported_at` so a bad batch can be found.

---

## The three files

### 1. Balances — `POST /api/wholesale/suppliers/import`

| Name | phone number | loan of user | paid | total amount of trade |
| --- | --- | --- | --- | --- |
| Агро Импорт | +998901234567 | 2 500 000 | 9 500 000 | 12 000 000 |

`loan` is **optional** — it is `total − paid`. If present and disagreeing by
more than 1 сум, the row imports with a `warning` and `total − paid` wins.

Figures are **added** to whatever the supplier already carries, and they show on
the supplier page immediately — `GET /api/wholesale/suppliers` adds them to the
derived totals server-side, so there is nothing to change on your side.

### 2. Deliveries — `POST /api/wholesale/incomes/import`

| Date | Supplier name | item | amount | price per unit | total price |
| --- | --- | --- | --- | --- | --- |
| 2026-08-01 | Агро Импорт | Рис Лазер | 100 | 10 000 | 1 000 000 |

Rows sharing a **supplier and a date become one delivery**. `total price` is
optional and checked against `amount × price`.

Unknown items are created under a category called **`Импорт`** with no stock and
no price, and listed in `itemsCreated`. The category is only created if needed.

This file has no phone column, so every supplier match here is **by name**.

### 3. Payments — `POST /api/wholesale/supplier-payments/import`

| Date | name supplier | amount |
| --- | --- | --- |
| 2026-08-10 | Агро Импорт | 600 000 |

Creates standalone payments — none is attached to a delivery, because the file
does not say which delivery any of them settled. They count towards the
supplier's paid total exactly as a payment recorded at the counter does.

Amount must be **greater than zero**. A refund is a different event.

### Shared parsing rules

Dates: a real Excel date cell, `2026-08-01`, `15.08.2026` or `15/08/2026`.
**Day first** — `03.04.2026` is the 3rd of April.

Money and quantities: `12 000 000`, `1'800'000`, `1234,56`, `150000 сум` all
read correctly.

Headers match English, Russian and Uzbek spellings, in any column order.

Rows are **skipped** (not fatal) for an unreadable date or amount, a missing
name, or a non-positive quantity. The report names the Excel row.

---

## Wiring

```ts
export interface SupplierImportReport {
  dryRun: boolean;
  /** Suppliers this file created — show these in the preview. */
  suppliersCreated: string[];
  /** Existing suppliers this file added to. */
  suppliersUpdated: number;
  /** Rows accepted. */
  imported: number;
  skipped: number;
  /** Receipts for a delivery file, payments for a payment file. */
  documentsCreated: number;
  /** Items invented by a delivery import. Empty for the other two. */
  itemsCreated: string[];
  /** Total value the file carried. */
  totalValue: number;
  rows: {
    row: number;          // Excel row number, header included
    supplierName: string;
    detail: string;       // phone, item name, or amount depending on the file
    outcome: 'created' | 'updated' | 'imported' | 'skipped';
    error?: string;
    warning?: string;
  }[];
}
```

The body is the **file's bytes**, not multipart:

```ts
private async uploadImport(path: string, file: File, dryRun: boolean) {
  const response = await http.post<SupplierImportReport>(
    `${path}?dryRun=${dryRun}`,
    file,
    { headers: { 'Content-Type': file.type || 'application/octet-stream' } },
  );
  return response.data;
}

importSupplierBalances = (file: File, dryRun = false) =>
  this.uploadImport('/wholesale/suppliers/import', file, dryRun);

importSupplies = (file: File, dryRun = false) =>
  this.uploadImport('/wholesale/incomes/import', file, dryRun);

importSupplierPayments = (file: File, dryRun = false) =>
  this.uploadImport('/wholesale/supplier-payments/import', file, dryRun);
```

One component can serve all three — same request, same response, only the path
and the expected columns differ.

| Status | When |
| --- | --- |
| 200 | Parsed. A run can succeed with skipped rows — read the counts |
| 400 | Not a spreadsheet, empty body, or a missing required column. Nothing written |
| 403 | Caller lacks the root permission |

## Always preview

`?dryRun=true` runs the whole thing and throws it away — same code path, so the
counts can be trusted.

Show **`suppliersCreated`** and **`itemsCreated`**. They are the most useful
part of the report: a mistyped phone number in the balance file shows up as a
supplier that should not be new, and a misspelled item shows up beside the one
it should have matched.

```tsx
const preview = await repo.importSupplierBalances(file, true);
// "12 rows · 3 new suppliers · 9 updated · 1 skipped"
// list suppliersCreated so they can be checked
// on confirm:
await repo.importSupplierBalances(file, false);
```

## Refreshing afterwards

| After | Refetch |
| --- | --- |
| balances import | `GET /wholesale/suppliers` |
| deliveries import | `GET /wholesale/suppliers` **and** `GET /wholesale` (new incomes and items) |
| payments import | `GET /wholesale/suppliers` **and** `GET /wholesale` |

## Traps

1. **Running any of them twice doubles the figures.** Nothing distinguishes a
   re-upload from a second file covering a later period. Preview first;
   `imported_at` marks the rows if a batch has to be undone.
2. **Phone beats name.** Same name plus a different phone means a *new*
   supplier. If a user complains about duplicates, check the phone column.
3. **Deliveries move no stock.** Warehouse quantities will not change. That is
   correct.
4. **Don't use the balances file and the delivery/payment files for the same
   period.** Balances set an opening figure; deliveries and payments create
   documents. Both raise what you owe, so using both counts it twice. Pick
   either a summary or an itemised history.
