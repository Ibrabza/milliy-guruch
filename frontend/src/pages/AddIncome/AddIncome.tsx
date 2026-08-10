import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';

import AddSupplierDialog from '../../features/AddSupplierDialog/AddSupplierDialog.tsx';
import { describeError } from '../../shared/lib/errors.ts';
import { formatMoney, parseNumber, today } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Card from '../../shared/ui/Card/Card.tsx';
import Button from '../../shared/ui/Button/Button.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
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
  const { suppliers, warehouse } = useStore();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  // Pre-selected when arrived at from an item's page; blank from the warehouse.
  const presetItemId = searchParams.get('itemId') ?? '';
  const [itemId, setItemId] = useState(presetItemId);
  const [supplierId, setSupplierId] = useState('');
  const [qty, setQty] = useState('');
  const [price, setPrice] = useState('');
  const [paid, setPaid] = useState('');
  const [date, setDate] = useState(today());
  const [supplierDialogOpen, setSupplierDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const qtyValue = parseNumber(qty);
  const priceValue = parseNumber(price);
  const total = qtyValue * priceValue;
  // Capped at the total, as at the till: handing over more than the delivery is
  // worth does not create credit here — that is a payment against the balance,
  // and it has its own screen.
  const paidValue = Math.min(parseNumber(paid), total);
  const owed = Math.max(total - paidValue, 0);

  // The supplier is required by this form though the API takes it as optional:
  // a delivery with nobody attached counts towards no balance, so the debt it
  // creates would never be chased.
  const canSubmit =
    itemId !== '' && supplierId !== '' && qtyValue > 0 && priceValue >= 0 && !saving;

  const goBack = () =>
    void navigate(presetItemId ? routes.item(presetItemId) : routes.warehouse);

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      await warehouse.addIncome({
        itemId,
        qty: qtyValue,
        price: priceValue,
        date,
        supplierId,
        paidAtIncome: paidValue,
      });
      // The supplier's balance just moved, and it is the server's figure.
      void suppliers.load();
      // Land on the item so the new stock level and price are visible at once.
      void navigate(routes.item(itemId));
    } catch (cause) {
      setError(describeError(cause, 'Не удалось записать приход'));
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

        <Field label="Поставщик">
          {(id) => (
            <div className={styles.supplierRow}>
              <Select
                id={id}
                placeholder="Выберите поставщика…"
                options={suppliers.supplierOptions}
                value={supplierId}
                onChange={(event) => setSupplierId(event.target.value)}
              />
              <Button
                type="secondary"
                text="+"
                className={styles.addSupplier}
                aria-label="Добавить поставщика"
                onClick={() => setSupplierDialogOpen(true)}
              />
            </div>
          )}
        </Field>

        <div className={styles.pair}>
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
          <Field label="Оплачено сейчас">
            {(id) => <MoneyInput id={id} value={paid} onValueChange={setPaid} />}
          </Field>
        </div>

        <div className={styles.total}>
          <span className={styles.totalLabel}>Итого</span>
          <span className={styles.totalValue}>{formatMoney(total)}</span>
        </div>

        <div className={styles.owedLine}>
          <span className={styles.totalLabel}>Останется долг поставщику</span>
          <span className={styles.owedValue}>{formatMoney(owed)}</span>
        </div>

        {error && <FormError>{error}</FormError>}

        <Button
          type="primary"
          block
          text={saving ? 'Сохранение…' : 'Записать приход'}
          disabled={!canSubmit}
          onClick={() => void submit()}
        />
      </Card>

      {supplierDialogOpen && (
        <AddSupplierDialog
          onClose={() => setSupplierDialogOpen(false)}
          onCreated={(newSupplierId) => setSupplierId(newSupplierId)}
        />
      )}
    </>
  );
}

export default observer(AddIncome);
