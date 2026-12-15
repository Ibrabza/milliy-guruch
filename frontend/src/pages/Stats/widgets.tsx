import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { Link } from 'react-router';

import type { StatsFilters, TopItemsSort } from '../../shared/api/index.ts';
import { formatDate, formatMoney, formatPercent, formatQty } from '../../shared/lib/format.ts';
import { AGING_COLORS, BALANCE_METRICS, FLOW_METRICS, MAX_SELECTED_METRICS, METRICS } from '../../shared/lib/metrics.ts';
import type { MetricKey } from '../../shared/lib/metrics.ts';
import { routes } from '../../shared/lib/routes.ts';
import Table, { EmptyRow, Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import Tag from '../../shared/ui/Tag/Tag.tsx';
import { BreakdownTable, Donut, RankedBars } from '../../shared/ui/charts/BreakdownChart.tsx';
import type { BreakdownItem } from '../../shared/ui/charts/BreakdownChart.tsx';
import ChartCard, { Legend, MetricChips, Segmented } from '../../shared/ui/charts/ChartCard.tsx';
import SeriesChart, { SeriesTable } from '../../shared/ui/charts/SeriesChart.tsx';
import { allZero } from '../../shared/ui/charts/chartData.ts';
import type { SeriesDef, SeriesMark, SeriesRow } from '../../shared/ui/charts/SeriesChart.tsx';
import type { ChartType, WidgetId } from '../../stores/StatsStore.ts';
import { useStore } from '../../stores/useStore.ts';
import styles from './Stats.module.css';

const SERIES_TYPES = [
  { value: 'line', label: 'Линии' },
  { value: 'area', label: 'Области' },
  { value: 'bar', label: 'Столбцы' },
] as const;

const BREAKDOWN_TYPES = [
  { value: 'donut', label: 'Кольцо' },
  { value: 'bar', label: 'Столбцы' },
] as const;

const FILTER_LABELS: Record<keyof StatsFilters, string> = {
  client_id: 'Клиент',
  supplier_id: 'Поставщик',
  type_id: 'Тип товара',
  staff_id: 'Сотрудник',
};

/**
 * Which filters each period widget honours. Mirrors the applicability table in
 * api/docs/statistics-api.md; a filter a widget ignores is named under it
 * rather than left to look as if it had narrowed the figures.
 */
const WIDGET_FILTERS: Partial<Record<WidgetId, (keyof StatsFilters)[]>> = {
  cashFlow: ['client_id', 'supplier_id', 'staff_id'],
  salesByType: ['client_id', 'type_id'],
  topItems: ['client_id', 'type_id'],
  topClients: ['client_id', 'type_id'],
  expenses: ['staff_id'],
  purchases: ['supplier_id', 'type_id'],
};

function useChartType(widget: WidgetId): [ChartType, (type: ChartType) => void] {
  const { stats } = useStore();
  return [stats.chartTypes[widget], (type) => stats.setChartType(widget, type)];
}

/** «Фильтр «Сотрудник» не применяется» under a widget, for each ignored filter. */
const IgnoredFilters = observer(function IgnoredFilters({ honoured }: { honoured: (keyof StatsFilters)[] }) {
  const { stats } = useStore();
  const ignored = (Object.keys(FILTER_LABELS) as (keyof StatsFilters)[]).filter(
    (key) => stats.filters[key] && !honoured.includes(key),
  );
  if (ignored.length === 0) return null;
  return (
    <span className={styles.badges}>
      {ignored.map((key) => (
        <Tag key={key} tone="neutral">
          Фильтр «{FILTER_LABELS[key]}» не применяется
        </Tag>
      ))}
    </span>
  );
});

function periodSubtitle(from: string, to: string): string {
  return `${formatDate(from)} – ${formatDate(to)}`;
}

/* ── «Динамика» and «Долги»: the selectable series ─────────────────────── */

interface ISeriesWidget {
  balance: boolean;
}

/**
 * Both series charts read the one `/stats/series` response: flows on one plot,
 * balances on the other. They are kept apart because a balance is a level and
 * a flow is an amount per period; on one axis they would invite adding them.
 */
export const SeriesWidget = observer(function SeriesWidget({ balance }: ISeriesWidget) {
  const { stats } = useStore();
  const widget: WidgetId = balance ? 'debt' : 'trend';
  const [type, setType] = useChartType(widget);
  const { data, loading, error } = stats.series;

  const pool = (balance ? BALANCE_METRICS : FLOW_METRICS).filter((key) => stats.allowed.includes(key));
  const selected = balance ? stats.visibleBalanceMetrics : stats.visibleMetrics;
  const keys = selected.filter((key) => data?.series[key] !== undefined);

  const rows: SeriesRow[] = data
    ? data.buckets.map((bucket, index) => {
        const row: SeriesRow = { bucket };
        for (const key of keys) row[key] = data.series[key]?.[index] ?? 0;
        return row;
      })
    : [];
  const estimated = (data?.costCoveragePct ?? 100) < 100;
  const defs: SeriesDef[] = keys.map((key) => ({
    key,
    label: METRICS[key].label,
    color: METRICS[key].color,
    estimate: METRICS[key].estimate && estimated,
  }));

  // Bars of a balance would read as amounts per period; only lines and areas.
  const typeOptions = balance ? SERIES_TYPES.filter((option) => option.value !== 'bar') : SERIES_TYPES;
  const mark: SeriesMark = balance && type === 'bar' ? 'area' : (type as SeriesMark);

  const ignored = data?.appliedFilters
    ? (Object.keys(FILTER_LABELS) as (keyof StatsFilters)[]).filter((filter) => {
        if (!stats.filters[filter]) return false;
        return keys.length > 0 && keys.every((key) => !honours(data.appliedFilters?.byMetric[key], filter));
      })
    : [];

  const label = defs.map((d) => d.label).join(', ');

  return (
    <ChartCard
      title={balance ? 'Долги' : 'Динамика'}
      subtitle={
        data
          ? `${periodSubtitle(data.period.from, data.period.to)}${balance ? ' · остаток на конец каждого периода' : ''}`
          : undefined
      }
      tools={<Segmented label="Тип графика" value={mark} onChange={(v) => setType(v)} options={typeOptions} />}
      controls={
        pool.length > 1 ? (
          <MetricChips
            options={pool.map((key) => ({ key, label: METRICS[key].label, color: METRICS[key].color }))}
            selected={selected}
            onToggle={(key) => stats.toggleMetric(key as MetricKey)}
            max={MAX_SELECTED_METRICS}
          />
        ) : (
          <Legend entries={defs.map((d) => ({ key: d.key, label: d.label, color: d.color }))} />
        )
      }
      footer={
        <>
          {estimated && keys.some((key) => METRICS[key].estimate) && (
            <div>
              ≈ Прибыль — оценка: себестоимость известна для {formatPercent(data?.costCoveragePct ?? 0)} выручки.
            </div>
          )}
          {ignored.length > 0 && (
            <span className={styles.badges}>
              {ignored.map((key) => (
                <Tag key={key}>Фильтр «{FILTER_LABELS[key]}» не применяется</Tag>
              ))}
            </span>
          )}
        </>
      }
      loading={loading}
      error={error}
      onRetry={() => void stats.loadSeries()}
      hasData={data !== null}
      empty={rows.length === 0 || allZero(rows, defs)}
      table={() => (
        <SeriesTable rows={rows} series={defs} granularity={data!.period.granularity} periodFrom={data!.period.from} />
      )}
    >
      {data && (
        <SeriesChart
          rows={rows}
          series={defs}
          type={mark}
          granularity={data.period.granularity}
          periodFrom={data.period.from}
          ariaLabel={`${label}, ${periodSubtitle(data.period.from, data.period.to)}`}
        />
      )}
    </ChartCard>
  );
});

/** A metric missing from `byMetric` is not one the server reported on; assume it honours. */
function honours(applied: (keyof StatsFilters)[] | undefined, filter: keyof StatsFilters): boolean {
  return applied === undefined || applied.includes(filter);
}

/* ── cash flow ─────────────────────────────────────────────────────────── */

const NET_COLOR = 'var(--chart-net)';

export const CashFlowWidget = observer(function CashFlowWidget() {
  const { stats } = useStore();
  const [type, setType] = useChartType('cashFlow');
  const { data, loading, error } = stats.cashFlow;
  const purchasing = stats.canSeePurchasing;
  const diverging = type !== 'line';

  // Money out goes below zero on the bar chart: in and out read as opposite
  // directions instead of two bars competing for height.
  const rows: SeriesRow[] = (data?.series ?? []).map((point) => ({
    bucket: point.bucket,
    cashIn: point.cashIn,
    supplierPayments: diverging ? -point.supplierPayments : point.supplierPayments,
    expenses: diverging ? -point.expenses : point.expenses,
    net: point.net,
  }));

  const defs: SeriesDef[] = [
    { key: 'cashIn', label: 'Поступления', color: METRICS.cashIn.color },
    ...(purchasing
      ? [{ key: 'supplierPayments', label: 'Оплаты поставщикам', color: METRICS.supplierPayments.color, stackId: 'out', inverted: diverging }]
      : []),
    { key: 'expenses', label: 'Расходы', color: METRICS.expenses.color, stackId: 'out', inverted: diverging },
    // The server's net subtracts supplier payments, which an accountant does
    // not see; showing it would let them work the hidden figure out.
    ...(purchasing ? [{ key: 'net', label: 'Итого', color: NET_COLOR, mark: 'line' as const }] : []),
  ];

  return (
    <ChartCard
      title="Движение денег"
      subtitle={data ? periodSubtitle(data.period.from, data.period.to) : undefined}
      tools={
        <Segmented
          label="Тип графика"
          value={diverging ? 'bar' : 'line'}
          onChange={(v) => setType(v)}
          options={[
            { value: 'bar', label: 'Столбцы' },
            { value: 'line', label: 'Линии' },
          ]}
        />
      }
      controls={
        data && (
          <Legend
            entries={defs.map((d) => ({
              key: d.key,
              label: d.label,
              color: d.color,
              value: formatMoney(data.totals[d.key as keyof typeof data.totals]),
            }))}
          />
        )
      }
      footer={<IgnoredFilters honoured={WIDGET_FILTERS.cashFlow ?? []} />}
      loading={loading}
      error={error}
      onRetry={() => stats.loadPeriod()}
      hasData={data !== null}
      empty={rows.length === 0 || allZero(rows, defs)}
      table={() => (
        <SeriesTable rows={rows} series={defs} granularity={data!.period.granularity} periodFrom={data!.period.from} />
      )}
    >
      {data && (
        <SeriesChart
          rows={rows}
          series={defs.map((d) => (diverging ? d : { ...d, stackId: undefined }))}
          type={diverging ? 'bar' : 'line'}
          granularity={data.period.granularity}
          periodFrom={data.period.from}
          ariaLabel={`Движение денег: поступления ${formatMoney(data.totals.cashIn)}, расходы ${formatMoney(data.totals.expenses)}`}
        />
      )}
    </ChartCard>
  );
});

/* ── breakdowns ────────────────────────────────────────────────────────── */

interface IBreakdownWidget {
  widget: WidgetId;
  title: string;
  subtitle?: string;
  items: BreakdownItem[] | null;
  total: number;
  centerLabel: string;
  nameLabel: string;
  valueLabel: string;
  format?: (value: number) => string;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  controls?: React.ReactNode;
  footer?: React.ReactNode;
  extraColumns?: Parameters<typeof BreakdownTable>[0]['extraColumns'];
  emptyText?: string;
}

/**
 * Every part-to-whole widget: a donut with the figures beside it, or ranked
 * bars, which compare close values better. More than six categories opens on
 * bars, because a donut past six slices is a guessing game.
 */
const BreakdownWidget = observer(function BreakdownWidget({
  widget,
  title,
  subtitle,
  items,
  total,
  centerLabel,
  nameLabel,
  valueLabel,
  format = formatMoney,
  loading,
  error,
  onRetry,
  controls,
  footer,
  extraColumns,
  emptyText,
}: IBreakdownWidget) {
  const [type, setType] = useChartType(widget);
  const list = items ?? [];
  const single = list.filter((item) => item.value > 0).length <= 1;

  return (
    <ChartCard
      title={title}
      subtitle={subtitle}
      tools={
        !single && <Segmented label="Тип графика" value={type === 'bar' ? 'bar' : 'donut'} onChange={setType} options={BREAKDOWN_TYPES} />
      }
      controls={controls}
      footer={footer}
      loading={loading}
      error={error}
      onRetry={onRetry}
      hasData={items !== null}
      empty={list.length === 0 || list.every((item) => item.value === 0)}
      emptyText={emptyText}
      table={() => (
        <BreakdownTable items={list} total={total} nameLabel={nameLabel} valueLabel={valueLabel} format={format} extraColumns={extraColumns} />
      )}
    >
      {single ? (
        // One category is the whole; a full ring says nothing a sentence does not.
        <div className={styles.single}>
          <span>{list.find((item) => item.value > 0)?.name}</span>
          <strong>{format(total)}</strong>
          <span className={styles.muted}>100 %</span>
        </div>
      ) : type === 'bar' ? (
        <RankedBars items={list} format={format} ariaLabel={title} />
      ) : (
        <Donut items={list} total={total} centerLabel={centerLabel} format={format} ariaLabel={title} />
      )}
    </ChartCard>
  );
});

export const SalesByTypeWidget = observer(function SalesByTypeWidget() {
  const { stats } = useStore();
  const { data, loading, error } = stats.dashboard;
  const breakdown = data?.salesByType;
  return (
    <BreakdownWidget
      widget="salesByType"
      title="Продажи по типам товаров"
      subtitle={breakdown ? periodSubtitle(breakdown.period.from, breakdown.period.to) : undefined}
      items={breakdown ? breakdown.types.map((t) => ({ key: t.id ?? 'none', name: t.name, value: t.revenue, sharePct: t.sharePct })) : null}
      total={breakdown?.total ?? 0}
      centerLabel="Выручка"
      nameLabel="Тип"
      valueLabel="Выручка"
      loading={loading}
      error={error}
      onRetry={() => stats.loadPeriod()}
      footer={<IgnoredFilters honoured={WIDGET_FILTERS.salesByType ?? []} />}
    />
  );
});

export const ExpensesWidget = observer(function ExpensesWidget() {
  const { stats } = useStore();
  const { data, loading, error } = stats.expenses;
  return (
    <BreakdownWidget
      widget="expenses"
      title="Расходы по сотрудникам"
      subtitle={data ? periodSubtitle(data.period.from, data.period.to) : undefined}
      items={data ? data.byStaff.map((s) => ({ key: s.id, name: s.name, value: s.amount, sharePct: s.sharePct })) : null}
      total={data?.total ?? 0}
      centerLabel="Всего"
      nameLabel="Сотрудник"
      valueLabel="Сумма"
      loading={loading}
      error={error}
      onRetry={() => stats.loadPeriod()}
      footer={<IgnoredFilters honoured={WIDGET_FILTERS.expenses ?? []} />}
      extraColumns={[
        {
          label: 'Записей',
          numeric: true,
          render: (item) => String(data?.byStaff.find((s) => s.id === item.key)?.count ?? ''),
        },
      ]}
      emptyText="Расходов за этот период нет"
    />
  );
});

export const PurchasesWidget = observer(function PurchasesWidget() {
  const { stats } = useStore();
  const { data, loading, error } = stats.purchases;
  return (
    <BreakdownWidget
      widget="purchases"
      title="Закупки по поставщикам"
      subtitle={data ? `${periodSubtitle(data.period.from, data.period.to)} · наш долг всего ${formatMoney(data.totalPayable)}` : undefined}
      items={
        data
          ? data.suppliers
              .filter((s) => s.purchases > 0)
              .map((s) => ({ key: s.id, name: s.name, value: s.purchases, sharePct: s.sharePct, href: routes.supplier(s.id) }))
          : null
      }
      total={data?.total ?? 0}
      centerLabel="Закупки"
      nameLabel="Поставщик"
      valueLabel="Закупки"
      loading={loading}
      error={error}
      onRetry={() => stats.loadPeriod()}
      footer={<IgnoredFilters honoured={WIDGET_FILTERS.purchases ?? []} />}
      extraColumns={[
        {
          label: 'Наш долг',
          numeric: true,
          render: (item) => formatMoney(data?.suppliers.find((s) => s.id === item.key)?.payable ?? 0),
        },
      ]}
      emptyText="Поставок за этот период нет"
    />
  );
});

export const InventoryWidget = observer(function InventoryWidget() {
  const { stats } = useStore();
  const { data, loading, error } = stats.inventory;
  const purchasing = stats.canSeePurchasing;
  // An accountant sees the shelf by item count: its value is cost price.
  const items: BreakdownItem[] | null = data
    ? data.byType.map((t) => ({
        key: t.id ?? 'none',
        name: t.name,
        value: purchasing ? t.value : t.itemCount,
        sharePct: purchasing ? t.sharePct : undefined,
      }))
    : null;
  const total = purchasing ? (data?.totalValue ?? 0) : (data?.counts.totalItems ?? 0);
  const count = (n: number) => `${n} шт.`;

  return (
    <BreakdownWidget
      widget="inventory"
      title="Склад по типам"
      subtitle={
        data
          ? `сейчас · товаров ${data.counts.totalItems}, мало ${data.counts.lowStock}, нет в наличии ${data.counts.outOfStock}`
          : undefined
      }
      items={items}
      total={total}
      centerLabel={purchasing ? 'Стоимость' : 'Товаров'}
      nameLabel="Тип"
      valueLabel={purchasing ? 'Стоимость' : 'Товаров'}
      format={purchasing ? formatMoney : count}
      loading={loading}
      error={error}
      onRetry={() => stats.loadStatic()}
      footer={
        data && data.lowStock.length > 0 ? (
          <div className={styles.lowStock}>
            <strong>Заканчиваются:</strong>{' '}
            {data.lowStock.map((item, index) => (
              <span key={item.id}>
                {index > 0 && ', '}
                <Link to={routes.item(item.id)}>{item.name}</Link> ({formatQty(item.quantity, item.unit)} из {formatQty(item.minQty, item.unit)})
              </span>
            ))}
          </div>
        ) : undefined
      }
    />
  );
});

/* ── top lists ─────────────────────────────────────────────────────────── */

export const TopItemsWidget = observer(function TopItemsWidget() {
  const { stats } = useStore();
  const { data, loading, error } = stats.topItems;
  const purchasing = stats.canSeePurchasing;
  const sort = stats.topItemsSort;

  const items: BreakdownItem[] = (data?.items ?? []).map((item) => ({
    key: item.id,
    name: item.name,
    value: sort === 'qty' ? item.qty : sort === 'profit' ? (item.profit ?? 0) : item.revenue,
    href: routes.item(item.id),
    extra: [
      formatQty(item.qty, item.unit),
      sort !== 'revenue' ? `выручка ${formatMoney(item.revenue)}` : null,
      purchasing ? `прибыль ${item.profit === null ? '— (товар не поступал)' : `≈ ${formatMoney(item.profit)}`}` : null,
    ]
      .filter(Boolean)
      .join(' · '),
  }));
  const unitOf = new Map((data?.items ?? []).map((item) => [item.id, item.unit]));
  const format = (value: number, item?: BreakdownItem) =>
    sort === 'qty' ? formatQty(value, item ? (unitOf.get(item.key) ?? '') : '') : formatMoney(value);

  const sorts: { value: TopItemsSort; label: string }[] = [
    { value: 'revenue', label: 'Выручка' },
    { value: 'qty', label: 'Количество' },
    ...(purchasing ? [{ value: 'profit' as const, label: 'Прибыль' }] : []),
  ];

  return (
    <ChartCard
      title="Топ товаров"
      subtitle={data ? periodSubtitle(data.period.from, data.period.to) : undefined}
      controls={
        <>
          <Segmented label="Сортировка" value={sort} onChange={(v) => stats.setTopItemsSort(v)} options={sorts} />
          {sort === 'qty' && <span className={styles.muted}>Разные единицы измерения не сопоставимы</span>}
        </>
      }
      footer={<IgnoredFilters honoured={WIDGET_FILTERS.topItems ?? []} />}
      loading={loading}
      error={error}
      onRetry={() => void stats.loadTopItems()}
      hasData={data !== null}
      empty={items.length === 0}
      table={() => (
        <Table>
          <thead>
            <tr>
              <Th>Товар</Th>
              <Th numeric>Количество</Th>
              <Th numeric>Выручка</Th>
              {purchasing && <Th numeric>Прибыль</Th>}
            </tr>
          </thead>
          <tbody>
            {(data?.items ?? []).map((item) => (
              <Row key={item.id}>
                <Td name>
                  <Link to={routes.item(item.id)}>{item.name}</Link>
                </Td>
                <Td numeric>{formatQty(item.qty, item.unit)}</Td>
                <Td numeric>{formatMoney(item.revenue)}</Td>
                {purchasing && <Td numeric>{item.profit === null ? '—' : `≈ ${formatMoney(item.profit)}`}</Td>}
              </Row>
            ))}
          </tbody>
        </Table>
      )}
    >
      <RankedBars items={items} format={format} ariaLabel="Топ товаров" />
    </ChartCard>
  );
});

export const TopClientsWidget = observer(function TopClientsWidget() {
  const { stats } = useStore();
  const { data, loading, error } = stats.dashboard;
  const top = data?.topClients;

  const items: BreakdownItem[] = (top?.clients ?? []).map((client) => ({
    key: client.id,
    name: client.name,
    value: client.revenue,
    href: routes.client(client.id),
    extra: [
      `продаж ${client.salesCount}`,
      client.debt > 0 ? `долг ${formatMoney(client.debt)}` : null,
      client.prepayment > 0 ? `предоплата ${formatMoney(client.prepayment)}` : null,
    ]
      .filter(Boolean)
      .join(' · '),
  }));

  return (
    <ChartCard
      title="Топ клиентов"
      subtitle={top ? periodSubtitle(top.period.from, top.period.to) : undefined}
      footer={<IgnoredFilters honoured={WIDGET_FILTERS.topClients ?? []} />}
      loading={loading}
      error={error}
      onRetry={() => stats.loadPeriod()}
      hasData={top !== undefined}
      empty={items.length === 0}
      table={() => (
        <Table>
          <thead>
            <tr>
              <Th>Клиент</Th>
              <Th numeric>Продаж</Th>
              <Th numeric>Выручка</Th>
              <Th numeric>Долг сейчас</Th>
            </tr>
          </thead>
          <tbody>
            {(top?.clients ?? []).map((client) => (
              <Row key={client.id}>
                <Td name>
                  <Link to={routes.client(client.id)}>{client.name}</Link>
                </Td>
                <Td numeric>{client.salesCount}</Td>
                <Td numeric>{formatMoney(client.revenue)}</Td>
                <Td numeric tone={client.debt > 0 ? 'loan' : undefined}>
                  {formatMoney(client.debt)}
                </Td>
              </Row>
            ))}
          </tbody>
        </Table>
      )}
    >
      <RankedBars items={items} format={formatMoney} ariaLabel="Топ клиентов по выручке" />
    </ChartCard>
  );
});

/* ── debtors ───────────────────────────────────────────────────────────── */

function agingTag(days: number | null) {
  if (days === null) return <Tag>никогда</Tag>;
  if (days > 90) return <Tag tone="danger">{days} дн.</Tag>;
  if (days > 30) return <Tag tone="warn">{days} дн.</Tag>;
  return <Tag tone="success">{days} дн.</Tag>;
}

export const DebtorsWidget = observer(function DebtorsWidget() {
  const { stats } = useStore();
  const [type, setType] = useChartType('aging');
  const [by, setBy] = useState<'amount' | 'count'>('amount');
  const { data, loading, error } = stats.debtors;

  // Ordinal colours, every bucket always present and always in API order.
  const items: BreakdownItem[] = (data?.aging ?? []).map((bucket) => ({
    key: bucket.bucket,
    name: bucket.label,
    value: by === 'amount' ? bucket.amount : bucket.count,
    color: AGING_COLORS[bucket.bucket],
  }));
  const total = by === 'amount' ? (data?.totalDebt ?? 0) : (data?.debtorCount ?? 0);
  const format = by === 'amount' ? formatMoney : (n: number) => `${n} кл.`;

  return (
    <ChartCard
      title="Должники"
      subtitle={data ? `на ${formatDate(data.asOf)} · ${data.debtorCount} должников · ${formatMoney(data.totalDebt)}` : undefined}
      tools={<Segmented label="Тип графика" value={type === 'bar' ? 'bar' : 'donut'} onChange={setType} options={BREAKDOWN_TYPES} />}
      controls={
        <Segmented
          label="Показать"
          value={by}
          onChange={setBy}
          options={[
            { value: 'amount', label: 'По сумме' },
            { value: 'count', label: 'По количеству' },
          ]}
        />
      }
      loading={loading}
      error={error}
      onRetry={() => stats.loadStatic()}
      hasData={data !== null}
      empty={data?.debtorCount === 0}
      emptyText="Должников нет"
      table={() => <DebtorsTable />}
    >
      <div className={styles.debtors}>
        <div>
          <div className={styles.caption}>Сколько дней без оплаты</div>
          {type === 'bar' ? (
            <RankedBars items={items} format={format} ariaLabel="Долг по давности оплаты" />
          ) : (
            <Donut items={items} total={total} centerLabel="Всего" format={format} ariaLabel="Долг по давности оплаты" />
          )}
        </div>
        <DebtorsTable />
      </div>
    </ChartCard>
  );
});

const DebtorsTable = observer(function DebtorsTable() {
  const { stats } = useStore();
  const debtors = stats.debtors.data?.debtors ?? [];
  return (
    <Table>
      <thead>
        <tr>
          <Th>Клиент</Th>
          <Th numeric>Долг</Th>
          <Th>Последняя оплата</Th>
          <Th>Без оплаты</Th>
        </tr>
      </thead>
      <tbody>
        {debtors.length === 0 && <EmptyRow colSpan={4}>Должников нет</EmptyRow>}
        {debtors.map((debtor) => (
          <Row key={debtor.id}>
            <Td name>
              <Link to={routes.client(debtor.id)}>{debtor.name}</Link>
            </Td>
            <Td numeric tone="loan" className={styles.nowrap}>
              {formatMoney(debtor.debt)}
            </Td>
            <Td className={styles.nowrap}>{debtor.lastPaymentDate ? formatDate(debtor.lastPaymentDate) : '—'}</Td>
            <Td>{agingTag(debtor.daysSincePayment)}</Td>
          </Row>
        ))}
      </tbody>
    </Table>
  );
});
