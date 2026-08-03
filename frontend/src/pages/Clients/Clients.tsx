import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { LuPlus } from 'react-icons/lu';
import { useNavigate } from 'react-router';

import AddClientDialog from '../../features/AddClientDialog/AddClientDialog.tsx';
import { formatMoney } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import PageHeader from '../../shared/ui/PageHeader/PageHeader.tsx';
import Table, { EmptyRow, Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import { useStore } from '../../stores/useStore.ts';

function Clients() {
  const { clients } = useStore();
  const navigate = useNavigate();
  const [addOpen, setAddOpen] = useState(false);

  return (
    <>
      <PageHeader
        title="Клиенты"
        actions={
          <Button type="primary" onClick={() => setAddOpen(true)}>
            <Icon glyph={LuPlus} size={16} strokeWidth={2} />
            Добавить клиента
          </Button>
        }
      />

      <Table>
        <thead>
          <tr>
            <Th>Имя</Th>
            <Th>Телефон</Th>
            {/* All three, in the order they relate: billed, of which paid, so
                still owed. «Долг» beside «Оплачено» alone invited reading the
                second as payment towards the first, when it is the lifetime
                total and the row gave no way to tell. */}
            <Th numeric>Продано на</Th>
            <Th numeric>Оплачено</Th>
            <Th numeric>Долг</Th>
          </tr>
        </thead>
        <tbody>
          {clients.rows.length === 0 ? (
            <EmptyRow colSpan={5}>Клиентов пока нет.</EmptyRow>
          ) : (
            clients.rows.map(({ client, balance }) => (
              <Row key={client.id} onClick={() => void navigate(routes.client(client.id))}>
                <Td name>{client.name}</Td>
                <Td>{client.phone}</Td>
                <Td numeric>{formatMoney(balance.totalSold)}</Td>
                <Td numeric tone="paid">
                  {formatMoney(balance.paid)}
                </Td>
                <Td numeric tone="loan">
                  {formatMoney(balance.loan)}
                </Td>
              </Row>
            ))
          )}
        </tbody>
      </Table>

      {addOpen && <AddClientDialog onClose={() => setAddOpen(false)} />}
    </>
  );
}

export default observer(Clients);
