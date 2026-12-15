/**
 * The statistics dashboard: KPI tiles, trends and breakdowns.
 *
 * ---------------------------------------------------------------------------
 * The one rule: agree with the screens
 * ---------------------------------------------------------------------------
 *
 * Nothing here is a new definition. Every figure is the sum of documents some
 * other screen already lists, under exactly that screen's filter:
 *
 *   revenue   sales_order_lines.line_total of non-cancelled orders, by
 *             order_date                                  (listSales)
 *   cash in   every customer_payments row, by paid_on -- including the ones
 *             taken at the till with a sale. listPayments hides those only to
 *             avoid double counting against paidAtSale; a cash total has no
 *             paidAtSale to double count against.
 *   cash out  every supplier_payments row by paid_on, same reasoning, plus
 *             expenses by spent_on
 *   purchases posted, unvoided goods_receipt_lines, dated
 *             COALESCE(received_at, posted_at, created_at)  (listIncomes)
 *   balances  taken from clientBalances / supplierBalances themselves rather
 *             than re-derived, so the dashboard and the balances screen
 *             cannot disagree even if one of them changes.
 *
 * Imported sales (0021) and imported deliveries (0022) are ordinary documents
 * for every figure here: they are money that was owed and goods that were
 * bought, and the screens count them. They differ only in not having moved
 * stock, which no figure in this file reads.
 *
 * ---------------------------------------------------------------------------
 * Profit is an estimate, and says so
 * ---------------------------------------------------------------------------
 *
 * Nothing records what a sold unit cost. The estimate is the *all-time
 * weighted average delivery cost* of the product:
 *
 *     unit cost = Σ(quantity × unit_cost) / Σ quantity
 *                 over every posted, unvoided receipt line of the product
 *
 * All-time rather than "deliveries up to the sale date" because the per-date
 * version needs a running average per product per sale -- a correlated
 * subquery for every line, on every dashboard load -- and on a catalogue whose
 * prices move slowly it buys little. The cost of the choice: last month's
 * profit shifts slightly when this month's delivery comes in at a new price.
 * That is acceptable for a dashboard and would not be for a ledger; nothing
 * here is a ledger.
 *
 * A product that never had a delivery has no cost at all. Its revenue is still
 * revenue, but it is left *out* of the profit rather than counted at zero cost
 * -- which would report its whole price as margin. `costCoveragePct` says how
 * much of the revenue the profit figures actually cover, so the UI can mark
 * them as partial.
 *
 * ---------------------------------------------------------------------------
 * Money arithmetic
 * ---------------------------------------------------------------------------
 *
 * Sums, differences and percentages are computed in SQL on `numeric` and only
 * converted to a JS number at the boundary, like the rest of the service layer.
 * The exceptions are the client balance totals, which are sums of per-client
 * figures that clientBalanceOf has already rounded to whole сум -- integer
 * addition, exact in a double.
 *
 * ---------------------------------------------------------------------------
 * Filters
 * ---------------------------------------------------------------------------
 *
 * `client_id`, `supplier_id`, `type_id` and `staff_id` narrow the figures they
 * apply to and leave the rest alone; the matrix is FILTERS_BY_METRIC in
 * src/domain/stats.ts, and every response says which filters each of its
 * figures reflects (`appliedFilters`). The fragments that implement it are on
 * FilterBinder below, and an absent filter adds no SQL at all -- an unfiltered
 * request runs exactly the query it ran before filters existed.
 */

import { query } from '../db/pool.ts';
import {
  AGING_BUCKETS,
  appliedFilters,
  percentChange,
  previousPeriod,
  SERIES_META,
  type AgingBucket,
  type CashFlow,
  type CurrentFigures,
  type Dashboard,
  type Debtor,
  type Debtors,
  type ExpensesBreakdown,
  type Inventory,
  type Overview,
  type PeriodFigures,
  type PurchasesBySupplier,
  type SalesByType,
  type SalesTrend,
  type SeriesMetric,
  type StatsFilterKey,
  type StatsFilterOptions,
  type StatsFilters,
  type StatsPeriod,
  type StatsSeries,
  type TopClients,
  type TopItems,
  type TopItemSort,
} from '../domain/stats.ts';
import { toDisplayUnit, toIsoDate, toNumber } from '../domain/wholesale.ts';
import { unknownReference } from '../errors.ts';
import type { StatsQuery, StatsSeriesQuery } from '../schemas/stats.ts';
import { clientBalances, supplierBalances } from './wholesaleService.ts';

/* ── shared SQL ───────────────────────────────────────────────────────────
   Fragments every query builds on, so "what counts as a sale" is written once.
   Each assumes the period is bound as $1 (from) and $2 (to), both inclusive.
   ───────────────────────────────────────────────────────────────────────── */

/**
 * The estimated unit cost per product -- see "Profit is an estimate" above.
 *
 * Imported deliveries are included: they record a real price paid for real
 * goods, which is exactly what an average cost is made of. A receipt line's
 * quantity is CHECKed positive, so the division cannot be by zero.
 */
const PRODUCT_COST_CTE = `
  product_cost AS (
    SELECT l.product_id,
           SUM(l.quantity * l.unit_cost) / SUM(l.quantity) AS unit_cost
      FROM goods_receipt_lines l
      JOIN goods_receipts r ON r.id = l.goods_receipt_id
     WHERE r.status = 'posted' AND l.voided_at IS NULL
     GROUP BY l.product_id
  )`;

/**
 * Binds the filters a query actually uses, after the parameters it already has.
 *
 * Lazily, because Postgres refuses a bound parameter the statement never
 * mentions ("could not determine data type of parameter $5"), and most queries
 * use only one or two of the four filters. A filter the request did not name
 * produces no SQL at all, so the unfiltered dashboard keeps exactly its old
 * plans.
 *
 * Each fragment starts with AND and is meant to be appended to a WHERE that
 * already has at least one condition. Columns are passed in, never input.
 */
class FilterBinder {
  readonly values: unknown[];
  readonly filters: StatsFilters;
  private readonly refs = new Map<StatsFilterKey, string>();

  constructor(base: unknown[], filters: StatsFilters) {
    this.values = [...base];
    this.filters = filters;
  }

  private ref(key: StatsFilterKey): string {
    let ref = this.refs.get(key);
    if (ref === undefined) {
      this.values.push(this.filters[key]);
      ref = `$${this.values.length}::bigint`;
      this.refs.set(key, ref);
    }
    return ref;
  }

  private equals(key: StatsFilterKey, column: string): string {
    return this.filters[key] === undefined ? '' : ` AND ${column} = ${this.ref(key)}`;
  }

  /** Narrow to products of the requested item type. */
  private ofType(productColumn: string): string {
    return this.filters.type_id === undefined
      ? ''
      : ` AND ${productColumn} IN (SELECT fp.id FROM products fp
                                   WHERE fp.category_id = ${this.ref('type_id')})`;
  }

  /** Sale lines: aliases `o` (sales_orders) and `l` (sales_order_lines). */
  sales(): string {
    return this.equals('client_id', 'o.customer_id') + this.ofType('l.product_id');
  }

