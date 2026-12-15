import type { Granularity } from '../lib/period.ts';
import type { MetricKey } from '../lib/metrics.ts';
import { http } from './http.ts';
import type { Id, IsoDate } from './types.ts';

/**
 * `/api/stats` — read-only aggregates for the statistics page.
 *
 * Shapes mirror api/docs/statistics-api.md. Every figure is computed by the
 * server under the same rules as the screen it summarises; nothing here sums
 * or derives money, so the page cannot drift from the balances and lists.
 */

export interface StatsFilters {
  client_id?: Id;
  supplier_id?: Id;
  type_id?: Id;
  staff_id?: Id;
}

/**
 * Which of the requested filters each figure reflects. An empty list while
 * `requested` is not empty means the figure is company-wide — expenses under a
 * client filter, say — and the UI must say so rather than imply otherwise.
 */
export interface AppliedFilters {
  requested: StatsFilters;
  byMetric: Record<string, (keyof StatsFilters)[]>;
}

export interface PeriodParams extends StatsFilters {
  from?: IsoDate;
  to?: IsoDate;
  granularity?: Granularity;
}

export interface Period {
  from: IsoDate;
  to: IsoDate;
  granularity: Granularity;
}

export interface PeriodFigures {
  from: IsoDate;
  to: IsoDate;
  revenue: number;
  salesCount: number;
  averageSale: number;
  cashIn: number;
  supplierPayments: number;
  expenses: number;
  cashOut: number;
  purchases: number;
  cogs: number;
  grossProfit: number;
  grossMarginPct: number;
  costCoveragePct: number;
  netProfit: number;
  activeClients: number;
}

export type PeriodFigureKey = Exclude<keyof PeriodFigures, 'from' | 'to'>;

export interface OverviewResponse {
  period: Period;
  current: PeriodFigures;
  previous: PeriodFigures;
  /** % change per figure; `null` when the previous value was zero. */
  change: Record<PeriodFigureKey, number | null>;
  now: {
    totalClientDebt: number;
    totalClientPrepayment: number;
    totalSupplierPayable: number;
    stockValue: number;
    lowStockCount: number;
  };
  appliedFilters?: AppliedFilters;
}

export interface SalesTrendResponse {
  period: Period;
  costCoveragePct: number;
  series: { bucket: IsoDate; revenue: number; salesCount: number; cashIn: number; grossProfit: number }[];
}

export interface CashFlowResponse {
  period: Period;
  totals: { cashIn: number; supplierPayments: number; expenses: number; net: number };
  series: { bucket: IsoDate; cashIn: number; supplierPayments: number; expenses: number; net: number }[];
}

export interface SalesByTypeResponse {
  period: Period;
  total: number;
  types: { id: Id | null; name: string; revenue: number; sharePct: number }[];
}

export type TopItemsSort = 'revenue' | 'qty' | 'profit';

export interface TopItemsResponse {
  period: Period;
  sort: TopItemsSort;
  items: { id: Id; name: string; unit: string; qty: number; revenue: number; profit: number | null }[];
}

export interface TopClientsResponse {
  period: Period;
  clients: { id: Id; name: string; revenue: number; salesCount: number; debt: number; prepayment: number }[];
}

export interface DebtorsResponse {
  asOf: IsoDate;
  totalDebt: number;
  debtorCount: number;
  debtors: {
    id: Id;
    name: string;
    phone: string;
    debt: number;
    lastSaleDate: IsoDate | null;
    lastPaymentDate: IsoDate | null;
    daysSincePayment: number | null;
  }[];
  aging: { bucket: string; label: string; count: number; amount: number }[];
}

export interface PurchasesBySupplierResponse {
  period: Period;
  total: number;
  totalPayable: number;
  suppliers: { id: Id; name: string; purchases: number; sharePct: number; payable: number }[];
}

export interface ExpensesBreakdownResponse {
  period: Period;
  total: number;
  byStaff: { id: Id; name: string; amount: number; count: number; sharePct: number }[];
  series: { bucket: IsoDate; amount: number }[];
}

export interface InventoryResponse {
  totalValue: number;
  counts: { totalItems: number; lowStock: number; outOfStock: number };
  byType: { id: Id | null; name: string; value: number; itemCount: number; sharePct: number }[];
  lowStock: { id: Id; name: string; unit: string; quantity: number; minQty: number }[];
}

export interface DashboardResponse {
  overview: OverviewResponse;
  salesTrend: SalesTrendResponse;
  salesByType: SalesByTypeResponse;
  topItems: TopItemsResponse;
  topClients: TopClientsResponse;
}

export interface SeriesResponse {
  period: Period;
  /** Bucket start dates, gap-filled: every series has one value per bucket. */
  buckets: IsoDate[];
  series: Partial<Record<MetricKey, number[]>>;
  meta: Partial<Record<MetricKey, { kind: 'flow' | 'balance'; unit: 'money'; label: string }>>;
  costCoveragePct: number;
  appliedFilters?: AppliedFilters;
}

export interface FilterOption {
  id: Id;
  name: string;
}

export interface FilterOptionsResponse {
  clients: FilterOption[];
  suppliers: FilterOption[];
  itemTypes: FilterOption[];
  staff: FilterOption[];
}

/**
 * Drops empty values. The server reads `client_id=` as an id that does not
 * exist rather than as "no filter", which would turn every empty dropdown into
 * a 400.
 */
function clean(params: object): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    out[key] = value as string | number;
  }
  return out;
}

async function get<T>(path: string, params: object = {}): Promise<T> {
  const { data } = await http.get<T>(`/stats${path}`, { params: clean(params) });
  return data;
}

export const statsService = {
  dashboard: (p: PeriodParams) => get<DashboardResponse>('/dashboard', p),
  overview: (p: PeriodParams) => get<OverviewResponse>('/overview', p),
  series: (p: PeriodParams & { metrics: MetricKey[] }) =>
    get<SeriesResponse>('/series', { ...p, metrics: p.metrics.join(',') }),
  salesTrend: (p: PeriodParams) => get<SalesTrendResponse>('/sales-trend', p),
  cashFlow: (p: PeriodParams) => get<CashFlowResponse>('/cash-flow', p),
  salesByType: (p: PeriodParams) => get<SalesByTypeResponse>('/sales-by-type', p),
  topItems: (p: PeriodParams & { sort: TopItemsSort; limit?: number }) =>
    get<TopItemsResponse>('/top-items', p),
  topClients: (p: PeriodParams & { limit?: number }) => get<TopClientsResponse>('/top-clients', p),
  debtors: (p: { limit?: number } = {}) => get<DebtorsResponse>('/debtors', p),
  purchasesBySupplier: (p: PeriodParams) =>
    get<PurchasesBySupplierResponse>('/purchases-by-supplier', p),
  expensesBreakdown: (p: PeriodParams) => get<ExpensesBreakdownResponse>('/expenses-breakdown', p),
  inventory: (p: { limit?: number } = {}) => get<InventoryResponse>('/inventory', p),
  filterOptions: () => get<FilterOptionsResponse>('/filters'),
};
