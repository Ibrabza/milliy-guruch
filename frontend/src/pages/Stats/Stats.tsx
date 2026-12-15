import { reaction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router';

import { formatDate } from '../../shared/lib/format.ts';
import { GRANULARITIES } from '../../shared/lib/period.ts';
import PageHeader from '../../shared/ui/PageHeader/PageHeader.tsx';
import { useStore } from '../../stores/useStore.ts';
import FilterBar from './FilterBar.tsx';
import Kpis from './Kpis.tsx';
import styles from './Stats.module.css';
import {
  CashFlowWidget,
  DebtorsWidget,
  ExpensesWidget,
  InventoryWidget,
  PurchasesWidget,
  SalesByTypeWidget,
  SeriesWidget,
  TopClientsWidget,
  TopItemsWidget,
} from './widgets.tsx';

/**
 * The statistics page.
 *
 * What is shown is decided by the address bar: the page reads it once on
 * arrival, and from then on writes every choice back into it. A reload lands
 * on the same view, and a link sent to a colleague opens on it too.
 *
 * Purchasing-side figures — profit, cost, suppliers, stock value — are absent
 * for anyone without `canSeePurchasing`, by the same rule as the rest of the
 * app. **That hides them; it does not protect them**: `/api/stats` currently
 * answers any signed-in user in full. Making it a restriction means the server
 * withholding those fields (see api/src/routes/statsRoutes.ts).
 */
function Stats() {
  const { stats } = useStore();
  const [searchParams, setSearchParams] = useSearchParams();
  const started = useRef(false);

  useEffect(() => {
    // Pinned to one run: StrictMode mounts effects twice in development, and
    // the first thing this does is fetch.
    if (started.current) return;
    started.current = true;
    stats.applySearch(searchParams);
    stats.loadStatic();
    stats.loadPeriod();
  }, [stats, searchParams]);

  useEffect(() => {
    // Period and filters refetch every period widget; metric toggles refetch
    // only the series (the store debounces those itself).
    const refetch = reaction(
      () => JSON.stringify(stats.params),
      () => stats.loadPeriod(),
    );
    // `replace`: choosing a preset is not a page the back button should step through.
    const syncUrl = reaction(
      () => stats.searchParams,
      (params) => setSearchParams(params, { replace: true }),
      { fireImmediately: true },
    );
    return () => {
      refetch();
      syncUrl();
    };
  }, [stats, setSearchParams]);

  const grouping = GRANULARITIES.find((g) => g.value === stats.granularity)?.label ?? '';

  return (
    <div className={styles.page}>
      <PageHeader
        title="Статистика"
        subtitle={
          stats.from && stats.to
            ? `${formatDate(stats.from)} – ${formatDate(stats.to)} · ${stats.granularity === 'auto' ? 'группировка авто' : grouping.toLowerCase()}`
            : undefined
        }
      />

      <FilterBar />
      <Kpis />

      <SeriesWidget balance={false} />
      <SeriesWidget balance />

      <div className={styles.grid}>
        <CashFlowWidget />
        <SalesByTypeWidget />
        <TopItemsWidget />
        <TopClientsWidget />
      </div>

      <DebtorsWidget />

      <div className={styles.grid}>
        <ExpensesWidget />
        {stats.canSeePurchasing && <PurchasesWidget />}
        <InventoryWidget />
      </div>
    </div>
  );
}

export default observer(Stats);
