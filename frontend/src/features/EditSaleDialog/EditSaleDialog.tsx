import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { LuTrash2 } from 'react-icons/lu';

import type { Id, Sale, SaleLine } from '../../shared/api/types.ts';
import { describeError } from '../../shared/lib/errors.ts';
import { formatMoney, formatQty, parseNumber } from '../../shared/lib/format.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import MoneyInput from '../../shared/ui/MoneyInput/MoneyInput.tsx';
import Select from '../../shared/ui/Select/Select.tsx';
import Table, { Row, Td, Th } from '../../shared/ui/Table/Table.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './EditSaleDialog.module.css';

/**
 * A line being edited. Quantity and price stay strings while they are typed, as
 * on the new-sale screen, so a half-entered number never rounds itself under
 * the cursor.
 */
interface DraftRow {
  key: number;
  itemId: string;
  qty: string;
  price: string;
}

let nextRowKey = 0;
const emptyRow = (): DraftRow => ({ key: nextRowKey++, itemId: '', qty: '', price: '' });

const toDraft = (line: SaleLine): DraftRow => ({
  key: nextRowKey++,
  itemId: line.itemId,
  qty: String(line.qty),
  price: String(line.price),
});

/** Sum the quantities a set of lines asks of each item. */
function totalPerItem(lines: readonly { itemId: Id; qty: number }[]): Map<Id, number> {
  const totals = new Map<Id, number>();
  lines.forEach((line) => totals.set(line.itemId, (totals.get(line.itemId) ?? 0) + line.qty));
  return totals;
}

/**
 * Corrects a sale, lines included.
 *
 * The lines are sent as a replacement rather than a diff — a sale's items are a
 * set, and a partial update of a set has no unambiguous meaning. The server
 * diffs what arrives against what it holds and posts the difference as one
 * stock correction: reducing a line puts goods back, adding one takes them off,
 * swapping an item does both.
 *
 * Which is why what a line may ask for is the shelf *plus what this sale
 * already holds of that item*: those goods are not on the shelf precisely
 * because this sale took them, and raising the line by what it already has
 * moves nothing. That sum is the same one the server checks before refusing
 * with `409`, so the arithmetic is done here too — a shortage is worth showing
 * against the figures rather than as a rejected save.
 */
function EditSaleDialog({ sale, onClose }: { sale: Sale; onClose: () => void }) {
  const { sales, warehouse } = useStore();
  const [clientId, setClientId] = useState(sale.clientId);
  const [date, setDate] = useState(sale.date);
  const [paid, setPaid] = useState(String(sale.paidAtSale));
  const [rows, setRows] = useState<DraftRow[]>(() => sale.items.map(toDraft));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateRow = (key: number, patch: Partial<DraftRow>) => {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const selectItem = (key: number, itemId: string) => {
    // Only a row that has not been priced yet takes the item's current price:
    // this sale's own prices are what it was agreed at, and overwriting one
    // that is already filled in would quietly re-price a past sale.
    const row = rows.find((candidate) => candidate.key === key);
    const item = warehouse.itemById(itemId);
    const price = row && row.price.trim() !== '' ? row.price : item ? String(item.price) : '';
    updateRow(key, { itemId, price });
  };

  const removeRow = (key: number) => {
    setRows((current) => {
      const next = current.filter((row) => row.key !== key);
      return next.length > 0 ? next : [emptyRow()];
    });
  };

  const isComplete = (row: DraftRow): boolean =>
    row.itemId !== '' && parseNumber(row.qty) > 0 && parseNumber(row.price) > 0;

  const isBlank = (row: DraftRow): boolean =>
    row.itemId === '' && row.qty.trim() === '' && row.price.trim() === '';

  const lines: SaleLine[] = rows.filter(isComplete).map((row) => ({
    itemId: row.itemId,
    qty: parseNumber(row.qty),
    price: parseNumber(row.price),
  }));

  const hasIncompleteRow = rows.some((row) => !isBlank(row) && !isComplete(row));

  // What this sale currently holds of each item — the stock it is already
  // keeping off the shelf, and so may keep without moving anything.
  const held = totalPerItem(sale.items);
  const shortages = [...totalPerItem(lines)]
    .map(([itemId, wanted]) => {
      const item = warehouse.itemById(itemId);
      const available = warehouse.availableFor(itemId, held.get(itemId) ?? 0);
      return { item, wanted, available, short: wanted - available };
    })
    .filter((entry) => entry.short > 0);

  const total = lines.reduce((sum, line) => sum + line.qty * line.price, 0);
  // Capped at the total, as on the new-sale screen: handing over more than the
  // sale is worth does not create a credit anywhere in this system.
  const paidValue = Math.min(parseNumber(paid), total);
  const remainder = Math.max(total - paidValue, 0);

  const canSubmit =
    clientId !== '' &&
    date !== '' &&
    lines.length > 0 &&
    !hasIncompleteRow &&
    shortages.length === 0 &&
    !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      await sales.updateSale(sale.id, { clientId, date, paidAtSale: paidValue, items: lines });
      onClose();
    } catch (cause) {
      setError(describeError(cause, 'Не удалось сохранить продажу'));
      setSaving(false);
    }
  };

  return (
    <Dialog
      wide
      title="Редактировать продажу"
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
      <div className={styles.head}>
        <Field label="Клиент">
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
                  // Out of stock is unpickable — except for what this sale
                  // already holds, which is off the shelf because of it.
                  options={warehouse.sellableItemOptions(held)}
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

      <Field label="Оплачено при продаже">
        {(id) => (
          <MoneyInput id={id} className={styles.paid} value={paid} onValueChange={setPaid} />
        )}
      </Field>

      <div className={styles.summary}>
        <div className={styles.line}>
          <span className={styles.label}>Сумма продажи</span>
          <span className={styles.value}>{formatMoney(total)}</span>
        </div>
        <div className={styles.line}>
          <span className={styles.label}>Остаток (в долг)</span>
          <span className={styles.remainder}>{formatMoney(remainder)}</span>
        </div>
      </div>

      {hasIncompleteRow && (
        <p className={styles.hint} role="status">
          Заполните товар, количество и цену в каждой строке. Цена должна быть больше нуля.
        </p>
      )}

      {shortages.length > 0 && (
        <FormError>
          {shortages
            .map((entry) => {
              const unit = entry.item?.unit ?? '';
              const name = entry.item?.name ?? 'Неизвестный товар';
              return (
                `Не хватает «${name}»: запрошено ${formatQty(entry.wanted, unit)}, ` +
                `доступно ${formatQty(entry.available, unit)}`
              );
            })
            .join('. ')}
        </FormError>
      )}

      {error && <FormError>{error}</FormError>}
    </Dialog>
  );
}

export default observer(EditSaleDialog);
