import { observer } from 'mobx-react-lite';
import { useEffect, useRef, useState } from 'react';
import { LuPlus, LuSearch } from 'react-icons/lu';
import { useSearchParams } from 'react-router';

import ConfirmDeleteDialog from '../../features/ConfirmDeleteDialog/ConfirmDeleteDialog.tsx';
import ExpenseDialog from '../../features/ExpenseDialog/ExpenseDialog.tsx';
import type { Expense, ExpenseSortKey } from '../../shared/api/index.ts';
import { formatDate, formatMoney } from '../../shared/lib/format.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Card from '../../shared/ui/Card/Card.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import PageHeader from '../../shared/ui/PageHeader/PageHeader.tsx';
import Pagination from '../../shared/ui/Pagination/Pagination.tsx';
import RowActions, { ActionsCell, ActionsHeader } from '../../shared/ui/RowActions/RowActions.tsx';
import Select from '../../shared/ui/Select/Select.tsx';
import StatCard from '../../shared/ui/StatCard/StatCard.tsx';
import Table, { EmptyRow, Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './Expenses.module.css';

/** Sort presets phrased as questions; the value splits into key and order. */
const SORTS: { value: `${ExpenseSortKey}:${'asc' | 'desc'}`; label: string }[] = [
  { value: 'spent_on:desc', label: 'Сначала новые' },
  { value: 'spent_on:asc', label: 'Сначала старые' },
  { value: 'amount:desc', label: 'Сначала крупные' },
  { value: 'amount:asc', label: 'Сначала мелкие' },
  { value: 'staff_name:asc', label: 'По сотруднику' },
];

function parseSort(value: string): [ExpenseSortKey, 'asc' | 'desc'] {
  const [sort, order] = value.split(':');
  return [sort as ExpenseSortKey, order === 'asc' ? 'asc' : 'desc'];
}

/**
 * Company spending, filtered.
 *
 * The headline figure is the server's `summary.total`, and that is the whole
 * point of the page: it covers **every expense matching the filters**, not the
 * rows on screen. Filter to one person and one month and it answers what they
 * spent that month — which is the only reason anybody applies those filters.
 * Summing the table would answer "page 2 of 7", which is not a question.
 */
function Expenses() {
  const { auth, expenses, staff } = useStore();
  const [searchParams, setSearchParams] = useSearchParams();
  const [addOpen, setAddOpen] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [deleting, setDeleting] = useState<Expense | null>(null);

  const canManage = auth.isRoot;
  const presetStaffId = searchParams.get('staffId') ?? '';

  /**
   * Arriving from a staff row pre-filters to that person.
   *
   * The preset is captured at mount, and the whole thing runs exactly once —
   * both guarded by refs, for two different reasons that would otherwise each
   * cost a duplicate request.
   *
   * Applying the filter clears the query parameter, which changes
   * `setSearchParams`' identity and re-runs this effect; without the guard that
   * is one load without the filter and a second with it. And React's
   * StrictMode deliberately invokes effects twice in development to surface
   * exactly this kind of non-idempotent mount work — a fetch is the textbook
   * case for pinning it rather than letting it double.
   *
   * The parameter is cleared because «Сбросить» must not be silently undone by
   * a query string the user can no longer see.
   */
  const preset = useRef(presetStaffId);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    if (preset.current) {
      expenses.setStaffId(preset.current);
      setSearchParams({}, { replace: true });
    }
    void expenses.load();
    // The staff list fills both the filter's picker and the dialog's.
    void staff.load();
  }, [expenses, staff, setSearchParams]);

  const reload = () => void expenses.load();

  return (
    <>
      <PageHeader
        title="Расходы"
        actions={
          <Button type="primary" onClick={() => setAddOpen(true)}>
            <Icon glyph={LuPlus} size={16} strokeWidth={2} />
            Добавить расход
          </Button>
        }
      />

      <div className={styles.stats}>
        <StatCard
          kicker={expenses.hasFilters ? 'Сумма по фильтру' : 'Всего расходов'}
          value={formatMoney(expenses.summary.total)}
        />
        <StatCard
          kicker={expenses.hasFilters ? 'Записей по фильтру' : 'Всего записей'}
          value={String(expenses.summary.count)}
        />
      </div>

      <Card className={styles.filters}>
        <div className={styles.searchField}>
          <Icon glyph={LuSearch} size={16} />
          <Input
            type="search"
            dense
            aria-label="Поиск по назначению, примечанию или сотруднику"
            placeholder="Назначение, примечание или сотрудник…"
            value={expenses.search}
            onChange={(event) => {
              expenses.setSearch(event.target.value);
              reload();
            }}
          />
        </div>

        <Select
          dense
          aria-label="Сотрудник"
          className={styles.filterControl}
          placeholder="Все сотрудники"
          options={staff.rows.map((person) => ({
            value: person.id,
            label: person.full_name,
          }))}
          value={expenses.staffId}
          onChange={(event) => {
            expenses.setStaffId(event.target.value);
            reload();
          }}
        />

        {/* Both ends inclusive, as the API reads them — 1–31 August includes
            both the 1st and the 31st. */}
        <Field label="С" className={styles.dateField}>
          {(id) => (
            <Input
              id={id}
              type="date"
              dense
              value={expenses.from}
              onChange={(event) => {
                expenses.setFrom(event.target.value);
                reload();
              }}
            />
          )}
        </Field>

        <Field label="По" className={styles.dateField}>
          {(id) => (
            <Input
              id={id}
              type="date"
              dense
              value={expenses.to}
              onChange={(event) => {
                expenses.setTo(event.target.value);
                reload();
              }}
            />
          )}
        </Field>

        <Select
          dense
          aria-label="Сортировка"
          className={styles.filterControl}
          options={SORTS}
          value={`${expenses.sort}:${expenses.order}`}
          onChange={(event) => {
            expenses.setSort(...parseSort(event.target.value));
            reload();
          }}
        />

        {expenses.hasFilters && (
          <Button
            type="secondary"
            text="Сбросить"
            onClick={() => {
              expenses.clearFilters();
              reload();
            }}
          />
        )}
      </Card>

      {expenses.error && <FormError>{expenses.error}</FormError>}

      <Table>
        <thead>
          <tr>
            <Th>Дата</Th>
            <Th>Сотрудник</Th>
            <Th>Назначение</Th>
            <Th>Примечание</Th>
            <Th numeric>Сумма</Th>
            {canManage && <ActionsHeader />}
          </tr>
        </thead>
        <tbody>
          {expenses.rows.length === 0 ? (
            <EmptyRow colSpan={canManage ? 6 : 5}>
              {expenses.loading
                ? 'Загрузка…'
                : expenses.hasFilters
                  ? 'По этим условиям расходов нет.'
                  : 'Расходов пока нет.'}
            </EmptyRow>
          ) : (
            expenses.rows.map((expense) => (
              <Row key={expense.id}>
                <Td>{formatDate(expense.spent_on)}</Td>
                <Td>{expense.staff_name}</Td>
                <Td name>{expense.title}</Td>
                <Td className={styles.note}>{expense.note ?? '—'}</Td>
                <Td numeric>{formatMoney(expense.amount)}</Td>
                {canManage && (
                  <ActionsCell>
                    <RowActions
                      subject="расход"
                      onEdit={() => setEditing(expense)}
                      onDelete={() => setDeleting(expense)}
                    />
                  </ActionsCell>
                )}
              </Row>
            ))
          )}
        </tbody>
      </Table>

      <Pagination
        meta={expenses.meta}
        noun="расходов"
        onPage={(page) => {
          expenses.setPage(page);
          reload();
        }}
      />

      {addOpen && <ExpenseDialog onClose={() => setAddOpen(false)} />}

      {editing && <ExpenseDialog expense={editing} onClose={() => setEditing(null)} />}

      {deleting && (
        <ConfirmDeleteDialog
          title="Удалить расход?"
          consequence={`Общая сумма расходов уменьшится на ${formatMoney(deleting.amount)}.`}
          onConfirm={async () => {
            await expenses.removeExpense(deleting.id);
            void staff.load();
            setDeleting(null);
          }}
          onClose={() => setDeleting(null)}
        >
          {formatDate(deleting.spent_on)} · {deleting.staff_name} · {deleting.title} ·{' '}
          {formatMoney(deleting.amount)}
        </ConfirmDeleteDialog>
      )}
    </>
  );
}

export default observer(Expenses);