  /** Delivery lines: aliases `r` (goods_receipts) and `l` (goods_receipt_lines). */
  receipts(): string {
    return this.equals('supplier_id', 'r.supplier_id') + this.ofType('l.product_id');
  }

  customerPayments(alias: string): string {
    return this.equals('client_id', `${alias}.customer_id`);
  }

  supplierPayments(alias: string): string {
    return this.equals('supplier_id', `${alias}.supplier_id`);
  }

  expenses(alias: string): string {
    return this.equals('staff_id', `${alias}.staff_id`);
  }

  /** The set of parties a balance is computed over. */
  client(column: string): string {
    return this.equals('client_id', column);
  }

  supplier(column: string): string {
    return this.equals('supplier_id', column);
  }

  /** Items in stock: alias `p` (products). */
  stock(): string {
    return this.equals('type_id', 'p.category_id');
  }
}

/**
 * Every sale line in the period, with its estimated cost (NULL when unknown),
 * narrowed by the client and item-type filters.
 *
 * `line_total` rather than quantity × unit_price: it is the generated column
 * every other total in the system is built from, and it already applies the
 * line discount. `order_date` is a `date`, so the bounds involve no timezone.
 *
 * The cost CTE is never filtered: an item's average cost is a fact about the
 * item, whoever buys it.
 */
function saleLinesCte(b: FilterBinder): string {
  return `
  ${PRODUCT_COST_CTE},
  sale_lines AS (
    SELECT o.id AS order_id,
           o.customer_id,
           o.order_date,
           l.product_id,
           l.quantity,
           l.line_total,
           l.quantity * pc.unit_cost AS cost
      FROM sales_orders o
      JOIN sales_order_lines l ON l.sales_order_id = o.id
      LEFT JOIN product_cost pc ON pc.product_id = l.product_id
     WHERE o.status <> 'cancelled'
       AND o.order_date >= $1::date
       AND o.order_date <= $2::date${b.sales()}
  )`;
}

/**
 * The day a delivery happened, exactly as listIncomes reports it.
 *
 * Filtered as a half-open timestamp range rather than by casting to `date`:
 * the cast is not immutable, so it could never use an index, while this form
 * can use goods_receipts_effective_date_idx (0024). The date bounds are read in
 * the session timezone -- the same one the counter's `received_at = 'YYYY-MM-DD'`
 * insert was interpreted in, so a delivery entered for the 14th lands on the
 * 14th.
 */
const RECEIPT_DATE = `COALESCE(r.received_at, r.posted_at, r.created_at)`;
const RECEIPT_IN_PERIOD = `${RECEIPT_DATE} >= $1::date AND ${RECEIPT_DATE} < $2::date + 1`;

/**
 * One row per bucket from the bucket containing `from` to the one containing
 * `to`, so a chart gets a zero for a quiet day rather than a gap it would draw
 * as a straight line across. Expects the granularity as $3.
 *
 * Through `timestamp` (no zone) on purpose: date_trunc on a timestamptz would
 * truncate in the session timezone and could hand back the previous day.
 * Weeks start on Monday (ISO), which is what date_trunc('week') does.
 */
const BUCKETS_CTE = `
  buckets AS (
    SELECT g::date AS bucket
      FROM generate_series(date_trunc($3::text, $1::date::timestamp),
                           $2::date::timestamp,
                           ('1 ' || $3::text)::interval) AS g
  )`;

/** The bucket a `date` column value falls in. */
function bucketOf(column: string): string {
  return `date_trunc($3::text, ${column}::timestamp)::date`;
}

function periodOf(q: Pick<StatsQuery, 'from' | 'to' | 'granularity'>): StatsPeriod {
  return { from: q.from, to: q.to, granularity: q.granularity };
}

/** Today on the server's calendar, built the way every date in this API is. */
function today(): string {
  return toIsoDate(new Date());
}

/* ── overview ─────────────────────────────────────────────────────────── */

/**
 * Everything period-bound on the overview, in one round trip.
 *
 * Scalar subqueries rather than joins: the six sources have nothing to join
 * on, and joining them would multiply rows only to divide them out again.
 */
export async function periodFigures(
  from: string,
  to: string,
  filters: StatsFilters = {},
): Promise<PeriodFigures> {
  const b = new FilterBinder([from, to], filters);
  const { rows } = await query<{
    revenue: string;
    sales_count: string;
    average_sale: string;
    cash_in: string;
    supplier_payments: string;
    expenses: string;
    cash_out: string;
    purchases: string;
    cogs: string;
    gross_profit: string;
    gross_margin_pct: string;
    cost_coverage_pct: string;
    net_profit: string;
    active_clients: string;
  }>(
    `WITH ${saleLinesCte(b)},
     f AS (
       SELECT COALESCE(SUM(sl.line_total), 0)                               AS revenue,
              COALESCE(SUM(sl.line_total) FILTER (WHERE sl.cost IS NOT NULL), 0) AS covered,
              COALESCE(SUM(sl.cost), 0)                                     AS cogs,
              COUNT(DISTINCT sl.order_id)                                   AS sales_count,
              COUNT(DISTINCT sl.customer_id)                                AS active_clients,
              (SELECT COALESCE(SUM(p.amount), 0) FROM customer_payments p
                WHERE p.paid_on >= $1::date AND p.paid_on <= $2::date
                      ${b.customerPayments('p')})                           AS cash_in,
              (SELECT COALESCE(SUM(p.amount), 0) FROM supplier_payments p
                WHERE p.paid_on >= $1::date AND p.paid_on <= $2::date
                      ${b.supplierPayments('p')})                           AS supplier_payments,
              (SELECT COALESCE(SUM(e.amount), 0) FROM expenses e
                WHERE e.spent_on >= $1::date AND e.spent_on <= $2::date
                      ${b.expenses('e')})                                   AS expenses,
              (SELECT COALESCE(SUM(l.line_total), 0)
                 FROM goods_receipt_lines l
                 JOIN goods_receipts r ON r.id = l.goods_receipt_id
                WHERE r.status = 'posted' AND l.voided_at IS NULL
                  AND ${RECEIPT_IN_PERIOD}${b.receipts()})                  AS purchases
         FROM sale_lines sl
     )
     SELECT revenue,
            sales_count,
            COALESCE(round(revenue / NULLIF(sales_count, 0), 2), 0)        AS average_sale,
            cash_in,
            supplier_payments,
            expenses,
            supplier_payments + expenses                                   AS cash_out,
            purchases,
            round(cogs, 2)                                                 AS cogs,
            round(covered - cogs, 2)                                       AS gross_profit,
            COALESCE(round((covered - cogs) * 100 / NULLIF(covered, 0), 2), 0) AS gross_margin_pct,
            -- Nothing sold means nothing uncovered: 100, not 0, so the UI does
            -- not flag an empty period as "estimate incomplete".
            COALESCE(round(covered * 100 / NULLIF(revenue, 0), 2), 100)    AS cost_coverage_pct,
            round(covered - cogs - expenses, 2)                            AS net_profit,
            active_clients
       FROM f`,
    b.values,
  );

  const row = rows[0];
  if (row === undefined) throw new Error('Ожидалась строка результата: period figures');

  return {
    from,
    to,
    revenue: toNumber(row.revenue),
    salesCount: toNumber(row.sales_count),
    averageSale: toNumber(row.average_sale),
    cashIn: toNumber(row.cash_in),
    supplierPayments: toNumber(row.supplier_payments),
    expenses: toNumber(row.expenses),
    cashOut: toNumber(row.cash_out),
    purchases: toNumber(row.purchases),
    cogs: toNumber(row.cogs),
    grossProfit: toNumber(row.gross_profit),
    grossMarginPct: toNumber(row.gross_margin_pct),
    costCoveragePct: toNumber(row.cost_coverage_pct),
    netProfit: toNumber(row.net_profit),
    activeClients: toNumber(row.active_clients),
  };
}

