# Sales import (Excel) — frontend guide

> **Read [imports.md](./imports.md) first.** It owns everything the six
> Excel imports share — the upload mechanic, `dryRun`, the report shape, the
> parsing rules and the doubling warning. This page covers only what is
> specific to this file.

Upload button on the sales page. Rows become sales; unknown clients and items
are created; the value goes onto each client's debt.

**Root permission only** (`auth.isRoot`).

---

## The file

| Date | Client name | Item | amount | price per unit | total price |
| --- | --- | --- | --- | --- | --- |
| 2026-08-01 | Джавлон Ака | Рис Лазер | 25 | 12 000 | 300 000 |
| 01.08.2026 | Джавлон Ака | Мешки | 100 | 1 500 | 150 000 |

Column order does not matter; headers match English, Russian and Uzbek
spellings. `total price` is **optional** — it is `amount × price`, and if it
disagrees the row imports with a `warning` and the computed figure wins.

**Dates** are read as a real Excel date cell, `2026-08-01`, `15.08.2026` or
`15/08/2026`. **Day first** — `03.04.2026` is the 3rd of April. Anything else is
skipped rather than guessed.

**Rows sharing a client and a date become one sale.** A file of 400 lines
becomes ~90 sales rather than 400 one-line ones. Two genuinely separate sales to
the same client on the same day merge into one; the money and the debt are
identical either way.

Rows are **skipped** (not fatal) for an unreadable date, a missing client or
item name, a quantity that is not positive, or a price of zero — a zero price
ships goods for free and creates no debt, which is the same rule the counter
enforces. The report names the Excel row.

---

## ⚠ Imported sales do not move stock

This is the design decision to understand before you wire the button.

A counter sale writes two documents: an **order** (what is owed) and a
**shipment** (what left the warehouse). This import writes the order and not the
shipment.

Why: the goods left before this system existed and the shelves already reflect
it. Decrementing again would double-count — and on any real history it would
simply fail, because stock is not allowed to go negative. Importing 5 000 kg of
historical sales against 100 kg on the shelf works fine; a real shipment could
not.

So an imported sale:

- **appears** in the sales list, like any other;
- **adds** its full value to what the client owes (`paidAtSale` is 0);
- **changes no stock levels**, writes no movements, has no shipment;
- is marked `imported_at` in the database so a bad batch can be found.

If you actually wanted stock to move — because you are importing *today's*
offline sales rather than history — say so and it is a small change. The current
behaviour is right for a historical range, which is what a Date column implies.

---

## Endpoint

### `POST /api/wholesale/sales/import` — root permission

Body is the **file's bytes**, not multipart — same as the client import.

```ts
async importSales(file: File, dryRun = false): Promise<SalesImportReport> {
  const response = await http.post<SalesImportReport>(
    `/wholesale/sales/import?dryRun=${dryRun}`,
    file,
    { headers: { 'Content-Type': file.type || 'application/octet-stream' } },
  );
  return response.data;
}
```

```ts
export interface SalesImportReport {
  dryRun: boolean;
  /** Sales created. Rows sharing a client and date become one. */
  salesCreated: number;
  linesImported: number;
  skipped: number;
  /** Clients that did not exist and were created. Show this. */
  clientsCreated: string[];
  /** Items that did not exist and were created. Show this too. */
  itemsCreated: string[];
  /** Total value imported — what was added to clients' debt. */
  totalValue: number;
  rows: {
    row: number;              // Excel row number, header included
    date: string;
    clientName: string;
    itemName: string;
    outcome: 'imported' | 'skipped';
    error?: string;
    warning?: string;
  }[];
}
```

| Status | When |
| --- | --- |
| 200 | Parsed. A run can succeed with skipped rows — read the counts |
| 400 | Not a spreadsheet, empty body, or a missing required column. Nothing written |
| 403 | Caller lacks the root permission |

---

## Show the dry run first

`?dryRun=true` does the whole thing and throws it away. Same code path, so the
counts can be trusted.

**Show `clientsCreated` and `itemsCreated` in the preview.** They are the most
useful thing in the report: a misspelling in the file becomes a new client or a
new item, and the preview is where somebody notices "Рис Лазир" next to the
"Рис Лазер" they already have.

```tsx
const preview = await repository.importSales(file, true);
// render: N sales, M lines, K skipped
//         "will create clients: …"  ← let them check these
//         "will create items: …"
// on confirm:
await repository.importSales(file, false);
```

## Clients and items

**Clients** match on name, case- and space-insensitively. A name that matches
nothing becomes a new client with phone **`00 000 00 00`** — the placeholder,
per spec. An existing client's real phone is never touched.

**Items** match on name the same way. Unmatched names become new items filed
under a category called **`Импорт`**, with no stock and no price, so they are
easy to find and merge afterwards. The category is only created if it is
actually needed.

Because a sales file identifies customers by name alone, two real people sharing
a name become one client. Nothing in the file can express the difference.

## Running it twice doubles everything

Nothing detects a re-upload — a second file covering a later period looks
identical to the same file uploaded again. Both create a fresh set of sales and
add to the debt again.

Mitigations, in order of usefulness: show the dry run; make the confirm button
say what will happen; and if it goes wrong, imported orders carry `imported_at`
so the batch can be identified and deleted.

## Do not use both imports for the same period

`client-import.md` sets **opening balances** from a summary file.
This import creates **itemised sales**.

Both raise what a client owes. Using both for the same history counts it twice.
Pick one: the client import for "here are my clients and their balances", this
one for "here is my sales history".

---

## Client payments — `POST /api/wholesale/payments/import`

| Date | Client name | amount |
| --- | --- | --- |
| 2026-08-10 | Джавлон Ака | 200 000 |

The other half of a client history: sales create debt, these take it away.
**Importing only the sales file leaves every migrated client owing far more than
they do.**

Creates **standalone** payments — none is attached to a sale, because the file
does not say which sale any of them settled. They count against the client's
balance exactly as a payment taken at the counter does, and the frontend's own
allocation logic spreads them across the sales history the same way.

Clients match on name; an unknown name becomes a new client with phone
`00 000 00 00`, identical to the sales import. Amount must be greater than zero
— a refund is a different event.

```ts
export interface ClientPaymentImportReport {
  dryRun: boolean;
  paymentsCreated: number;
  imported: number;
  skipped: number;
  clientsCreated: string[];
  /** Total paid across the file — what came off clients' debt. */
  totalValue: number;
  rows: {
    row: number;
    date: string;
    clientName: string;
    amount: number;
    outcome: 'imported' | 'skipped';
    error?: string;
  }[];
}
```

Same upload mechanic, same `?dryRun=true`, same root permission — see
[imports.md](./imports.md).
