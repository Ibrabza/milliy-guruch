import { z } from 'zod';

/**
 * Request shapes for the business-wide settings.
 *
 * Money arrives as a JSON number, as everywhere else on the counter: the client
 * computes with these figures, and any other choice would have it converting on
 * both sides.
 */

/**
 * The debt cutline, in сум.
 *
 * Zero is explicitly allowed and is how the feature is switched off — the
 * clients screen has a field that clears to empty, and "no cutline" has to be
 * expressible or the only way back would be a number so large it never matches.
 *
 * Negative is not: a debt cannot be below zero, so a negative threshold could
 * only ever flag everybody, which is what a mistyped minus sign would do
 * silently.
 */
const cutline = z
  .number()
  .finite({ message: 'Порог должен быть числом' })
  .min(0, { message: 'Порог не может быть отрицательным' })
  // numeric(18, 4) is the column; anything past four decimals would be rounded
  // on the way in, and a threshold that is not what was typed is a support
  // ticket about a client who "should not be red".
  .refine((value) => Number.isInteger(value * 10_000), {
    message: 'Порог не может быть точнее четырёх знаков после запятой',
  });

/**
 * A PATCH with one optional field still has to say something.
 *
 * Written out rather than shared with the wholesale schemas' `nonEmptyPatch`:
 * with a single field the check is just "is it there", and importing across
 * schema files to save one line would tie two request vocabularies together
 * that have no reason to move in step.
 */
export const updateSettingsSchema = z
  .object({
    clientLoanCutline: cutline.optional(),
  })
  .refine((body) => body.clientLoanCutline !== undefined, {
    message: 'Укажите хотя бы одно поле: clientLoanCutline',
  });

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;
