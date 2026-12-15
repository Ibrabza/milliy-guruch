import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { LuTrash2 } from 'react-icons/lu';
import { useNavigate } from 'react-router';

import AddClientDialog from '../../features/AddClientDialog/AddClientDialog.tsx';
import type { Sale, SaleLine } from '../../shared/api/types.ts';
import { formatMoney, parseNumber, today } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import Card from '../../shared/ui/Card/Card.tsx';
import Button from '../../shared/ui/Button/Button.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import MoneyInput from '../../shared/ui/MoneyInput/MoneyInput.tsx';
import { BackLink } from '../../shared/ui/PageHeader/PageHeader.tsx';
import Select from '../../shared/ui/Select/Select.tsx';
import Table, { Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './NewSale.module.css';

/** What this item sold for most recently, as text for the price field. */
function lastSellingPrice(sales: readonly Sale[], itemId: string): string | undefined {
  let latest: { date: string; id: number; price: number } | undefined;
  for (const sale of sales) {
    for (const line of sale.items) {
      if (line.itemId !== itemId) continue;
      const candidate = { date: sale.date, id: Number(sale.id), price: line.price };
      if (!latest || candidate.date > latest.date || (candidate.date === latest.date && candidate.id > latest.id)) {
        latest = candidate;
      }
    }
  }
  return latest ? String(latest.price) : undefined;
}

/**
 * A draft line. Quantity and price stay strings while being typed so a
 * half-entered number never rounds itself under the cursor; they are parsed
 * only where a figure is actually needed.
 */
interface DraftRow {
  key: number;
  itemId: string;
  qty: string;
  price: string;
}

let nextRowKey = 0;
const emptyRow = (): DraftRow => ({ key: nextRowKey++, itemId: '', qty: '', price: '' });

function NewSale() {
  const { auth, data, sales, warehouse } = useStore();
  const navigate = useNavigate();

  const [clientId, setClientId] = useState('');
  const [rows, setRows] = useState<DraftRow[]>([emptyRow()]);
  const [paidNow, setPaidNow] = useState('');
  const [clientDialogOpen, setClientDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const updateRow = (key: number, patch: Partial<DraftRow>) => {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const selectItem = (key: number, itemId: string) => {
    // Picking an item fills in a starting price; the seller can still
    // overwrite it, which is what makes per-sale pricing possible. An admin
    // gets the latest delivery price, as before. Anyone else gets what the item
    // last *sold* for: `item.price` is a purchase price, which only admins may
    // see (the API sends them 0).
    const item = warehouse.itemById(itemId);
    const price = !item
      ? ''
      : auth.canSeePurchasing
        ? String(item.price)
        : (lastSellingPrice(data.sales, itemId) ?? '');
    updateRow(key, { itemId, price });
  };

  const removeRow = (key: number) => {
    setRows((current) => {
      const next = current.filter((row) => row.key !== key);
      return next.length > 0 ? next : [emptyRow()];
    });
  };

  /**
   * A row is only a sale line once it names an item and carries a positive
   * quantity *and* a positive price.
   *
   * The price test is `> 0`, not `>= 0`, and that is the whole point: an empty
   * box parses to 0 (Number('') === 0), and an item that has never been priced
   * starts at 0 and pre-fills that here. Accepting zero meant the goods shipped,
   * the sale totalled nothing, and the client's Долг never moved.
   */
  const isComplete = (row: DraftRow): boolean =>
    row.itemId !== '' && parseNumber(row.qty) > 0 && parseNumber(row.price) > 0;

  /** An untouched row is not an error -- the form always keeps one spare. */
  const isBlank = (row: DraftRow): boolean =>
    row.itemId === '' && row.qty.trim() === '' && row.price.trim() === '';

  const validLines: SaleLine[] = rows.filter(isComplete).map((row) => ({
    itemId: row.itemId,
    qty: parseNumber(row.qty),
    price: parseNumber(row.price),
  }));

  // A half-filled row blocks the sale rather than being quietly dropped from
  // it. Silently discarding it would post a sale the seller believed included
  // that line, and they would find out from the stock figures a week later.
  const hasIncompleteRow = rows.some((row) => !isBlank(row) && !isComplete(row));

  const grandTotal = validLines.reduce((sum, line) => sum + line.qty * line.price, 0);
  // Handing over more than the sale is worth does not create a credit here, so
  // the payment is capped at the total and the remainder floors at zero.
  const paidValue = Math.min(parseNumber(paidNow), grandTotal);
  const remainder = Math.max(grandTotal - paidValue, 0);
  const canSubmit = clientId !== '' && validLines.length > 0 && !hasIncompleteRow && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      const sale = await sales.createSale({
        clientId,
        date: today(),
        paidAtSale: paidValue,
        items: validLines,
      });
      void navigate(routes.sale(sale.id));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <BackLink label="Назад" onClick={() => void navigate(routes.sales)} />
      <h1>Новая продажа</h1>

      <div className={styles.clientRow}>
        <Field label="Клиент" className={styles.clientField}>
          {(id) => (
            <Select
              id={id}
              placeholder="Выберите клиента…"
              options={sales.clientOptions}
              value={clientId}
              onChange={(event) => setClientId(event.target.value)}
            />
          )}
        </Field>
        <Button type="secondary" text="+ Новый клиент" onClick={() => setClientDialogOpen(true)} />
      </div>

      <Table>
        <thead>
          <tr>
            <Th>Товар</Th>
            <Th>Количество</Th>
            <Th>Цена / ед.</Th>
            <Th numeric>Сумма</Th>
            <Th />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <Row key={row.key} compact>
              <Td className={styles.itemCell}>
                <Select
                  dense
                  placeholder="Выберите товар…"
                  aria-label="Товар"
                  // Out of stock is unpickable: there is nothing to hand over,
                  // and a sale of goods that are not there is a stock figure
                  // nobody can reconcile later.
                  options={warehouse.sellableItemOptions()}
                  value={row.itemId}
                  onChange={(event) => selectItem(row.key, event.target.value)}
                />
              </Td>
              <Td className={styles.qtyCell}>
                <Input
                  type="number"
                  min={0}
                  numeric
                  dense
                  aria-label="Количество"
                  value={row.qty}
                  onChange={(event) => updateRow(row.key, { qty: event.target.value })}
                />
              </Td>
              <Td className={styles.priceCell}>
                <MoneyInput
                  dense
                  aria-label="Цена за единицу"
                  value={row.price}
                  onValueChange={(price) => updateRow(row.key, { price })}
                />
              </Td>
              <Td numeric>{formatMoney(parseNumber(row.qty) * parseNumber(row.price))}</Td>
              <Td className={styles.removeCell}>
                <Button
                  type="icon"
                  aria-label="Удалить строку"
                  // The last row stays: an empty sale form still needs one line
                  // to type into.
                  disabled={rows.length === 1}
                  onClick={() => removeRow(row.key)}
                >
                  <Icon glyph={LuTrash2} size={16} />
                </Button>
              </Td>
            </Row>
          ))}
        </tbody>
      </Table>

      <Button
        type="secondary"
        className={styles.addRow}
        text="+ Добавить строку"
        onClick={() => setRows((current) => [...current, emptyRow()])}
      />

      <Card className={styles.summary}>
        <div className={styles.summaryLine}>
          <span className={styles.summaryLabel}>Итоговая сумма</span>
          <span className={styles.grandTotal}>{formatMoney(grandTotal)}</span>
        </div>

        <Field label="Оплачено сейчас">
          {(id) => <MoneyInput id={id} value={paidNow} onValueChange={setPaidNow} />}
        </Field>

        <div className={styles.summaryLine}>
          <span className={styles.summaryLabel}>Остаток (в долг)</span>
          <span className={styles.remainder}>{formatMoney(remainder)}</span>
        </div>

        {/* A disabled button with no reason beside it is the thing people file
            bugs about. Say which row is holding the sale up. */}
        {hasIncompleteRow && (
          <p className={styles.hint} role="status">
            Заполните товар, количество и цену в каждой строке. Цена должна быть больше нуля.
          </p>
        )}

        <Button
          type="primary"
          block
          text="Оформить продажу"
          disabled={!canSubmit}
          onClick={() => void submit()}
        />
      </Card>

      {clientDialogOpen && (
        <AddClientDialog
          onClose={() => setClientDialogOpen(false)}
          onCreated={(newClientId) => setClientId(newClientId)}
        />
      )}
    </>
  );
}

export default observer(NewSale);
