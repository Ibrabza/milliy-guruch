import { useState } from 'react';

import type { Item } from '../../shared/api/types.ts';
import { parseNumber } from '../../shared/lib/format.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import { useStore } from '../../stores/useStore.ts';

/**
 * The threshold is the only editable field on an item.
 *
 * Name, type and unit are what the item *is*; stock and price are consequences
 * of deliveries and sales. The threshold is the one number that is purely a
 * judgement call, so it is the one this dialog exposes.
 */
export default function EditItemDialog({ item, onClose }: { item: Item; onClose: () => void }) {
  const { warehouse } = useStore();
  const [minQty, setMinQty] = useState(String(item.minQty));
  const [saving, setSaving] = useState(false);

  const value = parseNumber(minQty);
  const canSubmit = minQty.trim() !== '' && value >= 0 && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      await warehouse.setMinQty(item.id, value);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      narrow
      title="Редактировать товар"
      description="Укажите минимальное количество, при котором товар считается заканчивающимся."
      onClose={onClose}
      actions={
        <>
          <Button type="secondary" text="Отмена" onClick={onClose} />
          <Button type="primary" text="Сохранить" disabled={!canSubmit} onClick={() => void submit()} />
        </>
      }
    >
      <Field label="Минимальный порог">
        {(id) => (
          <Input
            id={id}
            type="number"
            min={0}
            numeric
            autoFocus
            value={minQty}
            onChange={(event) => setMinQty(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit();
            }}
          />
        )}
      </Field>
    </Dialog>
  );
}
