import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { LuFileSpreadsheet, LuPencil, LuTrash2, LuWallet } from 'react-icons/lu';
import { useNavigate, useParams } from 'react-router';

import ClientReportDialog from '../../features/ClientReportDialog/ClientReportDialog.tsx';
import ConfirmDeleteDialog from '../../features/ConfirmDeleteDialog/ConfirmDeleteDialog.tsx';
import EditClientDialog from '../../features/EditClientDialog/EditClientDialog.tsx';
import EditPaymentDialog from '../../features/EditPaymentDialog/EditPaymentDialog.tsx';
import EditSaleDialog from '../../features/EditSaleDialog/EditSaleDialog.tsx';
import type { Payment, Sale } from '../../shared/api/types.ts';
import { saleTotal } from '../../shared/lib/calc.ts';
import { formatDate, formatMoney } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import PageHeader, { BackLink, SectionTitle } from '../../shared/ui/PageHeader/PageHeader.tsx';
import RowActions, { ActionsCell, ActionsHeader } from '../../shared/ui/RowActions/RowActions.tsx';
import StatCard from '../../shared/ui/StatCard/StatCard.tsx';
import Table, { Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './ClientDetail.module.css';

function ClientDetail() {
  const { auth, clients, sales } = useStore();
  const { clientId } = useParams();
  const navigate = useNavigate();
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [editingSale, setEditingSale] = useState<Sale | null>(null);
  const [deletingSale, setDeletingSale] = useState<Sale | null>(null);
  const [editingPayment, setEditingPayment] = useState<Payment | null>(null);
  const [deletingPayment, setDeletingPayment] = useState<Payment | null>(null);

  const canManage = auth.isRoot;
  const client = clients.clientById(clientId);
  const backToClients = () => void navigate(routes.clients);

  if (!client) {
    return (
      <>
        <BackLink label="Назад к клиентам" onClick={backToClients} />
        <p className={styles.empty}>Клиент не найден.</p>
      </>
    );
  }

  // One ledger drives both the cards and the sales table, so «Долг» at the top
  // and the «Остаток» column below cannot disagree: the per-sale remainders are
  // an allocation of that same debt and sum to it exactly.
  const { balance, perSale } = clients.ledgerFor(client.id);
  const clientSales = clients.salesFor(client.id);
  const clientPayments = clients.paymentsFor(client.id);

  return (
    <>
      <BackLink label="Назад к клиентам" onClick={backToClients} />

      <PageHeader
        title={client.name}
        subtitle={client.phone}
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
            {/* Anybody may send a client their own statement — it reports what
                they already bought and changes nothing, so it is not gated the
                way the corrections beside it are. */}
            <Button type="secondary" onClick={() => setReportOpen(true)}>
              <Icon glyph={LuFileSpreadsheet} size={16} />
              Счёт-сверка
            </Button>
            <Button type="primary" onClick={() => void navigate(routes.recordPayment(client.id))}>
              <Icon glyph={LuWallet} size={18} />
              Внести оплату
            </Button>
          </>
        }
      />

      {/* Долг always holds its place, at zero when there is nothing owed, so
          the card someone looks for first is where they left it. A credit is
          the extra one: the two can never both be non-zero, so a prepaid client
          reads «Долг 0» beside «Предоплата 750 000» — the zero being the point,
          not an omission. */}
      <div
        className={[styles.stats, balance.prepayment > 0 ? styles.statsWide : '']
          .filter(Boolean)
          .join(' ')}
      >
        <StatCard kicker="Долг" tone="loan" value={formatMoney(balance.loan)} />
        <StatCard kicker="Оплачено" tone="paid" value={formatMoney(balance.paid)} />
        {balance.prepayment > 0 && (
          <StatCard kicker="Предоплата" tone="credit" value={formatMoney(balance.prepayment)} />
        )}
      </div>

      {/* Said in words as well as figures. A credit is unusual enough that a
          number alone leaves people wondering whether it is a mistake — and it
          is the balance the next sale will draw down rather than add to. */}
      {balance.prepayment > 0 && (
        <p className={styles.prepaid} role="status">
          Клиент заплатил больше, чем купил, на {formatMoney(balance.prepayment)}. Эта сумма
          зачтётся в следующую продажу.
        </p>
      )}

      <SectionTitle>История продаж</SectionTitle>
      {clientSales.length === 0 ? (
        <p className={styles.empty}>Продаж пока нет.</p>
      ) : (
        <Table className={styles.salesTable}>
          <thead>
            <tr>
              <Th>Дата</Th>
              <Th numeric>Товары</Th>
              <Th numeric>Сумма</Th>
              <Th numeric>Оплачено</Th>
              <Th numeric>Остаток</Th>
              {canManage && <ActionsHeader />}
            </tr>
          </thead>
          <tbody>
            {clientSales.map((sale) => {
              // Settled *today*, not what was handed over at the till: a later
              // payment against the balance clears the oldest sales first, and
              // this column has to show that or it contradicts the card above.
              const settlement = perSale.get(sale.id) ?? { paid: 0, remaining: saleTotal(sale) };

              return (
                <Row key={sale.id} onClick={() => void navigate(routes.sale(sale.id))}>
                  <Td>{formatDate(sale.date)}</Td>
                  <Td numeric>{sale.items.length} поз.</Td>
                  <Td numeric>{formatMoney(saleTotal(sale))}</Td>
                  <Td numeric tone="paid">{formatMoney(settlement.paid)}</Td>
                  <Td numeric tone="loan">{formatMoney(settlement.remaining)}</Td>
                  {canManage && (
                    <ActionsCell>
                      <RowActions
                        subject="продажу"
                        onEdit={() => setEditingSale(sale)}
                        onDelete={() => setDeletingSale(sale)}
                      />
                    </ActionsCell>
                  )}
                </Row>
              );
            })}
          </tbody>
        </Table>
      )}

      <SectionTitle>История платежей</SectionTitle>
      {clientPayments.length === 0 ? (
        <p className={styles.empty}>Платежей пока нет.</p>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Дата</Th>
              <Th numeric>Сумма оплаты</Th>
              {canManage && <ActionsHeader />}
            </tr>
          </thead>
          <tbody>
            {clientPayments.map((payment) => (
              <Row key={payment.id}>
                <Td>{formatDate(payment.date)}</Td>
                <Td numeric tone="paid">{formatMoney(payment.amount)}</Td>
                {canManage && (
                  <ActionsCell>
                    <RowActions
                      subject="платёж"
                      onEdit={() => setEditingPayment(payment)}
                      onDelete={() => setDeletingPayment(payment)}
                    />
                  </ActionsCell>
                )}
              </Row>
            ))}
          </tbody>
        </Table>
      )}

      {reportOpen && <ClientReportDialog client={client} onClose={() => setReportOpen(false)} />}

      {editOpen && <EditClientDialog client={client} onClose={() => setEditOpen(false)} />}

      {deleteOpen && (
        <ConfirmDeleteDialog
          title="Удалить клиента?"
          consequence={`Продажи и платежи клиента останутся в истории — в списке продаж они будут без имени. Долг ${formatMoney(
            balance.loan,
          )} перестанет отображаться, но записи о нём никуда не денутся.`}
          onConfirm={async () => {
            await clients.removeClient(client.id);
            backToClients();
          }}
          onClose={() => setDeleteOpen(false)}
        >
          {client.name} — {client.phone}
        </ConfirmDeleteDialog>
      )}

      {editingSale && <EditSaleDialog sale={editingSale} onClose={() => setEditingSale(null)} />}

      {deletingSale && (
        <ConfirmDeleteDialog
          title="Удалить продажу?"
          consequence="Товары вернутся на склад, а долг клиента уменьшится на сумму продажи."
          onConfirm={async () => {
            await sales.removeSale(deletingSale.id);
            setDeletingSale(null);
          }}
          onClose={() => setDeletingSale(null)}
        >
          {formatDate(deletingSale.date)} · {deletingSale.items.length} поз. ·{' '}
          {formatMoney(saleTotal(deletingSale))}
        </ConfirmDeleteDialog>
      )}

      {editingPayment && (
        <EditPaymentDialog payment={editingPayment} onClose={() => setEditingPayment(null)} />
      )}

      {deletingPayment && (
        <ConfirmDeleteDialog
          title="Удалить платёж?"
          consequence={`Долг клиента вырастет на ${formatMoney(deletingPayment.amount)}.`}
          onConfirm={async () => {
            await clients.removePayment(deletingPayment.id);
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

export default observer(ClientDetail);
