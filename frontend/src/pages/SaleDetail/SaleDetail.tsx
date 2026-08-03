import { observer } from 'mobx-react-lite';
import { useNavigate, useParams } from 'react-router';

import { lineTotal, saleTotal, unpaidAtSale } from '../../shared/lib/calc.ts';
import { formatDate, formatMoney, formatQty } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import { BackLink } from '../../shared/ui/PageHeader/PageHeader.tsx';
import StatCard from '../../shared/ui/StatCard/StatCard.tsx';
import Table, { Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './SaleDetail.module.css';

/**
 * A sale, as recorded. There is no edit or delete: a sale that happened is a
 * fact, and correcting one is a new record (a payment, a return) rather than a
 * rewrite of history that the client's balance was already derived from.
 */
function SaleDetail() {
  const { sales, warehouse } = useStore();
  const { saleId } = useParams();
  const navigate = useNavigate();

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

      <h1>Продажа — {client?.name ?? 'Неизвестно'}</h1>
      <div className={styles.subtitle}>
        {formatDate(sale.date)} · {client?.phone ?? ''}
      </div>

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
    </>
  );
}

export default observer(SaleDetail);
