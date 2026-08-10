import { observer } from 'mobx-react-lite';
import { useEffect, useState } from 'react';
import { LuPlus, LuSearch } from 'react-icons/lu';
import { useNavigate } from 'react-router';

import ConfirmDeleteDialog from '../../features/ConfirmDeleteDialog/ConfirmDeleteDialog.tsx';
import StaffDialog from '../../features/StaffDialog/StaffDialog.tsx';
import type { Staff as StaffMember, StaffSortKey } from '../../shared/api/index.ts';
import { formatMoney } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Card from '../../shared/ui/Card/Card.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import PageHeader from '../../shared/ui/PageHeader/PageHeader.tsx';
import Pagination from '../../shared/ui/Pagination/Pagination.tsx';
import RowActions, { ActionsCell, ActionsHeader } from '../../shared/ui/RowActions/RowActions.tsx';
import Select from '../../shared/ui/Select/Select.tsx';
import Table, { EmptyRow, Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import Tag from '../../shared/ui/Tag/Tag.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './Staff.module.css';

/**
 * Sort presets, as one control rather than a key and a direction.
 *
 * «Больше всех потратил» is a question; "expenses_total, descending" is a
 * database clause. The pairs are spelled out so the `value` splits back into a
 * key and an order the store understands.
 */
const SORTS: { value: `${StaffSortKey}:${'asc' | 'desc'}`; label: string }[] = [
  { value: 'full_name:asc', label: 'По имени' },
  { value: 'expenses_total:desc', label: 'Больше всех потратил' },
  { value: 'expenses_total:asc', label: 'Меньше всех потратил' },
  { value: 'created_at:desc', label: 'Сначала новые' },
];

function parseSort(value: string): [StaffSortKey, 'asc' | 'desc'] {
  const [sort, order] = value.split(':');
  return [sort as StaffSortKey, order === 'desc' ? 'desc' : 'asc'];
}

/**
 * Who works here, and what each of them has spent.
 *
 * Staff are not users: this is "whose spending we track", not "who may sign in".
 * The two overlap without either containing the other — a driver has a record
 * here and no login — so nothing on this page tries to resolve one from the
 * other.
 *
 * Server-paginated and server-sorted: the list grows without bound and
 * `expenses_total` is derived per row, so every filter is a request rather than
 * something computed over a local copy.
 */
function Staff() {
  const { auth, staff } = useStore();
  const navigate = useNavigate();
  const [addOpen, setAddOpen] = useState(false);
  const [editing, setEditing] = useState<StaffMember | null>(null);
  const [deleting, setDeleting] = useState<StaffMember | null>(null);

  const canManage = auth.isRoot;
  // Creating a staff member is administrative — reference data that expenses
  // hang off — so it is root_admin only, unlike recording an expense.
  const canCreate = auth.user?.role === 'root_admin';

  useEffect(() => {
    void staff.load();
  }, [staff]);

  const reload = () => void staff.load();

  return (
    <>
      <PageHeader
        title="Сотрудники"
        actions={
          canCreate ? (
            <Button type="primary" onClick={() => setAddOpen(true)}>
              <Icon glyph={LuPlus} size={16} strokeWidth={2} />
              Добавить сотрудника
            </Button>
          ) : undefined
        }
      />

      <Card className={styles.filters}>
        <div className={styles.searchField}>
          <Icon glyph={LuSearch} size={16} />
          <Input
            type="search"
            dense
            aria-label="Поиск по имени, должности или телефону"
            placeholder="Имя, должность или телефон…"
            value={staff.search}
            onChange={(event) => {
              staff.setSearch(event.target.value);
              reload();
            }}
          />
        </div>

        <Select
          dense
          aria-label="Статус"
          className={styles.filterControl}
          options={[
            { value: '', label: 'Все' },
            { value: 'active', label: 'Работают' },
            { value: 'inactive', label: 'Не работают' },
          ]}
          value={staff.activeOnly === undefined ? '' : staff.activeOnly ? 'active' : 'inactive'}
          onChange={(event) => {
            const value = event.target.value;
            staff.setActiveOnly(value === '' ? undefined : value === 'active');
            reload();
          }}
        />

        <Select
          dense
          aria-label="Сортировка"
          className={styles.filterControl}
          options={SORTS}
          value={`${staff.sort}:${staff.order}`}
          onChange={(event) => {
            staff.setSort(...parseSort(event.target.value));
            reload();
          }}
        />
      </Card>

      {staff.error && <FormError>{staff.error}</FormError>}

      <Table>
        <thead>
          <tr>
            <Th>Имя</Th>
            <Th>Должность</Th>
            <Th>Телефон</Th>
            <Th numeric>Расходов</Th>
            <Th numeric>Потрачено</Th>
            {canManage && <ActionsHeader />}
          </tr>
        </thead>
        <tbody>
          {staff.rows.length === 0 ? (
            <EmptyRow colSpan={canManage ? 6 : 5}>
              {staff.loading
                ? 'Загрузка…'
                : staff.search
                  ? 'Никого не найдено.'
                  : 'Сотрудников пока нет.'}
            </EmptyRow>
          ) : (
            staff.rows.map((person) => (
              <Row
                key={person.id}
                // Straight to their spending — the question this list raises.
                onClick={() => void navigate(routes.staffExpenses(person.id))}
              >
                <Td name>
                  {person.full_name}
                  {!person.is_active && (
                    <Tag className={styles.inactiveTag}>не работает</Tag>
                  )}
                </Td>
                <Td>{person.position ?? '—'}</Td>
                <Td>{person.phone ?? '—'}</Td>
                <Td numeric>{person.expenses_count}</Td>
                <Td numeric>{formatMoney(person.expenses_total)}</Td>
                {canManage && (
                  <ActionsCell>
                    <RowActions
                      subject="сотрудника"
                      onEdit={() => setEditing(person)}
                      onDelete={() => setDeleting(person)}
                    />
                  </ActionsCell>
                )}
              </Row>
            ))
          )}
        </tbody>
      </Table>

      <Pagination meta={staff.meta} noun="сотрудников" onPage={(page) => {
        staff.setPage(page);
        reload();
      }} />

      {addOpen && <StaffDialog onClose={() => setAddOpen(false)} />}

      {editing && <StaffDialog person={editing} onClose={() => setEditing(null)} />}

      {deleting && (
        <ConfirmDeleteDialog
          title="Удалить сотрудника?"
          // The thing people assume wrongly, and it is the expensive assumption:
          // the money stays spent. A delete that quietly reduced the company's
          // expense total would be the most damaging kind of convenience.
          consequence={
            deleting.expenses_count > 0
              ? `Расходы на ${formatMoney(deleting.expenses_total)} останутся в отчётах — удаляется только сотрудник. Общая сумма расходов не изменится.`
              : undefined
          }
          onConfirm={async () => {
            await staff.removeStaff(deleting.id);
            setDeleting(null);
          }}
          onClose={() => setDeleting(null)}
        >
          {deleting.full_name}
          {deleting.position ? ` — ${deleting.position}` : ''}
        </ConfirmDeleteDialog>
      )}
    </>
  );
}

export default observer(Staff);
