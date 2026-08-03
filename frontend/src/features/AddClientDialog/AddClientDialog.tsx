import { useState } from 'react';

import type { Id } from '../../shared/api/types.ts';
import { isCompletePhone } from '../../shared/lib/phone.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import PhoneInput from '../../shared/ui/PhoneInput/PhoneInput.tsx';
import { useStore } from '../../stores/useStore.ts';

interface IAddClientDialog {
  onClose: () => void;
  /**
   * Called with the new client's id. The new-sale screen uses it to select the
   * client that was just created, so adding one mid-sale costs no extra step.
   */
  onCreated?: (clientId: Id) => void;
}

export default function AddClientDialog({ onClose, onCreated }: IAddClientDialog) {
  const { clients } = useStore();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);

  // A partially typed number is not a contact detail, and the mask means the
  // field is never blank once touched — so completeness is the real test.
  const canSubmit = name.trim().length > 0 && isCompletePhone(phone) && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      const client = await clients.addClient({ name: name.trim(), phone: phone.trim() });
      onCreated?.(client.id);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      title="Добавить клиента"
      onClose={onClose}
      actions={
        <>
          <Button type="secondary" text="Отмена" onClick={onClose} />
          <Button type="primary" text="Добавить" disabled={!canSubmit} onClick={() => void submit()} />
        </>
      }
    >
      <Field label="Имя">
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
      <Field label="Номер телефона">
        {(id) => (
          <PhoneInput
            id={id}
            value={phone}
            onValueChange={setPhone}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit();
            }}
          />
        )}
      </Field>
    </Dialog>
  );
}
