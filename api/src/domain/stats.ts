/**
 * Wire shapes for the statistics dashboard (`/api/stats/*`).
 *
 * Every figure here is *derived* -- read from the same tables, under the same
 * filters, as the screens that show the underlying documents. A dashboard that
 * disagrees with the sales list by one cancelled order is worse than no
 * dashboard, because the first person to notice stops trusting all of it. The
 * rules each figure follows are spelled out in src/services/statsService.ts and
 * in docs/statistics-api.md.
 *
 * Money and percentages are plain JSON numbers, as everywhere else in this API.
 * Percentages are 0–100 (not 0–1), rounded to two decimals.
 */

import type { DisplayUnit } from './wholesale.ts';

export const GRANULARITIES = ['day', 'week', 'month'] as const;
export type Granularity = (typeof GRANULARITIES)[number];

export const TOP_ITEM_SORT_KEYS = ['revenue', 'qty', 'profit'] as const;
export type TopItemSort = (typeof TOP_ITEM_SORT_KEYS)[number];

/* ── filters ───────────────────────────────────────────────────────────────
   Four optional narrowings, each meaningful for some figures and not others.
   The rule: a filter narrows every figure it *applies* to and is ignored -- not
   zeroed -- by every figure it does not. "Expenses for client Джавлон" has no
   answer, so with ?client_id= the expenses figure stays the company's; it does
   not drop to 0, which would read as "spent nothing".
   ───────────────────────────────────────────────────────────────────────── */

export const STATS_FILTER_KEYS = ['client_id', 'supplier_id', 'type_id', 'staff_id'] as const;
export type StatsFilterKey = (typeof STATS_FILTER_KEYS)[number];

/** The filters a request named. Absent keys are "no filter". */
export type StatsFilters = Partial<Record<StatsFilterKey, string>>;

const SALES_SIDE: readonly StatsFilterKey[] = ['client_id', 'type_id'];

/**
 * Which filter applies to which figure. The single statement of the matrix in
 * docs/statistics-api.md; the SQL in statsService.ts implements exactly this.
 *
 *   client_id   narrows what that client bought and paid, and what they owe
 *   type_id     narrows sale lines and delivery lines to items of that type,
 *               and stock to items of that type
 *   supplier_id narrows deliveries, payments to suppliers, and what is owed
 *               to them. Deliberately NOT revenue or profit: stock is
 *               fungible here -- nothing records which delivery a sold kilo
 *               came out of -- so "revenue from this supplier's goods" would
 *               be an invention.
 *   staff_id    narrows expenses
 *
 * Derived figures take the union of their parts, so the identities the tiles
 * rely on still hold under any filter: cashOut = supplierPayments + expenses,
 * netProfit = grossProfit − expenses. Note what that means for netProfit under
 * client_id: that client's gross profit minus *all* expenses, because expenses
 * are not allocated to clients. The UI should say so (byMetric shows it).
 */
export const FILTERS_BY_METRIC: Record<string, readonly StatsFilterKey[]> = {
  // sales lines
  revenue: SALES_SIDE,
  salesCount: SALES_SIDE,
  averageSale: SALES_SIDE,
  cogs: SALES_SIDE,
  grossProfit: SALES_SIDE,
  grossMarginPct: SALES_SIDE,
  costCoveragePct: SALES_SIDE,
  activeClients: SALES_SIDE,
  qty: SALES_SIDE,
  profit: SALES_SIDE,
  // money in and out
  cashIn: ['client_id'],
  supplierPayments: ['supplier_id'],
  expenses: ['staff_id'],
  cashOut: ['supplier_id', 'staff_id'],
  net: ['client_id', 'supplier_id', 'staff_id'],
  netProfit: ['client_id', 'type_id', 'staff_id'],
  // deliveries
  purchases: ['supplier_id', 'type_id'],
  // balances
  clientDebt: ['client_id'],
  totalClientDebt: ['client_id'],
  totalClientPrepayment: ['client_id'],
  debt: ['client_id'],
  prepayment: ['client_id'],
  supplierDebt: ['supplier_id'],
  supplierNetPayable: ['supplier_id'],
  totalSupplierPayable: ['supplier_id'],
  payable: ['supplier_id'],
  // stock
  stockValue: ['type_id'],
  lowStockCount: ['type_id'],
};

