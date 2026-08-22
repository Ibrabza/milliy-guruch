import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { LuPlus, LuUpload } from 'react-icons/lu';
import { useNavigate } from 'react-router';

import AddClientDialog from '../../features/AddClientDialog/AddClientDialog.tsx';
import ConfirmDeleteDialog from '../../features/ConfirmDeleteDialog/ConfirmDeleteDialog.tsx';
import EditClientDialog from '../../features/EditClientDialog/EditClientDialog.tsx';
import ImportDialog from '../../features/ImportDialog/ImportDialog.tsx';
import type { Client } from '../../shared/api/types.ts';
import { describeError } from '../../shared/lib/errors.ts';
import { formatMoney, parseNumber } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Card from '../../shared/ui/Card/Card.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import MoneyInput from '../../shared/ui/MoneyInput/MoneyInput.tsx';
import PageHeader from '../../shared/ui/PageHeader/PageHeader.tsx';
import RowActions, { ActionsCell, ActionsHeader } from '../../shared/ui/RowActions/RowActions.tsx';
import StatCard from '../../shared/ui/StatCard/StatCard.tsx';
import Table, { EmptyRow, Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './Clients.module.css';

function Clients() {
  const { auth, clients } = useStore();
  const navigate = useNavigate();
  const [addOpen, setAddOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<Client | null>(null);
  const [deleting, setDeleting] = useState<Client | null>(null);
  // The typed cutline, kept as a string so a half-entered figure does not
  // reformat under the cursor. The store holds the number it means.
  const [cutline, setCutline] = useState(() =>
    clients.loanCutline > 0 ? String(clients.loanCutline) : '',
  );
  const [savingCutline, setSavingCutline] = useState(false);
  const [cutlineError, setCutlineError] = useState<string | null>(null);

  const canManage = auth.isRoot;
  const totals = clients.totals;
  // A column for the whole list, not per row: one client in credit earns it for
  // everybody, and nobody in credit means it is not drawn at all.
  const anyPrepaid = clients.prepaidCount > 0;

  // Saved on demand rather than as it is typed: the cutline is a request now,
  // and one per keystroke would be four requests on the way to «5000» — each
  // briefly repainting the list for everyone who reloads.
  const typedCutline = parseNumber(cutline);
  const cutlineChanged = typedCutline !== clients.loanCutline;

  const saveCutline = async () => {
    if (!cutlineChanged || savingCutline) return;
    setSavingCutline(true);
    setCutlineError(null);
    try {
      await clients.setLoanCutline(typedCutline);
    } catch (cause) {
      setCutlineError(describeError(cause, 'Не удалось сохранить порог'));
    } finally {
      setSavingCutline(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Клиенты"
        actions={
          <>
            {/* Root only: every import endpoint answers 403 without the
                permission, so the control is absent rather than disabled. */}
            {canManage && (
              <Button type="secondary" onClick={() => setImportOpen(true)}>
                <Icon glyph={LuUpload} size={16} strokeWidth={2} />
                Импорт из Excel
              </Button>
            )}
            <Button type="primary" onClick={() => setAddOpen(true)}>
              <Icon glyph={LuPlus} size={16} strokeWidth={2} />
              Добавить клиента
            </Button>
          </>
        }
      />

      {/* Debt first: it is the figure this page exists to watch. «Оплачено» is
          the lifetime total beside it, for the same reason the columns below
          carry both — one without the other invites reading a large debt as a
          bad client rather than a busy one. */}
      <div className={styles.stats}>
        <StatCard kicker="Общий долг" tone="loan" value={formatMoney(totals.loan)} />
        <StatCard kicker="Всего оплачено" tone="paid" value={formatMoney(totals.paid)} />
        {/* Beside the debt, never subtracted from it: one client's credit does
            not reduce another's, and netting the two would understate what is
            actually out there to collect. Hidden entirely when nobody is in
            credit, which is the ordinary case. */}
        {totals.prepayment > 0 && (
          <StatCard
            kicker="Предоплата клиентов"
            tone="credit"
            value={formatMoney(totals.prepayment)}
          />
        )}
        {clients.loanCutline > 0 && (
          <StatCard kicker="Превышают порог" value={String(clients.overCutlineCount)} />
        )}
      </div>

      {/* The cutline is a business-wide setting, so only a root user gets the
          field. Everyone else sees the figure that is in force when there is
          one — the red rows below need an explanation, and «почему Азиз
          красный» is not a question the list answers on its own. */}
      {canManage ? (
        <Card className={styles.cutline}>
          <div className={styles.cutlineField}>
            <label className={styles.cutlineLabel} htmlFor="loan-cutline">
              Порог долга
            </label>
            <MoneyInput
              id="loan-cutline"
              dense
              placeholder="не задан"
              value={cutline}
              onValueChange={setCutline}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void saveCutline();
              }}
            />
            <Button
              type="secondary"
              text={savingCutline ? 'Сохранение…' : 'Сохранить'}
              disabled={!cutlineChanged || savingCutline}
              onClick={() => void saveCutline()}
            />
          </div>
          <p className={styles.cutlineHint}>
            {clients.loanCutline > 0
              ? 'Клиенты с долгом выше порога выделены и подняты в начало списка. Порог общий для всех сотрудников.'
              : 'Укажите сумму, выше которой долг считается критическим. Такие клиенты будут выделены и подняты в начало списка.'}
          </p>
          {cutlineError && <FormError>{cutlineError}</FormError>}
        </Card>
      ) : (
        clients.loanCutline > 0 && (
          <Card className={styles.cutline}>
            <p className={styles.cutlineHint}>
              Клиенты с долгом выше {formatMoney(clients.loanCutline)} выделены и подняты в начало
              списка.
            </p>
          </Card>
        )
      )}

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
            {/* Its own column rather than sharing the debt's, so «Долг» is
                always in the same place and always a debt. Present only when
                somebody in the list is actually in credit — otherwise it is a
                column of blanks. */}
            {anyPrepaid && <Th numeric>Предоплата</Th>}
            {canManage && <ActionsHeader />}
          </tr>
        </thead>
        <tbody>
          {clients.rows.length === 0 ? (
            <EmptyRow colSpan={5 + (anyPrepaid ? 1 : 0) + (canManage ? 1 : 0)}>
              Клиентов пока нет.
            </EmptyRow>
          ) : (
            clients.rows.map(({ client, balance, overCutline }) => (
              <Row
                key={client.id}
                className={overCutline ? styles.overCutline : undefined}
                onClick={() => void navigate(routes.client(client.id))}
              >
                <Td name className={overCutline ? styles.flaggedName : undefined}>
                  {client.name}
                </Td>
                <Td>{client.phone}</Td>
                <Td numeric>{formatMoney(balance.totalSold)}</Td>
                <Td numeric tone="paid">
                  {formatMoney(balance.paid)}
                </Td>
                <Td numeric tone="loan">
                  {formatMoney(balance.loan)}
                </Td>
                {/* Left genuinely empty for a client who owes money: a blank
                    cell disappears from the stacked card on a phone, where
                    «Предоплата 0 сум» would be a line on every row. */}
                {anyPrepaid && (
                  <Td numeric tone="credit">
                    {balance.prepayment > 0 ? `+${formatMoney(balance.prepayment)}` : ''}
                  </Td>
                )}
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

      {importOpen && <ImportDialog kinds={['clients']} onClose={() => setImportOpen(false)} />}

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
