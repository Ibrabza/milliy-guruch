import { useState } from 'react';

import type { Id } from '../../shared/api/types.ts';
import { describeError } from '../../shared/lib/errors.ts';
import { isCompletePhone } from '../../shared/lib/phone.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import PhoneInput from '../../shared/ui/PhoneInput/PhoneInput.tsx';
import { useStore } from '../../stores/useStore.ts';

interface IAddSupplierDialog {
  onClose: () => void;
  /**
   * Called with the new supplier's id — the delivery form uses it to select the
   * supplier just created, so adding one mid-delivery costs no extra step.
   */
  onCreated?: (supplierId: Id) => void;
}

/**
 * Two fields, exactly like a client. The code every document prints
 * (`SUP-000001`) is generated server-side: the counter has no article number in
 * mind, and asking for one would produce collisions and typos.
 */
export default function AddSupplierDialog({ onClose, onCreated }: IAddSupplierDialog) {
  const { suppliers } = useStore();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSubmit = name.trim().length > 0 && isCompletePhone(phone) && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      const supplier = await suppliers.addSupplier({ name: name.trim(), phone: phone.trim() });
      onCreated?.(supplier.id);
      onClose();
    } catch (cause) {
      setError(describeError(cause, 'Не удалось добавить поставщика'));
      setSaving(false);
    }
  };

  return (
    <Dialog
      title="Добавить поставщика"
      onClose={onClose}
      actions={
        <>
          <Button type="secondary" text="Отмена" disabled={saving} onClick={onClose} />
          <Button
            type="primary"
            text={saving ? 'Сохранение…' : 'Добавить'}
            disabled={!canSubmit}
            onClick={() => void submit()}
          />
        </>
      }
    >
      <Field label="Название">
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
