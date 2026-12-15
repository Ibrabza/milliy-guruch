import { observer } from 'mobx-react-lite';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';

import { describeError } from '../../shared/lib/errors.ts';
import { formatMoney, parseNumber, today } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Card from '../../shared/ui/Card/Card.tsx';
import Button from '../../shared/ui/Button/Button.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import MoneyInput from '../../shared/ui/MoneyInput/MoneyInput.tsx';
import { BackLink } from '../../shared/ui/PageHeader/PageHeader.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './PaySupplier.module.css';

/**
 * Money sent to a supplier against their running balance.
 *
 * Standalone, like a client's payment and for the same reason: someone settling
 * a debt sends a sum, not a settlement of delivery number four. Money handed
 * over *on arrival* is a different thing — it belongs to that delivery and is
 * recorded on the delivery form.
 */
function PaySupplier() {
  const { auth, suppliers } = useStore();
  // What we owe them is admins only (the API sends 0 to anyone else).
  const canSeeDebt = auth.canSeePurchasing;
  const { supplierId } = useParams();
  const navigate = useNavigate();

  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The balance is the server's, so the page needs the supplier loaded before
  // it can say what is owed.
  useEffect(() => {
    if (supplierId) void suppliers.loadDetail(supplierId);
  }, [suppliers, supplierId]);

  const supplier = suppliers.detail?.supplier;

  if (!supplier) {
    return (
      <>
        <BackLink label="Назад" onClick={() => void navigate(routes.suppliers)} />
        <p className={styles.empty}>
          {suppliers.loading ? 'Загрузка…' : 'Поставщик не найден.'}
        </p>
      </>
    );
  }

  const amountValue = parseNumber(amount);
  const canSubmit = amountValue > 0 && date !== '' && !saving;
  const goBack = () => void navigate(routes.supplier(supplier.id));

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      await suppliers.addPayment({ supplierId: supplier.id, amount: amountValue, date });
      goBack();
    } catch (cause) {
      setError(describeError(cause, 'Не удалось сохранить платёж'));
      setSaving(false);
    }
  };

  return (
    <>
      <BackLink label="Назад" onClick={goBack} />
      <h1>Оплата поставщику — {supplier.name}</h1>

      <Card className={styles.form}>
        {canSeeDebt && (
          <div className={styles.owed}>
            <span className={styles.owedLabel}>Текущий долг</span>
            <span className={styles.owedValue}>{formatMoney(supplier.balance)}</span>
          </div>
        )}

        <Field label="Сумма платежа">
          {(id) => <MoneyInput id={id} autoFocus value={amount} onValueChange={setAmount} />}
        </Field>

        <Field label="Дата">
          {(id) => (
            <Input
              id={id}
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          )}
        </Field>

        {/* Paying more than is owed is allowed — the balance simply goes
            negative and the supplier owes us. Said here so it is a choice
            rather than a surprise on the next screen. */}
        {canSeeDebt && amountValue > supplier.balance && supplier.balance >= 0 && (
          <p className={styles.hint} role="status">
            Больше долга на {formatMoney(amountValue - supplier.balance)} — получится переплата.
          </p>
        )}

        {error && <FormError>{error}</FormError>}

        <Button
          type="primary"
          block
          text={saving ? 'Сохранение…' : 'Сохранить платёж'}
          disabled={!canSubmit}
          onClick={() => void submit()}
        />
      </Card>
    </>
  );
}

export default observer(PaySupplier);
