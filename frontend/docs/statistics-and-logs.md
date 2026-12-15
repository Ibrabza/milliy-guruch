# Frontend spec: Statistics page and Change log

How to build two new screens on top of the API:

- **Статистика** (`/stats`): KPI tiles plus charts. The user chooses which
  series to show, the date range and grouping, filters by
  client/supplier/type/staff, and the chart type per widget.
- **Журнал изменений** (`/logs`): the audit log. **Only users with the root
  permission** can see it.

The API contracts live in `api/docs/statistics-api.md` and
`api/docs/audit-log-api.md`. This document says **how the frontend uses them**,
and does not repeat every field. If the two disagree, the API docs win.

---

## 0. Ground rules (from the existing codebase)

- React 19 + TypeScript, **MobX** stores, **CSS Modules**, design tokens from
  `src/index.css`. No Tailwind, no styled-components, no Redux.
- HTTP goes through `src/shared/api/http.ts`. Every failure arrives as an
  `ApiError` with `code` and a Russian-ready `message`.
- Ids are strings and dates are `YYYY-MM-DD` (`IsoDate`). Money is whole UZS
  as a JSON number. Format with `formatMoney`, `formatDate` and `formatQty`
  from `src/shared/lib/format.ts`. Never sum money arrays on the client. The
  server returns every total you need.
- UI copy is Russian.
- Reuse `Card`, `StatCard`, `PageHeader`, `Select`, `Field`, `Input`, `Button`,
  `Table`, `Tag` and `FormError` from `src/shared/ui`.
- **Charting library: `recharts`** (`npm i recharts`, v3, React 19
  compatible). It is the only new dependency. Wrap it once in
  `src/shared/ui/charts/` so pages never import recharts directly.

---

## 1. Permissions

> **Changed (2026-12-14):** Статистика is now **admin only** (`auth.isRoot`):
> route, nav entry and API (`/api/stats` answers 403 to anyone else).
> Everyone else sees the client debt total on Клиенты and Обзор. Purchase
> prices and supplier totals (`totalToPay`, `totalPaid`, `balance`) are also
> removed by the API for non-admins (they arrive as `0`; see
> `api/src/middleware/hidePurchaseCosts.ts`). «Валовая прибыль» is labelled
> «Прибыль». The table below describes the original split and is kept for the
> `canSeePurchasing` checks that remain inside the page.

| Who | Sees |
|---|---|
| Everyone signed in | No Статистика. Client debt total on Клиенты and Обзор |
| `auth.isRoot` (admin) | Статистика, everything on it, and the Журнал изменений |

**Rules:**

- Follow the existing pattern in `App.tsx`: a route the user may not see is
  **absent from the route table**, not guarded inside the component. Nav
  entries are filtered the same way.
- Purchasing-side metrics are **removed from the metric picker**, not
  disabled. Profit reveals the margin, which is exactly what `canSeePurchasing`
  exists to hide (see its comment in `AuthStore`).
- Like the existing gating, this hides data and does not protect it: the stats
  endpoints are currently readable by any signed-in user. To protect it, the
  server must also withhold those fields. That is a known follow-up, so leave a
  comment at the gate.

---

## 2. Files to add

```
src/shared/api/stats.service.ts        typed client for /api/stats/*
src/shared/api/audit.service.ts        typed client for /api/audit-logs
src/shared/lib/metrics.ts              the metric registry (section 4)
src/shared/lib/period.ts               presets, range helpers, bucket labels
src/shared/ui/charts/                  SeriesChart, BreakdownChart, ChartCard,
                                       ChartTypeToggle, MetricPicker, Legend,
                                       ChartTooltip, ChartTable, chartTheme.ts
src/stores/StatsStore.ts
src/stores/AuditLogStore.ts
src/pages/Stats/Stats.tsx (+ .module.css)
src/pages/Stats/widgets/*.tsx          one file per widget (section 6)
src/pages/AuditLog/AuditLog.tsx (+ .module.css)
src/features/AuditEntryDialog/AuditEntryDialog.tsx
```