/**
 * Per-product stock with the threshold and price the warehouse screen uses:
 * quantity summed over warehouses, minQty = reorder_point, price = base_price
 * (ITEM_SELECT in wholesaleService.ts). Retired products are not stock.
 */
function itemStockCte(b?: FilterBinder): string {
  return `
  item_stock AS (
    SELECT p.id,
           p.name,
           p.category_id,
           p.unit_of_measure,
           p.base_price,
           p.reorder_point,
           COALESCE(SUM(sb.quantity), 0) AS quantity
      FROM products p
      LEFT JOIN stock_balances sb ON sb.product_id = p.id
     WHERE p.deleted_at IS NULL${b?.stock() ?? ''}
     GROUP BY p.id
  )`;
}

/**
 * "Low" needs a threshold to be below. The warehouse screen flags
 * `quantity <= minQty` even at minQty 0, which marks every untracked item that
 * happens to be at zero; a KPI tile counting those would be mostly noise, so
 * here an item without a threshold is never low -- it can only be out.
 */
const IS_LOW = `(s.reorder_point > 0 AND s.quantity <= s.reorder_point)`;
const IS_OUT = `(s.quantity <= 0)`;

async function stockSummary(filters: StatsFilters = {}): Promise<{
  value: number;
  totalItems: number;
  lowStock: number;
  outOfStock: number;
}> {
  const b = new FilterBinder([], filters);
  const { rows } = await query<{
    value: string;
    total_items: string;
    low_stock: string;
    out_of_stock: string;
  }>(
    // Valued at the item's current price -- the unit cost of its latest
    // delivery, which createIncome writes to base_price. That is replacement
    // cost, and it is the `price` the warehouse screen shows beside the
    // quantity, so qty × price on that screen adds up to this.
    `WITH ${itemStockCte(b)}
     SELECT COALESCE(round(SUM(s.quantity * s.base_price), 2), 0) AS value,
            COUNT(*)                                          AS total_items,
            COUNT(*) FILTER (WHERE ${IS_LOW})                 AS low_stock,
            COUNT(*) FILTER (WHERE ${IS_OUT})                 AS out_of_stock
       FROM item_stock s`,
    b.values,
  );
  const row = rows[0];
  return {
    value: toNumber(row?.value),
    totalItems: toNumber(row?.total_items),
    lowStock: toNumber(row?.low_stock),
    outOfStock: toNumber(row?.out_of_stock),
  };
}

/**
 * Balances now. Unfiltered, these are the balances screens' own totals. With a
 * client or supplier filter they are that one party's row of the same screen --
 * taken from the same function, so the two still cannot disagree.
 */
async function currentFigures(filters: StatsFilters = {}): Promise<CurrentFigures> {
  const [clients, suppliers, stock] = await Promise.all([
    clientBalances(),
    supplierBalances(),
    stockSummary(filters),
  ]);

  const client =
    filters.client_id === undefined
      ? clients.totals
      : (clients.clients.find((c) => c.id === filters.client_id) ?? { debt: 0, prepayment: 0 });
  const supplierPayable =
    filters.supplier_id === undefined
      ? suppliers.totals.balance
      : (suppliers.suppliers.find((s) => s.id === filters.supplier_id)?.balance ?? 0);

  return {
    totalClientDebt: client.debt,
    totalClientPrepayment: client.prepayment,
    totalSupplierPayable: supplierPayable,
    stockValue: stock.value,
    lowStockCount: stock.lowStock,
  };
}

const CURRENT_KEYS = [
  'totalClientDebt',
  'totalClientPrepayment',
  'totalSupplierPayable',
  'stockValue',
  'lowStockCount',
] as const satisfies readonly (keyof CurrentFigures)[];

/** Every PeriodFigures key that is a number, i.e. everything but the dates. */
const COMPARABLE_KEYS = [
  'revenue',
  'salesCount',
  'averageSale',
  'cashIn',
  'supplierPayments',
  'expenses',
  'cashOut',
  'purchases',
  'cogs',
  'grossProfit',
  'grossMarginPct',
  'costCoveragePct',
  'netProfit',
  'activeClients',
] as const satisfies readonly (keyof PeriodFigures)[];

export async function overview(q: StatsQuery): Promise<Overview> {
  const prev = previousPeriod(q.from, q.to);
  const [current, previous, now] = await Promise.all([
    periodFigures(q.from, q.to, q.filters),
    periodFigures(prev.from, prev.to, q.filters),
    currentFigures(q.filters),
  ]);

  const change: Overview['change'] = {};
  for (const key of COMPARABLE_KEYS) {
    change[key] = percentChange(current[key], previous[key]);
  }

  return {
    period: periodOf(q),
    current,
    previous,
    change,
    now,
    appliedFilters: appliedFilters(q.filters, [...COMPARABLE_KEYS, ...CURRENT_KEYS]),
  };
}

/* ── series ───────────────────────────────────────────────────────────── */

export async function salesTrend(q: StatsQuery): Promise<SalesTrend> {
  const b = new FilterBinder([q.from, q.to, q.granularity], q.filters);
  const { rows } = await query<{
    bucket: string;
    revenue: string;
    sales_count: string;
    cash_in: string;
    gross_profit: string;
    cost_coverage_pct: string;
  }>(
    `WITH ${saleLinesCte(b)},
     ${BUCKETS_CTE},
     s AS (
       SELECT ${bucketOf('sl.order_date')}                                AS bucket,
              SUM(sl.line_total)                                          AS revenue,
              COUNT(DISTINCT sl.order_id)                                 AS sales_count,
              SUM(sl.line_total - sl.cost) FILTER (WHERE sl.cost IS NOT NULL) AS gross_profit
         FROM sale_lines sl
        GROUP BY 1
     ),
     p AS (
       SELECT ${bucketOf('cp.paid_on')} AS bucket, SUM(cp.amount) AS cash_in
         FROM customer_payments cp
        WHERE cp.paid_on >= $1::date AND cp.paid_on <= $2::date${b.customerPayments('cp')}
        GROUP BY 1
     ),
     coverage AS (
       SELECT COALESCE(round(SUM(line_total) FILTER (WHERE cost IS NOT NULL) * 100
                             / NULLIF(SUM(line_total), 0), 2), 100) AS pct
         FROM sale_lines
     )
     SELECT to_char(b.bucket, 'YYYY-MM-DD')        AS bucket,
            COALESCE(s.revenue, 0)                 AS revenue,
            COALESCE(s.sales_count, 0)             AS sales_count,
            COALESCE(p.cash_in, 0)                 AS cash_in,
            COALESCE(round(s.gross_profit, 2), 0)  AS gross_profit,
            coverage.pct                           AS cost_coverage_pct
       FROM buckets b
       CROSS JOIN coverage
       LEFT JOIN s ON s.bucket = b.bucket
       LEFT JOIN p ON p.bucket = b.bucket
      ORDER BY b.bucket`,
    b.values,
  );

  return {
    period: periodOf(q),
    appliedFilters: appliedFilters(q.filters, [
      'revenue',
      'salesCount',
      'cashIn',
      'grossProfit',
      'costCoveragePct',
    ]),
    costCoveragePct: toNumber(rows[0]?.cost_coverage_pct ?? 100),
    series: rows.map((row) => ({
      bucket: row.bucket,
      revenue: toNumber(row.revenue),
      salesCount: toNumber(row.sales_count),
      cashIn: toNumber(row.cash_in),
      grossProfit: toNumber(row.gross_profit),
    })),
  };
}