/**
 * What every filtered response carries: the filters as understood, and for each
 * figure in *this* response which of them it reflects. A figure with an empty
 * list is company-wide whatever was asked; the UI should mark it as such when
 * `requested` is not empty.
 */
export interface AppliedFilters {
  requested: StatsFilters;
  byMetric: Record<string, StatsFilterKey[]>;
}

export function appliedFilters(filters: StatsFilters, metrics: readonly string[]): AppliedFilters {
  const byMetric: Record<string, StatsFilterKey[]> = {};
  for (const metric of metrics) {
    const applicable = FILTERS_BY_METRIC[metric] ?? [];
    byMetric[metric] = applicable.filter((key) => filters[key] !== undefined);
  }
  return { requested: filters, byMetric };
}

/* ── the selectable series (/api/stats/series) ─────────────────────────── */

export const SERIES_METRICS = [
  'revenue',
  'grossProfit',
  'netProfit',
  'cashIn',
  'cashOut',
  'purchases',
  'supplierPayments',
  'expenses',
  'clientDebt',
  'supplierDebt',
  'supplierNetPayable',
] as const;
export type SeriesMetric = (typeof SERIES_METRICS)[number];

/**
 * `flow`: a per-bucket sum -- bars stack, lines connect totals, summing the
 * buckets gives the period total.
 * `balance`: what was outstanding at the *end* of each bucket. Summing the
 * buckets means nothing; the last point is "now" when the period ends today.
 */
export type SeriesKind = 'flow' | 'balance';

export interface SeriesMeta {
  kind: SeriesKind;
  unit: 'money';
  label: string;
}

export const SERIES_META: Record<SeriesMetric, SeriesMeta> = {
  revenue: { kind: 'flow', unit: 'money', label: 'Выручка' },
  grossProfit: { kind: 'flow', unit: 'money', label: 'Валовая прибыль' },
  netProfit: { kind: 'flow', unit: 'money', label: 'Чистая прибыль' },
  cashIn: { kind: 'flow', unit: 'money', label: 'Поступления от клиентов' },
  cashOut: { kind: 'flow', unit: 'money', label: 'Выплаты (поставщики + расходы)' },
  purchases: { kind: 'flow', unit: 'money', label: 'Закупки' },
  supplierPayments: { kind: 'flow', unit: 'money', label: 'Оплаты поставщикам' },
  expenses: { kind: 'flow', unit: 'money', label: 'Расходы' },
  clientDebt: { kind: 'balance', unit: 'money', label: 'Долг клиентов' },
  supplierDebt: { kind: 'balance', unit: 'money', label: 'Наш долг поставщикам' },
  supplierNetPayable: { kind: 'balance', unit: 'money', label: 'Сальдо с поставщиками' },
};

export interface StatsSeries {
  period: StatsPeriod;
  /** Start of each bucket, `YYYY-MM-DD`; every series has one value per bucket. */
  buckets: string[];
  series: Partial<Record<SeriesMetric, number[]>>;
  meta: Partial<Record<SeriesMetric, SeriesMeta>>;
  /** As on /sales-trend: share of the period's (filtered) revenue with a known cost. */
  costCoveragePct: number;
  appliedFilters: AppliedFilters;
}

/** Options for the filter dropdowns (/api/stats/filters). */
export interface FilterOption {
  id: string;
  name: string;
}

export interface StatsFilterOptions {
  clients: FilterOption[];
  suppliers: FilterOption[];
  itemTypes: FilterOption[];
  staff: FilterOption[];
}

/** The resolved period every period-bound response echoes back. */
export interface StatsPeriod {
  /** Inclusive, `YYYY-MM-DD`. */
  from: string;
  /** Inclusive, `YYYY-MM-DD`. */
  to: string;
  granularity: Granularity;
}

/**
 * The figures that describe a span of time, computed identically for the
 * requested period and for the one before it.
 */
