import { useState } from 'react';

import type { Payment } from '../../shared/api/types.ts';
import { describeError } from '../../shared/lib/errors.ts';
import { parseNumber } from '../../shared/lib/format.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import MoneyInput from '../../shared/ui/MoneyInput/MoneyInput.tsx';
import { useStore } from '../../stores/useStore.ts';

/**
 * Corrects a payment brought in against a client's balance.
 *
 * The debt follows immediately — it is derived from these records, not stored —
 * so the client's «Долг» and the per-sale remainders both move the moment this
 * is saved.
 */
export default function EditPaymentDialog({
  payment,
  onClose,
}: {
  payment: Payment;
  onClose: () => void;
}) {
  const { clients } = useStore();
  const [amount, setAmount] = useState(String(payment.amount));
  const [date, setDate] = useState(payment.date);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const value = parseNumber(amount);
  const canSubmit = value > 0 && date !== '' && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      await clients.updatePayment(payment.id, { amount: value, date });
      onClose();
    } catch (cause) {
      setError(describeError(cause, 'Не удалось сохранить платёж'));
      setSaving(false);
    }
  };

  return (
    <Dialog
      narrow
      title="Редактировать платёж"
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
      <Field label="Сумма оплаты">
        {(id) => <MoneyInput id={id} autoFocus value={amount} onValueChange={setAmount} />}
      </Field>
      <Field label="Дата">
        {(id) => (
          <Input
            id={id}
            type="date"
            value={date}
            onChange={(event) => setDate(event.target.value)}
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