export async function cashFlow(q: StatsQuery): Promise<CashFlow> {
  const b = new FilterBinder([q.from, q.to, q.granularity], q.filters);
  const { rows } = await query<{
    bucket: string;
    cash_in: string;
    supplier_payments: string;
    expenses: string;
    net: string;
    total_cash_in: string;
    total_supplier_payments: string;
    total_expenses: string;
    total_net: string;
  }>(
    `WITH ${BUCKETS_CTE},
     cin AS (
       SELECT ${bucketOf('p.paid_on')} AS bucket, SUM(p.amount) AS amount
         FROM customer_payments p
        WHERE p.paid_on >= $1::date AND p.paid_on <= $2::date${b.customerPayments('p')}
        GROUP BY 1
     ),
     sp AS (
       SELECT ${bucketOf('p.paid_on')} AS bucket, SUM(p.amount) AS amount
         FROM supplier_payments p
        WHERE p.paid_on >= $1::date AND p.paid_on <= $2::date${b.supplierPayments('p')}
        GROUP BY 1
     ),
     ex AS (
       SELECT ${bucketOf('e.spent_on')} AS bucket, SUM(e.amount) AS amount
         FROM expenses e
        WHERE e.spent_on >= $1::date AND e.spent_on <= $2::date${b.expenses('e')}
        GROUP BY 1
     ),
     merged AS (
       SELECT b.bucket,
              COALESCE(cin.amount, 0) AS cash_in,
              COALESCE(sp.amount, 0)  AS supplier_payments,
              COALESCE(ex.amount, 0)  AS expenses
         FROM buckets b
         LEFT JOIN cin ON cin.bucket = b.bucket
         LEFT JOIN sp  ON sp.bucket  = b.bucket
         LEFT JOIN ex  ON ex.bucket  = b.bucket
     )
     SELECT to_char(bucket, 'YYYY-MM-DD')                 AS bucket,
            cash_in,
            supplier_payments,
            expenses,
            cash_in - supplier_payments - expenses        AS net,
            SUM(cash_in) OVER ()                          AS total_cash_in,
            SUM(supplier_payments) OVER ()                AS total_supplier_payments,
            SUM(expenses) OVER ()                         AS total_expenses,
            SUM(cash_in - supplier_payments - expenses) OVER () AS total_net
       FROM merged
      ORDER BY bucket`,
    b.values,
  );

  const head = rows[0];
  return {
    period: periodOf(q),
    appliedFilters: appliedFilters(q.filters, ['cashIn', 'supplierPayments', 'expenses', 'net']),
    totals: {
      cashIn: toNumber(head?.total_cash_in),
      supplierPayments: toNumber(head?.total_supplier_payments),
      expenses: toNumber(head?.total_expenses),
      net: toNumber(head?.total_net),
    },
    series: rows.map((row) => ({
      bucket: row.bucket,
      cashIn: toNumber(row.cash_in),
      supplierPayments: toNumber(row.supplier_payments),
      expenses: toNumber(row.expenses),
      net: toNumber(row.net),
    })),
  };
}

/* ── breakdowns ───────────────────────────────────────────────────────── */

/**
 * Revenue per item type.
 *
 * `products.category_id` is NOT NULL today, so the "Без типа" slice cannot
 * currently occur. The LEFT JOIN keeps it honest if that ever changes: revenue
 * from an uncategorised product would otherwise vanish from the pie and the
 * slices would stop adding up to the revenue tile.
 */
export async function salesByType(q: StatsQuery): Promise<SalesByType> {
  const b = new FilterBinder([q.from, q.to], q.filters);
  const { rows } = await query<{
    id: string | null;
    name: string;
    revenue: string;
    share_pct: string;
    total: string;
  }>(
    `WITH ${saleLinesCte(b)}
     SELECT c.id,
            COALESCE(c.name, 'Без типа')                                 AS name,
            SUM(sl.line_total)                                           AS revenue,
            round(SUM(sl.line_total) * 100
                  / NULLIF(SUM(SUM(sl.line_total)) OVER (), 0), 2)       AS share_pct,
            SUM(SUM(sl.line_total)) OVER ()                              AS total
       FROM sale_lines sl
       JOIN products p ON p.id = sl.product_id
       LEFT JOIN product_categories c ON c.id = p.category_id
      GROUP BY c.id, c.name
      ORDER BY revenue DESC, lower(COALESCE(c.name, 'Без типа'))`,
    b.values,
  );

  return {
    period: periodOf(q),
    appliedFilters: appliedFilters(q.filters, ['revenue']),
    total: toNumber(rows[0]?.total),
    types: rows.map((row) => ({
      id: row.id,
      name: row.name,
      revenue: toNumber(row.revenue),
      sharePct: toNumber(row.share_pct),
    })),
  };
}

/**
 * ORDER BY cannot be parameterised, so the sort key is mapped through a closed
 * table; the zod enum has already refused anything not in it.
 *
 * NULLS LAST on profit: an item with unknown cost is not "the least
 * profitable", it is unranked, and leading with it would be a lie.
 */
const TOP_ITEM_ORDER: Record<TopItemSort, string> = {
  revenue: 'revenue DESC',
  qty: 'qty DESC',
  profit: 'profit DESC NULLS LAST',
};

/**
 * Note that `qty` mixes units -- 40 кг and 40 шт rank equally. It is offered
 * because "what moves most" is a real question within one unit, and the unit
 * is in every row for the UI to show.
 */
export async function topItems(q: StatsQuery): Promise<TopItems> {
  const b = new FilterBinder([q.from, q.to, q.limit], q.filters);
  const { rows } = await query<{
    id: string;
    name: string;
    unit_of_measure: string;
    qty: string;
    revenue: string;
    profit: string | null;
  }>(
    // Cost is per product, so within one product it is either known for every
    // line or for none; bool_and just states that rather than relying on it.
    `WITH ${saleLinesCte(b)}
     SELECT p.id,
            p.name,
            p.unit_of_measure,
            SUM(sl.quantity)   AS qty,
            SUM(sl.line_total) AS revenue,
            CASE WHEN bool_and(sl.cost IS NOT NULL)
                 THEN round(SUM(sl.line_total - sl.cost), 2)
            END                AS profit
       FROM sale_lines sl
       JOIN products p ON p.id = sl.product_id
      GROUP BY p.id
      ORDER BY ${TOP_ITEM_ORDER[q.sort]}, revenue DESC, p.id
      LIMIT $3`,
    b.values,
  );

  return {
    period: periodOf(q),
    appliedFilters: appliedFilters(q.filters, ['revenue', 'qty', 'profit']),
    sort: q.sort,
    items: rows.map((row) => ({
      id: row.id,
      name: row.name,
      unit: toDisplayUnit(row.unit_of_measure),
      qty: toNumber(row.qty),
      revenue: toNumber(row.revenue),
      profit: row.profit === null ? null : toNumber(row.profit),
    })),
  };
}