**Wiring:**

- **Routes:** add `stats: '/stats'` and `logs: '/logs'` to `src/shared/lib/routes.ts`.
- **`App.tsx`:** add `<Route path="stats" element={<Stats/>} />`, and
  `{auth.isRoot && <Route path="logs" element={<AuditLog/>} />}`.
- **`AppLayout.tsx`, desktop sidebar (`NAV`):** add «Статистика» with the
  `LuChartPie` icon as the **first** entry, because it is the overview. Add
  «Журнал» with `LuHistory` as the **last** entry, root only. `NAV` becomes a
  function of `auth`, or is filtered with it.
- **`AppLayout.tsx`, phone bottom bar:** put «Статистика» under «Компания»
  next to Расходы and Сотрудники, and add «Журнал» there too for root. Do not
  add a 6th bottom tab.
- **`RootStore`:** add `stats = new StatsStore(this.auth)` and
  `auditLog = new AuditLogStore()`.

---

## 3. API layer

### 3.1 `stats.service.ts`

```ts
export type Granularity = 'day' | 'week' | 'month';

export interface StatsFilters {
  client_id?: Id; supplier_id?: Id; type_id?: Id; staff_id?: Id;
}
export interface PeriodParams extends StatsFilters {
  from?: IsoDate; to?: IsoDate; granularity?: Granularity;
}

export const statsService = {
  dashboard:  (p: PeriodParams) => get<DashboardResponse>('/stats/dashboard', p),
  overview:   (p: PeriodParams) => get<OverviewResponse>('/stats/overview', p),
  series:     (p: PeriodParams & { metrics: MetricKey[] }) =>
                get<SeriesResponse>('/stats/series', { ...p, metrics: p.metrics.join(',') }),
  cashFlow:   (p: PeriodParams) => get<CashFlowResponse>('/stats/cash-flow', p),
  salesByType:(p: PeriodParams) => get<SalesByTypeResponse>('/stats/sales-by-type', p),
  topItems:   (p: PeriodParams & { sort: 'revenue'|'qty'|'profit'; limit?: number }) => …,
  topClients: (p: PeriodParams & { limit?: number }) => …,
  debtors:    (p: { limit?: number }) => …,
  purchasesBySupplier: (p: PeriodParams) => …,
  expensesBreakdown:   (p: PeriodParams) => …,
  inventory:  (p: { limit?: number }) => …,
  filterOptions: () => get<FilterOptionsResponse>('/stats/filters'),
};
```

Type every response exactly as in `api/docs/statistics-api.md`. Drop `undefined` and
empty-string params before sending: the server treats `client_id=` as invalid.

### 3.2 `/stats/series`, which drives the selectable chart

```
GET /api/stats/series?metrics=revenue,grossProfit,expenses,clientDebt&from=…&to=…&granularity=…&client_id=…
```

```ts
interface SeriesResponse {
  period: { from: IsoDate; to: IsoDate; granularity: Granularity };
  buckets: IsoDate[];                                   // bucket start dates, gap-filled
  series: Partial<Record<MetricKey, number[]>>;         // same length as buckets
  meta: Partial<Record<MetricKey, { kind: 'flow' | 'balance'; unit: 'money'; label: string }>>;
  costCoveragePct: number;                              // 0–100
  appliedFilters: {
    requested: StatsFilters;                            // the filters as the server understood them
    byMetric: Record<string, (keyof StatsFilters)[]>;   // which of them each figure reflects
  };
}
```

The server can also return `cashOut` and `supplierNetPayable`. The UI does not
request them:

- `supplierDebt` counts only suppliers we owe, never netted.
- `supplierNetPayable` is the netted figure the suppliers screen and the
  «Наш долг поставщикам» tile use. Label each one accordingly.

**Every period endpoint carries `appliedFilters`.** An empty `byMetric[x]`
list while `requested` is not empty means figure `x` is **company-wide** under
the current filter. Show «без фильтра» on that tile or chart, and never leave
it to look as if it were narrowed.

