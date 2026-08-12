import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { LuPencil, LuPlus, LuTrash2 } from 'react-icons/lu';
import { useNavigate, useParams } from 'react-router';

import ConfirmDeleteDialog from '../../features/ConfirmDeleteDialog/ConfirmDeleteDialog.tsx';
import EditIncomeDialog from '../../features/EditIncomeDialog/EditIncomeDialog.tsx';
import EditItemDialog from '../../features/EditItemDialog/EditItemDialog.tsx';
import type { Income } from '../../shared/api/types.ts';
import { isLowStock, itemTotalValue } from '../../shared/lib/calc.ts';
import { formatDate, formatMoney, formatQty } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import PageHeader, { BackLink, SectionTitle } from '../../shared/ui/PageHeader/PageHeader.tsx';
import RowActions, { ActionsCell, ActionsHeader } from '../../shared/ui/RowActions/RowActions.tsx';
import StatCard from '../../shared/ui/StatCard/StatCard.tsx';
import Table, { Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import Tag from '../../shared/ui/Tag/Tag.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './ItemDetail.module.css';

function ItemDetail() {
  const { auth, warehouse } = useStore();
  const { itemId } = useParams();
  const navigate = useNavigate();
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editingIncome, setEditingIncome] = useState<Income | null>(null);
  const [deletingIncome, setDeletingIncome] = useState<Income | null>(null);

  const canManage = auth.isRoot;
  const canSeeCost = auth.canSeePurchasing;
  const item = warehouse.itemById(itemId);

  if (!item) {
    return (
      <>
        <BackLink label="Назад на склад" onClick={() => void navigate(routes.warehouse)} />
        <p className={styles.empty}>Товар не найден.</p>
      </>
    );
  }

  const incomes = warehouse.incomesForItem(item.id);

  return (
    <>
      <BackLink label="Назад на склад" onClick={() => void navigate(routes.warehouse)} />

      <PageHeader
        title={item.name}
        badge={isLowStock(item) ? <Tag tone="warn" large>МАЛО</Tag> : undefined}
        actions={
          <>
            {canManage && (
              <>
                <Button type="secondary" onClick={() => setEditOpen(true)}>
                  <Icon glyph={LuPencil} size={14} />
                  Редактировать
                </Button>
                <Button
                  type="secondary"
                  className={styles.deleteButton}
                  onClick={() => setDeleteOpen(true)}
                >
                  <Icon glyph={LuTrash2} size={14} />
                  Удалить
                </Button>
              </>
            )}
            {/* Absent rather than disabled: the form behind it opens by asking
                what the delivery cost, which is the figure this viewer is not
                shown. */}
            {canSeeCost && (
              <Button type="primary" onClick={() => void navigate(routes.addIncome(item.id))}>
                <Icon glyph={LuPlus} size={16} strokeWidth={2} />
                Добавить приход
              </Button>
            )}
          </>
        }
        subtitle={
          <Tag className={styles.typeTag}>{warehouse.typeName(item.typeId)}</Tag>
        }
      />

      {/* Two of these four are the delivery price and what it multiplies out
          to, so a viewer without the purchasing permission sees the stock
          figures alone — and the grid narrows to match rather than leaving two
          quarter-width cards against empty space. */}
      <div className={[styles.stats, canSeeCost ? '' : styles.statsShort].filter(Boolean).join(' ')}>
        <StatCard kicker="Текущий запас" value={formatQty(item.quantity, item.unit)} />
        <StatCard kicker="Минимальный порог" value={formatQty(item.minQty, item.unit)} />
        {canSeeCost && <StatCard kicker="Цена / ед." value={formatMoney(item.price)} />}
        {canSeeCost && (
          <StatCard kicker="Общая стоимость" value={formatMoney(itemTotalValue(item))} />
        )}
      </div>

      {/* The whole section, not two of its columns. What a delivery cost and
          what was paid for it are half of this table; the date and quantity
          left over are a record of purchasing that somebody who may not see
          purchasing has no use for. */}
      {canSeeCost &&
        (incomes.length === 0 ? (
          <>
            <SectionTitle>История прихода</SectionTitle>
            <p className={styles.empty}>Приходов пока не было.</p>
          </>
        ) : (
          <>
            <SectionTitle>История прихода</SectionTitle>
            <Table>
              <thead>
                <tr>
                  <Th>Дата</Th>
                  <Th numeric>Получено</Th>
                  <Th numeric>Цена / ед.</Th>
                  <Th numeric>Оплачено всего</Th>
                  {canManage && <ActionsHeader />}
                </tr>
              </thead>
              <tbody>
                {incomes.map((income) => (
                  <Row key={income.id}>
                    <Td>{formatDate(income.date)}</Td>
                    <Td numeric>{formatQty(income.qty, item.unit)}</Td>
                    <Td numeric>{formatMoney(income.price)}</Td>
                    <Td numeric>{formatMoney(income.qty * income.price)}</Td>
                    {canManage && (
                      <ActionsCell>
                        <RowActions
                          subject="приход"
                          onEdit={() => setEditingIncome(income)}
                          onDelete={() => setDeletingIncome(income)}
                        />
                      </ActionsCell>
                    )}
                  </Row>
                ))}
              </tbody>
            </Table>
          </>
        ))}

      {editOpen && <EditItemDialog item={item} onClose={() => setEditOpen(false)} />}

      {deleteOpen && (
        <ConfirmDeleteDialog
          title="Удалить товар?"
          consequence="Товар исчезнет из списка. Приходы и продажи с ним останутся в истории, а остаток на складе не списывается."
          onConfirm={async () => {
            await warehouse.removeItem(item.id);
            // Nothing left to stand on once the item is gone.
            void navigate(routes.warehouse);
          }}
          onClose={() => setDeleteOpen(false)}
        >
          {item.name} — {formatQty(item.quantity, item.unit)} на складе
        </ConfirmDeleteDialog>
      )}

      {editingIncome && (
        <EditIncomeDialog
          income={editingIncome}
          item={item}
          onClose={() => setEditingIncome(null)}
        />
      )}

      {deletingIncome && (
        <ConfirmDeleteDialog
          title="Удалить приход?"
          // Two consequences people do not expect: the goods come off the
          // shelf, and the price falls back to the previous delivery's. When
          // the goods are no longer there to take back the server refuses, so
          // this says that instead of promising a negative shelf — and the
          // dialog reports the refusal itself if it happens anyway.
          consequence={
            item.quantity < deletingIncome.qty
              ? `На складе только ${formatQty(item.quantity, item.unit)} из ` +
                `${formatQty(deletingIncome.qty, item.unit)} этого прихода — остальное уже ` +
                'продано, и сервер откажет в удалении.'
              : `Запас «${item.name}» уменьшится на ${formatQty(deletingIncome.qty, item.unit)} — ` +
                `до ${formatQty(item.quantity - deletingIncome.qty, item.unit)}. ` +
                'Цена товара вернётся к цене предыдущего прихода.'
          }
          onConfirm={async () => {
            await warehouse.removeIncome(deletingIncome.id);
            setDeletingIncome(null);
          }}
          onClose={() => setDeletingIncome(null)}
        >
          {formatDate(deletingIncome.date)} · {formatQty(deletingIncome.qty, item.unit)} ·{' '}
          {formatMoney(deletingIncome.qty * deletingIncome.price)}
        </ConfirmDeleteDialog>
      )}
    </>
  );
}

export default observer(ItemDetail);
