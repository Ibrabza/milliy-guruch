import { observer } from 'mobx-react-lite';
import { useState } from 'react';

import type { Item } from '../../shared/api/types.ts';
import { describeError } from '../../shared/lib/errors.ts';
import { formatQty, parseNumber } from '../../shared/lib/format.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import MoneyInput from '../../shared/ui/MoneyInput/MoneyInput.tsx';
import Select from '../../shared/ui/Select/Select.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './EditItemDialog.module.css';

/**
 * Everything about an item that may be corrected in place.
 *
 * Stock is absent: it is what the deliveries and sales add up to, and the way
 * to change it is to correct the delivery that was mistyped. The unit is absent
 * for a harder reason — see `UpdateItemInput`, and the note this dialog shows.
 * Price is here but is only ever a stopgap: the next delivery overwrites it.
 */
function EditItemDialog({ item, onClose }: { item: Item; onClose: () => void }) {
  const { warehouse } = useStore();
  const [name, setName] = useState(item.name);
  const [typeId, setTypeId] = useState(item.typeId);
  const [minQty, setMinQty] = useState(String(item.minQty));
  const [price, setPrice] = useState(String(item.price));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const threshold = parseNumber(minQty);
  const priceValue = parseNumber(price);
  const canSubmit =
    name.trim().length > 0 && typeId !== '' && minQty.trim() !== '' && threshold >= 0 && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      await warehouse.updateItem(item.id, {
        name: name.trim(),
        typeId,
        minQty: threshold,
        price: priceValue,
      });
      onClose();
    } catch (cause) {
      setError(describeError(cause, 'Не удалось сохранить товар'));
      setSaving(false);
    }
  };

  return (
    <Dialog
      title="Редактировать товар"
      description="Количество меняется приходами и продажами, а не здесь."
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
      <Field label="Название товара">
        {(id) => (
          <Input
            id={id}
            type="text"
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </Field>

      <Field label="Тип">
        {(id) => (
          <Select
            id={id}
            placeholder="Выберите тип…"
            options={warehouse.itemTypeOptions}
            value={typeId}
            onChange={(event) => setTypeId(event.target.value)}
          />
        )}
      </Field>

      <Field label={`Минимальный порог, ${item.unit}`}>
        {(id) => (
          <Input
            id={id}
            type="number"
            min={0}
            numeric
            value={minQty}
            onChange={(event) => setMinQty(event.target.value)}
          />
        )}
      </Field>

      <Field label="Цена / ед.">
        {(id) => (
          <MoneyInput
            id={id}
            value={price}
            onValueChange={setPrice}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit();
            }}
          />
        )}
      </Field>

      {/* Both of these are things people try and then file a bug about. Say it
          here, where the field they were looking for would have been. */}
      <p className={styles.note}>
        Цену перезапишет следующий приход — она считается ценой последней
        поставки. Единица измерения ({item.unit}) не меняется: в ней записаны все
        приходы и продажи товара, сейчас {formatQty(item.quantity, item.unit)} на
        складе. Если единица неверна, заведите новый товар.
      </p>

      {error && <FormError>{error}</FormError>}
    </Dialog>
  );
}

export default observer(EditItemDialog);
