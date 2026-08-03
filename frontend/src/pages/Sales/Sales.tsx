import { observer } from 'mobx-react-lite';
import { LuPlus } from 'react-icons/lu';
import { useNavigate } from 'react-router';

import { saleTotal } from '../../shared/lib/calc.ts';
import { formatDate, formatMoney } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import PageHeader from '../../shared/ui/PageHeader/PageHeader.tsx';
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
  const { sales } = useStore();
  const navigate = useNavigate();

  return (
    <>
      <PageHeader
        title="Продажи"
        actions={
          <Button type="primary" onClick={() => void navigate(routes.newSale)}>
            <Icon glyph={LuPlus} size={16} strokeWidth={2} />
            Новая продажа
          </Button>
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
          </tr>
        </thead>
        <tbody>
          {sales.sortedSales.length === 0 ? (
            <EmptyRow colSpan={5}>Продаж пока нет.</EmptyRow>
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
                </Row>
              );
            })
          )}
        </tbody>
      </Table>
    </>
  );
}

export default observer(Sales);
