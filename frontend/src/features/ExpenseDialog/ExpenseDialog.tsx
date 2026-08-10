import { observer } from 'mobx-react-lite';
import { useEffect, useState } from 'react';

import type { Expense } from '../../shared/api/index.ts';
import { describeError } from '../../shared/lib/errors.ts';
import { parseNumber, today } from '../../shared/lib/format.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import MoneyInput from '../../shared/ui/MoneyInput/MoneyInput.tsx';
import Select from '../../shared/ui/Select/Select.tsx';
import { useStore } from '../../stores/useStore.ts';

/**
 * One payment, attributed to one person. Adding and editing share the form.
 *
 * `spent_on` is when the money left, not when the row was typed — receipts
 * arrive late, and every filter and total on the expenses page keys on this
 * date. So it defaults to today and is always editable.
 */
function ExpenseDialog({
  expense,
  /** Pre-selects a person, when opened from their row. */
  presetStaffId,
  onClose,
}: {
  expense?: Expense;
  presetStaffId?: string;
  onClose: () => void;
}) {
  const { expenses, staff } = useStore();
  const editing = expense !== undefined;

  const [staffId, setStaffId] = useState(expense?.staff_id ?? presetStaffId ?? '');
  const [title, setTitle] = useState(expense?.title ?? '');
  const [amount, setAmount] = useState(expense ? String(expense.amount) : '');
  const [spentOn, setSpentOn] = useState(expense?.spent_on ?? today());
  const [note, setNote] = useState(expense?.note ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The picker is built from the staff list rather than a cached copy, because
  // that list already excludes retired people — and a retired colleague cannot
  // receive new spending (the API answers 400).
  useEffect(() => {
    if (staff.rows.length === 0) void staff.load();
  }, [staff]);

  const amountValue = parseNumber(amount);
  const canSubmit =
    staffId !== '' && title.trim().length > 0 && amountValue > 0 && spentOn !== '' && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);

    const payload = {
      staff_id: staffId,
      title: title.trim(),
      amount: amountValue,
      spent_on: spentOn,
      note: note.trim() || null,
    };

    try {
      if (editing) await expenses.updateExpense(expense.id, payload);
      else await expenses.addExpense(payload);
      // A person's total just moved, and it is the server's figure.
      void staff.load();
      onClose();
    } catch (cause) {
      setError(describeError(cause, 'Не удалось сохранить расход'));
      setSaving(false);
    }
  };

  return (
    <Dialog
      title={editing ? 'Редактировать расход' : 'Добавить расход'}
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
      <Field label="Сотрудник">
        {(id) => (
          <Select
            id={id}
            autoFocus
            placeholder="Выберите сотрудника…"
            options={staff.staffOptions}
            value={staffId}
            onChange={(event) => setStaffId(event.target.value)}
          />
        )}
      </Field>

      <Field label="Назначение">
        {(id) => (
          <Input
            id={id}
            type="text"
            placeholder="например, Бензин для доставки"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        )}
      </Field>

      <Field label="Сумма">
        {(id) => <MoneyInput id={id} value={amount} onValueChange={setAmount} />}
      </Field>

      <Field label="Дата расхода">
        {(id) => (
          <Input
            id={id}
            type="date"
            value={spentOn}
            onChange={(event) => setSpentOn(event.target.value)}
          />
        )}
      </Field>

      <Field label="Примечание">
        {(id) => (
          <Input
            id={id}
            type="text"
            placeholder="например, Чек №42"
            value={note}
            onChange={(event) => setNote(event.target.value)}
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

export default observer(ExpenseDialog);
