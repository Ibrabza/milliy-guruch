/**
 * The metrics the statistics page can plot, and everything that describes one.
 *
 * One registry, read by the picker, the chart, the legend, the tooltip and the
 * table, so a metric is called the same thing and drawn in the same colour in
 * every one of them.
 *
 * **The colour belongs to the metric, not to its position.** Switching a line
 * off must never repaint the others, or a reader who learned "выручка is blue"
 * is quietly misled. The eight hues are a palette validated for colour-blind
 * separation *in this order* (worst adjacent ΔE 11.8); don't reorder them and
 * don't add a ninth.
 *
 * Four of them (orange, aqua, yellow, magenta) are below 3:1 against white.
 * That is acceptable only because every chart carries a text legend and a
 * table view; removing either breaks the bargain.
 */

export const METRIC_KEYS = [
  'revenue',
  'cashIn',
  'grossProfit',
  'netProfit',
  'expenses',
  'purchases',
  'supplierPayments',
  'clientDebt',
  'supplierDebt',
] as const;

export type MetricKey = (typeof METRIC_KEYS)[number];

export interface MetricDef {
  key: MetricKey;
  label: string;
  /** `flow` sums within a bucket; `balance` is what was owed at its end. */
  kind: 'flow' | 'balance';
  color: string;
  /**
   * Reveals what goods cost or who supplies them, and so is shown only to
   * `auth.canSeePurchasing`. Profit is on this side: a margin is cost by
   * subtraction.
   */
  purchasing: boolean;
  /** Whether a rise is good news — decides the colour of a change badge. */
  goodWhenUp: boolean;
  /** Profit is estimated from average delivery cost; it is shown with «≈». */
  estimate?: boolean;
}

export const METRICS: Record<MetricKey, MetricDef> = {
  revenue: { key: 'revenue', label: 'Выручка', kind: 'flow', color: 'var(--chart-1)', purchasing: false, goodWhenUp: true },
  cashIn: { key: 'cashIn', label: 'Поступления', kind: 'flow', color: 'var(--chart-2)', purchasing: false, goodWhenUp: true },
  grossProfit: { key: 'grossProfit', label: 'Прибыль', kind: 'flow', color: 'var(--chart-3)', purchasing: true, goodWhenUp: true, estimate: true },
  netProfit: { key: 'netProfit', label: 'Чистая прибыль', kind: 'flow', color: 'var(--chart-4)', purchasing: true, goodWhenUp: true, estimate: true },
  expenses: { key: 'expenses', label: 'Расходы', kind: 'flow', color: 'var(--chart-5)', purchasing: false, goodWhenUp: false },
  purchases: { key: 'purchases', label: 'Закупки', kind: 'flow', color: 'var(--chart-6)', purchasing: true, goodWhenUp: false },
  supplierPayments: { key: 'supplierPayments', label: 'Оплаты поставщикам', kind: 'flow', color: 'var(--chart-7)', purchasing: true, goodWhenUp: false },
  clientDebt: { key: 'clientDebt', label: 'Долг клиентов', kind: 'balance', color: 'var(--chart-8)', purchasing: false, goodWhenUp: false },
  // Violet again, on purpose: it never shares a chart with supplierPayments
  // (balances get their own), and on this page violet means "supplier side".
  supplierDebt: { key: 'supplierDebt', label: 'Наш долг поставщикам', kind: 'balance', color: 'var(--chart-7)', purchasing: true, goodWhenUp: false },
};

export const FLOW_METRICS = METRIC_KEYS.filter((key) => METRICS[key].kind === 'flow');
export const BALANCE_METRICS = METRIC_KEYS.filter((key) => METRICS[key].kind === 'balance');

export function isMetricKey(value: string): value is MetricKey {
  return (METRIC_KEYS as readonly string[]).includes(value);
}

/** The metrics this user may see, in registry order. */
export function allowedMetrics(canSeePurchasing: boolean): MetricKey[] {
  return METRIC_KEYS.filter((key) => canSeePurchasing || !METRICS[key].purchasing);
}

/** More lines than this on one plot stop being readable. */
export const MAX_SELECTED_METRICS = 5;

/**
 * Categorical colours for breakdowns (types, staff, suppliers), assigned by
 * position in the response. The same palette and order as above; past six
 * slices the rest fold into «Прочее» in grey.
 */
export const CATEGORY_COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-6)'];
export const OTHER_COLOR = 'var(--chart-other)';

/**
 * Debt aging is ordered — older is worse — so it gets an ordinal scale rather
 * than categorical hues, with "never paid" in grey because it is not a point on
 * that scale.
 */
export const AGING_COLORS: Record<string, string> = {
  '0-30': 'var(--chart-aging-1)',
  '31-60': 'var(--chart-aging-2)',
  '61-90': 'var(--chart-aging-3)',
  '90+': 'var(--chart-aging-4)',
  never: OTHER_COLOR,
};
