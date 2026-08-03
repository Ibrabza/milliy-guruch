import { observer } from 'mobx-react-lite';
import { LuWallet } from 'react-icons/lu';
import { useNavigate, useParams } from 'react-router';

import { saleTotal } from '../../shared/lib/calc.ts';
import { formatDate, formatMoney } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import PageHeader, { BackLink, SectionTitle } from '../../shared/ui/PageHeader/PageHeader.tsx';
import StatCard from '../../shared/ui/StatCard/StatCard.tsx';
import Table, { Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './ClientDetail.module.css';

function ClientDetail() {
  const { clients } = useStore();
  const { clientId } = useParams();
  const navigate = useNavigate();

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
          <Button type="primary" onClick={() => void navigate(routes.recordPayment(client.id))}>
            <Icon glyph={LuWallet} size={18} />
            Внести оплату
          </Button>
        }
      />

      <div className={styles.stats}>
        <StatCard kicker="Долг" tone="loan" value={formatMoney(balance.loan)} />
        <StatCard kicker="Оплачено" tone="paid" value={formatMoney(balance.paid)} />
      </div>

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
            </tr>
          </thead>
          <tbody>
            {clientPayments.map((payment) => (
              <Row key={payment.id}>
                <Td>{formatDate(payment.date)}</Td>
                <Td numeric tone="paid">{formatMoney(payment.amount)}</Td>
              </Row>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}

export default observer(ClientDetail);