The filter matrix is in `api/docs/statistics-api.md#filters`. One case to
know: under a client or type filter, `netProfit` is that slice's gross profit
minus **all** company expenses, because expenses are not allocated to clients
or items.

Convert it **once** in the store into recharts rows:
`buckets.map((b, i) => ({ bucket: b, revenue: series.revenue?.[i], … }))`.

### 3.3 `audit.service.ts`

```ts
interface AuditEntry {
  id: Id;
  occurredAt: string;                       // ISO timestamp
  user: { id: Id; fullName: string; email: string };
  action: 'create' | 'update' | 'delete' | 'import';
  entity: string;                           // table-named: item, client, supplier, sale, …
  entityId: string | null;
  summary: string;                          // Russian, human-readable
  meta: Record<string, unknown> | null;     // imports: counts; `via` = which route was used
}

list(params: { page; pageSize; user_id?; entity?; entity_id?; action?; from?; to?; search?; order? })
  → { data: AuditEntry[]; meta: ListMeta }  // newest first by default
get(id: Id) → { entry: AuditEntry & { before: object | null; after: object | null; changedFields: string[] } }
```

**How the entries are stored:**

- `before` and `after` are **full snapshots** of the record as the API returns
  it, not a diff.
  - create: only `after`;
  - delete: only `before`;
  - update: both;
  - import: neither, and `meta` holds the counts.
- `changedFields` lists the top-level keys that differ. Use it to build the
  Было/Стало table.
- `/api/products` and `/api/customers` changes are logged as `item` and
  `client`, so `?entity=item&entity_id=7` is the complete history of one
  record.

The full contract is in `api/docs/audit-log-api.md`.

---

## 4. The metric registry: `src/shared/lib/metrics.ts`

This is the single source of truth for labels, colours, kind and permission.
Every chart, legend, picker and tooltip reads from it.

**Colour follows the metric, never its position.** Turning a metric off must
never repaint the remaining ones.

| key | label | kind | colour | purchasing? | "up is good"? |
|---|---|---|---|---|---|
| `revenue` | Выручка | flow | `#257de0` blue | – | yes |
| `cashIn` | Поступления | flow | `#f47230` orange | – | yes |
| `grossProfit` | Прибыль | flow | `#00b894` aqua | **yes** | yes |
| `netProfit` | Чистая прибыль | flow | `#f2a600` yellow | **yes** | yes |
| `expenses` | Расходы | flow | `#ee7fac` magenta | – | no |
| `purchases` | Закупки | flow | `#008a17` green | **yes** | no |
| `supplierPayments` | Оплаты поставщикам | flow | `#6a4ce2` violet | **yes** | no |
| `clientDebt` | Долг клиентов | balance | `#ec4647` red | – | no |
| `supplierDebt` | Наш долг поставщикам | balance | `#6a4ce2` violet | **yes** | no |

- The eight hues are the validated categorical palette, in validated order.
  Adjacent colour-blind separation is ΔE ≥ 11.8. Do not add a 9th hue, and do
  not reorder them.
- `supplierDebt` intentionally shares violet with `supplierPayments`. They
  never appear on the same chart (see 6.2), and violet means "supplier side"
  on this page.
- Orange, aqua, yellow and magenta are below 3:1 contrast on white. That is
  allowed **only because** every chart has a legend with text labels and a
  table view (6.9). Do not remove either.
- Text (values, labels, legends) always uses the text tokens
  (`--color-text*`), **never** the series colour. The coloured swatch next to
  the text carries the identity.
- "Up is good" drives the colour of the % change badge on KPI tiles: green
  means better, red means worse, so for expenses a rise is red. Use
  `--color-success` / `--color-danger` and always show an arrow icon with the
  number, never colour alone.

---

## 5. `StatsStore`: state, URL sync, loading

### 5.1 State

