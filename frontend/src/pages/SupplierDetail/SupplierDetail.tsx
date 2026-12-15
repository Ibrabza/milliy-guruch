import { observer } from 'mobx-react-lite';
import { useEffect, useState } from 'react';
import { LuPencil, LuTrash2, LuWallet } from 'react-icons/lu';
import { useNavigate, useParams } from 'react-router';

import ConfirmDeleteDialog from '../../features/ConfirmDeleteDialog/ConfirmDeleteDialog.tsx';
import EditSupplierDialog from '../../features/EditSupplierDialog/EditSupplierDialog.tsx';
import EditSupplierPaymentDialog from '../../features/EditSupplierPaymentDialog/EditSupplierPaymentDialog.tsx';
import type { SupplierPaymentDetail } from '../../shared/api/types.ts';
import { formatDate, formatMoney, formatQty } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import PageHeader, { BackLink, SectionTitle } from '../../shared/ui/PageHeader/PageHeader.tsx';
import RowActions, { ActionsCell, ActionsHeader } from '../../shared/ui/RowActions/RowActions.tsx';
import StatCard from '../../shared/ui/StatCard/StatCard.tsx';
import Table, { Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import Tag from '../../shared/ui/Tag/Tag.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './SupplierDetail.module.css';

function SupplierDetail() {
  const { auth, suppliers, warehouse } = useStore();
  const { supplierId } = useParams();
  const navigate = useNavigate();
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editingPayment, setEditingPayment] = useState<SupplierPaymentDetail | null>(null);
  const [deletingPayment, setDeletingPayment] = useState<SupplierPaymentDetail | null>(null);

  const canManage = auth.isRoot;
  /** Admins only: the supplier's phone, what each delivery cost, and the totals. */
  const canSeePhone = auth.canSeePurchasing;
  const backToSuppliers = () => void navigate(routes.suppliers);

  useEffect(() => {
    if (supplierId) void suppliers.loadDetail(supplierId);
  }, [suppliers, supplierId]);

  const detail = suppliers.detail;

  if (!detail) {
    return (
      <>
        <BackLink label="Назад к поставщикам" onClick={backToSuppliers} />
        {suppliers.error ? (
          <FormError>{suppliers.error}</FormError>
        ) : (
          <p className={styles.empty}>{suppliers.loading ? 'Загрузка…' : 'Поставщик не найден.'}</p>
        )}
      </>
    );
  }

  const { supplier, incomes, payments } = detail;

  return (
    <>
      <BackLink label="Назад к поставщикам" onClick={backToSuppliers} />

      <PageHeader
        title={supplier.name}
        // Omitted rather than blanked: an empty subtitle would leave a gap
        // under the name where a number visibly used to be.
        subtitle={canSeePhone ? supplier.phone : undefined}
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
            <Button type="primary" onClick={() => void navigate(routes.paySupplier(supplier.id))}>
              <Icon glyph={LuWallet} size={18} />
              Оплатить
            </Button>
          </>
        }
      />

      {canSeePhone && (
        <div className={styles.stats}>
          <StatCard
            kicker="Долг"
            tone={supplier.balance < 0 ? 'paid' : 'loan'}
            value={formatMoney(supplier.balance)}
          />
          <StatCard kicker="Оплачено" tone="paid" value={formatMoney(supplier.totalPaid)} />
          <StatCard kicker="Поставок на" value={formatMoney(supplier.totalToPay)} />
        </div>
      )}

      {/* An overpayment is a real state, not an error, but it is unusual enough
          that the page should say so rather than leave a minus sign to carry it. */}
      {canSeePhone && supplier.balance < 0 && (
        <p className={styles.overpaid} role="status">
          Переплата {formatMoney(Math.abs(supplier.balance))} — поставщик должен нам.
        </p>
      )}

      {/* Admins only, like the delivery history on an item: each row is a
          purchase price, and the API sends 0 in its place to everyone else. */}
      {canSeePhone && <SectionTitle>Поставки</SectionTitle>}
      {!canSeePhone ? null : incomes.length === 0 ? (
        <p className={styles.empty}>Поставок пока нет.</p>
      ) : (
        <Table className={styles.deliveries}>
          <thead>
            <tr>
              <Th>Дата</Th>
              <Th>Товар</Th>
              <Th numeric>Количество</Th>
              <Th numeric>Цена / ед.</Th>
              <Th numeric>Сумма</Th>
              <Th numeric>Оплачено</Th>
            </tr>
          </thead>
          <tbody>
            {incomes.map((income) => {
              const item = warehouse.itemById(income.itemId);
              return (
                <Row
                  key={income.id}
                  onClick={() => void navigate(routes.item(income.itemId))}
                >
                  <Td>{formatDate(income.date)}</Td>
                  <Td name>{item?.name ?? 'Неизвестный товар'}</Td>
                  <Td numeric>{formatQty(income.qty, item?.unit ?? '')}</Td>
                  <Td numeric>{formatMoney(income.price)}</Td>
                  <Td numeric>{formatMoney(income.qty * income.price)}</Td>
                  <Td numeric tone="paid">
                    {formatMoney(income.paidAtIncome)}
                  </Td>
                </Row>
              );
            })}
          </tbody>
        </Table>
      )}

      <SectionTitle>Платежи</SectionTitle>
      {payments.length === 0 ? (
        <p className={styles.empty}>Платежей пока нет.</p>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Дата</Th>
              <Th>Тип</Th>
              <Th numeric>Сумма</Th>
              {canManage && <ActionsHeader />}
            </tr>
          </thead>
          <tbody>
            {payments.map((payment) => {
              // Paid on arrival, or sent later. The first belongs to its
              // delivery and the API refuses to edit it from here, so the row
              // says what it is instead of offering controls that would 409.
              const onArrival = payment.incomeId !== null;

              return (
                <Row key={payment.id}>
                  <Td>{formatDate(payment.date)}</Td>
                  <Td>
                    {onArrival ? <Tag>При поставке</Tag> : <Tag tone="accent">Отдельный платёж</Tag>}
                  </Td>
                  <Td numeric tone="paid">
                    {formatMoney(payment.amount)}
                  </Td>
                  {canManage && (
                    <ActionsCell>
                      {onArrival ? (
                        <span className={styles.throughDelivery}>меняется в поставке</span>
                      ) : (
                        <RowActions
                          subject="платёж"
                          onEdit={() => setEditingPayment(payment)}
                          onDelete={() => setDeletingPayment(payment)}
                        />
                      )}
                    </ActionsCell>
                  )}
                </Row>
              );
            })}
          </tbody>
        </Table>
      )}

      {editOpen && <EditSupplierDialog supplier={supplier} onClose={() => setEditOpen(false)} />}

      {deleteOpen && (
        <ConfirmDeleteDialog
          title="Удалить поставщика?"
          consequence="Поставки и платежи останутся в истории — исчезнет только поставщик."
          onConfirm={async () => {
            await suppliers.removeSupplier(supplier.id);
            backToSuppliers();
          }}
          onClose={() => setDeleteOpen(false)}
        >
          {supplier.name} — долг {formatMoney(supplier.balance)}
        </ConfirmDeleteDialog>
      )}

      {editingPayment && (
        <EditSupplierPaymentDialog
          payment={editingPayment}
          onClose={() => setEditingPayment(null)}
        />
      )}

      {deletingPayment && (
        <ConfirmDeleteDialog
          title="Удалить платёж?"
          consequence={`Долг поставщику вырастет на ${formatMoney(deletingPayment.amount)}.`}
          onConfirm={async () => {
            await suppliers.removePayment(deletingPayment.id);
            setDeletingPayment(null);
          }}
          onClose={() => setDeletingPayment(null)}
        >
          {formatDate(deletingPayment.date)} · {formatMoney(deletingPayment.amount)}
        </ConfirmDeleteDialog>
      )}
    </>
  );
}

export default observer(SupplierDetail);
