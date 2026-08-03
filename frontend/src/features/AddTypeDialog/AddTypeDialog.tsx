import { useState } from 'react';

import type { Id } from '../../shared/api/types.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import { useStore } from '../../stores/useStore.ts';

interface IAddTypeDialog {
  onClose: () => void;
  /** Hands the new type back so the form that opened this can select it. */
  onCreated: (typeId: Id) => void;
}

/** Opened from inside the add-item dialog, on top of it. */
export default function AddTypeDialog({ onClose, onCreated }: IAddTypeDialog) {
  const { warehouse } = useStore();
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  const canSubmit = name.trim().length > 0 && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      const type = await warehouse.addItemType(name.trim());
      onCreated(type.id);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      narrow
      title="Добавить тип товара"
      onClose={onClose}
      actions={
        <>
          <Button type="secondary" text="Отмена" onClick={onClose} />
          <Button type="primary" text="Добавить" disabled={!canSubmit} onClick={() => void submit()} />
        </>
      }
    >
      <Field label="Название типа">
        {(id) => (
          <Input
            id={id}
            type="text"
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit();
            }}
          />
        )}
      </Field>
    </Dialog>
  );
}
