import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { LuPencil, LuTrash2 } from 'react-icons/lu';
import { useNavigate, useParams } from 'react-router';

import ConfirmDeleteDialog from '../../features/ConfirmDeleteDialog/ConfirmDeleteDialog.tsx';
import EditSaleDialog from '../../features/EditSaleDialog/EditSaleDialog.tsx';
import { lineTotal, saleTotal, unpaidAtSale } from '../../shared/lib/calc.ts';
import { formatDate, formatMoney, formatQty } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import PageHeader, { BackLink } from '../../shared/ui/PageHeader/PageHeader.tsx';
import StatCard from '../../shared/ui/StatCard/StatCard.tsx';
import Table, { Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './SaleDetail.module.css';

/**
 * A sale, as recorded.
 *
 * A sale that happened is a fact, and the ordinary way to correct one is a new
 * record — a payment, a return — not a rewrite of history the client's balance
 * was already derived from. Rewriting it anyway is a `root_admin` act, which is
 * why these controls appear for nobody else; and even for them the *lines* are
 * not editable, because deleting the sale is what returns the goods to stock.
 */
function SaleDetail() {
  const { auth, sales, warehouse } = useStore();
  const { saleId } = useParams();
  const navigate = useNavigate();
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const canManage = auth.isRoot;
  const sale = sales.saleById(saleId);
  const backToSales = () => void navigate(routes.sales);

  if (!sale) {
    return (
      <>
        <BackLink label="Назад к продажам" onClick={backToSales} />
        <p className={styles.empty}>Продажа не найдена.</p>
      </>
    );
  }

  const client = sales.clientForSale(sale);
  const total = saleTotal(sale);

  return (
    <>
      <BackLink label="Назад к продажам" onClick={backToSales} />

      <PageHeader
        title={`Продажа — ${client?.name ?? 'Неизвестно'}`}
        subtitle={`${formatDate(sale.date)} · ${client?.phone ?? ''}`}
        actions={
          canManage ? (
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
          ) : undefined
        }
      />

      <Table>
        <thead>
          <tr>
            <Th>Товар</Th>
            <Th numeric>Количество</Th>
            <Th numeric>Цена / ед.</Th>
            <Th numeric>Сумма</Th>
          </tr>
        </thead>
        <tbody>
          {sale.items.map((line, index) => {
            const item = warehouse.itemById(line.itemId);
            return (
              // Sale lines have no id of their own and the same item may appear
              // twice, so position is the only stable key here — and the list
              // never reorders, so it is a safe one.
              <Row key={`${line.itemId}-${index}`}>
                <Td name>{item?.name ?? 'Неизвестный товар'}</Td>
                <Td numeric>{formatQty(line.qty, item?.unit ?? '')}</Td>
                <Td numeric>{formatMoney(line.price)}</Td>
                <Td numeric>{formatMoney(lineTotal(line))}</Td>
              </Row>
            );
          })}
        </tbody>
      </Table>

      <div className={styles.summary}>
        <StatCard compact className={styles.summaryCard} kicker="Сумма" value={formatMoney(total)} />
        <StatCard
          compact
          tone="paid"
          className={styles.summaryCard}
          kicker="Оплачено при продаже"
          value={formatMoney(sale.paidAtSale)}
        />
        <StatCard
          compact
          tone="loan"
          className={styles.summaryCard}
          kicker="Добавлено в долг"
          value={formatMoney(unpaidAtSale(sale))}
        />
      </div>

      {editOpen && <EditSaleDialog sale={sale} onClose={() => setEditOpen(false)} />}

      {deleteOpen && (
        <ConfirmDeleteDialog
          title="Удалить продажу?"
          consequence="Товары вернутся на склад, а долг клиента уменьшится на сумму продажи."
          onConfirm={async () => {
            await sales.removeSale(sale.id);
            backToSales();
          }}
          onClose={() => setDeleteOpen(false)}
        >
          {client?.name ?? 'Неизвестный клиент'} · {formatDate(sale.date)} · {formatMoney(total)}
        </ConfirmDeleteDialog>
      )}
    </>
  );
}

export default observer(SaleDetail);
