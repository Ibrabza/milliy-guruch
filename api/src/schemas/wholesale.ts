import { z } from 'zod';

import { DISPLAY_UNITS } from '../domain/wholesale.ts';
import { idField, idParams } from './common.ts';

/**
 * Request shapes for the wholesale counter.
 *
 * Quantities and money arrive as JSON numbers rather than strings, because the
 * client computes running totals with them and any other choice would have it
 * converting on both sides. UZS has no minor unit in practice, so every amount
 * here is finite and non-negative and nothing needs a decimal type until
 * something is priced in fractions of a сум.
 */

const name = (label: string) =>
  z.string().trim().min(1, { message: `${label} обязательно` }).max(200);

/** A calendar date with no time and no zone — what the forms actually collect. */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'Дата должна быть в формате ГГГГ-ММ-ДД' });

const money = z
  .number()
  .finite({ message: 'Сумма должна быть числом' })
  .min(0, { message: 'Сумма не может быть отрицательной' });

const quantity = z
  .number()
  .finite({ message: 'Количество должно быть числом' })
  .positive({ message: 'Количество должно быть больше нуля' });

/**
 * A price goods actually change hands at, which must be above zero.
 *
 * `money` above allows zero because an *amount tendered* of zero is meaningful:
 * the client paid nothing today. A unit price of zero is not. It means stock
 * leaves the warehouse and no debt is created -- the sale totals zero, so the
 * client's Долг stays zero and the goods are simply gone.
 *
 * That is almost never deliberate. The counter's form turns an empty price box
 * into 0 (Number('') === 0) and an item that has never been priced starts at 0,
 * so without this the two commonest mistakes in the application both ship stock
 * for free and leave nothing to chase.
 *
 * A genuine giveaway is a write-off, which has its own document and says so.
 */
const unitPrice = z
  .number()
  .finite({ message: 'Цена должна быть числом' })
  .positive({ message: 'Укажите цену больше нуля' });

export const itemIdParams = idParams('Item id');
export const clientIdParams = idParams('Client id');

export const createItemTypeSchema = z.object({
  name: name('Название типа'),
});

export const createItemSchema = z.object({
  name: name('Название товара'),
  typeId: idField('Type id'),
  unit: z.enum(DISPLAY_UNITS as [string, ...string[]]),
});

export const updateItemMinQtySchema = z.object({
  minQty: z
    .number()
    .finite()
    .min(0, { message: 'Минимальный порог не может быть отрицательным' }),
});

export const createIncomeSchema = z.object({
  itemId: idField('Item id'),
  qty: quantity,
  price: money,
  date: isoDate,
});

export const createClientSchema = z.object({
  name: name('Имя'),
  phone: z.string().trim().min(1, { message: 'Телефон обязателен' }).max(50),
});

export const createSaleSchema = z.object({
  clientId: idField('Client id'),
  date: isoDate,
  paidAtSale: money,
  items: z
    .array(
      z.object({
        itemId: idField('Item id'),
        qty: quantity,
        // Not `money`: a zero unit price ships the goods and creates no debt.
        price: unitPrice,
      }),
    )
    // An order with no lines is not a sale; the database would accept the
    // header and leave an empty document behind for someone to puzzle over.
    .min(1, { message: 'Добавьте хотя бы один товар' }),
});

export const createPaymentSchema = z.object({
  clientId: idField('Client id'),
  amount: money.refine((value) => value > 0, { message: 'Сумма должна быть больше нуля' }),
  date: isoDate,
});

export type CreateItemTypeInput = z.infer<typeof createItemTypeSchema>;
export type CreateItemInput = z.infer<typeof createItemSchema> & {
  unit: (typeof DISPLAY_UNITS)[number];
};
export type CreateIncomeInput = z.infer<typeof createIncomeSchema>;
export type CreateClientInput = z.infer<typeof createClientSchema>;
export type CreateSaleInput = z.infer<typeof createSaleSchema>;
export type CreatePaymentInput = z.infer<typeof createPaymentSchema>;
export type UpdateItemMinQtyInput = { itemId: string; minQty: number };
