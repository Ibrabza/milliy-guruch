# Excel imports — the shared contract

Six uploads, one contract. **This page is canonical for everything they have in
common**; the per-file pages below cover only what is specific to each.

The set is symmetric — clients and suppliers each have balances, a transaction
history, and a payment history:

| | Balances | History | Payments |
| --- | --- | --- | --- |
| **Clients** | `clients/import` | `sales/import` | `payments/import` |
| **Suppliers** | `suppliers/import` | `incomes/import` | `supplier-payments/import` |

All under `POST /api/wholesale/`.

| # | Import | Endpoint | File columns |
| --- | --- | --- | --- |
| 1 | Client balances | `clients/import` | Name, Phone, load, paid, total |
| 2 | Sales history | `sales/import` | Date, Client, Item, amount, price, total |
| 3 | Client payments | `payments/import` | Date, Client name, amount |
| 4 | Supplier balances | `suppliers/import` | Name, phone, loan, paid, total |
| 5 | Delivery history | `incomes/import` | Date, Supplier, item, amount, price, total |
| 6 | Supplier payments | `supplier-payments/import` | Date, Supplier, amount |

Details: **[client-import.md](./client-import.md)** (1),
**[sales-import.md](./sales-import.md)** (2–3),
**[supplier-import.md](./supplier-import.md)** (4–6).

**A history is two halves.** Sales create debt and payments take it away, so
importing only #2 leaves every migrated client owing far more than they do.
Import both, or use the balances file instead.

**All six require the root permission** (`auth.isRoot`). Hide the buttons
otherwise — the server returns `403` either way, but a control guaranteed to
fail should not be on screen.

---

## Which import do I want?

Two ways to bring history in, and **you should not use both for the same
period** — they both raise what is owed, so together they count it twice.

| You have | Use |
| --- | --- |
| A summary: one row per party with their balance | **Balances** (1 or 4) |
| An itemised history: transactions *and* payments | **History** (2 + 3, or 5 + 6) |

Balances write two numbers onto the party (`opening_trade_total`,
`opening_paid`). History writes real documents — orders, receipts, payments —
that appear in the lists.

---

## One upload mechanic

The body is **the file's bytes**. Not `multipart/form-data`, no `FormData`, no
boundary parsing:

```ts
private async uploadImport(path: string, file: File, dryRun: boolean) {
  const response = await http.post<ImportReport>(
    `${path}?dryRun=${dryRun}`,
    file,                                        // the File object itself
    { headers: { 'Content-Type': file.type || 'application/octet-stream' } },
  );
  return response.data;
}
```

One component and one method can serve all six — only the path and the
expected columns differ. Limit is **10 MB**.

| Status | When |
| --- | --- |
| 200 | Parsed. **A run can succeed with skipped rows** — read the counts, don't just check the status |
| 400 | Not a spreadsheet, empty body, or a missing required column. Nothing written |
| 403 | Caller lacks the root permission |

---

## One report shape

Field names differ slightly between the balance, history and payment reports (see
each page), but every one of them carries:

```ts
{
  dryRun: boolean;
  skipped: number;
  /** Total value the file carried. */
  totalValue: number;
  rows: {
    /** 1-based row number in the file, header included — matches Excel exactly. */
    row: number;
    outcome: 'created' | 'updated' | 'imported' | 'skipped';
    /** Present when the row could not be used. */
    error?: string;
    /** Present when it was used but something did not add up. */
    warning?: string;
  }[];
}
```

Plus, where they apply: `clientsCreated` / `suppliersCreated` / `itemsCreated` —
**arrays of names, and the most useful thing in the report.** A misspelling in
the file becomes a new client or a new item, and the preview is where somebody
notices "Рис Лазир" next to the "Рис Лазер" they already have.

---

## Always preview first

`?dryRun=true` parses, matches, writes, reports — then throws the transaction
away. It is the **same code path** as the real run, so the counts can be trusted.

```tsx
const preview = await repo.importX(file, true);
// "12 rows · 3 new clients · 9 updated · 1 skipped"
// list what would be created, so it can be checked
// on confirm:
await repo.importX(file, false);
```

This is not politeness. See the next section.

## ⚠ Running any import twice doubles its figures

Nothing detects a re-upload. A second file covering a later period is
indistinguishable from the same file uploaded again — both are legitimate, and
the server cannot tell them apart.

- Balance imports **add** to the party's opening figures.
- History imports create **another set** of documents.

