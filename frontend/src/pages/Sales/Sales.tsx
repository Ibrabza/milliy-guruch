import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { LuPlus, LuUpload } from 'react-icons/lu';
import { useNavigate } from 'react-router';

import ConfirmDeleteDialog from '../../features/ConfirmDeleteDialog/ConfirmDeleteDialog.tsx';
import EditSaleDialog from '../../features/EditSaleDialog/EditSaleDialog.tsx';
import ImportDialog from '../../features/ImportDialog/ImportDialog.tsx';
import type { Sale } from '../../shared/api/types.ts';
import { saleTotal } from '../../shared/lib/calc.ts';
import { formatDate, formatMoney } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import PageHeader from '../../shared/ui/PageHeader/PageHeader.tsx';
import RowActions, { ActionsCell, ActionsHeader } from '../../shared/ui/RowActions/RowActions.tsx';
import Table, { EmptyRow, Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import { useStore } from '../../stores/useStore.ts';

/**
 * The sales ledger.
 *
 * Deliberately carries no paid or outstanding columns: what a sale left owing
 * is a fact about the client's running balance, and it is shown where that
 * balance lives — on the client pages — so there is one place to read it.
 */
function Sales() {
  const { auth, sales } = useStore();
  const navigate = useNavigate();
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<Sale | null>(null);
  const [deleting, setDeleting] = useState<Sale | null>(null);

  const canManage = auth.isRoot;

  return (
    <>
      <PageHeader
        title="Продажи"
        actions={
          <>
            {/* Both halves of a client history live behind one button. They are
                a pair: sales create the debt and payments take it away, and
                importing only the first leaves every migrated client owing far
                more than they do. */}
            {canManage && (
              <Button type="secondary" onClick={() => setImportOpen(true)}>
                <Icon glyph={LuUpload} size={16} strokeWidth={2} />
                Импорт из Excel
              </Button>
            )}
            <Button type="primary" onClick={() => void navigate(routes.newSale)}>
              <Icon glyph={LuPlus} size={16} strokeWidth={2} />
              Новая продажа
            </Button>
          </>
        }
      />

      <Table>
        <thead>
          <tr>
            <Th>Клиент</Th>
            <Th>Телефон</Th>
            <Th>Дата</Th>
            <Th numeric>Товары</Th>
            <Th numeric>Сумма</Th>
            {canManage && <ActionsHeader />}
          </tr>
        </thead>
        <tbody>
          {sales.sortedSales.length === 0 ? (
            <EmptyRow colSpan={canManage ? 6 : 5}>Продаж пока нет.</EmptyRow>
          ) : (
            sales.sortedSales.map((sale) => {
              const client = sales.clientForSale(sale);
              return (
                <Row key={sale.id} onClick={() => void navigate(routes.sale(sale.id))}>
                  <Td name>{client?.name ?? 'Неизвестно'}</Td>
                  <Td>{client?.phone ?? ''}</Td>
                  <Td>{formatDate(sale.date)}</Td>
                  <Td numeric>{sale.items.length} поз.</Td>
                  <Td numeric>{formatMoney(saleTotal(sale))}</Td>
                  {canManage && (
                    <ActionsCell>
                      <RowActions
                        subject="продажу"
                        onEdit={() => setEditing(sale)}
                        onDelete={() => setDeleting(sale)}
                      />
                    </ActionsCell>
                  )}
                </Row>
              );
            })
          )}
        </tbody>
      </Table>

      {importOpen && (
        <ImportDialog
          kinds={['sales', 'clientPayments']}
          onClose={() => setImportOpen(false)}
        />
      )}

      {editing && <EditSaleDialog sale={editing} onClose={() => setEditing(null)} />}

      {deleting && (
        <ConfirmDeleteDialog
          title="Удалить продажу?"
          consequence="Товары вернутся на склад, а долг клиента уменьшится на сумму продажи."
          onConfirm={async () => {
            await sales.removeSale(deleting.id);
            setDeleting(null);
          }}
          onClose={() => setDeleting(null)}
        >
          {sales.clientForSale(deleting)?.name ?? 'Неизвестный клиент'} ·{' '}
          {formatDate(deleting.date)} · {formatMoney(saleTotal(deleting))}
        </ConfirmDeleteDialog>
      )}
    </>
  );
}

export default observer(Sales);
