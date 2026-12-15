import { makeAutoObservable, runInAction } from 'mobx';

import { ApiError, statsService } from '../shared/api/index.ts';
import type {
  CashFlowResponse,
  DashboardResponse,
  DebtorsResponse,
  ExpensesBreakdownResponse,
  FilterOptionsResponse,
  InventoryResponse,
  PeriodParams,
  PurchasesBySupplierResponse,
  SeriesResponse,
  StatsFilters,
  TopItemsResponse,
  TopItemsSort,
} from '../shared/api/index.ts';
import type { IsoDate } from '../shared/api/types.ts';
import {
  BALANCE_METRICS,
  FLOW_METRICS,
  MAX_SELECTED_METRICS,
  allowedMetrics,
  isMetricKey,
  type MetricKey,
} from '../shared/lib/metrics.ts';
import {
  MAX_DAYS_BY_DAY,
  daysInRange,
  isPreset,
  resolvePreset,
  type Granularity,
  type Preset,
} from '../shared/lib/period.ts';
import type { AuthStore } from './AuthStore.ts';

/**
 * One widget's server data.
 *
 * The sequence number is the race guard. Clicking «7 дней» then «90 дней»
 * fires two requests, and nothing promises they answer in order; without it
 * the slower, older one lands last and the page shows a week under a heading
 * that says ninety days. Only the most recent request may write.
 */
export class Remote<T> {
  data: T | null = null;
  loading = false;
  error: string | null = null;
  private seq = 0;

  constructor() {
    makeAutoObservable<this, 'seq'>(this, { seq: false });
  }

  async run(fetcher: () => Promise<T>, fallback: string): Promise<void> {
    const ticket = ++this.seq;
    this.loading = true;
    this.error = null;
    try {
      const data = await fetcher();
      if (ticket !== this.seq) return;
      runInAction(() => {
        this.data = data;
        this.loading = false;
      });
    } catch (cause) {
      if (ticket !== this.seq) return;
      runInAction(() => {
        this.error = cause instanceof ApiError ? cause.message || fallback : fallback;
        this.loading = false;
      });
    }
  }

  /** Fills the slot from a response fetched elsewhere (the dashboard bundle). */
  set(data: T): void {
    this.seq += 1;
    this.data = data;
    this.loading = false;
    this.error = null;
  }
}

export type WidgetId =
  | 'trend'
  | 'debt'
  | 'cashFlow'
  | 'salesByType'
  | 'topItems'
  | 'topClients'
  | 'aging'
  | 'expenses'
  | 'purchases'
  | 'inventory';

export type ChartType = 'line' | 'area' | 'bar' | 'donut';

const DEFAULT_CHART_TYPES: Record<WidgetId, ChartType> = {
  trend: 'line',
  debt: 'area',
  cashFlow: 'bar',
  salesByType: 'donut',
  topItems: 'bar',
  topClients: 'bar',
  aging: 'donut',
  expenses: 'donut',
  purchases: 'donut',
  inventory: 'donut',
};

const DEFAULT_METRICS: MetricKey[] = ['revenue', 'grossProfit', 'expenses'];
const DEFAULT_BALANCE_METRICS: MetricKey[] = ['clientDebt', 'supplierDebt'];

const PREFS_KEY = 'mg.stats.prefs';

interface Prefs {
  chartTypes?: Partial<Record<WidgetId, ChartType>>;
  metrics?: string[];
  balanceMetrics?: string[];
}

/** localStorage, which private browsing and full disks are both allowed to refuse. */
function readPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? (JSON.parse(raw) as Prefs) : {};
  } catch {
    return {};
  }
}

function writePrefs(prefs: Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Not remembering a chart type is not worth telling anyone about.
  }
}

/**
 * The filters the page offers, and their URL names. Client and item type only:
 * they narrow most of the page. The API also takes supplier_id and staff_id,
 * but each narrowed a single chart, so the page no longer offers them (and an
 * old link carrying one is read without it, so nothing is filtered invisibly).
 */
const FILTER_URL_KEYS: Partial<Record<keyof StatsFilters, string>> = {
  client_id: 'client',
  type_id: 'type',
};

/**
 * The statistics page: what the user chose to look at, and what the server
 * said about it.
 *
 * The choices — period, grouping, filters, metrics — live in the URL, so a
 * reload restores the view and a copied link shows a colleague the same
 * thing. Chart types are a matter of taste rather than of what is being
 * looked at, so they go to localStorage instead.
 */
export class StatsStore {
  preset: Preset = '30d';
  from: IsoDate = '';
  to: IsoDate = '';
  granularity: Granularity | 'auto' = 'auto';
  filters: StatsFilters = {};
  metrics: MetricKey[] = DEFAULT_METRICS;
  balanceMetrics: MetricKey[] = DEFAULT_BALANCE_METRICS;
  chartTypes: Record<WidgetId, ChartType> = { ...DEFAULT_CHART_TYPES };
  topItemsSort: TopItemsSort = 'revenue';

