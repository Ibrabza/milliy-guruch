import { useState } from 'react';

import type { Client } from '../../shared/api/types.ts';
import { describeError } from '../../shared/lib/errors.ts';
import { isCompletePhone } from '../../shared/lib/phone.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import PhoneInput from '../../shared/ui/PhoneInput/PhoneInput.tsx';
import { useStore } from '../../stores/useStore.ts';

/**
 * A client's contact details — a misspelled name, a number that has changed.
 *
 * Their money is untouched by this: the balance is derived from their sales and
 * payments, so correcting who they are cannot alter what they owe.
 */
export default function EditClientDialog({
  client,
  onClose,
}: {
  client: Client;
  onClose: () => void;
}) {
  const { clients } = useStore();
  const [name, setName] = useState(client.name);
  const [phone, setPhone] = useState(client.phone);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSubmit = name.trim().length > 0 && isCompletePhone(phone) && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      await clients.updateClient(client.id, { name: name.trim(), phone: phone.trim() });
      onClose();
    } catch (cause) {
      setError(describeError(cause, 'Не удалось сохранить клиента'));
      setSaving(false);
    }
  };

  return (
    <Dialog
      title="Редактировать клиента"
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
      {error && <FormError>{error}</FormError>}
    </Dialog>
  );
}