Mitigations, in order: show the dry run; make the confirm button say what will
happen; and if it goes wrong, imported documents carry `imported_at` so the
batch can be found and deleted.

If a user reports "all the debts are double" — they imported twice.

---

## ⚠ Imported history moves no stock

Applies to the two history imports that carry goods: **2** (sales) and **5** (deliveries). Payment imports move nothing to begin with.

A counter transaction writes two documents: the order or receipt (**money**) and
the shipment or movement (**stock**). History imports write the first and not
the second. The goods moved before this system existed; the shelves already
reflect it, and writing movements would count the same stock twice.

Consequences you will see:

- warehouse quantities **do not change** after importing history — that is
  correct;
- a sales history far larger than current stock imports fine, where a real sale
  would be refused;
- deleting an imported document does **not** adjust stock, because nothing moved
  when it was created.

The asymmetry worth knowing: an over-large *sales* import fails loudly, because
stock cannot go negative. An over-large *purchase* import has no such backstop,
which is why this is enforced in code rather than left to care.

---

## Shared parsing rules

Every import reads a file written by a person, and accepts what people write.

**Headers** match English, Russian and Uzbek spellings, in **any column order**.
`Phone number`, `Телефон №` and `telefon` all land on the same field.

**Money and quantities** — all of these read correctly:

```
12 000 000     1'800'000     1234,56     150000 сум     12000000
```

A comma is a decimal point. An empty cell is zero. Anything that is not a number
after that is a **skipped row**, not an invented zero.

**Dates** (imports 2, 3, 5, 6 — everything with a Date column) — a real Excel date cell, or:

```
2026-08-01     15.08.2026     15/08/2026
```

**Day first.** `03.04.2026` is the 3rd of April. Guessing American order would
silently shift a third of the year. `31.02.2026` is rejected rather than rolled
into March.

**Blank rows** are ignored, including the trailing used-range Excel leaves
behind after somebody clears a row's contents.

**A `total` column is always optional** — it is derivable. Where present and
disagreeing with the arithmetic by more than 1 сум, the row imports with a
`warning` and the computed figure wins. The file is the customer's own record;
surfacing a discrepancy is more useful than refusing the row over it.

**One bad row costs only itself.** The whole file is rejected only when it is
unreadable or the header is missing a required column — both mean every row
would be wrong the same way.

---

## Matching, side by side

The two sides deliberately differ, and this is the most common source of "why
did it create a duplicate?"

| | Clients (1, 2) | Suppliers (3, 4, 5) |
| --- | --- | --- |
| Primary key | phone, then name | **phone only** |
| Phone present but unknown | falls back to name | **new supplier** |
| Phone matches, name differs | added to existing | added to existing, warning |
| No phone in the row | matches on name | matches on name |

The supplier rule is stricter because a present, unknown phone means a different
business — same name or not. Full table in
[supplier-import.md](./supplier-import.md#matching-the-phone-is-the-identity).

In both, an existing phone is **never overwritten** by the file; a missing one
is filled in. The system is newer than the spreadsheet.

Names are matched case- and space-insensitively, so `  джавлон   ака ` finds
`Джавлон Ака`.

## Things imports create on your behalf

| Thing | When | Detail |
| --- | --- | --- |
| Client | sales history names an unknown one | phone `00 000 00 00` |
| Supplier | any supplier file names an unknown one | phone from the file, or blank |
| Item | history names an unknown one | category `Импорт`, no stock, no price |

All are listed by name in the report. The `Импорт` category is only created if
something actually needs it.

---

## Refreshing afterwards

| After importing | Refetch |
| --- | --- |
| Client balances | `GET /wholesale` |
| Sales history | `GET /wholesale` |
| Client payments | `GET /wholesale` |
| Supplier balances | `GET /wholesale/suppliers` |
| Deliveries | `GET /wholesale/suppliers` **and** `GET /wholesale` |
| Supplier payments | `GET /wholesale/suppliers` **and** `GET /wholesale` |

## One thing the client side needs that the supplier side does not

Supplier opening balances appear **immediately** — `GET /wholesale/suppliers`
computes the totals in SQL and already adds them.

Client opening balances **do not**, until `shared/lib/calc.ts` accounts for
them. It derives a client's balance from sales and payments alone, so an
imported client shows a balance of zero while genuinely owing money:

```
client paid = openingPaid                       + Σ payments
client owes = (openingTradeTotal − openingPaid)  + Σ sale totals − Σ payments
```

That is a silently wrong number on screen. See
[client-import.md](./client-import.md#-calcts-must-account-for-them).
