import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { LuPlus } from 'react-icons/lu';
import { useNavigate } from 'react-router';

import AddClientDialog from '../../features/AddClientDialog/AddClientDialog.tsx';
import ConfirmDeleteDialog from '../../features/ConfirmDeleteDialog/ConfirmDeleteDialog.tsx';
import EditClientDialog from '../../features/EditClientDialog/EditClientDialog.tsx';
import type { Client } from '../../shared/api/types.ts';
import { formatMoney } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import PageHeader from '../../shared/ui/PageHeader/PageHeader.tsx';
import RowActions, { ActionsCell, ActionsHeader } from '../../shared/ui/RowActions/RowActions.tsx';
import Table, { EmptyRow, Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import { useStore } from '../../stores/useStore.ts';

function Clients() {
  const { auth, clients } = useStore();
  const navigate = useNavigate();
  const [addOpen, setAddOpen] = useState(false);
  const [editing, setEditing] = useState<Client | null>(null);
  const [deleting, setDeleting] = useState<Client | null>(null);

  const canManage = auth.isRoot;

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
            {canManage && <ActionsHeader />}
          </tr>
        </thead>
        <tbody>
          {clients.rows.length === 0 ? (
            <EmptyRow colSpan={canManage ? 6 : 5}>Клиентов пока нет.</EmptyRow>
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
                {canManage && (
                  <ActionsCell>
                    <RowActions
                      subject="клиента"
                      onEdit={() => setEditing(client)}
                      onDelete={() => setDeleting(client)}
                    />
                  </ActionsCell>
                )}
              </Row>
            ))
          )}
        </tbody>
      </Table>

      {addOpen && <AddClientDialog onClose={() => setAddOpen(false)} />}

      {editing && <EditClientDialog client={editing} onClose={() => setEditing(null)} />}

      {deleting && (
        <ConfirmDeleteDialog
          title="Удалить клиента?"
          // The debt is what makes someone stop and check, and the fate of the
          // sales is the thing most people assume wrongly: they stay. The
          // server keeps them so the documents still resolve — only the client
          // disappears, and their past sales lose the name at the top.
          consequence={`Продажи и платежи клиента останутся в истории — в списке продаж они будут без имени. Долг ${formatMoney(
            clients.balanceFor(deleting.id).loan,
          )} перестанет отображаться, но записи о нём никуда не денутся.`}
          onConfirm={async () => {
            await clients.removeClient(deleting.id);
            setDeleting(null);
          }}
          onClose={() => setDeleting(null)}
        >
          {deleting.name} — {deleting.phone}
        </ConfirmDeleteDialog>
      )}
    </>
  );
}

export default observer(Clients);
