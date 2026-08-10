import { observer } from 'mobx-react-lite';
import { useState } from 'react';

import type { SupplierPaymentDetail } from '../../shared/api/types.ts';
import { describeError } from '../../shared/lib/errors.ts';
import { parseNumber } from '../../shared/lib/format.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import MoneyInput from '../../shared/ui/MoneyInput/MoneyInput.tsx';
import Select from '../../shared/ui/Select/Select.tsx';
import { useStore } from '../../stores/useStore.ts';

/**
 * A payment sent to a supplier against their balance.
 *
 * Only standalone payments reach this dialog. Money handed over on arrival
 * belongs to its delivery — the API refuses to edit it here (`409`,
 * `field: "paidAtIncome"`) — so the supplier page offers no edit control on
 * those rows and points at the delivery instead.
 *
 * The supplier is editable because a payment sent to the wrong one moves debt
 * between two balances, and correcting it has to move both.
 */
function EditSupplierPaymentDialog({
  payment,
  onClose,
}: {
  payment: SupplierPaymentDetail;
  onClose: () => void;
}) {
  const { suppliers } = useStore();
  const [supplierId, setSupplierId] = useState(payment.supplierId);
  const [amount, setAmount] = useState(String(payment.amount));
  const [date, setDate] = useState(payment.date);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const value = parseNumber(amount);
  const canSubmit = supplierId !== '' && value > 0 && date !== '' && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      await suppliers.updatePayment(payment.id, { supplierId, amount: value, date });
      onClose();
    } catch (cause) {
      setError(describeError(cause, 'Не удалось сохранить платёж'));
      setSaving(false);
    }
  };

  return (
    <Dialog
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
      <Field label="Поставщик">
        {(id) => (
          <Select
            id={id}
            autoFocus
            options={suppliers.supplierOptions}
            value={supplierId}
            onChange={(event) => setSupplierId(event.target.value)}
          />
        )}
      </Field>
      <Field label="Сумма платежа">
        {(id) => <MoneyInput id={id} value={amount} onValueChange={setAmount} />}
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

export default observer(EditSupplierPaymentDialog);