```ts
preset: '7d' | '30d' | '90d' | 'month' | 'prevMonth' | 'quarter' | 'year' | 'custom' = '30d';
from: IsoDate; to: IsoDate;                 // resolved from preset unless custom
granularity: Granularity | 'auto' = 'auto'; // auto → omit param; server picks
filters: StatsFilters = {};
metrics: MetricKey[] = ['revenue', 'grossProfit', 'expenses'];       // flow chart
balanceMetrics: MetricKey[] = ['clientDebt'];                         // debt chart
chartTypes: Record<WidgetId, ChartType>;    // per-widget, see 6
topItemsSort: 'revenue' | 'qty' | 'profit' = 'revenue';
// server data, one slot per widget: { data, loading, error }
```

**Computed values:**

- `allowedMetrics`: the registry filtered by `auth.canSeePurchasing`. Every
  setter intersects its input with it. A saved selection that names a metric
  the user may no longer see is silently dropped.
- `rangeIsBackwards`: the same guard and message as `ExpensesStore`.
- `params`: `{ from, to, granularity?, ...filters }` with empty values removed.

### 5.2 Persist the selection

The user's choices must survive a reload and be shareable.

- **The URL is the source of truth** for period, granularity, filters and
  metrics:
  `/stats?from=2026-03-01&to=2026-03-31&g=week&client=12&m=revenue,grossProfit&b=clientDebt`.
  Read it on mount and write it with `setSearchParams(…, { replace: true })` on
  change.
- **`localStorage['mg.stats.prefs']`** stores the chart type per widget and
  the last metric selection, used when the URL has none. Wrap it in
  try/catch, because private mode can throw.

### 5.3 Loading strategy

1. **On mount and on any change of period or filters:**
   - one `GET /stats/dashboard`, which fills the overview, sales by type, top
     items and top clients;
   - in parallel, `GET /stats/series` for the union of `metrics` and
     `balanceMetrics`;
   - in parallel, the widgets below the fold (cash flow, expenses breakdown,
     purchases by supplier). Skip purchases by supplier if
     `!canSeePurchasing`.
2. **On metric toggle:** refetch only `/stats/series`. Debounce by 250 ms so
   ticking three boxes makes one request.
3. **On a top-items sort change:** refetch only `/stats/top-items`.
4. **Load once per mount:** `/stats/debtors`, `/stats/inventory` and
   `/stats/filters`. They do not depend on the period.
5. **Race guard:** keep a request counter per widget and ignore responses that
   are not the latest. Fast clicking between presets must never paint an older
   period over a newer one.
6. **Errors are per widget.** One failed widget shows its own error and a
   «Повторить» button. The rest of the page stays usable.
7. **No page-wide spinner after the first load.** On refetch, keep the old
   chart visible at 50% opacity with a small spinner in the card header, so the
   layout does not jump.

---

## 6. Page layout and widgets

```
PageHeader «Статистика»   subtitle: «1 мар. 2026 – 31 мар. 2026 · по дням»
┌ FilterBar (one row, wraps on phone, sticky under the header) ─────────────┐
│ [7д][30д][90д][Месяц][Пр. месяц][Квартал][Год][Период…]  [Группировка ▾]  │
│ [Клиент ▾] [Поставщик ▾] [Тип товара ▾] [Сотрудник ▾]   [Сбросить]        │
└───────────────────────────────────────────────────────────────────────────┘
6.1 KPI tiles (grid, 4 per row desktop / 2 per row phone)
6.2 Main chart «Динамика» (selectable metrics)          full width
6.3 Debt chart «Долги» (balance metrics)                full width
6.4 Cash flow                     │ 6.5 Sales by type
6.6 Top items                     │ 6.7 Top clients
6.8 Debtors + aging               │ Expenses by staff
Purchases by supplier (purchasing) │ Inventory
```

On screens 900 px and narrower everything is one column.

### FilterBar

- **Presets:** these are a segmented control. «Период…» opens two date
  inputs (from/to) inline, and choosing it sets `preset='custom'`.
- **Группировка:** Авто / По дням / По неделям / По месяцам. Refuse
  `day` for a range over 366 days in the UI with a hint («Слишком много точек,
  выберите недели или месяцы»), because thousands of bars are unreadable.
