import { observer } from 'mobx-react-lite';
import { useEffect, useState } from 'react';
import { LuPlus, LuUpload } from 'react-icons/lu';
import { useNavigate } from 'react-router';

import AddSupplierDialog from '../../features/AddSupplierDialog/AddSupplierDialog.tsx';
import ConfirmDeleteDialog from '../../features/ConfirmDeleteDialog/ConfirmDeleteDialog.tsx';
import EditSupplierDialog from '../../features/EditSupplierDialog/EditSupplierDialog.tsx';
import ImportDialog from '../../features/ImportDialog/ImportDialog.tsx';
import type { SupplierBalance } from '../../shared/api/types.ts';
import { formatMoney } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import PageHeader from '../../shared/ui/PageHeader/PageHeader.tsx';
import RowActions, { ActionsCell, ActionsHeader } from '../../shared/ui/RowActions/RowActions.tsx';
import StatCard from '../../shared/ui/StatCard/StatCard.tsx';
import Table, { EmptyRow, Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './Suppliers.module.css';

/**
 * The mirror of the clients page, with the debt pointing the other way.
 *
 * Every figure here is the server's. Unlike client balances — computed in the
 * browser from a sales history the app already holds — a supplier's totals come
 * from `GET /wholesale/suppliers`, so this page fetches on mount and re-reads
 * after anything that could move them.
 */
function Suppliers() {
  const { auth, suppliers } = useStore();
  const navigate = useNavigate();
  const [addOpen, setAddOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<SupplierBalance | null>(null);
  const [deleting, setDeleting] = useState<SupplierBalance | null>(null);

  const canManage = auth.isRoot;
  // Who we buy from is purchasing information, and the number is the whole of
  // it — a name without a way to reach it goes nowhere.
  const canSeePhone = auth.canSeePurchasing;
  // What was bought, paid and is owed: admins only. «Поставок на» is a sum of
  // purchase prices and the other two give it back by addition, so all three
  // go together (the API sends 0 for them to anyone else).
  const canSeeTotals = auth.canSeePurchasing;
  const columnCount = 1 + (canSeePhone ? 1 : 0) + (canSeeTotals ? 3 : 0) + (canManage ? 1 : 0);

  useEffect(() => {
    void suppliers.load();
  }, [suppliers]);

  const totals = suppliers.totals;

  return (
    <>
      <PageHeader
        title="Поставщики"
        actions={
          <>
            {/* Three files on this side — balances, deliveries and payments —
                behind one button, because they are three shapes of the same
                errand and the dialog asks which. */}
            {canManage && (
              <Button type="secondary" onClick={() => setImportOpen(true)}>
                <Icon glyph={LuUpload} size={16} strokeWidth={2} />
                Импорт из Excel
              </Button>
            )}
            <Button type="primary" onClick={() => setAddOpen(true)}>
              <Icon glyph={LuPlus} size={16} strokeWidth={2} />
              Добавить поставщика
            </Button>
          </>
        }
      />

      {/* «Долг» is what we owe them — the same word as on the clients page, and
          deliberately so: it is the same quantity seen from the other side. */}
      {canSeeTotals && (
        <div className={styles.stats}>
          <StatCard kicker="Долг поставщикам" tone="loan" value={formatMoney(totals.balance)} />
          <StatCard kicker="Всего оплачено" tone="paid" value={formatMoney(totals.totalPaid)} />
          <StatCard kicker="Поставок на сумму" value={formatMoney(totals.totalToPay)} />
        </div>
      )}

      {suppliers.error && <FormError>{suppliers.error}</FormError>}

      <Table>
        <thead>
          <tr>
            <Th>Название</Th>
            {canSeePhone && <Th>Телефон</Th>}
            {canSeeTotals && <Th numeric>Поставок на</Th>}
            {canSeeTotals && <Th numeric>Оплачено</Th>}
            {canSeeTotals && <Th numeric>Долг</Th>}
            {canManage && <ActionsHeader />}
          </tr>
        </thead>
        <tbody>
          {suppliers.rows.length === 0 ? (
            <EmptyRow colSpan={columnCount}>
              {suppliers.loading ? 'Загрузка…' : 'Поставщиков пока нет.'}
            </EmptyRow>
          ) : (
            suppliers.rows.map((supplier) => (
              <Row
                key={supplier.id}
                onClick={() => void navigate(routes.supplier(supplier.id))}
              >
                <Td name>{supplier.name}</Td>
                {canSeePhone && <Td>{supplier.phone}</Td>}
                {canSeeTotals && <Td numeric>{formatMoney(supplier.totalToPay)}</Td>}
                {canSeeTotals && (
                  <Td numeric tone="paid">
                    {formatMoney(supplier.totalPaid)}
                  </Td>
                )}
                {/* Not floored at zero: a negative balance means we have
                    overpaid and they owe us, which is worth seeing. */}
                {canSeeTotals && (
                  <Td numeric tone={supplier.balance < 0 ? 'paid' : 'loan'}>
                    {formatMoney(supplier.balance)}
                  </Td>
                )}
                {canManage && (
                  <ActionsCell>
                    <RowActions
                      subject="поставщика"
                      onEdit={() => setEditing(supplier)}
                      onDelete={() => setDeleting(supplier)}
                    />
                  </ActionsCell>
                )}
              </Row>
            ))
          )}
        </tbody>
      </Table>

      {importOpen && (
        <ImportDialog
          kinds={['suppliers', 'supplierPayments', 'supplies']}
          onClose={() => setImportOpen(false)}
        />
      )}

      {addOpen && <AddSupplierDialog onClose={() => setAddOpen(false)} />}

      {editing && <EditSupplierDialog supplier={editing} onClose={() => setEditing(null)} />}

      {deleting && (
        <ConfirmDeleteDialog
          title="Удалить поставщика?"
          consequence="Поставки и платежи останутся в истории — исчезнет только поставщик. Долг перед ним перестанет отображаться в списке."
          onConfirm={async () => {
            await suppliers.removeSupplier(deleting.id);
            setDeleting(null);
          }}
          onClose={() => setDeleting(null)}
        >
          {deleting.name} — долг {formatMoney(deleting.balance)}
        </ConfirmDeleteDialog>
      )}
    </>
  );
}

export default observer(Suppliers);
