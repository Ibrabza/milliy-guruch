import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { LuPlus } from 'react-icons/lu';
import { useNavigate } from 'react-router';

import AddItemDialog from '../../features/AddItemDialog/AddItemDialog.tsx';
import { itemTotalValue } from '../../shared/lib/calc.ts';
import { formatMoney, formatQty } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Card from '../../shared/ui/Card/Card.tsx';
import Button from '../../shared/ui/Button/Button.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import PageHeader from '../../shared/ui/PageHeader/PageHeader.tsx';
import Table, { EmptyRow, Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import Tag from '../../shared/ui/Tag/Tag.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './Warehouse.module.css';

function Warehouse() {
  const { warehouse } = useStore();
  const navigate = useNavigate();
  const [addItemOpen, setAddItemOpen] = useState(false);

  return (
    <>
      <PageHeader
        title="Склад"
        actions={
          <>
            <Button type="secondary" onClick={() => setAddItemOpen(true)}>
              <Icon glyph={LuPlus} size={16} strokeWidth={2} />
              Добавить товар
            </Button>
            <Button type="primary" onClick={() => void navigate(routes.addIncome())}>
              <Icon glyph={LuPlus} size={16} strokeWidth={2} />
              Добавить приход
            </Button>
          </>
        }
      />

      {warehouse.hasLowStock && (
        <>
          <h6 className={styles.lowStockHeading}>Заканчивается</h6>
          <div className={styles.lowStockStrip}>
            {warehouse.lowStockItems.map((item) => (
              <Card key={item.id} className={styles.lowStockCard}>
                <Tag tone="warn">МАЛО</Tag>
                <div className={styles.lowStockName}>{item.name}</div>
                <div className={styles.lowStockQty}>
                  осталось {formatQty(item.quantity, item.unit)}
                </div>
                <div className={styles.lowStockMin}>мин. {formatQty(item.minQty, item.unit)}</div>
              </Card>
            ))}
          </div>
        </>
      )}

      <Table>
        <thead>
          <tr>
            <Th>Товар</Th>
            <Th>Тип</Th>
            <Th numeric>Количество</Th>
            <Th numeric>Цена / ед.</Th>
            <Th numeric>Общая стоимость</Th>
          </tr>
        </thead>
        <tbody>
          {warehouse.sortedItems.length === 0 ? (
            <EmptyRow colSpan={5}>Товаров пока нет.</EmptyRow>
          ) : (
            warehouse.sortedItems.map((item) => (
              <Row key={item.id} onClick={() => void navigate(routes.item(item.id))}>
                <Td name>{item.name}</Td>
                <Td>
                  <Tag>{warehouse.typeName(item.typeId)}</Tag>
                </Td>
                <Td numeric>{formatQty(item.quantity, item.unit)}</Td>
                <Td numeric>{formatMoney(item.price)}</Td>
                <Td numeric>{formatMoney(itemTotalValue(item))}</Td>
              </Row>
            ))
          )}
        </tbody>
      </Table>

      {addItemOpen && <AddItemDialog onClose={() => setAddItemOpen(false)} />}
    </>
  );
}

export default observer(Warehouse);
