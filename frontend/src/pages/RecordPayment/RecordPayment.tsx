import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';

import { parseNumber, today } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Card from '../../shared/ui/Card/Card.tsx';
import Button from '../../shared/ui/Button/Button.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import MoneyInput from '../../shared/ui/MoneyInput/MoneyInput.tsx';
import { BackLink } from '../../shared/ui/PageHeader/PageHeader.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './RecordPayment.module.css';

/**
 * A payment against a client's outstanding balance.
 *
 * It is recorded standalone, not against a particular sale: someone paying down
 * a debt hands over a sum, not a settlement of invoice number four, and the
 * balance is derived from the totals either way.
 */
function RecordPayment() {
  const { clients } = useStore();
  const { clientId } = useParams();
  const navigate = useNavigate();

  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today());
  const [saving, setSaving] = useState(false);

  const client = clients.clientById(clientId);

  if (!client) {
    return (
      <>
        <BackLink label="Назад" onClick={() => void navigate(routes.clients)} />
        <p className={styles.empty}>Клиент не найден.</p>
      </>
    );
  }

  const amountValue = parseNumber(amount);
  const canSubmit = amountValue > 0 && !saving;
  const goBack = () => void navigate(routes.client(client.id));

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      await clients.addPayment(client.id, amountValue, date);
      goBack();
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <BackLink label="Назад" onClick={goBack} />
      <h1>Внести оплату — {client.name}</h1>

      <Card className={styles.form}>
        <Field label="Сумма оплаты">
          {(id) => (
            <MoneyInput id={id} autoFocus value={amount} onValueChange={setAmount} />
          )}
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

        <Button
          type="primary"
          block
          text="Сохранить оплату"
          disabled={!canSubmit}
          onClick={() => void submit()}
        />
      </Card>
    </>
  );
}

export default observer(RecordPayment);