- **Dropdowns:** fill them from `/stats/filters`. Hide «Поставщик» unless
  `canSeePurchasing`.
- **Badge:** when a filter is active, show a badge on each widget it does not
  apply to: «Фильтр «Клиент» не применяется». Read this from `appliedFilters`
  and never infer it.

### 6.1 KPI tiles

Source: `overview`. Extend `StatCard` with optional `delta?: number | null`,
`goodWhenUp?: boolean` and `note?: string`. Do not fork the component.

| Tile | Value | Delta | Who |
|---|---|---|---|
| Выручка | `current.revenue` | `change.revenue` | all |
| Продаж / средний чек | `salesCount` · `formatMoney(averageSale)` | `change.salesCount` | all |
| Поступления | `current.cashIn` | yes | all |
| Расходы | `current.expenses` | yes, inverted | all |
| Прибыль | `≈ grossProfit`, note «маржа 30 %» | yes | purchasing |
| Чистая прибыль | `≈ netProfit` | yes | purchasing |
| Долг клиентов | `now.totalClientDebt`, tone `loan` | none (point in time) | all |
| Наш долг поставщикам | `now.totalSupplierPayable` | none | purchasing |
| Стоимость склада | `now.stockValue` | none | purchasing |
| Мало на складе | `now.lowStockCount` → links to `/warehouse` | none | all |

**Delta and estimate rules:**

- A `null` delta shows «—», never «+100 %».
- Format the delta as `+12,5 %`, with an arrow icon.
- Prefix profit figures with «≈» and show the note «оценка: себестоимость
  известна для 79 % выручки» **whenever `costCoveragePct < 100`**.

### 6.2 «Динамика»: the selectable chart (the main ask)

- **Header:** title, `MetricPicker`, `ChartTypeToggle`.
- **`MetricPicker`:** checkbox chips, one per allowed **flow** metric. Each
  chip has the metric's colour swatch and its label. At least 1 must stay
  selected; disable the last checked chip. At most 5 can be selected; past
  that, show the hint «Не более 5 показателей». More lines than that cannot be
  read.
- **`ChartTypeToggle`:** Линии / Области / Столбцы. Areas are **not
  stacked**, because the metrics overlap in meaning (profit is part of
  revenue); use fill-opacity 0.12. Bars are grouped, never stacked, for the
  same reason.
- **One money y-axis. Never two y-axes.** `salesCount` is not on this chart;
  it belongs on the tile.
- **Recharts details:**
  - line `strokeWidth={2}`, `dot={false}`, `activeDot={{ r: 4 }}`;
  - bar `radius={[4,4,0,0]}`, `barCategoryGap="20%"`, 2 px gap between grouped
    bars;
  - grid: horizontal hairlines only, `var(--color-row-divider)`;
  - axis ticks `var(--color-text-subtle)`, 13 px.
- **Y ticks:** abbreviate as `1,2 млн`, `350 тыс`. Write a helper
  `formatMoneyShort` in `format.ts`.
- **X ticks:** day `14 мар`, week `нед. 10 мар`, month `мар 2026`. A partial
  first bucket is labelled with `period.from`, not the Monday or the 1st
  before it.
- **Tooltip:** crosshair. It shows the bucket label, then one row per series
  (swatch, label, `formatMoney`), sorted by value. Profit rows get «≈» when
  coverage is below 100.
- **Legend:** above the plot. Clicking an entry toggles the metric, using the
  same action as the picker.
- **Empty state:** all series are zero over the period → «Нет данных за этот
  период». Still render the axes so the user sees the range was understood.

### 6.3 «Долги»: balance metrics

The same component in a separate card, fed by `clientDebt` and `supplierDebt`
from the same `/series` response.

- It is a separate chart because balances are levels, not per-period amounts.
  Drawn on one axis with revenue they would suggest you can add them.
- Line or area only; hide the bar option.
- The last point must equal the «Долг клиентов» tile. If it does not, that is
  a bug: report it, and do not patch around it.
