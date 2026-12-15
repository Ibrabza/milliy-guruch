import { observer } from 'mobx-react-lite';
import { useMemo, useState } from 'react';
import type { IconType } from 'react-icons';
import {
  LuCircleAlert,
  LuLayers,
  LuPackage,
  LuPackageX,
  LuPlus,
  LuSearch,
  LuTriangleAlert,
  LuWallet,
  LuX,
} from 'react-icons/lu';
import { useNavigate } from 'react-router';

import AddItemDialog from '../../features/AddItemDialog/AddItemDialog.tsx';
import ConfirmDeleteDialog from '../../features/ConfirmDeleteDialog/ConfirmDeleteDialog.tsx';
import EditItemDialog from '../../features/EditItemDialog/EditItemDialog.tsx';
import type { Item } from '../../shared/api/types.ts';
import { isLowStock, itemTotalValue } from '../../shared/lib/calc.ts';
import { formatMoney, formatQty } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import PageHeader from '../../shared/ui/PageHeader/PageHeader.tsx';
import RowActions, { ActionsCell, ActionsHeader } from '../../shared/ui/RowActions/RowActions.tsx';
import Select from '../../shared/ui/Select/Select.tsx';
import Table, { Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import Tag from '../../shared/ui/Tag/Tag.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './Warehouse.module.css';

/** Where an item's shelf stands. Out of stock is its own state, not "very low". */
type StockStatus = 'out' | 'low' | 'ok';

function stockStatus(item: Item): StockStatus {
  if (item.quantity <= 0) return 'out';
  if (isLowStock(item)) return 'low';
  return 'ok';
}

/** Words as well as colour: a dot alone says nothing to a colour-blind reader. */
const STATUS_LABEL: Record<StockStatus, string> = {
  out: 'Нет в наличии',
  low: 'Заканчивается',
  ok: 'В наличии',
};

/** `reorder` is everything at or under its minimum — empty shelves included. */
type Filter = 'all' | 'reorder' | 'out';

/**
 * How full a low shelf is against its minimum, for the bar in the alert panel.
 * Capped at the minimum: past it the item would not be in the panel at all.
 */
function fillPercent(item: Item): number {
  if (item.minQty <= 0) return 0;
  return Math.max(0, Math.min(100, (item.quantity / item.minQty) * 100));
}

function join(...classes: (string | false | undefined)[]): string {
  return classes.filter(Boolean).join(' ');
}

interface ISummaryTile {
  label: string;
  value: string;
  glyph: IconType;
  tone?: 'accent' | 'warn' | 'danger' | 'neutral';
  /** When present the tile is a button that filters the table. */
  onClick?: () => void;
  active?: boolean;
  hint?: string;
}

function SummaryTile({ label, value, glyph, tone = 'neutral', onClick, active, hint }: ISummaryTile) {
  const body = (
    <>
      <span className={join(styles.tileIcon, styles[`tone_${tone}`])}>
        <Icon glyph={glyph} size={22} strokeWidth={1.75} />
      </span>
      <span className={styles.tileText}>
        <span className={styles.tileLabel}>{label}</span>
        <span className={styles.tileValue}>{value}</span>
        {hint && <span className={styles.tileHint}>{hint}</span>}
      </span>
    </>
  );

  if (!onClick) return <div className={styles.tile}>{body}</div>;

  return (
    <button
      type="button"
      className={join(styles.tile, styles.tileButton, active && styles.tileActive)}
      aria-pressed={active}
      onClick={onClick}
    >
      {body}
    </button>
  );
}

function Warehouse() {
  const { auth, warehouse } = useStore();
  const navigate = useNavigate();
  const [addItemOpen, setAddItemOpen] = useState(false);
  const [editing, setEditing] = useState<Item | null>(null);
  const [deleting, setDeleting] = useState<Item | null>(null);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [typeId, setTypeId] = useState('');

  const canManage = auth.isRoot;
  // What a delivery cost, and everything derived from it. Withheld together:
  // «Стоимость» is the quantity times that price, so leaving it while hiding
  // the price would publish the price by division.
  const canSeeCost = auth.canSeePurchasing;
  // Товар, Тип, Остаток, Статус, then whatever the viewer is allowed to see.
  const columnCount = 4 + (canSeeCost ? 2 : 0) + (canManage ? 1 : 0);

  const items = warehouse.sortedItems;
  const reorderCount = items.filter(isLowStock).length;
  const outCount = items.filter((item) => stockStatus(item) === 'out').length;

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('ru');
    return items.filter((item) => {
      if (filter === 'reorder' && !isLowStock(item)) return false;
      if (filter === 'out' && stockStatus(item) !== 'out') return false;
      if (typeId && String(item.typeId) !== typeId) return false;
      if (needle && !item.name.toLocaleLowerCase('ru').includes(needle)) return false;
      return true;
    });
  }, [items, query, filter, typeId]);

  const isFiltered = filter !== 'all' || typeId !== '' || query.trim() !== '';

  const resetFilters = () => {
    setQuery('');
    setFilter('all');
    setTypeId('');
  };

  // Clicking the tile you are already on goes back to everything, so a tile
  // behaves like a toggle and nobody gets stuck in a filtered view.
  const toggleFilter = (next: Filter) => setFilter((current) => (current === next ? 'all' : next));

  const filterTabs: { key: Filter; label: string; count: number }[] = [
    { key: 'all', label: 'Все товары', count: items.length },
    { key: 'reorder', label: 'Нужно пополнить', count: reorderCount },
    { key: 'out', label: 'Нет в наличии', count: outCount },
  ];

  return (
    <>
      <PageHeader
        title="Склад"
        subtitle="Остатки товаров, их стоимость и что пора заказать"
        actions={
          <>
            <Button type="secondary" onClick={() => setAddItemOpen(true)}>
              <Icon glyph={LuPlus} size={18} strokeWidth={2} />
              Новый товар
            </Button>
            {/* Recording a delivery means typing what it cost, so the button is
                absent for anyone who may not see that figure. */}
            {canSeeCost && (
              <Button type="primary" onClick={() => void navigate(routes.addIncome())}>
                <Icon glyph={LuPlus} size={18} strokeWidth={2} />
                Добавить приход
              </Button>
            )}
          </>
        }
      />

      {/* ── summary ─────────────────────────────────────────────────────── */}
      <section className={styles.tiles} aria-label="Сводка по складу">
        {canSeeCost && (
          <SummaryTile
            label="Стоимость склада"
            value={formatMoney(warehouse.totalValue)}
            glyph={LuWallet}
            tone="accent"
            hint="по цене последнего прихода"
          />
        )}
        <SummaryTile
          label="Всего позиций"
          value={String(warehouse.itemCount)}
          glyph={LuLayers}
          tone="neutral"
        />
        <SummaryTile
          label="Нужно пополнить"
          value={String(reorderCount)}
          glyph={LuTriangleAlert}
          tone="warn"
          hint={reorderCount > 0 ? 'показать в списке →' : 'всё в порядке'}
          onClick={reorderCount > 0 ? () => toggleFilter('reorder') : undefined}
          active={filter === 'reorder'}
        />
        <SummaryTile
          label="Нет в наличии"
          value={String(outCount)}
          glyph={LuPackageX}
          tone="danger"
          hint={outCount > 0 ? 'показать в списке →' : 'всё в порядке'}
          onClick={outCount > 0 ? () => toggleFilter('out') : undefined}
          active={filter === 'out'}
        />
      </section>

      {/* ── what to reorder ─────────────────────────────────────────────── */}
      {warehouse.hasLowStock && (
        <section className={styles.alert} aria-labelledby="low-stock-heading">
          <div className={styles.alertHead}>
            <span className={styles.alertIcon}>
              <Icon glyph={LuCircleAlert} size={22} strokeWidth={2} />
            </span>
            <div className={styles.alertTitleGroup}>
              <h2 id="low-stock-heading" className={styles.alertTitle}>
                Пора пополнить запасы
              </h2>
              <p className={styles.alertText}>
                {reorderCount === 1
                  ? 'Один товар на минимальном остатке или ниже.'
                  : `Товаров на минимальном остатке или ниже: ${reorderCount}.`}
              </p>
            </div>
            {reorderCount > warehouse.lowStockItems.length && (
              <Button
                type="secondary"
                className={styles.alertAll}
                onClick={() => setFilter('reorder')}
              >
                Показать все ({reorderCount})
              </Button>
            )}
          </div>

          <ul className={styles.alertList}>
            {warehouse.lowStockItems.map((item) => {
              const status = stockStatus(item);
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className={styles.alertItem}
                    onClick={() => void navigate(routes.item(item.id))}
                  >
                    <span className={styles.alertItemTop}>
                      <span className={styles.alertItemName}>{item.name}</span>
                      <span className={join(styles.alertQty, status === 'out' && styles.alertQtyOut)}>
                        {formatQty(item.quantity, item.unit)}
                      </span>
                    </span>
                    <span
                      className={styles.meter}
                      role="meter"
                      aria-label={`Остаток ${item.name}`}
                      aria-valuemin={0}
                      aria-valuemax={item.minQty}
                      aria-valuenow={Math.max(0, item.quantity)}
                    >
                      <span
                        className={join(styles.meterFill, status === 'out' && styles.meterOut)}
                        style={{ width: `${fillPercent(item)}%` }}
                      />
                    </span>
                    <span className={styles.alertMin}>
                      минимум {formatQty(item.minQty, item.unit)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* ── the list ────────────────────────────────────────────────────── */}
      <section aria-labelledby="items-heading">
        <div className={styles.listHead}>
          <h2 id="items-heading" className={styles.listTitle}>
            Товары
          </h2>
          <span className={styles.listCount} aria-live="polite">
            {isFiltered
              ? `Показано ${visible.length} из ${items.length}`
              : `${items.length} ${items.length === 1 ? 'позиция' : 'позиций'}`}
          </span>
        </div>

        <div className={styles.toolbar}>
          <label className={styles.search}>
            <span className={styles.searchIcon}>
              <Icon glyph={LuSearch} size={20} strokeWidth={1.75} />
            </span>
            <span className={styles.srOnly}>Поиск товара</span>
            <input
              type="search"
              className={styles.searchInput}
              placeholder="Поиск по названию товара"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <button
                type="button"
                className={styles.searchClear}
                onClick={() => setQuery('')}
                aria-label="Очистить поиск"
                title="Очистить поиск"
              >
                <Icon glyph={LuX} size={18} strokeWidth={2} />
              </button>
            )}
          </label>

          <Select
            className={styles.typeSelect}
            aria-label="Тип товара"
            placeholder="Все типы"
            options={warehouse.itemTypeOptions.map((option) => ({
              value: String(option.value),
              label: option.label,
            }))}
            value={typeId}
            onChange={(event) => setTypeId(event.target.value)}
          />
        </div>

        <div className={styles.tabs} role="group" aria-label="Фильтр по остатку">
          {filterTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={join(styles.tab, filter === tab.key && styles.tabActive)}
              aria-pressed={filter === tab.key}
              onClick={() => setFilter(tab.key)}
            >
              {tab.label}
              <span className={styles.tabCount}>{tab.count}</span>
            </button>
          ))}
        </div>

        <Table className={styles.table}>
          <thead>
            <tr>
              <Th>Товар</Th>
              <Th>Тип</Th>
              <Th numeric className={styles.right}>
                Остаток
              </Th>
              <Th>Статус</Th>
              {canSeeCost && (
                <Th numeric className={styles.right}>
                  Цена за ед.
                </Th>
              )}
              {canSeeCost && (
                <Th numeric className={styles.right}>
                  Стоимость
                </Th>
              )}
              {canManage && <ActionsHeader />}
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 ? (
              <tr>
                <td colSpan={columnCount} className={styles.emptyCell}>
                  <div className={styles.empty}>
                    <span className={styles.emptyIcon}>
                      <Icon glyph={LuPackage} size={28} strokeWidth={1.5} />
                    </span>
                    {items.length === 0 ? (
                      <>
                        <p className={styles.emptyTitle}>Товаров пока нет</p>
                        <p className={styles.emptyText}>
                          Добавьте первый товар, чтобы начать учёт.
                        </p>
                        <Button type="primary" onClick={() => setAddItemOpen(true)}>
                          <Icon glyph={LuPlus} size={18} strokeWidth={2} />
                          Новый товар
                        </Button>
                      </>
                    ) : (
                      <>
                        <p className={styles.emptyTitle}>Ничего не найдено</p>
                        <p className={styles.emptyText}>
                          Попробуйте изменить запрос или сбросить фильтры.
                        </p>
                        <Button type="secondary" onClick={resetFilters}>
                          Сбросить фильтры
                        </Button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ) : (
              visible.map((item) => {
                const status = stockStatus(item);
                return (
                  <Row key={item.id} onClick={() => void navigate(routes.item(item.id))}>
                    <Td name>{item.name}</Td>
                    <Td>
                      <Tag>{warehouse.typeName(item.typeId)}</Tag>
                    </Td>
                    <Td
                      numeric
                      className={join(
                        styles.right,
                        styles.qty,
                        status === 'out' && styles.qtyOut,
                        status === 'low' && styles.qtyLow,
                      )}
                    >
                      {formatQty(item.quantity, item.unit)}
                    </Td>
                    <Td>
                      <span className={join(styles.status, styles[`status_${status}`])}>
                        <span aria-hidden className={styles.statusDot} />
                        {STATUS_LABEL[status]}
                      </span>
                    </Td>
                    {canSeeCost && (
                      <Td numeric className={styles.right}>
                        {formatMoney(item.price)}
                      </Td>
                    )}
                    {canSeeCost && (
                      <Td numeric className={join(styles.right, styles.total)}>
                        {formatMoney(itemTotalValue(item))}
                      </Td>
                    )}
                    {canManage && (
                      <ActionsCell>
                        <RowActions
                          subject="товар"
                          onEdit={() => setEditing(item)}
                          onDelete={() => setDeleting(item)}
                        />
                      </ActionsCell>
                    )}
                  </Row>
                );
              })
            )}
          </tbody>
        </Table>
      </section>

      {addItemOpen && <AddItemDialog onClose={() => setAddItemOpen(false)} />}

      {editing && <EditItemDialog item={editing} onClose={() => setEditing(null)} />}

      {deleting && (
        <ConfirmDeleteDialog
          title="Удалить товар?"
          // What actually happens, not what one might assume: приходы и продажи
          // остаются документами, а остаток не списывается — списание это
          // отдельное решение и отдельная запись.
          consequence="Товар исчезнет из списка. Приходы и продажи с ним останутся в истории, а остаток на складе не списывается."
          onConfirm={async () => {
            await warehouse.removeItem(deleting.id);
            setDeleting(null);
          }}
          onClose={() => setDeleting(null)}
        >
          {deleting.name} — {formatQty(deleting.quantity, deleting.unit)} на складе
        </ConfirmDeleteDialog>
      )}
    </>
  );
}

export default observer(Warehouse);
