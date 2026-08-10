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
export const itemTypeIdParams = idParams('Item type id');
export const clientIdParams = idParams('Client id');
export const supplierIdParams = idParams('Supplier id');
export const supplierPaymentIdParams = idParams('Supplier payment id');
export const incomeIdParams = idParams('Income id');
export const saleIdParams = idParams('Sale id');
export const paymentIdParams = idParams('Payment id');

/**
 * A PATCH body must change something.
 *
 * Every edit schema below is "all fields optional", which without this accepts
 * `{}` and -- worse -- accepts a body whose field names were all misspelled,
 * answering 200 having changed nothing. That is the most confusing reply an
 * edit endpoint can give, so each one carries this refinement.
 */
const nonEmptyPatch = (body: object) =>
  Object.values(body).some((value) => value !== undefined);

export const createItemTypeSchema = z.object({
  name: name('Название типа'),
});

export const createItemSchema = z.object({
  name: name('Название товара'),
  typeId: idField('Type id'),
  unit: z.enum(DISPLAY_UNITS as [string, ...string[]]),
});

export const createIncomeSchema = z.object({
  itemId: idField('Item id'),
  qty: quantity,
  price: money,
  date: isoDate,
  /**
   * Who the goods came from.
   *
   * Optional, and that is a compatibility decision rather than a design one: a
   * delivery has always had a supplier in the schema, and before this the
   * service silently resolved a default one because the screens captured
   * nothing. Callers that still send nothing keep that behaviour; anything that
   * names a supplier gets a delivery that shows up on the right balance.
   */
  supplierId: idField('Supplier id').optional(),
  /**
   * Handed over on arrival. The mirror of a sale's `paidAtSale`.
   *
   * Defaults to nothing paid, which is the common case at a wholesale counter:
   * goods arrive, the invoice is settled later.
   */
  paidAtIncome: money.optional(),
});

export const createSupplierSchema = z.object({
  name: name('Название поставщика'),
  phone: z.string().trim().min(1, { message: 'Телефон обязателен' }).max(50),
});