/**
 * Best clients by revenue in the period, each with their *current* balance.
 *
 * A retired client still appears if they bought in the period -- the revenue
 * happened -- but has no balance on the balances screen, so shows 0 here too.
 */
export async function topClients(q: StatsQuery): Promise<TopClients> {
  const b = new FilterBinder([q.from, q.to, q.limit], q.filters);
  const [{ rows }, balances] = await Promise.all([
    query<{ id: string; name: string; revenue: string; sales_count: string }>(
      `WITH ${saleLinesCte(b)}
       SELECT c.id,
              c.name,
              SUM(sl.line_total)          AS revenue,
              COUNT(DISTINCT sl.order_id) AS sales_count
         FROM sale_lines sl
         JOIN customers c ON c.id = sl.customer_id
        GROUP BY c.id
        ORDER BY revenue DESC, lower(c.name), c.id
        LIMIT $3`,
      b.values,
    ),
    clientBalances(),
  ]);

  const byId = new Map(balances.clients.map((c) => [c.id, c]));

  return {
    period: periodOf(q),
    // debt/prepayment are each client's own, current balance: a type filter
    // narrows the ranking, not what the client owes.
    appliedFilters: appliedFilters(q.filters, ['revenue', 'salesCount', 'debt', 'prepayment']),
    clients: rows.map((row) => ({
      id: row.id,
      name: row.name,
      revenue: toNumber(row.revenue),
      salesCount: toNumber(row.sales_count),
      debt: byId.get(row.id)?.debt ?? 0,
      prepayment: byId.get(row.id)?.prepayment ?? 0,
    })),
  };
}

const AGING_LABELS: Record<AgingBucket, string> = {
  '0-30': '0–30 дней',
  '31-60': '31–60 дней',
  '61-90': '61–90 дней',
  '90+': 'Более 90 дней',
  never: 'Не платил',
};

function agingBucketOf(days: number | null): AgingBucket {
  if (days === null) return 'never';
  // A payment dated in the future (back-dating works both ways) is as recent
  // as a payment can be.
  if (days <= 30) return '0-30';
  if (days <= 60) return '31-60';
  if (days <= 90) return '61-90';
  return '90+';
}

/**
 * Who owes money now, and how long since they last paid.
 *
 * The debt itself comes from clientBalances, so it includes the opening
 * balances and equals the balances screen to the сум. Only the two dates are
 * queried here.
 *
 * "Never paid" means no payment recorded *in this system*. A client imported
 * with an `opening_paid` did pay at some point, but the old books did not say
 * when, and inventing a date would put them in a bucket they may not belong in.
 */
export async function debtors(limit: number): Promise<Debtors> {
  const asOf = today();

  const [balances, { rows }] = await Promise.all([
    clientBalances(),
    query<{
      id: string;
      last_sale: string | null;
      last_payment: string | null;
      days_since_payment: number | null;
    }>(
      `SELECT c.id,
              to_char(s.last_date, 'YYYY-MM-DD') AS last_sale,
              to_char(p.last_date, 'YYYY-MM-DD') AS last_payment,
              ($1::date - p.last_date)            AS days_since_payment
         FROM customers c
         LEFT JOIN (SELECT customer_id, MAX(order_date) AS last_date
                      FROM sales_orders
                     WHERE status <> 'cancelled'
                     GROUP BY customer_id) s ON s.customer_id = c.id
         LEFT JOIN (SELECT customer_id, MAX(paid_on) AS last_date
                      FROM customer_payments
                     GROUP BY customer_id) p ON p.customer_id = c.id
        WHERE c.deleted_at IS NULL`,
      [asOf],
    ),
  ]);

  const dates = new Map(rows.map((row) => [row.id, row]));

  const all: Debtor[] = balances.clients
    .filter((c) => c.debt > 0)
    .map((c) => {
      const d = dates.get(c.id);
      return {
        id: c.id,
        name: c.name,
        phone: c.phone,
        debt: c.debt,
        lastSaleDate: d?.last_sale ?? null,
        lastPaymentDate: d?.last_payment ?? null,
        daysSincePayment: d?.days_since_payment ?? null,
      };
    })
    .sort((a, b) => b.debt - a.debt || a.name.localeCompare(b.name, 'ru'));

  const aging = AGING_BUCKETS.map((bucket) => ({
    bucket,
    label: AGING_LABELS[bucket],
    count: 0,
    amount: 0,
  }));
  const slot = new Map(aging.map((a) => [a.bucket, a]));
  for (const debtor of all) {
    const target = slot.get(agingBucketOf(debtor.daysSincePayment));
    if (target === undefined) continue;
    target.count += 1;
    target.amount += debtor.debt;
  }

  return {
    asOf,
    totalDebt: balances.totals.debt,
    debtorCount: all.length,
    debtors: all.slice(0, limit),
    aging,
  };
}

/**
 * What was bought from whom in the period, and what we owe each of them now.
 *
 * `line_total` rather than quantity × unit_cost: it is the same column
 * supplierBalances charges, so a supplier's slice and their payable are
 * computed from the same numbers. (It is quantity × unit_cost rounded to the
 * tiyin.)
 *
 * Suppliers with nothing delivered in the period but a balance outstanding are
 * listed after the rest with zero purchases, so the payable column still adds
 * up to the total on the suppliers screen.
 */
export async function purchasesBySupplier(q: StatsQuery): Promise<PurchasesBySupplier> {
  const b = new FilterBinder([q.from, q.to], q.filters);
  const [{ rows }, balances] = await Promise.all([
    query<{ id: string; name: string; purchases: string; share_pct: string; total: string }>(
      `SELECT s.id,
              s.name,
              SUM(l.line_total) AS purchases,
              round(SUM(l.line_total) * 100
                    / NULLIF(SUM(SUM(l.line_total)) OVER (), 0), 2) AS share_pct,
              SUM(SUM(l.line_total)) OVER ()                         AS total
         FROM goods_receipt_lines l
         JOIN goods_receipts r ON r.id = l.goods_receipt_id
         JOIN suppliers s      ON s.id = r.supplier_id
        WHERE r.status = 'posted'
          AND l.voided_at IS NULL
          AND ${RECEIPT_IN_PERIOD}${b.receipts()}
        GROUP BY s.id
        ORDER BY purchases DESC, lower(s.name), s.id`,
      b.values,
    ),
    supplierBalances(),
  ]);

  // A supplier filter narrows the payable side to the same one supplier; a type
  // filter does not touch it -- what is owed is not split by item type.
  const owed =
    q.filters.supplier_id === undefined
      ? balances.suppliers
      : balances.suppliers.filter((s) => s.id === q.filters.supplier_id);
  const payable = new Map(owed.map((s) => [s.id, s.balance]));
  const listed = new Set(rows.map((row) => row.id));

  const withPurchases = rows.map((row) => ({
    id: row.id,
    name: row.name,
    purchases: toNumber(row.purchases),
    sharePct: toNumber(row.share_pct),
    payable: payable.get(row.id) ?? 0,
  }));

  const owedOnly = owed
    .filter((s) => !listed.has(s.id) && s.balance !== 0)
    .sort((a, b) => b.balance - a.balance)
    .map((s) => ({ id: s.id, name: s.name, purchases: 0, sharePct: 0, payable: s.balance }));

  return {
    period: periodOf(q),
    appliedFilters: appliedFilters(q.filters, ['purchases', 'payable']),
    total: toNumber(rows[0]?.total),
    totalPayable:
      q.filters.supplier_id === undefined
        ? balances.totals.balance
        : owed.reduce((sum, s) => sum + s.balance, 0),
    suppliers: [...withPurchases, ...owedOnly],
  };
}