- Caption: «Остаток на конец каждого периода».
- Accountants see only `clientDebt`, so there is no picker for them.

### 6.4 Cash flow (`/stats/cash-flow`)

- **Default:** diverging bars, with `cashIn` above zero and
  `supplierPayments` and `expenses` stacked below zero (send them negated, or
  use a custom bar shape). `net` is drawn as a line over the bars. This is one
  axis, so it is allowed.
- **Toggle:** Столбцы / Линии.
- **Totals:** three mini figures above the chart.
- **Accountants:** remove the `supplierPayments` part and show «Поступления»
  and «Расходы» only.
- **Caveat:** the server's `net` still subtracts supplier payments. For
  accountants, compute nothing; hide `net` instead.

### 6.5 Sales by type, and every other part-to-whole widget

This applies to sales by type, expenses by staff, purchases by supplier, stock
value by type and debt aging.

**`BreakdownChart`** has a toggle Кольцо / Столбцы:

- **Donut:** at most **6 slices**. Fold the rest client-side into «Прочее»,
  in grey `#9aa3b2`. The `total` goes in the centre. Each slice is labelled
  with its % when it is at least 5%. Leave a 2 px white gap between slices.
- **Bars:** horizontal and ranked, a single colour (blue), with values labelled
  at the end of the bar. These are better for comparing close values, so make
  them the default when there are more than 6 categories.
- **Colour per category:** assign the categorical slots by **sorted position
  in the current response**. This is the one exception to "colour follows
  entity", because types are not in the metric registry. Keep the colour
  stable across chart-type toggles.
- **Debt aging:** use a **fixed ordinal** scale, not categorical:
  0–30 `#84b9f3`, 31–60 `#2370cd`, 61–90 `#f18a59`, 90+ `#dc3c3d`, never paid
  grey `#9aa3b2`. Always show all 5 buckets, in API order, even when a bucket
  is 0. Toggle: «по сумме» or «по количеству».
- A single category means no chart; render a stat line instead.

### 6.6 Top items

- **Sort tabs:** Выручка / Количество / Прибыль. Hide Прибыль without
  `canSeePurchasing`.
- **Display:** horizontal bars, or a table via the toggle.
- **Quantity:** always shown with its unit (`formatQty`). Under the
  «Количество» tab, show the caption «Разные единицы измерения не
  сопоставимы».
- **Unknown profit:** `profit: null` shows «—» with a tooltip «Товар не
  поступал: себестоимость неизвестна».
- **Links:** each row links to `routes.item(id)`.

### 6.7 Top clients

- **Display:** bars of revenue, or a table.
- **Debt:** the current debt goes in the table/tooltip in `--color-danger`.
- **Links:** each row links to `routes.client(id)`.

### 6.8 Debtors

- **Layout:** the aging chart (6.5) next to a table with Клиент, Телефон,
  Долг, Последняя оплата and «Дней без оплаты».
- **Status colour:** the «Дней без оплаты» cell gets a status `Tag` (warn at
  31–90, danger over 90, grey «никогда») with text, not colour alone.
- **Links:** each row links to the client page.

### 6.9 Every chart card (`ChartCard`)

- **Header:** title, subtitle (period), the chart-type toggle, a spinner when
  loading, and a «Таблица» toggle.
- **Table view:** the same data as a `Table`: one row per bucket or category,
  one column per series, formatted. This is required. It is the accessibility
  fallback for the low-contrast palette slots and for screen readers.
- **Size:** plot height 280 px on desktop and 220 px on phone. Use recharts'
  `ResponsiveContainer`.
- **Accessibility:** `role="img"` and an `aria-label` summary on the plot
  wrapper, for example «Выручка за 1–31 мар.: 380 000 сум».
- **Toggles:** every toggle is a real `<button aria-pressed>` and
  keyboard-reachable.
- **Light mode only.** The app has no dark theme.

---

## 7. Журнал изменений (`/logs`, root only)

### `AuditLogStore`