export const createSupplierPaymentSchema = z.object({
  supplierId: idField('Supplier id'),
  amount: money.refine((value) => value > 0, { message: 'Сумма должна быть больше нуля' }),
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

/* ── edits ────────────────────────────────────────────────────────────────
   Everything below is behind requireRoot (see src/routes/wholesaleRoutes.ts).
   The shapes mirror their create counterparts with every field optional, so a
   client can send only what the user actually touched -- and so an edit that
   does not move stock costs no ledger write at all.
   ───────────────────────────────────────────────────────────────────────── */

export const updateItemTypeSchema = z.object({
  name: name('Название типа'),
});

/**
 * Note what is *not* here: `unit`.
 *
 * A product's unit of measure is what every quantity ever recorded against it
 * means. Switching кг to шт after ten deliveries does not convert anything --
 * it silently reinterprets a hundred kilos as a hundred pieces, in the ledger,
 * in the balances and on every past document. If the unit was wrong from the
 * start the item is wrong from the start, and the answer is a new item.
 */
export const updateItemSchema = z
  .object({
    name: name('Название товара').optional(),
    typeId: idField('Type id').optional(),
    minQty: z
      .number()
      .finite()
      .min(0, { message: 'Минимальный порог не может быть отрицательным' })
      .optional(),
    price: unitPrice.optional(),
  })
  .refine(nonEmptyPatch, { message: 'Укажите хотя бы одно поле: name, typeId, minQty, price' });

/**
 * The low-stock threshold on its own, for the one edit an accountant may make.
 *
 * A separate schema rather than a subset of `updateItemSchema`, because it
 * backs a separate route with a weaker guard, and the two must not be able to
 * drift into each other. Adding a field here is visibly adding a field an
 * accountant can write; widening `updateItemSchema` is not.
 */
export const updateItemMinQtySchema = z.object({
  minQty: z
    .number()
    .finite()
    .min(0, { message: 'Минимальный порог не может быть отрицательным' }),
});

export const updateIncomeSchema = z
  .object({
    qty: quantity.optional(),
    price: money.optional(),
    date: isoDate.optional(),
    supplierId: idField('Supplier id').optional(),
    paidAtIncome: money.optional(),
  })
  .refine(nonEmptyPatch, {
    message: 'Укажите хотя бы одно поле: qty, price, date, supplierId, paidAtIncome',
  });

export const updateSupplierSchema = z
  .object({
    name: name('Название поставщика').optional(),
    phone: z.string().trim().min(1, { message: 'Телефон обязателен' }).max(50).optional(),
  })
  .refine(nonEmptyPatch, { message: 'Укажите хотя бы одно поле: name, phone' });

export const updateSupplierPaymentSchema = z
  .object({
    supplierId: idField('Supplier id').optional(),
    amount: money
      .refine((value) => value > 0, { message: 'Сумма должна быть больше нуля' })
      .optional(),
    date: isoDate.optional(),
  })
  .refine(nonEmptyPatch, { message: 'Укажите хотя бы одно поле: supplierId, amount, date' });

export const updateClientSchema = z
  .object({
    name: name('Имя').optional(),
    phone: z.string().trim().min(1, { message: 'Телефон обязателен' }).max(50).optional(),
  })
  .refine(nonEmptyPatch, { message: 'Укажите хотя бы одно поле: name, phone' });

/**
 * `items` is replace-the-whole-list, not merge.
 *
 * A sale's lines are a set, and a partial update of a set has no unambiguous
 * meaning -- is a missing line deleted or untouched? The service diffs what is
 * sent against what is stored and corrects the difference in stock, so sending
 * the list the user is looking at is both the simplest client and the only
 * unambiguous one.
 */
export const updateSaleSchema = z
  .object({
    clientId: idField('Client id').optional(),
    date: isoDate.optional(),
    paidAtSale: money.optional(),
    items: z
      .array(
        z.object({
          itemId: idField('Item id'),
          qty: quantity,
          price: unitPrice,
        }),
      )
      .min(1, { message: 'Добавьте хотя бы один товар' })
      .optional(),
  })
  .refine(nonEmptyPatch, {
    message: 'Укажите хотя бы одно поле: clientId, date, paidAtSale, items',
  });

export const updatePaymentSchema = z
  .object({
    clientId: idField('Client id').optional(),
    amount: money.refine((value) => value > 0, { message: 'Сумма должна быть больше нуля' }).optional(),
    date: isoDate.optional(),
  })
  .refine(nonEmptyPatch, { message: 'Укажите хотя бы одно поле: clientId, amount, date' });

export type CreateItemTypeInput = z.infer<typeof createItemTypeSchema>;
export type CreateItemInput = z.infer<typeof createItemSchema> & {
  unit: (typeof DISPLAY_UNITS)[number];
};
export type CreateIncomeInput = z.infer<typeof createIncomeSchema>;
export type CreateClientInput = z.infer<typeof createClientSchema>;
export type CreateSaleInput = z.infer<typeof createSaleSchema>;
export type CreatePaymentInput = z.infer<typeof createPaymentSchema>;
export type CreateSupplierInput = z.infer<typeof createSupplierSchema>;
export type CreateSupplierPaymentInput = z.infer<typeof createSupplierPaymentSchema>;

export type UpdateItemTypeInput = z.infer<typeof updateItemTypeSchema>;
export type UpdateItemInput = z.infer<typeof updateItemSchema>;
export type UpdateItemMinQtyInput = z.infer<typeof updateItemMinQtySchema>;
export type UpdateIncomeInput = z.infer<typeof updateIncomeSchema>;
export type UpdateClientInput = z.infer<typeof updateClientSchema>;
export type UpdateSaleInput = z.infer<typeof updateSaleSchema>;
export type UpdatePaymentInput = z.infer<typeof updatePaymentSchema>;
export type UpdateSupplierInput = z.infer<typeof updateSupplierSchema>;
export type UpdateSupplierPaymentInput = z.infer<typeof updateSupplierPaymentSchema>;
