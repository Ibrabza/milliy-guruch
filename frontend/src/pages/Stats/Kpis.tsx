import { observer } from 'mobx-react-lite';
import { Link } from 'react-router';

import { formatMoney, formatPercent } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import StatCard from '../../shared/ui/StatCard/StatCard.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './Stats.module.css';

/**
 * The headline figures. Period figures carry a change badge against the
 * equal-length period before; point-in-time balances do not, because they
 * have no "before" to compare with.
 */
function Kpis() {
  const { stats } = useStore();
  const { data, error, loading } = stats.dashboard;
  const overview = data?.overview;

  if (!overview) {
    if (error && !loading) {
      return (
        <div className={styles.kpiError} role="alert">
          {error}
          <Button type="secondary" text="Повторить" onClick={() => stats.loadPeriod()} />
        </div>
      );
    }
    return <div className={styles.kpiPlaceholder} aria-busy />;
  }

  const { current, change, now } = overview;
  const filtered = overview.appliedFilters && Object.keys(overview.appliedFilters.requested).length > 0;
  /** «без фильтра» on a tile the active filter does not narrow. */
  const scope = (metric: string): string | undefined =>
    filtered && (overview.appliedFilters?.byMetric[metric]?.length ?? 1) === 0 ? 'без фильтра' : undefined;
  const notes = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ') || undefined;
  const purchasing = stats.canSeePurchasing;
  const estimated = current.costCoveragePct < 100;
  const approx = (n: number) => `${estimated ? '≈ ' : ''}${formatMoney(n)}`;
  const coverageNote = estimated
    ? `оценка: себестоимость известна для ${formatPercent(current.costCoveragePct)} выручки`
    : undefined;

  return (
    <div className={[styles.kpis, loading ? styles.stale : ''].filter(Boolean).join(' ')}>
      <StatCard kicker="Выручка" value={formatMoney(current.revenue)} delta={change.revenue} note={scope('revenue')} />
      <StatCard
        kicker="Продажи"
        value={String(current.salesCount)}
        delta={change.salesCount}
        note={notes(`средний чек ${formatMoney(current.averageSale)}`, scope('salesCount'))}
      />
      <StatCard kicker="Поступления" value={formatMoney(current.cashIn)} tone="paid" delta={change.cashIn} note={scope('cashIn')} />
      <StatCard
        kicker="Расходы"
        value={formatMoney(current.expenses)}
        delta={change.expenses}
        goodWhenUp={false}
        note={scope('expenses')}
      />

      {purchasing && (
        <StatCard
          kicker="Прибыль"
          value={approx(current.grossProfit)}
          delta={change.grossProfit}
          note={notes(`маржа ${formatPercent(current.grossMarginPct)}`, coverageNote, scope('grossProfit'))}
        />
      )}
      {purchasing && (
        <StatCard
          kicker="Чистая прибыль"
          value={approx(current.netProfit)}
          delta={change.netProfit}
          note={notes(
            // Under a client or type filter the expenses subtracted are still
            // the whole company's: they are not allocated to anyone.
            filtered ? 'прибыль минус все расходы компании' : 'прибыль минус расходы',
            scope('netProfit'),
          )}
        />
      )}

      <StatCard
        kicker="Долг клиентов"
        value={formatMoney(now.totalClientDebt)}
        tone="loan"
        note={notes(
          now.totalClientPrepayment > 0 ? `предоплаты ${formatMoney(now.totalClientPrepayment)}` : 'на сегодня',
          scope('totalClientDebt'),
        )}
      />
      {purchasing && (
        <StatCard
          kicker="Наш долг поставщикам"
          value={formatMoney(now.totalSupplierPayable)}
          note={notes('на сегодня, за вычетом переплат', scope('totalSupplierPayable'))}
        />
      )}
      {purchasing && <StatCard kicker="Стоимость склада" value={formatMoney(now.stockValue)} note="по цене последней поставки" />}
      <StatCard
        kicker="Мало на складе"
        value={String(now.lowStockCount)}
        tone={now.lowStockCount > 0 ? 'loan' : undefined}
        note={<Link to={routes.warehouse}>Открыть склад</Link>}
      />
    </div>
  );
}

export default observer(Kpis);