  readonly dashboard = new Remote<DashboardResponse>();
  readonly series = new Remote<SeriesResponse>();
  readonly topItems = new Remote<TopItemsResponse>();
  readonly cashFlow = new Remote<CashFlowResponse>();
  readonly expenses = new Remote<ExpensesBreakdownResponse>();
  readonly purchases = new Remote<PurchasesBySupplierResponse>();
  readonly debtors = new Remote<DebtorsResponse>();
  readonly inventory = new Remote<InventoryResponse>();
  readonly filterOptions = new Remote<FilterOptionsResponse>();

  private seriesTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly auth: AuthStore;

  constructor(auth: AuthStore) {
    this.auth = auth;
    makeAutoObservable<this, 'seriesTimer' | 'auth'>(this, { seriesTimer: false, auth: false });

    const prefs = readPrefs();
    this.chartTypes = { ...DEFAULT_CHART_TYPES, ...prefs.chartTypes };
    if (prefs.metrics) this.metrics = this.sanitize(prefs.metrics, FLOW_METRICS, DEFAULT_METRICS);
    if (prefs.balanceMetrics) {
      this.balanceMetrics = this.sanitize(prefs.balanceMetrics, BALANCE_METRICS, DEFAULT_BALANCE_METRICS);
    }
    this.applyPreset('30d');
  }

  /* ── derived ────────────────────────────────────────────────────────── */

  get canSeePurchasing(): boolean {
    return this.auth.canSeePurchasing;
  }

  /**
   * Every metric list passes through here on the way out, not only on the way
   * in: a selection saved by a root user and then opened by an accountant on
   * the same machine must not plot what the accountant may not see.
   */
  get allowed(): MetricKey[] {
    return allowedMetrics(this.canSeePurchasing);
  }

  get visibleMetrics(): MetricKey[] {
    const visible = this.metrics.filter((key) => this.allowed.includes(key));
    return visible.length > 0 ? visible : ['revenue'];
  }

  get visibleBalanceMetrics(): MetricKey[] {
    const visible = this.balanceMetrics.filter((key) => this.allowed.includes(key));
    return visible.length > 0 ? visible : ['clientDebt'];
  }

  get rangeIsBackwards(): boolean {
    return this.from !== '' && this.to !== '' && this.from > this.to;
  }

  get days(): number {
    return daysInRange(this.from, this.to);
  }

  /** Daily buckets over more than a year are refused rather than drawn. */
  get dayGranularityTooLong(): boolean {
    return this.days > MAX_DAYS_BY_DAY;
  }

  get hasFilters(): boolean {
    return Object.values(this.filters).some(Boolean);
  }

  get params(): PeriodParams {
    return {
      from: this.from,
      to: this.to,
      granularity: this.granularity === 'auto' ? undefined : this.granularity,
      ...this.filters,
    };
  }

  /* ── URL ────────────────────────────────────────────────────────────── */

  /** What the address bar should say for the current view. */
  get searchParams(): Record<string, string> {
    const out: Record<string, string> = {};
    if (this.preset === 'custom') {
      out.from = this.from;
      out.to = this.to;
    } else if (this.preset !== '30d') {
      out.p = this.preset;
    }
    if (this.granularity !== 'auto') out.g = this.granularity;
    for (const [key, urlKey] of Object.entries(FILTER_URL_KEYS)) {
      const value = this.filters[key as keyof StatsFilters];
      if (value) out[urlKey] = value;
    }
    out.m = this.visibleMetrics.join(',');
    out.b = this.visibleBalanceMetrics.join(',');
    return out;
  }

  /** Restores a view from the address bar. Anything unreadable is ignored. */
  applySearch(search: URLSearchParams): void {
    const from = search.get('from');
    const to = search.get('to');
    const preset = search.get('p');
    if (from && to && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
      this.preset = 'custom';
      this.from = from;
      this.to = to;
    } else if (isPreset(preset) && preset !== 'custom') {
      this.applyPreset(preset);
    }

    const g = search.get('g');
    if (g === 'day' || g === 'week' || g === 'month') this.granularity = g;

    const filters: StatsFilters = {};
    for (const [key, urlKey] of Object.entries(FILTER_URL_KEYS)) {
      const value = search.get(urlKey);
      if (value && /^\d+$/.test(value)) filters[key as keyof StatsFilters] = value;
    }
    this.filters = filters;

    const m = search.get('m');
    if (m) this.metrics = this.sanitize(m.split(','), FLOW_METRICS, DEFAULT_METRICS);
    const b = search.get('b');
    if (b) this.balanceMetrics = this.sanitize(b.split(','), BALANCE_METRICS, DEFAULT_BALANCE_METRICS);
  }