/**
 * Expenses per member of staff, and over time.
 *
 * Retired staff are included: their spending in the period is still company
 * spending, and the expense list shows it too.
 */
export async function expensesBreakdown(q: StatsQuery): Promise<ExpensesBreakdown> {
  const staffBinder = new FilterBinder([q.from, q.to], q.filters);
  const seriesBinder = new FilterBinder([q.from, q.to, q.granularity], q.filters);
  const [byStaff, series] = await Promise.all([
    query<{
      id: string;
      name: string;
      amount: string;
      count: string;
      share_pct: string;
      total: string;
    }>(
      `SELECT s.id,
              s.full_name AS name,
              SUM(e.amount) AS amount,
              COUNT(*)      AS count,
              round(SUM(e.amount) * 100 / NULLIF(SUM(SUM(e.amount)) OVER (), 0), 2) AS share_pct,
              SUM(SUM(e.amount)) OVER () AS total
         FROM expenses e
         JOIN staff s ON s.id = e.staff_id
        WHERE e.spent_on >= $1::date AND e.spent_on <= $2::date${staffBinder.expenses('e')}
        GROUP BY s.id
        ORDER BY amount DESC, lower(s.full_name), s.id`,
      staffBinder.values,
    ),
    query<{ bucket: string; amount: string }>(
      `WITH ${BUCKETS_CTE},
       ex AS (
         SELECT ${bucketOf('e.spent_on')} AS bucket, SUM(e.amount) AS amount
           FROM expenses e
          WHERE e.spent_on >= $1::date AND e.spent_on <= $2::date${seriesBinder.expenses('e')}
          GROUP BY 1
       )
       SELECT to_char(b.bucket, 'YYYY-MM-DD') AS bucket, COALESCE(ex.amount, 0) AS amount
         FROM buckets b
         LEFT JOIN ex ON ex.bucket = b.bucket
        ORDER BY b.bucket`,
      seriesBinder.values,
    ),
  ]);

  return {
    period: periodOf(q),
    appliedFilters: appliedFilters(q.filters, ['expenses']),
    total: toNumber(byStaff.rows[0]?.total),
    byStaff: byStaff.rows.map((row) => ({
      id: row.id,
      name: row.name,
      amount: toNumber(row.amount),
      count: toNumber(row.count),
      sharePct: toNumber(row.share_pct),
    })),
    series: series.rows.map((row) => ({ bucket: row.bucket, amount: toNumber(row.amount) })),
  };
}

/**
 * Stock now: value by item type, the three counts, and what needs reordering.
 *
 * Not period-bound -- stock_balances is a current rollup, and reconstructing
 * past stock from the ledger is a different (and much more expensive) question
 * than anything a dashboard tile asks.
 */
export async function inventory(limit: number): Promise<Inventory> {
  const [summary, byType, low] = await Promise.all([
    stockSummary(),
    query<{ id: string | null; name: string; value: string; item_count: string; share_pct: string }>(
      `WITH ${itemStockCte()}
       SELECT c.id,
              COALESCE(c.name, 'Без типа')                     AS name,
              round(SUM(s.quantity * s.base_price), 2)         AS value,
              COUNT(*)                                          AS item_count,
              round(SUM(s.quantity * s.base_price) * 100
                    / NULLIF(SUM(SUM(s.quantity * s.base_price)) OVER (), 0), 2) AS share_pct
         FROM item_stock s
         LEFT JOIN product_categories c ON c.id = s.category_id
        GROUP BY c.id, c.name
        ORDER BY value DESC, lower(COALESCE(c.name, 'Без типа'))`,
    ),
    // Most urgent first: furthest below its own threshold, as a fraction, so a
    // 2-of-100 item outranks a 9-of-10 one whatever their units.
    query<{
      id: string;
      name: string;
      unit_of_measure: string;
      quantity: string;
      reorder_point: string;
    }>(
      `WITH ${itemStockCte()}
       SELECT s.id, s.name, s.unit_of_measure, s.quantity, s.reorder_point
         FROM item_stock s
        WHERE ${IS_LOW}
        ORDER BY s.quantity / s.reorder_point, lower(s.name), s.id
        LIMIT $1`,
      [limit],
    ),
  ]);

  return {
    totalValue: summary.value,
    counts: {
      totalItems: summary.totalItems,
      lowStock: summary.lowStock,
      outOfStock: summary.outOfStock,
    },
    byType: byType.rows.map((row) => ({
      id: row.id,
      name: row.name,
      value: toNumber(row.value),
      itemCount: toNumber(row.item_count),
      sharePct: toNumber(row.share_pct),
    })),
    lowStock: low.rows.map((row) => ({
      id: row.id,
      name: row.name,
      unit: toDisplayUnit(row.unit_of_measure),
      quantity: toNumber(row.quantity),
      minQty: toNumber(row.reorder_point),
    })),
  };
}

/**
 * The dashboard's first screen in one request.
 *
 * The same functions the individual endpoints call, run concurrently, so the
 * combined response cannot disagree with its parts. Together they issue about
 * ten short queries; past the pool's size the rest simply queue, and none of
 * them holds a connection while waiting on another.
 */
export async function dashboard(q: StatsQuery): Promise<Dashboard> {
  const [overviewResult, trend, byType, items, clients] = await Promise.all([
    overview(q),
    salesTrend(q),
    salesByType(q),
    topItems({ ...q, sort: 'revenue' }),
    topClients(q),
  ]);
  return {
    overview: overviewResult,
    salesTrend: trend,
    salesByType: byType,
    topItems: items,
    topClients: clients,
    // The parts each carry their own; this is the overview's, which covers
    // every tile on the first screen.
    appliedFilters: overviewResult.appliedFilters,
  };
}

/* ── the selectable series ────────────────────────────────────────────────
   GET /api/stats/series: every requested metric on one set of buckets, so the
   UI can toggle lines and switch line/bar without a request per change.
   ───────────────────────────────────────────────────────────────────────── */

const FLOW_METRICS = [
  'revenue',
  'grossProfit',
  'netProfit',
  'cashIn',
  'cashOut',
  'purchases',
  'supplierPayments',
  'expenses',
] as const satisfies readonly SeriesMetric[];

