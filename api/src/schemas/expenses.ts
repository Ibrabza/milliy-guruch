import { z } from 'zod';

import { EXPENSE_SORT_KEYS } from '../domain/expense.ts';
import { idField, idParams, listQueryBase, sortField } from './common.ts';

export const expenseIdParams = idParams('Expense id');

/** A calendar date with no time and no zone -- what the forms actually collect. */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'Дата должна быть в формате ГГГГ-ММ-ДД' });

const titleField = z
  .string()
  .trim()
  .min(1, { message: 'Описание обязательно' })
  .max(200, { message: 'Описание не может быть длиннее 200 символов' });

/**
 * Strictly positive. Zero is not an expense, and a negative one is a refund --
 * a different event that needs its own record rather than a sign flip here.
 * The database agrees (`expenses_amount_check`); this is the copy that produces
 * a sentence instead of a constraint name.
 */
const amountField = z
  .number()
  .finite({ message: 'Сумма должна быть числом' })
  .positive({ message: 'Сумма должна быть больше нуля' });

const noteField = z
  .string()
  .trim()
  .max(1000, { message: 'Примечание не может быть длиннее 1000 символов' })
  .transform((value) => (value.length === 0 ? null : value))
  .nullable();

export const createExpenseSchema = z.object({
  // Required, and the database agrees. An expense nobody is responsible for is
  // a number with no story -- see the note in 0018.
  staff_id: idField('Staff id'),
  title: titleField,
  amount: amountField,
  spent_on: isoDate,
  note: noteField.optional(),
});

export const updateExpenseSchema = z
  .object({
    staff_id: idField('Staff id').optional(),
    title: titleField.optional(),
    amount: amountField.optional(),
    spent_on: isoDate.optional(),
    note: noteField.optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Укажите хотя бы одно поле: staff_id, title, amount, spent_on, note',
  });

/**
 * The filters the expense list accepts, on top of the pagination and sorting
 * every list shares.
 *
 * `from`/`to` are inclusive on both ends, which is what a person picking two
 * dates in a form means by them. Excluding the upper bound is defensible for
 * timestamps and wrong for dates: "1st to 31st" that omits the 31st is a bug
 * report waiting to happen.
 *
 * The pair is validated as a pair -- `from` after `to` matches nothing, and
 * answering that with an empty list would look like "this person spent nothing"
 * rather than "you have the dates the wrong way round".
 */
export const listExpensesQuery = z
  .object({
    ...listQueryBase,
    sort: sortField(EXPENSE_SORT_KEYS, 'spent_on'),
    // Sensible default for a ledger: newest first. Every other list in this API
    // defaults to ascending because they are alphabetical; this one is
    // chronological, and nobody opens an expense list wanting the oldest row.
    order: z.enum(['asc', 'desc'], { message: 'order must be asc or desc' }).default('desc'),
    staff_id: idField('Staff id').optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    /** Inclusive bounds on the amount, for "show me everything over 500 000". */
    min_amount: z.coerce.number().finite().nonnegative().optional(),
    max_amount: z.coerce.number().finite().nonnegative().optional(),
  })
  .refine((q) => q.from === undefined || q.to === undefined || q.from <= q.to, {
    message: 'Дата начала не может быть позже даты окончания',
    path: ['from'],
  })
  .refine(
    (q) =>
      q.min_amount === undefined || q.max_amount === undefined || q.min_amount <= q.max_amount,
    { message: 'Минимальная сумма не может быть больше максимальной', path: ['min_amount'] },
  );

export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;
export type UpdateExpenseInput = z.infer<typeof updateExpenseSchema>;
export type ListExpensesQuery = z.infer<typeof listExpensesQuery>;