  private sanitize(raw: string[], pool: readonly MetricKey[], fallback: MetricKey[]): MetricKey[] {
    const keys = raw.filter(isMetricKey).filter((key) => pool.includes(key));
    const unique = [...new Set(keys)].slice(0, MAX_SELECTED_METRICS);
    return unique.length > 0 ? unique : fallback;
  }

  /* ── choices ────────────────────────────────────────────────────────── */

  applyPreset(preset: Preset): void {
    this.preset = preset;
    const range = resolvePreset(preset);
    if (range) {
      this.from = range.from;
      this.to = range.to;
    }
    if (this.granularity === 'day' && this.dayGranularityTooLong) this.granularity = 'auto';
  }

  setFrom(from: IsoDate): void {
    this.preset = 'custom';
    this.from = from;
  }

  setTo(to: IsoDate): void {
    this.preset = 'custom';
    this.to = to;
  }

  setGranularity(granularity: Granularity | 'auto'): void {
    if (granularity === 'day' && this.dayGranularityTooLong) return;
    this.granularity = granularity;
  }

  setFilter(key: keyof StatsFilters, value: string): void {
    this.filters = { ...this.filters, [key]: value || undefined };
  }

  clearFilters(): void {
    this.filters = {};
  }

  /**
   * Adds or removes a metric. The last one cannot be removed — an empty chart
   * is not a choice anybody makes on purpose — and past the cap a new one is
   * refused rather than silently replacing the oldest.
   */
  toggleMetric(key: MetricKey): void {
    const balance = BALANCE_METRICS.includes(key);
    const current = balance ? this.visibleBalanceMetrics : this.visibleMetrics;
    let next: MetricKey[];
    if (current.includes(key)) {
      if (current.length === 1) return;
      next = current.filter((k) => k !== key);
    } else {
      if (current.length >= MAX_SELECTED_METRICS) return;
      next = [...current, key];
    }
    if (balance) this.balanceMetrics = next;
    else this.metrics = next;
    this.savePrefs();
    this.scheduleSeries();
  }

  setChartType(widget: WidgetId, type: ChartType): void {
    this.chartTypes = { ...this.chartTypes, [widget]: type };
    this.savePrefs();
  }

  setTopItemsSort(sort: TopItemsSort): void {
    if (sort === 'profit' && !this.canSeePurchasing) return;
    this.topItemsSort = sort;
    void this.loadTopItems();
  }

  private savePrefs(): void {
    writePrefs({
      chartTypes: this.chartTypes,
      metrics: this.metrics,
      balanceMetrics: this.balanceMetrics,
    });
  }

  /* ── loading ────────────────────────────────────────────────────────── */

  /**
   * Everything that depends on the period or the filters. Called by the page
   * whenever those change; the point-in-time widgets are loaded once, by
   * `loadStatic`, because no choice on this page moves them.
   */
  loadPeriod(): void {
    if (this.rangeIsBackwards || !this.from || !this.to) return;
    const params = this.params;

    void this.dashboard.run(() => statsService.dashboard(params), 'Не удалось загрузить сводку').then(() => {
      const bundle = this.dashboard.data;
      // The bundle's top items are by revenue; any other sort needs its own call.
      if (bundle && this.topItemsSort === 'revenue') this.topItems.set(bundle.topItems);
    });
    if (this.topItemsSort !== 'revenue') void this.loadTopItems();

    void this.loadSeries();
    void this.cashFlow.run(() => statsService.cashFlow(params), 'Не удалось загрузить движение денег');
    void this.expenses.run(() => statsService.expensesBreakdown(params), 'Не удалось загрузить расходы');
    if (this.canSeePurchasing) {
      void this.purchases.run(
        () => statsService.purchasesBySupplier(params),
        'Не удалось загрузить закупки',
      );
    }
  }

  loadStatic(): void {
    void this.debtors.run(() => statsService.debtors({ limit: 10 }), 'Не удалось загрузить должников');
    void this.inventory.run(() => statsService.inventory({ limit: 10 }), 'Не удалось загрузить склад');
    void this.filterOptions.run(() => statsService.filterOptions(), 'Не удалось загрузить фильтры');
  }

  loadSeries(): Promise<void> {
    const params = this.params;
    const metrics = [...this.visibleMetrics, ...this.visibleBalanceMetrics];
    return this.series.run(() => statsService.series({ ...params, metrics }), 'Не удалось загрузить график');
  }

  loadTopItems(): Promise<void> {
    const params = this.params;
    const sort = this.topItemsSort;
    return this.topItems.run(
      () => statsService.topItems({ ...params, sort, limit: 10 }),
      'Не удалось загрузить товары',
    );
  }

  /** Ticking three boxes in a row is one request, not three. */
  private scheduleSeries(): void {
    clearTimeout(this.seriesTimer);
    this.seriesTimer = setTimeout(() => void this.loadSeries(), 250);
  }
}
