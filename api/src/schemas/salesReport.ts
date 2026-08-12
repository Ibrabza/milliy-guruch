import { z } from 'zod';

/** A calendar date with no time and no zone -- what the date pickers collect. */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'Дата должна быть в формате ГГГГ-ММ-ДД' });

/**
 * The range a statement covers.
 *
 * Both bounds are **required**. Every other list in this API defaults to "all
 * of it", and that is wrong here: a document handed to a customer states a
 * period, and a missing `to` silently producing "everything since the beginning
 * of time" is a statement nobody meant to send. Making the caller say the
 * period is one field on a form and removes a whole class of wrong document.
 *
 * Inclusive on both ends, as the expense filters are. "1 August to 31 August"
 * that omits the 31st is the classic version of this bug, and on an invoice it
 * is one the customer notices before you do.
 */
export const salesReportQuery = z
  .object({
    from: isoDate,
    to: isoDate,
  })
  .refine((q) => q.from <= q.to, {
    message: 'Дата начала не может быть позже даты окончания',
    path: ['from'],
  });

export type SalesReportQuery = z.infer<typeof salesReportQuery>;