export interface PeriodFigures {
  from: string;
  to: string;
  /** Σ sale line totals (discount included), cancelled sales excluded. */
  revenue: number;
  salesCount: number;
  /** revenue / salesCount; 0 when there were no sales. */
  averageSale: number;
  /** Every customer payment, including those taken at the till with a sale. */
  cashIn: number;
  /** Every supplier payment, including those handed over on delivery. */
  supplierPayments: number;
  expenses: number;
  /** supplierPayments + expenses. */
  cashOut: number;
  /** Cost of goods delivered in the period (posted, unvoided receipt lines). */
  purchases: number;
  /** Estimated cost of the goods sold, over the lines whose cost is known. */
  cogs: number;
  /** Revenue with a known cost − cogs. See `costCoveragePct`. */
  grossProfit: number;
  /** grossProfit / revenue-with-known-cost × 100. */
  grossMarginPct: number;
  /**
   * Share of revenue whose cost could be estimated. Below 100 means some items
   * were sold that never had a delivery recorded, and the profit figures cover
   * only the rest -- the UI should mark them as an estimate.
   */
  costCoveragePct: number;
  /** grossProfit − expenses. */
  netProfit: number;
  /** Distinct clients with at least one sale in the period. */
  activeClients: number;
}

/** Point-in-time figures: "as of now", whatever the period. */
export interface CurrentFigures {
  /** Equals `totals.debt` of `GET /api/wholesale/clients/balances`. */
  totalClientDebt: number;
  /** Equals `totals.prepayment` of the same endpoint. */
  totalClientPrepayment: number;
  /** Equals `totals.balance` of `GET /api/wholesale/suppliers`. */
  totalSupplierPayable: number;
  /** Σ on-hand quantity × the item's current price (latest delivery cost). */
  stockValue: number;
  /** Items with minQty > 0 and quantity ≤ minQty. */
  lowStockCount: number;
}

export interface Overview {
  period: StatsPeriod;
  current: PeriodFigures;
  /** The same figures for the equal-length period ending the day before `from`. */
  previous: PeriodFigures;
  /** Percentage change current vs previous; null where previous is zero. */
  change: Partial<Record<keyof PeriodFigures, number | null>>;
  now: CurrentFigures;
  /** Which of the requested filters each figure here reflects. */
  appliedFilters: AppliedFilters;
}

export interface SalesTrendPoint {
  /** Start of the bucket, `YYYY-MM-DD`. Week buckets start on Monday. */
  bucket: string;
  revenue: number;
  salesCount: number;
  cashIn: number;
  grossProfit: number;
}

export interface SalesTrend {
  period: StatsPeriod;
  costCoveragePct: number;
  series: SalesTrendPoint[];
  /** Which of the requested filters each figure here reflects. */
  appliedFilters: AppliedFilters;
}

export interface CashFlowPoint {
  bucket: string;
  cashIn: number;
  supplierPayments: number;
  expenses: number;
  /** cashIn − supplierPayments − expenses. */
  net: number;
}

export interface CashFlow {
  period: StatsPeriod;
  totals: Omit<CashFlowPoint, 'bucket'>;
  series: CashFlowPoint[];
  /** Which of the requested filters each figure here reflects. */
  appliedFilters: AppliedFilters;
}

export interface TypeSlice {
  /** null only for the "Без типа" slice, which the schema currently makes impossible. */
  id: string | null;
  name: string;
  revenue: number;
  sharePct: number;
}

export interface SalesByType {
  period: StatsPeriod;
  total: number;
  types: TypeSlice[];
  /** Which of the requested filters each figure here reflects. */
  appliedFilters: AppliedFilters;
}

export interface TopItem {
  id: string;
  name: string;
  unit: DisplayUnit;
  qty: number;
  revenue: number;
  /** null when the item has never had a delivery and its cost is unknown. */
  profit: number | null;
}

export interface TopItems {
  period: StatsPeriod;
  sort: TopItemSort;
  items: TopItem[];
  /** Which of the requested filters each figure here reflects. */
  appliedFilters: AppliedFilters;
}

export interface TopClient {
  id: string;
  name: string;
  revenue: number;
  salesCount: number;
  /** Current, not period-bound -- the same figure as on the balances screen. */
  debt: number;
  prepayment: number;
}

export interface TopClients {
  period: StatsPeriod;
  clients: TopClient[];
  /** Which of the requested filters each figure here reflects. */
  appliedFilters: AppliedFilters;
}

