import { observer } from 'mobx-react-lite';
import { useMemo } from 'react';
import type { IconType } from 'react-icons';
import {
  LuArrowDownRight,
  LuArrowRight,
  LuArrowUpRight,
  LuHandCoins,
  LuPackage,
  LuPackagePlus,
  LuSearch,
  LuShoppingCart,
  LuTriangleAlert,
  LuUsers,
  LuWallet,
} from 'react-icons/lu';
import { Link, useNavigate } from 'react-router';

import { isLowStock, saleTotal } from '../../shared/lib/calc.ts';
import { formatDate, formatMoney, formatQty } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './Overview.module.css';
import SalesChart, { type DayTotal } from './SalesChart.tsx';

const WINDOW = 30;

/** `YYYY-MM-DD` in local time, `offset` days back from today. */
function isoDaysAgo(offset: number): string {
  const date = new Date();
  date.setDate(date.getDate() - offset);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Russian plural: 1 должник, 3 должника, 5 должников. */
function plural(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function join(...classes: (string | false | undefined)[]): string {
  return classes.filter(Boolean).join(' ');
}

interface IQuickAction {
  label: string;
  hint: string;
  glyph: IconType;
  onClick: () => void;
  primary?: boolean;
}

function QuickAction({ label, hint, glyph, onClick, primary }: IQuickAction) {
  return (
    <button
      type="button"
      className={join(styles.action, primary && styles.actionPrimary)}
      onClick={onClick}
    >
      <span className={styles.actionIcon}>
        <Icon glyph={glyph} size={24} strokeWidth={1.75} />
      </span>
      <span className={styles.actionText}>
        <span className={styles.actionLabel}>{label}</span>
        <span className={styles.actionHint}>{hint}</span>
      </span>
      <span className={styles.actionArrow} aria-hidden>
        <Icon glyph={LuArrowRight} size={20} strokeWidth={2} />
      </span>
    </button>
  );
}

/** A card's heading with an optional «Все →» link to the full list. */
function CardHead({ title, to, linkLabel }: { title: string; to?: string; linkLabel?: string }) {
  return (
    <div className={styles.cardHead}>
      <h2 className={styles.cardTitle}>{title}</h2>
      {to && (
        <Link to={to} className={styles.cardLink}>
          {linkLabel ?? 'Все'}
          <Icon glyph={LuArrowRight} size={16} strokeWidth={2} />
        </Link>
      )}
    </div>
  );
}

/**
 * «Обзор» — the morning page.
 *
 * A bento grid where size carries meaning: the sales trend is the largest tile
 * because it is the one figure the business runs on; money owed and stock value
 * sit beside it; the lists below are what needs doing today — who to call,
 * what to reorder, what just sold. Every tile leads somewhere with one click.
 */
function Overview() {
  const { auth, warehouse, clients, sales } = useStore();
  const navigate = useNavigate();
  const canSeeCost = auth.canSeePurchasing;

  const { days, total, previous, count } = useMemo(() => {
    const byDate = new Map<string, { total: number; count: number }>();
    for (const sale of sales.sortedSales) {
      const entry = byDate.get(sale.date) ?? { total: 0, count: 0 };
      entry.total += saleTotal(sale);
      entry.count += 1;
      byDate.set(sale.date, entry);
    }

    const series: DayTotal[] = [];
    for (let offset = WINDOW - 1; offset >= 0; offset -= 1) {
      const date = isoDaysAgo(offset);
      const entry = byDate.get(date);
      series.push({ date, total: entry?.total ?? 0, count: entry?.count ?? 0 });
    }

    let prior = 0;
    for (let offset = WINDOW; offset < WINDOW * 2; offset += 1) {
      prior += byDate.get(isoDaysAgo(offset))?.total ?? 0;
    }

    return {
      days: series,
      total: series.reduce((sum, day) => sum + day.total, 0),
      count: series.reduce((sum, day) => sum + day.count, 0),
      previous: prior,
    };
  }, [sales.sortedSales]);

  const change = previous > 0 ? Math.round(((total - previous) / previous) * 100) : null;

  const debtors = clients.rows
    .filter((row) => row.balance.loan > 0)
    .sort((a, b) => b.balance.loan - a.balance.loan);
  const topDebt = debtors[0]?.balance.loan ?? 0;
  const reorder = warehouse.sortedItems.filter(isLowStock).sort((a, b) => a.quantity - b.quantity);
  const recent = sales.sortedSales.slice(0, 5);

  const openSearch = () =>
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));

  return (
    <div className={styles.page}>
      <h1 className={styles.title}>Обзор</h1>

      <div className={styles.bento}>
        {/* ── the headline ───────────────────────────────────────────────── */}
        <section className={join(styles.card, styles.hero)} aria-labelledby="sales-heading">
          <div className={styles.heroHead}>
            <div>
              <h2 id="sales-heading" className={styles.cardTitle}>
                Продажи за 30 дней
              </h2>
              <div className={styles.heroValue}>{formatMoney(total)}</div>
              <div className={styles.heroMeta}>
                {change !== null && (
                  <span
                    className={join(styles.delta, change >= 0 ? styles.deltaUp : styles.deltaDown)}
                  >
                    <Icon
                      glyph={change >= 0 ? LuArrowUpRight : LuArrowDownRight}
                      size={16}
                      strokeWidth={2.25}
                    />
                    {change >= 0 ? '+' : '−'}
                    {Math.abs(change)}%
                  </span>
                )}
                <span>
                  {change !== null ? 'к прошлым 30 дням · ' : ''}
                  {count} {plural(count, 'продажа', 'продажи', 'продаж')}
                </span>
              </div>
            </div>
            <Link to={routes.sales} className={styles.cardLink}>
              Все продажи
              <Icon glyph={LuArrowRight} size={16} strokeWidth={2} />
            </Link>
          </div>
          <SalesChart days={days} />
        </section>

        {/* ── money owed ─────────────────────────────────────────────────── */}
        <Link to={routes.clients} className={join(styles.card, styles.kpi)}>
          <span className={join(styles.kpiIcon, styles.toneDanger)}>
            <Icon glyph={LuHandCoins} size={24} strokeWidth={1.75} />
          </span>
          <span className={styles.kpiLabel}>Долг клиентов</span>
          <span className={styles.kpiValue}>{formatMoney(clients.totals.loan)}</span>
          <span className={styles.kpiHint}>
            {debtors.length > 0 ? `${debtors.length} ${plural(debtors.length, 'должник', 'должника', 'должников')}` : 'Долгов нет'}
          </span>
        </Link>

        {/* ── the shelves ────────────────────────────────────────────────── */}
        <Link to={routes.warehouse} className={join(styles.card, styles.kpi)}>
          <span className={join(styles.kpiIcon, styles.toneAccent)}>
            <Icon glyph={canSeeCost ? LuWallet : LuPackage} size={24} strokeWidth={1.75} />
          </span>
          <span className={styles.kpiLabel}>{canSeeCost ? 'Стоимость склада' : 'Позиций на складе'}</span>
          <span className={styles.kpiValue}>
            {canSeeCost ? formatMoney(warehouse.totalValue) : warehouse.itemCount}
          </span>
          <span className={join(styles.kpiHint, reorder.length > 0 && styles.kpiWarn)}>
            {reorder.length > 0 ? (
              <>
                <Icon glyph={LuTriangleAlert} size={16} strokeWidth={2} />
                {reorder.length} {plural(reorder.length, 'товар', 'товара', 'товаров')} пополнить
              </>
            ) : (
              'Запасов достаточно'
            )}
          </span>
        </Link>

        {/* ── quick actions ──────────────────────────────────────────────── */}
        <section className={styles.actions} aria-label="Быстрые действия">
          <QuickAction
            primary
            label="Новая продажа"
            hint="Оформить отгрузку клиенту"
            glyph={LuShoppingCart}
            onClick={() => void navigate(routes.newSale)}
          />
          <QuickAction
            label="Принять оплату"
            hint="Выберите клиента в списке"
            glyph={LuUsers}
            onClick={() => void navigate(routes.clients)}
          />
          {canSeeCost && (
            <QuickAction
              label="Добавить приход"
              hint="Поступление товара на склад"
              glyph={LuPackagePlus}
              onClick={() => void navigate(routes.addIncome())}
            />
          )}
          <QuickAction
            label="Найти"
            hint="Товар, клиента или раздел"
            glyph={LuSearch}
            onClick={openSearch}
          />
        </section>

        {/* ── who to call ────────────────────────────────────────────────── */}
        <section className={join(styles.card, styles.list)} aria-label="Крупнейшие должники">
          <CardHead title="Крупнейшие должники" to={routes.clients} />
          {debtors.length === 0 ? (
            <p className={styles.emptyNote}>Все клиенты рассчитались.</p>
          ) : (
            <ol className={styles.rows}>
              {debtors.slice(0, 5).map((row) => (
                <li key={row.client.id}>
                  <Link to={routes.client(row.client.id)} className={styles.row}>
                    <span className={styles.rowMain}>
                      <span className={styles.rowName}>{row.client.name}</span>
                      {/* Share of the largest debt: the eye compares lengths
                          faster than it compares sums. */}
                      <span className={styles.debtTrack} aria-hidden>
                        <span
                          className={styles.debtFill}
                          style={{ width: `${(row.balance.loan / topDebt) * 100}%` }}
                        />
                      </span>
                    </span>
                    <span className={join(styles.rowValue, styles.valueDanger)}>
                      {formatMoney(row.balance.loan)}
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </section>

        {/* ── what to reorder ────────────────────────────────────────────── */}
        <section className={join(styles.card, styles.list)} aria-label="Нужно пополнить">
          <CardHead title="Нужно пополнить" to={routes.warehouse} linkLabel="Склад" />
          {reorder.length === 0 ? (
            <p className={styles.emptyNote}>Все товары выше минимального остатка.</p>
          ) : (
            <ul className={styles.rows}>
              {reorder.slice(0, 5).map((item) => (
                <li key={item.id}>
                  <Link to={routes.item(item.id)} className={styles.row}>
                    <span className={styles.rowMain}>
                      <span className={styles.rowName}>{item.name}</span>
                      <span className={styles.rowSub}>минимум {formatQty(item.minQty, item.unit)}</span>
                    </span>
                    <span
                      className={join(
                        styles.pill,
                        item.quantity <= 0 ? styles.pillDanger : styles.pillWarn,
                      )}
                    >
                      {item.quantity <= 0 ? 'Нет' : formatQty(item.quantity, item.unit)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* ── what just sold ─────────────────────────────────────────────── */}
        <section className={join(styles.card, styles.list)} aria-label="Последние продажи">
          <CardHead title="Последние продажи" to={routes.sales} />
          {recent.length === 0 ? (
            <p className={styles.emptyNote}>Продаж пока не было.</p>
          ) : (
            <ul className={styles.rows}>
              {recent.map((sale) => {
                const sum = saleTotal(sale);
                const unpaid = sum - sale.paidAtSale > 0;
                return (
                  <li key={sale.id}>
                    <Link to={routes.sale(sale.id)} className={styles.row}>
                      <span className={styles.rowMain}>
                        <span className={styles.rowName}>
                          {sales.clientForSale(sale)?.name ?? 'Клиент удалён'}
                        </span>
                        <span className={styles.rowSub}>
                          {formatDate(sale.date)}
                          {unpaid ? ' · в долг' : ' · оплачено'}
                        </span>
                      </span>
                      <span className={styles.rowValue}>{formatMoney(sum)}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

export default observer(Overview);
