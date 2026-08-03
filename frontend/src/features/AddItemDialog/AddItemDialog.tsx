import { observer } from 'mobx-react-lite';
import { useState } from 'react';

import type { Unit } from '../../shared/api/types.ts';
import { UNITS } from '../../shared/api/types.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import Select from '../../shared/ui/Select/Select.tsx';
import { useStore } from '../../stores/useStore.ts';
import AddTypeDialog from '../AddTypeDialog/AddTypeDialog.tsx';
import styles from './AddItemDialog.module.css';

const UNIT_OPTIONS = UNITS.map((unit) => ({ value: unit, label: unit }));

/**
 * Creates the item as a name, a type and a unit only.
 *
 * Stock, price and threshold are deliberately absent: they arrive by recording
 * an income and by editing the threshold, so there is no way to type in a
 * quantity that no delivery accounts for.
 */
function AddItemDialog({ onClose }: { onClose: () => void }) {
  const { warehouse } = useStore();
  const [name, setName] = useState('');
  const [typeId, setTypeId] = useState('');
  const [unit, setUnit] = useState<Unit>('кг');
  const [typeDialogOpen, setTypeDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const canSubmit = name.trim().length > 0 && typeId !== '' && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      await warehouse.addItem({ name: name.trim(), typeId, unit });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Dialog
        title="Добавить товар"
        onClose={onClose}
        actions={
          <>
            <Button type="secondary" text="Отмена" onClick={onClose} />
            <Button
              type="primary"
              text="Добавить"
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
            <div className={styles.typeRow}>
              <Select
                id={id}
                placeholder="Выберите тип…"
                options={warehouse.itemTypeOptions}
                value={typeId}
                onChange={(event) => setTypeId(event.target.value)}
              />
              <Button
                type="secondary"
                text="+"
                className={styles.addType}
                aria-label="Добавить тип товара"
                onClick={() => setTypeDialogOpen(true)}
              />
            </div>
          )}
        </Field>

        <Field label="Единица измерения">
          {(id) => (
            <Select
              id={id}
              options={UNIT_OPTIONS}
              value={unit}
              onChange={(event) => setUnit(event.target.value as Unit)}
            />
          )}
        </Field>
      </Dialog>

      {typeDialogOpen && (
        <AddTypeDialog
          onClose={() => setTypeDialogOpen(false)}
          onCreated={(newTypeId) => {
            // Selecting it here is the whole point of creating it mid-form.
            setTypeId(newTypeId);
            setTypeDialogOpen(false);
          }}
        />
      )}
    </>
  );
}

export default observer(AddItemDialog);
