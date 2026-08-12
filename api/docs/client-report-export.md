# Client statement & Excel export — frontend guide

> Start with **[README.md](./README.md)** if you have not — the conventions
> there (ids as strings, the cookie session, the error envelope) apply here too.
>
> The endpoint contract lives in
> **[wholesale-api.md](./wholesale-api.md#get-apiwholesaleclientsidreport--session-required)**.
> This page is the integration guide: types, service methods, and the screen.

## What you are building

A client asks "what did I buy in August?" Somebody at the counter picks a client
and two dates, sees a table on screen, and sends them an Excel file.

```
Дата        Товар        Ед.   Цена      Количество   Сумма
2026-08-01  Рис Лазер    кг    12 000    25           300 000
2026-08-15  Рис Лазер    кг    12 000    10           120 000
2026-08-15  Мешки        шт     1 500   100           150 000
2026-08-31  Мешки        шт     1 500    20            30 000
Итого                                                 600 000
```

**One row per sale line, not per sale.** A client wants the rice and the sacks
priced separately; "Sale #47 — 540 000" is a figure they cannot check against
anything they remember.

## Two endpoints, one query

| Endpoint | Use it for |
| --- | --- |
| `GET /api/wholesale/clients/:id/report` | The table on screen |
| `GET /api/wholesale/clients/:id/report.xlsx` | The file they download |

Both take `?from=YYYY-MM-DD&to=YYYY-MM-DD`, both **required**, both
**inclusive**. They share one server-side query, so the preview and the file can
never disagree — which is the reason none of this is generated in the browser.

---

## Types

```ts
export interface SalesReportRow {
  date: IsoDate;
  saleId: Id;
  itemId: Id;
  itemName: string;
  /** кг, шт, л, мл — a quantity without its unit is ambiguous on paper. */
  unit: string;
  price: number;
  qty: number;
  /** price × qty, after any line discount. Do not recompute it. */
  total: number;
}

export interface SalesReport {
  client: { id: Id; name: string; phone: string };
  from: IsoDate;
  to: IsoDate;
  /** Ascending by date — a statement reads from the start of the period. */
  rows: SalesReportRow[];
  totals: { total: number; rows: number };
}

export interface SalesReportRange {
  from: IsoDate;
  to: IsoDate;
}
```

## Repository methods

```ts
async loadClientReport(clientId: Id, range: SalesReportRange): Promise<SalesReport> {
  const response = await http.get<SalesReport>(
    `/wholesale/clients/${clientId}/report`,
    { params: range },
  );
  return response.data;
}

/**
 * The download URL. Not a request — see below.
 */
clientReportUrl(clientId: Id, range: SalesReportRange): string {
  const qs = new URLSearchParams(range).toString();
  return `${env.apiBaseUrl}/wholesale/clients/${clientId}/report.xlsx?${qs}`;
}
```

## Downloading: use a link, not `fetch`

This is the one mechanic worth getting right.

The `.xlsx` endpoint is an authenticated `GET`. An ordinary anchor or
`window.open` sends the session cookie automatically, and the browser handles
the download, the filename, the progress bar and the error page for you:

```tsx
<a
  href={repository.clientReportUrl(clientId, { from, to })}
  download
  className={styles.downloadButton}
>
  Скачать Excel
</a>
```

Fetching it as a blob and synthesising an anchor works, but buys nothing and
loses all of the above:

```ts
// Don't. This is strictly worse.
const res = await fetch(url, { credentials: 'include' });
const blob = await res.blob();
const a = document.createElement('a');
a.href = URL.createObjectURL(blob);
a.download = 'report.xlsx';
a.click();
```

The one case where the blob dance earns its keep is if you need to show a
spinner or catch a `400`/`404` inline. If you do, note that the filename is in
`Content-Disposition` under `filename*=UTF-8''…` (percent-encoded Cyrillic) —
the plain `filename="report.xlsx"` beside it is an ASCII fallback and is *not*
the name you want to use.

Simpler: validate the range in the form before enabling the link, and the error
cases stop being reachable.

## Wiring the screen

```tsx
const [range, setRange] = useState<SalesReportRange>({ from: '', to: '' });
const [report, setReport] = useState<SalesReport | null>(null);

const rangeIsValid = range.from !== '' && range.to !== '' && range.from <= range.to;

useEffect(() => {
  if (!rangeIsValid) return;
  repository.loadClientReport(clientId, range).then(setReport);
}, [clientId, range.from, range.to, rangeIsValid]);
```

Render `report.rows` as the table and `report.totals.total` as the footer row.
Enable the download link only when `rangeIsValid`.

**Format money for display with the same helper the rest of the app uses**
(`shared/lib/format.ts`). The API returns plain numbers; the grouping is a
presentation decision and belongs in one place.

## What the server already handles

Do not reimplement any of this:

- **The total.** `totals.total` is summed from the rows the response contains,
  so it always equals the column the user can add up. Summing `rows` yourself
  gives the same answer today and is one refactor away from not.
- **Deleted sales.** Excluded, exactly as they are from `GET /api/wholesale`.
  The statement agrees with the app.
- **Line discounts.** `total` comes from the database's generated column, which
  accounts for them. `price × qty` does not.
- **Ordering.** Ascending by date, then by sale, then by line.

## Errors

| Status | Meaning | What to show |
| --- | --- | --- |
| 400 | `from`/`to` missing, malformed, or reversed | Highlight the date field named in `error.details[].field` |
| 404 | No such client (or retired) | "Клиент не найден" |
| 401 | Session expired | Your existing redirect-to-login |

A reversed range is deliberately a `400` rather than an empty table — zero rows
would read as "this client bought nothing", which is a very different statement
to put in front of somebody.

## Traps

1. **Both dates are required.** There is no "all time" default. A document
   handed to a customer states a period; a missing `to` silently meaning
   "everything since the beginning of time" is a statement nobody meant to send.
2. **Bounds are inclusive.** Do not add a day to `to` to compensate — you would
   include a day the user did not ask for.
3. **`rows` is ascending.** Every other list in this API is newest-first. If you
   share a table component, do not re-sort.
4. **One row per line, not per sale.** Two rows can share a `date` and a
   `saleId`. Use `saleId` to group visually if you like, but do not key React
   elements on it — key on the array index or `saleId + itemId`.
5. **The file is generated server-side on every request.** It is fast (a few
   milliseconds) and always current, so there is nothing to cache or invalidate.