/**
 * The flow metrics: per-bucket sums, by the same rules and the same filters as
 * the overview, so summing a series over its buckets gives the period's tile.
 *
 * grossProfit per bucket is balance_value to the tiyin like salesTrend's; netProfit
 * is that minus the bucket's expenses. One query for all eight: the sources
 * share nothing, but the buckets are the join key and one round trip is enough.
 */
async function flowSeries(q: StatsSeriesQuery): Promise<{
  buckets: string[];
  values: Record<(typeof FLOW_METRICS)[number], number[]>;
  costCoveragePct: number;
}> {
  const b = new FilterBinder([q.from, q.to, q.granularity], q.filters);
  const { rows } = await query<{
    bucket: string;
    revenue: string;
    gross_profit: string;
    cash_in: string;
    supplier_payments: string;
    expenses: string;
    purchases: string;
    cost_coverage_pct: string;
  }>(
    `WITH ${saleLinesCte(b)},
     ${BUCKETS_CTE},
     s AS (
       SELECT ${bucketOf('sl.order_date')} AS bucket,
              SUM(sl.line_total) AS revenue,
              SUM(sl.line_total - sl.cost) FILTER (WHERE sl.cost IS NOT NULL) AS gross_profit
         FROM sale_lines sl
        GROUP BY 1
     ),
     cin AS (
       SELECT ${bucketOf('p.paid_on')} AS bucket, SUM(p.amount) AS amount
         FROM customer_payments p
        WHERE p.paid_on >= $1::date AND p.paid_on <= $2::date${b.customerPayments('p')}
        GROUP BY 1
     ),
     sp AS (
       SELECT ${bucketOf('p.paid_on')} AS bucket, SUM(p.amount) AS amount
         FROM supplier_payments p
        WHERE p.paid_on >= $1::date AND p.paid_on <= $2::date${b.supplierPayments('p')}
        GROUP BY 1
     ),
     ex AS (
       SELECT ${bucketOf('e.spent_on')} AS bucket, SUM(e.amount) AS amount
         FROM expenses e
        WHERE e.spent_on >= $1::date AND e.spent_on <= $2::date${b.expenses('e')}
        GROUP BY 1
     ),
     -- A delivery is bucketed by the calendar day listIncomes shows for it:
     -- the effective timestamp read as a date in the session timezone.
     pu AS (
       SELECT ${bucketOf(`(${RECEIPT_DATE})::date`)} AS bucket, SUM(l.line_total) AS amount
         FROM goods_receipt_lines l
         JOIN goods_receipts r ON r.id = l.goods_receipt_id
        WHERE r.status = 'posted' AND l.voided_at IS NULL
          AND ${RECEIPT_IN_PERIOD}${b.receipts()}
        GROUP BY 1
     ),
     coverage AS (
       SELECT COALESCE(round(SUM(line_total) FILTER (WHERE cost IS NOT NULL) * 100
                             / NULLIF(SUM(line_total), 0), 2), 100) AS pct
         FROM sale_lines
     )
     SELECT to_char(b.bucket, 'YYYY-MM-DD')       AS bucket,
            COALESCE(s.revenue, 0)                AS revenue,
            COALESCE(round(s.gross_profit, 2), 0) AS gross_profit,
            COALESCE(cin.amount, 0)               AS cash_in,
            COALESCE(sp.amount, 0)                AS supplier_payments,
            COALESCE(ex.amount, 0)                AS expenses,
            COALESCE(pu.amount, 0)                AS purchases,
            coverage.pct                          AS cost_coverage_pct
       FROM buckets b
       CROSS JOIN coverage
       LEFT JOIN s   ON s.bucket   = b.bucket
       LEFT JOIN cin ON cin.bucket = b.bucket
       LEFT JOIN sp  ON sp.bucket  = b.bucket
       LEFT JOIN ex  ON ex.bucket  = b.bucket
       LEFT JOIN pu  ON pu.bucket  = b.bucket
      ORDER BY b.bucket`,
    b.values,
  );

  // netProfit and cashOut combine two figures that are already balance_value to the
  // tiyin; the double's error in adding them is removed by rounding again.
  const values = {
    revenue: rows.map((r) => toNumber(r.revenue)),
    grossProfit: rows.map((r) => toNumber(r.gross_profit)),
    netProfit: rows.map((r) => roundTiyin(toNumber(r.gross_profit) - toNumber(r.expenses))),
    cashIn: rows.map((r) => toNumber(r.cash_in)),
    cashOut: rows.map((r) => roundTiyin(toNumber(r.supplier_payments) + toNumber(r.expenses))),
    purchases: rows.map((r) => toNumber(r.purchases)),
    supplierPayments: rows.map((r) => toNumber(r.supplier_payments)),
    expenses: rows.map((r) => toNumber(r.expenses)),
  };

  return {
    buckets: rows.map((r) => r.bucket),
    values,
    costCoveragePct: toNumber(rows[0]?.cost_coverage_pct ?? 100),
  };
}

/**
 * Two numerics of at most two decimals, added or subtracted in a double, are
 * off by at most a few ulps; rounding to the tiyin removes exactly that.
 */
