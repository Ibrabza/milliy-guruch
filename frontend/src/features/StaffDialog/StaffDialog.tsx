import { useState } from 'react';

import type { Staff } from '../../shared/api/index.ts';
import { describeError } from '../../shared/lib/errors.ts';
import { isCompletePhone } from '../../shared/lib/phone.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import PhoneInput from '../../shared/ui/PhoneInput/PhoneInput.tsx';
import Select from '../../shared/ui/Select/Select.tsx';
import { useStore } from '../../stores/useStore.ts';

/**
 * Adding and editing a staff member, in one dialog.
 *
 * The two forms differ by one field — whether the person still works here,
 * which is meaningless at the moment of creation — so they are the same
 * component rather than two that would drift apart.
 *
 * `position` and `phone` are optional. An emptied field is sent as an explicit
 * `null` rather than `''`: the API distinguishes "clear this" from "leave it
 * alone", and an empty string would be stored as a position of nothing.
 */
export default function StaffDialog({
  person,
  onClose,
}: {
  /** Absent when adding. */
  person?: Staff;
  onClose: () => void;
}) {
  const { staff } = useStore();
  const editing = person !== undefined;

  const [fullName, setFullName] = useState(person?.full_name ?? '');
  const [position, setPosition] = useState(person?.position ?? '');
  const [phone, setPhone] = useState(person?.phone ?? '');
  const [isActive, setIsActive] = useState(person?.is_active ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A partially typed number is not a contact detail, but an empty field is a
  // legitimate "we do not have one".
  const phoneIsUsable = phone.trim() === '' || isCompletePhone(phone);
  const canSubmit = fullName.trim().length > 0 && phoneIsUsable && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);

    const payload = {
      full_name: fullName.trim(),
      position: position.trim() || null,
      phone: phone.trim() || null,
    };

    try {
      if (editing) await staff.updateStaff(person.id, { ...payload, is_active: isActive });
      else await staff.addStaff(payload);
      onClose();
    } catch (cause) {
      setError(
        describeError(
          cause,
          editing ? 'Не удалось сохранить сотрудника' : 'Не удалось добавить сотрудника',
        ),
      );
      setSaving(false);
    }
  };

  return (
    <Dialog
      title={editing ? 'Редактировать сотрудника' : 'Добавить сотрудника'}
      onClose={onClose}
      actions={
        <>
          <Button type="secondary" text="Отмена" disabled={saving} onClick={onClose} />
          <Button
            type="primary"
            text={saving ? 'Сохранение…' : editing ? 'Сохранить' : 'Добавить'}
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
            value={fullName}
            onChange={(event) => setFullName(event.target.value)}
          />
        )}
      </Field>

      <Field label="Должность">
        {(id) => (
          <Input
            id={id}
            type="text"
            placeholder="например, Водитель"
            value={position}
            onChange={(event) => setPosition(event.target.value)}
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

      {/* Only when editing: everyone starts as working here. Inactive is «no
          longer with us» — they keep their expenses and stay in the list, they
          simply cannot receive new ones. */}
      {editing && (
        <Field label="Статус">
          {(id) => (
            <Select
              id={id}
              options={[
                { value: 'active', label: 'Работает' },
                { value: 'inactive', label: 'Не работает' },
              ]}
              value={isActive ? 'active' : 'inactive'}
              onChange={(event) => setIsActive(event.target.value === 'active')}
            />
          )}
        </Field>
      )}

      {error && <FormError>{error}</FormError>}
    </Dialog>
  );
}