export const AGING_BUCKETS = ['0-30', '31-60', '61-90', '90+', 'never'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

export interface Debtor {
  id: string;
  name: string;
  phone: string;
  debt: number;
  lastSaleDate: string | null;
  lastPaymentDate: string | null;
  /** Days since the last payment, or null when none was ever recorded here. */
  daysSincePayment: number | null;
}

export interface AgingSlice {
  bucket: AgingBucket;
  label: string;
  count: number;
  amount: number;
}

export interface Debtors {
  asOf: string;
  totalDebt: number;
  debtorCount: number;
  debtors: Debtor[];
  aging: AgingSlice[];
}

export interface SupplierSlice {
  id: string;
  name: string;
  /** Delivery cost in the period. */
  purchases: number;
  sharePct: number;
  /** Current balance, as on the suppliers screen. Negative = we overpaid. */
  payable: number;
}

export interface PurchasesBySupplier {
  period: StatsPeriod;
  total: number;
  totalPayable: number;
  suppliers: SupplierSlice[];
  /** Which of the requested filters each figure here reflects. */
  appliedFilters: AppliedFilters;
}

export interface StaffSlice {
  id: string;
  name: string;
  amount: number;
  count: number;
  sharePct: number;
}

export interface ExpensesBreakdown {
  period: StatsPeriod;
  total: number;
  byStaff: StaffSlice[];
  series: { bucket: string; amount: number }[];
  /** Which of the requested filters each figure here reflects. */
  appliedFilters: AppliedFilters;
}

export interface InventoryTypeSlice {
  id: string | null;
  name: string;
  value: number;
  itemCount: number;
  sharePct: number;
}

export interface LowStockItem {
  id: string;
  name: string;
  unit: DisplayUnit;
  quantity: number;
  minQty: number;
}

export interface Inventory {
  totalValue: number;
  counts: { totalItems: number; lowStock: number; outOfStock: number };
  byType: InventoryTypeSlice[];
  lowStock: LowStockItem[];
}

export interface Dashboard {
  overview: Overview;
  salesTrend: SalesTrend;
  salesByType: SalesByType;
  topItems: TopItems;
  topClients: TopClients;
  /** Which of the requested filters each figure here reflects. */
  appliedFilters: AppliedFilters;
}

/**
 * Percentage change, or null when there is nothing to compare against.
 *
 * Null rather than Infinity or 100: "up from zero" has no meaningful
 * percentage, and a tile that says +100% for a first-ever sale invites exactly
 * the wrong reading. The UI shows a dash.
 */
export function percentChange(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 10000) / 100;
}

/* ── calendar arithmetic ───────────────────────────────────────────────────
   On `YYYY-MM-DD` strings, through UTC so no local offset can shift a day.
   These are calendar dates, not instants -- see toIsoDate in ./wholesale.ts for
   the bug that putting them through local time causes.
   ───────────────────────────────────────────────────────────────────────── */

const MS_PER_DAY = 86_400_000;

/** Epoch day number of a `YYYY-MM-DD`, or null if it is not a real date. */
export function epochDay(iso: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  // Date.UTC happily rolls 2026-02-31 over to 2026-03-03; a round trip that
  // does not come back unchanged was never a real date.
  if (back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day) {
    return null;
  }
  return ms / MS_PER_DAY;
}

export function fromEpochDay(day: number): string {
  return new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
}

/** `iso` shifted by `days`. Assumes `iso` is valid -- callers have checked. */
export function addDays(iso: string, days: number): string {
  return fromEpochDay((epochDay(iso) ?? 0) + days);
}

/** Days in the inclusive range [from, to]: a single day is 1. */
export function daysInclusive(from: string, to: string): number {
  return (epochDay(to) ?? 0) - (epochDay(from) ?? 0) + 1;
}

/**
 * The equal-length period immediately before [from, to].
 *
 * "Last 30 days" compares against the 30 days before them, not against "the
 * previous calendar month" -- a range picked as 14–27 March has no calendar
 * equivalent, and comparing unequal lengths would make every change look like
 * growth or decline that is really just a longer month.
 */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const length = daysInclusive(from, to);
  return { from: addDays(from, -length), to: addDays(from, -1) };
}
