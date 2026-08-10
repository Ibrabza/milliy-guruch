import { observer } from 'mobx-react-lite';
import { useState } from 'react';

import type { Income, Item } from '../../shared/api/types.ts';
import { describeError } from '../../shared/lib/errors.ts';
import { formatMoney, formatQty, parseNumber } from '../../shared/lib/format.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import MoneyInput from '../../shared/ui/MoneyInput/MoneyInput.tsx';
import Select from '../../shared/ui/Select/Select.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './EditIncomeDialog.module.css';

interface IEditIncomeDialog {
  income: Income;
  /** The item it was delivered against — for the unit, and for the stock note. */
  item: Item;
  onClose: () => void;
}

/**
 * Corrects a delivery that was mistyped.
 *
 * Changing the quantity posts a stock correction, and the dialog says so before
 * it is saved: the delivery log and the number on the shelf are the same fact
 * recorded twice, and an edit that moved one without the other would leave no
 * way to tell which was right.
 *
 * Reducing it can be refused outright — the goods may already have been sold,
 * and the server will not drive stock negative to make the paperwork agree. The
 * shortfall is caught here where it can be shown against the figures, and by
 * the `409` behind it if the shelf moves while this dialog is open.
 */
function EditIncomeDialog({ income, item, onClose }: IEditIncomeDialog) {
  const { suppliers, warehouse } = useStore();
  const [qty, setQty] = useState(String(income.qty));
  const [price, setPrice] = useState(String(income.price));
  const [date, setDate] = useState(income.date);
  const [supplierId, setSupplierId] = useState(income.supplierId);
  const [paid, setPaid] = useState(String(income.paidAtIncome));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const qtyValue = parseNumber(qty);
  const priceValue = parseNumber(price);
  const paidValue = Math.min(parseNumber(paid), qtyValue * priceValue);
  const delta = qtyValue - income.qty;
  // Taking goods back needs them to still be there. Anything this delivery
  // brought that has since been sold cannot be withdrawn.
  const shortfall = delta < 0 ? Math.max(-delta - item.quantity, 0) : 0;
  const canSubmit =
    qty.trim() !== '' &&
    qtyValue > 0 &&
    priceValue >= 0 &&
    date !== '' &&
    supplierId !== '' &&
    shortfall === 0 &&
    !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      await warehouse.updateIncome(income.id, {
        qty: qtyValue,
        price: priceValue,
        date,
        supplierId,
        paidAtIncome: paidValue,
      });
      // Both the delivery's total and the money paid on arrival belong to a
      // supplier's balance, and changing the supplier moves both — so whatever
      // the server now says about them has to be re-read.
      void suppliers.load();
      onClose();
    } catch (cause) {
      setError(describeError(cause, 'Не удалось сохранить приход'));
      setSaving(false);
    }
  };

  return (
    <Dialog
      title="Редактировать приход"
      onClose={onClose}
      actions={
        <>
          <Button type="secondary" text="Отмена" disabled={saving} onClick={onClose} />
          <Button
            type="primary"
            text={saving ? 'Сохранение…' : 'Сохранить'}
            disabled={!canSubmit}
            onClick={() => void submit()}
          />
        </>
      }
    >
      <Field label={`Полученное количество, ${item.unit}`}>
        {(id) => (
          <Input
            id={id}
            type="number"
            min={0}
            numeric
            autoFocus
            value={qty}
            onChange={(event) => setQty(event.target.value)}
          />
        )}
      </Field>

      <Field label="Цена за единицу">
        {(id) => <MoneyInput id={id} value={price} onValueChange={setPrice} />}
      </Field>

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

      {/* Changing this moves the delivery *and* the money paid on arrival to
          the other supplier: booking a delivery against the wrong one
          overstates their debt and understates somebody else's. */}
      <Field label="Поставщик">
        {(id) => (
          <Select
            id={id}
            placeholder="Выберите поставщика…"
            options={suppliers.supplierOptions}
            value={supplierId}
            onChange={(event) => setSupplierId(event.target.value)}
          />
        )}
      </Field>

      <Field label="Оплачено при поставке">
        {(id) => <MoneyInput id={id} value={paid} onValueChange={setPaid} />}
      </Field>

      <div className={styles.summary}>
        <div className={styles.line}>
          <span className={styles.label}>Сумма прихода</span>
          <span className={styles.value}>{formatMoney(qtyValue * priceValue)}</span>
        </div>
        {delta !== 0 && shortfall === 0 && (
          <p className={styles.stock} role="status">
            Запас «{item.name}» изменится на {delta > 0 ? '+' : '−'}
            {formatQty(Math.abs(delta), item.unit)} — до{' '}
            {formatQty(item.quantity + delta, item.unit)}.
          </p>
        )}
        {shortfall > 0 && (
          <FormError>
            {`Нельзя уменьшить приход на ${formatQty(-delta, item.unit)}: на складе только ` +
              `${formatQty(item.quantity, item.unit)}, остальное уже продано. Не хватает ` +
              `${formatQty(shortfall, item.unit)}.`}
          </FormError>
        )}
        {error && <FormError>{error}</FormError>}
      </div>
    </Dialog>
  );
}

export default observer(EditIncomeDialog);
