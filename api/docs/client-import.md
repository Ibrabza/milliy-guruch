# Client import (Excel) — frontend guide

> **Read [imports.md](./imports.md) first.** It owns everything the six
> Excel imports share — the upload mechanic, `dryRun`, the report shape, the
> parsing rules and the doubling warning. This page covers only what is
> specific to this file.

Upload a spreadsheet of clients on the clients page. Rows become clients; rows
matching a client who already exists are **added to** that client rather than
duplicating them.

**Root permission only** (`auth.isRoot`).

---

## The file

| Name | Phone number | load | paid | total amount of money of trade |
| --- | --- | --- | --- | --- |
| Джавлон Ака | +998901234567 | 2 500 000 | 9 500 000 | 12 000 000 |

Column **order does not matter**, and headers are matched loosely — English,
Russian and Uzbek spellings all work (`Name`/`Имя`/`Ism`,
`Phone number`/`Телефон`, `paid`/`Оплачено`, `total`/`Оборот`/`Сумма`,
`load`/`Долг`/`Qarz`).

`load` is **optional** — it is `total − paid`, so a file without it imports
fine. If it *is* present and disagrees with `total − paid` by more than 1 сум,
the row is still imported and a `warning` is reported against it. The file is
the customer's own record; surfacing the discrepancy is more useful than
refusing it.

Tolerated without complaint: money written as `12 000 000`, `1'800'000`,
`1234,56` or `150000 сум`; phone numbers Excel turned into numbers or scientific
notation; blank rows; a trailing used-range.

Rows are **skipped** (not fatal) when the name is empty or an amount cannot be
read as a number. Rows are reported with the Excel row number so the user can go
and look.

The whole file is **rejected** only when it is unreadable or the header is
missing `Name`, `Phone number`, `paid` or `total`.

---

## Endpoint

### `POST /api/wholesale/clients/import` — root permission

The body is the **file's bytes** — not `multipart/form-data`.

```ts
async importClients(file: File, dryRun = false): Promise<ClientImportReport> {
  const response = await http.post<ClientImportReport>(
    `/wholesale/clients/import?dryRun=${dryRun}`,
    file,                                  // the File object itself
    { headers: { 'Content-Type': file.type || 'application/octet-stream' } },
  );
  return response.data;
}
```

That's the whole upload. No `FormData`, no boundary, no multipart dependency on
either side — the browser streams the file and Express buffers it. Limit is
**10 MB**.

```ts
export interface ClientImportReport {
  dryRun: boolean;
  created: number;
  updated: number;
  skipped: number;
  rows: {
    /** 1-based row number in the file, header included — matches Excel. */
    row: number;
    name: string;
    phone: string;
    outcome: 'created' | 'updated' | 'skipped';
    /** Present when the row could not be used. */
    error?: string;
    /** Present when it was used but something did not add up. */
    warning?: string;
  }[];
}
```

| Status | When |
| --- | --- |
| 200 | Parsed. Read `created`/`updated`/`skipped` — a run can succeed with skipped rows |
| 400 | Not a spreadsheet, empty body, or a missing required column. Nothing written |
| 403 | Caller lacks the root permission |

---

## Show the preview first

**`?dryRun=true` parses, matches, and reports exactly what would happen — then
writes nothing.** It is the same code path as the real run, so the counts can be
trusted.

Make it a two-step flow. It is not optional politeness — see below.

```tsx
const preview = await repository.importClients(file, true);
// render preview.created / updated / skipped and the rows table
// then, on confirm:
const result = await repository.importClients(file, false);
```

---

## The one thing to get right

**Importing the same file twice doubles every balance in it.**

Matched clients are *added to*, because that is what "add the extracted data to
the existing client" has to mean for a figure like "total traded". There is no
way for the server to tell a re-upload of the same file from a second file
covering a later period — both are legitimate.

So:

- always show the dry run first;
- make the confirm step say what will happen (`3 created, 12 updated`);
- if a user reports "the debts are all double", they imported twice.

## How rows are matched

**Phone first, name second.** A row carrying a phone matches on the phone alone
— `+998 90 123-45-67`, `998901234567` and `901234567` are all the same number.
Only a row with no phone falls back to a case- and space-insensitive name match.

Consequence: two different people who share a name and have no phone numbers
will be merged. A file without phone numbers is one worth looking at before
importing.

A phone the system does not have is filled in from the file. A phone it *does*
have is never overwritten — the system is newer than the spreadsheet.

---

## What the import writes

Not sales. Not payments. Two new fields on the client:

```ts
export interface Client {
  id: Id;
  name: string;
  phone: string;
  openingTradeTotal: number;  // new
  openingPaid: number;        // new
}
```

A balance in this system is derived from documents, and a client migrated off a
spreadsheet has none — so their history is recorded as an *opening balance*
instead of inventing sales that never happened. Everything after the import is
documents, as before.

### ⚠ `calc.ts` must account for them

`shared/lib/calc.ts` computes a client's balance from sales and payments alone.
**Until it also adds the opening figures, an imported client shows a balance of
zero while genuinely owing money.**

```
client paid = openingPaid                     + Σ payments
client owes = (openingTradeTotal − openingPaid) + Σ sale totals − Σ payments
```

Concretely, in `allocateClientPayments` / `clientBalance`, seed the running
totals with the client's opening figures instead of `0`.

**Or skip it** and use `GET /api/wholesale/clients/balances`, which does the
whole calculation server-side — opening figures included — and additionally
splits the result into `debt` and `prepayment`. See
[wholesale-api.md](./wholesale-api.md#get-apiwholesaleclientsbalances--session-required).
