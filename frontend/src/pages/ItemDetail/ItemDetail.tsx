import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { LuPencil, LuPlus } from 'react-icons/lu';
import { useNavigate, useParams } from 'react-router';

import EditItemDialog from '../../features/EditItemDialog/EditItemDialog.tsx';
import { isLowStock, itemTotalValue } from '../../shared/lib/calc.ts';
import { formatDate, formatMoney, formatQty } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import PageHeader, { BackLink, SectionTitle } from '../../shared/ui/PageHeader/PageHeader.tsx';
import StatCard from '../../shared/ui/StatCard/StatCard.tsx';
import Table, { Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import Tag from '../../shared/ui/Tag/Tag.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './ItemDetail.module.css';

function ItemDetail() {
  const { warehouse } = useStore();
  const { itemId } = useParams();
  const navigate = useNavigate();
  const [editOpen, setEditOpen] = useState(false);

  const item = warehouse.itemById(itemId);

  if (!item) {
    return (
      <>
        <BackLink label="Назад на склад" onClick={() => void navigate(routes.warehouse)} />
        <p className={styles.empty}>Товар не найден.</p>
      </>
    );
  }

  const incomes = warehouse.incomesForItem(item.id);

  return (
    <>
      <BackLink label="Назад на склад" onClick={() => void navigate(routes.warehouse)} />

      <PageHeader
        title={item.name}
        badge={isLowStock(item) ? <Tag tone="warn" large>МАЛО</Tag> : undefined}
        actions={
          <>
            <Button type="secondary" onClick={() => setEditOpen(true)}>
              <Icon glyph={LuPencil} size={14} />
              Редактировать
            </Button>
            <Button type="primary" onClick={() => void navigate(routes.addIncome(item.id))}>
              <Icon glyph={LuPlus} size={16} strokeWidth={2} />
              Добавить приход
            </Button>
          </>
        }
        subtitle={
          <Tag className={styles.typeTag}>{warehouse.typeName(item.typeId)}</Tag>
        }
      />

      <div className={styles.stats}>
        <StatCard kicker="Текущий запас" value={formatQty(item.quantity, item.unit)} />
        <StatCard kicker="Минимальный порог" value={formatQty(item.minQty, item.unit)} />
        <StatCard kicker="Цена / ед." value={formatMoney(item.price)} />
        <StatCard kicker="Общая стоимость" value={formatMoney(itemTotalValue(item))} />
      </div>

      <SectionTitle>История прихода</SectionTitle>
      {incomes.length === 0 ? (
        <p className={styles.empty}>Приходов пока не было.</p>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Дата</Th>
              <Th numeric>Получено</Th>
              <Th numeric>Цена / ед.</Th>
              <Th numeric>Оплачено всего</Th>
            </tr>
          </thead>
          <tbody>
            {incomes.map((income) => (
              <Row key={income.id}>
                <Td>{formatDate(income.date)}</Td>
                <Td numeric>{formatQty(income.qty, item.unit)}</Td>
                <Td numeric>{formatMoney(income.price)}</Td>
                <Td numeric>{formatMoney(income.qty * income.price)}</Td>
              </Row>
            ))}
          </tbody>
        </Table>
      )}

      {editOpen && <EditItemDialog item={item} onClose={() => setEditOpen(false)} />}
    </>
  );
}

export default observer(ItemDetail);
