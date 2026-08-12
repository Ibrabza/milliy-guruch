import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { LuPlus } from 'react-icons/lu';
import { useNavigate } from 'react-router';

import AddItemDialog from '../../features/AddItemDialog/AddItemDialog.tsx';
import ConfirmDeleteDialog from '../../features/ConfirmDeleteDialog/ConfirmDeleteDialog.tsx';
import EditItemDialog from '../../features/EditItemDialog/EditItemDialog.tsx';
import type { Item } from '../../shared/api/types.ts';
import { itemTotalValue } from '../../shared/lib/calc.ts';
import { formatMoney, formatQty } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Card from '../../shared/ui/Card/Card.tsx';
import Button from '../../shared/ui/Button/Button.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import PageHeader from '../../shared/ui/PageHeader/PageHeader.tsx';
import RowActions, { ActionsCell, ActionsHeader } from '../../shared/ui/RowActions/RowActions.tsx';
import StatCard from '../../shared/ui/StatCard/StatCard.tsx';
import Table, { EmptyRow, Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import Tag from '../../shared/ui/Tag/Tag.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './Warehouse.module.css';

function Warehouse() {
  const { auth, warehouse } = useStore();
  const navigate = useNavigate();
  const [addItemOpen, setAddItemOpen] = useState(false);
  // The record the open dialog is about, rather than a flag plus an id: the
  // dialog needs the item itself, and holding it here keeps the two from ever
  // disagreeing about which row was clicked.
  const [editing, setEditing] = useState<Item | null>(null);
  const [deleting, setDeleting] = useState<Item | null>(null);

  const canManage = auth.isRoot;
  // What a delivery cost, and everything derived from it. Withheld together:
  // «Общая стоимость» is the quantity times that price, so leaving it while
  // hiding the price would publish the price by division.
  const canSeeCost = auth.canSeePurchasing;
  // Товар, Тип, Количество, then whatever the viewer is allowed to see. Counted
  // here so the empty row spans the table it is actually in.
  const columnCount = 3 + (canSeeCost ? 2 : 0) + (canManage ? 1 : 0);

  return (
    <>
      <PageHeader
        title="Склад"
        actions={
          <>
            <Button type="secondary" onClick={() => setAddItemOpen(true)}>
              <Icon glyph={LuPlus} size={16} strokeWidth={2} />
              Добавить товар
            </Button>
            {/* Recording a delivery means typing what it cost, so the button is
                absent for anyone who may not see that figure — the form behind
                it would be asking for the one thing they are not shown. */}
            {canSeeCost && (
              <Button type="primary" onClick={() => void navigate(routes.addIncome())}>
                <Icon glyph={LuPlus} size={16} strokeWidth={2} />
                Добавить приход
              </Button>
            )}
          </>
        }
      />

      {/* The value of the stock, before the list of what makes it up. Each item
          is counted at its own price — what the last delivery of it cost — so
          this is what the shelves are worth, not what they will fetch. */}
      <div className={styles.stats}>
        {canSeeCost && (
          <StatCard
            kicker="Общая стоимость склада"
            value={formatMoney(warehouse.totalValue)}
          />
        )}
        <StatCard kicker="Позиций" value={String(warehouse.itemCount)} />
      </div>

      {warehouse.hasLowStock && (
        <>
          <h6 className={styles.lowStockHeading}>Заканчивается</h6>
          <div className={styles.lowStockStrip}>
            {warehouse.lowStockItems.map((item) => (
              <Card key={item.id} className={styles.lowStockCard}>
                <Tag tone="warn">МАЛО</Tag>
                <div className={styles.lowStockName}>{item.name}</div>
                <div className={styles.lowStockQty}>
                  осталось {formatQty(item.quantity, item.unit)}
                </div>
                <div className={styles.lowStockMin}>мин. {formatQty(item.minQty, item.unit)}</div>
              </Card>
            ))}
          </div>
        </>
      )}

      <Table>
        <thead>
          <tr>
            <Th>Товар</Th>
            <Th>Тип</Th>
            <Th numeric>Количество</Th>
            {canSeeCost && <Th numeric>Цена / ед.</Th>}
            {canSeeCost && <Th numeric>Общая стоимость</Th>}
            {canManage && <ActionsHeader />}
          </tr>
        </thead>
        <tbody>
          {warehouse.sortedItems.length === 0 ? (
            <EmptyRow colSpan={columnCount}>Товаров пока нет.</EmptyRow>
          ) : (
            warehouse.sortedItems.map((item) => (
              <Row key={item.id} onClick={() => void navigate(routes.item(item.id))}>
                <Td name>{item.name}</Td>
                <Td>
                  <Tag>{warehouse.typeName(item.typeId)}</Tag>
                </Td>
                <Td numeric>{formatQty(item.quantity, item.unit)}</Td>
                {canSeeCost && <Td numeric>{formatMoney(item.price)}</Td>}
                {canSeeCost && <Td numeric>{formatMoney(itemTotalValue(item))}</Td>}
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
            ))
          )}
        </tbody>
      </Table>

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