`AuditLogStore` has the same shape as `ExpensesStore`: server-paginated,
newest first, with `from` / `to` / `user_id` / `entity` / `action` / `search`
filters, the backwards-range guard, and a reset to page 1 on every filter
change. Sync the filters to the URL as in 5.2.

### Page

- **`PageHeader`:** «Журнал изменений», subtitle «Все изменения данных:
  кто, когда и что изменил».
- **Filters:**
  - date from/to;
  - Пользователь: options from `GET /api/users`, which root can read;
  - Раздел, labelled in Russian:
    `sale` Продажа, `income` Поступление, `client_payment` Оплата клиента,
    `supplier_payment` Оплата поставщику, `expense` Расход, `staff` Сотрудник,
    `client` Клиент, `supplier` Поставщик, `item` Товар, `item_type` Тип товара,
    `settings` Настройки, `warehouse` Место хранения;
  - Действие: `create` Создание, `update` Изменение, `delete` Удаление,
    `import` Импорт;
  - search box.
- **Table columns:**
  - Дата и время: `occurredAt` formatted `14 мар. 2026, 15:42` in local time;
  - Пользователь;
  - Действие: a `Tag` coloured create = success, update = accent,
    delete = danger, import = warn, always with its text;
  - Раздел;
  - Описание: `summary`.

### Row click opens `AuditEntryDialog`

The row fetches `GET /api/audit-logs/:id` and shows:

- **create:** the `after` fields as a key/value list.
- **update:** a diff table with Поле / Было / Стало, showing **changed
  fields only** (add a «Показать все поля» toggle). Old values get the danger
  background and new values the success background. Format money and date
  fields by key name (`amount`, `price`, `total` → `formatMoney`; `date`, `*_on`
  → `formatDate`) and fall back to `String(value)`.
- **delete:** the `before` fields.
- **import:** `meta` (rows read, created, updated, skipped).
- **Nested arrays:** for example sale lines, render them as a small sub-table,
  not as JSON.
- A link to the live record when it still exists, for example
  `routes.sale(entity_id)`.

### Behaviour

- **Empty, loading and error states** follow the Expenses page.
- **A `403`** means root was revoked mid-session. Call `auth.restore()`, then
  navigate to `/stats`.

---

## 8. Formatting helpers to add to `format.ts`

```ts
formatMoneyShort(1_250_000) → '1,25 млн'   // 950_000 → '950 тыс', < 1000 → plain
formatPercent(12.5)          → '12,5 %'
formatDelta(12.5)            → '+12,5 %'   // null → '—'
formatDateTime(iso)          → '14 мар. 2026, 15:42'
formatBucket(iso, granularity, periodFrom) → '14 мар' | 'нед. 10 мар' | 'мар 2026'
```

---

## 9. Acceptance checklist

- [ ] An accountant sees no profit, cost, purchase or supplier figure anywhere
      on /stats, and has no «Журнал» nav entry. Typing `/logs` redirects to the
      fallback route.
- [ ] Root sees everything. The «Долги» chart's last point equals the «Долг
      клиентов» tile and the total on the Клиенты page.
- [ ] Toggling a metric changes only that line. The other colours stay the
      same, and only `/stats/series` is refetched.
- [ ] Choosing a preset, a custom range, a grouping and a filter, then
      reloading, restores the same view. Copying the URL to another browser
      shows the same view.
- [ ] A filter that does not apply to a widget shows the «не применяется»
      badge on it.
- [ ] Clicking between presets fast never shows an older period's data.
- [ ] Every chart has a working «Таблица» view, a legend when there are 2 or
      more series, and a tooltip on hover/tap.
- [ ] No chart has two y-axes. No donut has more than 6 slices plus «Прочее».
- [ ] Profit shows «≈» and the coverage note when `costCoveragePct < 100`.
- [ ] A `null` % change shows «—».
- [ ] At 375 px wide: one column, the filter bar wraps, and no horizontal
      scroll except inside tables.
- [ ] /logs: filters, pagination, and the diff dialog for create, update,
      delete and import.
- [ ] `npm run build` and `npm run lint` pass.
