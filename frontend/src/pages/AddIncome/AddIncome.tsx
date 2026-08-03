import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';

import { formatMoney, parseNumber, today } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Card from '../../shared/ui/Card/Card.tsx';
import Button from '../../shared/ui/Button/Button.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import MoneyInput from '../../shared/ui/MoneyInput/MoneyInput.tsx';
import { BackLink } from '../../shared/ui/PageHeader/PageHeader.tsx';
import Select from '../../shared/ui/Select/Select.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './AddIncome.module.css';

/**
 * Recording a delivery.
 *
 * A page rather than a dialog because it is the screen a warehouse hand stands
 * on while unloading, and because it can be reached both from the warehouse and
 * from a single item — which is what the `itemId` query parameter carries.
 */
function AddIncome() {
  const { warehouse } = useStore();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  // Pre-selected when arrived at from an item's page; blank from the warehouse.
  const presetItemId = searchParams.get('itemId') ?? '';
  const [itemId, setItemId] = useState(presetItemId);
  const [qty, setQty] = useState('');
  const [price, setPrice] = useState('');
  const [date, setDate] = useState(today());
  const [saving, setSaving] = useState(false);

  const qtyValue = parseNumber(qty);
  const priceValue = parseNumber(price);
  const total = qtyValue * priceValue;
  const canSubmit = itemId !== '' && qtyValue > 0 && priceValue >= 0 && !saving;

  const goBack = () =>
    void navigate(presetItemId ? routes.item(presetItemId) : routes.warehouse);

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      await warehouse.addIncome({ itemId, qty: qtyValue, price: priceValue, date });
      // Land on the item so the new stock level and price are visible at once.
      void navigate(routes.item(itemId));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <BackLink label="Назад" onClick={goBack} />
      <h1>Добавить приход</h1>

      <Card className={styles.form}>
        <Field label="Товар">
          {(id) => (
            <Select
              id={id}
              placeholder="Выберите товар…"
              options={warehouse.itemOptions}
              value={itemId}
              onChange={(event) => setItemId(event.target.value)}
            />
          )}
        </Field>

        <div className={styles.pair}>
          <Field label="Полученное количество">
            {(id) => (
              <Input
                id={id}
                type="number"
                min={0}
                numeric
                value={qty}
                onChange={(event) => setQty(event.target.value)}
              />
            )}
          </Field>
          <Field label="Цена за единицу">
            {(id) => <MoneyInput id={id} value={price} onValueChange={setPrice} />}
          </Field>
        </div>

        <Field label="Дата">
          {(id) => (
            <Input
              id={id}
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          )}
        </Field>

        <div className={styles.total}>
          <span className={styles.totalLabel}>Итого</span>
          <span className={styles.totalValue}>{formatMoney(total)}</span>
        </div>

        <Button
          type="primary"
          block
          text="Записать приход"
          disabled={!canSubmit}
          onClick={() => void submit()}
        />
      </Card>
    </>
  );
}

export default observer(AddIncome);