function roundTiyin(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Per party, per bucket: what was outstanding at the end of the bucket.
 *
 * The opening figure, plus everything dated before the first bucket, plus a
 * running sum of each bucket's movements -- a window over a parties × buckets
 * grid rather than a correlated sum per cell, so it stays one pass over the
 * documents however many buckets there are. At this business's size the grid
 * is a few thousand rows for a month by day.
 *
 * Documents dated after `to` are left out, so the last bucket ends on `to` even
 * when the bucket itself (a week, a month) runs past it. With `to` = today, the
 * last point is the balance the balances screens show now -- unless something
 * has been dated into the future, which those screens count and this does not.
 *
 * `parties` and `events` are SQL text producing (id, opening) and
 * (id, d date, delta). Each row of the result carries both sums across
 * parties: of the positive balances only, and of all of them. `roundToSum`
 * rounds each party's balance to the whole сум first, as clientBalanceOf does.
 */
function balanceSeriesSql(parties: string, events: string, roundToSum: boolean): string {
  const balance = roundToSum ? 'round(net)' : 'net';
  return `
    WITH ${BUCKETS_CTE},
    parties AS (${parties}),
    events AS (${events}),
    first_bucket AS (SELECT MIN(bucket) AS d FROM buckets),
    base AS (
      SELECT e.id, SUM(e.delta) AS amount
        FROM events e, first_bucket f
       WHERE e.d < f.d
       GROUP BY e.id
    ),
    moves AS (
      SELECT e.id, ${bucketOf('e.d')} AS bucket, SUM(e.delta) AS amount
        FROM events e, first_bucket f
       WHERE e.d >= f.d AND e.d <= $2::date
       GROUP BY 1, 2
    ),
    grid AS (
      SELECT b.bucket,
             p.id,
             p.opening + COALESCE(base.amount, 0)
               + SUM(COALESCE(m.amount, 0)) OVER (PARTITION BY p.id ORDER BY b.bucket) AS net
        FROM buckets b
        CROSS JOIN parties p
        LEFT JOIN base    ON base.id = p.id
        LEFT JOIN moves m ON m.id = p.id AND m.bucket = b.bucket
    )
    SELECT to_char(b.bucket, 'YYYY-MM-DD') AS bucket,
           COALESCE(SUM(GREATEST(g.balance_value, 0)), 0) AS positive,
           COALESCE(SUM(g.balance_value), 0)              AS net
      FROM buckets b
      LEFT JOIN (SELECT bucket, ${balance} AS balance_value FROM grid) g ON g.bucket = b.bucket
     GROUP BY b.bucket
     ORDER BY b.bucket`;
}

/**
 * Client debt at the end of each bucket, by the rule the balances screen uses
 * (clientBalances / clientBalanceOf): per client, net balance_value to the сум, and
 * only a positive net is debt. One client's prepayment is never netted against
 * another's debt -- summing GREATEST(net, 0) per client, not GREATEST(Σnet, 0).
 * Retired clients are left out, as they are on that screen.
 */
async function clientDebtSeries(q: StatsSeriesQuery): Promise<number[]> {
  const b = new FilterBinder([q.from, q.to, q.granularity], q.filters);
  const sql = balanceSeriesSql(
    `SELECT c.id, c.opening_trade_total - c.opening_paid AS opening
       FROM customers c
      WHERE c.deleted_at IS NULL${b.client('c.id')}`,
    `SELECT o.customer_id AS id, o.order_date AS d, l.line_total AS delta
       FROM sales_orders o
       JOIN sales_order_lines l ON l.sales_order_id = o.id
      WHERE o.status <> 'cancelled' AND o.order_date <= $2::date
     UNION ALL
     SELECT p.customer_id, p.paid_on, -p.amount
       FROM customer_payments p
      WHERE p.paid_on <= $2::date`,
    true,
  );

  const { rows } = await query<{ bucket: string; positive: string }>(sql, b.values);
  return rows.map((row) => toNumber(row.positive));
}

/**
 * What the business owes suppliers at the end of each bucket, two ways.
 *
 * `supplierDebt` follows the client rule: per supplier, only a positive balance
 * counts, so an overpaid supplier does not hide what is owed to another.
 * `supplierNetPayable` is the plain sum, which is what the suppliers screen
 * totals (supplierBalances().totals.balance) -- the two differ exactly when some
 * supplier has been overpaid. Not balance_value: supplierBalances does not round
 * either. Retired suppliers are left out, as they are on that screen.
 */
async function supplierBalanceSeries(
  q: StatsSeriesQuery,
): Promise<{ debt: number[]; net: number[] }> {
  const b = new FilterBinder([q.from, q.to, q.granularity], q.filters);
  const sql = balanceSeriesSql(
    `SELECT s.id, s.opening_trade_total - s.opening_paid AS opening
       FROM suppliers s
      WHERE s.deleted_at IS NULL${b.supplier('s.id')}`,
    `SELECT r.supplier_id AS id, (${RECEIPT_DATE})::date AS d, l.line_total AS delta
       FROM goods_receipt_lines l
       JOIN goods_receipts r ON r.id = l.goods_receipt_id
      WHERE r.status = 'posted' AND l.voided_at IS NULL
        AND ${RECEIPT_DATE} < $2::date + 1
     UNION ALL
     SELECT p.supplier_id, p.paid_on, -p.amount
       FROM supplier_payments p
      WHERE p.paid_on <= $2::date`,
    false,
  );

  const { rows } = await query<{ bucket: string; positive: string; net: string }>(sql, b.values);
  return {
    debt: rows.map((row) => toNumber(row.positive)),
    net: rows.map((row) => toNumber(row.net)),
  };
}

export async function series(q: StatsSeriesQuery): Promise<StatsSeries> {
  const wanted = new Set<SeriesMetric>(q.metrics);
  const needsSupplier = wanted.has('supplierDebt') || wanted.has('supplierNetPayable');

  // The flow query also yields the bucket list and the cost coverage, so it
  // runs even when only balances were asked for. The balance queries run only
  // when asked: they are the expensive ones.
  const [flows, clientDebt, suppliers] = await Promise.all([
    flowSeries(q),
    wanted.has('clientDebt') ? clientDebtSeries(q) : Promise.resolve(null),
    needsSupplier ? supplierBalanceSeries(q) : Promise.resolve(null),
  ]);

  const all: Partial<Record<SeriesMetric, number[]>> = { ...flows.values };
  if (clientDebt !== null) all.clientDebt = clientDebt;
  if (suppliers !== null) {
    all.supplierDebt = suppliers.debt;
    all.supplierNetPayable = suppliers.net;
  }

  const result: StatsSeries = {
    period: periodOf(q),
    buckets: flows.buckets,
    series: {},
    meta: {},
    costCoveragePct: flows.costCoveragePct,
    appliedFilters: appliedFilters(q.filters, q.metrics),
  };
  for (const metric of q.metrics) {
    result.series[metric] = all[metric] ?? [];
    result.meta[metric] = SERIES_META[metric];
  }
  return result;
}

/* ── filter options and checks ──────────────────────────────────────────── */

/**
 * The four dropdowns, current records only -- the same lists the counter's
 * pickers show. A retired client can still be passed as `client_id` (their
 * history is real and checkFilters accepts them); they are just not offered.
 */
export async function filterOptions(): Promise<StatsFilterOptions> {
  const list = async (sql: string) => (await query<{ id: string; name: string }>(sql)).rows;
  const [clients, suppliers, itemTypes, staff] = await Promise.all([
    list(`SELECT id, name FROM customers WHERE deleted_at IS NULL ORDER BY lower(name), id`),
    list(`SELECT id, name FROM suppliers WHERE deleted_at IS NULL ORDER BY lower(name), id`),
    // No deleted_at on types: a type is either there or hard deleted.
    list(`SELECT id, name FROM product_categories ORDER BY lower(name), id`),
    list(
      `SELECT id, full_name AS name FROM staff
        WHERE deleted_at IS NULL ORDER BY lower(full_name), id`,
    ),
  ]);
  return { clients, suppliers, itemTypes, staff };
}

const FILTER_TABLES: Record<StatsFilterKey, { table: string; message: string }> = {
  client_id: { table: 'customers', message: 'Клиент не найден' },
  supplier_id: { table: 'suppliers', message: 'Поставщик не найден' },
  type_id: { table: 'product_categories', message: 'Тип товара не найден' },
  staff_id: { table: 'staff', message: 'Сотрудник не найден' },
};

/**
 * A filter naming nothing is a 400 on that field, not an empty dashboard.
 *
 * An unknown id would otherwise come back as a page of zeros that reads as
 * "this client bought nothing" -- a wrong answer that looks right. Same
 * `unknown_reference` code a bad id in a request body gets elsewhere.
 *
 * Retired records pass: their history is real, and a link from an old report
 * should keep working.
 */
export async function checkFilters(filters: StatsFilters): Promise<void> {
  for (const [key, { table, message }] of Object.entries(FILTER_TABLES) as [
    StatsFilterKey,
    { table: string; message: string },
  ][]) {
    const id = filters[key];
    if (id === undefined) continue;
    const { rowCount } = await query(`SELECT 1 FROM ${table} WHERE id = $1`, [id]);
    if (rowCount === 0) throw unknownReference(message, key);
  }
}
